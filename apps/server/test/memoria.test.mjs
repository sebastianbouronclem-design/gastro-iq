// Lo que el servidor recuerda, lo que apunta más tarde, lo que limpia y cómo arranca y se apaga.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { changed, memory } from '../lib/base/cambios.mjs';
import { closeDb, initDb, inRestaurant, one, q, setSetting, storage } from '../lib/base/db.mjs';
import { AppError } from '../lib/base/errores.mjs';
import { settled } from '../lib/servicio/avisos.mjs';
import { clean } from '../lib/servicio/limpieza.mjs';
import { saveModel } from '../lib/carta/archivos.mjs';
import { configureFrames } from '../lib/modelos3d/fotogramas.mjs';

let server; let base; let root;
const env = { DATABASE_URL: 'pglite:memory', SESSION_SECRET: 'x', ADMIN_PASSWORD: 'clave-de-la-raiz', SUPERADMIN_USER_ID: '1' };
const call = (path, method = 'GET', body) => fetch(base + path, { method, headers: { Origin: base, Cookie: root || '', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
const menu = async () => (await call('/menu.json')).json();
before(async () => {
  server = (await createApp(env)).listen(0); await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  root = (await call('/api/admin/login', 'POST', { email: 'jefe@giq.pe', password: 'clave-de-la-raiz' })).headers.getSetCookie()[0].split(';')[0];
});
after(async () => { server?.close(); await closeDb(); });

test('memoria: guarda, olvida con cualquier cambio y no guarda lo que se leyó mientras algo cambiaba', async () => {
  let n = 0; const remember = memory({ ttl: 1000 });
  const read = () => remember('a', async () => ++n);
  assert.deepEqual([await read(), await read()], [1, 1]);
  changed(); assert.equal(await read(), 2);
  assert.deepEqual(await Promise.all([remember('b', async () => ++n), remember('b', async () => ++n)]), [3, 3], 'dos a la vez leen una sola vez');
  // Una lectura lenta que empezó antes de un cambio no puede quedarse como buena.
  let go; const slow = remember('c', async () => { const old = n; await new Promise((ok) => { go = ok; }); return old; });
  await new Promise(setImmediate); n = 50; changed(); go();
  assert.equal(await slow, 3); assert.equal(await remember('c', async () => n), 50);
});

test('memoria: si la base de datos falla vale lo último leído, salvo que algo haya cambiado después', async () => {
  const remember = memory({ ttl: 0, keep: true }); const fail = async () => { throw new Error('sin conexión'); };
  assert.equal(await remember('a', async () => 'carta'), 'carta');
  assert.equal(await remember('a', fail), 'carta');
  await assert.rejects(remember('a', async () => { throw new AppError('suspendido', 403); }), /suspendido/);
  changed(); await assert.rejects(remember('a', fail), /sin conexión/, 'pudo ocultarse un plato: mejor un error que enseñarlo');
});

test('los cambios del panel se ven en la siguiente visita', async () => {
  const { dishes } = await menu(); const [first] = dishes;
  await call(`/api/admin/dishes/${first.id}/published`, 'PATCH', { published: false });
  assert.ok(!(await menu()).dishes.some((d) => d.id === first.id));
  await call(`/api/admin/dishes/${first.id}/published`, 'PATCH', { published: true });
  assert.deepEqual((await menu()).dishes.map((d) => d.id), dishes.map((d) => d.id));
  for (const lang of ['xx', '__proto__', 'constructor', '']) assert.equal((await (await call(`/menu.json?lang=${lang}`)).json()).lang, 'es');
});

test('las visitas se apuntan juntas y están en los números al mirarlos; un plato inventado no cuenta', async () => {
  const { dishes: [d] } = await menu();
  for (const e of [{ type: 'menu_open', qr: true, mesa: '4' }, { type: 'dish_view', dishId: d.id }, { type: 'dish_view', dishId: 'inventado' }]) assert.equal((await call('/api/events', 'POST', e)).status, 204);
  assert.equal((await call('/api/events', 'POST', { type: 'otra-cosa' })).status, 400);
  assert.equal((await one('SELECT count(*)::int n FROM events')).n, 0, 'todavía en memoria');
  const s = await (await call('/api/admin/stats')).json();
  assert.deepEqual([s.totals.menu_open, s.totals.qr, s.totals.dish_view], [1, 1, 1]);
  assert.equal(s.perDish.find((x) => x.id === d.id).views, 1);
});

test('limpieza diaria: borra lo caducado, respeta lo que se usa y no se repite el mismo día', async () => {
  const [d] = await q('SELECT id,photo_id FROM dishes WHERE photo_id IS NOT NULL LIMIT 1');
  const scan = async (status, age) => { const { id } = await one(`INSERT INTO scans(dish_id,engine,status,frames,updated_at) VALUES($1,'ia',$2,1,now()-$3::interval) RETURNING id`, [d.id, status, age]); await q("INSERT INTO scan_frames VALUES($1,0,'\\x01')", [id]); return id; };
  const old = await scan('enviando', '13 hours'); const live = await scan('enviando', '2 hours'); const queued = await scan('en_cola', '9 days'); const failed = await scan('fallido', '1 minute');
  const file = async (age) => (await one(`INSERT INTO media(id,kind,mime,bytes,size_bytes,sha256,created_at) VALUES(gen_random_uuid(),'photo','image/webp','\\x01',1,'x',now()-$1::interval) RETURNING id`, [age])).id;
  const lost = await file('2 days'); const recent = await file('1 hour');
  await q("INSERT INTO audit(actor,action,at) VALUES('a','vieja',now()-interval '181 days'),('a','nueva',now())");
  await q("INSERT INTO events(type,created_at) VALUES('menu_open',now()-interval '801 days')");
  await q(`INSERT INTO feedback(answers,created_at) VALUES('{"local":"viejo"}',now()-interval '731 days'),('{"local":"nuevo"}',now())`);
  assert.deepEqual(await clean(), { envios: 1, fotos: 1, actividad: 1, visitas: 1, cuestionarios: 1, archivos: 1 });
  const ids = async (sql) => (await q(sql)).map((r) => Object.values(r)[0]);
  assert.deepEqual((await ids('SELECT scan_id FROM scan_frames ORDER BY 1')).map(Number), [live, queued].map(Number), 'lo que espera al motor no se toca, por viejo que sea');
  assert.deepEqual((await ids(`SELECT id FROM scans WHERE id IN (${old},${failed})`)).map(Number), [Number(failed)]);
  const media = await ids('SELECT id FROM media'); assert.ok(media.includes(recent) && media.includes(d.photo_id) && !media.includes(lost));
  assert.equal(await clean(), null, 'una vez al día');
  await q('DELETE FROM scans');
});

test('sin sitio en la base de datos no se aceptan más escaneos, pero el resto sigue funcionando', async () => {
  const { used } = await storage(); const { dishes: [d] } = await menu();
  await call('/api/admin/worker/token', 'POST');
  try {
    configureFrames({ dbMaxMb: Math.ceil(used / 1048576) + 100 });
    const r = await call(`/api/admin/dishes/${d.id}/captura`, 'POST');
    assert.equal(r.status, 507); assert.match((await r.json()).error, /Se enviarán solas/);
    assert.equal((await call(`/api/admin/dishes/${d.id}/published`, 'PATCH', { published: true })).status, 200);
    configureFrames({ dbMaxMb: Math.ceil(used / 1048576) + 400 });
    assert.equal((await call(`/api/admin/dishes/${d.id}/captura`, 'POST')).status, 201);
  } finally { configureFrames({}); await settled(); }
});

test('guardar un modelo no detiene al servidor, y un archivo roto solo da un mensaje', async () => {
  const { Document, NodeIO } = await import('@gltf-transform/core');
  const N = 220; const doc = new Document(); const b = doc.createBuffer(); const pos = new Float32Array((N + 1) ** 2 * 3); const uv = new Float32Array((N + 1) ** 2 * 2); const idx = new Uint32Array(N * N * 6);
  for (let i = 0, k = 0; i <= N; i++) for (let j = 0; j <= N; j++) { const o = i * (N + 1) + j; pos.set([(j / N - 0.5) * 0.26, 0.02 + 0.012 * Math.sin(j / 6) * Math.cos(i / 6), (i / N - 0.5) * 0.26], o * 3); uv.set([j / N, i / N], o * 2); if (i < N && j < N) { idx.set([o, o + N + 1, o + 1, o + 1, o + N + 1, o + N + 2], k); k += 6; } }
  const img = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#a63', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toBuffer(); const at = (t, a) => doc.createAccessor().setType(t).setArray(a).setBuffer(b);
  const prim = doc.createPrimitive().setIndices(at('SCALAR', idx)).setAttribute('POSITION', at('VEC3', pos)).setAttribute('TEXCOORD_0', at('VEC2', uv)).setMaterial(doc.createMaterial().setMetallicFactor(0).setBaseColorTexture(doc.createTexture().setImage(img).setMimeType('image/jpeg')));
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  const glb = Buffer.from(await new NodeIO().writeBinary(doc)); const broken = Buffer.from(glb); broken.fill(255, 12, 400);
  let answered = 0; let busy = true;
  const visits = (async () => { while (busy) { await menu(); answered += 1; } })();
  const out = await saveModel(glb, { diameterCm: 26 }); busy = false; await visits;
  assert.equal(out.widthCm, 26); assert.ok(out.triangles > 50_000);
  assert.ok(answered > 20, `solo ${answered} visitas contestadas mientras se preparaba el modelo`);
  assert.equal((await one('SELECT count(*)::int n FROM mobile_models WHERE model_id=$1', [out.id])).n, 1, 'con su copia para el móvil');
  await assert.rejects(saveModel(broken, { diameterCm: 26 }), (e) => e instanceof AppError && /GLB válido/.test(e.message));
});

test('sin base de datos, quien está comiendo sigue viendo la carta, los colores y las fotos ya leídas', async () => {
  const m = await menu(); await call('/theme.css'); await call(`/${m.dishes[0].poster}`);
  await closeDb();
  for (const path of ['/menu.json', '/theme.css', `/${m.dishes[0].poster}`, '/healthz']) assert.equal((await call(path)).status, 200, path);
  assert.equal((await call('/api/admin/dishes')).status, 500, 'el panel sí necesita la base de datos');
  server.close(); server = null;
});

test('arranque: pone al día un esquema anterior, no repite el trabajo y no devuelve los platos de demostración', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'giq-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const url = `pglite:${join(dir, 'db')}`;
  await createApp({ ...env, DATABASE_URL: url });
  await q("INSERT INTO public.giq_restaurants(slug,name) VALUES('viejo','Viejo')"); await q('CREATE SCHEMA giq_site_1');
  await setSetting('name', 'Cevichería del Mar'); await q('DELETE FROM dishes');
  await setSetting('esquema', 'otra'); await q('ALTER TABLE public.users DROP COLUMN google_sub'); await closeDb();
  await createApp({ ...env, DATABASE_URL: url });
  await q('SELECT google_sub FROM public.users'); await inRestaurant({ id: 1 }, () => q('SELECT google_sub FROM users'));
  assert.equal((await one('SELECT count(*)::int n FROM dishes')).n, 0); assert.equal((await one("SELECT value FROM settings WHERE key='name'")).value, 'Cevichería del Mar');
  // Con la huella al día no se vuelve a pasar el esquema: si se pasara, esta columna reaparecería.
  await q('ALTER TABLE public.users DROP COLUMN google_sub'); await closeDb(); await initDb(url);
  await assert.rejects(q('SELECT google_sub FROM public.users'));
  await closeDb();
});

test('apagado: termina lo que está en marcha y guarda las visitas pendientes', { skip: process.platform === 'win32' && 'Windows no tiene SIGTERM' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'giq-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const url = `pglite:${join(dir, 'db')}`; const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('..', import.meta.url), env: { ...process.env, ...env, DATABASE_URL: url, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && !log.includes('escuchando'); i++) await new Promise((ok) => { setTimeout(ok, 100); });
  for (let i = 0; i < 3; i++) assert.equal((await fetch(`http://127.0.0.1:${port}/api/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"type":"menu_open"}' })).status, 204);
  child.kill('SIGTERM');
  assert.deepEqual(await once(child, 'exit'), [0, null]); assert.match(log, /\[apagado\] sin nada pendiente/);
  await initDb(url); assert.equal((await one('SELECT count(*)::int n FROM events')).n, 3); await closeDb();
});
