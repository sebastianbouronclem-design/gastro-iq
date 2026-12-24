// Diseño de la carta: estilo, letras, colores, esquinas, movimiento y logo.
// La lógica de colores y contraste está en apps/carta-lab/theme.mjs (compartida con el panel y la carta).
import { q, getSetting, setSetting, deleteSetting } from './db.mjs';
import { savePhoto, UploadError } from './media.mjs';
import { mediaUrl } from './dishes.mjs';
import { normalizeTheme, checkTheme, themeCss, FONTS, PRESETS, RADII, MOTIONS } from '../../carta-lab/theme.mjs';

export async function getTheme() {
  const raw = await getSetting('theme');
  if (!raw) return normalizeTheme({});
  try { return normalizeTheme(JSON.parse(raw)); } catch { return normalizeTheme({}); }
}

/** Guarda el diseño. Se rechaza si algún texto quedaría ilegible (contraste < 4,5:1). */
export async function saveTheme(body) {
  const theme = normalizeTheme(body);
  const { errors } = checkTheme(theme);
  if (errors.length) throw new UploadError(errors.map((e) => e.text).join(' '));
  await setSetting('theme', JSON.stringify(theme));
  return designInfo();
}

export async function logoId() {
  return (await getSetting('logo_id')) || null;
}

export async function designInfo() {
  const theme = await getTheme();
  const logo = await logoId();
  return {
    theme,
    logo: logo ? `/${mediaUrl(logo, 'webp')}` : null,
    checks: checkTheme(theme),
    options: {
      presets: Object.entries(PRESETS).map(([id, p]) => ({ id, name: p.name })),
      fonts: Object.entries(FONTS).map(([id, f]) => ({ id, name: f.name, body: f.body })),
      radii: Object.entries(RADII).map(([id, r]) => ({ id, name: r.name })),
      motions: Object.entries(MOTIONS).map(([id, m]) => ({ id, name: m.name })),
    },
  };
}

let cssCache = null; // { key, css }
export async function currentThemeCss() {
  const theme = await getTheme();
  const key = JSON.stringify(theme);
  if (cssCache?.key !== key) cssCache = { key, css: themeCss(theme) };
  return cssCache.css;
}

async function dropMedia(id) {
  if (id) await q('DELETE FROM media WHERE id = $1', [id]);
}

/** Logo: hasta 600 px, WebP (conserva la transparencia) y sin metadatos. */
export async function saveLogo(buffer) {
  if (!buffer?.length) throw new UploadError('Elige una imagen para el logo');
  const id = await savePhoto(buffer, { maxSide: 600 });
  const old = await logoId();
  await setSetting('logo_id', id);
  await dropMedia(old);
  return designInfo();
}

export async function deleteLogo() {
  const old = await logoId();
  await deleteSetting('logo_id');
  await dropMedia(old);
  return designInfo();
}
