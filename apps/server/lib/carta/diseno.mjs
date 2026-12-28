// Diseño de la carta: estilo, letras, colores, esquinas, movimiento y logo.
// La lógica de colores y contraste está en apps/carta-lab/theme.mjs (compartida con el panel y la carta).
import { getSetting, setSetting, deleteSetting } from '../base/db.mjs';
import { parseJson } from '../base/comun.mjs';
import { savePhoto, deleteOrphanMedia } from './archivos.mjs';
import { mediaUrl } from './platos.mjs';
import { normalizeTheme, checkTheme, themeCss, FONTS, PRESETS, RADII, MOTIONS } from '../../../carta-lab/theme.mjs';
import { AppError } from '../base/errores.mjs';

export async function getTheme() {
  return normalizeTheme(parseJson(await getSetting('theme'), {}));
}

/** Guarda el diseño. Se rechaza si algún texto quedaría ilegible (contraste < 4,5:1). */
export async function saveTheme(body) {
  const theme = normalizeTheme(body);
  const { errors } = checkTheme(theme);
  if (errors.length) throw new AppError(errors.map((e) => e.text).join(' '));
  await setSetting('theme', JSON.stringify(theme));
  return designInfo();
}

export async function designInfo() {
  const theme = await getTheme();
  const logo = await getSetting('logo_id');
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

export const currentThemeCss = async () => themeCss(await getTheme());

/** Logo: hasta 600 px, WebP (conserva la transparencia) y sin metadatos. */
export async function saveLogo(buffer) {
  if (!buffer?.length) throw new AppError('Elige una imagen para el logo');
  const id = await savePhoto(buffer, { maxSide: 600 });
  const old = await getSetting('logo_id');
  await setSetting('logo_id', id);
  await deleteOrphanMedia([old]);
  return designInfo();
}

export async function deleteLogo() {
  const old = await getSetting('logo_id');
  await deleteSetting('logo_id');
  await deleteOrphanMedia([old]);
  return designInfo();
}
