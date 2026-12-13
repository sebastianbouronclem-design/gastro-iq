#!/usr/bin/env node
/**
 * Gastro IQ · Motor 3D local
 *
 * Se ejecuta en tu ordenador (Windows o Linux con GPU NVIDIA). Cada pocos segundos pregunta a
 * Gastro IQ si hay platos grabados desde el panel; si los hay:
 *   1. descarga las fotos,
 *   2. ejecuta Meshroom (fotogrametría, código abierto, licencia MPL-2.0),
 *   3. convierte el resultado (OBJ + texturas) a GLB y lo aligera para móvil,
 *   4. lo sube a Gastro IQ, que lo ajusta al tamaño real del plato y lo pone en la carta.
 *
 * Configuración en el archivo .env (ver .env.example).
 *
 *   node gastro-worker.mjs              funciona sin parar (Ctrl+C para salir)
 *   node gastro-worker.mjs --prueba     comprueba la conexión con Gastro IQ y la ruta de Meshroom, y termina
 *                                       (no toca ningún plato)
 *   node gastro-worker.mjs --una-vez    procesa como mucho un escaneo y termina
 *   --modelo-ejemplo                    (desarrollo) no ejecuta Meshroom y entrega un modelo de ejemplo
 */
import { readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { tmpdir, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import obj2gltf from 'obj2gltf';
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, flatten, join as joinMeshes, simplify, quantize, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const VERSION = '0.1.0';
const here = dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const CHECK = args.has('--prueba');
const FAKE = args.has('--modelo-ejemplo');
const ONCE = args.has('--una-vez');

/* ---------- Configuración ---------- */

async function loadEnv() {
  const file = join(here, '.env');
  if (!existsSync(file)) return;
  for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
await loadEnv();

const cfg = {
  url: (process.env.GASTRO_URL || 'https://gastro-iq.onrender.com').replace(/\/$/, ''),
  token: process.env.GASTRO_WORKER_TOKEN || '',
  meshroom: process.env.MESHROOM_BATCH || '',
  meshroomArgs: process.env.MESHROOM_ARGS || '-i {input} -p photogrammetry -o {output} --cache {cache}',
  workDir: process.env.WORK_DIR || join(tmpdir(), 'gastro-iq-worker'),
  maxTriangles: Number(process.env.MAX_TRIANGLES) || 150_000,
  texture: Number(process.env.TEXTURE_SIZE) || 2048,
  up: process.env.MODEL_UP === 'z' ? 'z' : 'y',
  keepFiles: process.env.KEEP_FILES === '1',
  pollSeconds: Number(process.env.POLL_SECONDS) || 20,
};

const log = (...a) => console.log(new Date().toLocaleTimeString('es-ES'), ...a);
const fail = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

if (!cfg.token) fail('Falta GASTRO_WORKER_TOKEN en el archivo .env. Genera la clave en Panel → Ajustes y QR → Mi ordenador.');
const meshroomOk = Boolean(cfg.meshroom) && existsSync(cfg.meshroom);
if (!FAKE && !CHECK && !cfg.meshroom) fail('Falta MESHROOM_BATCH en el archivo .env (ruta a meshroom_batch.exe).');
if (!FAKE && !CHECK && !meshroomOk) fail(`No encuentro Meshroom en: ${cfg.meshroom}`);

/* ---------- API de Gastro IQ ---------- */

async function api(path, { method = 'GET', body, json } = {}) {
  const headers = { Authorization: `Bearer ${cfg.token}` };
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(`${cfg.url}${path}`, { method, headers, body, signal: AbortSignal.timeout(180_000) });
      break;
    } catch (err) {
      // El servidor gratuito se duerme: la primera petición puede tardar ~1 minuto en despertarlo.
      if (attempt >= 4) throw new Error(`No se puede conectar con ${cfg.url} (${err.message})`);
      log(`… esperando a que Gastro IQ despierte (intento ${attempt}/3)`);
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
  if (res.status === 401) fail('Gastro IQ rechaza la clave del ordenador. Genera una nueva en Panel → Ajustes y QR → Mi ordenador.');
  return res;
}

async function heartbeat() {
  await api('/api/worker/heartbeat', { method: 'POST', json: { name: hostname(), engine: FAKE ? 'prueba' : 'meshroom', version: VERSION } }).catch(() => {});
}

/* ---------- Procesado ---------- */

function run(cmd, argv, cwd) {
  return new Promise((resolveRun, reject) => {
    log(`▶ ${cmd} ${argv.join(' ')}`);
    const child = spawn(cmd, argv, { cwd, windowsHide: true });
    let tail = '';
    const onData = (d) => {
      const text = d.toString();
      tail = (tail + text).slice(-4000);
      process.stdout.write(text.replace(/^/gm, '   │ '));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => (process.stdout.write('\n'), code === 0 ? resolveRun() : reject(new Error(`Meshroom terminó con código ${code}. Últimas líneas:\n${tail.slice(-600)}`))));
  });
}

async function findFile(dir, pattern) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) { const f = await findFile(p, pattern); if (f) return f; }
    else if (pattern.test(entry.name)) return p;
  }
  return null;
}

/** Aligera el GLB en el ordenador (con potencia de sobra) antes de subirlo. */
async function optimize(glb) {
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(glb);
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) triangles += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
  const ratio = Math.min(1, cfg.maxTriangles / Math.max(1, triangles));
  const steps = [dedup(), flatten(), joinMeshes(), weld()];
  if (ratio < 1) steps.push(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.002 }));
  steps.push(prune(), quantize(), textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [cfg.texture, cfg.texture] }));
  await doc.transform(...steps);
  log(`  malla: ${Math.round(triangles).toLocaleString('es-ES')} → ~${Math.round(triangles * ratio).toLocaleString('es-ES')} triángulos`);
  return io.writeBinary(doc);
}

async function reconstruct(scan, dir) {
  const imagesDir = join(dir, 'fotos');
  const outDir = join(dir, 'salida');
  const cacheDir = join(dir, 'cache');
  await mkdir(imagesDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  log(`⬇ descargando ${scan.frames} fotos…`);
  const res = await api(`/api/worker/scans/${scan.id}/frames.zip`);
  if (!res.ok) throw new Error(`No se pudieron descargar las fotos (${res.status})`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(imagesDir, name), bytes);

  if (FAKE) {
    log('🧪 modo prueba: no se ejecuta Meshroom, se devuelve un modelo de ejemplo');
    return readFile(resolve(here, '../../apps/carta-lab/models/postre.glb'));
  }

  const argv = cfg.meshroomArgs.split(/\s+/).filter(Boolean)
    .map((a) => a.replace('{input}', imagesDir).replace('{output}', outDir).replace('{cache}', cacheDir));
  const started = Date.now();
  await run(cfg.meshroom, argv, dirname(cfg.meshroom));
  log(`  Meshroom terminó en ${Math.round((Date.now() - started) / 60000)} min`);

  const obj = await findFile(outDir, /\.obj$/i) || await findFile(cacheDir, /^texturedMesh\.obj$/i);
  if (!obj) throw new Error('Meshroom no generó ningún modelo (.obj). Suele pasar con pocas fotos útiles: graba con más luz y una vuelta completa.');
  log(`  convirtiendo ${obj} a GLB…`);
  const glb = await obj2gltf(obj, { binary: true, checkTransparency: false });
  return optimize(new Uint8Array(glb));
}

async function processNext() {
  const res = await api('/api/worker/claim', { method: 'POST' });
  if (res.status === 204) return false;
  if (!res.ok) throw new Error(`Gastro IQ respondió ${res.status} al pedir trabajo`);
  const scan = await res.json();
  log(`📦 escaneo #${scan.id}: «${scan.dishName}» (${scan.frames} fotos, ${scan.widthCm} cm)`);
  const dir = join(cfg.workDir, `escaneo-${scan.id}`);
  await rm(dir, { recursive: true, force: true });
  try {
    const glb = await reconstruct(scan, dir);
    const form = new FormData();
    form.set('model', new Blob([glb], { type: 'model/gltf-binary' }), `escaneo-${scan.id}.glb`);
    form.set('up', cfg.up);
    log(`⬆ subiendo modelo (${(glb.length / 1048576).toFixed(1)} MB)…`);
    const up = await api(`/api/worker/scans/${scan.id}/result`, { method: 'POST', body: form });
    const body = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(body.error || `Gastro IQ rechazó el modelo (${up.status})`);
    log(`✅ «${scan.dishName}» ya tiene su modelo 3D en la carta`);
  } catch (err) {
    log(`❌ ${err.message}`);
    await api(`/api/worker/scans/${scan.id}/fail`, { method: 'POST', json: { error: err.message.split('\n')[0] } }).catch(() => {});
  } finally {
    if (!cfg.keepFiles) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return true;
}

/* ---------- Bucle principal ---------- */

console.log(`\nGastro IQ · Motor 3D local v${VERSION}${FAKE ? ' (MODO PRUEBA)' : ''}`);
console.log(`Servidor: ${cfg.url}`);
console.log(FAKE ? 'Meshroom: no se usa en modo prueba' : `Meshroom: ${cfg.meshroom}`);
console.log('Deja esta ventana abierta. Ctrl+C para salir.\n');
await mkdir(cfg.workDir, { recursive: true });
if (CHECK) {
  const res = await api('/api/worker/heartbeat', { method: 'POST', json: { name: hostname(), engine: 'meshroom', version: VERSION } });
  if (!res.ok) fail(`Gastro IQ respondió ${res.status}`);
  const w = await res.json();
  console.log('✓ Conexión con Gastro IQ correcta. En el panel verás «Conectado ahora».');
  console.log(meshroomOk ? `✓ Meshroom encontrado: ${cfg.meshroom}` : `✗ Meshroom no encontrado. Revisa MESHROOM_BATCH en .env (ahora: ${cfg.meshroom || 'vacío'})`);
  console.log(`  Grabaciones esperando en cola: ${w.waiting}`);
  console.log(meshroomOk ? '\nTodo listo: abre iniciar.bat para empezar a procesar.\n' : '');
  process.exit(meshroomOk ? 0 : 1);
}
await heartbeat();
log('✓ conectado con Gastro IQ. Esperando platos grabados desde el panel…');
const beat = setInterval(heartbeat, 60_000);

let stop = false;
process.on('SIGINT', () => { stop = true; log('saliendo…'); clearInterval(beat); process.exit(0); });

while (!stop) {
  let worked = false;
  try {
    worked = await processNext();
  } catch (err) {
    log(`⚠ ${err.message}`);
  }
  if (ONCE) {
    if (!worked) log('No hay platos en cola. En el panel, pulsa «3D» en un plato, graba y elige «Mi ordenador».');
    break;
  }
  if (!worked) await new Promise((r) => setTimeout(r, cfg.pollSeconds * 1000));
}
clearInterval(beat);
if (ONCE) log('Terminado.');
