// Archivos subidos: se tratan como no confiables. Se valida el contenido real (no la extensión).
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, writeFile, readdir, stat, rm, rename } from 'node:fs/promises';
import { q, one, bytesOf, toBuffer, getSetting, setSetting } from '../base/db.mjs';
import { changed } from '../base/cambios.mjs';
import { sha256 } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';
import { recordVersion } from '../modelos3d/consumo.mjs';
import { workshop } from '../modelos3d/taller.mjs';

// Sin caché ni hilos extra de imagen: en 512 MB la memoria importa más que unos milisegundos.
sharp.cache(false);
sharp.concurrency(1);

export const LIMITS = { photoMb: 15, modelMb: 30 }; // archivos originales, antes de prepararlos

async function store(kind, mime, bytes, { input = null, triangles = null } = {}) {
  const buf = toBuffer(bytes);
  const id = randomUUID();
  await q('INSERT INTO media (id, kind, mime, bytes, size_bytes, sha256, input_bytes, triangles) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [id, kind, mime, buf, buf.length, sha256(buf), input, triangles]);
  return id;
}

/** Foto: se gira según EXIF, se limita a 1200 px, se pasa a WebP y se eliminan los metadatos (GPS incluido). */
export async function savePhoto(buffer, { maxSide = 1200 } = {}) {
  if (!buffer?.length) throw new AppError('La foto está vacía');
  if (buffer.length > LIMITS.photoMb * 1024 * 1024) throw new AppError(`La foto supera ${LIMITS.photoMb} MB`, 413);
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: 50_000_000 }).metadata();
  } catch {
    throw new AppError('No se reconoce la imagen. Usa JPG, PNG o WebP.');
  }
  if (!['jpeg', 'png', 'webp', 'gif', 'tiff', 'avif', 'heif'].includes(meta.format)) {
    throw new AppError('Formato de imagen no admitido. Usa JPG, PNG o WebP.');
  }
  let webp;
  try {
    webp = await sharp(buffer, { limitInputPixels: 50_000_000 })
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new AppError('No se pudo procesar la foto (si es HEIC de iPhone, compártela como JPG).');
  }
  return store('photo', 'image/webp', webp);
}

/** Modelo GLB: escala real, orientación, base en el suelo y optimización para móvil. El buffer recibido queda vacío: ver taller.mjs. */
export async function saveModel(buffer, { diameterCm, heightCm, up, flip, keepScale = false }) {
  if (!buffer?.length) throw new AppError('El modelo está vacío');
  if (buffer.length > LIMITS.modelMb * 1024 * 1024) throw new AppError(`El modelo supera ${LIMITS.modelMb} MB. Expórtalo con menos calidad.`, 413);
  if (buffer.subarray(0, 4).toString('latin1') !== 'glTF') throw new AppError('El modelo debe ser un archivo .glb (glTF binario). Exporta en GLB desde la app de escaneo.');
  const input = buffer.length;
  let result;
  try { result = await workshop('modelo', buffer, { diameterCm, heightCm, up, flip, keepScale, give: true }); } catch (err) {
    if (err instanceof AppError) throw err;
    console.error('[modelo] error al preparar:', err.message);
    throw new AppError('No se pudo procesar el modelo 3D. Prueba a exportarlo de nuevo en GLB.');
  }
  const { glb, ...size } = result;
  const id = await store('model', 'model/gltf-binary', glb, { input, triangles: size.triangles ?? null });
  if (glb.length >= WITH_MOBILE) await makeMobile(id, glb);
  return { id, ...size, sizeBytes: glb.length };
}

const WITH_MOBILE = 300_000; // por debajo no merece la pena una copia ligera
/** Copia ligera para el móvil. En otro hilo, después: juntos no cabrían en memoria. Si falla, la carta usa el original. */
async function makeMobile(id, glb) {
  try {
    const copy = await workshop('movil', glb);
    if (copy) await q('INSERT INTO mobile_models(model_id, bytes, sha256) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, toBuffer(copy.data), sha256(copy.data)]);
  } catch (err) { console.warn('[modelo] se conserva el original', id, err.message); }
}

export const storeRaw = (kind, mime, bytes) => store(kind, mime, bytes);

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
  if (sha256(bytes) !== sha) { console.error('[archivos] huella distinta', sha); return bytes; }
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

/** Un archivo entero, o null. Sale del disco si ya se leyó antes. */
export async function getFile(id, mobile = false) {
  const head = await mediaHead(id, mobile);
  const bytes = head && await mediaBytes(id, head.sha256, mobile);
  return bytes ? { ...head, bytes } : null;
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

/* ---------- Puesta al día de modelos antiguos (una vez por base de datos) ---------- */
/** ¿El GLB exige extensiones (WebP, vértices cuantizados…) que rompen la realidad aumentada? */
export function needsArFix(buf) {
  try {
    const n = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + n).toString('utf8'));
    return Array.isArray(json.extensionsRequired) && json.extensionsRequired.length > 0;
  } catch { return false; }
}

/** Rehace los modelos ya publicados en el formato compatible con la realidad aumentada, con la misma escala y posición. */
export async function migrateModelsForAr() {
  if (await getSetting('models_ar_v1')) return { done: 0 };
  let done = 0;
  for (const d of await q('SELECT id, model_id FROM dishes WHERE model_id IS NOT NULL')) {
    const file = await getFile(d.model_id);
    if (!file || !needsArFix(file.bytes)) continue;
    try {
      const { glb } = await workshop('adaptar', file.bytes, { keepScale: true });
      const id = await store('model', 'model/gltf-binary', glb);
      await q('UPDATE dishes SET model_id = $2 WHERE id = $1 AND model_id = $3', [d.id, id, d.model_id]);
      await recordVersion(d.id, { id });
      await deleteOrphanMedia([d.model_id, id]);
      changed();
      done += 1;
    } catch (err) { console.error('[modelo] no se pudo adaptar para AR', d.id, err.message); }
  }
  await setSetting('models_ar_v1', new Date().toISOString());
  if (done) console.log(`[modelo] ${done} modelo(s) adaptados a la realidad aumentada`);
  return { done };
}

/** Copias ligeras que falten. Las guardadas no se recalculan, salvo al subir su calidad. */
export async function backfillMobile() {
  if ((await getSetting('mobile_quality')) !== '2') {
    await q('DELETE FROM mobile_models');
    await setSetting('mobile_quality', '2');
  }
  const rows = await q(`SELECT DISTINCT m.id FROM dishes d JOIN media m ON m.id=d.model_id
    LEFT JOIN mobile_models a ON a.model_id=m.id
    WHERE a.model_id IS NULL AND m.size_bytes >= $1 AND d.model_status='escaneado'`, [WITH_MOBILE]);
  for (const { id } of rows) {
    const file = await getFile(id);
    if (file) { await makeMobile(id, file.bytes); changed(); }
  }
}
