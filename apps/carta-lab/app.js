import { montarVisor, modeloInicial } from './visor.js';
// Gastro IQ · Carta de laboratorio (Fase 0)
// Sin dependencias ni build: lee menu.json (estático o desde el servidor) y pinta la carta o la ficha.
// Todo el texto se inserta con textContent (nunca innerHTML) para evitar XSS.

const params = new URLSearchParams(location.search);
const table = params.get('mesa');
// Vista previa dentro del panel (Diseño): sin modo edición ni medición, y aplica el diseño que envía el panel.
const preview = params.get('vista') === '1' && window.parent !== window;

/* ---------- Idioma y moneda ---------- */
// Idioma: el elegido en la carta (?lang= o guardado) o, si no, el del móvil del visitante.
// Moneda: el precio oficial es el del restaurante; si el visitante usa otra moneda, se añade un aproximado.
let dict = null;      // i18n.json
let lang = 'es';
let T = {};           // textos del idioma actual
const t = (key, vars = {}) => String(T[key] ?? dict?.languages?.es?.[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

function storedLang() {
  try { return localStorage.getItem('giq_lang' + (location.pathname.match(/^\/r\/[^/]+/)?.[0] || '')); } catch { return null; }
}
function storeLang(code) {
  try { localStorage.setItem('giq_lang' + (location.pathname.match(/^\/r\/[^/]+/)?.[0] || ''), code); } catch { /* sin almacenamiento */ }
}

function pickLang(available) {
  const codes = available.map((l) => l.code);
  const wanted = [params.get('lang'), storedLang(), ...(navigator.languages || [navigator.language])].filter(Boolean);
  for (const w of wanted) {
    const code = String(w).toLowerCase().slice(0, 2);
    if (codes.includes(code)) return code;
  }
  return codes[0] || 'es';
}

// Moneda habitual según la región del idioma del navegador (es-MX → MXN, en-US → USD…).
const REGION_CURRENCY = {
  US: 'USD', GB: 'GBP', CH: 'CHF', MX: 'MXN', BR: 'BRL', JP: 'JPY', CN: 'CNY', KR: 'KRW', IN: 'INR', CA: 'CAD',
  AU: 'AUD', NZ: 'NZD', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', RO: 'RON', TR: 'TRY',
  ZA: 'ZAR', IL: 'ILS', SG: 'SGD', HK: 'HKD', TH: 'THB', ID: 'IDR', MY: 'MYR', PH: 'PHP', IS: 'ISK', PE: 'PEN',
};
for (const c of 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' ')) REGION_CURRENCY[c] = 'EUR';
function visitorCurrency() {
  for (const l of navigator.languages || [navigator.language]) {
    const region = /[-_]([A-Za-z]{2})$/.exec(l || '')?.[1]?.toUpperCase();
    if (region && REGION_CURRENCY[region]) return REGION_CURRENCY[region];
    if (region) return null; // región sin tipo: solo precio oficial
  }
  return null;
}

// Quien mira la carta puede elegir soles o euros: el elegido se ve primero y el oficial, al lado.
const CURRENCY_SIGN = { PEN: 'S/', EUR: '€', USD: 'US$' };
const CURRENCY_LABEL = { PEN: 'S/ Soles', EUR: '€ Euros', USD: 'US$' };
const CURRENCY_NAME = { PEN: 'soles (S/)', EUR: 'euros (€)', USD: 'US$' };
const currencyKey = () => 'giq_moneda' + (location.pathname.match(/^\/r\/[^/]+/)?.[0] || '');
let rates = null;        // { EUR: 1, PEN: 3.73, … }: cuánto vale un euro en cada moneda
let chosen = null;       // moneda elegida en la carta (?moneda= o guardada)
let fx = null;           // { currency, rate, first }: conversión que se enseña; first = elegida a mano
const official = (menu) => menu.restaurant.currency || 'EUR';

function currencyOptions(menu) {
  const base = official(menu);
  return [...new Set([base, 'PEN', 'EUR', visitorCurrency()])].filter((c) => c && (c === base || (rates?.[base] && rates[c])));
}

function applyCurrency(menu) {
  const base = official(menu); const options = currencyOptions(menu);
  if (!options.includes(chosen)) chosen = null;
  const cur = chosen || visitorCurrency();
  fx = cur && cur !== base && options.includes(cur) ? { currency: cur, rate: rates[cur] / rates[base], first: Boolean(chosen) } : null;
}

async function loadFx(menu) {
  if (!menu.api || menu.showFx === false) return;
  try { chosen = params.get('moneda')?.toUpperCase() || localStorage.getItem(currencyKey()); } catch { /* sin almacenamiento */ }
  try {
    rates = (await fetch('api/rates?v=2', { // el número evita la copia sin el sol que guardaba la 0.20
      signal: AbortSignal.timeout(12_000) }).then((x) => x.json())).rates;
  } catch { /* sin tipo de cambio: solo precio oficial */ }
  applyCurrency(menu);
}

/** Selector de soles o euros. Sin tipo de cambio no hay nada que elegir y no aparece. */
function currencySwitcher(menu) {
  const options = currencyOptions(menu);
  if (menu.showFx === false || options.length < 2) return null;
  const select = el('select', { class: 'lang-select currency-select', 'aria-label': t('currency') },
    options.map((c) => el('option', { value: c, selected: c === (chosen || official(menu)), text: CURRENCY_LABEL[c] || c })));
  select.addEventListener('change', () => {
    chosen = select.value;
    try { localStorage.setItem(currencyKey(), chosen); } catch { /* sin almacenamiento */ }
    if (params.has('moneda')) {
      const u = new URL(location.href); u.searchParams.delete('moneda'); params.delete('moneda'); history.replaceState(history.state, '', u);
    }
    applyCurrency(menu);
    refreshPrices(menu);
  });
  return select;
}

/** Cambia los precios ya pintados, sin recargar la carta ni perder el sitio. */
function refreshPrices(menu) {
  for (const node of document.querySelectorAll('.price')) node.replaceWith(priceNode(menu, Number(node.dataset.cents)));
  const place = document.querySelector('.pickers');
  if (place && !place.querySelector('.currency-select')) place.append(...[currencySwitcher(menu)].filter(Boolean));
  document.querySelector('.fx-note')?.replaceWith(fxNote(menu));
}

/** Con una moneda elegida que no es la del restaurante, se dice cuál es el precio que vale. */
function fxNote(menu) {
  return el('p', { class: 'fx-note small', role: 'status', hidden: !fx?.first, text: fx?.first ? t('fxNote', { currency: CURRENCY_NAME[official(menu)] || official(menu) }) : '' });
}

async function loadDict() {
  try { dict = await fetch('i18n.json').then((r) => r.json()); } catch { dict = { languages: { es: {} } }; }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function withTable(url) {
  const u = new URL(url, location.href);
  if (table) u.searchParams.set('mesa', table);
  if (lang && lang !== 'es') u.searchParams.set('lang', lang);
  if (preview) u.searchParams.set('vista', '1');
  return u.pathname.split('/').pop() + u.search;
}

function languageSwitcher(menu) {
  if (!menu.languages || menu.languages.length < 2) return null;
  const select = el('select', { class: 'lang-select', 'aria-label': t('language') },
    menu.languages.map((l) => el('option', { value: l.code, selected: l.code === lang, text: `${l.code.toUpperCase()} · ${l.name}` })));
  select.addEventListener('change', () => {
    storeLang(select.value);
    const u = new URL(location.href);
    u.searchParams.set('lang', select.value);
    location.href = u.toString();
  });
  return select;
}

const pickers = (menu) => el('div', { class: 'pickers' }, languageSwitcher(menu), currencySwitcher(menu));

// En el servidor de Gastro IQ, menu.json sale de la base de datos y lleva "api": true.
// En GitHub Pages es el archivo estático de demostración.
let apiAvailable = false;

async function loadMenu() {
  await loadDict();
  const static0 = Object.entries(dict.languages || {}).map(([code, l]) => ({ code, name: l.langName }));
  const guess = pickLang(static0);
  const res = await fetch(`menu.json?lang=${encodeURIComponent(guess)}`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`menu.json: ${res.status}`);
  let menu = await res.json();
  apiAvailable = menu.api === true;
  // Servidor: solo los idiomas que el restaurante ha activado. Carta estática: solo español.
  const available = menu.languages || [{ code: 'es', name: 'Español' }];
  lang = pickLang(available);
  if (apiAvailable && menu.lang !== lang) {
    menu = await fetch(`menu.json?lang=${encodeURIComponent(lang)}`, { cache: 'no-cache' }).then((r) => r.json());
  }
  if (!apiAvailable) lang = 'es';
  T = dict.languages?.[lang] || {};
  document.documentElement.lang = lang;
  if (document.body.dataset.page === 'dish') {
    const dish = menu.dishes.find(d => d.id === params.get('id'));
    if (dish?.poster) document.head.append(el('link', { rel: 'preload', as: 'image', href: dish.poster }));
    if (dish?.model) document.head.append(el('link', { rel: 'preload', as: 'fetch', crossorigin: 'anonymous', href: modeloInicial(dish) }));
  }
  return menu;
}

// Modo propietario: si quien abre la carta ha entrado en el panel (cookie de sesión), ve botones para
// editar, ocultar y añadir platos. Quien escanea el QR no tiene sesión y solo ve la carta.
let owner = false;

let canDesign = false;
async function checkOwner() {
  if (!apiAvailable || preview) return false;
  try {
    const s = await fetch('api/admin/session', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json());
    canDesign = !location.pathname.startsWith('/r/') || s.user?.isOwner;
    return s.loggedIn === true;
  } catch {
    return false;
  }
}

const here = () => location.pathname + location.search;
const editUrl = (id) => `panel/#editar=${encodeURIComponent(id)}&volver=${encodeURIComponent(here())}`;
const scanUrl = (id) => `panel/#escanear=${encodeURIComponent(id)}&volver=${encodeURIComponent(here())}`;

function ownerBar() {
  return el('div', { class: 'owner-bar', role: 'region', 'aria-label': 'Modo edición' },
    el('span', { text: 'Modo edición · solo tú ves estos botones' }),
    el('div', { class: 'owner-actions' },
      el('a', { class: 'btn btn-sm', href: `panel/#nuevo&volver=${encodeURIComponent(here())}`, text: '+ Añadir plato' }),
      canDesign ? el('a', { class: 'btn btn-sm ghost-light', href: 'panel/#diseno', text: 'Diseño' }) : null,
      el('a', { class: 'btn btn-sm ghost-light', href: 'panel/', text: 'Panel' }),
    ),
  );
}

/** Con sesión, la carta trae también los platos ocultos. El cliente nunca los recibe: vienen del panel. */
async function loadHidden(menu) {
  menu.hidden = [];
  try {
    const res = await fetch('api/admin/dishes', { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) return;
    const { dishes } = await res.json();
    menu.hidden = dishes.filter((d) => !d.published);
    const order = new Map(dishes.map((d, i) => [d.id, i]));
    for (const d of [...menu.dishes, ...menu.hidden]) d.order = order.get(d.id) ?? 1e6;
  } catch { /* sin conexión: la carta funciona igual */ }
}

/** Oculta o muestra un plato y lo cambia de lista. */
async function publish(menu, dish, published) {
  const res = await fetch(`api/admin/dishes/${encodeURIComponent(dish.id)}/published`, {
    method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published }),
  }).catch(() => null);
  if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error || 'No se pudo guardar. Revisa la conexión e inténtalo de nuevo.');
  const [from, to] = published ? ['hidden', 'dishes'] : ['dishes', 'hidden'];
  menu[from] = menu[from].filter((d) => d.id !== dish.id);
  menu[to] = [...menu[to], dish].sort((x, y) => x.order - y.order);
  if (published && !menu.categories.some((c) => c.id === dish.category)) menu.categories.push({ id: dish.category, name: dish.categoryName || dish.category });
}

// Medición anónima: solo el tipo de acción, el plato y la mesa. Sin cookies ni datos personales.
// Las visitas del propietario no se cuentan.
function track(type, dishId) {
  if (!apiAvailable || owner || preview) return;
  try {
    const qr=type==='menu_open' && params.get('qr')==='1';
    if(qr){
      params.delete('qr');
      const url=new URL(location.href);
      url.searchParams.delete('qr');
      history.replaceState(history.state,'',url);
    }
    fetch('api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, dishId, qr, mesa: table || undefined }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* la medición nunca debe romper la carta */ }
}

function priceNode(menu, cents) {
  const locale = (lang === 'es' && menu.restaurant.locale) || T.locale || 'es-ES';
  // El sol se escribe como en Perú (S/ 13.50) en cualquier idioma.
  const write = (currency, value, digits) => new Intl.NumberFormat(currency === 'PEN' ? 'es-PE' : locale, { style: 'currency', currency, ...(digits === 0 && { minimumFractionDigits: 0, maximumFractionDigits: 0 }) })
    .formatToParts(value).map((x) => (x.type === 'currency' ? CURRENCY_SIGN[currency] || x.value : x.value)).join('');
  const main = write(official(menu), cents / 100);
  const approx = fx && `≈ ${write(fx.currency, (cents / 100) * fx.rate, fx.rate > 50 ? 0 : undefined)}`;
  const [first, second] = fx?.first ? [approx, main] : [main, approx];
  return el('span', { class: 'price', 'data-cents': cents }, first, second ? el('small', { class: 'fx', title: fx.first ? null : t('approx'), text: ` ${second}` }) : null);
}

function demoBanner(menu) {
  if (!menu.restaurant.demo) return null;
  return el('div', { class: 'demo-banner', role: 'note', text: t('demo') });
}

/** Nota de precios (IGV, recargo al consumo) y enlace de privacidad, en todas las páginas. */
function footer(menu) {
  const note = menu.restaurant.priceNote;
  if (!note && !menu.privacy) return null;
  return el('footer', { class: 'menu-foot' }, note ? el('p', { text: note }) : null,
    menu.privacy ? el('a', { href: '/privacidad.html', text: t('privacy') }) : null);
}

/* ---------- Diseño y movimiento ---------- */

// Orden de aparición: cada elemento animado entra un poco después del anterior (máx. 12 escalones).
function anim(node, i = 0) {
  if (!node) return node;
  node.classList.add('anim');
  node.style.setProperty('--i', String(Math.min(i, 5)));
  return node;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function syncThemeColor() {
  const bg = cssVar('--bg');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && bg) meta.setAttribute('content', bg);
}

function replayAnimations() {
  for (const node of document.querySelectorAll('.anim')) {
    node.style.animation = 'none';
    void node.offsetWidth; // fuerza a reiniciar la animación
    node.style.animation = '';
  }
  const viewer = document.querySelector('model-viewer');
  if (viewer) spinModel(viewer);
}

// El modelo 3D gira un poco al aparecer (según el movimiento elegido) y se para al tocarlo.
function spinModel(viewer) {
  const ms = Number(cssVar('--m-spin')) || 0;
  clearTimeout(viewer._spinTimer);
  if (!ms || reducedMotion()) { viewer.removeAttribute('auto-rotate'); return; }
  viewer.setAttribute('rotation-per-second', '40deg');
  viewer.setAttribute('auto-rotate-delay', '0');
  viewer.setAttribute('auto-rotate', '');
  viewer._spinTimer = setTimeout(() => viewer.removeAttribute('auto-rotate'), ms);
}

// Vista previa: el panel envía el diseño sin guardar y la carta lo aplica al momento.
if (preview) {
  window.addEventListener('message', async (e) => {
    if (e.origin !== location.origin || e.data?.type !== 'giq-theme') return;
    const { themeCss } = await import('./theme.mjs');
    let style = document.getElementById('giq-preview');
    if (!style) style = document.head.appendChild(el('style', { id: 'giq-preview' }));
    style.textContent = themeCss(e.data.theme);
    syncThemeColor();
    if (e.data.replay) replayAnimations();
  });
}

function skeleton(root) {
  const dish = document.body.dataset.page === 'dish';
  root.replaceChildren(...(dish
    ? [el('div', { class: 'skel skel-line', style: 'margin-top:20px' }), el('div', { class: 'skel skel-viewer' }), el('div', { class: 'skel skel-title' })]
    : [el('div', { class: 'skel skel-title' }), el('div', { class: 'skel skel-line' }), ...[0, 1, 2].map(() => el('div', { class: 'skel skel-card' }))]));
}

function thumbNode(dish) {
  const thumb = el('div', { class: 'thumb', role: 'img', 'aria-label': dish.name });
  if (!dish.poster) return thumb;
  const img = el('img', { src: dish.poster, alt: '', loading: 'lazy', decoding: 'async' });
  thumb.classList.add('loading');
  const done = () => { thumb.classList.remove('loading'); img.classList.add('loaded'); };
  img.addEventListener('load', done);
  img.addEventListener('error', () => { thumb.classList.remove('loading'); img.remove(); });
  if (img.complete && img.naturalWidth) done();
  thumb.append(img);
  return thumb;
}

/* ---------- Página: carta ---------- */

function renderMenu(menu, root) {
  document.title = `${menu.restaurant.name} · Carta`;
  root.classList.add('menu-gallery');

  const banner = demoBanner(menu);
  if (banner) document.body.prepend(banner);
  if (owner) document.body.prepend(ownerBar());

  root.replaceChildren();
  root.append(anim(el('header', { class: 'hero' },
    menu.restaurant.logo ? el('img', { class: 'logo', src: menu.restaurant.logo, alt: '' }) : null,
    el('div', { class: 'hero-top' }, el('h1', { text: menu.restaurant.name }), pickers(menu)),
    el('p', { text: menu.restaurant.tagline }),
    fxNote(menu),
    table ? el('span', { class: 'table-tag', text: t('table', { n: table }) }) : null,
  ), 0));

  const chips = anim(el('nav', { class: 'chips', 'aria-label': t('categories') }), 1);
  const sections = el('div');
  let active = 'all';

  function drawChips() {
    const used = menu.categories.filter((c) => menu.dishes.some((d) => d.category === c.id));
    if (active !== 'all' && !used.some((c) => c.id === active)) active = 'all';
    chips.replaceChildren(...[{ id: 'all', name: t('all') }, ...used].map((cat) => el('button', {
      class: 'chip', type: 'button', 'data-id': cat.id, 'aria-pressed': String(cat.id === active), text: cat.name,
      onclick: () => {
        active = cat.id;
        for (const b of chips.children) b.setAttribute('aria-pressed', String(b.dataset.id === active));
        draw();
      },
    })));
  }

  /** «Ocultar» o «Mostrar»: al terminar, el plato pasa a la otra lista sin recargar. */
  function toggle(dish, hidden) {
    const msg = el('p', { class: 'owner-msg', role: 'alert', hidden: true });
    const btn = el('button', { class: `btn btn-sm${hidden ? '' : ' ghost'}`, type: 'button', text: hidden ? 'Mostrar' : 'Ocultar', onclick: async () => {
      btn.disabled = true; msg.hidden = true;
      try { await publish(menu, dish, hidden); drawChips(); draw(); } catch (err) { btn.disabled = false; msg.textContent = err.message; msg.hidden = false; }
    } });
    return [btn, msg];
  }

  function card(dish, i, hidden = false) {
    const thumb = thumbNode(dish);
    if(dish.poster && i<=5)thumb.querySelector('img').loading='eager';
    return anim(el('li', { class: hidden ? 'is-hidden' : null },
      el('a', { class: 'card', href: withTable(`plato.html?id=${encodeURIComponent(dish.id)}`) },
        el('div', {},
          el('h3', { text: dish.name }),
          el('p', { class: 'desc', text: dish.description }),
          el('div', { class: 'meta' },
            priceNode(menu, dish.priceCents),
            dish.model ? el('span', { class: 'badge-3d', text: t('badge3d') }) : null,
          ),
        ),
        thumb,
      ),
      owner ? el('div', { class: 'owner-row' },
        el('a', { class: 'btn btn-sm', href: editUrl(dish.id), text: 'Editar' }),
        el('a', { class: 'btn btn-sm ghost', href: scanUrl(dish.id), text: 'Escanear 3D' }),
        toggle(dish, hidden)) : null,
    ), i);
  }

  function draw() {
    sections.replaceChildren();
    const visible = menu.categories.filter((c) => active === 'all' || c.id === active);
    let order = 2; // después de la cabecera y las categorías
    for (const cat of visible) {
      const dishes = menu.dishes.filter((d) => d.category === cat.id);
      if (!dishes.length) continue;
      sections.append(
        anim(el('h2', { class: 'section-title' }, cat.name,
          el('span',{class:'dish-count',text:String(dishes.length),'aria-hidden':'true'})), order++),
        el('ul', { class: 'list' }, dishes.map((d) => card(d, order++))),
      );
    }
    const hidden = (menu.hidden || []).filter((d) => active === 'all' || d.category === active);
    if (hidden.length) {
      sections.append(
        el('h2', { class: 'section-title' }, 'Ocultos', el('span', { class: 'dish-count', text: String(hidden.length), 'aria-hidden': 'true' })),
        el('p', { class: 'small', text: 'Tus clientes no ven estos platos. Pulsa «Mostrar» para ponerlos en la carta.' }),
        el('ul', { class: 'list' }, hidden.map((d) => card(d, 6, true))));
    }
    if (!sections.children.length) sections.append(el('p', { class: 'empty', text: t('empty') }));
  }

  root.append(...[chips, sections, footer(menu)].filter(Boolean));
  drawChips();
  draw();
  track('menu_open');
}

/* ---------- Página: ficha del plato ---------- */

function renderDish(menu, root) {
  const hidden = menu.hidden?.find((d) => d.id === params.get('id'));
  const dish = hidden || menu.dishes.find((d) => d.id === params.get('id'));

  if (owner) document.body.prepend(ownerBar());
  root.replaceChildren();
  root.append(el('div', { class: 'topbar' },
    el('a', { class: 'back', href: withTable('index.html'), text: t('back') }),
    owner && params.get('id') ? el('a', { class: 'btn btn-sm', href: editUrl(params.get('id')), text: 'Editar' }) : null,
    pickers(menu),
    table ? el('span', { class: 'table-tag', text: t('table', { n: table }) }) : null,
  ));

  if (!dish) {
    root.append(el('p', { class: 'error', text: t('notFound') }));
    return;
  }

  document.title = `${dish.name} · ${menu.restaurant.name}`;
  track('dish_view', dish.id);
  const banner = demoBanner(menu);
  if (banner) document.body.prepend(banner);
  if (hidden) {
    const text = el('span', { text: 'Plato oculto: solo lo ves tú.' });
    const note = el('div', { class: 'hidden-note', role: 'status' }, text, el('button', { class: 'btn btn-sm', type: 'button', text: 'Mostrar en la carta', onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { await publish(menu, dish, true); btn.remove(); text.textContent = 'Ya se ve en la carta.'; } catch (err) { btn.disabled = false; text.textContent = err.message; }
    } }));
    root.append(note);
  }

  const box = el('div', { class: 'viewer-box' });
  const note = el('p', { class: 'ar-note', hidden: true });

  if (dish.model) {
    if (dish.modelStatus === 'provisional') {
      box.append(el('span', { class: 'provisional', text: t('provisional') }));
    } else if (dish.modelStatus === 'ia') {
      box.append(el('span', { class: 'provisional', text: t('aiModel') }));
    }
    montarVisor({ box, dish, note, el, t, track, spinModel });
  } else if (dish.poster) {
    box.append(el('img', { class: 'fallback', src: dish.poster, alt: dish.name }));
  }

  const names = menu.allergenNames || {};
  const facts = el('dl', { class: 'facts' },
    dish.portion ? el('div', { class: 'fact' }, el('dt', { text: t('portion') }), el('dd', { text: dish.portion })) : null,
    el('div', { class: 'fact' }, el('dt', { text: t('size') }),
      el('dd', { text: dish.sizeLabel || '—' })),
  );

  // append() nativo escribe «null»: se filtran los bloques vacíos.
  root.append(...[
    anim(box, 0),
    note,
    anim(el('div', { class: 'dish-head' },
      el('h1', { text: dish.name }),
      priceNode(menu, dish.priceCents),
      fxNote(menu),
    ), 1),
    anim(el('p', { class: 'dish-desc', text: dish.description }), 2),
    dish.autoTranslated ? el('p', { class: 'small', text: t('autoTranslated') }) : null,
    anim(facts, 3),
    anim(el('section', { class: 'block' },
      el('h2', { text: t('allergens') }),
      dish.allergens?.length
        ? el('ul', { class: 'tags allergens' }, dish.allergens.map((a) => el('li', { text: names[a] || a })))
        : dish.allergensKnown === false
          ? el('p', { class: 'allergen-warn', text: t('allergensUnknown') })
          : el('p', { class: 'small', text: t('noAllergens') }),
      el('p', { class: 'small', text: t('allergenNote') }),
    ), 4),
    dish.ingredients?.length
      ? anim(el('section', { class: 'block' },
          el('h2', { text: t('ingredients') }),
          el('ul', { class: 'tags' }, dish.ingredients.map((i) => el('li', { text: i }))),
        ), 5)
      : null,
    footer(menu),
  ].filter(Boolean));
}

/* ---------- Arranque ---------- */

const root = document.getElementById('app');
syncThemeColor();
skeleton(root);
loadMenu()
  .then(async (menu) => {
    const money = loadFx(menu);
    owner = await checkOwner();
    if (owner) await loadHidden(menu);
    // El cambio de moneda no retrasa la carta: si tarda, los precios se completan después.
    const onTime = await Promise.race([money.then(() => true), new Promise((ok) => { setTimeout(ok, 300, false); })]);
    (document.body.dataset.page === 'dish' ? renderDish : renderMenu)(menu, root);
    if (!onTime) money.then(() => refreshPrices(menu));
  })
  .catch((err) => {
    console.error(err);
    root.replaceChildren(el('p', { class: 'error', text: t('loadError') }));
  });
