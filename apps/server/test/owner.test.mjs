// Modo propietario: activación con enlace de un solo uso, contraseña propia, ocultar/mostrar platos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/db.mjs';
import { createSetupCode } from '../lib/auth.mjs';

let server; let base; let cookie = '';
before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', SESSION_SECRET: 'secreto' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await closeDb(); });

const api = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, ...(opts.headers || {}) } });
const post = (path, body, method = 'POST') => api(path, { method, headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });

test('sin contraseña creada, el panel pide activación y nadie puede entrar', async () => {
  const s = await (await api('/api/admin/session')).json();
  assert.deepEqual(s, { enabled: true, loggedIn: false, needsSetup: true });
  assert.equal((await post('/api/admin/login', { password: 'loquesea' })).status, 401);
  assert.equal((await post('/api/admin/setup', { code: 'inventado', password: 'contraseña-larga' })).status, 403);
});

test('con el enlace de activación el propietario crea su contraseña (un solo uso)', async () => {
  const code = await createSetupCode();
  assert.equal((await post('/api/admin/setup', { code, password: 'corta' })).status, 400);
  const ok = await post('/api/admin/setup', { code, password: 'mi-carta-2026' });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(ok.headers.get('set-cookie'), /Max-Age=7776000/);
  assert.equal((await post('/api/admin/setup', { code, password: 'otra-mas-larga' })).status, 409, 'el enlace no sirve dos veces');
  const s = await (await api('/api/admin/session')).json();
  assert.equal(s.loggedIn, true);
  assert.equal(s.needsSetup, false);
});

test('entrar con la contraseña y cambiarla', async () => {
  const saved = cookie; cookie = '';
  assert.equal((await post('/api/admin/login', { password: 'incorrecta' })).status, 401);
  const ok = await post('/api/admin/login', { password: 'mi-carta-2026' });
  assert.equal(ok.status, 200);
  cookie = saved;
  assert.equal((await post('/api/admin/password', { current: 'mala', next: 'nueva-clave-9' })).status, 403);
  assert.equal((await post('/api/admin/password', { current: 'mi-carta-2026', next: 'nueva-clave-9' })).status, 200);
  const old = cookie; cookie = '';
  assert.equal((await post('/api/admin/login', { password: 'mi-carta-2026' })).status, 401);
  assert.equal((await post('/api/admin/login', { password: 'nueva-clave-9' })).status, 200);
  cookie = old;
});

test('ocultar y mostrar un plato; un visitante no puede hacerlo', async () => {
  const saved = cookie; cookie = '';
  assert.equal((await post('/api/admin/dishes/pizza/published', { published: false }, 'PATCH')).status, 401);
  cookie = saved;
  assert.equal((await post('/api/admin/dishes/pizza/published', { published: false }, 'PATCH')).status, 200);
  let menu = await (await fetch(base + '/menu.json')).json();
  assert.ok(!menu.dishes.some((d) => d.id === 'pizza'));
  assert.equal((await post('/api/admin/dishes/pizza/published', { published: true }, 'PATCH')).status, 200);
  menu = await (await fetch(base + '/menu.json')).json();
  assert.ok(menu.dishes.some((d) => d.id === 'pizza'));
  assert.equal((await post('/api/admin/dishes/no-existe/published', { published: true }, 'PATCH')).status, 404);
});

test('un enlace de recuperación nuevo anula la contraseña anterior', async () => {
  await createSetupCode();
  const s = await (await fetch(base + '/api/admin/session')).json();
  assert.equal(s.needsSetup, true);
  assert.equal((await post('/api/admin/login', { password: 'nueva-clave-9' })).status, 401);
});
