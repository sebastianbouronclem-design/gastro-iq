// Recorrido completo sin RealityScan ni laptop: node test/simulacion/recorrido.mjs  (necesita las dependencias de apps/server y el Python del motor)
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createApp } from '../../../../apps/server/server.mjs';
import { closeDb } from '../../../../apps/server/lib/base/db.mjs';

const here = dirname(fileURLToPath(import.meta.url)), motorDir = join(here, '..', '..');
const dir = await mkdtemp(join(tmpdir(), 'recorrido-'));
const python = process.env.IA_PYTHON || '/usr/bin/env';
for (const m of ['completa', 'media', 'extra']) execFileSync('python3', [join(here, 'fotos.py'), dir, m]);
const server = (await createApp({ DATABASE_URL: 'pglite:memory', SEED: 'false', SESSION_SECRET: 'x', ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1' })).listen(0);
const base = `http://127.0.0.1:${server.address().port}`, site = '/r/local', C = `${site}/api/admin/capturas`, D = `${site}/api/admin/dishes/tabla`;
const call = async (path, who = '', method = 'GET', body, status) => { const f = body instanceof FormData; const r = await fetch(base + path, { method, headers: { Origin: base, Cookie: who, ...(body && !f ? { 'Content-Type': 'application/json' } : {}) }, body: f || !body ? body : JSON.stringify(body) }); if (status) assert.equal(r.status, status, `${path} ${await r.clone().text()}`); return r; };
const cookie = (r) => r.headers.get('set-cookie').split(';')[0];
const root = cookie(await call('/api/admin/login', '', 'POST', { email: 'a@b.pe', password: 'clave-raiz-1' }));
const made = await (await call('/api/admin/restaurants', root, 'POST', { slug: 'local', name: 'Local', email: 'c@d.pe' })).json();
const chef = cookie(await call(`${site}/api/admin/invite`, '', 'POST', { code: made.link.split('=')[1], password: 'clave-chef-1' }));
const { token } = await (await call('/api/admin/worker/token', root, 'POST')).json();
await call('/api/admin/restaurants/local/motor', root, 'PUT', { enabled: true }, 200);
const f = new FormData(); for (const [k, v] of Object.entries({ name: 'Tabla', price: '30', noAllergens: 'true' })) f.set(k, v);
await call(`${site}/api/admin/dishes`, chef, 'POST', f, 201);

let salida = '', app;
async function encender(extra = {}) {
  app = spawn(process.execPath, [join(motorDir, 'motor.mjs'), '--app', '--sin-ventana'], { cwd: motorDir, env: { ...process.env, GASTRO_URL: base, GASTRO_WORKER_TOKEN: token, WORK_DIR: join(dir, 'motor'), HISTORIAL_DIR: join(dir, 'escaneos'), REALITYSCAN: join(here, 'realityscan.py'), COLMAP: '/no/existe', IA_PYTHON: process.env.IA_PYTHON || execFileSync('which', ['python3']).toString().trim(), SIM_DIR: dir, APP_PUERTO: '4599', HORARIO: '0-24', COPIAS_DIR: join(dir, 'copias'), ...extra } });
  for (const s of [app.stdout, app.stderr]) s.on('data', (d) => { salida += d; });
  await hasta(async () => (await fetch('http://127.0.0.1:4599/api/estado').catch(() => null))?.ok);
  await fetch('http://127.0.0.1:4599/api/ajustes', { method: 'POST', headers: { 'X-Gastro-App': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ auto: true, autoPublish: true, copias: false }) });
}
const apagar = () => new Promise((ok) => { app.once('exit', ok); app.kill(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(fn, s = 240) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > s * 1000) throw new Error(`Tiempo agotado\n${salida.slice(-3500)}`); await sleep(400); } }
const plato = async () => (await (await call(`${site}/api/admin/dishes`, chef)).json()).dishes[0];
async function escanear(modo, { completar, pausa } = {}) {
  const { id } = await (await call(`${D}/captura`, chef, 'POST', { completar }, 201)).json();
  const names = (await readdir(join(dir, modo))).sort();
  for (let i = 0; i < names.length; i += 6) { const b = new FormData(); b.set('offset', String(i)); for (const n of names.slice(i, i + 6)) b.append('fotos', new Blob([await readFile(join(dir, modo, n))], { type: 'image/jpeg' }), n); await call(`${C}/${id}/fotos`, chef, 'POST', b, 200); }
  if (pausa) await pausa();
  await call(`${C}/${id}/listo`, chef, 'POST', { expected: names.length, mat: 'A2', matScale: 1 }, 202);
}
const libre = () => hasta(async () => { const d = await plato(); return ['listo', 'fallido'].includes(d.scanStatus) && d; });
try {
  await encender();
  await escanear('completa', { pausa: () => hasta(async () => (await readdir(join(dir, 'motor', 'app'))).some((n) => n.startsWith('adelanto-')) && (await readdir(join(dir, 'motor', 'app', (await readdir(join(dir, 'motor', 'app'))).find((n) => n.startsWith('adelanto-'))))).length === 52) });
  let d = await libre();
  assert.equal(d.scanStatus, 'listo', d.scanError + salida.slice(-3000)); assert.match(salida, /52 ya estaban aquí/);
  assert.ok(Math.abs(d.draft.widthCm - 32) < .5 && Math.abs(d.draft.depthCm - 18) < .5, JSON.stringify(d.draft)); assert.equal(d.draft.medido, true);
  console.log('✓ escaneo completo con las fotos adelantadas:', d.draft.widthCm, '×', d.draft.depthCm, 'cm');
  await hasta(async () => (await plato()).reusable, 90);
  await escanear('extra', { completar: true });
  d = await libre(); console.log('✓ completar:', d.scanStatus, d.scanError || '', /52 fotos del escaneo anterior y 10 nuevas/.test(salida)); assert.match(salida, /52 fotos del escaneo anterior y 10 nuevas/); assert.match(salida, /fotos situadas: 62 de 62/);
  const t = Date.now(); await escanear('media'); d = await libre();
  assert.equal(d.scanStatus, 'fallido'); assert.match(d.scanError, /Faltan fotos del lado .* del plato/); console.log(`✓ vuelta incompleta avisada en ${((Date.now() - t) / 1000).toFixed(0)} s sin calcular la superficie: ${d.scanError}`);
  await apagar(); await encender({ RS_ZONA: '1' });
  await escanear('completa'); d = await libre(); assert.equal(d.scanStatus, 'listo', d.scanError); assert.ok(Math.abs(d.draft.widthCm - 32) < .5);
  const caras = (await readFile(join(dir, 'caras.txt'), 'utf8')).trim().split('\n').map(Number); console.log('✓ solo la zona del tapete: triángulos de la escena', caras[0], '→', caras.at(-1)); assert.ok(caras.at(-1) < .4 * caras[0]);
  await apagar(); await encender({ SIM_FALLA: 'superficie' });
  await escanear('completa'); d = await libre(); assert.equal(d.scanStatus, 'listo', d.scanError); assert.match(salida, /se repite el cálculo de una sola vez/); console.log('✓ si falla el cálculo en dos pasos, se repite como antes');
} catch (err) { console.error(err.message, '\n', salida.slice(-2500)); process.exitCode = 1; } finally { await apagar(); server.close(); await closeDb(); await rm(dir, { recursive: true, force: true }); }
process.exit();
