// Platos, categorías y carta pública.
import {recordVersion} from './usage.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { q, one, tx } from './db.mjs';
import { UploadError, savePhoto, saveModel, storeRaw, deleteOrphanMedia, getMedia } from './media.mjs';
import { toBuffer } from './db.mjs';
import { BASE_LANG, dictionary, enabledLanguages, parseTranslations, localize, taglineFor } from './i18n.mjs';
import { getSetting } from './db.mjs';

export const ALLERGENS = {
  gluten: 'Gluten', crustaceos: 'Crustáceos', huevos: 'Huevo', pescado: 'Pescado', cacahuetes: 'Cacahuete',
  soja: 'Soja', lacteos: 'Lácteos', frutos_cascara: 'Frutos de cáscara', apio: 'Apio', mostaza: 'Mostaza',
  sesamo: 'Sésamo', sulfitos: 'Sulfitos', altramuces: 'Altramuces', moluscos: 'Moluscos',
};
const MODEL_STATUS = ['provisional', 'escaneado', 'ia', 'externo'];

export function slugify(text) {
  return String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'plato';
}

const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v, max = 30) => str(v, 2000).split(',').map((s) => s.trim()).filter(Boolean).slice(0, max);
const bool = (v) => v === true || v === 'true' || v === 'on' || v === '1';
function num(v) {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}
function priceToCents(v) {
  const n = Number(String(v ?? '').replace(/[€\s]/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new UploadError('Precio no válido (por ejemplo 12,50)');
  return Math.round(n * 100);
}

/** Valida y normaliza los campos del formulario del panel. */
export function parseDishFields(body) {
  const name = str(body.name, 120);
  if (!name) throw new UploadError('El plato necesita un nombre');
  const allergens = [].concat(body.allergens || []).map(String).filter((a) => a in ALLERGENS);
  const status = MODEL_STATUS.includes(body.modelStatus) ? body.modelStatus : 'escaneado';
  return {
    name,
    categoryName: str(body.category, 60),
    description: str(body.description, 600),
    priceCents: priceToCents(body.price),
    ingredients: list(body.ingredients),
    allergens: [...new Set(allergens)],
    // Marcar alguno ya es informar. Si no contiene ninguno, el restaurante tiene que decirlo.
    allergensKnown: allergens.length > 0 || bool(body.noAllergens),
    portion: str(body.portion, 80),
    sizeLabel: str(body.sizeLabel, 80),
    widthCm: num(body.widthCm),
    depthCm: num(body.depthCm),
    heightCm: num(body.heightCm),
    modelStatus: status,
    modelUp: body.modelUp === 'z' ? 'z' : 'y',
    modelFlip: bool(body.modelFlip),
    published: body.published === undefined ? true : bool(body.published),
    featured: bool(body.featured),
    removePhoto: bool(body.removePhoto),
    removeModel: bool(body.removeModel),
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

function autoSizeLabel(f, model) {
  if (f.sizeLabel) return f.sizeLabel;
  const w = f.widthCm || model?.widthCm;
  const h = f.heightCm || model?.heightCm;
  if (!w) return '';
  const fmt = (n) => String(Math.round(n * 10) / 10).replace('.', ',');
  return h ? `${fmt(w)} cm · ${fmt(h)} cm de alto` : `${fmt(w)} cm`;
}

/** Procesa los archivos (fuera de la transacción: pueden tardar) y devuelve los ids nuevos. */
async function processFiles(files, f) {
  const out = {};
  const photo = files?.photo?.[0];
  const model = files?.model?.[0];
  if (photo) out.photoId = await savePhoto(photo.buffer);
  if (model) {
    if (!f.widthCm && !f.heightCm) {
      throw new UploadError('Para el modelo 3D indica la medida real: diámetro (o lado mayor) del plato en cm.');
    }
    out.model = await saveModel(model.buffer, {
      diameterCm: f.widthCm, heightCm: f.widthCm ? undefined : f.heightCm, up: f.modelUp, flip: f.modelFlip,
    });
  }
  return out;
}

export async function createDish(body, files) {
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
           size_label, width_cm, depth_cm, height_cm, photo_id, model_id, model_status, published, featured, sort, allergens_known)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        // i18n se guarda justo después para no alargar la lista de parámetros
        [id, categoryId, f.name, f.description, f.priceCents, f.ingredients, f.allergens, f.portion,
          autoSizeLabel(f, up.model), f.widthCm ?? up.model?.widthCm ?? null, f.depthCm ?? up.model?.depthCm ?? null,
          f.heightCm ?? up.model?.heightCm ?? null, up.photoId ?? null, up.model?.id ?? null, f.modelStatus,
          f.published, f.featured, Number(max) + 1, f.allergensKnown],
      );
      await q('UPDATE dishes SET i18n = $2 WHERE id = $1', [id, JSON.stringify(i18n)]);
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
  if (!current) throw new UploadError('Ese plato no existe', 404);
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
  if (published && !known) throw new UploadError('Antes de publicar, indica los alérgenos del plato o marca «No contiene ninguno». También puedes guardarlo oculto.');
}

export async function setPublished(id, published) {
  if (published) {
    const d = await one('SELECT allergens_known FROM dishes WHERE id = $1', [id]);
    if (d) requireAllergens(true, d.allergens_known);
  }
  const rows = await q('UPDATE dishes SET published = $2, updated_at = now() WHERE id = $1 RETURNING id, published', [id, published]);
  if (!rows.length) throw new UploadError('Ese plato no existe', 404);
  return rows[0];
}

/** Gira el modelo actual del plato (tumbado o boca abajo) sin volver a subirlo. Mantiene la medida real. */
export async function reorientDish(id, body) {
  const dish = await one('SELECT model_id, width_cm, height_cm FROM dishes WHERE id = $1', [id]);
  if (!dish) throw new UploadError('Ese plato no existe', 404);
  if (!dish.model_id) throw new UploadError('Este plato no tiene modelo 3D');
  const up = body?.up === 'z' ? 'z' : 'y';
  const flip = body?.flip === true;
  if (up === 'y' && !flip) throw new UploadError('Elige si el modelo está tumbado o boca abajo');
  const media = await getMedia(dish.model_id);
  const model = await saveModel(toBuffer(media.bytes), { diameterCm: dish.width_cm || undefined, heightCm: dish.width_cm ? undefined : dish.height_cm || 10, up, flip });
  await q('UPDATE dishes SET model_id = $2, updated_at = now() WHERE id = $1', [id, model.id]);
  await recordVersion(id,model);
  await deleteOrphanMedia([dish.model_id]);
  return { id, model: { widthCm: model.widthCm, heightCm: model.heightCm } };
}

export async function deleteDish(id) {
  const current = await one('SELECT photo_id, model_id, draft_model_id, previous_model_id FROM dishes WHERE id = $1', [id]);
  if (!current) throw new UploadError('Ese plato no existe', 404);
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

// Moneda oficial de los precios y formato en el que se escriben.
export const CURRENCIES = { EUR: 'es-ES', PEN: 'es-PE', USD: 'es-PE' };

export async function getSettings() {
  const rows = await q('SELECT key, value FROM settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    name: s.name || 'Mi restaurante',
    tagline: s.tagline || '',
    demo: s.demo !== 'false',
    currency: CURRENCIES[s.currency] ? s.currency : 'EUR',
    locale: CURRENCIES[s.currency] || 'es-ES',
    priceNote: s.price_note || '',
  };
}

export async function saveSettings(body) {
  const entries = {
    name: str(body.name, 80) || 'Mi restaurante',
    tagline: str(body.tagline, 140),
    demo: bool(body.demo) ? 'true' : 'false',
  };
  if (body.currency !== undefined) {
    if (!CURRENCIES[body.currency]) throw new UploadError('Moneda no admitida.');
    entries.currency = body.currency;
  }
  if (body.priceNote !== undefined) entries.price_note = str(body.priceNote, 160);
  for (const [key, value] of Object.entries(entries)) {
    await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
  }
  return getSettings();
}

/** Responsable del servicio, común a todos los locales. Sin nombre y correo no se enlaza la página de privacidad. */
export async function legalInfo() {
  const rows = await q("SELECT key,value FROM public.settings WHERE key IN ('legal_name','legal_contact','legal_address')");
  const s = Object.fromEntries(rows.map((r) => [r.key.slice(6), r.value]));
  return s.name && s.contact ? { name: s.name, contact: s.contact, address: s.address || '' } : { name: '', contact: '', address: '' };
}
export async function saveLegal(body) {
  const contact = str(body.contact, 120), name = str(body.name, 120);
  if ((name || contact) && !(name && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))) throw new UploadError('Escribe el nombre del responsable y un correo válido.');
  for (const [key, value] of [['legal_name', name], ['legal_contact', contact], ['legal_address', str(body.address, 160)]]) {
    await q('INSERT INTO public.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
  }
  return legalInfo();
}

// Los archivos se guardan un año en el navegador. El número obliga a pedirlos otra vez: la 0.18.0 sirvió copias corruptas
// durante nueve minutos y quien las recibió no volvería a preguntar por ellas.
const MEDIA_VERSION = '?v=2';
export const mediaUrl = (id, ext) => (id ? `media/${id}.${ext}${MEDIA_VERSION}` : null);

function dishOut(d) {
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

/** Carta pública en un idioma: mismo formato que apps/carta-lab/menu.json, solo platos publicados. */
export async function publicMenu(requestedLang) {
  const settings = await getSettings();
  const langs = await enabledLanguages();
  const lang = langs.includes(requestedLang) ? requestedLang : BASE_LANG;
  const d = await dictionary();
  const categories = await q(
    `SELECT c.id, c.name, c.i18n FROM categories c
      WHERE EXISTS (SELECT 1 FROM dishes d WHERE d.category_id = c.id AND d.published)
      ORDER BY c.sort, c.name`,
  );
  const dishes = await q('SELECT d.*, EXISTS (SELECT 1 FROM mobile_models a WHERE a.model_id=d.model_id) AS mobile_ready FROM dishes d WHERE published ORDER BY sort, name');
  const tagline = await taglineFor(lang);
  return {
    api: true,
    lang,
    languages: langs.map((code) => ({ code, name: d.languages[code].langName })),
    showFx: (await getSetting('show_fx')) !== 'false',
    restaurant: {
      name: settings.name, tagline: tagline.text, currency: settings.currency, locale: settings.locale, demo: settings.demo, priceNote: settings.priceNote,
      logo: mediaUrl(await getSetting('logo_id'), 'webp'),
    },
    categories: categories.map((c) => ({ id: c.id, name: (lang !== BASE_LANG && c.i18n?.[lang]?.name) || c.name })),
    dishes: dishes.map((row) => {
      const base = dishOut(row);
      const t = localize(row, lang);
      if (!t.translated) return base;
      return {
        ...base,
        name: t.name || base.name,
        description: t.description || base.description,
        portion: t.portion || base.portion,
        sizeLabel: t.sizeLabel || base.sizeLabel,
        ingredients: t.ingredients?.length ? t.ingredients : base.ingredients,
        autoTranslated: t.auto,
      };
    }),
    allergenNames: d.languages[lang].allergenNames,
    privacy: Boolean((await legalInfo()).name),
  };
}

/** Lista para el panel: incluye ocultos y datos de los archivos. */
export async function adminDishes() {
  const rows = await q(
    `SELECT d.*, c.name AS category_name, pm.size_bytes AS photo_bytes, mm.size_bytes AS model_bytes,
            s.status AS scan_status, s.error AS scan_error, s.engine AS scan_engine, s.id AS scan_id
       FROM dishes d
       JOIN categories c ON c.id = d.category_id
       LEFT JOIN media pm ON pm.id = d.photo_id
       LEFT JOIN media mm ON mm.id = d.model_id
       LEFT JOIN LATERAL (SELECT id, status, error, engine FROM scans WHERE dish_id = d.id ORDER BY id DESC LIMIT 1) s ON true
      ORDER BY c.sort, d.sort, d.name`,
  );
  const categories = await q('SELECT id, name, i18n FROM categories ORDER BY sort, name');
  const { currency, locale } = await getSettings();
  return {
    categories, currency, locale,
    allergenNames: ALLERGENS,
    dishes: rows.map((d) => ({
      ...dishOut(d),
      categoryName: d.category_name,
      published: d.published,
      photoBytes: d.photo_bytes,
      modelBytes: d.model_bytes,
      scanStatus: d.scan_status || null,
      scanError: d.scan_error || null,
      scanEngine: d.scan_engine || null,
      scanId: d.scan_id ? Number(d.scan_id) : null,
      draft: d.draft_model_id ? { model: mediaUrl(d.draft_model_id, 'glb'), ...d.draft_info } : null,
      canRestore: Boolean(d.previous_model_id),
      i18n: d.i18n || {},
      updatedAt: d.updated_at,
    })),
  };
}

/** Primera vez: carga los 5 platos de demostración de la carta de laboratorio. */
export async function seedIfEmpty(cartaDir) {
  const { n } = await one('SELECT COUNT(*)::int AS n FROM dishes');
  if (n > 0) return false;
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
  }
  return true;
}
