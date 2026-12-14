// Genera apps/carta-lab/theme.css (diseño por defecto) para la carta estática de GitHub Pages.
// En el servidor, /theme.css se genera con el diseño elegido en el panel.
// Uso: node tools/make-theme-css.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { themeCss, presetTheme, DEFAULT_PRESET } from '../apps/carta-lab/theme.mjs';

const out = fileURLToPath(new URL('../apps/carta-lab/theme.css', import.meta.url));
writeFileSync(out, themeCss(presetTheme(DEFAULT_PRESET)));
console.log('Escrito', out);
