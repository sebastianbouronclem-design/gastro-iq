import { compactModel } from './mobile.mjs';
// Archivos subidos: se tratan como no confiables. Se valida el contenido real (no la extensión).
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, writeFile, readdir, stat, rm, rename } from 'node:fs/promises';
import { q, one, bytesOf, toBuffer, getSetting, setSetting } from './db.mjs';
import { prepareModel, ModelError } from './prepare.mjs';

export const LIMITS = {
  photoBytes: 15 * 1024 * 1024,   // foto original
  modelBytes: 30 * 1024 * 1024,   // GLB original
  modelOutBytes: 8 * 1024 * 1024, // GLB ya optimizado
};

export class UploadError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function store(kind, mime, bytes) {
  const buf = toBuffer(bytes);
  const id = randomUUID();
  await q(
    'INSERT INTO media (id, kind, mime, bytes, size_bytes, sha256) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, kind, mime, buf, buf.length, sha256(buf)],
  );
  return id;
}

/** Foto: se gira según EXIF, se limita a 1200 px, se pasa a WebP y se eliminan los metadatos (GPS incluido). */
export async function savePhoto(buffer, { maxSide = 1200 } = {}) {
  if (!buffer?.length) throw new UploadError('La foto está vacía');
  if (buffer.length > LIMITS.photoBytes) throw new UploadError('La foto supera 15 MB', 413);
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: 50_000_000 }).metadata();
  } catch {
    throw new UploadError('No se reconoce la imagen. Usa JPG, PNG o WebP.');
  }
  if (!['jpeg', 'png', 'webp', 'gif', 'tiff', 'avif', 'heif'].includes(meta.format)) {
    throw new UploadError('Formato de imagen no admitido. Usa JPG, PNG o WebP.');
  }
  let webp;
  try {
    webp = await sharp(buffer, { limitInputPixels: 50_000_000 })
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new UploadError('No se pudo procesar la foto (si es HEIC de iPhone, compártela como JPG).');
  }
  return store('photo', 'image/webp', webp);
}

// Un modelo cada vez: el plan gratuito del servidor tiene poca memoria.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/** Modelo GLB: escala real, orientación, base en el suelo y optimización para móvil. */
export async function saveModel(buffer, { diameterCm, heightCm, up, flip, keepScale = false }) {
  if (!buffer?.length) throw new UploadError('El modelo está vacío');
  if (buffer.length > LIMITS.modelBytes) throw new UploadError('El modelo supera 30 MB. Expórtalo con menos calidad.', 413);
  if (buffer.subarray(0, 4).toString('latin1') !== 'glTF') {
    throw new UploadError('El modelo debe ser un archivo .glb (glTF binario). Exporta en GLB desde la app de escaneo.');
  }
  return serial(async () => {
    let result;
    try {
      result = await prepareModel(new Uint8Array(buffer), { diameterCm, heightCm, up, flip, keepScale, texture:4096 });
      if (result.glb.length >= 5000000) {
        result = await prepareModel(new Uint8Array(buffer), {diameterCm,heightCm,up,flip,keepScale,texture:2048});
      }
      if (result.glb.length >= 5000000) {
        result = await prepareModel(new Uint8Array(buffer), { diameterCm, heightCm, up, flip, keepScale, texture: 1024, simplifyRatio: 0.5 });
      }
    } catch (err) {
      if (err instanceof ModelError) throw new UploadError(err.message);
      console.error('[modelo] error al preparar:', err);
      throw new UploadError('No se pudo procesar el modelo 3D. Prueba a exportarlo de nuevo en GLB.');
    }
    if (result.glb.length > LIMITS.modelOutBytes) {
      throw new UploadError('El modelo sigue pesando más de 8 MB tras optimizarlo. Expórtalo con menos calidad.', 413);
    }
    const id = await store('model', 'model/gltf-binary', result.glb);
    await q('UPDATE media SET input_bytes=$2,triangles=$3 WHERE id=$1',[id,buffer.length,result.triangles??null]);
    if (result.glb.length >= 300000) await makeMobile(id, result.glb);
    return { id, ...result, sizeBytes: result.glb.length };
  });
}

export async function storeRaw(kind, mime, bytes) {
  return store(kind, mime, bytes);
}

/* ---------- Copia en disco ----------
 * Los archivos no cambian nunca (su nombre es su huella). Se leen una vez de la base de datos y después
 * del disco del servidor: así cada visita no gasta la transferencia mensual de Neon (5 GB). */
const CACHE_DIR = join(tmpdir(), 'giq-archivos');
const CACHE_MAX = 220 * 1024 * 1024;
let cleaning = false;
async function trimCache() {
  if (cleaning) return;
  cleaning = true;
  try {
    const files = [];
    for (const name of await readdir(CACHE_DIR)) { const s = await stat(join(CACHE_DIR, name)).catch(() => null); if (s) files.push({ name, size: s.size, at: s.mtimeMs }); }
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files.sort((a, b) => a.at - b.at)) { if (total <= CACHE_MAX) break; await rm(join(CACHE_DIR, f.name), { force: true }); total -= f.size; }
  } catch { /* sin caché: se sigue leyendo de la base de datos */ } finally { cleaning = false; }
}
async function cached(sha, load) {
  const file = join(CACHE_DIR, sha);
  try { return await readFile(file); } catch { /* primera vez */ }
  const bytes = await load();
  if (!bytes) return null;
  // Nunca se guarda en caché algo que no coincide con su huella.
  if (createHash('sha256').update(bytes).digest('hex') !== sha) { console.error('[archivos] huella distinta', sha); return bytes; }
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    const temp = `${file}.${randomUUID()}`;
    await writeFile(temp, bytes); await rename(temp, file);
    trimCache();
  } catch { /* disco lleno o de solo lectura */ }
  return bytes;
}
/** Tipo y huella, sin leer el archivo: basta para responder «no ha cambiado». */
export function mediaHead(id, mobile = false) {
  return mobile ? one("SELECT sha256, 'model/gltf-binary' AS mime FROM mobile_models WHERE model_id = $1", [id])
    : one('SELECT sha256, mime FROM media WHERE id = $1', [id]);
}
export function mediaBytes(id, sha, mobile = false) {
  return cached(sha, () => bytesOf(mobile ? 'SELECT bytes FROM mobile_models WHERE model_id = $1' : 'SELECT bytes FROM media WHERE id = $1', [id]));
}

export async function getMedia(id) {
  return one('SELECT id, mime, bytes, size_bytes, sha256 FROM media WHERE id = $1', [id]);
}

/** Borra archivos que ya no usa ningún plato. */
export async function deleteOrphanMedia(ids) {
  const list = ids.filter(Boolean);
  if (!list.length) return;
  await q(
    `DELETE FROM media m WHERE m.id = ANY($1::uuid[])
       AND NOT EXISTS (SELECT 1 FROM dishes d WHERE m.id IN (d.photo_id, d.model_id, d.draft_model_id, d.previous_model_id))
       AND NOT EXISTS (SELECT 1 FROM settings s WHERE s.key = 'logo_id' AND s.value = m.id::text)`,
    [list],
  );
}

/** ¿El GLB exige extensiones (WebP, vértices cuantizados…) que rompen la realidad aumentada? */
export function needsArFix(buf) {
  try {
    const n = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + n).toString('utf8'));
    return Array.isArray(json.extensionsRequired) && json.extensionsRequired.length > 0;
  } catch { return false; }
}

/**
 * Una sola vez: rehace los modelos ya publicados en el formato compatible con la realidad
 * aumentada (misma escala y posición). Uno a uno, sin bloquear el arranque.
 */
export async function migrateModelsForAr() {
  if (await getSetting('models_ar_v1')) return { done: 0 };
  const rows = await q('SELECT id, model_id FROM dishes WHERE model_id IS NOT NULL');
  let done = 0;
  for (const d of rows) {
    const media = await getMedia(d.model_id);
    if (!media) continue;
    const buf = toBuffer(media.bytes);
    if (!needsArFix(buf)) continue;
    try {
      const result = await serial(() => prepareModel(new Uint8Array(buf), { keepScale: true }));
      const id = await store('model', 'model/gltf-binary', result.glb);
      await q('UPDATE dishes SET model_id = $2 WHERE id = $1 AND model_id = $3', [d.id, id, d.model_id]);
      await deleteOrphanMedia([d.model_id, id]);
      done += 1;
    } catch (err) {
      console.error('[modelo] no se pudo adaptar para AR', d.id, err.message);
    }
  }
  await setSetting('models_ar_v1', new Date().toISOString());
  if (done) console.log(`[modelo] ${done} modelo(s) adaptados a la realidad aumentada`);
  return { done };
}

export function getMobile(id) {
  return one("SELECT bytes, sha256, 'model/gltf-binary' AS mime FROM mobile_models WHERE model_id = $1", [id]);
}

async function makeMobile(id, bytes) {
  try {
    const result = await compactModel(bytes);
    if (!result) return;
    await q('INSERT INTO mobile_models(model_id, bytes, sha256) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [id, result.data, sha256(result.data)]);
  } catch (err) {
    console.warn('[modelo] se conserva el original', id, err.message);
  }
}

// Arranque independiente de las visitas. No se recalculan las copias ya guardadas, salvo al subir su calidad (una vez).
export async function backfillMobile() {
  if ((await getSetting('mobile_quality')) !== '2') {
    await q('DELETE FROM mobile_models');
    await setSetting('mobile_quality', '2');
  }
  const rows = await q(`SELECT DISTINCT m.id FROM dishes d JOIN media m ON m.id=d.model_id
    LEFT JOIN mobile_models a ON a.model_id=m.id
    WHERE a.model_id IS NULL AND m.size_bytes >= 300000 AND d.model_status='escaneado'`);
  for (const { id } of rows) await serial(async () => {
    const media = await getMedia(id);
    if (media) await makeMobile(id, toBuffer(media.bytes));
  });
}
