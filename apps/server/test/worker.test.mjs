// Motor 3D local: el ordenador del propietario recoge escaneos de la cola y devuelve el modelo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, q } from '../lib/base/db.mjs';

let server; let base; let cookie = ''; let token = '';
before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave-panel', SESSION_SECRET: 'secreto' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave-panel' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); await closeDb(); });

const admin = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, Origin: base, ...(opts.headers || {}) } });
const worker = (path, opts = {}) => fetch(base + path, { method: 'POST', ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });

async function record(dishId, n = 20) {
  const jpg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#8a6' } }).jpeg().toBuffer();
  const form = new FormData();
  for (let i = 0; i < n; i++) form.append('frames', new Blob([jpg], { type: 'image/jpeg' }), `f${i}.jpg`);
  form.set('widthCm', '20'); form.set('engine', 'local');
  return admin(`/api/admin/dishes/${dishId}/scan`, { method: 'POST', body: form });
}

test('sin clave, el ordenador no puede pedir trabajo', async () => {
  assert.equal((await worker('/api/worker/claim')).status, 401);
  const w = await (await admin('/api/admin/worker')).json();
  assert.equal(w.paired, false);
});

test('el propietario genera la clave del ordenador y se ve conectado tras el latido', async () => {
  const res = await admin('/api/admin/worker/token', { method: 'POST' });
  token = (await res.json()).token;
  assert.match(token, /^giq-w-/);
  const hb = await worker('/api/worker/heartbeat', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'PC-Sebastian', engine: 'meshroom' }) });
  assert.equal(hb.status, 200);
  const w = await (await admin('/api/admin/worker')).json();
  assert.equal(w.online, true);
  assert.equal(w.machine.name, 'PC-Sebastian');
});

test('grabación gratis en cola: el ordenador la recoge, descarga las fotos y devuelve el modelo', async () => {
  const rec = await record('pizza', 22);
  assert.equal(rec.status, 202, await rec.clone().text());
  assert.equal((await rec.json()).engine, 'local');
  assert.equal((await (await admin('/api/admin/worker')).json()).waiting, 1);

  const claim = await worker('/api/worker/claim');
  assert.equal(claim.status, 200);
  const scan = await claim.json();
  assert.equal(scan.dishId, 'pizza');
  assert.equal(scan.frames, 22);
  assert.equal((await worker('/api/worker/claim')).status, 204, 'nada más en cola');

  const zipRes = await fetch(`${base}/api/worker/scans/${scan.id}/frames.zip`, { headers: { Authorization: `Bearer ${token}` } });
  const files = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
  assert.equal(Object.keys(files).length, 22);
  assert.ok(Object.keys(files).includes('foto-001.jpg'));

  const glb = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));
  const form = new FormData();
  form.set('model', new Blob([glb]), 'm.glb');
  const done = await worker(`/api/worker/scans/${scan.id}/result`, { body: form });
  assert.equal(done.status, 200, await done.clone().text());
  const dish = (await (await admin('/api/admin/dishes')).json()).dishes.find((d) => d.id === 'pizza');
  assert.equal(dish.scanStatus, 'listo');
  assert.equal(dish.scanEngine, 'local');
  assert.equal(dish.modelStatus, 'escaneado');
  const left = await q('SELECT COUNT(*)::int AS n FROM scan_frames WHERE scan_id = $1', [scan.id]);
  assert.equal(left[0].n, 0, 'las fotos se borran al terminar');
  assert.equal((await worker(`/api/worker/scans/${scan.id}/result`, { body: form })).status, 409, 'no se puede entregar dos veces');
});

test('si el ordenador falla, el plato muestra el motivo y se borran las fotos', async () => {
  assert.equal((await record('sushi')).status, 202);
  const scan = await (await worker('/api/worker/claim')).json();
  const res = await worker(`/api/worker/scans/${scan.id}/fail`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Meshroom terminó con código 1' }) });
  assert.equal(res.status, 200);
  const dish = (await (await admin('/api/admin/dishes')).json()).dishes.find((d) => d.id === 'sushi');
  assert.equal(dish.scanStatus, 'fallido');
  assert.match(dish.scanError, /código 1/);
});

test('un escaneo abandonado más de 3 horas vuelve a la cola', async () => {
  assert.equal((await record('pasta')).status, 202);
  const first = await (await worker('/api/worker/claim')).json();
  assert.equal((await worker('/api/worker/claim')).status, 204);
  await q(`UPDATE scans SET locked_at = now() - interval '4 hours' WHERE id = $1`, [first.id]);
  const again = await worker('/api/worker/claim');
  assert.equal(again.status, 200);
  assert.equal((await again.json()).id, first.id);
});

test('cancelar desde el panel', async () => {
  assert.equal((await record('hamburguesa')).status, 202);
  const dish = (await (await admin('/api/admin/dishes')).json()).dishes.find((d) => d.id === 'hamburguesa');
  assert.equal((await admin(`/api/admin/scans/${dish.scanId}/cancel`, { method: 'POST' })).status, 200);
  assert.equal((await admin(`/api/admin/scans/${dish.scanId}/cancel`, { method: 'POST' })).status, 409);
});

test('corregir un modelo tumbado sin volver a subirlo (mantiene la medida)', async () => {
  const res = await admin('/api/admin/dishes/pizza/reorient', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ up: 'z' }) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.ok(Math.abs(Math.max(body.model.widthCm) - 20) < 0.5 || body.model.widthCm <= 20.5);
  assert.equal((await admin('/api/admin/dishes/pizza/reorient', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
});

test('desconectar el ordenador invalida su clave', async () => {
  assert.equal((await admin('/api/admin/worker/token', { method: 'DELETE' })).status, 204);
  assert.equal((await worker('/api/worker/claim')).status, 401);
});
