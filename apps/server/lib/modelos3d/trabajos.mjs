// La cola del motor: reservar un escaneo, bajar sus fotos y entregar el modelo o el motivo del fallo.
import { Zip, ZipPassThrough } from 'fflate';
import { restaurant, q, one } from '../base/db.mjs';
import { AppError } from '../base/errores.mjs';
import { readFrame, dropFrames } from './fotogramas.mjs';
import { savePhoto, deleteOrphanMedia } from '../carta/archivos.mjs';
import { attachScanModel } from './modelos.mjs';
import { WORKER_ENGINES, isCentral } from './motor.mjs';
import { recordRun } from './consumo.mjs';
import { learnPlate, parsePlate, plateLibrary } from './vajilla.mjs';

const STALE = '3 hours'; // si el ordenador se apaga a mitad, el escaneo vuelve a la cola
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
      RETURNING id, dish_id, engine, frames, width_cm, depth_cm, height_cm, bottle, mat, mat_scale, base_id`,
    [STALE, list, only],
  );
  const scan = rows[0];
  if (!scan) return null;
  const dish = await one('SELECT name FROM dishes WHERE id = $1', [scan.dish_id]);
  return {
    bottle: scan.bottle, id: Number(scan.id), dishId: scan.dish_id, dishName: dish?.name || scan.dish_id, engine: scan.engine,
    frames: scan.frames, widthCm: scan.width_cm, heightCm: scan.height_cm,
    review: needsApproval() || Boolean(scan.base_id), // una persona del local lo revisa antes de que lo vean los clientes
    base: scan.base_id ? Number(scan.base_id) : undefined, // sus fotos se unen a las que la laptop guarda de ese escaneo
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
            d.name AS dish_name, CASE WHEN d.published THEN d.photo_id END AS photo_id -- la app del motor no tiene sesión: solo puede enseñar lo público
       FROM scans s JOIN dishes d ON d.id = s.dish_id
      WHERE s.engine IN ('local', 'ia', 'real')
        AND (s.status IN ('en_cola', 'procesando') OR (s.status = 'enviando' AND s.frames > 0 AND s.updated_at > now() - interval '30 minutes') OR (s.status IN ('listo', 'fallido') AND s.updated_at > now() - interval '7 days'))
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
    uploading: all.filter(s=>s.status==='enviando').reverse(), // el motor va bajando las fotos mientras llegan
    processing: all.filter(s=>s.status==='procesando'),
    recent: all.filter((s) => s.status === 'listo' || s.status === 'fallido').slice(0, 15),
  };
}

/** La app del ordenador sigue con el trabajo (p. ej. esperando a que el propietario lo revise). */
export async function keepScan(id) {
  const rows = await q(`UPDATE scans SET locked_at = now() WHERE id = $1 AND status = 'procesando' RETURNING id`, [id]);
  if (!rows.length) throw new AppError('Ese trabajo ya no está reservado para tu ordenador', 409);
}

/** Devolver a la cola un trabajo reservado (sin procesar o sin publicar). */
export async function releaseScan(id) {
  const rows = await q(`UPDATE scans SET status = 'en_cola', locked_at = NULL, updated_at = now() WHERE id = $1 AND status = 'procesando' RETURNING id`, [id]);
  if (!rows.length) throw new AppError('Ese trabajo ya no está reservado para tu ordenador', 409);
}

async function lockedScan(id) {
  const scan = await one(`SELECT * FROM scans WHERE id = $1 AND engine IN ('local', 'ia', 'real')`, [id]);
  if (!scan) throw new AppError('Ese escaneo no existe', 404);
  if (scan.status !== 'procesando') throw new AppError(`El escaneo no está en proceso (estado: ${scan.status})`, 409);
  return scan;
}

/** Fotos del escaneo en un ZIP sin comprimir, para motores anteriores a la 0.18. En memoria hay una foto cada vez. */
export async function framesZip(id) {
  const scan=await lockedScan(id);
  if(!scan.frames)throw new AppError('Este escaneo ya no tiene fotos guardadas',410);
  return (async function*(){
    const chunks=[];
    const zip=new Zip((err,chunk)=>{if(err)throw err;chunks.push(chunk);});
    try{
      for(let i=0;i<scan.frames;i++){
        const b=await readFrame(id,i);
        if(!b)throw Error('Fotograma ausente');
        const ext=b.subarray(8,12).toString('latin1')==='WEBP'?'webp':b[0]===0x89?'png':'jpg';
        const file=new ZipPassThrough('foto-'+String(i+1).padStart(3,'0')+'.'+ext);
        zip.add(file);
        file.push(b,true);
        while(chunks.length)yield chunks.shift();
      }
      zip.end();
      yield* chunks;
    }finally{zip.terminate();}
  })();
}

/** Una sola foto del escaneo: el motor las pide de una en una y el servidor nunca junta la captura. También mientras se envía. */
export async function frameBytes(id, idx) {
  const scan = await one(`SELECT id, frames, status FROM scans WHERE id = $1 AND engine IN ('local', 'ia', 'real')`, [id]);
  if (!scan) throw new AppError('Ese escaneo no existe', 404);
  if (!['enviando', 'en_cola', 'procesando'].includes(scan.status)) throw new AppError(`El escaneo no está en proceso (estado: ${scan.status})`, 409);
  if (!Number.isInteger(idx) || idx < 0 || idx >= scan.frames) throw new AppError('Esa foto no existe', 404);
  const bytes = await readFrame(id, idx);
  if (!bytes) throw new AppError('Esa foto ya no está guardada', 410);
  return bytes;
}

export const LIKENESS_MIN = 60;
/** Los locales aprueban cada modelo; la carta original del laboratorio publica directamente. */
const needsApproval = () => Boolean(restaurant());

/** ¿Se parece menos a las fotos que el modelo que se quería mejorar? Con dos puntos de margen: la nota oscila. */
async function worseThanBefore(scan, metrics) {
  if (!Number.isInteger(metrics?.likeness)) return true;
  const row = await one('SELECT draft_info FROM dishes WHERE id = $1', [scan.dish_id]);
  const base = await one('SELECT max(likeness) AS likeness FROM production_runs WHERE scan_id = $1 AND NOT failed', [scan.base_id]);
  const before = row?.draft_info?.likeness ?? base?.likeness;
  return Number.isFinite(Number(before)) && before !== null && metrics.likeness < Number(before) - 2;
}

export async function submitResult(id, file, body) {
  let metrics = null;
  const scan = await lockedScan(id);
  if (!file?.buffer?.length) throw new AppError('Falta el modelo GLB');
  if (scan.bottle && body?.engineUsed !== 'real') throw new AppError('Esta botella requiere fotogrametría.');
  let run=null;
  if(body?.usage){
    try { metrics=JSON.parse(body.usage); } catch { throw new AppError('Medición inválida.'); }
    // Sin nadie delante no se envía lo que no se parece a sus fotos. Si el local lo revisa antes, los avisos se le
    // enseñan a él; si va directo a la carta (la raíz), no puede haber ninguno.
    const seen=Number.isInteger(metrics?.likeness);
    const bad=metrics?.failed || (seen && metrics.likeness<LIKENESS_MIN) || (!needsApproval() && !scan.base_id && (!seen || metrics?.warning));
    if(body.automatic==='true' && bad)
      throw new AppError('El modelo requiere revisión manual.',409);
    await recordRun(id,metrics);
    run=metrics.id;
  }
  // La IA indica qué foto usó (la mejor): pasa a ser la foto del plato si se subieron fotos nuevas.
  const best = Number(body?.bestFrame);
  if (scan.set_photo && Number.isInteger(best) && best >= 0 && best < scan.frames) {
    const frame = await readFrame(id, best);
    if (frame) {
      const old = await one('SELECT photo_id FROM dishes WHERE id = $1', [scan.dish_id]);
      const photoId = await savePhoto(frame);
      await q('UPDATE dishes SET photo_id = $2, updated_at = now() WHERE id = $1', [scan.dish_id, photoId]);
      await deleteOrphanMedia([old?.photo_id]);
    }
  }
  // Fotogrametría que falló y se resolvió con la IA: la carta debe decir que es aproximado.
  const status = scan.engine === 'real' ? (body?.engineUsed === 'ia' ? 'ia' : 'escaneado') : null;
  const review = needsApproval() || Boolean(scan.base_id); // al completar, una persona compara antes de cambiar nada
  if (scan.base_id && await worseThanBefore(scan, metrics)) {
    await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`, [id, 'Con las fotos nuevas no mejoró. Se queda el 3D que ya tenías.']);
    await dropFrames(id);
    return { ok: true, dishId: scan.dish_id, pending: true, kept: true, plate: null, model: null };
  }
  const measured = Boolean(scan.mat) && body?.measured === 'true' && !scan.bottle;
  const model = await attachScanModel(scan, file.buffer, { up: body?.up === 'z' ? 'z' : 'y', flip: body?.flip === 'true', status, run, medido: measured, draft: review,
    notes: { likeness: Number.isInteger(metrics?.likeness) ? metrics.likeness : undefined, matErrorMm: Number.isFinite(metrics?.matErrorMm) ? metrics.matErrorMm : undefined, warning: metrics?.warning === true || undefined } });
  const plate = measured && model ? await learnPlate(parsePlate(body?.plate)) : null;
  return { ok: true, dishId: scan.dish_id, pending: review, plate, model: model ? { widthCm: model.widthCm, heightCm: model.heightCm, triangles: model.triangles } : null };
}

export async function failScan(id, body) {
  const scan = await lockedScan(id);
  const detail = !await isCentral() && typeof body?.error === 'string' && body.error.trim() ? body.error.trim().slice(0, 300) : '';
  // Las fotos no sirven y el motor sabe por qué: se dice tal cual, para repetir con el plato todavía en la mesa.
  const capture = body?.capture === true && typeof body?.error === 'string' ? body.error.trim().slice(0, 300) : '';
  const reason = capture ? capture : body?.discarded
    ? 'Descartado durante la revisión del modelo. Vuelve a escanear el plato (vuelta lenta, buena luz y el plato entero).'
    : scan.engine === 'real'
    ? `El motor 3D no pudo crear el 3D${detail ? `: ${detail}` : '. Graba otra vuelta más despacio, con buena luz y el plato entero.'}`
    : scan.engine === 'ia'
    ? `El motor 3D no pudo crear el 3D desde la foto${detail ? `: ${detail}` : '. Prueba con otra foto del plato entero y con buena luz.'}`
    : detail ? `El motor 3D no pudo generar el modelo: ${detail}`
      : 'El motor 3D no pudo generar el modelo. Repite la grabación con más luz y una vuelta completa.';
  await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`, [id, reason]);
  await dropFrames(id);
}

/** Cancelar desde el panel un escaneo local que aún no ha terminado. */
export async function cancelScan(id) {
  const rows = await q(
    `UPDATE scans SET status = 'fallido', error = 'Cancelado desde el panel', updated_at = now()
      WHERE id = $1 AND status IN ('en_cola', 'procesando') RETURNING id`, [id]);
  if (!rows.length) throw new AppError('Ese escaneo ya terminó', 409);
  await dropFrames(id);
}
