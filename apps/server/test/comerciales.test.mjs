// Comerciales de la demostración: cada uno ve y cambia solo sus platos y no elimina ninguno. Y el paso a un dominio propio.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { createApp } from '../server.mjs';
import { closeDb, one, q } from '../lib/base/db.mjs';

let server; let base; let jefe; let ana; let luis; let deAna; let deLuis;
const call = (path, cookie = '', method = 'GET', body) => fetch(base + path, {
  method, redirect: 'manual', body: body && !(body instanceof FormData) ? JSON.stringify(body) : body,
  headers: { Origin: base, Cookie: cookie, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
});
const cookieOf = (r) => { assert.ok(r.ok, `${r.url} ${r.status}`); return r.headers.getSetCookie().find((c) => c.startsWith('giq_session=')).split(';')[0]; };
const plate = (name, more = {}) => { const f = new FormData(); for (const [k, v] of Object.entries({ name, price: '10', noAllergens: 'true', published: 'true', category: 'Principales', ...more })) f.set(k, v); return f; };
const add = async (who, name) => { const r = await call('/api/admin/dishes', who, 'POST', plate(name)); assert.equal(r.status, 201, await r.clone().text()); return (await r.json()).id; };
const ids = async (who) => (await (await call('/api/admin/dishes', who)).json()).dishes.map((d) => d.id);

before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', SESSION_SECRET: 'x', ADMIN_PASSWORD: 'clave-de-la-raiz', SUPERADMIN_USER_ID: '1', PUBLIC_URL: 'https://carta.example' });
  server = app.listen(0); await new Promise((ok) => { server.once('listening', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  jefe = cookieOf(await call('/api/admin/login', '', 'POST', { email: 'jefe@giq.pe', password: 'clave-de-la-raiz' }));
  const join = async (name) => {
    const { link } = await (await call('/api/admin/users', jefe, 'POST', { email: `${name}@giq.pe`, name })).json();
    return cookieOf(await call('/api/admin/invite', '', 'POST', { code: link.split('=')[1], password: `clave-de-${name}-1` }));
  };
  ana = await join('ana'); luis = await join('luis');
  deAna = await add(ana, 'Causa de Ana'); deLuis = await add(luis, 'Ceviche de Luis');
});
after(async () => { server.close(); await closeDb(); });

test('cada comercial ve solo los suyos; la administración, todos y de quién son', async () => {
  assert.deepEqual(await ids(ana), [deAna]);
  assert.deepEqual(await ids(luis), [deLuis]);
  const all = (await (await call('/api/admin/dishes', jefe)).json());
  assert.ok(all.dishes.length >= 7);
  assert.equal(all.demo, undefined);
  assert.equal(all.dishes.find((d) => d.id === deAna).author, 'ana');
  assert.equal(all.dishes.find((d) => d.id === 'hamburguesa').author, null);
  const mine = await (await call('/api/admin/dishes', ana)).json();
  assert.ok(mine.demo.includes('hamburguesa') && !mine.demo.includes(deLuis), 'la demostración que enseña no lleva platos de otro comercial');
});

test('un comercial no puede tocar ningún plato ajeno por ninguna ruta, ni eliminar los suyos', async () => {
  const code = await readFile(new URL('../rutas/panel.mjs', import.meta.url), 'utf8');
  const routes = [...code.matchAll(/admin\.(get|post|put|patch|delete)\('(\/dishes\/:id[^']*)'/g)];
  assert.ok(routes.length >= 11, `solo ${routes.length} rutas`);
  for (const [, method, path] of routes) for (const id of [deLuis, 'hamburguesa']) {
    const res = await call(`/api/admin${path.replace(':id', id)}`, ana, method.toUpperCase());
    assert.equal(res.status, 404, `${method} ${path} sobre ${id}`);
  }
  assert.equal((await call(`/api/admin/dishes/${deAna}`, ana, 'DELETE')).status, 403);
  assert.ok((await ids(ana)).includes(deAna));
  // Los suyos sí: editar, ocultar y volver a mostrar.
  assert.equal((await call(`/api/admin/dishes/${deAna}`, ana, 'PUT', plate('Causa limeña'))).status, 200);
  for (const published of [false, true]) assert.equal((await call(`/api/admin/dishes/${deAna}/published`, ana, 'PATCH', { published })).status, 200);
  assert.equal((await call(`/api/admin/dishes/${deAna}`, jefe, 'PUT', plate('Causa limeña'))).status, 200, 'la administración puede con todos');
  assert.equal(Number((await one('SELECT created_by FROM dishes WHERE id=$1', [deAna])).created_by), 2, 'editarlo no cambia de quién es');
});

test('los escaneos siguen la misma regla', async () => {
  await call('/api/admin/worker/token', jefe, 'POST');
  const open = await call(`/api/admin/dishes/${deLuis}/captura`, luis, 'POST');
  assert.equal(open.status, 201, await open.clone().text());
  const { id } = await open.json();
  assert.equal((await call(`/api/admin/capturas/${id}`, luis)).status, 200);
  for (const [method, path] of [['GET', ''], ['POST', '/fotos'], ['POST', '/listo'], ['DELETE', '']]) assert.equal((await call(`/api/admin/capturas/${id}${path}`, ana, method)).status, 404, `${method} ${path}`);
  assert.equal((await call(`/api/admin/scans/${id}/cancel`, ana, 'POST')).status, 404);
  assert.equal((await (await call('/api/admin/scans', ana)).json()).length, 0);
  assert.equal((await (await call('/api/admin/scans', luis)).json()).length, 1);
  assert.equal((await call('/api/admin/capturas/no-es-un-numero', ana)).status, 404);
  assert.equal((await call(`/api/admin/capturas/${id}`, luis, 'DELETE')).status, 204);
});

test('un comercial no ve visitas, consumo ni cambia la vajilla; si pasa a propietario, lo ve todo', async () => {
  for (const p of ['/stats', '/usage', '/feedback', '/users', '/restaurants']) assert.equal((await call(`/api/admin${p}`, ana)).status, 403, p);
  assert.equal((await call('/api/admin/vajilla/1', ana, 'DELETE')).status, 403);
  await call('/api/admin/users/2', jefe, 'PATCH', { isOwner: true });
  assert.ok((await ids(ana)).length >= 7);
  await call('/api/admin/users/2', jefe, 'PATCH', { isOwner: false });
  assert.deepEqual(await ids(ana), [deAna]);
});

test('los platos de antes se asignan a quien los añadió según el registro', async () => {
  const schema = await readFile(new URL('../lib/base/schema.sql', import.meta.url), 'utf8');
  const fill = schema.slice(schema.lastIndexOf('UPDATE dishes d SET created_by'));
  await q('UPDATE dishes SET created_by=NULL');
  await q(fill);
  assert.deepEqual(await ids(ana), [deAna]); assert.deepEqual(await ids(luis), [deLuis]);
  assert.equal((await one("SELECT created_by FROM dishes WHERE id='hamburguesa'")).created_by, null);
});

test('dominio propio: las páginas y los QR de la dirección antigua llevan al nuevo; el motor y los datos no se mueven', async () => {
  const at = (path, { host = 'gastro-iq.onrender.com', accept = 'text/html,*/*', method = 'GET' } = {}) => new Promise((ok, no) => {
    http.request({ port: server.address().port, path, method, headers: { Host: host, Accept: accept } }, (r) => { r.resume(); ok({ status: r.statusCode, to: r.headers.location }); }).on('error', no).end();
  });
  for (const p of ['/', '/panel/?entrar', '/plato.html?id=pizza', '/q/carta?mesa=4']) assert.deepEqual(await at(p), { status: 302, to: `https://carta.example${p}` }, p);
  assert.equal((await at('/q/carta', { accept: '*/*' })).to, 'https://carta.example/q/carta');
  for (const p of ['/healthz', '/menu.json', '/api/admin/session', '/api/worker/queue']) assert.notEqual((await at(p, { accept: '*/*' })).status, 302, p);
  assert.notEqual((await at('/api/admin/session')).status, 302);
  assert.equal((await at('/', { host: 'carta.example' })).status, 200);
  assert.equal((await at('//malo.example/x')).to, 'https://carta.example//malo.example/x', 'no se puede usar para mandar a otra web');
});
