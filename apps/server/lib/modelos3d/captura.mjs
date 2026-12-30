// Entrada de fotos de un plato: por tandas desde el escaneo guiado, o todas de una vez. Al terminar queda en la cola del motor.
import sharp from 'sharp';
import { tx, q, one } from '../base/db.mjs';
import { positive, sha256 } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';
import { MAX_PHOTO_FRAMES, roomForScan, saveFrames, readFrame, frameHashes, freeSpace } from './fotogramas.mjs';
import { savePhoto, getFile } from '../carta/archivos.mjs';
import { workerInfo, workerCan, keptScans, motorUnavailable } from './motor.mjs';

const REAL_MIN_FRAMES = 20; // con menos imágenes la fotogrametría no es fiable: se usa la IA
const engineFor = async (frames) => (frames >= REAL_MIN_FRAMES && await workerCan('real') ? 'real' : 'ia');
const DEFAULT_PLATE_CM = 26; // plato llano normal: se usa si no se indica tamaño (se puede cambiar al editar)
const plateSize = (typed, dish) => { const n = positive(typed); return n && n <= 200 ? n : dish?.width_cm || DEFAULT_PLATE_CM; };
const MATS = ['A2', 'A3'];
const EXTRA_MIN = 4;  // fotos nuevas para que completar merezca la pena
const EXTRA_MAX = 64; // como mucho, una vuelta entera

/** Último escaneo terminado de cada plato cuyas fotos siguen en la laptop: plato → { id, mat }. */
export async function reusableScans(dishId = null) {
  const kept = await keptScans();
  if (!kept.size) return new Map();
  const rows = await q(`SELECT DISTINCT ON (dish_id) id, dish_id, mat FROM scans
     WHERE status = 'listo' AND engine = 'real' AND NOT bottle AND id = ANY($1::bigint[]) AND ($2::text IS NULL OR dish_id = $2)
     ORDER BY dish_id, id DESC`, [[...kept], dishId]);
  return new Map(rows.map((r) => [r.dish_id, { id: Number(r.id), mat: r.mat }]));
}
async function baseOf(dishId, needMat) {
  const base = (await reusableScans(dishId)).get(dishId);
  if (!base) throw new AppError('Las fotos de ese escaneo ya no están guardadas. Haz un escaneo completo.', 409);
  if (needMat && !base.mat) throw new AppError('Ese escaneo se hizo sin tapete y no se sabe dónde encajan las fotos nuevas. Haz un escaneo completo con el tapete.', 409);
  return base;
}
const free = async (dishId) => {
  if (await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('en_cola', 'procesando')`, [dishId])) throw new AppError('Este plato ya tiene un 3D en proceso. Espera a que termine.', 409);
};
/** Vuelve a calcular el 3D con las fotos que ya hay en la laptop, sin volver a cocinar el plato. */
export async function recalculate(dishId) {
  if (!await one('SELECT id FROM dishes WHERE id = $1', [dishId])) throw new AppError('Ese plato no existe', 404);
  await free(dishId);
  const base = await baseOf(dishId, false);
  const row = await one(`INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm, mat, mat_scale, base_id, set_photo)
     SELECT dish_id, 'real', 'en_cola', 0, width_cm, depth_cm, height_cm, mat, mat_scale, id, false FROM scans WHERE id = $1 RETURNING id`, [base.id]);
  return { id: Number(row.id), dishId, status: 'en_cola', engine: 'real', frames: 0 };
}

/**
 * 3D desde fotos o vídeo (IA en el ordenador del propietario). Sin medidas obligatorias.
 * - fotos: imágenes nuevas (una foto, varias, o fotogramas de un vídeo sacados en el navegador).
 *   La IA elige la mejor, crea el 3D y esa imagen pasa a ser la foto del plato.
 * - sin fotos: usa la foto que ya tiene el plato.
 * - widthCm (opcional): tamaño real; si no, el del plato o un plato normal (26 cm).
 * - auto: al guardar un plato con foto nueva; no da error, simplemente no lo pide si no procede.
 */
export async function startPhotoScan(dishId, body = {}, { auto = false, photos = [] } = {}) {
  const dish = await one('SELECT id, photo_id, model_id, model_status, width_cm, depth_cm, height_cm FROM dishes WHERE id = $1', [dishId]);
  if (!dish) throw new AppError('Ese plato no existe', 404);
  const widthCm = plateSize(body.widthCm, dish);
  const files = photos.filter((f) => f?.buffer?.length).slice(0, MAX_PHOTO_FRAMES);
  const connection=await workerInfo();
  const why = !files.length && !dish.photo_id ? 'Haz una foto o sube fotos o un vídeo del plato.'
    : !connection.paired ? motorUnavailable(connection)
      : null;
  const busy = await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('enviando', 'en_cola', 'procesando')`, [dishId]);
  if (auto) {
    // Solo si falta un 3D real: no sustituye un escaneo ni un modelo subido a mano.
    if (why || busy || (dish.model_id && dish.model_status !== 'provisional' && dish.model_status !== 'ia')) return null;
  } else {
    if (why) throw new AppError(why, why.startsWith('Primero') ? 409 : 400);
    if (busy) throw new AppError('Este plato ya tiene un 3D en proceso. Espera a que termine.', 409);
  }
  // Se comprueba que todo sean imágenes válidas antes de encolar nada.
  const frames = [];
  for (const f of files) frames.push(await normalizeFrame(f.buffer));
  if (!frames.length) {
    const file = await getFile(dish.photo_id);
    if (!file) throw new AppError('No se encuentra la foto del plato', 404);
    frames.push(file.bytes);
  }
  if (frames.length > 1) await roomForScan();
  // Mientras se procesa, si el plato no tenía foto, se pone la primera (luego la sustituye la mejor).
  if (files.length && !dish.photo_id) {
    const photoId = await savePhoto(frames[0]);
    await q('UPDATE dishes SET photo_id = $2, updated_at = now() WHERE id = $1', [dishId, photoId]);
  }
  if (!dish.width_cm) await q('UPDATE dishes SET width_cm = $2 WHERE id = $1 AND width_cm IS NULL', [dishId, widthCm]);
  const engine = await engineFor(frames.length);
  const same = widthCm === dish.width_cm;
  const id = await tx(async () => {
    const row = await one(
      `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm, set_photo)
       VALUES ($1, $7, 'en_cola', $2, $3, $4, $5, $6) RETURNING id`,
      [dishId, frames.length, widthCm, same ? dish.depth_cm : null, same ? dish.height_cm : null, files.length > 0, engine],
    );
    await saveFrames(row.id, 0, frames);
    return row.id;
  });
  return { id: Number(id), status: 'en_cola', engine, frames: frames.length, widthCm };
}

/* ---------- Captura por tandas: el panel sube las fotos mientras las saca del vídeo ---------- */

/** Abre una captura (aún no se procesa). Limpia capturas abandonadas a medias. */
export async function startCapture(dishId, { completar = false } = {}) {
  const dish = await one('SELECT id FROM dishes WHERE id = $1', [dishId]);
  if (!dish) throw new AppError('Ese plato no existe', 404);
  const connection=await workerInfo();
  if(!connection.paired)throw new AppError(motorUnavailable(connection),409);
  if (await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('en_cola', 'procesando')`, [dishId])) {
    throw new AppError('Este plato ya tiene un 3D en proceso. Espera a que termine.', 409);
  }
  const base = completar === true ? await baseOf(dishId, true) : null;
  await q(`DELETE FROM scans WHERE dish_id = $1 AND status = 'enviando' AND engine IN ('ia', 'real')`, [dishId]);
  await roomForScan();
  const [{ id }] = await q(`INSERT INTO scans (dish_id, engine, status, frames, set_photo, base_id) VALUES ($1, 'ia', 'enviando', 0, $2::bigint IS NULL, $2) RETURNING id`, [dishId, base?.id ?? null]);
  return { id: Number(id), maxFrames: MAX_PHOTO_FRAMES };
}

async function openCapture(id) {
  const scan = await one(`SELECT * FROM scans WHERE id = $1 AND status = 'enviando' AND engine IN ('ia', 'real') FOR UPDATE`, [Number(id) || 0]);
  if (!scan) throw new AppError('Esa captura ya no está abierta. Vuelve a empezar.', 404);
  return scan;
}

/** Por dónde iba un envío interrumpido. */
export async function captureStatus(id) {
  const scan = await one(`SELECT id, status, frames, engine, width_cm FROM scans WHERE id = $1 AND engine IN ('ia', 'real')`, [Number(id) || 0]);
  if (!scan) throw new AppError('Esa captura ya no está abierta. Vuelve a empezar.', 404);
  return { id: Number(scan.id), status: scan.status, frames: scan.frames, engine: scan.engine, widthCm: scan.width_cm };
}

export async function addCaptureFrames(id, files = [], offset) {
  const scan = await openCapture(id);
  const list = files.filter(f=>f?.buffer?.length);
  const start = offset===undefined ? scan.frames : Number(offset);
  if(!Number.isInteger(start)||start<0||start>scan.frames||!list.length)
    throw new AppError('Tanda fuera de orden',409);
  if(scan.base_id && start+list.length>EXTRA_MAX) throw new AppError(`Máximo ${EXTRA_MAX} fotos para completar un 3D`);
  if(start+list.length>MAX_PHOTO_FRAMES) throw new AppError(`Máximo ${MAX_PHOTO_FRAMES} fotos por plato`);
  // No mantener el bloqueo durante la conversión JPEG.
  const frames=[];
  for(const f of list) frames.push(await normalizeFrame(f.buffer));
  return tx(async()=>{
    const current=await openCapture(id);
    if(start!==current.frames){
      const saved=await frameHashes(scan.id,start,start+frames.length);
      if(saved.length!==frames.length||saved.some((hash,i)=>hash!==sha256(frames[i])))
        throw new AppError('Conflicto de fotogramas',409);
      return {frames:start+frames.length};
    }
    await saveFrames(scan.id,start,frames);
    const total=start+frames.length;
    await q('UPDATE scans SET frames=$2, updated_at=now() WHERE id=$1',[scan.id,total]);
    return {frames:total};
  });
}

/** Cierra la captura y la pone en cola: con 20+ imágenes, 3D real (si el ordenador lo sabe hacer); si no, IA. */
export function finishCapture(id, body = {}) {
  return tx(async()=>{
    if(body.expected!==undefined){
      const row=await one('SELECT * FROM scans WHERE id=$1 FOR UPDATE',[Number(id)||0]);
      if(!row||row.frames!==body.expected)throw new AppError('Captura incompleta',409);
      if(row.status!=='enviando' && ['real','ia'].includes(row.engine))
        return {id:Number(row.id),dishId:row.dish_id,status:row.status,engine:row.engine,frames:row.frames,widthCm:row.width_cm};
    }
    return closeCapture(id,body);
  });
}

async function closeCapture(id,body){
  const scan = await openCapture(id);
  if (!scan.frames) throw new AppError('No ha llegado ninguna foto. Vuelve a intentarlo.');
  if (scan.base_id) {
    if (scan.frames < EXTRA_MIN) throw new AppError(`Faltan fotos: haz al menos ${EXTRA_MIN}.`);
    // Tamaño, tapete y escala son los del escaneo que se completa.
    await q(`UPDATE scans s SET status = 'en_cola', engine = 'real', width_cm = b.width_cm, depth_cm = b.depth_cm, height_cm = b.height_cm, mat = b.mat, mat_scale = b.mat_scale, updated_at = now()
       FROM scans b WHERE s.id = $1 AND b.id = s.base_id`, [scan.id]);
    return { id: Number(scan.id), dishId: scan.dish_id, status: 'en_cola', engine: 'real', frames: scan.frames, widthCm: null };
  }
  const dish = await one('SELECT photo_id, width_cm, depth_cm, height_cm FROM dishes WHERE id = $1', [scan.dish_id]);
  const n = positive(body.widthCm);
  const bottle = body.bottle === true;
  const height = positive(body.heightCm);
  if (bottle) {
    if (!(n >= 1 && n <= 50 && height <= 150 && height/n >= 1.4 && height/n <= 9))
      throw new AppError('Comprueba el diámetro y la altura de la botella en cm.');
    const {machine} = await workerInfo();
    if (!machine?.bottle || !machine.engines.includes('real') || scan.frames < REAL_MIN_FRAMES)
      throw new AppError('Actualiza Gastro IQ Motor y usa el escaneo completo de la botella.');
  }
  const widthCm = plateSize(body.widthCm, dish);
  const mat = MATS.includes(body.mat) ? body.mat : null;
  const scale = Number(body.matScale);
  const matScale = mat ? (scale >= 0.8 && scale <= 1.2 ? scale : 1) : null;
  // Sobre el tapete la foto sale con los marcadores alrededor: no sirve para la carta. Se toma del modelo al aprobarlo.
  if (dish && !dish.photo_id && !mat) {
    const photoId = await savePhoto(await readFrame(scan.id, 0));
    await q('UPDATE dishes SET photo_id = $2, updated_at = now() WHERE id = $1', [scan.dish_id, photoId]);
  }
  if (dish && !dish.width_cm && !mat) await q('UPDATE dishes SET width_cm = $2 WHERE id = $1', [scan.dish_id, widthCm]);
  const engine = await engineFor(scan.frames);
  const same = !bottle && widthCm === dish?.width_cm;
  await q(
    `UPDATE scans SET status = 'en_cola', engine = $2, width_cm = $3, depth_cm = $4, height_cm = $5, bottle = $6, mat = $7, mat_scale = $8, set_photo = set_photo AND $7::text IS NULL, updated_at = now() WHERE id = $1`,
    [scan.id, engine, widthCm, bottle ? widthCm : same ? dish.depth_cm : null, bottle ? height : same ? dish.height_cm : null, bottle, mat, matScale],
  );
  return { id: Number(scan.id), dishId: scan.dish_id, status: 'en_cola', engine, frames: scan.frames, widthCm };
}

export async function cancelCapture(id) {
  const scan = await openCapture(id);
  await q("DELETE FROM scans WHERE id = $1 AND status = 'enviando'", [scan.id]); // sus fotos se van con ella
  freeSpace();
}

/**
 * Imagen subida → JPEG de hasta 4096 px, girada según EXIF y sin metadatos. Rechaza lo que no sea imagen.
 * El panel ya envía JPEG sin metadatos y a su tamaño: esos pasan tal cual. Volver a comprimirlos
 * perdía detalle y necesitaba unos 50 MB por foto 4K en un servidor de 512 MB.
 */
async function normalizeFrame(buffer) {
  try {
    const m = await sharp(buffer, { limitInputPixels: 65000000 }).metadata();
    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.lastIndexOf(Buffer.from([0xff, 0xd9])) > buffer.length - 64;
    if (jpeg && m.format === 'jpeg' && !m.exif && !m.xmp && !m.iptc && Math.max(m.width, m.height) <= 4096) return buffer;
    return await sharp(buffer, { failOn: 'error', limitInputPixels: 65000000 }).rotate()
      .resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 93, chromaSubsampling: '4:2:0' }).toBuffer();
  } catch {
    throw new AppError('Alguna foto no se pudo leer. Usa JPG, PNG o WebP (en iPhone, la cámara ya los convierte).');
  }
}
