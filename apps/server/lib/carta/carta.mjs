// Lo que ve el cliente: la carta en su idioma, los archivos que se pueden enseñar y los colores. Solo lectura, y en memoria:
// una visita normal no despierta a la base de datos, y si esta no responde se sigue enseñando la última carta leída.
import { q, tx, restaurant } from '../base/db.mjs';
import { allSettings, getSettings, legalInfo } from './ajustes.mjs';
import { memory } from '../base/cambios.mjs';
import { currentThemeCss } from './diseno.mjs';
import { dishOut, mediaUrl } from './platos.mjs';
import { BASE_LANG, dictionary, languagesOf, localize, taglineIn } from './idiomas.mjs';

const remember = memory({ ttl: 10 * 60_000, keep: true });
const siteKey = () => restaurant()?.id || 0;

/** Carta en un idioma, como texto JSON. Mismo formato que apps/carta-lab/menu.json, solo platos publicados. */
export async function publicMenu(requestedLang) {
  const known = Object.hasOwn((await dictionary()).languages, requestedLang ?? '') ? requestedLang : BASE_LANG;
  return remember(`carta/${siteKey()}/${known}`, () => tx(async () => JSON.stringify(await readMenu(known))));
}

async function readMenu(requestedLang) {
  const all = await allSettings();
  const settings = await getSettings(all);
  const d = await dictionary();
  const langs = languagesOf(all.languages, d);
  const lang = langs.includes(requestedLang) ? requestedLang : BASE_LANG;
  const dishes = await q(`SELECT d.*, a.model_id IS NOT NULL AS mobile_ready FROM dishes d
    LEFT JOIN mobile_models a ON a.model_id = d.model_id WHERE d.published ORDER BY d.sort, d.name`);
  const used = new Set(dishes.map((x) => x.category_id));
  const categories = (await q('SELECT id, name, i18n FROM categories ORDER BY sort, name')).filter((c) => used.has(c.id));
  return {
    api: true,
    lang,
    languages: langs.map((code) => ({ code, name: d.languages[code].langName })),
    showFx: all.show_fx !== 'false',
    restaurant: {
      name: settings.name, tagline: taglineIn(all, lang).text, currency: settings.currency, locale: settings.locale, demo: settings.demo, priceNote: settings.priceNote,
      logo: mediaUrl(all.logo_id, 'webp'),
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

/** Archivos que puede ver cualquiera: los de platos publicados y el logo. id → { sha256, mime, mobile } */
export const publicFiles = () => remember(`archivos/${siteKey()}`, async () => new Map((await q(
  `SELECT m.id, m.sha256, m.mime, a.sha256 AS mobile FROM media m LEFT JOIN mobile_models a ON a.model_id = m.id
    WHERE m.id IN (SELECT photo_id FROM dishes WHERE published UNION SELECT model_id FROM dishes WHERE published)
       OR m.id::text = (SELECT value FROM settings WHERE key = 'logo_id')`,
)).map((m) => [m.id, m])));

export const themeCss = () => remember(`tema/${siteKey()}`, currentThemeCss);
