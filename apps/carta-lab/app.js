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
  try { return localStorage.getItem('giq_lang'); } catch { return null; }
}
function storeLang(code) {
  try { localStorage.setItem('giq_lang', code); } catch { /* sin almacenamiento */ }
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
  ZA: 'ZAR', IL: 'ILS', SG: 'SGD', HK: 'HKD', TH: 'THB', ID: 'IDR', MY: 'MYR', PH: 'PHP', IS: 'ISK',
};
function visitorCurrency() {
  for (const l of navigator.languages || [navigator.language]) {
    const region = /[-_]([A-Za-z]{2})$/.exec(l || '')?.[1]?.toUpperCase();
    if (region && REGION_CURRENCY[region]) return REGION_CURRENCY[region];
    if (region) return null; // región de la zona euro u otra sin tipo: solo precio oficial
  }
  return null;
}

let fx = null; // { currency, rate }
async function loadFx(menu) {
  if (!menu.api || menu.showFx === false) return;
  const cur = visitorCurrency();
  if (!cur || cur === (menu.restaurant.currency || 'EUR')) return;
  try {
    const r = await fetch('api/rates').then((x) => x.json());
    if (r.rates?.[cur]) fx = { currency: cur, rate: r.rates[cur] };
  } catch { /* sin tipo de cambio: solo precio oficial */ }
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
  await loadFx(menu);
  return menu;
}

// Modo propietario: si quien abre la carta ha entrado en el panel (cookie de sesión), ve botones para
// editar, ocultar y añadir platos. Quien escanea el QR no tiene sesión y solo ve la carta.
let owner = false;

async function checkOwner() {
  if (!apiAvailable || preview) return false;
  try {
    const s = await fetch('/api/admin/session', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json());
    return s.loggedIn === true;
  } catch {
    return false;
  }
}

const here = () => location.pathname + location.search;
const editUrl = (id) => `/panel/#editar=${encodeURIComponent(id)}&volver=${encodeURIComponent(here())}`;
const scanUrl = (id) => `/panel/#escanear=${encodeURIComponent(id)}&volver=${encodeURIComponent(here())}`;

function ownerBar() {
  return el('div', { class: 'owner-bar', role: 'region', 'aria-label': 'Modo edición' },
    el('span', { text: 'Modo edición · solo tú ves estos botones' }),
    el('div', { class: 'owner-actions' },
      el('a', { class: 'btn btn-sm', href: `/panel/#nuevo&volver=${encodeURIComponent(here())}`, text: '+ Añadir plato' }),
      el('a', { class: 'btn btn-sm ghost-light', href: '/panel/#diseno', text: 'Diseño' }),
      el('a', { class: 'btn btn-sm ghost-light', href: '/panel/', text: 'Panel' }),
    ),
  );
}

async function hideDish(dish, item) {
  const res = await fetch(`/api/admin/dishes/${encodeURIComponent(dish.id)}/published`, {
    method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published: false }),
  });
  if (!res.ok) throw new Error('No se pudo ocultar');
  item.remove();
}

// Medición anónima: solo el tipo de acción, el plato y la mesa. Sin cookies ni datos personales.
// Las visitas del propietario no se cuentan.
function track(type, dishId) {
  if (!apiAvailable || owner || preview) return;
  try {
    fetch('api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, dishId, mesa: table || undefined }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* la medición nunca debe romper la carta */ }
}

function priceFormatter(menu) {
  const locale = T.locale || menu.restaurant.locale || 'es-ES';
  const fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: menu.restaurant.currency || 'EUR' });
  const fxFmt = fx ? new Intl.NumberFormat(locale, { style: 'currency', currency: fx.currency, maximumFractionDigits: fx.rate > 50 ? 0 : 2 }) : null;
  const main = (cents) => fmt.format(cents / 100);
  main.approx = (cents) => (fxFmt ? `≈ ${fxFmt.format((cents / 100) * fx.rate)}` : null);
  return main;
}

function priceNode(price, cents, cls = 'price') {
  const approx = price.approx(cents);
  return el('span', { class: cls }, price(cents), approx ? el('small', { class: 'fx', title: t('approx'), text: ` ${approx}` }) : null);
}

function demoBanner(menu) {
  if (!menu.restaurant.demo) return null;
  return el('div', { class: 'demo-banner', role: 'note', text: t('demo') });
}

/* ---------- Diseño y movimiento ---------- */

// Orden de aparición: cada elemento animado entra un poco después del anterior (máx. 12 escalones).
function anim(node, i = 0) {
  if (!node) return node;
  node.classList.add('anim');
  node.style.setProperty('--i', String(Math.min(i, 12)));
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
  const price = priceFormatter(menu);
  document.title = `${menu.restaurant.name} · Carta`;

  const banner = demoBanner(menu);
  if (banner) document.body.prepend(banner);
  if (owner) document.body.prepend(ownerBar());

  root.replaceChildren();
  root.append(anim(el('header', { class: 'hero' },
    menu.restaurant.logo ? el('img', { class: 'logo', src: menu.restaurant.logo, alt: '' }) : null,
    el('div', { class: 'hero-top' }, el('h1', { text: menu.restaurant.name }), languageSwitcher(menu)),
    el('p', { text: menu.restaurant.tagline }),
    table ? el('span', { class: 'table-tag', text: t('table', { n: table }) }) : null,
  ), 0));

  const chips = anim(el('nav', { class: 'chips', 'aria-label': t('categories') }), 1);
  const sections = el('div');
  let active = 'all';

  const categories = [{ id: 'all', name: t('all') }, ...menu.categories];
  const buttons = categories.map((cat) => {
    const b = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(cat.id === active), text: cat.name });
    b.addEventListener('click', () => {
      active = cat.id;
      buttons.forEach((x, i) => x.setAttribute('aria-pressed', String(categories[i].id === active)));
      draw();
    });
    return b;
  });
  chips.append(...buttons);

  function card(dish, i) {
    const thumb = thumbNode(dish);
    const item = anim(el('li', {},
      el('a', { class: 'card', href: withTable(`plato.html?id=${encodeURIComponent(dish.id)}`) },
        el('div', {},
          el('h3', { text: dish.name }),
          el('p', { class: 'desc', text: dish.description }),
          el('div', { class: 'meta' },
            priceNode(price, dish.priceCents),
            dish.model ? el('span', { class: 'badge-3d', text: t('badge3d') }) : null,
          ),
        ),
        thumb,
      ),
      owner ? el('div', { class: 'owner-row' },
        el('a', { class: 'btn btn-sm', href: editUrl(dish.id), text: 'Editar' }),
        el('a', { class: 'btn btn-sm ghost', href: scanUrl(dish.id), text: 'Escanear 3D' }),
        el('button', {
          class: 'btn btn-sm ghost', type: 'button', text: 'Ocultar',
          onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try { await hideDish(dish, item); } catch { btn.disabled = false; btn.textContent = 'Reintentar'; }
          },
        })) : null,
    ), i);
    return item;
  }

  function draw() {
    sections.replaceChildren();
    const visible = menu.categories.filter((c) => active === 'all' || c.id === active);
    let order = 2; // después de la cabecera y las categorías
    for (const cat of visible) {
      const dishes = menu.dishes.filter((d) => d.category === cat.id);
      if (!dishes.length) continue;
      sections.append(
        anim(el('h2', { class: 'section-title', text: cat.name }), order++),
        el('ul', { class: 'list' }, dishes.map((d) => card(d, order++))),
      );
    }
    if (!sections.children.length) sections.append(el('p', { class: 'empty', text: t('empty') }));
  }

  root.append(chips, sections);
  draw();
  track('menu_open');
}

/* ---------- Página: ficha del plato ---------- */

function renderDish(menu, root) {
  const price = priceFormatter(menu);
  const dish = menu.dishes.find((d) => d.id === params.get('id'));

  if (owner) document.body.prepend(ownerBar());
  root.replaceChildren();
  root.append(el('div', { class: 'topbar' },
    el('a', { class: 'back', href: withTable('index.html'), text: t('back') }),
    owner && params.get('id') ? el('a', { class: 'btn btn-sm', href: editUrl(params.get('id')), text: 'Editar este plato' }) : null,
    languageSwitcher(menu),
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

  const box = el('div', { class: 'viewer-box' });
  const note = el('p', { class: 'ar-note', hidden: true });

  if (dish.model) {
    if (dish.modelStatus === 'provisional') {
      box.append(el('span', { class: 'provisional', text: t('provisional') }));
    } else if (dish.modelStatus === 'ia') {
      box.append(el('span', { class: 'provisional', text: t('aiModel') }));
    }
    const viewer = el('model-viewer', {
      src: dish.model,
      poster: dish.poster,
      alt: t('model3dOf', { name: dish.name }),
      ar: true,
      // Android: primero el visor nativo de Google (Scene Viewer), el más fiable para colocar en la
      // mesa; WebXR solo si no está. iPhone: Quick Look.
      'ar-modes': 'scene-viewer webxr quick-look',
      'ar-scale': 'fixed',           // tamaño real: el modelo está en metros
      'ar-placement': 'floor',       // sobre una superficie horizontal (la mesa)
      'camera-controls': true,
      'touch-action': 'pan-y',
      'interaction-prompt': 'auto',
      'shadow-intensity': '1',
      'environment-image': 'neutral',
      'camera-orbit': '30deg 62deg auto',
      // La parte de abajo no se escanea: no se deja girar por debajo del plato.
      'min-camera-orbit': 'auto 5deg auto',
      'max-camera-orbit': 'auto 82deg auto',
      'disable-pan': true,
      loading: 'eager',
    });
    const arButton = el('button', { class: 'btn ar-btn', slot: 'ar-button', type: 'button', text: t('viewOnTable') });
    viewer.append(arButton);

    viewer.addEventListener('camera-change', (e) => {
      if (e.detail?.source === 'user-interaction') { clearTimeout(viewer._spinTimer); viewer.removeAttribute('auto-rotate'); }
    });
    viewer.addEventListener('load', () => {
      spinModel(viewer); // gira cuando ya se ve, no mientras carga
      if (!viewer.canActivateAR) {
        note.textContent = t('noAR');
        note.hidden = false;
      }
    });
    arButton.addEventListener('click', () => track('ar_click', dish.id));
    viewer.addEventListener('ar-status', (e) => {
      if (e.detail.status === 'session-started') track('ar_session', dish.id);
      if (e.detail.status === 'failed') {
        track('model_error', dish.id);
        note.textContent = t('arFailed');
        note.hidden = false;
      }
    });
    viewer.addEventListener('error', () => {
      // Degradación: si el 3D no carga, se muestra la foto. La carta nunca deja de funcionar.
      viewer.remove();
      arButton.remove();
      track('model_error', dish.id);
      if (dish.poster) box.append(el('img', { class: 'fallback', src: dish.poster, alt: dish.name }));
      note.textContent = t('modelFailed');
      note.hidden = false;
    });
    box.append(viewer);
  } else if (dish.poster) {
    box.append(el('img', { class: 'fallback', src: dish.poster, alt: dish.name }));
  }

  const names = menu.allergenNames || {};
  const facts = el('dl', { class: 'facts' },
    el('div', { class: 'fact' }, el('dt', { text: t('portion') }), el('dd', { text: dish.portion || '—' })),
    el('div', { class: 'fact' }, el('dt', { text: t('size') }),
      el('dd', { text: dish.sizeLabel || '—' })),
  );

  // append() nativo escribe «null»: se filtran los bloques vacíos.
  root.append(...[
    anim(box, 0),
    note,
    anim(el('div', { class: 'dish-head' },
      el('h1', { text: dish.name }),
      priceNode(price, dish.priceCents),
    ), 1),
    anim(el('p', { class: 'dish-desc', text: dish.description }), 2),
    dish.autoTranslated ? el('p', { class: 'small', text: t('autoTranslated') }) : null,
    anim(facts, 3),
    anim(el('section', { class: 'block' },
      el('h2', { text: t('allergens') }),
      dish.allergens?.length
        ? el('ul', { class: 'tags allergens' }, dish.allergens.map((a) => el('li', { text: names[a] || a })))
        : el('p', { class: 'small', text: t('noAllergens') }),
      el('p', { class: 'small', text: t('allergenNote') }),
    ), 4),
    dish.ingredients?.length
      ? anim(el('section', { class: 'block' },
          el('h2', { text: t('ingredients') }),
          el('ul', { class: 'tags' }, dish.ingredients.map((i) => el('li', { text: i }))),
        ), 5)
      : null,
  ].filter(Boolean));
}

/* ---------- Arranque ---------- */

const root = document.getElementById('app');
syncThemeColor();
skeleton(root);
loadMenu()
  .then(async (menu) => {
    owner = await checkOwner();
    (document.body.dataset.page === 'dish' ? renderDish : renderMenu)(menu, root);
  })
  .catch((err) => {
    console.error(err);
    root.replaceChildren(el('p', { class: 'error', text: t('loadError') }));
  });
