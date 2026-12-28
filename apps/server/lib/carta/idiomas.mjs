// Idiomas de la carta y moneda del visitante.
//
// - Textos fijos (interfaz y alérgenos): apps/carta-lab/i18n.json, traducidos a mano.
// - Textos del restaurante (platos, categorías, subtítulo): columna i18n (jsonb) por idioma.
//   El propietario los escribe o pide una traducción automática gratuita (MyMemory) y la revisa.
// - Precios: el oficial es siempre el del restaurante. Quien mira la carta puede verlos en soles o euros,
//   al cambio del día (gratis, sin clave).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { q, getSetting, setSetting } from '../base/db.mjs';
import { parseJson } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';


const I18N_FILE = fileURLToPath(new URL('../../../carta-lab/i18n.json', import.meta.url));
let dict = null;
export async function dictionary() {
  if (!dict) dict = JSON.parse(await readFile(I18N_FILE, 'utf8'));
  return dict;
}

export const BASE_LANG = 'es';
export const TEXT_FIELDS = ['name', 'description', 'portion', 'sizeLabel'];

let cfg = { translateUrl: 'https://api.mymemory.translated.net/get', translateEmail: '', ratesUrl: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', solUrl: 'https://api.frankfurter.dev/v2/rate/EUR/PEN' };
export function configureI18n({ translateUrl, translateEmail, ratesUrl, solUrl } = {}) {
  cfg = { ...cfg, ...(translateUrl && { translateUrl }), ...(translateEmail && { translateEmail }), ...(ratesUrl && { ratesUrl }), ...(solUrl && { solUrl }) };
}

export async function supportedLanguages() {
  const d = await dictionary();
  return Object.entries(d.languages).map(([code, l]) => ({ code, name: l.langName }));
}

/** Idiomas activos a partir del ajuste guardado («es,en»). El español va siempre y el primero. */
export function languagesOf(raw, dictionary) {
  const list = (raw || 'es,en').split(',').map((s) => s.trim()).filter((c) => c !== BASE_LANG && Object.hasOwn(dictionary.languages, c));
  return [BASE_LANG, ...list];
}
export const enabledLanguages = async () => languagesOf(await getSetting('languages'), await dictionary());

export async function languageSettings() {
  const raw = await getSetting('tagline_i18n');
  return {
    languages: await enabledLanguages(),
    supported: await supportedLanguages(),
    showFx: (await getSetting('show_fx')) !== 'false',
    taglineI18n: parseJson(raw, {}),
  };
}

export async function saveLanguageSettings(body) {
  const supported = new Set((await supportedLanguages()).map((l) => l.code));
  if (Array.isArray(body?.languages)) {
    const list = [...new Set(body.languages.map(String).filter((c) => supported.has(c) && c !== BASE_LANG))];
    await setSetting('languages', [BASE_LANG, ...list].join(','));
  }
  if (body?.showFx !== undefined) await setSetting('show_fx', body.showFx ? 'true' : 'false');
  if (body?.taglineI18n && typeof body.taglineI18n === 'object') {
    const clean = {};
    for (const [lang, v] of Object.entries(body.taglineI18n)) {
      if (supported.has(lang) && lang !== BASE_LANG && typeof v === 'string' && v.trim()) clean[lang] = { text: v.trim().slice(0, 140), auto: false };
    }
    await setSetting('tagline_i18n', JSON.stringify(clean));
  }
  return languageSettings();
}

/** Lee del formulario del panel los campos tr_<idioma>_<campo> y devuelve el objeto i18n del plato. */
export function parseTranslations(body, enabled, previous = {}, baseChanged = false) {
  const out = {};
  for (const lang of enabled) {
    if (lang === BASE_LANG) continue;
    const prev = previous?.[lang] || {};
    const entry = {};
    let touched = false;
    for (const field of [...TEXT_FIELDS, 'ingredients']) {
      const key = `tr_${lang}_${field}`;
      if (body[key] === undefined) continue;
      touched = true;
      const v = String(body[key]).trim().slice(0, field === 'description' ? 600 : 120);
      if (!v) continue;
      entry[field] = field === 'ingredients' ? v.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30) : v;
    }
    if (!touched) {
      // Sin campos en el formulario: se conserva lo anterior, salvo traducciones automáticas de un texto que cambió.
      if (Object.keys(prev).length && !(baseChanged && prev.auto)) out[lang] = prev;
      continue;
    }
    if (Object.keys(entry).length) {
      const sameAsPrev = JSON.stringify({ ...prev, auto: undefined }) === JSON.stringify({ ...entry, auto: undefined });
      entry.auto = Boolean(prev.auto && sameAsPrev && !baseChanged);
      if (baseChanged && prev.auto && sameAsPrev) continue; // automática y desactualizada: se descarta
      out[lang] = entry;
    }
  }
  return out;
}

/** Elige el texto en el idioma pedido, con el español como respaldo. */
export function localize(row, lang) {
  if (lang === BASE_LANG) return { translated: false };
  const t = row.i18n?.[lang];
  if (!t) return { translated: false };
  return {
    translated: true,
    auto: Boolean(t.auto),
    name: t.name, description: t.description, portion: t.portion, sizeLabel: t.sizeLabel, ingredients: t.ingredients,
  };
}

/* ---------- Traducción automática (MyMemory: gratis, con límite diario) ---------- */

async function translateText(text, lang) {
  if (!text) return '';
  const url = new URL(cfg.translateUrl);
  url.searchParams.set('q', text.slice(0, 480));
  url.searchParams.set('langpair', `${BASE_LANG}|${lang}`);
  if (cfg.translateEmail) url.searchParams.set('de', cfg.translateEmail);
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new AppError('No se pudo conectar con el traductor automático. Inténtalo más tarde.', 502);
  }
  const json = await res.json().catch(() => ({}));
  const out = json?.responseData?.translatedText;
  if (!res.ok || Number(json?.responseStatus) >= 400 || typeof out !== 'string') {
    const quota = /LIMIT|QUOTA/i.test(json?.responseDetails || '') || Number(json?.responseStatus) === 429;
    throw new AppError(quota ? 'Se ha alcanzado el límite diario gratuito del traductor. Prueba mañana o escribe las traducciones a mano.' : 'El traductor automático no respondió bien.', quota ? 429 : 502);
  }
  return out.trim();
}

/** Traduce todo lo que falta (platos, categorías y subtítulo) a los idiomas activos. No pisa lo escrito a mano. */
export async function translateMissing() {
  const langs = (await enabledLanguages()).filter((l) => l !== BASE_LANG);
  let done = 0;
  const stopOn = (err) => { err.partial = done; throw err; };
  const dishes = await q('SELECT id, name, description, portion, size_label, ingredients, i18n FROM dishes ORDER BY sort');
  for (const d of dishes) {
    const i18n = d.i18n || {};
    let changed = false;
    for (const lang of langs) {
      if (i18n[lang] && !i18n[lang].auto && i18n[lang].name) continue; // escrita a mano
      const cur = i18n[lang] || {};
      const next = { ...cur, auto: true };
      try {
        if (!cur.name) next.name = await translateText(d.name, lang);
        if (d.description && !cur.description) next.description = await translateText(d.description, lang);
        if (d.portion && !cur.portion) next.portion = await translateText(d.portion, lang);
        if (d.size_label && !cur.sizeLabel) next.sizeLabel = await translateText(d.size_label, lang);
        if (d.ingredients?.length && !cur.ingredients) next.ingredients = (await translateText(d.ingredients.join(', '), lang)).split(',').map((s) => s.trim()).filter(Boolean);
      } catch (err) {
        if (changed || JSON.stringify(next) !== JSON.stringify({ ...cur, auto: true })) {
          i18n[lang] = next;
          await q('UPDATE dishes SET i18n = $2 WHERE id = $1', [d.id, JSON.stringify(i18n)]);
        }
        stopOn(err);
      }
      if (JSON.stringify(next) !== JSON.stringify(cur)) { i18n[lang] = next; changed = true; done += 1; }
    }
    if (changed) await q('UPDATE dishes SET i18n = $2 WHERE id = $1', [d.id, JSON.stringify(i18n)]);
  }
  const cats = await q('SELECT id, name, i18n FROM categories');
  for (const c of cats) {
    const i18n = c.i18n || {};
    let changed = false;
    for (const lang of langs) {
      if (i18n[lang]?.name) continue;
      try { i18n[lang] = { name: await translateText(c.name, lang), auto: true }; changed = true; done += 1; }
      catch (err) { if (changed) await q('UPDATE categories SET i18n = $2 WHERE id = $1', [c.id, JSON.stringify(i18n)]); stopOn(err); }
    }
    if (changed) await q('UPDATE categories SET i18n = $2 WHERE id = $1', [c.id, JSON.stringify(i18n)]);
  }
  const tagline = await getSetting('tagline');
  if (tagline) {
    const t = parseJson(await getSetting('tagline_i18n'), {});
    let changed = false;
    for (const lang of langs) {
      if (t[lang]?.text) continue;
      try { t[lang] = { text: await translateText(tagline, lang), auto: true }; changed = true; done += 1; }
      catch (err) { if (changed) await setSetting('tagline_i18n', JSON.stringify(t)); stopOn(err); }
    }
    if (changed) await setSetting('tagline_i18n', JSON.stringify(t));
  }
  return { translated: done, languages: langs };
}

/** Traducción de las categorías desde el panel (mismo formato tr_<idioma>_name por categoría). */
export async function saveCategoryTranslations(body) {
  const langs = (await enabledLanguages()).filter((l) => l !== BASE_LANG);
  const cats = await q('SELECT id, i18n FROM categories');
  for (const c of cats) {
    const input = body?.[c.id];
    if (!input || typeof input !== 'object') continue;
    const i18n = c.i18n || {};
    for (const lang of langs) {
      if (input[lang] === undefined) continue;
      const v = String(input[lang]).trim().slice(0, 60);
      if (v) i18n[lang] = { name: v, auto: i18n[lang]?.name === v ? Boolean(i18n[lang]?.auto) : false };
      else delete i18n[lang];
    }
    await q('UPDATE categories SET i18n = $2 WHERE id = $1', [c.id, JSON.stringify(i18n)]);
  }
}

/* ---------- Tipos de cambio ----------
 * El BCE no publica el sol peruano: ese lo da Frankfurter (gratis, sin clave, reúne los de los bancos centrales).
 * Son dos fuentes independientes: si una falla, la otra sigue y se conserva el último valor conocido. */
const RATES_MS = 12 * 3600_000; const RETRY_MS = 5 * 60_000;
const sources = {
  ecb: { until: 0, date: null, values: {}, read(body) {
    const values = {};
    for (const m of body.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) values[m[1]] = Number(m[2]);
    if (Object.keys(values).length < 5) throw new Error('respuesta no válida');
    return { values, date: /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(body)?.[1] || null };
  } },
  sol: { until: 0, date: null, values: {}, read(body) {
    const r = JSON.parse(body);
    // Un tipo disparatado estropearía toda la carta: se descarta.
    if (r.base !== 'EUR' || r.quote !== 'PEN' || !(r.rate > 1 && r.rate < 20)) throw new Error('respuesta no válida');
    return { values: { PEN: r.rate }, date: String(r.date || '') || null };
  } },
};
const asking = new Map();
async function refresh(name, url) {
  const s = sources[name];
  if (Date.now() < s.until) return;
  if (!asking.has(name)) {
    asking.set(name, (async () => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        Object.assign(s, s.read(await res.text()), { until: Date.now() + RATES_MS });
      } catch (err) { s.until = Date.now() + RETRY_MS; console.warn('[cambio]', name, err.message); } finally { asking.delete(name); }
    })());
  }
  await asking.get(name);
}

/** Cuánto vale un euro en cada moneda. `complete` es falso si falta alguna fuente. */
export async function exchangeRates() {
  await Promise.all([refresh('ecb', cfg.ratesUrl), refresh('sol', cfg.solUrl)]);
  return { date: sources.ecb.date || sources.sol.date, values: { EUR: 1, ...sources.ecb.values, ...sources.sol.values },
    complete: Boolean(sources.ecb.date && sources.sol.values.PEN) };
}

/** Subtítulo de la carta en un idioma, con el español como respaldo. */
export function taglineIn(settings, lang) {
  const base = settings.tagline || '';
  const t = lang === BASE_LANG ? null : parseJson(settings.tagline_i18n, {})[lang];
  return t?.text ? { text: t.text, auto: Boolean(t.auto) } : { text: base, auto: false };
}
