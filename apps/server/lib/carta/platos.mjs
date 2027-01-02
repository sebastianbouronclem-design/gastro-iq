// Platos y categorías: lo que el restaurante escribe en el panel.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { q, one, tx, getSetting } from '../base/db.mjs';
import { getSettings, saveSettings } from './ajustes.mjs';
import { text, truthy, positive, sizeText, slug } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';
import { enabledLanguages, parseTranslations } from './idiomas.mjs';
import { savePhoto, saveModel, storeRaw, deleteOrphanMedia } from './archivos.mjs';
import { recordVersion } from '../modelos3d/consumo.mjs';
import { reusableScans } from '../modelos3d/captura.mjs';

export const ALLERGENS = {
  gluten: 'Gluten', crustaceos: 'Crustáceos', huevos: 'Huevo', pescado: 'Pescado', cacahuetes: 'Cacahuete',
  soja: 'Soja', lacteos: 'Lácteos', frutos_cascara: 'Frutos de cáscara', apio: 'Apio', mostaza: 'Mostaza',
  sesamo: 'Sésamo', sulfitos: 'Sulfitos', altramuces: 'Altramuces', moluscos: 'Moluscos',
};
const MODEL_STATUS = ['provisional', 'escaneado', 'ia', 'externo'];

const slugify = (name) => slug(name).slice(0, 60).replace(/-+$/, '') || 'plato';
const list = (v, max = 30) => text(v, 2000).split(',').map((s) => s.trim()).filter(Boolean).slice(0, max);
function priceToCents(v) {
  const n = Number(String(v ?? '').replace(/[€\s]/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new AppError('Precio no válido (por ejemplo 12,50)');
  return Math.round(n * 100);
}

/** Valida y normaliza los campos del formulario del panel. */
export function parseDishFields(body) {
  const name = text(body.name, 120);
  if (!name) throw new AppError('El plato necesita un nombre');
  const allergens = [].concat(body.allergens || []).map(String).filter((a) => a in ALLERGENS);
  const status = MODEL_STATUS.includes(body.modelStatus) ? body.modelStatus : 'escaneado';
  return {
    name,
    categoryName: text(body.category, 60),
    description: text(body.description, 600),
    priceCents: priceToCents(body.price),
    ingredients: list(body.ingredients),
    allergens: [...new Set(allergens)],
    // Marcar alguno ya es informar. Si no contiene ninguno, el restaurante tiene que decirlo.
    allergensKnown: allergens.length > 0 || truthy(body.noAllergens),
    portion: text(body.portion, 80),
    sizeLabel: text(body.sizeLabel, 80),
    widthCm: positive(body.widthCm),
    depthCm: positive(body.depthCm),
    heightCm: positive(body.heightCm),
    modelStatus: status,
    modelUp: body.modelUp === 'z' ? 'z' : 'y',
    modelFlip: truthy(body.modelFlip),
    published: body.published === undefined ? true : truthy(body.published),
    featured: truthy(body.featured),
    removePhoto: truthy(body.removePhoto),
    removeModel: truthy(body.removeModel),
  };
}

async function ensureCategory(name) {
  const clean = name || 'Carta';
  const id = slugify(clean);
  const existing = await one('SELECT id FROM categories WHERE id = $1', [id]);
  if (existing) return id;
  const { max } = await one('SELECT COALESCE(MAX(sort), 0) AS max FROM categories');
  await q('INSERT INTO categories (id, name, sort) VALUES ($1, $2, $3)', [id, clean, Number(max) + 1]);
  return id;
}

async function uniqueDishId(name) {
  const base = slugify(name);
  let id = base;
  for (let i = 2; await one('SELECT 1 FROM dishes WHERE id = $1', [id]); i++) id = `${base}-${i}`;
  return id;
}

const autoSizeLabel = (f, model) => f.sizeLabel || sizeText(f.widthCm || model?.widthCm, f.heightCm || model?.heightCm);

/** Procesa los archivos (fuera de la transacción: pueden tardar) y devuelve los ids nuevos. */
async function processFiles(files, f) {
  const out = {};
  const photo = files?.photo?.[0];
  const model = files?.model?.[0];
  if (photo) out.photoId = await savePhoto(photo.buffer);
  if (model) {
    if (!f.widthCm && !f.heightCm) {
      throw new AppError('Para el modelo 3D indica la medida real: diámetro (o lado mayor) del plato en cm.');
    }
    out.model = await saveModel(model.buffer, {
      diameterCm: f.widthCm, heightCm: f.widthCm ? undefined : f.heightCm, up: f.modelUp, flip: f.modelFlip,
    });
  }
  return out;
}

export async function createDish(body, files, author = null) {
  const f = parseDishFields(body);
  requireAllergens(f.published, f.allergensKnown);
  const i18n = parseTranslations(body, await enabledLanguages());
  const up = await processFiles(files, f);
  try {
    return await tx(async () => {
      const categoryId = await ensureCategory(f.categoryName);
      const id = await uniqueDishId(f.name);
      const { max } = await one('SELECT COALESCE(MAX(sort), 0) AS max FROM dishes WHERE category_id = $1', [categoryId]);
      await q(
        `INSERT INTO dishes (id, category_id, name, description, price_cents, ingredients, allergens, portion,
           size_label, width_cm, depth_cm, height_cm, photo_id, model_id, model_status, published, featured, sort, allergens_known, i18n, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
        [id, categoryId, f.name, f.description, f.priceCents, f.ingredients, f.allergens, f.portion,
          autoSizeLabel(f, up.model), f.widthCm ?? up.model?.widthCm ?? null, f.depthCm ?? up.model?.depthCm ?? null,
          f.heightCm ?? up.model?.heightCm ?? null, up.photoId ?? null, up.model?.id ?? null, f.modelStatus,
          f.published, f.featured, Number(max) + 1, f.allergensKnown, JSON.stringify(i18n), author],
      );
      await recordVersion(id,up.model);
      return { id, model: up.model ? summarizeModel(up.model) : null };
    });
  } catch (err) {
    await deleteOrphanMedia([up.photoId, up.model?.id]);
    throw err;
  }
}

export async function updateDish(id, body, files) {
  const current = await one('SELECT * FROM dishes WHERE id = $1', [id]);
  if (!current) throw new AppError('Ese plato no existe', 404);
  const f = parseDishFields(body);
  // Los platos que ya estaban publicados sin esta información se pueden seguir editando: la carta avisa de que falta.
  if (!current.published) requireAllergens(f.published, f.allergensKnown);
  const baseChanged = f.name !== current.name || f.description !== current.description
    || f.portion !== current.portion || (f.sizeLabel && f.sizeLabel !== current.size_label);
  const i18n = parseTranslations(body, await enabledLanguages(), current.i18n || {}, baseChanged);
  const up = await processFiles(files, f);
  const photoId = up.photoId ?? (f.removePhoto ? null : current.photo_id);
  const modelId = up.model?.id ?? (f.removeModel ? null : current.model_id);
  try {
    await tx(async () => {
      const categoryId = await ensureCategory(f.categoryName);
      await q(
        `UPDATE dishes SET category_id=$2, name=$3, description=$4, price_cents=$5, ingredients=$6, allergens=$7,
           portion=$8, size_label=$9, width_cm=$10, depth_cm=$11, height_cm=$12, photo_id=$13, model_id=$14,
           model_status=$15, published=$16, featured=$17, i18n=$18, allergens_known=$19, updated_at=now()
         WHERE id=$1`,
        [id, categoryId, f.name, f.description, f.priceCents, f.ingredients, f.allergens, f.portion,
          autoSizeLabel(f, up.model), f.widthCm ?? up.model?.widthCm ?? null, f.depthCm ?? up.model?.depthCm ?? null,
          f.heightCm ?? up.model?.heightCm ?? null, photoId, modelId, f.modelStatus, f.published, f.featured, JSON.stringify(i18n), f.allergensKnown],
      );
      await recordVersion(id,up.model);
    });
  } catch (err) {
    await deleteOrphanMedia([up.photoId, up.model?.id]);
    throw err;
  }
  await deleteOrphanMedia([current.photo_id, current.model_id]);
  await deleteEmptyCategories();
  return { id, model: up.model ? summarizeModel(up.model) : null };
}

function requireAllergens(published, known) {
  if (published && !known) throw new AppError('Antes de publicar, indica los alérgenos del plato o marca «No contiene ninguno». También puedes guardarlo oculto.');
}

export async function setPublished(id, published) {
  if (published) {
    const d = await one('SELECT allergens_known FROM dishes WHERE id = $1', [id]);
    if (d) requireAllergens(true, d.allergens_known);
  }
  const rows = await q('UPDATE dishes SET published = $2, updated_at = now() WHERE id = $1 RETURNING id, published', [id, published]);
  if (!rows.length) throw new AppError('Ese plato no existe', 404);
  return rows[0];
}

/** Cambia solo la foto (la que se saca del modelo al aprobarlo, por ejemplo). */
export async function setPhoto(id, buffer) {
  const dish = await one('SELECT photo_id FROM dishes WHERE id = $1', [id]);
  if (!dish) throw new AppError('Ese plato no existe', 404);
  if (!buffer) throw new AppError('Falta la foto');
  const photoId = await savePhoto(buffer);
  await q('UPDATE dishes SET photo_id = $2, updated_at = now() WHERE id = $1', [id, photoId]);
  await deleteOrphanMedia([dish.photo_id]);
  return { poster: mediaUrl(photoId, 'webp') };
}

export async function deleteDish(id) {
  const current = await one('SELECT photo_id, model_id, draft_model_id, previous_model_id FROM dishes WHERE id = $1', [id]);
  if (!current) throw new AppError('Ese plato no existe', 404);
  await q('DELETE FROM dishes WHERE id = $1', [id]);
  await deleteOrphanMedia([current.photo_id, current.model_id, current.draft_model_id, current.previous_model_id]);
  await deleteEmptyCategories();
}

async function deleteEmptyCategories() {
  await q('DELETE FROM categories c WHERE NOT EXISTS (SELECT 1 FROM dishes d WHERE d.category_id = c.id)');
}

function summarizeModel(m) {
  return { widthCm: m.widthCm, depthCm: m.depthCm, heightCm: m.heightCm, triangles: m.triangles, sizeMb: Math.round(m.sizeBytes / 10485.76) / 100 };
}

// El número obliga a pedir los archivos otra vez: la 0.18.0 sirvió copias corruptas durante nueve minutos.
const MEDIA_VERSION = '?v=2';
export const mediaUrl = (id, ext) => (id ? `media/${id}.${ext}${MEDIA_VERSION}` : null);

export function dishOut(d) {
  return {
    id: d.id,
    category: d.category_id,
    name: d.name,
    description: d.description,
    priceCents: d.price_cents,
    ingredients: d.ingredients,
    allergens: d.allergens,
    allergensKnown: d.allergens_known,
    portion: d.portion,
    sizeLabel: d.size_label,
    dimensions: { widthCm: d.width_cm, depthCm: d.depth_cm, heightCm: d.height_cm },
    model: mediaUrl(d.model_id, 'glb'),
    mobileModel: d.mobile_ready ? `mobile/${d.model_id}.glb${MEDIA_VERSION}` : undefined,
    poster: mediaUrl(d.photo_id, 'webp'),
    modelStatus: d.model_status,
    featured: d.featured,
  };
}

/** Lista para el panel: incluye ocultos y datos de los archivos. Con `seller`, solo los platos de ese comercial. */
export async function adminDishes(seller = null) {
  const rows = await q(
    `SELECT d.*, c.name AS category_name, pm.size_bytes AS photo_bytes, mm.size_bytes AS model_bytes,
            s.status AS scan_status, s.error AS scan_error, s.engine AS scan_engine, s.id AS scan_id,
            CASE WHEN u.is_owner THEN NULL ELSE COALESCE(NULLIF(u.name, ''), u.email) END AS author
       FROM dishes d
       JOIN categories c ON c.id = d.category_id
       LEFT JOIN media pm ON pm.id = d.photo_id
       LEFT JOIN media mm ON mm.id = d.model_id
       LEFT JOIN users u ON u.id = d.created_by
       LEFT JOIN LATERAL (SELECT id, status, error, engine FROM scans WHERE dish_id = d.id ORDER BY id DESC LIMIT 1) s ON true
      WHERE $1::bigint IS NULL OR d.created_by = $1
      ORDER BY c.sort, d.sort, d.name`,
    [seller],
  );
  const categories = await q('SELECT id, name, i18n FROM categories ORDER BY sort, name');
  const reusable = await reusableScans();
  const { currency, locale } = await getSettings();
  return {
    categories, currency, locale,
    // Un comercial enseña la demostración con sus platos, sin los de otros comerciales.
    ...(seller && { demo: (await q('SELECT d.id FROM dishes d LEFT JOIN users u ON u.id = d.created_by WHERE d.published AND (u.id IS NULL OR u.is_owner)')).map((d) => d.id) }),
    allergenNames: ALLERGENS,
    dishes: rows.map((d) => ({
      ...dishOut(d),
      categoryName: d.category_name,
      author: d.author,
      published: d.published,
      photoBytes: d.photo_bytes,
      modelBytes: d.model_bytes,
      scanStatus: d.scan_status || null,
      scanError: d.scan_error || null,
      scanEngine: d.scan_engine || null,
      scanId: d.scan_id ? Number(d.scan_id) : null,
      draft: d.draft_model_id ? { model: mediaUrl(d.draft_model_id, 'glb'), ...d.draft_info } : null,
      canRestore: Boolean(d.previous_model_id),
      reusable: reusable.get(d.id) || null, // se puede completar (con tapete) o volver a calcular
      i18n: d.i18n || {},
      updatedAt: d.updated_at,
    })),
  };
}

/** Primera vez: carga los platos de demostración. Una carta con nombre que se quedó sin platos no es nueva: no se toca. */
export async function seedIfEmpty(cartaDir) {
  if (await getSetting('name') !== null || await one('SELECT 1 FROM dishes LIMIT 1')) return false;
  const menu = JSON.parse(await readFile(join(cartaDir, 'menu.json'), 'utf8'));
  await saveSettings({ name: menu.restaurant.name, tagline: menu.restaurant.tagline, demo: 'true' });
  for (const [i, c] of menu.categories.entries()) {
    await q('INSERT INTO categories (id, name, sort) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [c.id, c.name, i + 1]);
  }
  for (const [i, d] of menu.dishes.entries()) {
    const modelId = d.model ? await storeRaw('model', 'model/gltf-binary', await readFile(join(cartaDir, d.model))) : null;
    const photoId = d.poster ? await storeRaw('photo', 'image/webp', await readFile(join(cartaDir, d.poster))) : null;
    await q(
      `INSERT INTO dishes (id, category_id, name, description, price_cents, ingredients, allergens, portion, size_label,
         width_cm, depth_cm, height_cm, photo_id, model_id, model_status, published, featured, sort, allergens_known)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16,$17,true)`,
      [d.id, d.category, d.name, d.description, d.priceCents, d.ingredients, d.allergens, d.portion || '', d.sizeLabel || '',
        d.dimensions?.widthCm ?? null, d.dimensions?.depthCm ?? null, d.dimensions?.heightCm ?? null,
        photoId, modelId, d.modelStatus || 'provisional', Boolean(d.featured), i + 1],
    );
    await recordVersion(d.id, modelId && { id: modelId });
  }
  return true;
}
