// Gastro IQ · Carta de laboratorio (Fase 0)
// Sin dependencias ni build: lee menu.json (estático o desde el servidor) y pinta la carta o la ficha.
// Todo el texto se inserta con textContent (nunca innerHTML) para evitar XSS.

const params = new URLSearchParams(location.search);
const table = params.get('mesa');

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
  if (!table) return url;
  const u = new URL(url, location.href);
  u.searchParams.set('mesa', table);
  return u.pathname.split('/').pop() + u.search;
}

// En el servidor de Gastro IQ, menu.json sale de la base de datos y lleva "api": true.
// En GitHub Pages es el archivo estático de demostración.
let apiAvailable = false;

async function loadMenu() {
  const res = await fetch('menu.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`menu.json: ${res.status}`);
  const menu = await res.json();
  apiAvailable = menu.api === true;
  return menu;
}

// Modo propietario: si quien abre la carta ha entrado en el panel (cookie de sesión), ve botones para
// editar, ocultar y añadir platos. Quien escanea el QR no tiene sesión y solo ve la carta.
let owner = false;

async function checkOwner() {
  if (!apiAvailable) return false;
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
  if (!apiAvailable || owner) return;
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
  const fmt = new Intl.NumberFormat(menu.restaurant.locale || 'es-ES', {
    style: 'currency', currency: menu.restaurant.currency || 'EUR',
  });
  return (cents) => fmt.format(cents / 100);
}

function demoBanner(menu) {
  if (!menu.restaurant.demo) return null;
  return el('div', { class: 'demo-banner', role: 'note',
    text: 'Carta de demostración: platos, precios y alérgenos son datos de ejemplo.' });
}

/* ---------- Página: carta ---------- */

function renderMenu(menu, root) {
  const price = priceFormatter(menu);
  document.title = `${menu.restaurant.name} · Carta`;

  const banner = demoBanner(menu);
  if (banner) document.body.prepend(banner);
  if (owner) document.body.prepend(ownerBar());

  root.append(el('header', { class: 'hero' },
    el('h1', { text: menu.restaurant.name }),
    el('p', { text: menu.restaurant.tagline }),
    table ? el('span', { class: 'table-tag', text: `Mesa ${table}` }) : null,
  ));

  const chips = el('nav', { class: 'chips', 'aria-label': 'Categorías' });
  const sections = el('div');
  let active = 'all';

  const categories = [{ id: 'all', name: 'Todo' }, ...menu.categories];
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

  function card(dish) {
    const thumb = el('div', { class: 'thumb', role: 'img', 'aria-label': dish.name });
    if (dish.poster) thumb.style.backgroundImage = `url("${encodeURI(dish.poster)}")`;
    const item = el('li', {},
      el('a', { class: 'card', href: withTable(`plato.html?id=${encodeURIComponent(dish.id)}`) },
        el('div', {},
          el('h3', { text: dish.name }),
          el('p', { class: 'desc', text: dish.description }),
          el('div', { class: 'meta' },
            el('span', { class: 'price', text: price(dish.priceCents) }),
            dish.model ? el('span', { class: 'badge-3d', text: '3D · AR' }) : null,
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
    );
    return item;
  }

  function draw() {
    sections.replaceChildren();
    const visible = menu.categories.filter((c) => active === 'all' || c.id === active);
    for (const cat of visible) {
      const dishes = menu.dishes.filter((d) => d.category === cat.id);
      if (!dishes.length) continue;
      sections.append(
        el('h2', { class: 'section-title', text: cat.name }),
        el('ul', { class: 'list' }, dishes.map(card)),
      );
    }
    if (!sections.children.length) sections.append(el('p', { class: 'empty', text: 'No hay platos en esta categoría.' }));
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
  root.append(el('div', { class: 'topbar' },
    el('a', { class: 'back', href: withTable('index.html'), text: '← Carta' }),
    owner && params.get('id') ? el('a', { class: 'btn btn-sm', href: editUrl(params.get('id')), text: 'Editar este plato' }) : null,
    table ? el('span', { class: 'table-tag', text: `Mesa ${table}` }) : null,
  ));

  if (!dish) {
    root.append(el('p', { class: 'error', text: 'Este plato no existe o ya no está en la carta.' }));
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
      box.append(el('span', { class: 'provisional', text: 'Modelo provisional · no es el plato real' }));
    }
    const viewer = el('model-viewer', {
      src: dish.model,
      poster: dish.poster,
      alt: `Modelo 3D de ${dish.name}`,
      ar: true,
      'ar-modes': 'webxr scene-viewer quick-look',
      'ar-scale': 'fixed',           // tamaño real: el modelo está en metros
      'ar-placement': 'floor',       // sobre una superficie horizontal (la mesa)
      'camera-controls': true,
      'touch-action': 'pan-y',
      'interaction-prompt': 'auto',
      'shadow-intensity': '1',
      'environment-image': 'neutral',
      'camera-orbit': '30deg 62deg auto',
      loading: 'eager',
    });
    const arButton = el('button', { class: 'btn ar-btn', slot: 'ar-button', type: 'button', text: 'Ver en mi mesa' });
    viewer.append(arButton);

    viewer.addEventListener('load', () => {
      if (!viewer.canActivateAR) {
        note.textContent = 'Tu móvil o navegador no permite AR aquí. Puedes girar y acercar el plato con el dedo.';
        note.hidden = false;
      }
    });
    arButton.addEventListener('click', () => track('ar_click', dish.id));
    viewer.addEventListener('ar-status', (e) => {
      if (e.detail.status === 'session-started') track('ar_session', dish.id);
      if (e.detail.status === 'failed') {
        track('model_error', dish.id);
        note.textContent = 'No se pudo abrir la realidad aumentada. Prueba con buena luz y apuntando a la mesa.';
        note.hidden = false;
      }
    });
    viewer.addEventListener('error', () => {
      // Degradación: si el 3D no carga, se muestra la foto. La carta nunca deja de funcionar.
      viewer.remove();
      arButton.remove();
      track('model_error', dish.id);
      if (dish.poster) box.append(el('img', { class: 'fallback', src: dish.poster, alt: dish.name }));
      note.textContent = 'No se pudo cargar el modelo 3D en este dispositivo. Te mostramos la foto.';
      note.hidden = false;
    });
    box.append(viewer);
  } else if (dish.poster) {
    box.append(el('img', { class: 'fallback', src: dish.poster, alt: dish.name }));
  }

  const names = menu.allergenNames || {};
  const facts = el('dl', { class: 'facts' },
    el('div', { class: 'fact' }, el('dt', { text: 'Ración' }), el('dd', { text: dish.portion || '—' })),
    el('div', { class: 'fact' }, el('dt', { text: 'Tamaño' }),
      el('dd', { text: dish.sizeLabel || '—' })),
  );

  root.append(
    box,
    note,
    el('div', { class: 'dish-head' },
      el('h1', { text: dish.name }),
      el('span', { class: 'price', text: price(dish.priceCents) }),
    ),
    el('p', { class: 'dish-desc', text: dish.description }),
    facts,
    el('section', { class: 'block' },
      el('h2', { text: 'Alérgenos' }),
      dish.allergens?.length
        ? el('ul', { class: 'tags allergens' }, dish.allergens.map((a) => el('li', { text: names[a] || a })))
        : el('p', { class: 'small', text: 'Sin alérgenos declarados.' }),
      el('p', { class: 'small', text: 'Información facilitada por el restaurante. Si tienes una alergia, consulta siempre al personal.' }),
    ),
    dish.ingredients?.length
      ? el('section', { class: 'block' },
          el('h2', { text: 'Ingredientes' }),
          el('ul', { class: 'tags' }, dish.ingredients.map((i) => el('li', { text: i }))),
        )
      : null,
  );
}

/* ---------- Arranque ---------- */

const root = document.getElementById('app');
loadMenu()
  .then(async (menu) => {
    owner = await checkOwner();
    (document.body.dataset.page === 'dish' ? renderDish : renderMenu)(menu, root);
  })
  .catch((err) => {
    console.error(err);
    root.replaceChildren(el('p', { class: 'error', text: 'No se pudo cargar la carta. Revisa tu conexión y vuelve a intentarlo.' }));
  });
