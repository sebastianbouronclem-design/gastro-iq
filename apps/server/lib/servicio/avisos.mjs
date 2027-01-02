// Avisos en el móvil (Web Push: RFC 8030, 8188, 8291 y 8292), sin servicios de pago ni dependencias.
// El contenido va cifrado hasta el móvil: Apple, Google, Mozilla o Microsoft solo lo entregan.
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import { inRestaurant, restaurant, q, one, getSetting, setSetting } from '../base/db.mjs';
import { seal, open } from '../base/cifrado.mjs';
import { motorState } from '../modelos3d/motor.mjs';
import { AppError } from '../base/errores.mjs';

// La dirección la envía el navegador: solo se aceptan los servicios de avisos conocidos.
const SERVICES = [/^fcm\.googleapis\.com$/, /^([\w-]+\.)*push\.services\.mozilla\.com$/, /^([\w-]+\.)*push\.apple\.com$/, /^([\w-]+\.)*notify\.windows\.com$/];
const MAX_DEVICES = 8;
let conf = { secret: '', contact: 'https://gastro-iq.onrender.com', admin: '', post: (url, init) => fetch(url, init), motorDelay: 90_000, uploadDelay: 10 * 60_000 };
export function configureAvisos(options) { conf = { ...conf, ...options }; keys = null; lastMotorNotice = 0; lastFullNotice = 0; }

/* ---------- Claves del servidor (VAPID): se crean una vez y la privada se guarda cifrada ---------- */
let keys = null;
async function serverKeys() {
  if (keys) return keys;
  return inRestaurant(null, async () => {
    const saved = await getSetting('push_keys');
    if (saved) {
      try { const { pub, priv } = JSON.parse(saved); keys = { pub, d: open(priv, conf.secret, 'avisos') }; return keys; } catch { /* cambió SESSION_SECRET: se crean otras y cada móvil se vuelve a apuntar */ }
    }
    const pair = createECDH('prime256v1'); pair.generateKeys();
    // setPrivateKey/generateKeys pueden devolver menos de 32 bytes si empieza por cero.
    const d = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32);
    keys = { pub: pair.getPublicKey().toString('base64url'), d };
    await setSetting('push_keys', JSON.stringify({ pub: keys.pub, priv: seal(d, conf.secret, 'avisos') }));
    if (saved) await q('DELETE FROM push_subs');
    return keys;
  });
}
export const publicKey = async () => (await serverKeys()).pub;

export function vapid(endpoint, { pub, d }, contact, now = Date.now()) {
  const point = Buffer.from(pub, 'base64url');
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'), d: d.toString('base64url') } });
  const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`;
  return `vapid t=${body}.${sign('SHA256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${pub}`;
}

/** Cifrado aes128gcm para un dispositivo (RFC 8291). own y salt solo se fijan en las pruebas. */
export function encrypt(text, { p256dh, auth }, { own = randomKey(), salt = randomBytes(16) } = {}) {
  const theirs = Buffer.from(p256dh, 'base64url'); const mine = own.getPublicKey();
  const derive = (ikm, s, info, n) => Buffer.from(hkdfSync('sha256', ikm, s, info, n));
  const ikm = derive(own.computeSecret(theirs), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const cipher = createCipheriv('aes-128-gcm', derive(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), derive(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
}
function randomKey() { const k = createECDH('prime256v1'); k.generateKeys(); return k; }

/* ---------- Dispositivos ---------- */
export async function addDevice(user, body) {
  let host = '';
  try { const u = new URL(body?.endpoint); if (u.protocol === 'https:' && !u.port && !u.username) host = u.hostname; } catch { /* no válida */ }
  const p = Buffer.from(String(body?.keys?.p256dh || ''), 'base64url'); const a = Buffer.from(String(body?.keys?.auth || ''), 'base64url');
  if (!SERVICES.some((re) => re.test(host)) || body.endpoint.length > 1000 || p.length !== 65 || p[0] !== 4 || a.length !== 16) throw new AppError('Este navegador no admite avisos.');
  try { randomKey().computeSecret(p); } catch { throw new AppError('Este navegador no admite avisos.'); }
  await q(`INSERT INTO push_subs(user_id,endpoint,p256dh,auth) VALUES($1,$2,$3,$4)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth`, [user.id, body.endpoint, p.toString('base64url'), a.toString('base64url')]);
  await q('DELETE FROM push_subs WHERE user_id=$1 AND id NOT IN (SELECT id FROM push_subs WHERE user_id=$1 ORDER BY id DESC LIMIT $2)', [user.id, MAX_DEVICES]);
}
export const removeDevice = (user, endpoint) => q('DELETE FROM push_subs WHERE user_id=$1 AND endpoint=$2', [user.id, String(endpoint || '')]);

/* ---------- Envío ---------- */
async function deliver(rows, message) {
  if (!rows.length) return 0;
  const key = await serverKeys();
  const text = JSON.stringify({ ...message, title: message.title.slice(0, 120), body: message.body.slice(0, 400) });
  const done = await Promise.all(rows.map(async (row) => {
    try {
      const res = await conf.post(row.endpoint, {
        method: 'POST', body: encrypt(text, row), redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapid(row.endpoint, key, conf.contact) },
      });
      if (res.status === 404 || res.status === 410) await q('DELETE FROM push_subs WHERE id=$1', [row.id]); // se desinstaló o quitó el permiso
      else if (!res.ok) console.warn('[avisos]', new URL(row.endpoint).hostname, res.status);
      return res.ok;
    } catch (err) { console.warn('[avisos]', err.message); return false; }
  }));
  return done.filter(Boolean).length;
}
/** Un aviso nunca puede hacer fallar ni retrasar la operación que lo provoca. Usa su propia conexión, fuera de la transacción. */
const pending = new Set();
function later(site, fn) {
  const job = inRestaurant(site, fn).catch((err) => console.error('[avisos]', err.message)).finally(() => pending.delete(job));
  pending.add(job);
}
export const settled = async () => { while (pending.size) await Promise.all(pending); };
const panel = (site) => (site ? `/r/${site.slug}/panel/` : '/panel/');
// En la carta principal cada comercial recibe solo lo de sus platos.
const everyone = (message, dishId = null) => { const site = restaurant() || null; later(site, async () => deliver(await q(`SELECT s.* FROM push_subs s JOIN users u ON u.id=s.user_id
  WHERE $1 OR u.is_owner OR u.id=(SELECT created_by FROM dishes WHERE id=$2)`, [Boolean(site), dishId]), { url: `${panel(site)}#platos`, ...message })); };
const administrator = (message) => { if (conf.admin) later(null, async () => deliver(await q('SELECT * FROM push_subs WHERE user_id=$1', [conf.admin]), { url: '/panel/', ...message })); };
export const testNotice = async (user, endpoint) => {
  const n = await deliver(await q('SELECT * FROM push_subs WHERE user_id=$1 AND endpoint=$2', [user.id, String(endpoint || '')]), { title: 'Avisos activados', body: 'Te avisaremos aquí cuando un 3D esté listo o haya que repetirlo.', url: panel(restaurant()), tag: 'prueba' });
  if (!n) throw new AppError('El aviso no se pudo enviar. Desactiva los avisos y vuelve a activarlos.', 502);
};

/** Preparar el aviso tampoco puede estropear la respuesta: el modelo ya está guardado. */
const quiet = (fn) => async (...args) => { try { await fn(...args); } catch (err) { console.error('[avisos]', err.message); } };
const dishName = async (id) => (await one('SELECT name FROM dishes WHERE id=$1', [id]))?.name || 'tu plato';
export const noticeReady = quiet(async ({ dishId, pending: review }) => {
  const name = await dishName(dishId);
  everyone(review ? { title: `El 3D de «${name}» está listo`, body: 'Revísalo y ponlo en tu carta.', tag: `3d-${dishId}` }
    : { title: `«${name}» ya se ve en 3D`, body: 'El modelo nuevo está en la carta.', tag: `3d-${dishId}` });
});
export const noticeFailed = quiet(async (scanId) => {
  const scan = await one("SELECT dish_id,error,base_id FROM scans WHERE id=$1 AND status='fallido'", [scanId]);
  const name = scan && await dishName(scan.dish_id);
  if (scan) everyone({ title: scan.base_id ? `«${name}»: se queda el 3D que tenías` : `Hay que repetir el escaneo de «${name}»`, body: scan.error || 'El 3D no salió bien.', tag: `3d-${scan.dish_id}` });
});

/* ---------- Motor apagado: aviso a la administración ---------- */
let lastMotorNotice = 0;
/** Se llama al entrar un trabajo en la cola. Espera un poco: justo tras arrancar, el motor aún no ha saludado. */
export const watchMotor = quiet(async (dishId) => {
  const site = restaurant() || null; const name = await dishName(dishId);
  setTimeout(() => later(null, async () => {
    const m = await motorState();
    if ((m.on && m.auto) || Date.now() - lastMotorNotice < 30 * 60_000) return;
    lastMotorNotice = Date.now();
    const where = site ? (await one('SELECT name FROM public.giq_restaurants WHERE id=$1', [site.id]))?.name : null;
    administrator({ title: m.on ? 'Un escaneo espera a que lo proceses' : 'Tu laptop está apagada y hay un escaneo esperando',
      body: `«${name}»${where ? ` de ${where}` : ''}. ${m.on ? 'Ábrelo en Gastro IQ Motor o activa el procesado automático.' : 'Enciéndela y abre Gastro IQ Motor.'}`, tag: 'motor' });
  }), conf.motorDelay).unref();
});

/** No caben más fotos: solo se arregla procesando la cola. Un aviso cada seis horas. */
let lastFullNotice = 0;
export function noticeFull() {
  if (Date.now() - lastFullNotice < 6 * 3600_000) return;
  lastFullNotice = Date.now();
  administrator({ title: 'No caben más escaneos', body: 'La base de datos está casi llena de fotos en espera. Abre Gastro IQ Motor y procesa la cola.', tag: 'espacio' });
}

/* ---------- Fotos a medio enviar ---------- */
const uploads = new Map(); // local/captura → temporizador
const uploadKey = (id) => `${restaurant()?.id || 0}/${id}`;
/** Cada tanda reinicia la cuenta: si pasan diez minutos sin fotos nuevas, se avisa una vez. */
export function watchUpload(id, frames) {
  const key = uploadKey(id); clearTimeout(uploads.get(key));
  const site = restaurant() || null;
  const timer = setTimeout(() => { uploads.delete(key); later(site, async () => {
    const scan = await one("SELECT dish_id FROM scans WHERE id=$1 AND status='enviando' AND frames>0", [Number(id) || 0]);
    if (scan) everyone({ title: `Faltan fotos de «${await dishName(scan.dish_id)}» por enviar`, body: `Han llegado ${frames}. Abre el panel en el móvil con el que escaneaste y seguirá solo.`, tag: `envio-${scan.dish_id}` });
  }); }, conf.uploadDelay);
  timer.unref(); uploads.set(key, timer);
}
export function uploadDone(id) { const key = uploadKey(id); clearTimeout(uploads.get(key)); uploads.delete(key); }
