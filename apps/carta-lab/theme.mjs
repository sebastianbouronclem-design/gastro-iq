// Gastro IQ · Diseño de la carta (estilos, letras, colores y movimiento)
// Módulo sin dependencias que usan la carta (vista previa), el panel y el servidor (theme.css).
// Las fuentes están alojadas en apps/carta-lab/fonts (licencia SIL OFL 1.1, ver fonts/licencias):
// nunca se cargan desde Google ni otros servidores, así no se envía la IP del cliente a terceros.

const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const SERIF = 'Georgia, "Times New Roman", serif';

/** Letras disponibles. body: false = solo para títulos (no se leen bien en textos largos). */
export const FONTS = {
  system: { name: 'Del sistema', fallback: SANS, files: [], weight: 800, body: true },
  inter: { name: 'Inter', fallback: SANS, files: [['inter-latin-wght-normal.woff2', '100 900']], weight: 800, body: true },
  'dm-sans': { name: 'DM Sans', fallback: SANS, files: [['dm-sans-latin-wght-normal.woff2', '100 1000']], weight: 700, body: true },
  montserrat: { name: 'Montserrat', fallback: SANS, files: [['montserrat-latin-wght-normal.woff2', '100 900']], weight: 800, body: true },
  poppins: {
    name: 'Poppins', fallback: SANS, weight: 700, body: true,
    files: [['poppins-latin-400-normal.woff2', '400'], ['poppins-latin-600-normal.woff2', '600'], ['poppins-latin-700-normal.woff2', '700']],
  },
  nunito: { name: 'Nunito', fallback: SANS, files: [['nunito-latin-wght-normal.woff2', '200 1000']], weight: 800, body: true },
  'source-sans-3': { name: 'Source Sans 3', fallback: SANS, files: [['source-sans-3-latin-wght-normal.woff2', '200 900']], weight: 700, body: true },
  lora: { name: 'Lora', fallback: SERIF, files: [['lora-latin-wght-normal.woff2', '400 700']], weight: 700, body: true },
  merriweather: { name: 'Merriweather', fallback: SERIF, files: [['merriweather-latin-wght-normal.woff2', '300 900']], weight: 800, body: true },
  playfair: { name: 'Playfair Display', fallback: SERIF, files: [['playfair-display-latin-wght-normal.woff2', '400 900']], weight: 800, body: false },
  'dm-serif': { name: 'DM Serif Display', fallback: SERIF, files: [['dm-serif-display-latin-400-normal.woff2', '400']], weight: 400, body: false },
  bebas: { name: 'Bebas Neue', fallback: SANS, files: [['bebas-neue-latin-400-normal.woff2', '400']], weight: 400, body: false, spacing: '0.02em' },
};

export const RADII = { square: { name: 'Rectas', px: 6 }, soft: { name: 'Suaves', px: 16 }, round: { name: 'Redondas', px: 26 } };

// Movimiento: duración de entrada, distancia, escala inicial, retraso entre tarjetas, brillo de carga,
// pulsación y segundos que gira el modelo 3D al aparecer. «Ninguno» deja todo quieto.
export const MOTIONS = {
  none: { name: 'Ninguno', dur: '0s', dist: '0px', scale: 1, step: '0ms', shimmer: '0s', press: 1, spin: 0 },
  soft: { name: 'Suave', dur: '.42s', dist: '10px', scale: 1, step: '45ms', shimmer: '1.4s', press: 0.985, spin: 3000 },
  lively: { name: 'Vivo', dur: '.6s', dist: '22px', scale: 0.96, step: '70ms', shimmer: '1.1s', press: 0.96, spin: 5000 },
};

export const PRESETS = {
  clasico: { name: 'Clásico', headingFont: 'system', bodyFont: 'system', bg: '#ffffff', surface: '#f6f5f2', text: '#1f1a17', accent: '#c8102e', radius: 'soft', motion: 'soft' },
  moderno: { name: 'Moderno', headingFont: 'montserrat', bodyFont: 'inter', bg: '#fafafa', surface: '#ffffff', text: '#111827', accent: '#2563eb', radius: 'soft', motion: 'soft' },
  bistro: { name: 'Bistró', headingFont: 'playfair', bodyFont: 'lora', bg: '#fbf6ee', surface: '#f3ead9', text: '#2b1d14', accent: '#8c2f1b', radius: 'square', motion: 'soft' },
  tapas: { name: 'Tapas', headingFont: 'bebas', bodyFont: 'nunito', bg: '#fff8ef', surface: '#ffeed6', text: '#2a1a0e', accent: '#c2410c', radius: 'round', motion: 'lively' },
  elegante: { name: 'Elegante oscuro', headingFont: 'dm-serif', bodyFont: 'source-sans-3', bg: '#121212', surface: '#1e1d1b', text: '#f2ede4', accent: '#c9a45c', radius: 'square', motion: 'soft' },
  fresco: { name: 'Fresco', headingFont: 'poppins', bodyFont: 'dm-sans', bg: '#f4fbf6', surface: '#ffffff', text: '#12352a', accent: '#18794e', radius: 'round', motion: 'lively' },
};

export const DEFAULT_PRESET = 'clasico';
const COLOR_KEYS = ['bg', 'surface', 'text', 'accent'];
const HEX = /^#[0-9a-f]{6}$/i;

/** Valida un diseño recibido (del panel o de la base de datos). Lo que no es válido se toma del estilo base. */
export function normalizeTheme(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const presetId = Object.hasOwn(PRESETS, src.preset) ? src.preset : null;
  const base = PRESETS[presetId || DEFAULT_PRESET];
  const out = { preset: presetId || 'custom' };
  out.headingFont = Object.hasOwn(FONTS, src.headingFont) ? src.headingFont : base.headingFont;
  out.bodyFont = Object.hasOwn(FONTS, src.bodyFont) && FONTS[src.bodyFont].body ? src.bodyFont : base.bodyFont;
  for (const k of COLOR_KEYS) out[k] = typeof src[k] === 'string' && HEX.test(src[k]) ? src[k].toLowerCase() : base[k];
  out.radius = Object.hasOwn(RADII, src.radius) ? src.radius : base.radius;
  out.motion = Object.hasOwn(MOTIONS, src.motion) ? src.motion : base.motion;
  // Si coincide exactamente con un estilo listo, se marca como tal; si no, es personalizado.
  const match = Object.entries(PRESETS).find(([, p]) => ['headingFont', 'bodyFont', ...COLOR_KEYS, 'radius', 'motion'].every((k) => p[k] === out[k]));
  out.preset = match ? match[0] : 'custom';
  return out;
}

export const presetTheme = (id) => normalizeTheme({ ...PRESETS[id], preset: id });

/* ---------- Color y contraste (WCAG 2.x) ---------- */

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
/** Mezcla a → b en proporción t (0 = a, 1 = b). */
export const mix = (a, b, t) => { const x = rgb(a); const y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
export function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
const fmtRatio = (r) => `${(Math.floor(r * 10) / 10).toString().replace('.', ',')}:1`;
export const MIN_TEXT = 4.5; // WCAG AA para texto normal

/** Problemas de legibilidad. errors impiden guardar; warnings son consejos. */
export function checkTheme(theme) {
  const t = normalizeTheme(theme);
  const errors = [];
  const warnings = [];
  const tb = contrast(t.text, t.bg);
  const ts = contrast(t.text, t.surface);
  if (tb < MIN_TEXT) errors.push({ key: 'text', text: `El texto se lee mal sobre el fondo (contraste ${fmtRatio(tb)}; mínimo 4,5:1). Oscurece el texto o aclara el fondo, o al revés.` });
  if (ts < MIN_TEXT) errors.push({ key: 'surface', text: `El texto se lee mal sobre las tarjetas (contraste ${fmtRatio(ts)}; mínimo 4,5:1).` });
  if (contrast(t.accent, t.bg) < 3) warnings.push({ key: 'accent', text: 'El color principal se confunde con el fondo: los botones se verán, pero destacarán poco.' });
  if (contrast(t.surface, t.bg) < 1.04 && t.surface !== t.bg) warnings.push({ key: 'surface', text: 'Las tarjetas y el fondo son casi iguales; se distinguen solo por el borde.' });
  return { errors, warnings };
}

/** Variables CSS derivadas: tonos secundarios, bordes, alérgenos y foco, siempre con contraste suficiente. */
export function themeVars(theme) {
  const t = normalizeTheme(theme);
  const dark = luminance(t.bg) < 0.2;
  // Texto secundario: lo más suave posible sin bajar de 4,5:1 sobre fondo y tarjetas.
  let muted = t.text;
  for (let k = 0.45; k > 0; k -= 0.05) {
    const c = mix(t.text, t.surface, k);
    if (contrast(c, t.surface) >= MIN_TEXT && contrast(c, t.bg) >= MIN_TEXT) { muted = c; break; }
  }
  const accentInk = contrast('#ffffff', t.accent) >= contrast('#000000', t.accent) ? '#ffffff' : '#000000';
  // Alérgenos: siempre con un tono rojizo reconocible, y el texto legible encima.
  let allergenBg = t.surface;
  for (let k = dark ? 0.26 : 0.12; k > 0; k -= 0.02) {
    const c = mix(t.surface, '#d62839', k);
    if (contrast(t.text, c) >= MIN_TEXT) { allergenBg = c; break; }
  }
  const font = (id) => (id === 'system' ? FONTS.system.fallback : `"GIQ ${FONTS[id].name}", ${FONTS[id].fallback}`);
  const m = MOTIONS[t.motion];
  return {
    '--bg': t.bg,
    '--surface': t.surface,
    '--ink': t.text,
    '--muted': muted,
    '--line': mix(t.bg, t.text, dark ? 0.2 : 0.13),
    '--accent': t.accent,
    '--accent-ink': accentInk,
    '--focus': contrast(t.accent, t.bg) >= 3 ? t.accent : t.text,
    '--allergen-bg': allergenBg,
    '--allergen-line': mix(t.surface, '#d62839', dark ? 0.6 : 0.4),
    '--thumb-bg': mix(t.surface, t.text, dark ? 0.1 : 0.07),
    '--shimmer': mix(t.surface, '#ffffff', dark ? 0.12 : 0.6),
    '--viewer-a': mix(t.surface, '#ffffff', dark ? 0.08 : 0.75),
    '--viewer-b': mix(t.surface, t.text, dark ? 0.06 : 0.05),
    '--radius': `${RADII[t.radius].px}px`,
    '--radius-sm': `${Math.round(RADII[t.radius].px * 0.75)}px`,
    '--display': font(t.headingFont),
    '--display-weight': String(FONTS[t.headingFont].weight),
    '--display-spacing': FONTS[t.headingFont].spacing || '-0.01em',
    '--sans': font(t.bodyFont),
    '--m-dur': m.dur,
    '--m-dist': m.dist,
    '--m-scale': String(m.scale),
    '--m-step': m.step,
    '--m-shimmer': m.shimmer,
    '--m-press': String(m.press),
    '--m-spin': String(m.spin),
    'color-scheme': dark ? 'dark' : 'light',
  };
}

/** @font-face de las letras indicadas. base: ruta de la carpeta fonts/ vista desde la hoja de estilos. */
export function fontFaces(ids, base = 'fonts/') {
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (seen.has(id) || !FONTS[id]) continue;
    seen.add(id);
    for (const [file, weight] of FONTS[id].files) {
      out.push(`@font-face{font-family:"GIQ ${FONTS[id].name}";src:url("${base}${file}") format("woff2");font-weight:${weight};font-style:normal;font-display:swap}`);
    }
  }
  return out.join('\n');
}

/** Hoja de estilos completa del diseño (la sirve el servidor como /theme.css). */
export function themeCss(theme, { fontBase = 'fonts/' } = {}) {
  const t = normalizeTheme(theme);
  const vars = Object.entries(themeVars(t)).map(([k, v]) => `  ${k}: ${v};`).join('\n');
  return `/* Gastro IQ · diseño de la carta (${t.preset}). Generado: no editar a mano. */\n${fontFaces([t.headingFont, t.bodyFont], fontBase)}\n:root {\n${vars}\n}\n`;
}
