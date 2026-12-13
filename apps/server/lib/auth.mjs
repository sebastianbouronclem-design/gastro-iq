// Acceso al panel con una contraseña (ADMIN_PASSWORD). Sesión en cookie firmada con HMAC.
// Laboratorio de un solo restaurante: usuarios, roles y multiempresa llegan en la Fase 2.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

const COOKIE = 'giq_session';
const MAX_AGE_S = 7 * 24 * 3600;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const digest = (s) => createHash('sha256').update(String(s)).digest();

export function createAuth({ password, secret }) {
  const enabled = Boolean(password && secret);
  const sign = (payload) => b64url(createHmac('sha256', secret).update(payload).digest());

  function issue(res, secure) {
    const payload = b64url(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + MAX_AGE_S }));
    const value = `${payload}.${sign(payload)}`;
    res.cookie(COOKIE, value, { httpOnly: true, sameSite: 'strict', secure, maxAge: MAX_AGE_S * 1000, path: '/' });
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

  function checkPassword(candidate) {
    if (!enabled || typeof candidate !== 'string') return false;
    return timingSafeEqual(digest(candidate), digest(password));
  }

  function clear(res) {
    res.clearCookie(COOKIE, { path: '/' });
  }

  /** Exige sesión. En peticiones que cambian datos, exige además que vengan del propio sitio (CSRF). */
  function requireAdmin(req, res, next) {
    if (!enabled) return res.status(503).json({ error: 'El panel no está configurado (falta ADMIN_PASSWORD o SESSION_SECRET).' });
    if (!valid(req)) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
    if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req)) {
      return res.status(403).json({ error: 'Petición rechazada (origen no válido).' });
    }
    next();
  }

  return { enabled, issue, valid, checkPassword, clear, requireAdmin };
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
