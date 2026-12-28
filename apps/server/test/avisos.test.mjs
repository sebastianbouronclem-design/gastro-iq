// Avisos en el móvil: cifrado (ejemplo oficial del RFC 8291), firma del servidor, a quién llega cada aviso y cuándo.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, q, inRestaurant, setSetting } from '../lib/base/db.mjs';
import { configureAvisos, encrypt, settled } from '../lib/servicio/avisos.mjs';
import { motorState } from '../lib/modelos3d/motor.mjs';

let base; let server; let root; let chef; let mozo; let token;
const sent = []; let answer = 201;
const S = '/r/sol';
const call = (path, cookie = '', method = 'GET', body) => fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: body instanceof FormData || !body ? body : JSON.stringify(body) });
const ok = async (r, status = 200) => { const res = await r; if (res.status !== status) assert.fail(`${res.url} ${res.status} ${await res.text()}`); return res; };
const cookieOf = async (r, s) => (await ok(r, s)).headers.get('set-cookie').split(';')[0];
const motor = (path, body) => fetch(`${base}/api/worker/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: body instanceof FormData ? body : body && JSON.stringify(body) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Móvil simulado: sus claves, su dirección y lo que descifra. */
function phone(name, host = 'fcm.googleapis.com') {
  const k = createECDH('prime256v1'); k.generateKeys(); const auth = randomBytes(16); const endpoint = `https://${host}/fcm/send/${name}`;
  return { endpoint, sub: { endpoint, keys: { p256dh: k.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
    read(body) {
      const salt = body.subarray(0, 16); const theirs = body.subarray(21, 21 + body[20]); const data = body.subarray(21 + body[20]);
      const d = (i, s, info, n) => Buffer.from(hkdfSync('sha256', i, s, info, n));
      const ikm = d(k.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), k.getPublicKey(), theirs]), 32);
      const c = createDecipheriv('aes-128-gcm', d(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), d(ikm, salt, 'Content-Encoding: nonce\0', 12));
      c.setAuthTag(data.subarray(-16));
      const plain = Buffer.concat([c.update(data.subarray(0, -16)), c.final()]);
      assert.equal(plain.at(-1), 2);
      return JSON.parse(plain.subarray(0, -1).toString());
    } };
}
const phones = { chef: phone('chef'), mozo: phone('mozo', 'web.push.apple.com'), sebas: phone('sebas', 'updates.push.services.mozilla.com') };
const inbox = (p) => sent.filter((s) => s.url === p.endpoint).map((s) => p.read(s.init.body));

before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', NODE_ENV: 'test', SESSION_SECRET: 'solo-pruebas', ADMIN_PASSWORD: 'clave-raiz-1', SUPERADMIN_USER_ID: '1', PUBLIC_URL: 'https://carta.example',
    AVISOS: { post: async (url, init) => { sent.push({ url, init }); return new Response(null, { status: answer }); }, motorDelay: 20, uploadDelay: 250 } });
  server = app.listen(0); base = `http://127.0.0.1:${server.address().port}`;
  root = await cookieOf(call('/api/admin/login', '', 'POST', { email: 'sebas@giq.pe', password: 'clave-raiz-1' }));
  const { link } = await (await ok(call('/api/admin/restaurants', root, 'POST', { slug: 'sol', name: 'La Terraza', email: 'chef@sol.pe' }), 201)).json();
  chef = await cookieOf(call(`${S}/api/admin/invite`, '', 'POST', { code: link.split('=')[1], password: 'clave-chef-1' }));
  const inv = await (await ok(call(`${S}/api/admin/users`, chef, 'POST', { email: 'mozo@sol.pe' }), 201)).json();
  mozo = await cookieOf(call(`${S}/api/admin/invite`, '', 'POST', { code: inv.link.split('=')[1], password: 'clave-mozo-1' }));
  token = (await (await ok(call('/api/admin/worker/token', root, 'POST'))).json()).token;
  await ok(call('/api/admin/restaurants/sol/motor', root, 'PUT', { enabled: true }));
  const f = new FormData(); for (const [k, v] of Object.entries({ name: 'Lomo saltado', price: '30', allergens: 'soja' })) f.set(k, v);
  await ok(call(`${S}/api/admin/dishes`, chef, 'POST', f), 201);
});
beforeEach(() => { sent.length = 0; answer = 201; });
after(async () => { await settled(); server.close(); await closeDb(); });

test('cifra igual que el ejemplo oficial del RFC 8291', () => {
  const own = createECDH('prime256v1'); own.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  const out = encrypt('When I grow up, I want to be a watermelon', { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, { own, salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url') });
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('solo se apuntan móviles de quien tiene sesión y de servicios de avisos conocidos', async () => {
  await ok(call(`${S}/api/admin/avisos`), 401);
  for (const endpoint of ['https://malo.example/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.malo.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'nada']) await ok(call(`${S}/api/admin/avisos`, chef, 'POST', { ...phones.chef.sub, endpoint }), 400);
  await ok(call(`${S}/api/admin/avisos`, chef, 'POST', { ...phones.chef.sub, keys: { p256dh: 'AAAA', auth: 'AAAA' } }), 400);
  await ok(call(`${S}/api/admin/avisos`, chef, 'POST', phones.chef.sub), 201);
  await ok(call(`${S}/api/admin/avisos`, mozo, 'POST', phones.mozo.sub), 201);
  await ok(call('/api/admin/avisos', root, 'POST', phones.sebas.sub), 201);
  await ok(call(`${S}/api/admin/avisos/prueba`, chef, 'POST', { endpoint: phones.chef.endpoint }));
  assert.equal(inbox(phones.chef)[0].title, 'Avisos activados');
  await ok(call(`${S}/api/admin/avisos/prueba`, mozo, 'POST', { endpoint: phones.chef.endpoint }), 502);
});

test('cada envío va firmado para su servicio con la clave del servidor', async () => {
  const { key } = await (await ok(call(`${S}/api/admin/avisos`, chef))).json();
  assert.equal(key, (await (await ok(call('/api/admin/avisos', root))).json()).key, 'una clave para todos los locales');
  await ok(call(`${S}/api/admin/avisos/prueba`, mozo, 'POST', { endpoint: phones.mozo.endpoint }));
  const h = sent[0].init.headers; const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(h.Authorization);
  const [a, b, c] = jwt.split('.'); const claims = JSON.parse(Buffer.from(b, 'base64url'));
  assert.equal(k, key); assert.equal(claims.aud, 'https://web.push.apple.com'); assert.equal(claims.sub, 'https://carta.example');
  assert.ok(claims.exp - Date.now() / 1000 < 24 * 3600);
  const p = Buffer.from(key, 'base64url');
  const pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') } });
  assert.ok(verify('SHA256', Buffer.from(`${a}.${b}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(c, 'base64url')));
  assert.ok(!(await q("SELECT value FROM public.settings WHERE key='push_keys'"))[0].value.includes('"d"'), 'la clave privada se guarda cifrada');
});

async function scan() {
  const { id } = await (await ok(call(`${S}/api/admin/dishes/lomo-saltado/captura`, chef, 'POST'), 201)).json();
  const jpg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#a76' } }).jpeg().toBuffer();
  for (let i = 0; i < 24; i += 6) { const f = new FormData(); f.set('offset', String(i)); for (let n = 0; n < 6; n++) f.append('fotos', new Blob([jpg], { type: 'image/jpeg' }), 'f.jpg'); await ok(call(`${S}/api/admin/capturas/${id}/fotos`, chef, 'POST', f)); }
  return id;
}
const finish = (id) => ok(call(`${S}/api/admin/capturas/${id}/listo`, chef, 'POST', { expected: 24, mat: 'A2' }), 202);

test('laptop apagada con un escaneo en cola: avisa solo a la administración, y no repite', async () => {
  await q("DELETE FROM public.settings WHERE key='worker_last_seen'");
  const id = await scan(); await finish(id); await finish(id); await wait(80); await settled();
  assert.deepEqual(sent.map((s) => s.url), [phones.sebas.endpoint]);
  const [m] = inbox(phones.sebas);
  assert.match(m.title, /laptop está apagada/); assert.match(m.body, /«Lomo saltado» de La Terraza/);
});

test('motor encendido: sin aviso si procesa solo; con aviso si espera a que alguien pulse', async () => {
  await ok(motor('heartbeat', { name: 'pc', engines: ['real', 'ia'], auto: true }));
  assert.deepEqual(await motorState(), { on: true, auto: true });
  await ok(motor('heartbeat', { name: 'pc', engines: ['real', 'ia'], auto: false }));
  assert.deepEqual(await motorState(), { on: true, auto: false });
  await ok(motor('heartbeat', { name: 'pc', engines: ['real', 'ia'] }));
  assert.equal((await motorState()).auto, true, 'un motor antiguo no lo dice');
  assert.equal((await motorState(Date.now() + 10 * 3600_000)).on, false);
});

test('3D listo: avisa a todo el equipo del local, con enlace a su panel; si falla, dice el motivo', async () => {
  const job = await (await ok(motor('claim', { engines: ['real', 'ia'] }))).json();
  const glb = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));
  const f = new FormData(); f.set('model', new Blob([glb]), 'm.glb'); f.set('engineUsed', 'real');
  await ok(motor(`scans/${job.id}/result`, f)); await settled();
  assert.deepEqual(new Set(sent.map((s) => s.url)), new Set([phones.chef.endpoint, phones.mozo.endpoint]));
  assert.deepEqual(inbox(phones.mozo)[0], { url: '/r/sol/panel/#platos', title: 'El 3D de «Lomo saltado» está listo', body: 'Revísalo y ponlo en tu carta.', tag: '3d-lomo-saltado' });
  sent.length = 0;
  await finish(await scan());
  const next = await (await ok(motor('claim', { engines: ['real', 'ia'] }))).json();
  await ok(motor(`scans/${next.id}/fail`, { error: 'x' })); await settled();
  assert.match(inbox(phones.chef)[0].title, /Hay que repetir el escaneo de «Lomo saltado»/);
});

test('fotos a medio enviar: un aviso si el móvil deja de mandar, ninguno si termina o se cancela', async () => {
  const id = await scan(); await wait(400); await settled();
  assert.match(inbox(phones.chef)[0].title, /Faltan fotos de «Lomo saltado» por enviar/);
  assert.match(inbox(phones.chef)[0].body, /Han llegado 24/);
  assert.equal(inbox(phones.sebas).length, 0);
  const s = await (await ok(call(`${S}/api/admin/capturas/${id}`, chef))).json();
  assert.deepEqual([s.status, s.frames], ['enviando', 24]);
  await ok(call(`${S}/api/admin/capturas/${id}`, chef, 'DELETE'), 204);
  sent.length = 0;
  const other = await scan(); await ok(call(`${S}/api/admin/capturas/${other}`, chef, 'DELETE'), 204); await wait(400); await settled();
  assert.equal(sent.length, 0);
});

test('un móvil que ya no existe se borra solo; quitar el acceso borra sus avisos', async () => {
  const site = (await q("SELECT id,slug FROM public.giq_restaurants WHERE slug='sol'"))[0];
  const devices = () => inRestaurant(site, () => q('SELECT endpoint FROM push_subs ORDER BY id'));
  answer = 410;
  await ok(call(`${S}/api/admin/avisos/prueba`, chef, 'POST', { endpoint: phones.chef.endpoint }), 502);
  assert.deepEqual((await devices()).map((d) => d.endpoint), [phones.mozo.endpoint]);
  const { users } = await (await ok(call(`${S}/api/admin/users`, chef))).json();
  await ok(call(`${S}/api/admin/users/${users.find((u) => u.email === 'mozo@sol.pe').id}`, chef, 'DELETE'), 204);
  assert.equal((await devices()).length, 0);
  // Si cambia el secreto del servidor, las claves viejas no sirven: se crean otras y cada móvil se apunta de nuevo.
  const before = (await (await ok(call('/api/admin/avisos', root))).json()).key;
  configureAvisos({ secret: 'otro-secreto' });
  assert.notEqual((await (await ok(call('/api/admin/avisos', root))).json()).key, before);
  await setSetting('fin', '1');
});
