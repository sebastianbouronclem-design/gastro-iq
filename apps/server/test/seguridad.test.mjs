// Quién puede ver y hacer qué. La primera prueba recorre TODAS las rutas del panel que hay en el código: una nueva sin permiso la rompe.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { scryptSync, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, inRestaurant, one, q } from '../lib/base/db.mjs';
import { describe } from '../lib/base/errores.mjs';
import { network } from '../lib/base/http.mjs';

let server; let base; let root; let chef; let mozo; let otro;
const A = '/r/sol'; const B = '/r/mar';
const call = (path, cookie = '', method = 'GET', body, headers = {}) => fetch(base + path, {
  method, redirect: 'manual', body: body && !(body instanceof FormData) ? JSON.stringify(body) : body,
  headers: { Origin: base, Cookie: cookie, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...headers },
});
const cookieOf = (r) => { assert.ok(r.ok, `${r.url} ${r.status}`); return r.headers.getSetCookie()[0].split(';')[0]; };
const join = async (path, link, password) => cookieOf(await call(`${path}/api/admin/invite`, '', 'POST', { code: link.split('=')[1], password }));
let ip = 0;
/** Cada intento desde una red distinta, como haría quien reparte los intentos. */
const login = (path, email, password, from = `203.0.${ip >> 8}.${ip++ & 255}`) => call(`${path}/api/admin/login`, '', 'POST', { email, password }, { 'CF-Connecting-IP': from });
const site = (slug) => one('SELECT id,slug FROM public.giq_restaurants WHERE slug=$1', [slug]);

before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', SESSION_SECRET: 'x', ADMIN_PASSWORD: 'clave-de-la-raiz', SUPERADMIN_USER_ID: '1', RENDER: 'true' });
  server = app.listen(0); await new Promise((ok) => { server.once('listening', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  root = cookieOf(await login('', 'jefe@giq.pe', 'clave-de-la-raiz'));
  for (const slug of ['sol', 'mar']) {
    const made = await (await call('/api/admin/restaurants', root, 'POST', { name: `Local ${slug}`, slug, email: `chef@${slug}.pe` })).json();
    const c = await join(`/r/${slug}`, made.link, `ceviche-de-${slug}`);
    if (slug === 'sol') chef = c; else otro = c;
  }
  const inv = await (await call(`${A}/api/admin/users`, chef, 'POST', { email: 'mozo@sol.pe', name: 'Mozo' })).json();
  mozo = await join(A, inv.link, 'clave-del-mozo');
});
after(async () => { server.close(); await closeDb(); });

async function panelRoutes() {
  const out = [];
  for (const f of ['panel', 'consumo', 'plataforma']) {
    const code = await readFile(new URL(`../rutas/${f}.mjs`, import.meta.url), 'utf8');
    for (const [, method, , path] of code.matchAll(/admin\.(get|post|put|patch|delete)\(\s*(['`]?)([^'`,]+)\2/g)) {
      for (const p of path === 'base' || path.startsWith('${base}') ? ['/usage', '/restaurants/:slug/usage'].map((b) => b + path.replace(/^(\$\{base\}|base)/, '')) : [path]) out.push([method.toUpperCase(), p]);
    }
  }
  return out;
}
const OWNER = /^\/(users|actividad|worker\/token|feedback)/;
const OWNER_WRITES = /^\/(design|settings|languages|categories\/i18n|translate-missing)|^\/usage\/(review|regenerate)/;
const PLATFORM = /^\/restaurants|^\/usage\/(all|limits)/;

test('todas las rutas del panel exigen sesión, del mismo local, desde la propia página y con el permiso que toca', async () => {
  const routes = await panelRoutes();
  assert.ok(routes.length > 60, `solo se han encontrado ${routes.length} rutas`);
  for (const [method, path] of routes) {
    const url = `/api/admin${path.replace(':slug', 'sol').replace(/:\w+/g, '1')}`; const what = `${method} ${path}`;
    const status = async (prefix, cookie, headers) => (await call(prefix + url, cookie, method, undefined, headers)).status;
    const hidden = /^\/(kiri)|\/scan$/.test(path); // en los locales estas direcciones no existen
    for (const prefix of ['', A]) if (!(prefix && hidden)) assert.equal(await status(prefix, ''), 401, `${what} sin sesión en «${prefix || '/'}»`);
    if (hidden) continue;
    assert.equal(await status(A, otro), 401, `${what} con la sesión de otro local`);
    assert.equal(await status(A, root), 401, `${what} con la sesión de la raíz`);
    assert.equal(await status('', chef), 401, `${what} en la raíz con la sesión de un local`);
    if (method !== 'GET') for (const Origin of ['https://malo.example', 'null']) assert.equal(await status(A, chef, { Origin }), 403, `${what} desde otra web`);
    const write = method !== 'GET';
    if (PLATFORM.test(path)) assert.equal(await status(A, chef), 403, `${what} por el dueño de un local`);
    else if (OWNER.test(path) || (write && OWNER_WRITES.test(path))) assert.equal(await status(A, mozo), 403, `${what} por alguien del equipo`);
  }
});

test('las rutas del motor exigen su clave y la de un local no abre la copia ni la cola de otros', async () => {
  const code = await readFile(new URL('../rutas/motor.mjs', import.meta.url), 'utf8');
  const routes = [...code.matchAll(/router\.(get|post)\('([^']+)'/g)].map(([, m, p]) => [m.toUpperCase(), `/api/worker${p.replace(/:\w+/g, '1')}`]);
  assert.ok(routes.length >= 13);
  for (const [method, url] of routes) for (const prefix of ['', A]) assert.equal((await call(prefix + url, chef, method, undefined, { Authorization: 'Bearer giq-w-inventada' })).status, 401, `${method} ${url}`);
  const { token } = await (await call(`${A}/api/admin/worker/token`, chef, 'POST')).json();
  const as = { Authorization: `Bearer ${token}` };
  assert.equal((await call(`${A}/api/worker/queue`, '', 'GET', undefined, as)).status, 200);
  assert.equal((await call('/api/worker/queue', '', 'GET', undefined, as)).status, 401);
  assert.equal((await call(`${B}/api/worker/queue`, '', 'GET', undefined, as)).status, 401);
  for (const p of ['/copia', '/copia/archivo/0/11111111-1111-4111-8111-111111111111']) assert.equal((await call(`${A}/api/worker${p}`, '', 'GET', undefined, as)).status, 404);
});

test('las fotos de platos ocultos no se ven sin sesión, tampoco en la carta principal', async () => {
  const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } }).jpeg().toBuffer();
  for (const [prefix, cookie] of [['', root], [A, chef]]) {
    const form = new FormData(); for (const [k, v] of Object.entries({ name: 'Oculto', price: '10', published: 'false' })) form.set(k, v); form.set('photo', new Blob([photo]), 'f.jpg');
    const { id } = await (await call(`${prefix}/api/admin/dishes`, cookie, 'POST', form)).json();
    const dish = (await (await call(`${prefix}/api/admin/dishes`, cookie)).json()).dishes.find((d) => d.id === id);
    const url = `${prefix}/${dish.poster}`;
    assert.equal((await call(url)).status, 404);
    const mine = await call(url, cookie);
    assert.equal(mine.status, 200); assert.equal(mine.headers.get('cache-control'), 'private, no-store');
    await call(`${prefix}/api/admin/dishes/${id}`, cookie, 'DELETE');
  }
  const { dishes } = await (await call('/menu.json')).json();
  const seen = await call(`/${dishes[0].poster}`);
  assert.equal(seen.status, 200); assert.match(seen.headers.get('cache-control'), /^private, max-age/);
});

test('probar contraseñas de un correo desde muchas redes se frena; los demás siguen entrando', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await login(A, 'mozo@sol.pe', `intento-${i}`)).status, 401);
  assert.equal((await login(A, 'mozo@sol.pe', 'clave-del-mozo')).status, 429, 'ni con la buena, hasta que pase el tiempo');
  assert.equal((await login(A, ' MOZO@sol.pe', 'otra')).status, 429, 'da igual cómo se escriba');
  assert.equal((await login(A, 'chef@sol.pe', 'ceviche-de-sol')).status, 200);
  assert.equal((await call(`${A}/api/admin/dishes`, mozo)).status, 200, 'su sesión abierta no se toca');
  for (let i = 0; i < 20; i++) await login(A, 'nadie@sol.pe', 'x');
  assert.equal((await login(A, 'nadie@sol.pe', 'x')).status, 429, 'un correo sin cuenta se comporta igual: no se nota que no existe');
});

test('el límite por red usa la dirección real y no la que escriba quien llama', async () => {
  const from = (real, forwarded) => call(`${B}/api/admin/login`, '', 'POST', { email: `p${ip++}@x.pe`, password: 'x' }, { 'CF-Connecting-IP': real, 'X-Forwarded-For': forwarded });
  for (let i = 0; i < 10; i++) assert.equal((await from('198.51.100.7', `10.0.0.${i}`)).status, 401);
  assert.equal((await from('198.51.100.7', '10.9.9.9')).status, 429, 'cambiar X-Forwarded-For no sirve');
  assert.equal((await from('198.51.100.8', '10.0.0.1')).status, 401, 'otra red no paga por ella aunque comparta intermediario');
  assert.equal(network('2800:200:e840:1::1'), network('2800:200:e840:1:ffff::9'));
  assert.notEqual(network('2800:200:e840:1::1'), network('2800:200:e840:2::1'));
  assert.equal(network('::ffff:190.1.2.3'), '190.1.2.3'); assert.equal(network('190.1.2.3'), '190.1.2.3');
});

test('no se aceptan las contraseñas que cualquiera probaría', async () => {
  const { link } = await (await call(`${B}/api/admin/users`, otro, 'POST', { email: 'cocinera@mar.pe' })).json();
  const set = (password) => call(`${B}/api/admin/invite`, '', 'POST', { code: link.split('=')[1], password });
  for (const bad of ['12345678', 'aaaaaaaa', 'Password', 'cevicheria', 'COCINERA', 'cocinera@mar.pe', '87654321']) assert.equal((await set(bad)).status, 400, bad);
  assert.equal((await set('limon-ají-cancha')).status, 200);
});

test('las contraseñas guardadas con el coste antiguo valen y se refuerzan al entrar', async () => {
  const mar = await site('mar'); const salt = randomBytes(16);
  const old = `scrypt$${salt.toString('hex')}$${scryptSync('la-de-siempre', salt, 32).toString('hex')}`;
  const read = () => inRestaurant(mar, () => one("SELECT hash FROM users WHERE email='cocinera@mar.pe'"));
  await inRestaurant(mar, () => q("UPDATE users SET hash=$1 WHERE email='cocinera@mar.pe'", [old]));
  assert.equal((await login(B, 'cocinera@mar.pe', 'otra-cosa')).status, 401); assert.equal((await read()).hash, old);
  assert.equal((await login(B, 'cocinera@mar.pe', 'la-de-siempre')).status, 200); assert.match((await read()).hash, /^scrypt5\$/);
  assert.equal((await login(B, 'cocinera@mar.pe', 'la-de-siempre')).status, 200);
});

test('cerrar la sesión en los demás dispositivos deja abierta solo la de este', async () => {
  const phone = cookieOf(await login(A, 'chef@sol.pe', 'ceviche-de-sol'));
  await inRestaurant(await site('sol'), () => q("INSERT INTO push_subs(user_id,endpoint,p256dh,auth) SELECT id,'https://fcm.googleapis.com/x','p','a' FROM users WHERE email='chef@sol.pe'"));
  chef = cookieOf(await call(`${A}/api/admin/sesiones/cerrar`, chef, 'POST'));
  assert.equal((await call(`${A}/api/admin/dishes`, phone)).status, 401);
  assert.equal((await call(`${A}/api/admin/dishes`, chef)).status, 200);
  assert.equal((await call(`${A}/api/admin/dishes`, mozo)).status, 200, 'a los demás no les afecta');
  assert.deepEqual(await inRestaurant(await site('sol'), () => q('SELECT 1 FROM push_subs')), []);
});

test('un código de invitación no viaja en la dirección', async () => {
  const { link } = await (await call(`${A}/api/admin/users`, chef, 'POST', { email: 'nueva@sol.pe' })).json();
  assert.match(link, /\/panel\/#invitacion=/, 'tras «#»: el navegador no lo manda');
  const code = link.split('=')[1];
  assert.equal((await call(`${A}/api/admin/invite?code=${code}`)).status, 401, 'la dirección antigua ya no contesta');
  assert.deepEqual(await (await call(`${A}/api/admin/invite/ver`, '', 'POST', { code })).json(), { email: 'nueva@sol.pe', name: '' });
});

test('el registro del servidor no guarda los datos que citan los errores de la base de datos', async () => {
  let err; try { await q("INSERT INTO public.users(email) VALUES('jefe@giq.pe')"); } catch (e) { err = e; }
  const text = describe(err);
  assert.match(text, /23505/); assert.ok(!text.includes('jefe@giq.pe'), text);
  try { await q("SELECT 'chef@sol.pe'::int"); } catch (e) { assert.ok(!describe(e).includes('chef@sol.pe'), describe(e)); }
});
