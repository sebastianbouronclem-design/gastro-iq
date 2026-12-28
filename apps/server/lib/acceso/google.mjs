// Acceso con Google sin cargar código de Google en nuestra web: se va a su página y vuelve con la identidad firmada
// (ID token). Aquí se comprueban la firma, el destinatario, la caducidad y que la respuesta sea para este navegador.
// Solo hace falta el identificador público del cliente (GOOGLE_CLIENT_ID); no hay ningún secreto de Google que guardar.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { AppError } from '../base/errores.mjs';


const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const GMAIL = new Set(['gmail.com', 'googlemail.com']);
const SKEW_S = 60;
const bad = (why, status = 401) => { console.warn('[google]', why); return new AppError('No se pudo comprobar tu cuenta de Google. Inténtalo de nuevo.', status); };
export const nonceClaim = (nonce) => createHash('sha256').update(nonce).digest('base64url');

/** Gmail ignora puntos, mayúsculas y lo que va tras «+»: así una invitación a juan.perez@ vale para juanperez@. */
export function sameMailbox(value) {
  const [name, domain] = String(value || '').trim().toLowerCase().split('@');
  if (!name || !domain) return '';
  return GMAIL.has(domain) ? `${name.split('+')[0].replaceAll('.', '')}@gmail.com` : `${name}@${domain}`;
}

export function createGoogle(env) {
  const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  let keys = new Map(); let keysUntil = 0;

  async function keyFor(kid) {
    if (!keys.has(kid) || Date.now() > keysUntil) {
      let res;
      try { res = await fetch(env.GOOGLE_KEYS_URL || KEYS_URL, { signal: AbortSignal.timeout(8000) }); if (!res.ok) throw new Error(`HTTP ${res.status}`); } catch (err) {
        if (!keys.has(kid)) throw bad(`claves: ${err.message}`, 503);
        return keys.get(kid);
      }
      const age = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1]) || 3600;
      keys = new Map((await res.json()).keys.filter((k) => k.kty === 'RSA').map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
      keysUntil = Date.now() + Math.min(age, 86_400) * 1000;
    }
    return keys.get(kid);
  }

  return {
    enabled: Boolean(clientId),

    url({ redirect, state, nonce, hint }) {
      const u = new URL(env.GOOGLE_AUTH_URL || AUTH_URL);
      u.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect, response_type: 'id_token', response_mode: 'form_post',
        scope: 'openid email profile', nonce: nonceClaim(nonce), state, prompt: 'select_account', hl: 'es', ...(hint ? { login_hint: hint } : {}),
      });
      return u.href;
    },

    /** → { sub, email, mailbox, name }. mailbox solo si Google es quien da ese correo (Gmail o Workspace del mismo dominio). */
    async identity(token, nonce, now = Date.now()) {
      const parts = String(token || '').split('.');
      if (parts.length !== 3 || token.length > 8192) throw bad('formato');
      let head; let claims;
      try { [head, claims] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))); } catch { throw bad('formato'); }
      if (head.alg !== 'RS256' || typeof head.kid !== 'string') throw bad('algoritmo');
      const key = await keyFor(head.kid);
      if (!key || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))) throw bad('firma');
      const t = now / 1000;
      if (!ISSUERS.has(claims.iss)) throw bad('emisor');
      if (claims.aud !== clientId) throw bad('destinatario');
      if (!(claims.exp > t - SKEW_S) || !(claims.iat < t + SKEW_S)) throw bad('caducidad');
      if (!nonce || claims.nonce !== nonceClaim(nonce)) throw bad('respuesta de otro navegador');
      const email = String(claims.email || '').trim().toLowerCase();
      if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 || !email.includes('@')) throw bad('sin identidad');
      const domain = email.split('@').pop();
      const own = claims.email_verified === true && (GMAIL.has(domain) || String(claims.hd || '').toLowerCase() === domain);
      return { sub: claims.sub, email, mailbox: own ? sameMailbox(email) : null, name: String(claims.name || '').slice(0, 60) };
    },
  };
}
