// Copia de seguridad: ida y vuelta completa. Se copia una plataforma con dos locales, se restaura en otra base vacía y se compara todo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, q } from '../lib/base/db.mjs';
import { restoreInto } from '../lib/servicio/copia.mjs';

const SECRET = 'solo-pruebas'; const S = '/r/sol';
// En GitHub Actions y en local se repite contra PostgreSQL real: PG_TEST_URL apunta a un servidor de usar y tirar.
const pgUrl = process.env.PG_TEST_URL;
let base; let server; let token;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const call = (path, cookie = '', method = 'GET', body) => fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: body instanceof FormData || !body ? body : JSON.stringify(body) });
const ok = async (r, status = 200) => { const res = await r; if (res.status !== status) assert.fail(`${res.url} ${res.status} ${await res.text()}`); return res; };
const cookieOf = async (r) => (await ok(r)).headers.get('set-cookie').split(';')[0];
const motor = (path, body) => fetch(`${base}/api/worker/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
const start = async (url) => { server = (await createApp({ DATABASE_URL: url, NODE_ENV: 'test', SESSION_SECRET: SECRET, ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1' })).listen(0); base = `http://127.0.0.1:${server.address().port}`; };
const stop = async () => { server.close(); server.closeAllConnections(); await closeDb(); };
const dirs = []; let second;
async function database(name) {
  if (!pgUrl) { const dir = await mkdtemp(join(tmpdir(), `${name}-`)); dirs.push(dir); return `pglite:${dir}/bd`; }
  const { default: pg } = await import('pg'); const c = new pg.Client({ connectionString: pgUrl }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await c.query(`CREATE DATABASE ${name}`); await c.end();
  const u = new URL(pgUrl); u.pathname = `/${name}`; return u.href;
}
const files = new Map(); let copy; let menus;
const lines = () => gunzipSync(copy).toString().trim().split('\n').map(JSON.parse);
const photo = async (color) => new Blob([await sharp({ create: { width: 300, height: 200, channels: 3, background: color } }).jpeg().toBuffer()], { type: 'image/jpeg' });

before(async () => {
  await start(await database('giq_copia_a'));
  const root = await cookieOf(call('/api/admin/login', '', 'POST', { email: 'sebas@giq.pe', password: 'clave-raiz-1' }));
  for (const [slug, dish] of [['sol', 'Ají de gallina'], ['luna', 'Causa "limeña" \\ 100 %']]) {
    const { link } = await (await ok(call('/api/admin/restaurants', root, 'POST', { slug, name: `Local ${slug}`, email: `chef@${slug}.pe` }), 201)).json();
    const chef = await cookieOf(call(`/r/${slug}/api/admin/invite`, '', 'POST', { code: link.split('=')[1], password: `clave-${slug}-1` }));
    const f = new FormData(); for (const [k, v] of Object.entries({ name: dish, price: '30', allergens: 'lacteos', ingredients: 'papa, ají' })) f.set(k, v); f.set('photo', await photo(slug === 'sol' ? '#c63' : '#36c'), 'f.jpg');
    await ok(call(`/r/${slug}/api/admin/dishes`, chef, 'POST', f), 201);
    await ok(call(`/r/${slug}/api/events`, '', 'POST', { type: 'menu_open', mesa: '4' }), 204);
  }
  token = (await (await ok(call('/api/admin/worker/token', root, 'POST'))).json()).token;
  menus = await Promise.all(['', '/r/sol', '/r/luna'].map(async (p) => (await ok(call(`${p}/menu.json`))).json()));
});
after(async () => { await stop(); for (const d of dirs) await rm(d, { recursive: true, force: true }); });

test('solo el motor central puede pedir la copia, y no lleva contraseñas legibles', async () => {
  assert.equal((await fetch(`${base}/api/worker/copia`)).status, 401);
  const chef = await cookieOf(call(`${S}/api/admin/login`, '', 'POST', { email: 'chef@sol.pe', password: 'clave-sol-1' }));
  const own = (await (await ok(call(`${S}/api/admin/worker/token`, chef, 'POST'))).json()).token;
  assert.equal((await fetch(`${base}${S}/api/worker/copia`, { headers: { Authorization: `Bearer ${own}` } })).status, 404, 'el motor propio de un local no');
  await ok(call(`${S}/api/admin/worker/token`, chef, 'DELETE'), 204);
  const res = await ok(motor('copia')); copy = Buffer.from(await res.arrayBuffer());
  assert.equal(sha(copy), res.headers.get('x-sha256'));
  const text = gunzipSync(copy).toString();
  for (const { hash } of await q('SELECT hash FROM public.users')) assert.ok(!text.includes(hash));
  assert.ok(!/scrypt\$/.test(text)); assert.ok(!text.includes('scan_frames'));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await readdir(tmpdir())).filter((n) => n.startsWith('giq-copia-')).length, 0, 'no deja restos en el servidor');
});

test('cada foto y modelo se descarga por separado y coincide con su huella', async () => {
  for (const m of lines().filter((l) => l.t === 'media')) {
    const bytes = Buffer.from(await (await ok(motor(`copia/archivo/${m.s}/${m.r.id}`))).arrayBuffer());
    assert.equal(sha(bytes), m.r.sha256); files.set(m.r.sha256, bytes);
  }
  assert.ok(files.size >= 4);
  for (const path of ['copia/archivo/0/no-es-un-id', 'copia/archivo/999/00000000-0000-0000-0000-000000000000', 'copia/archivo/-1/x', `copia/archivo/2/${lines().find((l) => l.t === 'media' && l.s === 1).r.id}`]) assert.equal((await motor(path)).status, 404, path);
  await ok(motor('copia/hecha', { files: files.size, bytes: 123 }));
});

test('no restaura sobre una base con datos ni una copia cortada', async () => {
  await assert.rejects(restoreIntoHere(copy), /no está vacía/);
  const cut = gzipSync(gunzipSync(copy).toString().trim().split('\n').slice(0, -1).join('\n'));
  await stop();
  second = await database('giq_copia_b'); const url = second;
  await assert.rejects(restoreInto(url, { source: cut, secret: SECRET, load: () => null }), /incompleta/);
  const short = lines(); short.splice(short.findIndex((l) => l.t === 'dishes'), 1);
  await assert.rejects(restoreInto(url, { source: gzipSync(short.map((l) => JSON.stringify(l)).join('\n')), secret: SECRET, load: () => null }), /incompleta en/);
  assert.equal((await q('SELECT count(*)::int n FROM public.dishes'))[0].n, 0, 'sigue vacía');
});
const restoreIntoHere = async (source) => { const { restoreBackup } = await import('../lib/servicio/copia.mjs'); return restoreBackup({ source, secret: SECRET, load: () => null }); };

test('restaurada en otra base: mismas cartas, fotos, cuentas y estadísticas, y se puede seguir trabajando', async () => {
  const r = await (await import('../lib/servicio/copia.mjs')).restoreBackup({ source: copy, secret: SECRET, load: (s) => files.get(s) });
  assert.deepEqual([r.locales, r.archivos, r.faltan.length, r.accesos], [2, files.size, 0, true]);
  await closeDb(); await start(second); // como un servidor nuevo que arranca con la base restaurada
  const again = await Promise.all(['', '/r/sol', '/r/luna'].map(async (p) => (await ok(call(`${p}/menu.json`))).json()));
  assert.deepEqual(again, menus);
  for (const [i, p] of ['', '/r/sol', '/r/luna'].entries()) for (const d of again[i].dishes) if (d.poster) assert.equal((await sharp(Buffer.from(await (await ok(call(`${p}/${d.poster}`))).arrayBuffer())).metadata()).format, 'webp');
  const chef = await cookieOf(call(`${S}/api/admin/login`, '', 'POST', { email: 'chef@sol.pe', password: 'clave-sol-1' }));
  assert.equal((await (await ok(call(`${S}/api/admin/stats`, chef))).json()).totals.menu_open, 1);
  // Los contadores siguen donde estaban: crear algo nuevo no choca con lo restaurado.
  const f = new FormData(); f.set('name', 'Tacu tacu'); f.set('price', '25'); f.set('allergens', 'huevos'); f.set('photo', await photo('#393'), 'f.jpg');
  await ok(call(`${S}/api/admin/dishes`, chef, 'POST', f), 201);
  await ok(call(`${S}/api/admin/users`, chef, 'POST', { email: 'mozo@sol.pe' }), 201);
  const root = await cookieOf(call('/api/admin/login', '', 'POST', { email: 'sebas@giq.pe', password: 'clave-raiz-1' }));
  await ok(call('/api/admin/restaurants', root, 'POST', { slug: 'mar', name: 'Mar', email: 'a@mar.pe' }), 201);
  assert.ok((await (await ok(call('/api/admin/restaurants', root))).json()).backup === null, 'la fecha de la última copia es posterior a la copia');
});

test('con otro secreto o sin algún archivo, restaura lo demás y lo dice', async () => {
  await stop();
  const lost = lines().find((l) => l.t === 'dishes' && l.s === 1).r;
  const gone = lines().find((l) => l.t === 'media' && l.r.id === lost.photo_id).r.sha256;
  const r = await restoreInto(await database('giq_copia_c'), { source: copy, secret: 'otro', load: (s) => (s === gone ? null : files.get(s)) });
  assert.equal(r.accesos, false); assert.deepEqual(r.faltan, [lost.photo_id]);
  const [d] = await q('SELECT name,photo_id FROM giq_site_1.dishes'); assert.deepEqual([d.name, d.photo_id], ['Ají de gallina', null]);
  assert.equal((await q('SELECT count(*)::int n FROM giq_site_1.users WHERE hash IS NULL'))[0].n, 1);
});
