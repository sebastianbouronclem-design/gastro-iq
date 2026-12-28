// Flujo del restaurante: alérgenos, soles, modelo en borrador, vajilla, recuperación de cuenta, dos pasos y actividad.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, q } from '../lib/base/db.mjs';
import { codeAt, checkCode, base32 } from '../lib/acceso/dos-pasos.mjs';

const glb = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));
const J = { 'Content-Type': 'application/json' };
let base; let server; let root; let owner; let token; const site = '/r/miraflores';
const call = (path, cookie = '', method = 'GET', body) => fetch(base + path, {
  method, headers: { Origin: base, Cookie: cookie, ...(body && !(body instanceof FormData) ? J : {}) },
  body: body instanceof FormData || !body ? body : JSON.stringify(body), redirect: 'manual' });
const cookie = (r) => r.headers.get('set-cookie').split(';')[0];
const motor = (path, body) => fetch(`${base}/api/worker/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body && !(body instanceof FormData) ? J : {}) },
  body: body instanceof FormData || !body ? body : JSON.stringify(body) });
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const dish = async () => (await (await call(`${site}/api/admin/dishes`, owner)).json()).dishes[0];

before(async () => {
  server = (await createApp({ DATABASE_URL: 'pglite:memory', SEED: 'false', SESSION_SECRET: 'solo-pruebas', ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1' })).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  root = cookie(await call('/api/admin/login', '', 'POST', { email: 'admin@giq.pe', password: 'clave-raiz-1' }));
  const made = await (await call('/api/admin/restaurants', root, 'POST', { slug: 'miraflores', name: 'Cevichería Miraflores', email: 'chef@giq.pe' })).json();
  owner = cookie(await call(`${site}/api/admin/invite`, '', 'POST', { code: made.link.split('=')[1], password: 'clave-chef-1' }));
  token = (await (await call('/api/admin/worker/token', root, 'POST')).json()).token;
  assert.equal((await call('/api/admin/restaurants/miraflores/motor', root, 'PUT', { enabled: true })).status, 200);
  await motor('heartbeat', { name: 'pc', engines: ['real', 'ia'] });
});
after(async () => { server.close(); await closeDb(); });

test('altas solo por invitación y cabeceras de seguridad', async () => {
  assert.equal((await call('/api/admin/register', '', 'POST', { email: 'x@y.pe', password: '12345678' })).status, 403);
  assert.equal((await call('/registro')).headers.get('location'), '/restaurantes.html');
  const r = await call('/');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'.*object-src 'none'/);
});

test('la carta nueva sale en soles y no se publica un plato sin confirmar los alérgenos', async () => {
  const path = `${site}/api/admin/dishes`;
  const bad = await call(path, owner, 'POST', form({ name: 'Ceviche', price: '42' }));
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /alérgenos/);
  assert.equal((await call(path, owner, 'POST', form({ name: 'Ceviche', price: '42', published: 'false' }))).status, 201);
  assert.equal((await call(`${path}/ceviche/published`, owner, 'PATCH', { published: true })).status, 400);
  assert.equal((await call(`${path}/ceviche`, owner, 'PUT', form({ name: 'Ceviche', price: '42', allergens: 'pescado' }))).status, 200);
  const menu = await (await call(`${site}/menu.json`)).json();
  assert.equal(menu.restaurant.currency, 'PEN');
  assert.equal(menu.restaurant.locale, 'es-PE');
  assert.deepEqual([menu.dishes[0].allergensKnown, menu.dishes[0].allergens], [true, ['pescado']]);
  assert.equal((await call(`${site}/api/admin/settings`, owner, 'PUT', { name: 'Cevichería', currency: 'BTC' })).status, 400);
});

async function scan({ measured = true, likeness = 82, plate, automatic = true } = {}) {
  const { id } = await (await call(`${site}/api/admin/dishes/ceviche/captura`, owner, 'POST')).json();
  const jpg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#987' } }).jpeg().toBuffer();
  for (let i = 0; i < 24; i += 6) {
    const f = new FormData(); f.set('offset', String(i));
    for (let k = 0; k < 6; k++) f.append('fotos', new Blob([jpg], { type: 'image/jpeg' }), 'f.jpg');
    assert.equal((await call(`${site}/api/admin/capturas/${id}/fotos`, owner, 'POST', f)).status, 200);
  }
  assert.equal((await call(`${site}/api/admin/capturas/${id}/listo`, owner, 'POST', { expected: 24, mat: 'A2', matScale: 0.97 })).status, 202);
  const [job] = (await (await motor('queue')).json()).pending;
  const claimed = await (await motor('claim', { engines: ['real'], scanId: job.id })).json();
  const photo = await motor(`scans/${job.id}/frames/23`);
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), jpg, 'cada foto llega sin recomprimir');
  assert.equal((await motor(`scans/${job.id}/frames/24`)).status, 404);
  const f = form({ engineUsed: 'real', measured: String(measured), automatic: String(automatic),
    usage: JSON.stringify({ id: crypto.randomUUID(), engine: 'RealityScan', seconds: 90, score: 90, likeness, matErrorMm: 0.4 }) });
  f.set('model', new Blob([glb]), 'm.glb');
  if (plate) f.set('plate', JSON.stringify(plate));
  const r = await motor(`scans/${job.id}/result`, f);
  return { claimed, r, id: job.id };
}

test('tapete: el modelo medido no se reescala, espera la aprobación y enseña la vajilla del local', async () => {
  const plate = { widthCm: 27, depthCm: 27.1, heightCm: 2.4, n: 2, cobertura: 0.9, arriba: [[0.8, 0.6], [0.95, 0.9], [1, 0.95]], lateral: [[1, 0.9], [0.7, 0.2], [0.55, 0]] };
  const { claimed, r } = await scan({ plate });
  assert.deepEqual([claimed.mat, Math.round(claimed.matScale * 100), claimed.plates], ['A2', 97, []]);
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual([body.pending, body.plate.known, body.plate.name], [true, false, 'Plato de 27,1 cm']);
  let d = await dish();
  assert.equal(d.model, null, 'la carta no cambia sola');
  assert.equal(d.poster, null, 'las fotos con el tapete no acaban en la carta');
  assert.equal(d.draft.likeness, 82);
  assert.ok(Math.abs(d.draft.widthCm - 20) < 0.5, 'conserva la medida del modelo, no la de la ficha');
  assert.equal((await call(`${site}/api/admin/dishes/ceviche/modelo/aprobar`, owner, 'POST')).status, 200);
  d = await dish();
  assert.ok(d.model && !d.draft && !d.canRestore);
  assert.match(d.sizeLabel, /cm de alto/);
  const first = d.model;

  const again = await scan({ plate: { ...plate, widthCm: 27.2 } });
  assert.equal(again.claimed.plates.length, 1, 'el motor recibe la vajilla conocida');
  assert.equal((await again.r.json()).plate.known, true);
  assert.equal((await call(`${site}/api/admin/dishes/ceviche/modelo/rechazar`, owner, 'POST')).status, 200);
  assert.equal((await dish()).model, first, 'rechazar conserva el modelo publicado');

  await scan({});
  await call(`${site}/api/admin/dishes/ceviche/modelo/aprobar`, owner, 'POST');
  d = await dish();
  assert.notEqual(d.model, first);
  assert.equal(d.canRestore, true);
  await call(`${site}/api/admin/dishes/ceviche/modelo/anterior`, owner, 'POST');
  assert.equal((await dish()).model, first, 'se puede volver al anterior');
  assert.equal((await call(`${site}/${first}`)).status, 200);
});

test('sin nadie delante no se envía un modelo que no se parece a sus fotos', async () => {
  const { r, id } = await scan({ likeness: 41 });
  assert.equal(r.status, 409);
  assert.equal((await motor(`scans/${id}/fail`, { discarded: true })).status, 200);
});

test('los archivos se responden desde la huella y el disco; «no ha cambiado» no lee la base de datos', async () => {
  const { model } = await dish();
  const a = await call(`${site}/${model}`);
  const etag = a.headers.get('etag');
  const id = model.split('/')[1].split('.')[0];
  const size = (await a.arrayBuffer()).byteLength;
  await q(`UPDATE giq_site_1.media SET bytes='\\x00' WHERE id=$1`, [id]);
  const again = await call(`${site}/${model}`);
  assert.equal((await again.arrayBuffer()).byteLength, size, 'sale de la copia en disco');
  const same = await fetch(`${base}${site}/${model}`, { headers: { 'If-None-Match': etag } });
  assert.equal(same.status, 304);
});

test('la cola se contesta desde memoria hasta que algo cambia', async () => {
  const pending = async () => (await (await motor('queue')).json()).pending.length;
  assert.equal(await pending(), 0);
  await q(`INSERT INTO giq_site_1.scans(dish_id,engine,status,frames) VALUES('ceviche','ia','en_cola',1)`);
  assert.equal(await pending(), 0, 'sin cambios desde el panel no se consulta la base de datos');
  await call(`${site}/api/admin/settings`, owner, 'PUT', { name: 'Cevichería' });
  assert.equal(await pending(), 1);
  await q(`DELETE FROM giq_site_1.scans WHERE status='en_cola'`);
});

test('un propietario que olvidó la contraseña recupera el acceso con un enlace del administrador', async () => {
  const row = (await (await call('/api/admin/restaurants', root)).json()).restaurants[0].owners[0];
  assert.equal((await call('/api/admin/restaurants/miraflores/invite', root, 'POST', { id: row.id })).status, 409);
  const { link } = await (await call('/api/admin/restaurants/miraflores/invite', root, 'POST', { id: row.id, reset: true })).json();
  assert.equal((await call(`${site}/api/admin/dishes`, owner)).status, 401, 'las sesiones anteriores se cierran');
  owner = cookie(await call(`${site}/api/admin/invite`, '', 'POST', { code: link.split('=')[1], password: 'clave-nueva-1' }));
  assert.ok(await dish());
});

test('códigos TOTP según RFC 6238 y verificación en dos pasos de principio a fin', async () => {
  const secret = Buffer.from('12345678901234567890');
  assert.equal(codeAt(secret, 1), '287082');
  assert.equal(codeAt(secret, Math.floor(1234567890 / 30)), '005924');
  assert.equal(base32(Buffer.from('foobar')), 'MZXW6YTBOI');
  const now = 1234567890_000; const step = Math.floor(now / 30_000);
  assert.equal(checkCode(secret, '005924', 0, now), step);
  assert.equal(checkCode(secret, '005924', step, now), null, 'un código no vale dos veces');

  const api = `${site}/api/admin`;
  const setup = await (await call(`${api}/2fa`, owner)).json();
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...setup.key].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const code = (k = 0) => codeAt(key, Math.floor(Date.now() / 30_000) + k);
  assert.equal((await call(`${api}/2fa`, owner, 'POST', { token: setup.token, code: code(), password: 'mala' })).status, 403);
  const on = await call(`${api}/2fa`, owner, 'POST', { token: setup.token, code: code(), password: 'clave-nueva-1' });
  assert.equal(on.status, 200);
  const login = (otp) => call(`${api}/login`, '', 'POST', { email: 'chef@giq.pe', password: 'clave-nueva-1', otp });
  const ask = await login();
  assert.deepEqual([ask.status, (await ask.json()).otp], [401, true]);
  assert.equal((await login('000000')).status, 401);
  const ok = await login(code(1));
  assert.equal(ok.status, 200);
  owner = cookie(ok);
  assert.equal((await login(code(1))).status, 401);
  assert.equal((await call(`${api}/2fa`, owner, 'DELETE', { password: 'clave-nueva-1' })).status, 200);
});

test('el registro de actividad dice quién hizo qué, sin contenido sensible y por local', async () => {
  const rows = await (await call(`${site}/api/admin/actividad`, owner)).json();
  assert.ok(rows.some((r) => r.actor === 'chef@giq.pe' && r.action === 'Aprobó un modelo 3D' && r.target === 'ceviche'));
  assert.ok(!JSON.stringify(rows).includes('clave'));
  const top = await (await call('/api/admin/actividad', root)).json();
  assert.ok(top.some((r) => r.action === 'Generó un enlace de acceso' && r.target === 'miraflores'));
  assert.ok(!top.some((r) => r.actor === 'chef@giq.pe'));
});

test('página de privacidad: solo se enlaza con responsable, y solo la administración lo cambia', async () => {
  assert.equal((await (await call(`${site}/menu.json`)).json()).privacy, false);
  assert.equal((await call('/api/admin/restaurants/legal', owner, 'PUT', { name: 'X', contact: 'x@y.pe' })).status, 401, 'la sesión de un local no sirve en la raíz');
  assert.equal((await call(`${site}/api/admin/restaurants/legal`, owner, 'PUT', { name: 'X', contact: 'x@y.pe' })).status, 403);
  assert.equal((await call('/api/admin/restaurants/legal', root, 'PUT', { name: 'Gastro IQ', contact: 'no-es-correo' })).status, 400);
  assert.equal((await call('/api/admin/restaurants/legal', root, 'PUT', { name: 'Gastro IQ', contact: 'hola@giq.pe' })).status, 400, 'sin domicilio no se publica');
  assert.equal((await call('/api/admin/restaurants/legal', root, 'PUT', { name: 'Gastro IQ', contact: 'hola@giq.pe', address: 'Lima', whatsapp: '999' })).status, 400);
  assert.equal((await call('/api/admin/restaurants/legal', root, 'PUT', { name: 'Gastro IQ', contact: 'hola@giq.pe', address: 'Lima', whatsapp: '+51 999 888-777', doc: '20123456789' })).status, 200);
  assert.equal((await (await call('/api/legal')).json()).whatsapp, '51999888777');
  assert.equal((await (await call(`${site}/menu.json`)).json()).privacy, true);
  assert.equal((await (await call('/api/legal')).json()).contact, 'hola@giq.pe');
  assert.match(await (await call('/privacidad.html')).text(), /privacidad\.js/);
});

test('ninguna página pública lleva código incrustado: la política de seguridad lo bloquearía', async () => {
  for (const page of ['index.html', 'plato.html', 'restaurantes.html', 'guia.html', 'privacidad.html', 'panel/index.html']) {
    const r = await call(`/${page}`);
    assert.equal(r.status, 200, page);
    const html = await r.text();
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, page);
    assert.doesNotMatch(html, /\son[a-z]+=/i, page);
    for (const [, src] of html.matchAll(/<script[^>]*src="([^"]+)"/g)) assert.equal((await call(new URL(src, `${base}/${page}`).pathname)).status, 200, src);
  }
  for (const f of ['tapete-A2', 'tapete-A2-en-dos-hojas-A3', 'tapete-A3']) assert.match((await call(`/tapete/${f}.pdf`)).headers.get('content-type'), /pdf/);
});
