// Verificación en dos pasos (RFC 6238: SHA-1, 6 cifras, 30 s), compatible con cualquier app de códigos.
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Devuelve el intervalo del código si es válido (±30 s) y posterior al último usado; si no, null. */
export function checkCode(secret, code, last = 0, now = Date.now()) {
  const text = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(text)) return null;
  const current = Math.floor(now / 30_000);
  for (const step of [current, current - 1, current + 1]) {
    if (step > Number(last || 0) && timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(text))) return step;
  }
  return null;
}

// Cada uso cifra con su propia clave derivada: lo sellado para una cosa no se puede presentar como otra.
const keyOf = (secret, use) => createHash('sha256').update(`${secret}:${use}`).digest();
export function seal(bytes, secret, use = 'totp') {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(secret, use), iv);
  const ct = Buffer.concat([c.update(bytes), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct].map((x) => (typeof x === 'string' ? x : x.toString('base64'))).join(':');
}
export function open(stored, secret, use = 'totp') {
  const [v, iv, tag, ct] = String(stored).split(':');
  if (v !== 'v1') throw new Error('Formato desconocido');
  const d = createDecipheriv('aes-256-gcm', keyOf(secret, use), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]);
}
export const newSecret = () => randomBytes(20);
export const otpauth = (secret, email) => `otpauth://totp/${encodeURIComponent('Gastro IQ:' + email)}?secret=${base32(secret)}&issuer=${encodeURIComponent('Gastro IQ')}`;
