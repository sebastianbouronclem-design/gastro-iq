// Motor 3D local: el ordenador del propietario (IA desde fotos, o Meshroom) recoge los trabajos
// pendientes, los procesa y devuelve el modelo. Se autentica con una clave propia («clave del
// ordenador»), distinta de la contraseña del panel, que el propietario genera en Panel → Ajustes.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Zip, ZipPassThrough } from 'fflate';
import sharp from 'sharp';
import { restaurant, tx, q, one, bytesOf, getSetting, setSetting, deleteSetting, toBuffer } from './db.mjs';
import { UploadError, savePhoto, deleteOrphanMedia } from './media.mjs';
import {recordRun} from './usage.mjs';
import { attachScanModel } from './kiri.mjs';
import { learnPlate, parsePlate, plateLibrary } from './vajilla.mjs';

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const WORKER_ENGINES = ['local', 'ia', 'real'];
export const REAL_MIN_FRAMES = 20; // con menos imágenes la fotogrametría no es fiable: se usa la IA
const STALE = '3 hours'; // si el ordenador se apaga a mitad, el escaneo vuelve a la cola

async function centralInfo(){
  if(!restaurant())return null;
  const row=await one(`SELECT r.motor_hash=(SELECT value FROM public.settings WHERE key='worker_token_hash') AS paired,
    (SELECT value FROM public.settings WHERE key='worker_info') AS info,
    (SELECT value FROM public.settings WHERE key='worker_last_seen') AS seen
    FROM public.giq_restaurants r WHERE id=$1 AND active AND motor_hash IS NOT NULL`,[restaurant().id]);
  if(!row)return null;
  const machine=row.paired&&row.info?JSON.parse(row.info):null;
  if(machine)machine.name='Gastro IQ';
  return {paired:!!row.paired,seen:row.paired?seenAt('0')||row.seen:null,machine};
}
export async function createWorkerToken() {
  return tx(async()=>{
    if(restaurant()){
      const row=await one('SELECT motor_hash FROM public.giq_restaurants WHERE id=$1 FOR UPDATE',[restaurant().id]);
      if(row.motor_hash)throw new UploadError('El local usa el motor central.',409);
    }
    const token = `giq-w-${randomBytes(24).toString('base64url')}`;
    await setSetting('worker_token_hash', sha(token));
    await deleteSetting('worker_last_seen');
    presence.delete(siteKey());
    return token;
  });
}

export async function revokeWorkerToken() {
  await deleteSetting('worker_token_hash');
  await deleteSetting('worker_last_seen');
  presence.delete(siteKey());
}

export async function workerInfo() {
  const [hash, lastSeen, info, queue] = await Promise.all([
    getSetting('worker_token_hash'), getSetting('worker_last_seen'), getSetting('worker_info'),
    one(`SELECT COUNT(*) FILTER (WHERE status = 'en_cola')::int AS waiting,
                COUNT(*) FILTER (WHERE status = 'procesando')::int AS processing
           FROM scans WHERE engine IN ('local', 'ia', 'real')`),
  ]);
  const central=await centralInfo();
  const stamp=central?central.seen:(lastSeen&&seenAt(siteKey()))||lastSeen;
  const seen=stamp?new Date(stamp):null;
  return {
    central:!!central, paired: central?central.paired:Boolean(hash),
    lastSeen: seen ? seen.toISOString() : null,
    online: Boolean(seen && Date.now() - seen.getTime() < 2 * 60_000),
    machine: central?central.machine:info ? JSON.parse(info) : null,
    waiting: queue.waiting,
    processing: queue.processing,
  };
}

/* El motor pregunta cada pocos segundos, también de noche. Contestarle desde memoria deja dormir a la base de datos:
 * despierta todo el mes gastaría 182 de las 100 horas de cálculo gratuitas de Neon. Hay una sola instancia del servidor. */
const SAVE_SEEN_MS = 10 * 60_000;
const presence = new Map(); // local → { hash, at, seen, saved }
const siteKey = (id) => String(id ?? restaurant()?.id ?? 0);
export const forgetWorkers = () => { for (const p of presence.values()) p.hash = null; };
const seenAt = (key) => { const p = presence.get(key); return p?.seen ? new Date(p.seen).toISOString() : null; };

/** Middleware: exige la clave del ordenador en «Authorization: Bearer giq-w-…». */
export async function requireWorker(req, res, next) {
  try {
    const p = presence.get(siteKey()) || {};
    presence.set(siteKey(), p);
    if (!p.hash || Date.now() - p.at > SAVE_SEEN_MS) { p.hash = await getSetting('worker_token_hash'); p.at = Date.now(); }
    const stored = p.hash;
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!stored || !token) return res.status(401).json({ error: 'Clave del ordenador no válida. Genera una nueva en Panel → Ajustes.' });
    const a = Buffer.from(sha(token)); const b = Buffer.from(stored);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).json({ error: 'Clave del ordenador no válida. Genera una nueva en Panel → Ajustes.' });
    if(!restaurant())req.rootMotor=stored;
    p.seen = Date.now();
    if (!p.saved || p.seen - p.saved > SAVE_SEEN_MS) { p.saved = p.seen; await setSetting('worker_last_seen', new Date(p.seen).toISOString()); }
    next();
  } catch (err) {
    next(err);
  }
}

const MOTOR_HOURS = [7, 24]; // horario de consulta del motor, hora de Lima; fuera pregunta cada media hora
/** ¿Está encendido el motor central y procesa solo? Un programa anterior a la 0.19 no dice si procesa solo: se da por hecho. */
export async function motorState(now = Date.now()) {
  const seen = presence.get('0')?.seen || Date.parse(await getSetting('worker_last_seen') || '') || 0;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Lima', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const wait = hour >= MOTOR_HOURS[0] && hour < MOTOR_HOURS[1] ? 4 * 60_000 : 40 * 60_000;
  let info = {}; try { info = JSON.parse(await getSetting('worker_info') || '{}'); } catch { /* sin datos */ }
  return { on: now - seen < wait, auto: info.auto !== false };
}

export async function heartbeat(body) {
  const info = {
    name: typeof body?.name === 'string' ? body.name.slice(0, 60) : null,
    engine: typeof body?.engine === 'string' ? body.engine.slice(0, 60) : null,
    bottle: body?.bottle === true,
    auto: typeof body?.auto === 'boolean' ? body.auto : undefined,
    version: typeof body?.version === 'string' ? body.version.slice(0, 20) : null,
    engines: Array.isArray(body?.engines) ? body.engines.filter((e) => WORKER_ENGINES.includes(e)) : [],
  };
  const p = presence.get(siteKey());
  const text = JSON.stringify(info);
  if (p && p.info === text) return { ok: true };
  await setSetting('worker_info', text);
  if (p) p.info = text;
  return { ok: true };
}


/**
 * Asigna al ordenador el siguiente trabajo pendiente (o uno abandonado hace más de 3 horas).
 * engines: los que sabe hacer ese ordenador ('ia' = 3D desde la foto, 'local' = Meshroom).
 * Un programa antiguo que no los indica solo recibe grabaciones (Meshroom).
 */
export async function claimScan(engines, scanId = null) {
  const list = Array.isArray(engines) ? engines.filter((e) => WORKER_ENGINES.includes(e)) : ['local'];
  if (!list.length) return null;
  // scanId: el propietario eligió en la app del ordenador qué petición procesar.
  const only = Number.isInteger(Number(scanId)) && Number(scanId) > 0 ? Number(scanId) : null;
  const rows = await q(
    `UPDATE scans SET status = 'procesando', locked_at = now(), updated_at = now()
      WHERE id = (
        SELECT id FROM scans
         WHERE engine = ANY($2::text[])
           AND (status = 'en_cola' OR (status = 'procesando' AND locked_at < now() - $1::interval))
           AND ($3::bigint IS NULL OR id = $3::bigint)
         ORDER BY id LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING id, dish_id, engine, frames, width_cm, depth_cm, height_cm, bottle, mat, mat_scale`,
    [STALE, list, only],
  );
  const scan = rows[0];
  if (!scan) return null;
  const dish = await one('SELECT name FROM dishes WHERE id = $1', [scan.dish_id]);
  return {
    bottle: scan.bottle, id: Number(scan.id), dishId: scan.dish_id, dishName: dish?.name || scan.dish_id, engine: scan.engine,
    frames: scan.frames, widthCm: scan.width_cm, heightCm: scan.height_cm,
    review: needsApproval(), // una persona del local lo revisa antes de que lo vean los clientes
    mat: scan.mat, matScale: scan.mat_scale, plates: scan.mat && !scan.bottle ? await plateLibrary() : undefined,
  };
}

/**
 * Cola para la app del ordenador: pendientes, en proceso y los últimos terminados (7 días).
 */
export async function workerQueue() {
  const rows = await q(
    `SELECT s.id, s.dish_id, s.engine,
            CASE WHEN s.status='procesando' AND s.locked_at < now()-$1::interval THEN 'en_cola' ELSE s.status END AS status, s.frames, s.width_cm, s.error, s.created_at, s.updated_at, s.locked_at,
            d.name AS dish_name, d.photo_id
       FROM scans s JOIN dishes d ON d.id = s.dish_id
      WHERE s.engine IN ('local', 'ia', 'real')
        AND (s.status IN ('en_cola', 'procesando') OR (s.status IN ('listo', 'fallido') AND s.updated_at > now() - interval '7 days'))
      ORDER BY s.id DESC`,[STALE],
  );
  const item = (r) => ({
    id: Number(r.id), dishId: r.dish_id, dishName: r.dish_name, engine: r.engine, status: r.status, frames: r.frames,
    widthCm: r.width_cm, error: r.error, createdAt: r.created_at, updatedAt: r.updated_at, lockedAt: r.locked_at,
    poster: r.photo_id ? `/media/${r.photo_id}.webp` : null,
  });
  const all = rows.map(item);
  return {
    pending: all.filter(s=>s.status==='en_cola').reverse(),
    processing: all.filter(s=>s.status==='procesando'),
    recent: all.filter((s) => s.status === 'listo' || s.status === 'fallido').slice(0, 15),
  };
}

/** La app del ordenador sigue con el trabajo (p. ej. esperando a que el propietario lo revise). */
export async function keepScan(id) {
  const rows = await q(`UPDATE scans SET locked_at = now() WHERE id = $1 AND status = 'procesando' RETURNING id`, [id]);
  if (!rows.length) throw new UploadError('Ese trabajo ya no está reservado para tu ordenador', 409);
}

/** Devolver a la cola un trabajo reservado (sin procesar o sin publicar). */
export async function releaseScan(id) {
  const rows = await q(`UPDATE scans SET status = 'en_cola', locked_at = NULL, updated_at = now() WHERE id = $1 AND status = 'procesando' RETURNING id`, [id]);
  if (!rows.length) throw new UploadError('Ese trabajo ya no está reservado para tu ordenador', 409);
}

async function workerCan(engine) {
  try { return (await workerInfo()).machine?.engines?.includes(engine) || false; } catch { return false; }
}
const engineFor = async (frames) => (frames >= REAL_MIN_FRAMES && await workerCan('real') ? 'real' : 'ia');

const motorUnavailable=w=>w.central?'El motor central no está disponible. Vuelve a intentarlo más tarde.':'Primero conecta tu ordenador: Ajustes y QR → Mi ordenador.';
export const DEFAULT_PLATE_CM = 26; // plato llano normal: se usa si no se indica tamaño (se puede cambiar al editar)
export const MAX_PHOTO_FRAMES = 72; // tres alturas; más fotos solo alargaban la cola y llenaban la base de datos
export const MATS = ['A2', 'A3'];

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
  if (!dish) throw new UploadError('Ese plato no existe', 404);
  const n = Number(String(body.widthCm ?? '').replace(',', '.'));
  const widthCm = Number.isFinite(n) && n > 0 && n <= 200 ? n : dish.width_cm || DEFAULT_PLATE_CM;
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
    if (why) throw new UploadError(why, why.startsWith('Primero') ? 409 : 400);
    if (busy) throw new UploadError('Este plato ya tiene un 3D en proceso. Espera a que termine.', 409);
  }
  // Se comprueba que todo sean imágenes válidas antes de encolar nada.
  const frames = [];
  for (const f of files) frames.push(await normalizeFrame(f.buffer));
  if (!frames.length) {
    const row = await one('SELECT bytes FROM media WHERE id = $1', [dish.photo_id]);
    if (!row) throw new UploadError('No se encuentra la foto del plato', 404);
    frames.push(toBuffer(row.bytes));
  }
  // Mientras se procesa, si el plato no tenía foto, se pone la primera (luego la sustituye la mejor).
  if (files.length && !dish.photo_id) {
    const photoId = await savePhoto(frames[0]);
    await q('UPDATE dishes SET photo_id = $2, updated_at = now() WHERE id = $1', [dishId, photoId]);
  }
  if (!dish.width_cm) await q('UPDATE dishes SET width_cm = $2 WHERE id = $1 AND width_cm IS NULL', [dishId, widthCm]);
  const engine = await engineFor(frames.length);
  const [{ id }] = await q(
    `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm, set_photo)
     VALUES ($1, $7, 'en_cola', $2, $3, $4, $5, $6) RETURNING id`,
    [dishId, frames.length, widthCm, widthCm === dish.width_cm ? dish.depth_cm : null, widthCm === dish.width_cm ? dish.height_cm : null, files.length > 0, engine],
  );
  for (let i = 0; i < frames.length; i += 1) await q('INSERT INTO scan_frames (scan_id, idx, bytes) VALUES ($1, $2, $3)', [id, i, frames[i]]);
  return { id: Number(id), status: 'en_cola', engine, frames: frames.length, widthCm };
}

/* ---------- Captura por tandas: el panel sube las fotos mientras las saca del vídeo ---------- */

/** Abre una captura (aún no se procesa). Limpia capturas abandonadas a medias. */
export async function startCapture(dishId) {
  // El móvil conserva las fotos hasta el final: si vuelve más tarde, las envía otra vez desde el principio.
  await q(`DELETE FROM scans WHERE status = 'enviando' AND engine IN ('ia', 'real') AND updated_at < now() - interval '12 hours'`);
  const dish = await one('SELECT id FROM dishes WHERE id = $1', [dishId]);
  if (!dish) throw new UploadError('Ese plato no existe', 404);
  const connection=await workerInfo();
  if(!connection.paired)throw new UploadError(motorUnavailable(connection),409);
  if (await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('en_cola', 'procesando')`, [dishId])) {
    throw new UploadError('Este plato ya tiene un 3D en proceso. Espera a que termine.', 409);
  }
  await q(`DELETE FROM scans WHERE dish_id = $1 AND status = 'enviando' AND engine IN ('ia', 'real')`, [dishId]);
  const [{ id }] = await q(`INSERT INTO scans (dish_id, engine, status, frames, set_photo) VALUES ($1, 'ia', 'enviando', 0, true) RETURNING id`, [dishId]);
  return { id: Number(id), maxFrames: MAX_PHOTO_FRAMES };
}

async function openCapture(id) {
  const scan = await one(`SELECT * FROM scans WHERE id = $1 AND status = 'enviando' AND engine IN ('ia', 'real') FOR UPDATE`, [Number(id) || 0]);
  if (!scan) throw new UploadError('Esa captura ya no está abierta. Vuelve a empezar.', 404);
  return scan;
}

/** Por dónde iba un envío interrumpido. */
export async function captureStatus(id) {
  const scan = await one(`SELECT id, status, frames, engine, width_cm FROM scans WHERE id = $1 AND engine IN ('ia', 'real')`, [Number(id) || 0]);
  if (!scan) throw new UploadError('Esa captura ya no está abierta. Vuelve a empezar.', 404);
  return { id: Number(scan.id), status: scan.status, frames: scan.frames, engine: scan.engine, widthCm: scan.width_cm };
}

export async function addCaptureFrames(id, files = [], offset) {
  const scan = await openCapture(id);
  const list = files.filter(f=>f?.buffer?.length);
  const start = offset===undefined ? scan.frames : Number(offset);
  if(!Number.isInteger(start)||start<0||start>scan.frames||!list.length)
    throw new UploadError('Tanda fuera de orden',409);
  if(start+list.length>MAX_PHOTO_FRAMES) throw new UploadError(`Máximo ${MAX_PHOTO_FRAMES} fotos por plato`);
  // No mantener el bloqueo durante la conversión JPEG.
  const frames=[];
  for(const f of list) frames.push(await normalizeFrame(f.buffer));
  return tx(async()=>{
    const current=await openCapture(id);
    if(start!==current.frames){
      const saved=await q('SELECT bytes FROM scan_frames WHERE scan_id=$1 AND idx >= $2 AND idx < $3 ORDER BY idx',[scan.id,start,start+frames.length]);
      if(saved.length!==frames.length||saved.some((row,i)=>!frames[i].equals(toBuffer(row.bytes))))
        throw new UploadError('Conflicto de fotogramas',409);
      return {frames:start+frames.length};
    }
    for(let i=0;i<frames.length;i++)
      await q('INSERT INTO scan_frames (scan_id,idx,bytes) VALUES ($1,$2,$3)',[scan.id,start+i,frames[i]]);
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
      if(!row||row.frames!==body.expected)throw new UploadError('Captura incompleta',409);
      if(row.status!=='enviando' && ['real','ia'].includes(row.engine))
        return {id:Number(row.id),dishId:row.dish_id,status:row.status,engine:row.engine,frames:row.frames,widthCm:row.width_cm};
    }
    return closeCapture(id,body);
  });
}

async function closeCapture(id,body){
  const scan = await openCapture(id);
  if (!scan.frames) throw new UploadError('No ha llegado ninguna foto. Vuelve a intentarlo.');
  const dish = await one('SELECT photo_id, width_cm, depth_cm, height_cm FROM dishes WHERE id = $1', [scan.dish_id]);
  const n = Number(String(body.widthCm ?? '').replace(',', '.'));
  const bottle = body.bottle === true;
  const height = Number(String(body.heightCm ?? '').replace(',', '.'));
  if (bottle) {
    if (!(n >= 1 && n <= 50 && height <= 150 && height/n >= 1.4 && height/n <= 9))
      throw new UploadError('Comprueba el diámetro y la altura de la botella en cm.');
    const {machine} = await workerInfo();
    if (!machine?.bottle || !machine.engines.includes('real') || scan.frames < REAL_MIN_FRAMES)
      throw new UploadError('Actualiza Gastro IQ Motor y usa el escaneo completo de la botella.');
  }
  const widthCm = Number.isFinite(n) && n > 0 && n <= 200 ? n : dish?.width_cm || DEFAULT_PLATE_CM;
  const mat = MATS.includes(body.mat) ? body.mat : null;
  const scale = Number(body.matScale);
  const matScale = mat ? (scale >= 0.8 && scale <= 1.2 ? scale : 1) : null;
  // Sobre el tapete la foto sale con los marcadores alrededor: no sirve para la carta. Se toma del modelo al aprobarlo.
  if (dish && !dish.photo_id && !mat) {
    const first = await one('SELECT bytes FROM scan_frames WHERE scan_id = $1 ORDER BY idx LIMIT 1', [scan.id]);
    const photoId = await savePhoto(toBuffer(first.bytes));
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
  await q("DELETE FROM scans WHERE id = $1 AND status = 'enviando'" , [scan.id]);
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
    throw new UploadError('Alguna foto no se pudo leer. Usa JPG, PNG o WebP (en iPhone, la cámara ya los convierte).');
  }
}

async function lockedScan(id) {
  const scan = await one(`SELECT * FROM scans WHERE id = $1 AND engine IN ('local', 'ia', 'real')`, [id]);
  if (!scan) throw new UploadError('Ese escaneo no existe', 404);
  if (scan.status !== 'procesando') throw new UploadError(`El escaneo no está en proceso (estado: ${scan.status})`, 409);
  return scan;
}

/** Fotos del escaneo en un ZIP sin comprimir (los JPEG ya están comprimidos). */
export async function framesZip(id) {
  const scan=await lockedScan(id);
  if(!scan.frames)throw new UploadError('Este escaneo ya no tiene fotos guardadas',410);
  // Mantener en memoria dos imágenes como máximo por consulta, incluso en 4K.
  return (async function*(){
    const chunks=[];
    const zip=new Zip((err,chunk)=>{if(err)throw err;chunks.push(chunk);});
    let next=0;
    try{
      while(next<scan.frames){
        const rows=await q('SELECT idx,bytes FROM scan_frames WHERE scan_id=$1 AND idx >= $2 ORDER BY idx LIMIT 2',[id,next]);
        if(!rows.length)throw Error('Escaneo incompleto');
        for(const r of rows){
          if(Number(r.idx)!==next)throw Error('Fotograma ausente');
          const b=toBuffer(r.bytes);
          const ext=b.subarray(8,12).toString('latin1')==='WEBP'?'webp':b[0]===0x89?'png':'jpg';
          const file=new ZipPassThrough('foto-'+String(++next).padStart(3,'0')+'.'+ext);
          zip.add(file);
          file.push(b,true);
          while(chunks.length)yield chunks.shift();
        }
      }
      zip.end();
      yield* chunks;
    }finally{zip.terminate();}
  })();
}

/** Una sola foto del escaneo: el motor las pide de una en una y el servidor nunca junta la captura. */
export async function frameBytes(id, idx) {
  const scan = await lockedScan(id);
  if (!Number.isInteger(idx) || idx < 0 || idx >= scan.frames) throw new UploadError('Esa foto no existe', 404);
  const bytes = await bytesOf('SELECT bytes FROM scan_frames WHERE scan_id=$1 AND idx=$2', [id, idx]);
  if (!bytes) throw new UploadError('Esa foto ya no está guardada', 410);
  return bytes;
}

export const LIKENESS_MIN = 60;
/** Los locales aprueban cada modelo; la carta original del laboratorio publica directamente. */
const needsApproval = () => Boolean(restaurant());

export async function submitResult(id, file, body) {
  let metrics = null;
  const scan = await lockedScan(id);
  if (!file?.buffer?.length) throw new UploadError('Falta el modelo GLB');
  if (scan.bottle && body?.engineUsed !== 'real') throw new UploadError('Esta botella requiere fotogrametría.');
  let run=null;
  if(body?.usage){
    try { metrics=JSON.parse(body.usage); } catch { throw new UploadError('Medición inválida.'); }
    // Sin nadie delante no se envía lo que no se parece a sus fotos. Si el local lo revisa antes, los avisos se le
    // enseñan a él; si va directo a la carta (la raíz), no puede haber ninguno.
    const seen=Number.isInteger(metrics?.likeness);
    const bad=metrics?.failed || (seen && metrics.likeness<LIKENESS_MIN) || (!needsApproval() && (!seen || metrics?.warning));
    if(body.automatic==='true' && bad)
      throw new UploadError('El modelo requiere revisión manual.',409);
    await recordRun(id,metrics);
    run=metrics.id;
  }
  // La IA indica qué foto usó (la mejor): pasa a ser la foto del plato si se subieron fotos nuevas.
  const best = Number(body?.bestFrame);
  if (scan.set_photo && Number.isInteger(best) && best >= 0 && best < scan.frames) {
    const frame = await one('SELECT bytes FROM scan_frames WHERE scan_id = $1 AND idx = $2', [id, best]);
    if (frame) {
      const old = await one('SELECT photo_id FROM dishes WHERE id = $1', [scan.dish_id]);
      const photoId = await savePhoto(toBuffer(frame.bytes));
      await q('UPDATE dishes SET photo_id = $2, updated_at = now() WHERE id = $1', [scan.dish_id, photoId]);
      await deleteOrphanMedia([old?.photo_id]);
    }
  }
  // Fotogrametría que falló y se resolvió con la IA: la carta debe decir que es aproximado.
  const status = scan.engine === 'real' ? (body?.engineUsed === 'ia' ? 'ia' : 'escaneado') : null;
  const measured = Boolean(scan.mat) && body?.measured === 'true' && !scan.bottle;
  const model = await attachScanModel(scan, file.buffer, { up: body?.up === 'z' ? 'z' : 'y', flip: body?.flip === 'true', status, run, medido: measured, draft: needsApproval(),
    notes: { likeness: Number.isInteger(metrics?.likeness) ? metrics.likeness : undefined, matErrorMm: Number.isFinite(metrics?.matErrorMm) ? metrics.matErrorMm : undefined, warning: metrics?.warning === true || undefined } });
  const plate = measured && model ? await learnPlate(parsePlate(body?.plate)) : null;
  return { ok: true, dishId: scan.dish_id, pending: needsApproval(), plate, model: model ? { widthCm: model.widthCm, heightCm: model.heightCm, triangles: model.triangles } : null };
}

export async function failScan(id, body) {
  const scan = await lockedScan(id);
  const detail = !await centralInfo() && typeof body?.error === 'string' && body.error.trim() ? body.error.trim().slice(0, 300) : '';
  const reason = body?.discarded
    ? 'Descartado durante la revisión del modelo. Vuelve a escanear el plato (vuelta lenta, buena luz y el plato entero).'
    : scan.engine === 'real'
    ? `El motor 3D no pudo crear el 3D${detail ? `: ${detail}` : '. Graba otra vuelta más despacio, con buena luz y el plato entero.'}`
    : scan.engine === 'ia'
    ? `El motor 3D no pudo crear el 3D desde la foto${detail ? `: ${detail}` : '. Prueba con otra foto del plato entero y con buena luz.'}`
    : detail ? `El motor 3D no pudo generar el modelo: ${detail}`
      : 'El motor 3D no pudo generar el modelo. Repite la grabación con más luz y una vuelta completa.';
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
