// Acceso con correo: activación del primer propietario, paso desde la contraseña única, equipo con invitaciones,
// sesiones que se cierran al cambiar la contraseña o quitar el acceso, y ocultar/mostrar platos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { closeDb, setSetting, getSetting } from '../lib/base/db.mjs';
import { createSetupCode, hashPassword } from '../lib/acceso/cuentas.mjs';

let server; let base;
before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', SESSION_SECRET: 'secreto', PUBLIC_URL: 'https://carta.example' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await closeDb(); });

// Cada «persona» tiene su propio navegador (cookie).
function browser() {
  let cookie = '';
  const call = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { Cookie: cookie, Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => c.startsWith('giq_session=')); // la del último panel no interviene aquí
    if (set) cookie = set.split(';')[0];
    return res;
  };
  return { call, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}
const json = async (res) => res.json();
const owner = browser();
const ana = browser();

test('sin cuentas, el panel pide activación y nadie puede entrar', async () => {
  const s = await json(await owner.call('/api/admin/session'));
  assert.deepEqual(s, { signup: false, google: false, enabled: true, loggedIn: false, needsSetup: true, user: null });
  assert.equal((await owner.call('/api/admin/login', { method: 'POST', body: { email: 'a@b.es', password: 'loquesea1' } })).status, 401);
  assert.equal((await owner.call('/api/admin/setup', { method: 'POST', body: { code: 'inventado', email: 'a@b.es', password: 'contraseña-larga' } })).status, 403);
});

test('paso desde la contraseña única: el primero que entra con ella y su correo pasa a ser propietario', async () => {
  await setSetting('admin_hash', await hashPassword('vieja-clave-1'));
  const p = browser();
  assert.equal((await p.call('/api/admin/login', { method: 'POST', body: { email: 'jefa@casa.es', password: 'mala-clave-1' } })).status, 401);
  const ok = await p.call('/api/admin/login', { method: 'POST', body: { email: ' Jefa@Casa.es ', password: 'vieja-clave-1' } });
  assert.equal(ok.status, 200);
  assert.deepEqual((await json(ok)).user, { email: 'jefa@casa.es', name: '', isOwner: true, twoStep: false, password: true, google: null });
  assert.equal(await getSetting('admin_hash'), null, 'la contraseña única ya no sirve sola');
  assert.equal((await p.call('/api/admin/login', { method: 'POST', body: { email: 'otro@casa.es', password: 'vieja-clave-1' } })).status, 401);
  assert.equal((await p.call('/api/admin/login', { method: 'POST', body: { email: 'jefa@casa.es', password: 'vieja-clave-1' } })).status, 200);
});

test('enlace de activación: crea o recupera la cuenta de un propietario (un solo uso)', async () => {
  const code = await createSetupCode();
  assert.equal((await owner.call('/api/admin/setup', { method: 'POST', body: { code, email: 'dueno@casa.es', password: 'corta' } })).status, 400);
  assert.equal((await owner.call('/api/admin/setup', { method: 'POST', body: { code, email: 'no-es-correo', password: 'mi-carta-2026' } })).status, 400);
  const ok = await owner.call('/api/admin/setup', { method: 'POST', body: { code, email: 'dueno@casa.es', name: 'Sebastián', password: 'mi-carta-2026' } });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /Max-Age=7776000/);
  assert.equal((await owner.call('/api/admin/setup', { method: 'POST', body: { code, email: 'otro@casa.es', password: 'otra-mas-larga' } })).status, 403, 'el enlace no sirve dos veces');
  const s = await json(await owner.call('/api/admin/session'));
  assert.equal(s.loggedIn, true);
  assert.deepEqual(s.user, { email: 'dueno@casa.es', name: 'Sebastián', isOwner: true, twoStep: false, password: true, google: null, superadmin: false });
});

let anaId; let anaLink;
test('el propietario invita a alguien del equipo con un enlace que esa persona usa para crear su contraseña', async () => {
  const r = await owner.call('/api/admin/users', { method: 'POST', body: { email: 'ana@casa.es', name: 'Ana' } });
  assert.equal(r.status, 201);
  const body = await json(r);
  anaId = body.user.id;
  anaLink = body.link;
  assert.equal(body.user.status, 'invitado');
  assert.match(anaLink, /^https:\/\/carta\.example\/panel\/#invitacion=[\w-]{20,}$/);
  assert.equal((await owner.call('/api/admin/users', { method: 'POST', body: { email: 'ANA@casa.es' } })).status, 409, 'correo repetido');
  const code = anaLink.split('=')[1];
  assert.deepEqual(await json(await ana.call('/api/admin/invite/ver', { method: 'POST', body: { code } })), { email: 'ana@casa.es', name: 'Ana' });
  assert.equal((await ana.call('/api/admin/login', { method: 'POST', body: { email: 'ana@casa.es', password: 'cualquiera1' } })).status, 401, 'sin activar no entra');
  const ok = await ana.call('/api/admin/invite', { method: 'POST', body: { code, password: 'ana-clave-123' } });
  assert.equal(ok.status, 200);
  assert.equal((await json(ok)).user.isOwner, false);
  assert.equal((await ana.call('/api/admin/invite', { method: 'POST', body: { code, password: 'otra-clave-12' } })).status, 403, 'la invitación es de un solo uso');
  assert.equal((await ana.call('/api/admin/dishes')).status, 200, 'puede editar la carta');
  assert.equal((await ana.call('/api/admin/users')).status, 403, 'pero no gestionar el equipo');
  const list = (await json(await owner.call('/api/admin/users'))).users;
  assert.deepEqual(list.map((u) => [u.email, u.status, u.isOwner]), [['jefa@casa.es', 'activo', true], ['dueno@casa.es', 'activo', true], ['ana@casa.es', 'activo', false]]);
  assert.equal(list.find((u) => u.email === 'dueno@casa.es').you, true);
});

test('cada uno entra con su correo; cambiar la contraseña cierra sus otras sesiones', async () => {
  const otroMovil = browser();
  assert.equal((await otroMovil.call('/api/admin/login', { method: 'POST', body: { email: 'ana@casa.es', password: 'mi-carta-2026' } })).status, 401, 'no vale la contraseña de otro');
  assert.equal((await otroMovil.call('/api/admin/login', { method: 'POST', body: { email: 'ana@casa.es', password: 'ana-clave-123' } })).status, 200);
  assert.equal((await ana.call('/api/admin/password', { method: 'POST', body: { current: 'mala-clave', next: 'ana-nueva-456' } })).status, 403);
  assert.equal((await ana.call('/api/admin/password', { method: 'POST', body: { current: 'ana-clave-123', next: 'ana-nueva-456' } })).status, 200);
  assert.equal((await ana.call('/api/admin/dishes')).status, 200, 'este móvil sigue dentro');
  assert.equal((await otroMovil.call('/api/admin/dishes')).status, 401, 'el otro móvil queda fuera');
  assert.equal((await otroMovil.call('/api/admin/login', { method: 'POST', body: { email: 'ana@casa.es', password: 'ana-nueva-456' } })).status, 200);
});

test('restablecer la contraseña de alguien y quitarle el acceso cierra su sesión al momento', async () => {
  const r = await json(await owner.call(`/api/admin/users/${anaId}/invite`, { method: 'POST' }));
  assert.equal(r.user.status, 'invitado');
  assert.notEqual(r.link, anaLink);
  assert.equal((await ana.call('/api/admin/dishes')).status, 401);
  assert.equal((await ana.call('/api/admin/login', { method: 'POST', body: { email: 'ana@casa.es', password: 'ana-nueva-456' } })).status, 401);
  assert.equal((await ana.call('/api/admin/invite', { method: 'POST', body: { code: r.link.split('=')[1], password: 'ana-tercera-7' } })).status, 200);
  assert.equal((await ana.call('/api/admin/dishes')).status, 200);
  assert.equal((await owner.call(`/api/admin/users/${anaId}`, { method: 'DELETE' })).status, 204);
  assert.equal((await ana.call('/api/admin/dishes')).status, 401);
  assert.equal((await ana.call('/api/admin/login', { method: 'POST', body: { email: 'ana@casa.es', password: 'ana-tercera-7' } })).status, 401);
});

test('no se puede quedar el restaurante sin propietario ni quitarse el acceso a uno mismo', async () => {
  const list = (await json(await owner.call('/api/admin/users'))).users;
  const me = list.find((u) => u.you);
  const jefa = list.find((u) => u.email === 'jefa@casa.es');
  assert.equal((await owner.call(`/api/admin/users/${me.id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await owner.call(`/api/admin/users/${me.id}`, { method: 'PATCH', body: { isOwner: false } })).status, 409);
  assert.equal((await owner.call(`/api/admin/users/${jefa.id}`, { method: 'DELETE' })).status, 204);
  const visitante = browser();
  assert.equal((await visitante.call('/api/admin/users', { method: 'POST', body: { email: 'x@y.es' } })).status, 401);
});

test('ocultar y mostrar un plato; un visitante no puede hacerlo', async () => {
  const visitante = browser();
  assert.equal((await visitante.call('/api/admin/dishes/pizza/published', { method: 'PATCH', body: { published: false } })).status, 401);
  assert.equal((await owner.call('/api/admin/dishes/pizza/published', { method: 'PATCH', body: { published: false } })).status, 200);
  let menu = await (await fetch(base + '/menu.json')).json();
  assert.ok(!menu.dishes.some((d) => d.id === 'pizza'));
  assert.equal((await owner.call('/api/admin/dishes/pizza/published', { method: 'PATCH', body: { published: true } })).status, 200);
  menu = await (await fetch(base + '/menu.json')).json();
  assert.ok(menu.dishes.some((d) => d.id === 'pizza'));
  assert.equal((await owner.call('/api/admin/dishes/no-existe/published', { method: 'PATCH', body: { published: true } })).status, 404);
});

test('una cookie manipulada o de otro servidor no sirve', async () => {
  const falso = browser();
  const [payload, sig] = owner.cookie.split('=')[1].split('.');
  const otro = Buffer.from(JSON.stringify({ u: 1, v: 1, exp: 9e9 })).toString('base64url');
  falso.cookie = `giq_session=${otro}.${sig}`;
  assert.equal((await falso.call('/api/admin/dishes')).status, 401);
  falso.cookie = `giq_session=${payload}.${sig[0] === 'x' ? 'y' : 'x'}${sig.slice(1)}`; // siempre otra letra
  assert.equal((await falso.call('/api/admin/dishes')).status, 401);
});

test('los intentos fallidos se frenan, pero el equipo puede entrar muchas veces desde la misma Wi-Fi', async () => {
  const wifi = browser();
  for (let i = 0; i < 12; i += 1) {
    assert.equal((await wifi.call('/api/admin/login', { method: 'POST', body: { email: 'dueno@casa.es', password: 'mi-carta-2026' } })).status, 200);
  }
  // Ya hubo fallos antes en este servidor de pruebas: se llega al límite y entonces se bloquea a todos 15 minutos.
  let last;
  for (let i = 0; i < 12; i += 1) last = await wifi.call('/api/admin/login', { method: 'POST', body: { email: 'dueno@casa.es', password: 'adivinando' } });
  assert.equal(last.status, 429);
});
