// Acceso al panel: cada persona del restaurante entra con su cuenta de Google (rutas/acceso.mjs) o con su correo y su contraseña.
// - El primer propietario se crea con un enlace de activación de un solo uso (scripts/setup-code.mjs),
//   o, si venía de la versión con contraseña única, al entrar por primera vez con su correo y esa contraseña.
// - Los propietarios invitan al resto con un enlace de un solo uso (7 días) que comparten por WhatsApp o en mano:
//   no se envían correos (presupuesto 0 €). Quien lo abre crea su propia contraseña.
// - Sesión en cookie firmada con HMAC, larga (90 días). Lleva la versión de sesión del usuario: al cambiar la
//   contraseña, al restablecerla o al quitar el acceso, las sesiones abiertas dejan de valer en todos los dispositivos.
import { createHmac, timingSafeEqual, scrypt as scryptCb, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { restaurant, tx, q, one, getSetting, setSetting, deleteSetting } from '../base/db.mjs';
import { sha256 } from '../base/comun.mjs';
import { cookie, sameOrigin } from '../base/http.mjs';
import { checkCode, newSecret, otpauth, base32 } from './dos-pasos.mjs';
import { open, seal } from '../base/cifrado.mjs';
import { AppError } from '../base/errores.mjs';

const scrypt = promisify(scryptCb);
const cookieName=()=>restaurant()?'giq_site_'+restaurant().id:'giq_session';
const cookiePath=()=>restaurant()?'/r/'+restaurant().slug+'/':'/';
const MAX_AGE_S = 90 * 24 * 3600;
const INVITE_DAYS = 7;
export const MIN_PASSWORD = 8;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sameHex = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/* ---------- Contraseñas ----------
 * scrypt con el coste mínimo que recomienda OWASP (N=2^14, r=8, p=5). Las guardadas antes de la 0.20 (p=1) siguen valiendo y
 * se refuerzan solas la primera vez que su dueño entra. */
const COST = { N: 16384, r: 8, p: 5 };
const derive = (password, salt, p = COST.p) => scrypt(String(password), salt, 32, { ...COST, p });
export async function hashPassword(password) {
  const salt = randomBytes(16);
  return ['scrypt5', salt.toString('hex'), (await derive(password, salt)).toString('hex')].join('$');
}
const isOld = (stored) => String(stored).startsWith('scrypt$');

const DUMMY_HASH = `scrypt5$${'0'.repeat(32)}$${'0'.repeat(64)}`;
async function verifyHash(password, stored) {
  const [alg, saltHex, keyHex] = String(stored || DUMMY_HASH).split('$');
  if (!['scrypt', 'scrypt5'].includes(alg) || !saltHex || !keyHex) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const key = await derive(password, salt, alg === 'scrypt' ? 1 : COST.p);
  if (alg === 'scrypt') await derive('x', salt, COST.p - 1); // tarda lo mismo que las nuevas: el tiempo no dice nada de la cuenta
  const expected = Buffer.from(keyHex, 'hex');
  return Boolean(stored) && expected.length === key.length && timingSafeEqual(expected, key);
}

/** Una cuenta sirve para entrar si tiene contraseña o está unida a Google; si no, es una invitación pendiente. */
export const isActive = (u) => Boolean(u && (u.hash || u.google_sub));
const ACTIVE = '(hash IS NOT NULL OR google_sub IS NOT NULL)';
/** Gasta el mismo tiempo que comprobar una contraseña real, para no revelar si un correo existe. */
export const wasteTime = (password) => verifyHash(String(password || 'x'), null);

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('Escribe un correo válido.');
  return email;
}

// Las primeras que prueba cualquiera. También se rechazan las repeticiones (aaaaaaaa), las series (12345678) y el propio correo.
const COMMON = new Set(('password passw0rd password1 contraseña contrasena qwertyui qwerty123 qwertyuiop asdfghjk asdfghjkl zxcvbnm1 1q2w3e4r 1qaz2wsx abc12345 abcd1234 '
  + 'iloveyou teamo123 tequiero teamomucho admin123 administrador administrator restaurante restaurant cevicheria gastroiq gastro-iq bienvenido welcome1 '
  + 'peru2026 peru2027 peru1234 lima2026 lima1234 alianzalima universitario sporting realmadrid barcelona futbol123 hola1234 hola12345 usuario1 cocina123').split(' '));
const isSerie = (s) => [1, 0, -1].some((step) => [...s].every((c, i) => !i || c.charCodeAt(0) - s.charCodeAt(i - 1) === step));

export function checkNewPassword(password, email = '') {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new AppError(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
  }
  if (password.length > 200) throw new AppError('La contraseña es demasiado larga.');
  const low = password.toLowerCase();
  if (COMMON.has(low) || isSerie(low) || (email && [email, email.split('@')[0]].includes(low))) throw new AppError('Esa contraseña es de las primeras que probaría cualquiera. Elige otra: tres palabras seguidas funcionan bien.');
}

const cleanName = (v) => (typeof v === 'string' ? v.trim().slice(0, 60) : '');

export const userOut = (u, me) => ({
  id: Number(u.id),
  email: u.email,
  name: u.name,
  isOwner: u.is_owner,
  status: isActive(u) ? 'activo' : 'invitado',
  inviteExpires: isActive(u) ? null : u.invite_expires,
  google: u.google_email || null,
  lastLoginAt: u.last_login_at,
  you: me ? Number(me.id) === Number(u.id) : undefined,
});

/** Enlace de activación de un solo uso para crear (o recuperar) la cuenta de un propietario. */
export async function createSetupCode() {
  const code = randomBytes(12).toString('base64url');
  await setSetting('setup_code_hash', sha256(code));
  return code;
}

export function createAuth({ envPassword, secret }) {
  const enabled = Boolean(secret);
  const sign = payload=>{
    const site=restaurant();
    const message=site?'site/'+site.id+'/'+site.epoch+'/'+payload:payload;
    return b64url(createHmac('sha256',secret).update(message).digest());
  };
  const userCount = async () => Number((await one(`SELECT count(*)::int AS n FROM users WHERE ${ACTIVE}`)).n);

  /** ¿Hay alguna forma de entrar? (si no, el panel pide el enlace de activación). */
  async function configured() {
    return (await userCount()) > 0 || (!restaurant() && Boolean(envPassword)) || Boolean(await getSetting('admin_hash'));
  }

  function issue(res, user, secure) {
    const payload = b64url(JSON.stringify({ u: Number(user.id), v: user.session_version, exp: Math.floor(Date.now() / 1000) + MAX_AGE_S }));
    res.cookie(cookieName(), `${payload}.${sign(payload)}`, { httpOnly: true, sameSite: 'lax', secure, maxAge: MAX_AGE_S * 1000, path: cookiePath() });
  }

  /** Usuario de la sesión, o null. Comprueba firma, caducidad, que el usuario existe y la versión de sesión. */
  async function sessionUser(req) {
    if (!enabled) return null;
    const raw = cookie(req, cookieName());
    if (!raw) return null;
    const [payload, sig] = raw.split('.');
    if (!payload || !sig || !sameHex(sign(payload), sig)) return null;
    let data;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    if (!(data.exp > Date.now() / 1000) || !Number.isInteger(data.u)) return null;
    const user = await one('SELECT * FROM users WHERE id = $1', [data.u]);
    if (!isActive(user) || user.session_version !== data.v) return null;
    return user;
  }

  /** Entrar con correo y contraseña. Devuelve el usuario o null. */
  async function login(emailRaw, password, otp) {
    if (!enabled || typeof password !== 'string' || !password) return null;
    let email;
    try { email = normalizeEmail(emailRaw); } catch { return null; }
    const user = await one('SELECT * FROM users WHERE email = $1', [email]);
    if (user?.hash) {
      if (!await verifyHash(password, user.hash)) return null;
      if (user.totp_secret) await useOtp(user, otp);
      const better = isOld(user.hash) ? await hashPassword(password) : user.hash;
      await q('UPDATE users SET last_login_at = now(), hash = CASE WHEN hash = $3 THEN $2 ELSE hash END WHERE id = $1', [user.id, better, user.hash]);
      return user;
    }
    // Paso desde la versión con contraseña única: el primero que entra con ella pasa a ser el propietario.
    if (!restaurant() && (await userCount()) === 0) {
      const legacy = await getSetting('admin_hash');
      const ok = legacy ? await verifyHash(password, legacy)
        : envPassword ? sameHex(sha256(password), sha256(envPassword)) : false;
      if (!ok) return null;
      const created = await one(
        `INSERT INTO users (email, hash, is_owner, last_login_at) VALUES ($1, $2, true, now())
         ON CONFLICT (email) DO UPDATE SET hash = EXCLUDED.hash, is_owner = true, invite_hash = NULL, invite_expires = NULL, last_login_at = now()
         RETURNING *`,
        [email, legacy || await hashPassword(password)],
      );
      await deleteSetting('admin_hash');
      return created;
    }
    await verifyHash(password, null); // mismo tiempo de respuesta exista o no el correo
    return null;
  }

  /** Enlace de activación (primera vez o recuperación): crea o restablece la cuenta de un propietario. */
  async function setup(code, emailRaw, password, name) {
    if (restaurant()) throw new AppError('Usa la invitación de tu restaurante.',403);
    const stored = (await one("SELECT value FROM settings WHERE key='setup_code_hash' FOR UPDATE"))?.value;
    if (!stored || typeof code !== 'string' || !code || !sameHex(sha256(code), stored)) {
      throw new AppError('El enlace de activación no es válido o ya se usó.', 403);
    }
    const email = normalizeEmail(emailRaw);
    checkNewPassword(password, email);
    const user = await one(
      `INSERT INTO users (email, name, hash, is_owner, last_login_at) VALUES ($1, $2, $3, true, now())
       ON CONFLICT (email) DO UPDATE SET hash = EXCLUDED.hash, is_owner = true, invite_hash = NULL, invite_expires = NULL,
         totp_secret = NULL, totp_last = NULL, session_version = users.session_version + 1, last_login_at = now(),
         name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE users.name END
       RETURNING *`,
      [email, cleanName(name), await hashPassword(password)],
    );
    await deleteSetting('setup_code_hash');
    await deleteSetting('admin_hash');
    return user;
  }

  /* ---------- Verificación en dos pasos ---------- */

  /** Acepta cada código una sola vez, también si llegan dos peticiones a la vez. */
  async function useOtp(user, otp) {
    if (otp === undefined || otp === null || otp === '') throw new AppError('Escribe el código de tu app de verificación.', 401, { otp: true });
    const step = checkCode(open(user.totp_secret, secret, 'totp'), otp, user.totp_last);
    const ok = step && await one('UPDATE users SET totp_last=$2 WHERE id=$1 AND COALESCE(totp_last,0) < $2 RETURNING id', [user.id, step]);
    if (!ok) throw new AppError('El código no es correcto o ya se usó. Espera al siguiente.', 401, { otp: true });
  }
  function startTotp(user) {
    if (!user.hash) throw new AppError('Entras con Google: activa la verificación en dos pasos en tu cuenta de Google.', 409);
    const bytes = newSecret();
    return { key: base32(bytes), uri: otpauth(bytes, user.email), token: seal(Buffer.concat([Buffer.from(`${user.id}.`), bytes]), secret, 'totp') };
  }
  async function enableTotp(user, token, code, password) {
    if (!await verifyHash(password ?? '', user.hash)) throw new AppError('La contraseña no es correcta.', 403);
    let bytes;
    try {
      const raw = open(token, secret, 'totp'); const prefix = Buffer.from(`${user.id}.`);
      if (!raw.subarray(0, prefix.length).equals(prefix)) throw new Error('otra cuenta');
      bytes = raw.subarray(prefix.length);
    } catch { throw new AppError('Vuelve a empezar la activación.'); }
    const step = checkCode(bytes, code);
    if (!step) throw new AppError('El código no es correcto. Comprueba la hora del móvil y usa el código actual.');
    return one('UPDATE users SET totp_secret=$2, totp_last=$3, session_version=session_version+1 WHERE id=$1 RETURNING *', [user.id, seal(bytes, secret, 'totp'), step]);
  }
  async function disableTotp(user, password) {
    if (!await verifyHash(password ?? '', user.hash)) throw new AppError('La contraseña no es correcta.', 403);
    return one('UPDATE users SET totp_secret=NULL, totp_last=NULL WHERE id=$1 RETURNING *', [user.id]);
  }

  async function changePassword(user, current, next) {
    if (!await verifyHash(current ?? '', user.hash)) throw new AppError('La contraseña actual no es correcta.', 403);
    checkNewPassword(next, user.email);
    await q('DELETE FROM push_subs WHERE user_id = $1', [user.id]); // el panel vuelve a apuntar este dispositivo
    return one('UPDATE users SET hash = $2, session_version = session_version + 1 WHERE id = $1 RETURNING *', [user.id, await hashPassword(next)]);
  }

  /** Móvil perdido o sesión abierta en otro sitio: deja de valer en todos los dispositivos, también para los avisos. */
  async function closeSessions(user) {
    await q('DELETE FROM push_subs WHERE user_id = $1', [user.id]);
    return one('UPDATE users SET session_version = session_version + 1 WHERE id = $1 RETURNING *', [user.id]);
  }

  /* ---------- Equipo ---------- */

  async function newInvite(id) {
    const code = randomBytes(18).toString('base64url');
    await q('DELETE FROM push_subs WHERE user_id = $1', [id]);
    const user = await one(
      `UPDATE users SET hash = NULL, google_sub = NULL, google_email = NULL, totp_secret = NULL, totp_last = NULL, invite_hash = $2, invite_expires = now() + interval '${INVITE_DAYS} days',
         session_version = session_version + 1 WHERE id = $1 RETURNING *`,
      [id, sha256(code)],
    );
    return { user, code };
  }

  async function listUsers(me) {
    const rows = await q('SELECT * FROM users ORDER BY is_owner DESC, created_at');
    return rows.map((u) => userOut(u, me));
  }

  async function inviteUser({ email: emailRaw, name, isOwner }) {
    const email = normalizeEmail(emailRaw);
    const created = await one('INSERT INTO users (email, name, is_owner) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id', [email, cleanName(name), isOwner === true]);
    if (!created) throw new AppError('Ese correo ya tiene acceso.', 409);
    return newInvite(created.id);
  }

  async function getUser(id) {
    const user = await one('SELECT * FROM users WHERE id = $1', [Number(id) || 0]);
    if (!user) throw new AppError('Usuario no encontrado.', 404);
    return user;
  }

  const ownersLeft = async (exceptId) => Number((await one(`SELECT count(*)::int AS n FROM users WHERE is_owner AND ${ACTIVE} AND id <> $1`, [exceptId])).n);

  /** Nuevo enlace para alguien que olvidó su contraseña o no llegó a activarla: anula la anterior y cierra sus sesiones. */
  async function resetUser(me, id) {
    const user = await getUser(id);
    if (Number(user.id) === Number(me.id)) throw new AppError('Para cambiar tu propia contraseña usa «Cambiar contraseña».', 409);
    return newInvite(user.id);
  }

  async function updateUser(me, id, body) {
    const user = await getUser(id);
    const isOwner = typeof body.isOwner === 'boolean' ? body.isOwner : user.is_owner;
    if (user.is_owner && !isOwner) {
      if (Number(user.id) === Number(me.id)) throw new AppError('No puedes quitarte a ti mismo el permiso de gestionar el equipo.', 409);
      if (!await ownersLeft(user.id)) throw new AppError('Debe quedar al menos un propietario.', 409);
    }
    const name = body.name === undefined ? user.name : cleanName(body.name);
    return one('UPDATE users SET is_owner = $2, name = $3 WHERE id = $1 RETURNING *', [user.id, isOwner, name]);
  }

  async function removeUser(me, id) {
    const user = await getUser(id);
    if (Number(user.id) === Number(me.id)) throw new AppError('No puedes quitarte el acceso a ti mismo.', 409);
    if (user.is_owner && !await ownersLeft(user.id)) throw new AppError('Debe quedar al menos un propietario.', 409);
    await q('DELETE FROM users WHERE id = $1', [user.id]);
  }

  async function findInvite(code) {
    if (typeof code !== 'string' || code.length < 10 || code.length > 100) return null;
    const user = await one('SELECT * FROM users WHERE invite_hash = $1', [sha256(code)]);
    if (!user || isActive(user) || !(new Date(user.invite_expires) > new Date())) return null;
    return user;
  }

  async function acceptInvite(code, password) {
    const user = await findInvite(code);
    if (!user) throw new AppError('La invitación no es válida o ha caducado. Pide un enlace nuevo.', 403);
    checkNewPassword(password, user.email);
    const accepted = await one(
      `UPDATE users SET hash = $2, invite_hash = NULL, invite_expires = NULL, session_version = session_version + 1, last_login_at = now()
       WHERE id = $1 AND hash IS NULL AND google_sub IS NULL AND invite_hash=$3 AND invite_expires>now() RETURNING *`,
      [user.id, await hashPassword(password),sha256(code)],
    );
    if(!accepted)throw new AppError('El enlace ya no está disponible.',403);
    return accepted;
  }

  function clear(res) {
    res.clearCookie(cookieName(), { path: cookiePath() });
  }

  /** Exige sesión. En peticiones que cambian datos, exige además que vengan del propio sitio (CSRF). */
  async function requireAdmin(req, res, next) {
    try {
      if (!enabled) return res.status(503).json({ error: 'El panel no está configurado (falta SESSION_SECRET).' });
      const user = await sessionUser(req);
      if (!user) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
      if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req)) {
        return res.status(403).json({ error: 'Petición rechazada (origen no válido).' });
      }
      req.user = user;
      next();
    } catch (err) { next(err); }
  }

  function requireOwner(req, res, next) {
    if (!req.user?.is_owner) return res.status(403).json({ error: 'Esta acción requiere permisos de propietario.' });
    next();
  }

  // Serializa las decisiones sobre los últimos propietarios y vuelve a validar al actor.
  const ownerAction = fn => (me, ...args) => tx(async () => {
    await q('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
    const current = await getUser(me.id);
    if (!isActive(current) || !current.is_owner || current.session_version !== me.session_version)
      throw new AppError('Vuelve a iniciar sesión.', 403);
    return fn(me, ...args);
  });
  return {
    enabled, configured, issue, sessionUser, login, setup:(...args)=>tx(()=>setup(...args)), changePassword, closeSessions:user=>tx(()=>closeSessions(user)), clear, requireAdmin, requireOwner, startTotp, enableTotp, disableTotp,
    listUsers, inviteUser:body=>tx(()=>inviteUser(body)), resetUser, updateUser:ownerAction(updateUser),
    removeUser:ownerAction(removeUser), findInvite, acceptInvite,
  };
}
