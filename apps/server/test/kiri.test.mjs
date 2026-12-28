// Integración con KIRI Engine contra un servidor KIRI simulado (no gasta créditos reales).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/base/db.mjs';

const KEY = 'kiri-clave-de-prueba-123456';
let kiriServer; let kiriBase; let server; let base; let cookie = '';
const calls = []; let status = 0; let balance = 10;

before(async () => {
  const glb = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));
  const zip = zipSync({ 'modelo/textura.png': new Uint8Array([1, 2, 3]), 'modelo/escaneo.glb': new Uint8Array(glb) });
  kiriServer = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    calls.push({ path: url.pathname, auth: req.headers.authorization });
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${KEY}` && url.pathname !== '/zip') return send(401, { code: 401, ok: false });
    if (url.pathname === '/v1/open/balance') return send(200, { code: 0, ok: true, data: { balance } });
    if (url.pathname === '/v1/open/photo/image') {
      let size = 0; for await (const c of req) size += c.length;
      if (balance <= 0) return send(403, { code: 403, ok: false });
      balance -= 1;
      calls.at(-1).bytes = size;
      return send(200, { code: 0, ok: true, data: { serialize: `ser-${calls.length}`, calculateType: 1 } });
    }
    if (url.pathname === '/v1/open/model/getStatus') return send(200, { code: 0, ok: true, data: { serialize: url.searchParams.get('serialize'), status } });
    if (url.pathname === '/v1/open/model/getModelZip') return send(200, { code: 0, ok: true, data: { serialize: url.searchParams.get('serialize'), modelUrl: `${kiriBase}/zip` } });
    if (url.pathname === '/zip') { res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end(Buffer.from(zip)); }
    send(404, { ok: false });
  });
  await new Promise((r) => kiriServer.listen(0, r));
  kiriBase = `http://127.0.0.1:${kiriServer.address().port}`;
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave-panel', SESSION_SECRET: 'secreto', KIRI_BASE_URL: kiriBase });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave-panel' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); kiriServer.close(); await closeDb(); });

const api = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, Origin: base, ...(opts.headers || {}) } });
const putJson = (path, body) => api(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function frames(n) {
  const jpg = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#aa7744' } }).jpeg().toBuffer();
  const form = new FormData();
  for (let i = 0; i < n; i++) form.append('frames', new Blob([jpg], { type: 'image/jpeg' }), `f${i}.jpg`);
  form.set('widthCm', '27'); form.set('heightCm', '7'); form.set('engine', 'kiri');
  return form;
}

test('sin clave de KIRI no se puede escanear', async () => {
  const info = await (await api('/api/admin/kiri')).json();
  assert.equal(info.configured, false);
  assert.equal(info.monthlyLimit, 10);
  const res = await api('/api/admin/dishes/pizza/scan', { method: 'POST', body: await frames(20) });
  assert.equal(res.status, 409);
});

test('guardar la clave: se comprueba con KIRI, se cifra y nunca se devuelve', async () => {
  assert.equal((await putJson('/api/admin/kiri', { apiKey: 'kiri-clave-mala-000' })).status, 409);
  const res = await putJson('/api/admin/kiri', { apiKey: KEY });
  const info = await res.json();
  assert.equal(res.status, 200, JSON.stringify(info));
  assert.equal(info.configured, true);
  assert.equal(info.keyHint, '…3456');
  assert.equal(info.balance, 10);
  assert.ok(!JSON.stringify(info).includes(KEY));
});

test('menos de 20 fotos o sin medida: rechazado sin gastar créditos', async () => {
  const before = calls.filter((c) => c.path === '/v1/open/photo/image').length;
  assert.equal((await api('/api/admin/dishes/pizza/scan', { method: 'POST', body: await frames(10) })).status, 400);
  const f = await frames(20); f.delete('widthCm');
  assert.equal((await api('/api/admin/dishes/pizza/scan', { method: 'POST', body: f })).status, 400);
  assert.equal(calls.filter((c) => c.path === '/v1/open/photo/image').length, before);
});

test('escaneo completo: envío, espera, descarga del ZIP y modelo a tamaño real en el plato', async () => {
  const res = await api('/api/admin/dishes/pizza/scan', { method: 'POST', body: await frames(24) });
  assert.equal(res.status, 202, await res.clone().text());
  const sent = calls.find((c) => c.path === '/v1/open/photo/image');
  assert.equal(sent.auth, `Bearer ${KEY}`);
  assert.ok(sent.bytes > 24 * 1000);

  assert.equal((await api('/api/admin/dishes/pizza/scan', { method: 'POST', body: await frames(20) })).status, 409, 'un escaneo a la vez por plato');

  status = 0;
  let scans = await (await api('/api/admin/scans?dish=pizza')).json();
  assert.equal(scans[0].status, 'procesando');

  status = 2;
  scans = await (await api('/api/admin/scans?dish=pizza')).json();
  assert.equal(scans[0].status, 'listo', JSON.stringify(scans[0]));
  const list = await (await api('/api/admin/dishes')).json();
  const pizza = list.dishes.find((d) => d.id === 'pizza');
  assert.equal(pizza.modelStatus, 'escaneado');
  assert.equal(pizza.scanStatus, 'listo');
  assert.equal(pizza.dimensions.widthCm, 27);
  const menu = await (await fetch(`${base}/menu.json`)).json();
  const glb = await fetch(`${base}/${menu.dishes.find((d) => d.id === 'pizza').model}`);
  assert.equal(glb.status, 200);
});

test('KIRI marca el escaneo como fallido: se informa con un mensaje claro', async () => {
  status = 1;
  assert.equal((await api('/api/admin/dishes/hamburguesa/scan', { method: 'POST', body: await frames(20) })).status, 202);
  const scans = await (await api('/api/admin/scans?dish=hamburguesa')).json();
  assert.equal(scans[0].status, 'fallido');
  assert.match(scans[0].error, /más luz/);
});

test('límite mensual: al alcanzarlo se bloquea sin llamar a KIRI', async () => {
  assert.equal((await putJson('/api/admin/kiri', { monthlyLimit: 2 })).status, 200);
  const before = calls.filter((c) => c.path === '/v1/open/photo/image').length;
  const res = await api('/api/admin/dishes/sushi/scan', { method: 'POST', body: await frames(20) });
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /límite de 2/);
  assert.equal(calls.filter((c) => c.path === '/v1/open/photo/image').length, before);
});

test('sin saldo en KIRI: mensaje de créditos agotados', async () => {
  assert.equal((await putJson('/api/admin/kiri', { monthlyLimit: 50 })).status, 200);
  balance = 0;
  const res = await api('/api/admin/dishes/sushi/scan', { method: 'POST', body: await frames(20) });
  assert.equal(res.status, 402);
  assert.match((await res.json()).error, /créditos/);
});

test('el webhook solo despierta la sincronización y responde 200', async () => {
  const res = await fetch(`${base}/api/kiri/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"status":2,"serialize":"falso"}' });
  assert.equal(res.status, 200);
});
