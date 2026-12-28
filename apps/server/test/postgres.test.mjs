// Lo que PGlite no reproduce: el controlador de PostgreSQL real. Se ejecuta en GitHub Actions y en local con
// PG_TEST_URL=postgres://… (una base vacía de usar y tirar).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const url = process.env.PG_TEST_URL;
const sha = (b) => createHash('sha256').update(b).digest('hex');
let closeAll = async () => {};
after(() => closeAll());

test('fotos, modelos y capturas llegan byte a byte desde PostgreSQL, en la raíz y en un local', { skip: !url && 'sin PG_TEST_URL' }, async () => {
  await rm(join(tmpdir(), 'giq-archivos'), { recursive: true, force: true });
  const { createApp } = await import('../server.mjs');
  const { closeDb, q, inRestaurant } = await import('../lib/base/db.mjs');
  const server = (await createApp({ DATABASE_URL: url, SESSION_SECRET: 'x', ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1' })).listen(0);
  closeAll = async () => { server.close(); server.closeAllConnections(); await closeDb(); };
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, cookie = '', method = 'GET', body) => fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData || !body ? body : JSON.stringify(body) });
  const same = async (path, hash) => { const r = await call(path); assert.equal(r.status, 200, path); assert.equal(sha(Buffer.from(await r.arrayBuffer())), hash, path); };
  const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];

  for (const m of await q("SELECT id,mime,sha256 FROM media")) await same(`/media/${m.id}.${m.mime.includes('gltf') ? 'glb' : 'webp'}`, m.sha256);

  const root = cookieOf(await call('/api/admin/login', '', 'POST', { email: 'admin@giq.pe', password: 'clave-raiz-1' }));
  const made = await (await call('/api/admin/restaurants', root, 'POST', { slug: `pg-${Date.now()}`, name: 'PG', email: `a${Date.now()}@giq.pe` })).json();
  const site = new URL(made.link).pathname.replace(/\/panel\/.*/, '');
  const owner = cookieOf(await call(`${site}/api/admin/invite`, '', 'POST', { code: made.link.split('=')[1], password: 'clave-chef-1' }));
  const jpg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#a76', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toBuffer();
  const f = new FormData();
  for (const [k, v] of Object.entries({ name: 'Causa', price: '20', allergens: 'pescado' })) f.set(k, v);
  f.set('photo', new Blob([jpg], { type: 'image/jpeg' }), 'f.jpg');
  assert.equal((await call(`${site}/api/admin/dishes`, owner, 'POST', f)).status, 201);
  const poster = (await (await call(`${site}/menu.json`)).json()).dishes[0].poster;
  const img = await call(`${site}/${poster}`);
  assert.equal((await sharp(Buffer.from(await img.arrayBuffer())).metadata()).format, 'webp');

  // Captura → motor.
  const { token } = await (await call('/api/admin/worker/token', root, 'POST')).json();
  const slug = site.split('/').pop();
  assert.equal((await call(`/api/admin/restaurants/${slug}/motor`, root, 'PUT', { enabled: true })).status, 200);
  const { id } = await (await call(`${site}/api/admin/dishes/causa/captura`, owner, 'POST')).json();
  for (let i = 0; i < 24; i += 6) {
    const c = new FormData(); c.set('offset', String(i));
    for (let k = 0; k < 6; k++) c.append('fotos', new Blob([jpg], { type: 'image/jpeg' }), 'f.jpg');
    assert.equal((await call(`${site}/api/admin/capturas/${id}/fotos`, owner, 'POST', c)).status, 200);
  }
  const motor = (path, body) => fetch(`${base}/api/worker/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await motor('heartbeat', { name: 'pc', engines: ['real'] });
  assert.equal((await call(`${site}/api/admin/capturas/${id}/listo`, owner, 'POST', { expected: 24, mat: 'A2' })).status, 202);
  const job = await (await motor('claim', { engines: ['real'] })).json();
  const frame = await motor(`scans/${job.id}/frames/0`);
  const [{ id: siteId }] = await q('SELECT id FROM public.giq_restaurants WHERE slug=$1', [slug]);
  const stored = await inRestaurant({ id: siteId, slug }, () => q('SELECT bytes FROM scan_frames ORDER BY idx LIMIT 1'));
  assert.equal(sha(Buffer.from(await frame.arrayBuffer())), sha(stored[0].bytes));
});
