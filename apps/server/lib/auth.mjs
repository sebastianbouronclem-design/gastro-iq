// Acceso del propietario. La contraseña la crea él mismo desde el panel con un enlace de activación
// de un solo uso (o, alternativamente, se fija con ADMIN_PASSWORD en el servidor).
// Sesión en cookie firmada con HMAC, larga (90 días) para no tener que entrar cada vez desde el móvil.
import { createHmac, createHash, timingSafeEqual, scrypt as scryptCb, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { getSetting, setSetting, deleteSetting } from './db.mjs';

const scrypt = promisify(scryptCb);
const COOKIE = 'giq_session';
const MAX_AGE_S = 90 * 24 * 3600;
export const MIN_PASSWORD = 8;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const digest = (s) => createHash('sha256').update(String(s)).digest();
const sha256hex = (s) => createHash('sha256').update(String(s)).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyHash(password, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 32);
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && timingSafeEqual(expected, key);
}

/** Genera un código de activación de un solo uso y anula la contraseña guardada (sirve también para recuperarla). */
export async function createSetupCode() {
  const code = randomBytes(12).toString('base64url');
  await setSetting('setup_code_hash', sha256hex(code));
  await deleteSetting('admin_hash');
  return code;
}

export class AuthError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function createAuth({ envPassword, secret }) {
  const enabled = Boolean(secret);
  const sign = (payload) => b64url(createHmac('sha256', secret).update(payload).digest());

  async function configured() {
    return Boolean(envPassword) || Boolean(await getSetting('admin_hash'));
  }

  function issue(res, secure) {
    const payload = b64url(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + MAX_AGE_S }));
    res.cookie(COOKIE, `${payload}.${sign(payload)}`, { httpOnly: true, sameSite: 'lax', secure, maxAge: MAX_AGE_S * 1000, path: '/' });
  }

  function valid(req) {
    if (!enabled) return false;
    const raw = parseCookies(req.headers.cookie)[COOKIE];
    if (!raw) return false;
    const [payload, sig] = raw.split('.');
    if (!payload || !sig) return false;
    const expected = Buffer.from(sign(payload));
    const got = Buffer.from(sig);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return false;
    try {
      const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return exp > Date.now() / 1000;
    } catch {
      return false;
    }
  }

  async function checkPassword(candidate) {
    if (!enabled || typeof candidate !== 'string' || !candidate) return false;
    if (envPassword) return timingSafeEqual(digest(candidate), digest(envPassword));
    const stored = await getSetting('admin_hash');
    return stored ? verifyHash(candidate, stored) : false;
  }

  /** Primera vez: con el código de activación, el propietario crea su contraseña. */
  async function setup(code, password) {
    if (await configured()) throw new AuthError('La contraseña ya está creada. Entra con ella.', 409);
    const stored = await getSetting('setup_code_hash');
    if (!stored || typeof code !== 'string' || !code) throw new AuthError('El enlace de activación no es válido o ya se usó.', 403);
    const a = Buffer.from(sha256hex(code)); const b = Buffer.from(stored);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AuthError('El enlace de activación no es válido o ya se usó.', 403);
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new AuthError(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
    await setSetting('admin_hash', await hashPassword(password));
    await deleteSetting('setup_code_hash');
  }

  async function changePassword(current, next) {
    if (envPassword) throw new AuthError('La contraseña está fijada en el servidor (ADMIN_PASSWORD) y se cambia allí.', 409);
    if (!await checkPassword(current)) throw new AuthError('La contraseña actual no es correcta.', 403);
    if (typeof next !== 'string' || next.length < MIN_PASSWORD) throw new AuthError(`La nueva contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
    await setSetting('admin_hash', await hashPassword(next));
  }

  function clear(res) {
    res.clearCookie(COOKIE, { path: '/' });
  }

  /** Exige sesión. En peticiones que cambian datos, exige además que vengan del propio sitio (CSRF). */
  function requireAdmin(req, res, next) {
    if (!enabled) return res.status(503).json({ error: 'El panel no está configurado (falta SESSION_SECRET).' });
    if (!valid(req)) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
    if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req)) {
      return res.status(403).json({ error: 'Petición rechazada (origen no válido).' });
    }
    next();
  }

  return { enabled, configured, issue, valid, checkPassword, setup, changePassword, clear, requireAdmin };
}

export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Límite de peticiones en memoria por IP (suficiente para una sola instancia). */
export function rateLimit({ windowMs, max, message = 'Demasiadas peticiones. Espera un poco.' }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset < now) { entry = { count: 0, reset: now + windowMs }; hits.set(key, entry); }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    next();
  };
}
