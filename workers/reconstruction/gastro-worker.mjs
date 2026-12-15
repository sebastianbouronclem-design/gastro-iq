#!/usr/bin/env node
/**
 * Gastro IQ · Motor 3D local
 *
 * Se ejecuta en tu ordenador (Windows o Linux con GPU NVIDIA). Cada pocos segundos pregunta a
 * Gastro IQ si hay trabajos de 3D; si los hay:
 *   - «3D real» (vídeo o 20+ fotos): COLMAP (fotogrametría, licencia BSD) reconstruye forma y textura
 *     reales; después se quita la mesa y se deja el plato recto. Si falla, se usa la IA con la mejor foto.
 *   - «3D desde la foto» (1 foto o pocas): TripoSR (IA, licencia MIT); la carta indica que es aproximado.
 *   - Meshroom (opcional, avanzado) para grabaciones enviadas como «Mi ordenador».
 * Después aligera el modelo para móvil y lo sube a Gastro IQ, que lo ajusta al tamaño real del plato
 * y lo pone en la carta.
 *
 * Configuración en el archivo .env (ver .env.example).
 *
 *   node gastro-worker.mjs              funciona sin parar (Ctrl+C para salir)
 *   node gastro-worker.mjs --prueba     comprueba la conexión con Gastro IQ, la IA y la GPU, y termina
 *                                       (no toca ningún plato)
 *   node gastro-worker.mjs --una-vez    procesa como mucho un escaneo y termina
 *   --modelo-ejemplo                    (desarrollo) no ejecuta la IA ni Meshroom y entrega un modelo de ejemplo
 */
import { readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { tmpdir, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import obj2gltf from 'obj2gltf';
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dedup, prune, weld, flatten, join as joinMeshes, simplify, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const VERSION = '0.6.0';
const here = dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const CHECK = args.has('--prueba');
const FAKE = args.has('--modelo-ejemplo');
const ONCE = args.has('--una-vez');
const REAL_TEST = args.has('--probar-real');
const APP = args.has('--app'); // app de escritorio: cola, procesar a mano, revisar y publicar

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
  maxTriangles: Number(process.env.MAX_TRIANGLES) || 120_000, // igual que el servidor (compatible con AR)
  texture: Number(process.env.TEXTURE_SIZE) || 2048,
  up: process.env.MODEL_UP === 'z' ? 'z' : 'y',
  keepFiles: process.env.KEEP_FILES === '1',
  pollSeconds: Number(process.env.POLL_SECONDS) || 5,
  // Fotogrametría: COLMAP 4 (instalar.bat lo deja en la carpeta colmap)
  colmap: process.env.COLMAP || join(here, 'colmap', 'bin', process.platform === 'win32' ? 'colmap.exe' : 'colmap'),
  rsSceneFaces: Number(process.env.RS_CARAS_ESCENA) || 2_000_000, // superficie de la escena antes de recortar
  rsDishFaces: Number(process.env.RS_CARAS_PLATO) || 400_000,     // superficie del plato para la textura
  denseSize: Number(process.env.DENSO_MAX) || 1200,      // profundidad (GPU): más grande = más lento
  photoSize: Number(process.env.FOTO_MAX) || 2000,       // fotos para la textura
  poissonDepth: Number(process.env.POISSON_DEPTH) || 10, // detalle de la superficie del plato
  textureFaces: Number(process.env.CARAS_TEXTURA) || 300_000,
  // IA (TripoSR): la instala instalar.bat en la carpeta ia\venv
  iaPython: process.env.IA_PYTHON || join(here, 'ia', 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
  iaScript: process.env.IA_SCRIPT || join(here, 'ia', 'generar.py'),
  iaResolution: Number(process.env.IA_RESOLUCION) || 256,
};

// El registro va a la consola y, en la app, a la ventana (cada línea con su hora).
const logListeners = new Set();
const emit = (line) => { for (const l of logListeners) { try { l(line); } catch { /* nada */ } } };
const log = (...a) => {
  const line = `${new Date().toLocaleTimeString('es-ES')} ${a.join(' ')}`;
  console.log(line);
  emit(line);
};
// En la app no se cierra el programa por un problema: se muestra en la ventana.
let problem = null;
const fail = (msg) => {
  if (APP) { problem = msg; throw new Error(msg); }
  console.error(`\n✗ ${msg}\n`); process.exit(1);
};

if (!cfg.token) {
  const msg = 'Falta GASTRO_WORKER_TOKEN en el archivo .env. Genera la clave en Panel → Ajustes y QR → Mi ordenador.';
  if (APP) problem = msg; else fail(msg);
}
const meshroomOk = Boolean(cfg.meshroom) && existsSync(cfg.meshroom);
// IA_PYTHON puede ser una ruta (lo normal: ia\venv) o un comando del PATH (desarrollo).
const iaOk = (/[\\/]/.test(cfg.iaPython) ? existsSync(cfg.iaPython) : true) && existsSync(cfg.iaScript);
// Trabajos que acepta este ordenador: la IA si está instalada; Meshroom solo si está configurado.
const colmapOk = (/[\\/]/.test(cfg.colmap) ? existsSync(cfg.colmap) : true);
// RealityScan (Epic Games, gratis con menos de 1 M$ de facturación): motor principal del 3D real si
// está instalado. Si no, COLMAP.
function findRealityScan() {
  if (process.env.REALITYSCAN) return existsSync(process.env.REALITYSCAN) ? process.env.REALITYSCAN : null;
  if (process.platform !== 'win32') return null;
  const roots = [join(process.env.ProgramFiles || 'C:\\Program Files', 'Epic Games'), 'D:\\Program Files\\Epic Games', 'D:\\Epic Games'];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const dirs = readdirSync(root).filter((d) => /^realityscan/i.test(d)).sort().reverse();
    for (const d of dirs) {
      const exe = join(root, d, 'RealityScan.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
cfg.realityscan = findRealityScan();
const rsOk = Boolean(cfg.realityscan);
// «real» necesita COLMAP y el Python de la IA (para quitar la mesa y como respaldo).
const engines = FAKE ? ['ia', 'local', 'real'] : [iaOk && 'ia', (rsOk || colmapOk) && iaOk && 'real', meshroomOk && 'local'].filter(Boolean);
if (!FAKE && !CHECK && !APP && !engines.length) fail('No está instalada la IA. Abre instalar.bat (y, si quieres usar Meshroom, configura MESHROOM_BATCH en .env).');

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
  await api('/api/worker/heartbeat', { method: 'POST', json: { name: hostname(), engine: FAKE ? 'prueba' : engineLabel(), engines, version: VERSION } }).catch(() => {});
}

/* ---------- Procesado ---------- */

const engineLabel = () => [engines.includes('real') && `3D real (${rsOk ? 'RealityScan' : 'COLMAP'})`, engines.includes('ia') && 'IA (TripoSR)', engines.includes('local') && 'Meshroom'].filter(Boolean).join(' + ') || 'sin motor';

function run(cmd, argv, cwd, label = 'Meshroom', env = process.env) {
  return new Promise((resolveRun, reject) => {
    log(`▶ ${cmd} ${argv.join(' ')}`);
    const child = spawn(cmd, argv, { cwd, windowsHide: true, env });
    let tail = '';
    const onData = (d) => {
      const text = d.toString();
      tail = (tail + text).slice(-4000);
      process.stdout.write(text.replace(/^/gm, '   │ '));
      if (logListeners.size) for (const l of text.split(/\r?\n/)) if (l.trim()) emit(`   │ ${l}`);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => {
      process.stdout.write('\n');
      if (code === 0) return resolveRun(tail);
      const reason = /ERROR: (.+)/.exec(tail)?.[1];
      reject(new Error(reason || `${label} terminó con código ${code}. Últimas líneas:\n${tail.slice(-600)}`));
    });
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
async function optimize(glb, { unlit = false } = {}) {
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(glb);
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) triangles += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
  const ratio = Math.min(1, cfg.maxTriangles / Math.max(1, triangles));
  const steps = [dedup(), flatten(), joinMeshes(), weld()];
  if (ratio < 1) steps.push(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.002 }));
  // Sin cuantizar y con JPEG: así el modelo funciona en todos los visores de realidad aumentada.
  steps.push(prune(), textureCompress({ encoder: sharp, targetFormat: 'jpeg', quality: 92, resize: [cfg.texture, cfg.texture] }));
  await doc.transform(...steps);
  if (unlit) {
    // Fotogrametría: la textura ya trae la luz real de las fotos. Sin iluminar se ve con los colores
    // fotografiados; iluminada otra vez se apaga y se ve de plástico.
    const u = doc.createExtension(KHRMaterialsUnlit).createUnlit();
    for (const m of doc.getRoot().listMaterials()) {
      m.setExtension('KHR_materials_unlit', u).setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1);
    }
  }
  log(`  malla: ${Math.round(triangles).toLocaleString('es-ES')} → ~${Math.round(triangles * ratio).toLocaleString('es-ES')} triángulos`);
  return io.writeBinary(doc);
}

async function aiFromPhotos(photos, outDir) {
  const glbPath = join(outDir, 'plato-ia.glb');
  const started = Date.now();
  log(photos.length > 1 ? `🤖 eligiendo la mejor de ${photos.length} fotos y creando el 3D con IA (TripoSR)…` : '🤖 generando el 3D desde la foto con IA (TripoSR)…');
  const out = await run(cfg.iaPython, [cfg.iaScript, '--entrada', ...photos, '--salida', glbPath, '--resolucion', String(cfg.iaResolution)], dirname(cfg.iaScript), 'La IA');
  const best = Number(/ELEGIDA=(\d+)/.exec(out || '')?.[1] ?? 0);
  log(`  IA terminó en ${Math.round((Date.now() - started) / 1000)} s${photos.length > 1 ? ` (usó la foto ${best + 1})` : ''}`);
  return { glb: await optimize(new Uint8Array(await readFile(glbPath))), bestFrame: best };
}

/** Número de caras de un PLY (lee solo la cabecera). */
async function plyFaceCount(path) {
  const head = (await readFile(path)).subarray(0, 2048).toString('latin1');
  return Number(/element face (\d+)/.exec(head)?.[1] || 0);
}

/** Fotogrametría con COLMAP 4: fotos → cámaras → nube densa → malla → textura → solo el plato. */
/** Quita fotos inservibles (negras al arrancar la cámara, o casi vacías) antes de reconstruir. */
async function dropBadFrames(imagesDir) {
  let dropped = 0;
  for (const f of (await readdir(imagesDir)).sort()) {
    const path = join(imagesDir, f);
    try {
      const { channels } = await sharp(path).stats();
      const mean = channels.slice(0, 3).reduce((a, c) => a + c.mean, 0) / 3;
      const spread = channels.slice(0, 3).reduce((a, c) => a + c.stdev, 0) / 3;
      if (mean < 15 || spread < 6) { await rm(path); dropped += 1; }
    } catch { await rm(path, { force: true }); dropped += 1; }
  }
  if (dropped) log(`  ${dropped} foto${dropped === 1 ? '' : 's'} descartada${dropped === 1 ? '' : 's'} (negra o vacía)`);
}

/**
 * 3D real con RealityScan (línea de comandos, sin ventana):
 *   1) sitúa las fotos, crea la superficie de toda la escena y exporta las cámaras (XMP),
 *   2) nuestra limpieza deja solo el plato (quita la mesa, cierra el lateral),
 *   3) RealityScan pone la textura de las fotos solo al plato,
 *   4) se endereza y se exporta en GLB.
 */
async function realityScan(imagesDir, dir) {
  const rs = join(dir, 'rs');
  await mkdir(rs, { recursive: true });
  const proj = join(rs, 'proyecto.rsproj');
  const quiet = ['-headless', '-silent', rs, '-set', 'appQuitOnError=true'];
  const started = Date.now();
  const step = async (title, args) => {
    const t0 = Date.now();
    log(`📐 ${title}…`);
    await run(cfg.realityscan, [...quiet, ...args, '-quit'], rs, 'RealityScan');
    log(`  ${title}: ${Math.round((Date.now() - t0) / 1000)} s`);
  };
  const py = (title, argv) => { log(`✂ ${title}…`); return run(cfg.iaPython, [join(dirname(cfg.iaScript), 'limpiar_escena.py'), ...argv], dirname(cfg.iaScript), 'La limpieza'); };
  const escena = join(rs, 'escena.obj');
  const plato = join(rs, 'plato.obj');
  const texturado = join(rs, 'plato-textura.obj');
  const analysis = join(rs, 'analisis.json');

  await step('1/3 situando las fotos y creando la superficie (RealityScan)', [
    '-newScene', '-addFolder', imagesDir, '-align', '-selectMaximalComponent', '-exportXMPForSelectedComponent',
    '-setReconstructionRegionAuto', '-calculateNormalModel',
    // (los triángulos de relleno que cierran el volumen los quita limpiar_escena.py;
    // quitarlos aquí con -removeSelectedTriangles hacía fallar el paso de textura)
    '-simplify', String(cfg.rsSceneFaces),
    // El color de cada punto lo saca limpiar_escena.py de las fotos (exportar PLY con color
    // dejaba a RealityScan sin poder texturizar después).
    '-exportSelectedModel', escena, '-save', proj,
  ]);
  if (!existsSync(escena)) throw new Error('RealityScan no generó la superficie (¿se situaron las fotos?). Repite el escaneo con más luz y despacio.');
  await py('dejando solo el plato', ['--modo', 'rs-malla', '--entrada', escena, '--salida', plato, '--camaras', imagesDir, '--analisis', analysis]);
  await step('2/3 textura con los colores reales (RealityScan)', [
    '-load', proj, '-importModel', plato, '-simplify', String(cfg.rsDishFaces), '-unwrap', '-calculateTexture',
    '-exportSelectedModel', texturado,
  ]);
  if (!existsSync(texturado)) throw new Error('RealityScan no pudo poner la textura al plato.');
  const glbPath = join(dir, 'plato-real.glb');
  await py('3/3 enderezando el plato', ['--modo', 'final', '--entrada', texturado, '--salida', glbPath, '--analisis', analysis]);
  log(`  RealityScan completo en ${Math.round((Date.now() - started) / 60000)} min`);
  return optimize(new Uint8Array(await readFile(glbPath)), { unlit: true });
}

async function photogrammetry(imagesDir, dir) {
  const ws = join(dir, 'colmap');
  const db = join(ws, 'database.db');
  const sparse = join(ws, 'sparse');
  const dense = join(ws, 'dense');
  const textured = join(dense, 'textured');
  for (const d of [ws, sparse, dense, textured]) await mkdir(d, { recursive: true });
  const bin = dirname(cfg.colmap);
  const env = { ...process.env, PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`, QT_PLUGIN_PATH: join(bin, '..', 'plugins'), QT_QPA_PLATFORM: 'offscreen' };
  const colmap = async (title, args) => {
    const t0 = Date.now();
    log(`📐 ${title}…`);
    await run(cfg.colmap, args, ws, 'COLMAP', env);
    log(`  ${title}: ${Math.round((Date.now() - t0) / 1000)} s`);
  };
  const started = Date.now();
  await colmap('1/8 puntos clave de cada foto', ['feature_extractor', '--database_path', db, '--image_path', imagesDir, '--ImageReader.single_camera', '1', '--ImageReader.camera_model', 'SIMPLE_RADIAL']);
  await colmap('2/8 relacionando las fotos', ['exhaustive_matcher', '--database_path', db]);
  await colmap('3/8 situando la cámara de cada foto', ['mapper', '--database_path', db, '--image_path', imagesDir, '--output_path', sparse]);
  // Si salen varios modelos, el que más fotos tiene.
  const models = (await readdir(sparse)).filter((m) => existsSync(join(sparse, m, 'images.bin')));
  if (!models.length) throw new Error('No se pudo situar la cámara en las fotos (poco movimiento, poca luz o fotos borrosas).');
  let model = models[0]; let bestSize = 0;
  for (const m of models) { const size = (await readFile(join(sparse, m, 'images.bin'))).length; if (size > bestSize) { bestSize = size; model = m; } }
  const sparseModel = join(sparse, model);
  await colmap('cámaras en texto', ['model_converter', '--input_path', sparseModel, '--output_path', ws, '--output_type', 'TXT']);
  // Fotos corregidas a buena resolución (la textura sale de ellas); la profundidad se calcula más pequeña.
  await colmap('4/8 corrigiendo las fotos', ['image_undistorter', '--image_path', imagesDir, '--input_path', sparseModel, '--output_path', dense, '--output_type', 'COLMAP', '--max_image_size', String(cfg.photoSize)]);
  await colmap('5/8 profundidad de cada foto (GPU)', ['patch_match_stereo', '--workspace_path', dense, '--workspace_format', 'COLMAP', '--PatchMatchStereo.geom_consistency', 'true', '--PatchMatchStereo.max_image_size', String(cfg.denseSize), '--PatchMatchStereo.num_iterations', '3']);
  await colmap('6/8 nube de puntos', ['stereo_fusion', '--workspace_path', dense, '--workspace_format', 'COLMAP', '--input_type', 'geometric', '--StereoFusion.min_num_pixels', '3', '--output_path', join(dense, 'fused.ply')]);
  const py = (title, argv) => { log(`✂ ${title}…`); return run(cfg.iaPython, [join(dirname(cfg.iaScript), 'limpiar_escena.py'), ...argv], dirname(cfg.iaScript), 'La limpieza'); };
  const analysis = join(ws, 'analisis.json');
  // Solo el plato (y un anillo de mesa): toda la resolución de la superficie va al plato.
  await py('buscando el plato en la escena', ['--modo', 'puntos', '--entrada', join(dense, 'fused.ply'), '--salida', join(dense, 'fused-plato.ply'), '--camaras', join(ws, 'images.txt'), '--analisis', analysis]);
  await colmap('7/8 superficie del plato', ['poisson_mesher', '--input_path', join(dense, 'fused-plato.ply'), '--output_path', join(dense, 'meshed.ply'), '--PoissonMeshing.depth', String(cfg.poissonDepth), '--PoissonMeshing.trim', '5']);
  await py('quitando la mesa', ['--modo', 'malla', '--entrada', join(dense, 'meshed.ply'), '--salida', join(dense, 'plato.ply'), '--analisis', analysis]);
  const faces = await plyFaceCount(join(dense, 'plato.ply'));
  let toTexture = join(dense, 'plato.ply');
  if (faces > cfg.textureFaces) {
    await colmap('7/8 aligerando la superficie', ['mesh_simplifier', '--input_path', toTexture, '--output_path', join(dense, 'plato-ligero.ply'), '--MeshSimplification.target_face_ratio', (cfg.textureFaces / faces).toFixed(4)]);
    toTexture = join(dense, 'plato-ligero.ply');
  }
  // Textura solo del plato, a la resolución de las fotos.
  await colmap('8/8 textura con los colores reales', ['mesh_texturer', '--workspace_path', dense, '--input_path', toTexture, '--output_path', textured, '--output_type', 'TXT', '--MeshTextureMapping.atlas_patch_padding', '6', '--MeshTextureMapping.inpaint_radius', '12']);
  const mesh = existsSync(join(textured, 'mesh.ply')) ? join(textured, 'mesh.ply') : await findFile(textured, /\.(obj|ply)$/i);
  if (!mesh) throw new Error(`COLMAP no generó la malla con textura (contenido de ${textured}: ${(await readdir(textured)).join(', ') || 'vacío'})`);
  const glbPath = join(dir, 'plato-real.glb');
  await py('enderezando el plato', ['--modo', 'final', '--entrada', mesh, '--salida', glbPath, '--analisis', analysis]);
  log(`  fotogrametría completa en ${Math.round((Date.now() - started) / 60000)} min`);
  return optimize(new Uint8Array(await readFile(glbPath)), { unlit: true });
}

async function reconstruct(scan, dir) {
  const imagesDir = join(dir, 'fotos');
  const outDir = join(dir, 'salida');
  const cacheDir = join(dir, 'cache');
  await mkdir(imagesDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  log(scan.frames === 1 ? '⬇ descargando la foto del plato…' : `⬇ descargando ${scan.frames} fotos…`);
  const res = await api(`/api/worker/scans/${scan.id}/frames.zip`);
  if (!res.ok) throw new Error(`No se pudieron descargar las fotos (${res.status})`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(imagesDir, name), bytes);

  if (FAKE) {
    log('🧪 modo prueba: no se ejecuta la IA ni Meshroom, se devuelve un modelo de ejemplo');
    return readFile(resolve(here, '../../apps/carta-lab/models/postre.glb'));
  }

  if (scan.engine === 'real') {
    await dropBadFrames(imagesDir);
    try {
      if (rsOk) {
        try {
          return { glb: await realityScan(imagesDir, dir), engineUsed: 'real', note: 'RealityScan' };
        } catch (err) {
          if (!colmapOk) throw err;
          log(`⚠ RealityScan no salió (${err.message.split('\n')[0]}). Se prueba con COLMAP.`);
        }
      }
      return { glb: await photogrammetry(imagesDir, dir), engineUsed: 'real', note: 'COLMAP' };
    } catch (err) {
      log(`⚠ la fotogrametría no salió (${err.message.split('\n')[0]}). Se usa la IA con la mejor foto.`);
      const all = (await readdir(imagesDir)).sort().map((f) => join(imagesDir, f));
      const pick = all.length <= 12 ? all : Array.from({ length: 12 }, (_, i) => all[Math.floor(((i + 0.5) * all.length) / 12)]);
      const out = await aiFromPhotos(pick, outDir);
      return { ...out, bestFrame: all.indexOf(pick[out.bestFrame]), engineUsed: 'ia', note: 'fotogrametría fallida' };
    }
  }

  if (scan.engine === 'ia') {
    const photos = (await readdir(imagesDir)).sort().map((f) => join(imagesDir, f));
    return { ...await aiFromPhotos(photos, outDir), engineUsed: 'ia' };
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

const KIND = { ia: '3D desde la foto con IA', real: '3D real (fotogrametría)', local: 'Meshroom' };

/** Reserva un trabajo (el siguiente o el elegido en la app). null si no hay. */
async function claim(scanId = null) {
  const res = await api('/api/worker/claim', { method: 'POST', json: { engines, scanId } });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`Gastro IQ respondió ${res.status} al pedir trabajo`);
  const scan = await res.json();
  log(`📦 trabajo #${scan.id}: «${scan.dishName}» · ${KIND[scan.engine] || scan.engine} · ${scan.frames} foto${scan.frames === 1 ? '' : 's'} · ${scan.widthCm} cm`);
  return scan;
}

/** Crea el modelo: { glb, bestFrame?, engineUsed? }. */
async function buildResult(scan, dir) {
  await rm(dir, { recursive: true, force: true });
  const out = await reconstruct(scan, dir);
  return out instanceof Uint8Array || Buffer.isBuffer(out) ? { glb: out } : out;
}

/** 3D con IA a partir de las fotos ya descargadas de un trabajo (para «Repetir con IA»). */
async function aiFromJob(dir) {
  const imagesDir = join(dir, 'fotos');
  if (!existsSync(imagesDir)) throw new Error('Ya no están las fotos de este trabajo en el ordenador.');
  const all = (await readdir(imagesDir)).sort().map((f) => join(imagesDir, f));
  const pick = all.length <= 12 ? all : Array.from({ length: 12 }, (_, i) => all[Math.floor(((i + 0.5) * all.length) / 12)]);
  await mkdir(join(dir, 'salida-ia'), { recursive: true });
  const out = await aiFromPhotos(pick, join(dir, 'salida-ia'));
  return { ...out, bestFrame: all.indexOf(pick[out.bestFrame]), engineUsed: 'ia' };
}

/** Sube el modelo a Gastro IQ: aparece en la carta. */
async function publish(scan, out) {
  const form = new FormData();
  form.set('model', new Blob([out.glb], { type: 'model/gltf-binary' }), `escaneo-${scan.id}.glb`);
  form.set('up', scan.engine === 'local' ? cfg.up : 'y'); // la IA y la fotogrametría ya entregan +Y arriba
  if (Number.isInteger(out.bestFrame)) form.set('bestFrame', String(out.bestFrame)); // la foto que usó la IA
  if (out.engineUsed) form.set('engineUsed', out.engineUsed); // «real» o «ia» (respaldo)
  log(`⬆ subiendo modelo (${(out.glb.length / 1048576).toFixed(1)} MB)…`);
  const up = await api(`/api/worker/scans/${scan.id}/result`, { method: 'POST', body: form });
  const body = await up.json().catch(() => ({}));
  if (!up.ok) throw new Error(body.error || `Gastro IQ rechazó el modelo (${up.status})`);
  log(`✅ «${scan.dishName}» ya tiene su modelo 3D en la carta`);
  return body;
}

async function failRemote(scan, message, { discarded = false } = {}) {
  await api(`/api/worker/scans/${scan.id}/fail`, { method: 'POST', json: { error: (message || '').split('\n')[0], discarded } });
}

/** Modo clásico (iniciar.bat): procesa el siguiente y lo publica sin revisión. */
async function processNext() {
  const scan = await claim();
  if (!scan) return false;
  const dir = join(cfg.workDir, `escaneo-${scan.id}`);
  try {
    await publish(scan, await buildResult(scan, dir));
  } catch (err) {
    log(`❌ ${err.message}`);
    await failRemote(scan, err.message).catch(() => {});
  } finally {
    if (!cfg.keepFiles) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return true;
}

/* ---------- Bucle principal ---------- */

console.log(`\nGastro IQ · Motor 3D local v${VERSION}${FAKE ? ' (MODO PRUEBA)' : ''}`);
console.log(`Servidor: ${cfg.url}`);
console.log(FAKE ? 'Motor: modelo de ejemplo (modo prueba)' : `Motor: ${engineLabel()}`);
console.log('Deja esta ventana abierta. Ctrl+C para salir.\n');
await mkdir(cfg.workDir, { recursive: true });
if (REAL_TEST) {
  // Prueba del 3D real sin pasar por el panel: fotos de prueba-real\fotos → prueba-real\resultado-<motor>.glb
  // Por defecto RealityScan (si está instalado); con --colmap, COLMAP. Las fotos se copian: no se tocan.
  // --carpeta=otra: usa otra carpeta de prueba (con su subcarpeta «fotos») junto a este programa.
  const carpeta = process.argv.find((x) => x.startsWith('--carpeta='))?.split('=')[1] || 'prueba-real';
  const base = join(here, carpeta.replace(/[^\w.-]/g, ''));
  const useRs = rsOk && !args.has('--colmap');
  if (!useRs && !colmapOk) fail('No hay motor de 3D real: instala RealityScan o abre instalar.bat (COLMAP).');
  const work = join(cfg.workDir, `prueba-real-${Date.now()}`);
  const fotos = join(work, 'fotos');
  await mkdir(fotos, { recursive: true });
  for (const f of await readdir(join(base, 'fotos'))) if (/\.(jpe?g|png|webp)$/i.test(f)) await writeFile(join(fotos, f), await readFile(join(base, 'fotos', f)));
  const t0 = Date.now();
  try {
    await dropBadFrames(fotos);
    const glb = useRs ? await realityScan(fotos, work) : await photogrammetry(fotos, work);
    const name = `resultado-${useRs ? 'realityscan' : 'colmap'}.glb`;
    await writeFile(join(base, name), glb);
    log(`✅ 3D real (${useRs ? 'RealityScan' : 'COLMAP'}) listo en ${Math.round((Date.now() - t0) / 1000)} s: ${carpeta}\\${name} (${(glb.length / 1e6).toFixed(1)} MB)`);
    process.exit(0);
  } catch (err) {
    log(`✗ ${err.message}`);
    process.exit(1);
  }
}
if (CHECK) {
  const res = await api('/api/worker/heartbeat', { method: 'POST', json: { name: hostname(), engine: engineLabel(), engines, version: VERSION } });
  if (!res.ok) fail(`Gastro IQ respondió ${res.status}`);
  const w = await res.json();
  console.log('✓ Conexión con Gastro IQ correcta. En el panel verás «Conectado ahora».');
  let ready = false;
  if (!iaOk) {
    console.log('✗ IA no instalada: abre instalar.bat.');
  } else {
    let info = {};
    try { info = JSON.parse((await run(cfg.iaPython, [cfg.iaScript, '--comprobar'], dirname(cfg.iaScript), 'La IA').catch((e) => e.message)).trim().split('\n').pop()); } catch { /* se informa abajo */ }
    console.log(info.torch ? `✓ IA instalada (Python ${info.python}, PyTorch ${info.torch})` : `✗ La IA no arranca${info.error ? `: ${info.error}` : ''}. Vuelve a abrir instalar.bat.`);
    console.log(info.cuda ? `✓ Tarjeta gráfica: ${info.gpu} (${info.vram_gb} GB)` : '⚠ No se detecta la tarjeta NVIDIA: funcionará, pero mucho más lento. Actualiza los drivers de NVIDIA.');
    console.log(info.modelo && info.quitar_fondo ? '✓ Modelos de IA descargados' : '✗ Faltan los modelos de IA: vuelve a abrir instalar.bat.');
    ready = Boolean(info.torch && info.modelo && info.quitar_fondo);
  }
  console.log(rsOk ? `✓ RealityScan instalado: ${cfg.realityscan}` : '· RealityScan no instalado (opcional, mejor calidad): instálalo desde el Epic Games Launcher.');
  console.log(colmapOk ? '✓ COLMAP instalado: 3D real desde vídeo' : '⚠ COLMAP no instalado: solo IA desde la foto. Abre instalar.bat para el 3D real.');
  if (meshroomOk) console.log(`✓ Meshroom (opcional) encontrado: ${cfg.meshroom}`);
  console.log(`  Trabajos esperando en cola: ${w.waiting}`);
  console.log(ready ? '\nTodo listo: abre iniciar.bat y déjalo abierto.\n' : '');
  process.exit(ready ? 0 : 1);
}
if (APP) {
  const { startApp } = await import('./app/servidor.mjs');
  await startApp({
    cfg, api, heartbeat, engines, engineLabel, version: VERSION, here, iaOk, colmapOk,
    claim, buildResult, aiFromJob, publish, failRemote, log, onLog: (fn) => { logListeners.add(fn); return () => logListeners.delete(fn); },
    problem: () => problem, openWindow: !args.has('--sin-ventana'), port: Number(process.env.APP_PUERTO) || 4545,
  });
} else {
await heartbeat();
log('✓ conectado con Gastro IQ. Esperando platos (fotos o grabaciones) desde el panel…');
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
    if (!worked) log('No hay trabajos en cola. En el panel, pulsa «3D» en un plato y elige «Desde la foto».');
    break;
  }
  if (!worked) await new Promise((r) => setTimeout(r, cfg.pollSeconds * 1000));
}
clearInterval(beat);
if (ONCE) log('Terminado.');
}
