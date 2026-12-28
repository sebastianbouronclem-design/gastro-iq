// Pruebas de la API con una base de datos PGlite en memoria.
// Ejecutar: cd apps/server && npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/base/db.mjs';

let server; let base; let cookie = '';
const origin = () => ({ Origin: base });

before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave-de-prueba', SESSION_SECRET: 'secreto' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await closeDb(); });

const api = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, ...(opts.headers || {}) } });

test('la carta pública sale de la base de datos con los 5 platos demo', async () => {
  const menu = await (await api('/menu.json')).json();
  assert.equal(menu.api, true);
  assert.equal(menu.dishes.length, 5);
  const glb = await api('/' + menu.dishes[0].model);
  assert.equal(glb.status, 200);
  const part=await api('/'+menu.dishes[0].model,{headers:{range:'bytes=0-3'}});
  assert.equal(part.status,206);
  assert.equal(part.headers.get('etag'),glb.headers.get('etag'));
  assert.equal(Buffer.from(await part.arrayBuffer()).toString(),'glTF');
  const invalid=await api('/'+menu.dishes[0].model,{headers:{range:'bytes=99999999-'}});
  assert.equal(invalid.status,416);
  assert.equal(glb.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(Buffer.from(await glb.arrayBuffer()).subarray(0, 4).toString(), 'glTF');
});

test('el panel exige sesión y rechaza contraseñas incorrectas', async () => {
  assert.equal((await api('/api/admin/dishes')).status, 401);
  const bad = await api('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ...origin() }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'mala' }) });
  assert.equal(bad.status, 401);
  const noOrigin = await api('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave-de-prueba' }) });
  assert.equal(noOrigin.status, 403);
  const ok = await api('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ...origin() }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave-de-prueba' }) });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(ok.headers.get('set-cookie'), /HttpOnly/i);
  assert.equal((await api('/api/admin/dishes')).status, 200);
});

test('subir un plato con foto y modelo: se guarda, se escala a tamaño real y aparece en la carta', async () => {
  const photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#c0392b' } }).jpeg().toBuffer();
  const model = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));
  const form = new FormData();
  form.set('name', 'Tarta de prueba');
  form.set('category', 'Postres caseros');
  form.set('price', '7,50');
  form.set('description', 'Prueba <script>alert(1)</script>');
  form.set('ingredients', 'queso, galleta');
  form.append('allergens', 'lacteos');
  form.append('allergens', 'inventado');
  form.set('widthCm', '25');
  form.set('modelStatus', 'escaneado');
  form.set('photo', new Blob([photo], { type: 'image/jpeg' }), 'foto.jpg');
  form.set('model', new Blob([model], { type: 'model/gltf-binary' }), 'tarta.glb');
  const res = await api('/api/admin/dishes', { method: 'POST', body: form, headers: origin() });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.id, 'tarta-de-prueba');
  assert.ok(Math.abs(body.model.widthCm - 25) < 0.3, `ancho ${body.model.widthCm}`);

  const menu = await (await api('/menu.json')).json();
  const dish = menu.dishes.find((d) => d.id === 'tarta-de-prueba');
  assert.ok(dish, 'el plato está en la carta');
  assert.equal(dish.priceCents, 750);
  assert.deepEqual(dish.allergens, ['lacteos']);
  assert.ok(menu.categories.some((c) => c.id === 'postres-caseros'));
  const img = await api('/' + dish.poster);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  const meta = await sharp(Buffer.from(await img.arrayBuffer())).metadata();
  assert.equal(meta.width, 1200);
});

test('rechaza archivos que no son lo que dicen y modelos sin medida', async () => {
  const form = new FormData();
  form.set('name', 'Falso'); form.set('price', '1'); form.set('noAllergens', 'true');
  form.set('model', new Blob([Buffer.from('esto no es un glb')]), 'falso.glb');
  form.set('widthCm', '20');
  let res = await api('/api/admin/dishes', { method: 'POST', body: form, headers: origin() });
  assert.equal(res.status, 400);
  const model = await readFile(new URL('../../carta-lab/models/pizza.glb', import.meta.url));
  const f2 = new FormData();
  f2.set('name', 'Sin medida'); f2.set('price', '1'); f2.set('noAllergens', 'true');
  f2.set('model', new Blob([model]), 'pizza.glb');
  res = await api('/api/admin/dishes', { method: 'POST', body: f2, headers: origin() });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /medida/);
  const f3 = new FormData(); f3.set('name', 'Foto mala'); f3.set('price', '1'); f3.set('noAllergens', 'true');
  f3.set('photo', new Blob([Buffer.from('nada')]), 'x.jpg');
  res = await api('/api/admin/dishes', { method: 'POST', body: f3, headers: origin() });
  assert.equal(res.status, 400);
  const menu = await (await api('/menu.json')).json();
  assert.ok(!menu.dishes.some((d) => ['falso', 'sin-medida', 'foto-mala'].includes(d.id)));
});

test('editar, ocultar y borrar un plato; los archivos huérfanos se eliminan', async () => {
  const form = new FormData();
  form.set('name', 'Tarta de prueba editada'); form.set('category', 'Postres caseros'); form.set('price', '8');
  form.set('published', 'false'); form.set('removeModel', 'true');
  let res = await api('/api/admin/dishes/tarta-de-prueba', { method: 'PUT', body: form, headers: origin() });
  assert.equal(res.status, 200, await res.clone().text());
  let menu = await (await api('/menu.json')).json();
  assert.ok(!menu.dishes.some((d) => d.id === 'tarta-de-prueba'), 'oculto no sale en la carta');
  const list = await (await api('/api/admin/dishes')).json();
  const d = list.dishes.find((x) => x.id === 'tarta-de-prueba');
  assert.equal(d.name, 'Tarta de prueba editada');
  assert.equal(d.model, null);
  assert.ok(d.poster, 'la foto se conserva');
  res = await api('/api/admin/dishes/tarta-de-prueba', { method: 'DELETE', headers: origin() });
  assert.equal(res.status, 204);
  assert.equal((await api('/' + d.poster)).status, 404, 'la foto huérfana se borró');
});

test('cambiar datos sin cabecera Origin se rechaza (CSRF)', async () => {
  const res = await api('/api/admin/dishes/pizza', { method: 'DELETE' });
  assert.equal(res.status, 403);
});

test('eventos anónimos y estadísticas', async () => {
  for (const type of ['menu_open', 'dish_view', 'ar_click']) {
    const r = await api('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, dishId: 'pizza', mesa: '4' }) });
    assert.equal(r.status, 204);
  }
  assert.equal((await api('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'hackeo' }) })).status, 400);
  const s = await (await api('/api/admin/stats')).json();
  assert.equal(s.totals.menu_open, 1);
  const pizza = s.perDish.find((p) => p.id === 'pizza');
  assert.equal(pizza.views, 1);
  assert.equal(pizza.ar_clicks, 1);
});

test('cuestionario: contacto solo con consentimiento', async () => {
  const send = (b) => api('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json', ...origin() }, body: JSON.stringify(b) });
  assert.equal((await send({ local: 'Bar Prueba', contacto: 'a@b.es' })).status, 400);
  assert.equal((await send({ local: 'Bar Prueba', interes: '4', precio: '20-49', contacto: 'a@b.es', consentimiento: true })).status, 201);
  const list = await (await api('/api/admin/feedback')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].answers.local, 'Bar Prueba');
});

test('QR por mesa y ajustes del restaurante', async () => {
  const qr = await api('/api/admin/qr?mesa=7');
  assert.equal(qr.headers.get('content-type'), 'image/png');
  const s = await api('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...origin() }, body: JSON.stringify({ name: 'La Taberna', tagline: 'Cocina de mercado', demo: false }) });
  assert.equal((await s.json()).name, 'La Taberna');
  const menu = await (await api('/menu.json')).json();
  assert.equal(menu.restaurant.name, 'La Taberna');
  assert.equal(menu.restaurant.demo, false);
});
