// Acceso con Google contra un emisor simulado: firma, destinatario, navegador, invitaciones, varios locales y revocación.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createApp } from '../server.mjs';
import { closeDb, q, inRestaurant } from '../lib/base/db.mjs';
import { sameMailbox } from '../lib/acceso/google.mjs';

const CLIENT = '123-abc.apps.googleusercontent.com';
const good = generateKeyPairSync('rsa', { modulusLength: 2048 });
const evil = generateKeyPairSync('rsa', { modulusLength: 2048 });
let base; let server; let keys; let keyHits = 0;
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function token(claims, { key = good.privateKey, kid = 'k1', alg = 'RS256' } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg, kid, typ: 'JWT' })}.${b64({ iss: 'https://accounts.google.com', aud: CLIENT, iat: t, exp: t + 3600, email_verified: true, name: 'Ana Ríos', ...claims })}`;
  return `${body}.${alg === 'none' ? '' : sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`;
}
before(async () => {
  keys = http.createServer((_req, res) => { keyHits++; res.setHeader('Cache-Control', 'public, max-age=3600'); res.end(JSON.stringify({ keys: [{ ...good.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] })); }).listen(0);
  const app = await createApp({ DATABASE_URL: 'pglite:memory', NODE_ENV: 'test', SEED: 'false', SESSION_SECRET: 'solo-pruebas', ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1',
    GOOGLE_CLIENT_ID: CLIENT, GOOGLE_KEYS_URL: `http://127.0.0.1:${keys.address().port}/` });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); keys.close(); await closeDb(); });

/** Navegador mínimo: guarda cookies y no sigue redirecciones. */
function browser() {
  const jar = new Map();
  const call = async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual',
      headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), Origin: form ? 'https://accounts.google.com' : base, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: form ? new URLSearchParams(form) : body && JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (/Expires=Thu, 01 Jan 1970/.test(c)) jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return res;
  };
  /** Pulsa «Continuar con Google» y vuelve con la identidad indicada. */
  const google = async (claims, query = '', opts) => {
    const go = await call(`/auth/google${query}`);
    const u = new URL(go.headers.get('location'));
    const res = await call('/auth/google/vuelta', { method: 'POST', form: { state: u.searchParams.get('state'), id_token: token({ nonce: u.searchParams.get('nonce'), ...claims }, opts) } });
    return { to: res.headers.get('location'), status: res.status, url: u };
  };
  return { call, google, jar };
}
const json = async (r, status = 200) => { const res = await r; assert.equal(res.status, status, res.url); return res.json(); };
const root = browser();
const sites = {};
async function local(slug, email) {
  const made = await json(root.call('/api/admin/restaurants', { method: 'POST', body: { slug, name: `Local ${slug}`, email } }), 201);
  sites[slug] = { code: made.link.split('=')[1], panel: `/r/${slug}/panel/` };
}
const session = async (b, slug) => (await json(b.call(`${slug ? `/r/${slug}` : ''}/api/admin/session`))).user;

test('la petición a Google pide solo la identidad, sin secretos y sin enseñar la invitación', async () => {
  await json(root.call('/api/admin/login', { method: 'POST', body: { email: 'sebas@gmail.com', password: 'clave-raiz-1' } }));
  await local('sol', 'ana.rios@gmail.com');
  const res = await browser().call(`/auth/google?local=sol&invitacion=${sites.sol.code}`);
  const u = new URL(res.headers.get('location'));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('client_id'), CLIENT);
  assert.equal(u.searchParams.get('redirect_uri'), `${base}/auth/google/vuelta`);
  assert.equal(u.searchParams.get('response_type'), 'id_token');
  assert.equal(u.searchParams.get('response_mode'), 'form_post');
  assert.equal(u.searchParams.get('scope'), 'openid email profile');
  assert.ok(!u.href.includes(sites.sol.code), 'el código de invitación viaja cifrado');
  assert.match(res.headers.getSetCookie()[0], /HttpOnly/);
});

test('no entra nadie con una identidad falsa, de otra app, caducada o de otro navegador', async () => {
  const me = { sub: '1', email: 'sebas@gmail.com' };
  const past = Math.floor(Date.now() / 1000) - 7200;
  for (const [claims, opts] of [[me, { key: evil.privateKey }], [me, { alg: 'none' }], [me, { kid: 'otra' }], [{ ...me, aud: 'otra-app' }], [{ ...me, iss: 'https://malo.example' }], [{ ...me, exp: past }], [{ ...me, nonce: 'x' }]]) {
    const b = browser(); const r = await b.google(claims, '', opts);
    assert.equal(r.to, '/panel/?entrar&acceso=caducado');
    assert.equal(await session(b), null);
  }
  // Respuesta válida, pero llevada a otro navegador (sin su cookie).
  const victim = browser(); const other = browser();
  const u = new URL((await victim.call('/auth/google')).headers.get('location'));
  const form = { state: u.searchParams.get('state'), id_token: token({ ...me, nonce: u.searchParams.get('nonce') }) };
  assert.equal((await other.call('/auth/google/vuelta', { method: 'POST', form })).headers.get('location'), '/panel/?entrar&acceso=caducado');
  assert.equal((await browser().call('/auth/google/vuelta', { method: 'POST', form: { state: 'inventado', id_token: 'a.b.c' } })).headers.get('location'), '/panel/?entrar&acceso=caducado');
  assert.ok(keyHits < 6, 'las claves de Google se guardan en memoria');
});

test('quien no está invitado no entra ni crea nada', async () => {
  const before = (await q('SELECT count(*)::int n FROM public.users'))[0].n;
  const b = browser();
  assert.equal((await b.google({ sub: '99', email: 'curioso@gmail.com' })).to, '/panel/?entrar&acceso=sin-acceso');
  assert.equal((await b.google({ sub: '99', email: 'curioso@gmail.com' }, '?local=sol')).to, '/r/sol/panel/?acceso=sin-acceso');
  assert.equal((await q('SELECT count(*)::int n FROM public.users'))[0].n, before);
});

const ana = { sub: 'ana-1', email: 'anarios@gmail.com' };
test('la persona invitada entra sin contraseña; Gmail ignora los puntos y el enlace queda gastado', async () => {
  const b = browser();
  assert.equal((await b.google(ana)).to, '/r/sol/panel/');
  const me = await session(b, 'sol');
  assert.deepEqual([me.email, me.name, me.isOwner, me.password, me.google], ['ana.rios@gmail.com', 'Ana Ríos', true, false, 'anarios@gmail.com']);
  assert.equal((await b.call('/r/sol/api/admin/dishes')).status, 200);
  assert.equal((await b.call('/api/admin/dishes')).status, 401, 'solo en su local');
  assert.equal((await browser().call('/r/sol/api/admin/invite', { method: 'POST', body: { code: sites.sol.code, password: 'otra-clave-1' } })).status, 403);
  assert.equal((await b.call('/r/sol/api/admin/2fa')).status, 409, 'sin contraseña, la verificación en dos pasos es la de Google');
  // Mismo correo, otra cuenta de Google (correo reciclado): no entra.
  assert.equal((await browser().google({ sub: 'otra-persona', email: 'ana.rios@gmail.com' })).to, '/panel/?entrar&acceso=sin-acceso');
  // La misma persona, aunque cambie su correo de Google.
  assert.equal((await browser().google({ sub: 'ana-1', email: 'nuevo@gmail.com' })).to, '/r/sol/panel/');
});

test('un correo que no gestiona Google solo sirve con el enlace de invitación', async () => {
  await local('mar', 'hola@cevicheria.pe');
  const luis = { sub: 'luis-1', email: 'hola@cevicheria.pe' };
  assert.equal((await browser().google(luis)).to, '/panel/?entrar&acceso=sin-acceso', 'Google no garantiza ese correo');
  assert.equal((await browser().google({ ...luis, sub: 'x', hd: 'otro.pe' })).to, '/panel/?entrar&acceso=sin-acceso');
  const b = browser();
  assert.equal((await b.google({ sub: 'luis-1', email: 'luis@gmail.com' }, `?local=mar&invitacion=${sites.mar.code}`)).to, '/r/mar/panel/');
  assert.equal((await session(b, 'mar')).google, 'luis@gmail.com');
  assert.equal((await browser().google({ sub: 'ladrona', email: 'l@gmail.com' }, `?local=mar&invitacion=${sites.mar.code}`)).to, '/r/mar/panel/?acceso=sin-acceso', 'el enlace vale una vez');
  assert.equal((await browser().google({ sub: 'luis-1', email: 'luis@gmail.com' })).to, '/r/mar/panel/', 'después entra sin enlace');
});

test('quien trabaja en varios locales elige; la elección no permite entrar en otros', async () => {
  const luis = browser(); await luis.google({ sub: 'luis-1', email: 'luis@gmail.com' }, '?local=mar');
  await json(luis.call('/r/mar/api/admin/users', { method: 'POST', body: { email: 'anarios@gmail.com' } }), 201);
  const b = browser();
  assert.equal((await b.google(ana)).to, '/panel/?entrar&elegir');
  const { locales } = await json(b.call('/api/acceso/locales'));
  assert.deepEqual(locales.map((l) => l.name), ['Local sol', 'Local mar']);
  assert.equal((await b.call('/api/acceso/entrar', { method: 'POST', body: { id: 0 } })).status, 401, 'la raíz no estaba en la lista');
  const { panel } = await json(b.call('/api/acceso/entrar', { method: 'POST', body: { id: locales[1].id } }));
  assert.equal(panel, '/r/mar/panel/');
  assert.equal((await session(b, 'mar')).isOwner, false);
  assert.equal(await session(b, 'sol'), null);
  assert.equal((await browser().call('/api/acceso/locales')).status, 401);
});

test('la administración entra con Google en la misma página; con dos pasos propios, se pide la contraseña', async () => {
  const b = browser();
  assert.equal((await b.google({ sub: 'seb', email: 'sebas@gmail.com' })).to, '/panel/');
  assert.equal((await session(b)).superadmin, true);
  assert.equal((await session(b)).password, true, 'la contraseña sigue valiendo');
  await q("UPDATE public.users SET totp_secret='v1:x' WHERE id=1");
  assert.equal((await browser().google({ sub: 'seb', email: 'sebas@gmail.com' })).to, '/panel/?entrar&acceso=dos-pasos');
  await q('UPDATE public.users SET totp_secret=NULL WHERE id=1');
});

test('quitar o restablecer el acceso cierra la sesión y desvincula Google', async () => {
  const luis = browser(); await luis.google({ sub: 'luis-1', email: 'luis@gmail.com' }, '?local=mar');
  const eva = browser();
  await json(luis.call('/r/mar/api/admin/users', { method: 'POST', body: { email: 'eva@gmail.com' } }), 201);
  assert.equal((await eva.google({ sub: 'eva', email: 'eva@gmail.com' })).to, '/r/mar/panel/');
  const { users } = await json(luis.call('/r/mar/api/admin/users'));
  const id = users.find((u) => u.email === 'eva@gmail.com').id;
  const { link } = await json(luis.call(`/r/mar/api/admin/users/${id}/invite`, { method: 'POST' }));
  assert.equal(await session(eva, 'mar'), null);
  await json(eva.call('/r/mar/api/admin/invite', { method: 'POST', body: { code: link.split('=')[1], password: 'clave-de-eva' } }));
  assert.equal((await eva.google({ sub: 'eva', email: 'eva@gmail.com' })).to, '/r/mar/panel/', 'con contraseña y con Google');
  assert.equal((await luis.call(`/r/mar/api/admin/users/${id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await browser().google({ sub: 'eva', email: 'eva@gmail.com' })).to, '/panel/?entrar&acceso=sin-acceso');
});

test('la contraseña también vale en la entrada común, sin revelar qué correos existen', async () => {
  const b = browser();
  const luis = browser(); await luis.google({ sub: 'luis-1', email: 'luis@gmail.com' }, '?local=mar');
  const { link } = await json(luis.call('/r/mar/api/admin/users', { method: 'POST', body: { email: 'caja@gmail.com' } }), 201);
  await json(b.call('/r/mar/api/admin/invite', { method: 'POST', body: { code: link.split('=')[1], password: 'clave-de-caja' } }));
  const c = browser();
  assert.equal((await json(c.call('/api/admin/login', { method: 'POST', body: { email: 'caja@gmail.com', password: 'clave-de-caja', directory: true } }))).panel, '/r/mar/panel/');
  assert.ok(await session(c, 'mar'));
  const no = async (email) => { const r = await browser().call('/api/admin/login', { method: 'POST', body: { email, password: 'mala-clave-9', directory: true } }); return [r.status, (await r.json()).error]; };
  assert.deepEqual(await no('caja@gmail.com'), await no('nadie@gmail.com'));
});

test('un local suspendido no aparece ni deja entrar', async () => {
  await json(root.call('/api/admin/restaurants/sol', { method: 'PATCH', body: { active: false } }));
  assert.equal((await browser().google(ana)).to, '/r/mar/panel/');
  assert.equal((await browser().google(ana, '?local=sol')).to, '/r/sol/panel/?acceso=sin-acceso');
  await json(root.call('/api/admin/restaurants/sol', { method: 'PATCH', body: { active: true } }));
  assert.equal(sameMailbox('Juan.Perez+carta@googlemail.com'), 'juanperez@gmail.com');
  assert.equal(sameMailbox('juan.perez@local.pe'), 'juan.perez@local.pe');
  const [s] = await q("SELECT id,slug FROM public.giq_restaurants WHERE slug='sol'");
  assert.equal((await inRestaurant(s, () => q('SELECT 1 FROM users WHERE google_sub IS NOT NULL'))).length, 1);
});

test('con la sesión abierta, la entrada común va directa al panel; al salir vuelve a pedir la cuenta', async () => {
  const to = async (b, path) => { // sigue las redirecciones propias
    for (let i = 0; i < 6; i++) { const r = await b.call(path); const l = r.headers.get('location'); if (!l) { assert.equal(r.status, 200, path); return path; } path = l; }
    assert.fail('redirecciones sin fin');
  };
  const boss = browser();
  assert.equal(await to(boss, '/entrar'), '/panel/?entrar');
  assert.equal(boss.jar.size, 0, 'a quien no ha entrado no se le guarda nada');
  await json(boss.call('/api/admin/login', { method: 'POST', body: { email: 'sebas@gmail.com', password: 'clave-raiz-1' } }));
  assert.equal(await to(boss, '/entrar'), '/panel/', 'también sin haber abierto antes el panel');
  await session(boss);
  assert.equal(await to(boss, '/entrar'), '/panel/');
  assert.equal(await to(boss, '/panel/?entrar'), '/panel/', 'vale también la dirección que se guarda en favoritos');
  assert.equal(await to(boss, '/panel/?entrar&acceso=cancelado'), '/panel/?entrar&acceso=cancelado', 'los avisos de Google se siguen viendo');
  await boss.call('/api/admin/logout', { method: 'POST' });
  assert.equal(await to(boss, '/entrar'), '/panel/?entrar');

  await local('luna', 'luna.recuerda@gmail.com');
  const b = browser();
  assert.equal((await b.google({ sub: 'g-luna-r', email: 'luna.recuerda@gmail.com' })).to, '/r/luna/panel/');
  assert.ok(await session(b, 'luna'));
  assert.equal(await to(b, '/entrar'), '/r/luna/panel/');
  assert.equal(await to(b, '/panel/?entrar'), '/r/luna/panel/');
  // Sesión del local revocada: se olvida la pista y se puede entrar con otra cuenta.
  const { id } = await inRestaurant(await (await import('../lib/base/db.mjs')).one("SELECT id,slug,epoch FROM public.giq_restaurants WHERE slug='luna'"), () => q('UPDATE users SET session_version=session_version+1 RETURNING id')).then((r) => r[0]);
  assert.ok(id);
  assert.equal(await to(b, '/entrar'), '/panel/?entrar');
  assert.ok(!b.jar.has('giq_ultimo'));
  // Una pista inventada no lleva a ninguna parte.
  for (const bad of ['no-existe', '../../x', '%2F%2Fmalo.com']) { b.jar.set('giq_ultimo', bad); assert.equal(await to(b, '/entrar'), '/panel/?entrar'); }
});
