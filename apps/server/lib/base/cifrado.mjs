// Lo que se guarda cifrado en la base de datos o viaja sellado, con AES-256-GCM y la clave SESSION_SECRET del servidor.
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Cada uso cifra con su propia clave derivada: lo sellado para una cosa no se puede presentar como otra.
const keyOf = (secret, use) => createHash('sha256').update(`${secret}:${use}`).digest();
export function seal(bytes, secret, use) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(secret, use), iv);
  const ct = Buffer.concat([c.update(bytes), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct].map((x) => (typeof x === 'string' ? x : x.toString('base64'))).join(':');
}
export function open(stored, secret, use) {
  const [v, iv, tag, ct] = String(stored).split(':');
  if (v !== 'v1') throw new Error('Formato desconocido');
  const d = createDecipheriv('aes-256-gcm', keyOf(secret, use), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]);
}
