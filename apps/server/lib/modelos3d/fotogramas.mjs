// Fotos de los escaneos en curso. Ocupan mucho (unos 2 MB cada una) y solo se guardan hasta que el modelo está hecho.
import { setTimeout } from 'node:timers/promises';
import { q, bytesOf, restaurant, storage, vacuum } from '../base/db.mjs';
import { AppError } from '../base/errores.mjs';

export const MAX_PHOTO_FRAMES = 72; // tres alturas; más fotos solo alargaban la cola y llenaban la base de datos
const SCAN_BYTES = MAX_PHOTO_FRAMES * 2.1 * 1024 * 1024;
let maxMb = 0;
export function configureFrames({ dbMaxMb }) { maxMb = Number(dbMaxMb) || 0; }

/**
 * ¿Cabe otro escaneo? Con la base de datos llena no se podría ni entrar al panel, así que se deja margen para uno entero.
 * 507: el móvil conserva las fotos y lo vuelve a intentar solo.
 */
export async function roomForScan() {
  const { used, max } = await storage(maxMb);
  if (max && used + SCAN_BYTES > max * 0.95) throw new AppError('Hay muchos escaneos esperando y ahora no queda sitio para más fotos. Se enviarán solas cuando termine alguno.', 507);
}

export async function saveFrames(scanId, from, buffers) {
  for (const [i, bytes] of buffers.entries()) await q('INSERT INTO scan_frames (scan_id, idx, bytes) VALUES ($1, $2, $3)', [scanId, from + i, bytes]);
}
export const readFrame = (scanId, idx) => bytesOf('SELECT bytes FROM scan_frames WHERE scan_id = $1 AND idx = $2', [scanId, idx]);

/** Huella de cada foto guardada, calculada en la base de datos: comparar una tanda repetida no obliga a descargarla. */
export const frameHashes = async (scanId, from, to) => (await q("SELECT encode(sha256(bytes), 'hex') AS h FROM scan_frames WHERE scan_id = $1 AND idx >= $2 AND idx < $3 ORDER BY idx", [scanId, from, to])).map((r) => r.h);

export async function dropFrames(scanId) {
  const gone = await q('DELETE FROM scan_frames WHERE scan_id = $1 RETURNING 1', [scanId]);
  if (gone.length) freeSpace();
}

/** Tras borrar, PostgreSQL se queda el sitio hasta que se limpia la tabla. En segundo plano: nadie espera por esto. */
let cleaning = Promise.resolve();
export function freeSpace() {
  const site = restaurant() || null;
  // Un segundo de margen: si el borrado va dentro de una transacción, tiene que haberse confirmado.
  cleaning = cleaning.then(() => setTimeout(1000, null, { ref: false })).then(() => vacuum('scan_frames', site)).catch((err) => console.warn('[espacio]', err.message));
}
