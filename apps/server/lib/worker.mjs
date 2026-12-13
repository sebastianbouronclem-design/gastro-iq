// Motor 3D local: el ordenador del propietario (con GPU NVIDIA y Meshroom) recoge los escaneos
// pendientes, los procesa y devuelve el modelo. Se autentica con una clave propia («clave del
// ordenador»), distinta de la contraseña del panel, que el propietario genera en Panel → Ajustes.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { zipSync } from 'fflate';
import { q, one, getSetting, setSetting, deleteSetting, toBuffer } from './db.mjs';
import { UploadError } from './media.mjs';
import { attachScanModel } from './kiri.mjs';

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const STALE = '3 hours'; // si el ordenador se apaga a mitad, el escaneo vuelve a la cola

export async function createWorkerToken() {
  const token = `giq-w-${randomBytes(24).toString('base64url')}`;
  await setSetting('worker_token_hash', sha(token));
  await deleteSetting('worker_last_seen');
  return token;
}

export async function revokeWorkerToken() {
  await deleteSetting('worker_token_hash');
  await deleteSetting('worker_last_seen');
}

export async function workerInfo() {
  const [hash, lastSeen, info, queue] = await Promise.all([
    getSetting('worker_token_hash'), getSetting('worker_last_seen'), getSetting('worker_info'),
    one(`SELECT COUNT(*) FILTER (WHERE status = 'en_cola')::int AS waiting,
                COUNT(*) FILTER (WHERE status = 'procesando')::int AS processing
           FROM scans WHERE engine = 'local'`),
  ]);
  const seen = lastSeen ? new Date(lastSeen) : null;
  return {
    paired: Boolean(hash),
    lastSeen: seen ? seen.toISOString() : null,
    online: Boolean(seen && Date.now() - seen.getTime() < 2 * 60_000),
    machine: info ? JSON.parse(info) : null,
    waiting: queue.waiting,
    processing: queue.processing,
  };
}

/** Middleware: exige la clave del ordenador en «Authorization: Bearer giq-w-…». */
export async function requireWorker(req, res, next) {
  try {
    const stored = await getSetting('worker_token_hash');
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!stored || !token) return res.status(401).json({ error: 'Clave del ordenador no válida. Genera una nueva en Panel → Ajustes.' });
    const a = Buffer.from(sha(token)); const b = Buffer.from(stored);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).json({ error: 'Clave del ordenador no válida. Genera una nueva en Panel → Ajustes.' });
    await setSetting('worker_last_seen', new Date().toISOString());
    next();
  } catch (err) {
    next(err);
  }
}

export async function heartbeat(body) {
  const info = {
    name: typeof body?.name === 'string' ? body.name.slice(0, 60) : null,
    engine: typeof body?.engine === 'string' ? body.engine.slice(0, 60) : null,
    version: typeof body?.version === 'string' ? body.version.slice(0, 20) : null,
  };
  await setSetting('worker_info', JSON.stringify(info));
  return workerInfo();
}

/** Asigna al ordenador el siguiente escaneo pendiente (o uno abandonado hace más de 3 horas). */
export async function claimScan() {
  const rows = await q(
    `UPDATE scans SET status = 'procesando', locked_at = now(), updated_at = now()
      WHERE id = (
        SELECT id FROM scans
         WHERE engine = 'local'
           AND (status = 'en_cola' OR (status = 'procesando' AND locked_at < now() - $1::interval))
         ORDER BY id LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING id, dish_id, frames, width_cm, depth_cm, height_cm`,
    [STALE],
  );
  const scan = rows[0];
  if (!scan) return null;
  const dish = await one('SELECT name FROM dishes WHERE id = $1', [scan.dish_id]);
  return { id: Number(scan.id), dishId: scan.dish_id, dishName: dish?.name || scan.dish_id, frames: scan.frames, widthCm: scan.width_cm, heightCm: scan.height_cm };
}

async function lockedScan(id) {
  const scan = await one(`SELECT * FROM scans WHERE id = $1 AND engine = 'local'`, [id]);
  if (!scan) throw new UploadError('Ese escaneo no existe', 404);
  if (scan.status !== 'procesando') throw new UploadError(`El escaneo no está en proceso (estado: ${scan.status})`, 409);
  return scan;
}

/** Fotos del escaneo en un ZIP sin comprimir (los JPEG ya están comprimidos). */
export async function framesZip(id) {
  await lockedScan(id);
  const rows = await q('SELECT idx, bytes FROM scan_frames WHERE scan_id = $1 ORDER BY idx', [id]);
  if (!rows.length) throw new UploadError('Este escaneo ya no tiene fotos guardadas', 410);
  const files = {};
  for (const r of rows) files[`foto-${String(r.idx + 1).padStart(3, '0')}.jpg`] = new Uint8Array(toBuffer(r.bytes));
  return Buffer.from(zipSync(files, { level: 0 }));
}

export async function submitResult(id, file, body) {
  const scan = await lockedScan(id);
  if (!file?.buffer?.length) throw new UploadError('Falta el modelo GLB');
  const model = await attachScanModel(scan, file.buffer, { up: body?.up === 'z' ? 'z' : 'y', flip: body?.flip === 'true' });
  return { ok: true, dishId: scan.dish_id, model: model ? { widthCm: model.widthCm, heightCm: model.heightCm, triangles: model.triangles } : null };
}

export async function failScan(id, body) {
  await lockedScan(id);
  const reason = typeof body?.error === 'string' && body.error.trim()
    ? `Tu ordenador no pudo generar el modelo: ${body.error.trim().slice(0, 300)}`
    : 'Tu ordenador no pudo generar el modelo. Repite la grabación con más luz y una vuelta completa.';
  await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`, [id, reason]);
  await q('DELETE FROM scan_frames WHERE scan_id = $1', [id]);
}

/** Cancelar desde el panel un escaneo local que aún no ha terminado. */
export async function cancelScan(id) {
  const rows = await q(
    `UPDATE scans SET status = 'fallido', error = 'Cancelado desde el panel', updated_at = now()
      WHERE id = $1 AND status IN ('en_cola', 'procesando') RETURNING id`, [id]);
  if (!rows.length) throw new UploadError('Ese escaneo ya terminó', 409);
  await q('DELETE FROM scan_frames WHERE scan_id = $1', [id]);
}
