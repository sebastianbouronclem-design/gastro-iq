// Motor 3D local: el ordenador del propietario (con GPU NVIDIA y Meshroom) recoge los escaneos
// pendientes, los procesa y devuelve el modelo. Se autentica con una clave propia («clave del
// ordenador»), distinta de la contraseña del panel, que el propietario genera en Panel → Ajustes.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { zipSync } from 'fflate';
import { q, one, getSetting, setSetting, deleteSetting, toBuffer } from './db.mjs';
import { UploadError, savePhoto, deleteOrphanMedia } from './media.mjs';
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
           FROM scans WHERE engine IN ('local', 'ia')`),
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

const WORKER_ENGINES = ['local', 'ia'];

/**
 * Asigna al ordenador el siguiente trabajo pendiente (o uno abandonado hace más de 3 horas).
 * engines: los que sabe hacer ese ordenador ('ia' = 3D desde la foto, 'local' = Meshroom).
 * Un programa antiguo que no los indica solo recibe grabaciones (Meshroom).
 */
export async function claimScan(engines) {
  const list = Array.isArray(engines) ? engines.filter((e) => WORKER_ENGINES.includes(e)) : ['local'];
  if (!list.length) return null;
  const rows = await q(
    `UPDATE scans SET status = 'procesando', locked_at = now(), updated_at = now()
      WHERE id = (
        SELECT id FROM scans
         WHERE engine = ANY($2::text[])
           AND (status = 'en_cola' OR (status = 'procesando' AND locked_at < now() - $1::interval))
         ORDER BY id LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING id, dish_id, engine, frames, width_cm, depth_cm, height_cm`,
    [STALE, list],
  );
  const scan = rows[0];
  if (!scan) return null;
  const dish = await one('SELECT name FROM dishes WHERE id = $1', [scan.dish_id]);
  return {
    id: Number(scan.id), dishId: scan.dish_id, dishName: dish?.name || scan.dish_id, engine: scan.engine,
    frames: scan.frames, widthCm: scan.width_cm, heightCm: scan.height_cm,
  };
}

/**
 * 3D desde la foto (IA en el ordenador del propietario). Usa la foto que ya tiene el plato y su medida real.
 * auto: se llama al guardar un plato con foto nueva; entonces no da error si falta algo, simplemente no lo pide.
 */
export async function startPhotoScan(dishId, body = {}, { auto = false, photo = null } = {}) {
  let dish = await one('SELECT id, photo_id, model_id, model_status, width_cm, depth_cm, height_cm FROM dishes WHERE id = $1', [dishId]);
  if (!dish) throw new UploadError('Ese plato no existe', 404);
  const n = Number(String(body.widthCm ?? '').replace(',', '.'));
  const widthCm = Number.isFinite(n) && n > 0 && n <= 200 ? n : dish.width_cm;
  if (!auto && (photo || widthCm !== dish.width_cm)) {
    // Foto hecha en ese momento y/o medida nueva: pasan a ser las del plato.
    if (!widthCm) throw new UploadError('Indica el diámetro (o lado mayor) real del plato en cm para que el 3D salga a tamaño real.');
    if (!await getSetting('worker_token_hash')) throw new UploadError('Primero conecta tu ordenador: Ajustes y QR → Mi ordenador.', 409);
    const photoId = photo ? await savePhoto(photo) : dish.photo_id;
    await q('UPDATE dishes SET photo_id = $2, width_cm = $3, updated_at = now() WHERE id = $1', [dishId, photoId, widthCm]);
    if (photo) await deleteOrphanMedia([dish.photo_id]);
    dish = { ...dish, photo_id: photoId, width_cm: widthCm };
  }
  const why = !dish.photo_id ? 'Este plato no tiene foto. Sube una foto del plato entero.'
    : !widthCm ? 'Indica el diámetro (o lado mayor) real del plato en cm para que el 3D salga a tamaño real.'
      : !await getSetting('worker_token_hash') ? 'Primero conecta tu ordenador: Ajustes y QR → Mi ordenador.'
        : null;
  const busy = await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('enviando', 'en_cola', 'procesando')`, [dishId]);
  if (auto) {
    // Solo si falta un 3D real: no sustituye un escaneo ni un modelo subido a mano.
    if (why || busy || (dish.model_id && dish.model_status !== 'provisional' && dish.model_status !== 'ia')) return null;
  } else {
    if (why) throw new UploadError(why, why.startsWith('Primero') ? 409 : 400);
    if (busy) throw new UploadError('Este plato ya tiene un 3D en proceso. Espera a que termine.', 409);
  }
  const photoRow = await one('SELECT bytes FROM media WHERE id = $1', [dish.photo_id]);
  if (!photoRow) throw new UploadError('No se encuentra la foto del plato', 404);
  const [{ id }] = await q(
    `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm) VALUES ($1, 'ia', 'en_cola', 1, $2, $3, $4) RETURNING id`,
    [dishId, widthCm, dish.depth_cm, dish.height_cm],
  );
  await q('INSERT INTO scan_frames (scan_id, idx, bytes) VALUES ($1, 0, $2)', [id, toBuffer(photoRow.bytes)]);
  return { id: Number(id), status: 'en_cola', engine: 'ia' };
}

async function lockedScan(id) {
  const scan = await one(`SELECT * FROM scans WHERE id = $1 AND engine IN ('local', 'ia')`, [id]);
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
  for (const r of rows) {
    const b = toBuffer(r.bytes);
    const ext = b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : b[0] === 0x89 ? 'png' : 'jpg';
    files[`foto-${String(r.idx + 1).padStart(3, '0')}.${ext}`] = new Uint8Array(b);
  }
  return Buffer.from(zipSync(files, { level: 0 }));
}

export async function submitResult(id, file, body) {
  const scan = await lockedScan(id);
  if (!file?.buffer?.length) throw new UploadError('Falta el modelo GLB');
  const model = await attachScanModel(scan, file.buffer, { up: body?.up === 'z' ? 'z' : 'y', flip: body?.flip === 'true' });
  return { ok: true, dishId: scan.dish_id, model: model ? { widthCm: model.widthCm, heightCm: model.heightCm, triangles: model.triangles } : null };
}

export async function failScan(id, body) {
  const scan = await lockedScan(id);
  const detail = typeof body?.error === 'string' && body.error.trim() ? body.error.trim().slice(0, 300) : '';
  const reason = scan.engine === 'ia'
    ? `Tu ordenador no pudo crear el 3D desde la foto${detail ? `: ${detail}` : '. Prueba con otra foto del plato entero y con buena luz.'}`
    : detail ? `Tu ordenador no pudo generar el modelo: ${detail}`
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
