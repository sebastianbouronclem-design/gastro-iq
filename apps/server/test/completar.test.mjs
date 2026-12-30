// Completar un 3D con unas pocas fotos más, volver a calcularlo y adelantar la descarga mientras se envían.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/base/db.mjs';

const glb = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));
const jpg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#987' } }).jpeg().toBuffer();
const J = { 'Content-Type': 'application/json' }, site = '/r/miraflores', D = `${site}/api/admin/dishes/ceviche`, C = `${site}/api/admin/capturas`;
let base; let server; let chef; let token;
const call = (path, who = '', method = 'GET', body) => fetch(base + path, { method, headers: { Origin: base, Cookie: who, ...(body && !(body instanceof FormData) ? J : {}) }, body: body instanceof FormData || !body ? body : JSON.stringify(body) });
const motor = (path, body) => fetch(`${base}/api/worker/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body && !(body instanceof FormData) ? J : {}) }, body: body instanceof FormData || !body ? body : JSON.stringify(body) });
const ok = async (r, status = 200) => { r = await r; assert.equal(r.status, status, await r.clone().text()); return r.status === 204 ? null : r.json(); };
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const cookie = (r) => r.headers.get('set-cookie').split(';')[0];
const plato = async () => (await ok(call(`${site}/api/admin/dishes`, chef))).dishes[0];
const beat = (fotos) => ok(motor('heartbeat', { name: 'pc', engines: ['real', 'ia'], fotos }));
async function fotos(id, n, desde = 0) {
  for (let i = desde; i < n; i += 6) { const f = new FormData(); f.set('offset', String(i)); for (let k = i; k < Math.min(n, i + 6); k++) f.append('fotos', new Blob([jpg], { type: 'image/jpeg' }), 'f.jpg'); await ok(call(`${C}/${id}/fotos`, chef, 'POST', f)); }
}
async function entregar(likeness) {
  const [job] = (await ok(motor('queue'))).pending;
  const claimed = await ok(motor('claim', { engines: ['real'], scanId: job.id }));
  const f = form({ engineUsed: 'real', measured: 'true', automatic: 'true', usage: JSON.stringify({ id: crypto.randomUUID(), engine: 'RealityScan', seconds: 90, score: 90, likeness }) });
  f.set('model', new Blob([glb]), 'm.glb');
  return { claimed, out: await ok(motor(`scans/${job.id}/result`, f)) };
}

before(async () => {
  server = (await createApp({ DATABASE_URL: 'pglite:memory', SEED: 'false', SESSION_SECRET: 'solo-pruebas', ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1' })).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const root = cookie(await call('/api/admin/login', '', 'POST', { email: 'admin@giq.pe', password: 'clave-raiz-1' }));
  const made = await ok(call('/api/admin/restaurants', root, 'POST', { slug: 'miraflores', name: 'Miraflores', email: 'chef@giq.pe' }), 201);
  chef = cookie(await call(`${site}/api/admin/invite`, '', 'POST', { code: made.link.split('=')[1], password: 'clave-chef-1' }));
  token = (await ok(call('/api/admin/worker/token', root, 'POST'))).token;
  await ok(call('/api/admin/restaurants/miraflores/motor', root, 'PUT', { enabled: true }));
  await beat([]);
  await ok(call(`${site}/api/admin/dishes`, chef, 'POST', form({ name: 'Ceviche', price: '42', allergens: 'pescado' })), 201);
});
after(async () => { server.close(); await closeDb(); });

let primero;
test('el motor ve las fotos mientras llegan y no puede reservar lo que no ha terminado', async () => {
  const { id } = await ok(call(`${D}/captura`, chef, 'POST'), 201);
  await fotos(id, 12);
  const { uploading, pending } = await ok(motor('queue'));
  assert.deepEqual([uploading.length, uploading[0].frames, pending.length], [1, 12, 0]);
  primero = uploading[0].id;
  assert.equal((await motor(`scans/${primero}/frames/11`)).status, 200);
  assert.equal((await motor(`scans/${primero}/frames/12`)).status, 404);
  assert.equal((await motor('claim', { engines: ['real'], scanId: primero })).status, 204);
  await fotos(id, 24, 12);
  await ok(call(`${C}/${id}/listo`, chef, 'POST', { expected: 24, mat: 'A2', matScale: 0.97 }), 202);
  await entregar(70);
  assert.equal((await plato()).draft.likeness, 70);
});

test('solo se puede completar si la laptop conserva las fotos', async () => {
  assert.equal((await plato()).reusable, null);
  assert.equal((await call(`${D}/captura`, chef, 'POST', { completar: true })).status, 409);
  assert.equal((await call(`${D}/recalcular`, chef, 'POST')).status, 409);
  await beat([1, primero]); // el 1 es de la raíz: no se confunde con el escaneo 1 del local
  assert.deepEqual((await plato()).reusable, { id: primero % 1e9, mat: 'A2' });
  const w = await ok(call(`${site}/api/admin/worker`, chef));
  assert.equal(w.machine.fotos, undefined, 'el local no ve los números de escaneos de otros');
});

test('completar: pocas fotos, mismo tapete y escala, y nada cambia hasta aceptarlo', async () => {
  const { id } = await ok(call(`${D}/captura`, chef, 'POST', { completar: true }), 201);
  await fotos(id, 3);
  assert.equal((await call(`${C}/${id}/listo`, chef, 'POST', { expected: 3 })).status, 400);
  await fotos(id, 10, 3);
  assert.equal((await ok(call(`${C}/${id}/listo`, chef, 'POST', { expected: 10 }), 202)).engine, 'real');
  const antes = (await plato()).draft.model;
  const { claimed, out } = await entregar(84);
  assert.deepEqual([claimed.base, claimed.frames, claimed.mat, Math.round(claimed.matScale * 100), claimed.review], [primero, 10, 'A2', 97, true]);
  assert.equal(out.pending, true);
  const d = await plato();
  assert.equal(d.draft.likeness, 84); assert.notEqual(d.draft.model, antes); assert.equal(d.model, null);
});

test('si con las fotos nuevas empeora, se queda el que había', async () => {
  await ok(call(`${D}/recalcular`, chef, 'POST'), 202);
  assert.equal((await call(`${D}/recalcular`, chef, 'POST')).status, 409, 'una vez cada vez');
  const antes = (await plato()).draft.model;
  const { claimed, out } = await entregar(71);
  assert.deepEqual([claimed.frames, out.kept], [0, true]);
  const d = await plato();
  assert.equal(d.draft.model, antes); assert.match(d.scanError, /no mejoró/);
});

test('el motivo del motor llega tal cual al restaurante cuando son las fotos', async () => {
  const pedir = async (body) => { await ok(call(`${D}/recalcular`, chef, 'POST'), 202); const [job] = (await ok(motor('queue'))).pending; await ok(motor('claim', { engines: ['real'], scanId: job.id })); await ok(motor(`scans/${job.id}/fail`, body)); return (await plato()).scanError; };
  assert.equal(await pedir({ error: 'Faltan fotos de la parte de atrás del plato.', capture: true }), 'Faltan fotos de la parte de atrás del plato.');
  assert.doesNotMatch(await pedir({ error: 'C:\\ruta\\interna falló' }), /ruta/);
});
