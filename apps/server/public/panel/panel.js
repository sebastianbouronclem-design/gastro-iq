// Gastro IQ · Panel del restaurante (laboratorio)
// Sin build ni dependencias. Todo el texto entra con textContent (nunca innerHTML).

const view = document.getElementById('view');
const topActions = document.getElementById('topActions');
const state = { tab: 'platos', data: null };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const euros = (cents) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const mb = (bytes) => {
  if (!bytes) return '';
  if (bytes < 100 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1048576).toFixed(1).replace('.', ',')} MB`;
};
const notice = (kind, text) => el('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status', text });

async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts });
  if (res.status === 401) { renderLogin(); throw new Error('Sesión caducada'); }
  if (res.status === 204) return null;
  const type = res.headers.get('content-type') || '';
  const body = type.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(body?.error || `Error ${res.status}`);
  return body;
}

function confirmDialog(title, text, okLabel = 'Eliminar') {
  const dlg = document.getElementById('dialog');
  document.getElementById('dialogTitle').textContent = title;
  document.getElementById('dialogText').textContent = text;
  document.getElementById('dialogOk').textContent = okLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}

let viewerLoaded = null;
function loadViewer() {
  if (!viewerLoaded) {
    viewerLoaded = new Promise((resolve, reject) => {
      const s = el('script', { type: 'module', src: '/vendor/model-viewer.min.js' });
      s.onload = resolve; s.onerror = reject;
      document.head.append(s);
    });
  }
  return viewerLoaded;
}

/* ---------------- Acceso ---------------- */

function passwordForm({ title, intro, fields, button, onSubmit, message }) {
  topActions.hidden = true;
  const msg = el('div');
  if (message) msg.append(notice('info', message));
  const form = el('form', { class: 'card stack login' },
    el('h1', { text: title }), el('p', { class: 'muted', text: intro }),
    fields.map(([label, input]) => el('label', { class: 'field' }, label, input)),
    msg, el('button', { class: 'btn accent', type: 'submit', text: button }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.replaceChildren();
    try { await onSubmit(); } catch (err) { msg.append(notice('error', err.message)); }
  });
  view.replaceChildren(form);
  fields[0][1].focus();
}

async function postJson(path, data) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'No se pudo completar');
  return body;
}

function renderLogin(message) {
  const input = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  passwordForm({
    title: 'Entrar', intro: 'Para añadir, editar o quitar platos de tu carta.', button: 'Entrar', message,
    fields: [['Contraseña', input]],
    onSubmit: async () => { await postJson('/api/admin/login', { password: input.value }); input.value = ''; start(); },
  });
}

function renderSetup(code) {
  const pw = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  const pw2 = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  passwordForm({
    title: 'Crea tu contraseña',
    intro: 'Solo la primera vez. Con ella podrás editar tu carta desde este móvil u otro; quien escanee el QR solo podrá verla.',
    button: 'Crear contraseña y entrar',
    fields: [['Nueva contraseña (mínimo 8 caracteres)', pw], ['Repítela', pw2]],
    onSubmit: async () => {
      if (pw.value.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
      if (pw.value !== pw2.value) throw new Error('Las dos contraseñas no coinciden.');
      await postJson('/api/admin/setup', { code, password: pw.value });
      history.replaceState(null, '', location.pathname);
      start();
    },
  });
}

document.getElementById('logout').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' });
  location.href = '/';
});

/* ---------------- Estructura ---------------- */

const TABS = [
  ['platos', 'Platos'], ['estadisticas', 'Estadísticas'], ['cuestionarios', 'Cuestionarios'], ['ajustes', 'Ajustes y QR'],
];

function shell(content) {
  topActions.hidden = false;
  const tabs = el('div', { class: 'tabs', role: 'tablist' },
    TABS.map(([id, label]) => el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(state.tab === id), text: label,
      onclick: () => { state.tab = id; route(); },
    })),
  );
  view.replaceChildren(tabs, content);
}

async function route() {
  const loading = el('p', { class: 'muted', text: 'Cargando…' });
  shell(loading);
  try {
    if (state.tab === 'platos') loading.replaceWith(await renderDishes());
    else if (state.tab === 'estadisticas') loading.replaceWith(await renderStats());
    else if (state.tab === 'cuestionarios') loading.replaceWith(await renderFeedback());
    else loading.replaceWith(await renderSettings());
  } catch (err) {
    loading.replaceWith(notice('error', err.message));
  }
}

/* ---------------- Platos ---------------- */

async function renderDishes(flash) {
  state.data = await api('/api/admin/dishes');
  const { dishes } = state.data;
  const wrap = el('section');
  wrap.append(el('div', { class: 'head' },
    el('div', {}, el('h1', { text: 'Platos' }), el('span', { class: 'muted', text: `${dishes.length} en total` })),
    el('button', { class: 'btn accent', type: 'button', text: '+ Añadir plato', onclick: () => openForm() }),
  ));
  if (flash) wrap.append(flash);
  if (!dishes.length) {
    wrap.append(el('p', { class: 'card muted', text: 'Todavía no hay platos. Pulsa «Añadir plato» para subir el primero.' }));
    return wrap;
  }
  const list = el('div', { class: 'stack' });
  for (const d of dishes) {
    const status = {
      provisional: ['Modelo provisional', 'warn'], escaneado: ['3D escaneado', 'on'], ia: ['3D por IA', 'warn'], externo: ['3D externo', 'on'],
    }[d.modelStatus] || ['3D', ''];
    list.append(el('article', { class: 'dish' },
      d.poster ? el('img', { src: `/${d.poster}`, alt: '', loading: 'lazy' }) : el('div', { class: 'noimg', 'aria-hidden': 'true' }),
      el('div', {},
        el('h3', { text: d.name }),
        el('div', { class: 'meta', text: `${d.categoryName} · ${euros(d.priceCents)}` }),
        el('div', { class: 'badges' },
          el('span', { class: `badge ${d.published ? 'on' : 'off'}`, text: d.published ? 'Publicado' : 'Oculto' }),
          d.model ? el('span', { class: `badge ${status[1]}`, text: `${status[0]} · ${mb(d.modelBytes)}` }) : el('span', { class: 'badge', text: 'Sin 3D' }),
          d.poster ? null : el('span', { class: 'badge', text: 'Sin foto' }),
        ),
      ),
      el('div', { class: 'actions' },
        el('a', { class: 'btn ghost small', href: `/plato.html?id=${encodeURIComponent(d.id)}`, target: '_blank', rel: 'noopener', text: 'Ver' }),
        el('button', { class: 'btn ghost small', type: 'button', text: 'Editar', onclick: () => openForm(d) }),
        el('button', {
          class: 'btn ghost small', type: 'button', text: d.published ? 'Ocultar' : 'Mostrar',
          onclick: async () => {
            try {
              await api(`/api/admin/dishes/${encodeURIComponent(d.id)}/published`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published: !d.published }),
              });
              view.lastElementChild.replaceWith(await renderDishes(notice('ok', d.published ? `«${d.name}» ya no se ve en la carta.` : `«${d.name}» vuelve a verse en la carta.`)));
            } catch (err) { alertInline(err.message); }
          },
        }),
        el('button', {
          class: 'btn ghost small', type: 'button', text: 'Eliminar',
          onclick: async () => {
            if (!await confirmDialog(`¿Eliminar «${d.name}»?`, 'Se borran también su foto y su modelo 3D. No se puede deshacer.')) return;
            try {
              await api(`/api/admin/dishes/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
              const content = await renderDishes(notice('ok', `«${d.name}» eliminado.`));
              view.lastElementChild.replaceWith(content);
            } catch (err) { alertInline(err.message); }
          },
        }),
      ),
    ));
  }
  wrap.append(list);
  return wrap;
}

function alertInline(text) {
  view.lastElementChild.prepend(notice('error', text));
  window.scrollTo({ top: 0 });
}

function field(label, input, hint) {
  return el('label', { class: 'field' }, label, input, hint ? el('small', { text: hint }) : null);
}

function openForm(dish) {
  const editing = Boolean(dish);
  const { categories, allergenNames } = state.data;
  const v = (x) => (x === null || x === undefined ? '' : String(x));

  // --- Foto: hacer foto con la cámara o elegir de la galería ---
  let photoFile = null;
  const preview = el('img', { class: 'photo-preview', alt: '', hidden: !dish?.poster, src: dish?.poster ? `/${dish.poster}` : null });
  const photoHint = el('p', { class: 'hint', text: dish?.poster ? 'Foto actual. Haz otra o elige una nueva para cambiarla.' : 'Aún no tiene foto.' });
  const pick = (input) => input.addEventListener('change', () => {
    photoFile = input.files[0] || null;
    if (!photoFile) return;
    preview.src = URL.createObjectURL(photoFile);
    preview.hidden = false;
    photoHint.textContent = 'Foto nueva lista. Se guardará al pulsar «Guardar».';
    removePhoto.checked = false;
  });
  const camera = el('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', id: 'camera' });
  const gallery = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'visually-hidden', id: 'gallery' });
  pick(camera); pick(gallery);
  const removePhoto = el('input', { type: 'checkbox', name: 'removePhoto', value: 'true' });

  // --- Datos básicos ---
  const name = el('input', { type: 'text', name: 'name', required: true, maxlength: 120, value: v(dish?.name), placeholder: 'Croquetas de jamón' });
  const catList = el('datalist', { id: 'cats' }, categories.map((c) => el('option', { value: c.name })));
  const category = el('input', { type: 'text', name: 'category', list: 'cats', required: true, maxlength: 60, value: v(dish?.categoryName || categories[0]?.name), placeholder: 'Entrantes' });
  const price = el('input', { type: 'text', name: 'price', inputmode: 'decimal', required: true, value: dish ? (dish.priceCents / 100).toFixed(2).replace('.', ',') : '', placeholder: '12,50' });
  const published = el('label', { class: 'check big' }, el('input', { type: 'checkbox', name: 'published', value: 'true', checked: dish ? dish.published : true }), 'Visible en la carta');

  const allergens = el('div', { class: 'checks' }, Object.entries(allergenNames).map(([key, label]) =>
    el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'allergens', value: key, checked: dish?.allergens?.includes(key) }), label)));

  // --- Más detalles ---
  const desc = el('textarea', { name: 'description', maxlength: 600 }); desc.value = v(dish?.description);
  const ingredients = el('input', { type: 'text', name: 'ingredients', value: (dish?.ingredients || []).join(', '), placeholder: 'tomate, mozzarella, albahaca' });
  const portion = el('input', { type: 'text', name: 'portion', maxlength: 80, value: v(dish?.portion), placeholder: '1 unidad · aprox. 300 g' });
  const featured = el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'featured', value: 'true', checked: dish?.featured }), 'Plato destacado');

  // --- 3D ---
  const width = el('input', { type: 'number', name: 'widthCm', min: '1', max: '200', step: '0.1', inputmode: 'decimal', value: v(dish?.dimensions?.widthCm) });
  const depth = el('input', { type: 'number', name: 'depthCm', min: '1', max: '200', step: '0.1', inputmode: 'decimal', value: v(dish?.dimensions?.depthCm) });
  const height = el('input', { type: 'number', name: 'heightCm', min: '0.1', max: '100', step: '0.1', inputmode: 'decimal', value: v(dish?.dimensions?.heightCm) });
  const sizeLabel = el('input', { type: 'text', name: 'sizeLabel', maxlength: 80, value: v(dish?.sizeLabel), placeholder: 'Se rellena solo si lo dejas vacío' });
  const model = el('input', { type: 'file', name: 'model', accept: '.glb,model/gltf-binary' });
  const status = el('select', { name: 'modelStatus' },
    [['escaneado', 'Escaneado con app'], ['ia', 'Generado con IA desde foto'], ['externo', 'Hecho por un profesional'], ['provisional', 'Provisional (no es el plato real)']]
      .map(([val, label]) => el('option', { value: val, selected: (dish?.modelStatus || 'escaneado') === val, text: label })));
  const up = el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'modelUp', value: 'z' }), 'Sale tumbado');
  const flip = el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'modelFlip', value: 'true' }), 'Sale boca abajo');
  const currentModel = editing && dish.model ? el('div', { class: 'current' },
    `Tiene modelo 3D (${mb(dish.modelBytes)}). Si subes otro, se reemplaza.`,
    el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'removeModel', value: 'true' }), 'Quitar modelo')) : null;

  const msg = el('div');
  const bar = el('span');
  const progress = el('div', { class: 'progress', hidden: true }, bar);
  const progressText = el('p', { class: 'hint', hidden: true });
  const submit = el('button', { class: 'btn accent wide', type: 'submit', text: 'Guardar' });

  const form = el('form', { class: 'grid', novalidate: true },
    el('div', { class: 'head' },
      el('h1', { text: editing ? 'Editar plato' : 'Añadir plato' }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Cancelar', onclick: () => leaveForm() }),
    ),
    el('div', { class: 'card grid' },
      el('div', { class: 'photo-box' }, preview,
        el('div', { class: 'grid' },
          el('div', { class: 'row' },
            el('label', { class: 'btn', for: 'camera', text: '📷 Hacer foto' }), camera,
            el('label', { class: 'btn ghost', for: 'gallery', text: 'Elegir de la galería' }), gallery),
          photoHint,
          editing && dish.poster ? el('label', { class: 'check' }, removePhoto, 'Quitar foto') : null)),
      field('Nombre del plato', name),
      catList,
      el('div', { class: 'cols' }, field('Precio (€)', price), field('Categoría', category, 'Elige una o escribe una nueva')),
      published,
    ),
    el('details', { class: 'card', open: editing && dish.allergens?.length ? true : null },
      el('summary', { text: 'Alérgenos' }),
      el('p', { class: 'hint', text: 'Marca los que contiene. La carta los muestra tal cual: revísalos siempre.' }),
      allergens),
    el('details', { class: 'card', open: editing && (dish.description || dish.ingredients?.length) ? true : null },
      el('summary', { text: 'Más detalles (descripción, ingredientes, ración)' }),
      el('div', { class: 'grid' }, field('Descripción', desc), field('Ingredientes', ingredients, 'Separados por comas'), field('Ración', portion), featured)),
    el('details', { class: 'card', open: editing && dish.model ? true : null },
      el('summary', { text: 'Modelo 3D (opcional)' }),
      el('div', { class: 'grid' },
        el('p', { class: 'hint', text: 'Escanea el plato con Scaniverse o KIRI Engine y exporta un .glb (ver guía). Las medidas hacen que en la mesa salga a su tamaño real.' }),
        el('div', { class: 'cols' }, field('Diámetro o lado mayor (cm)', width), field('Fondo (cm)', depth, 'Solo si es rectangular'), field('Alto (cm)', height)),
        field('Texto del tamaño en la carta', sizeLabel),
        currentModel,
        field('Subir modelo 3D (.glb)', model, 'Hasta 30 MB. Se ajusta a la medida y se optimiza para móvil.'),
        field('Origen del modelo', status),
        el('div', { class: 'row' }, up, flip),
        el('a', { href: '/guia.html', target: '_blank', rel: 'noopener', text: 'Cómo escanear un plato' }))),
    msg, progress, progressText,
    el('div', { class: 'row end sticky-save' }, submit),
  );

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    msg.replaceChildren();
    if (!name.value.trim() || !category.value.trim() || !price.value.trim()) {
      msg.append(notice('error', 'Rellena nombre, precio y categoría.'));
      return;
    }
    if (model.files.length && !width.value && !height.value) {
      msg.append(notice('error', 'Para subir el modelo 3D indica el diámetro (o lado mayor) real del plato en cm.'));
      width.closest('details').open = true;
      width.focus();
      return;
    }
    const data = new FormData(form);
    if (!form.querySelector('[name="published"]').checked) data.set('published', 'false');
    data.delete('photo');
    if (photoFile) data.set('photo', photoFile, photoFile.name || 'foto.jpg');
    if (!model.files.length) data.delete('model');

    const xhr = new XMLHttpRequest();
    xhr.open(editing ? 'PUT' : 'POST', editing ? `/api/admin/dishes/${encodeURIComponent(dish.id)}` : '/api/admin/dishes');
    submit.disabled = true;
    progress.hidden = false; progressText.hidden = false;
    progressText.textContent = 'Guardando…';
    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = Math.round((ev.loaded / ev.total) * 100);
      bar.style.width = `${pct}%`;
      progressText.textContent = pct < 100 ? `Subiendo… ${pct} %` : (model.files.length ? 'Procesando el modelo 3D (puede tardar hasta un minuto)…' : 'Guardando…');
    };
    xhr.onerror = () => { submit.disabled = false; progress.hidden = true; progressText.hidden = true; msg.append(notice('error', 'Sin conexión con el servidor. Inténtalo de nuevo.')); };
    xhr.onload = async () => {
      submit.disabled = false; progress.hidden = true; progressText.hidden = true;
      let body = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* respuesta vacía */ }
      if (xhr.status === 401) return renderLogin('La sesión ha caducado. Vuelve a entrar.');
      if (xhr.status >= 400) { msg.append(notice('error', body.error || `Error ${xhr.status}`)); return; }
      if (state.returnTo && !body.model) { location.href = state.returnTo; return; }
      await showSaved(body, editing ? 'Cambios guardados.' : 'Plato añadido a la carta.');
    };
    xhr.send(data);
  });

  shell(form);
  window.scrollTo({ top: 0 });
}

function leaveForm() {
  if (state.returnTo) { location.href = state.returnTo; return; }
  route();
}

async function showSaved(result, text) {
  const parts = [text];
  if (result.model) {
    const m = result.model;
    parts.push(`Modelo 3D: ${String(m.widthCm).replace('.', ',')} × ${String(m.depthCm).replace('.', ',')} cm, ${String(m.heightCm).replace('.', ',')} cm de alto, ${String(m.sizeMb).replace('.', ',')} MB.`);
  }
  const content = await renderDishes(notice('ok', parts.join(' ')));
  if (result.model) {
    const dish = state.data.dishes.find((d) => d.id === result.id);
    if (dish?.model) {
      await loadViewer().catch(() => {});
      const preview = el('div', { class: 'card stack' },
        el('h2', { text: `Vista previa: ${dish.name}` }),
        el('p', { class: 'hint', text: 'Comprueba que no esté tumbado ni boca abajo. Si lo está, edita el plato, marca la opción correspondiente y vuelve a subir el modelo.' }),
        el('model-viewer', { src: `/${dish.model}`, 'camera-controls': true, 'shadow-intensity': '1', 'environment-image': 'neutral', 'camera-orbit': '30deg 62deg auto', alt: `Modelo de ${dish.name}` }),
      );
      content.insertBefore(preview, content.children[2] || null);
    }
  }
  if (state.returnTo) {
    const back = state.returnTo;
    state.returnTo = null;
    content.prepend(el('div', { class: 'row' }, el('a', { class: 'btn', href: back, text: '← Volver a la carta' })));
  }
  shell(content);
  window.scrollTo({ top: 0 });
}

/* ---------------- Estadísticas ---------------- */

async function renderStats() {
  const s = await api('/api/admin/stats?days=30');
  const t = s.totals;
  const kpi = (n, label) => el('div', { class: 'kpi' }, el('b', { text: String(n || 0) }), el('span', { text: label }));
  const rows = s.perDish.map((d) => el('tr', {},
    el('td', { text: d.name }), el('td', { class: 'num', text: String(d.views) }), el('td', { class: 'num', text: String(d.ar_clicks) }),
    el('td', { class: 'num', text: String(d.ar_sessions) }), el('td', { class: 'num', text: String(d.errors) })));
  return el('section', {},
    el('div', { class: 'head' }, el('div', {}, el('h1', { text: 'Estadísticas' }), el('span', { class: 'muted', text: `Últimos ${s.days} días` }))),
    el('div', { class: 'kpis' },
      kpi(t.menu_open, 'Aperturas de carta'), kpi(t.dish_view, 'Fichas de plato vistas'),
      kpi(t.ar_click, 'Pulsaciones «Ver en mi mesa»'), kpi(t.ar_session, 'Sesiones de AR iniciadas')),
    el('div', { class: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: 'Plato' }), el('th', { class: 'num', text: 'Vistas' }), el('th', { class: 'num', text: 'Pulsan AR' }), el('th', { class: 'num', text: 'AR iniciada' }), el('th', { class: 'num', text: 'Errores' }))),
      el('tbody', {}, rows))),
    el('p', { class: 'hint', text: 'Datos anónimos: no se guardan IP, cookies ni datos personales. «AR iniciada» solo se mide en Android (WebXR); en iPhone la AR se abre en una app de Apple que no informa a la web. Vistas y pulsaciones no son ventas.' }),
  );
}

/* ---------------- Cuestionarios ---------------- */

const FEEDBACK_LABELS = {
  local: 'Local', tipo: 'Tipo', platos: 'Nº de platos', interes: 'Interés (1–5)', platos_3d: 'Platos que digitalizaría',
  precio: 'Pagaría al mes', piloto: 'Quiere piloto', comentarios: 'Comentarios', contacto: 'Contacto', consentimiento: 'Consentimiento',
};

async function renderFeedback() {
  const list = await api('/api/admin/feedback');
  const wrap = el('section', {},
    el('div', { class: 'head' },
      el('div', {}, el('h1', { text: 'Cuestionarios' }), el('span', { class: 'muted', text: `${list.length} respuestas` })),
      el('a', { class: 'btn ghost small', href: '/restaurantes.html', target: '_blank', rel: 'noopener', text: 'Abrir página para restaurantes' })),
  );
  if (!list.length) {
    wrap.append(el('p', { class: 'card muted', text: 'Aún no hay respuestas. Comparte la página para restaurantes con los locales que visites.' }));
    return wrap;
  }
  const stack = el('div', { class: 'stack' });
  for (const f of list) {
    stack.append(el('article', { class: 'card' },
      el('p', { class: 'hint', text: new Date(f.created_at).toLocaleString('es-ES') }),
      el('dl', {}, Object.entries(f.answers).flatMap(([k, val]) => [
        el('dt', { class: 'hint', text: FEEDBACK_LABELS[k] || k }), el('dd', { text: k === 'consentimiento' ? 'Sí' : String(val) }),
      ])),
    ));
  }
  wrap.append(stack);
  return wrap;
}

/* ---------------- Ajustes y QR ---------------- */

async function renderSettings() {
  const s = await api('/api/admin/settings');
  const name = el('input', { type: 'text', value: s.name, maxlength: 80 });
  const tagline = el('input', { type: 'text', value: s.tagline, maxlength: 140 });
  const demo = el('input', { type: 'checkbox', checked: s.demo });
  const msg = el('div');
  const form = el('form', { class: 'card grid' },
    el('h2', { text: 'Restaurante' }),
    field('Nombre', name), field('Subtítulo', tagline),
    el('label', { class: 'check' }, demo, 'Mostrar aviso «carta de demostración»'),
    msg,
    el('div', { class: 'row end' }, el('button', { class: 'btn', type: 'submit', text: 'Guardar' })),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.replaceChildren();
    try {
      await api('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.value, tagline: tagline.value, demo: demo.checked }) });
      msg.append(notice('ok', 'Guardado.'));
    } catch (err) { msg.append(notice('error', err.message)); }
  });

  const mesa = el('input', { type: 'text', placeholder: 'Ej.: 4 (vacío = carta general)', maxlength: 10, pattern: '[A-Za-z0-9_-]*' });
  const img = el('img', { alt: 'Código QR', src: '/api/admin/qr' });
  const link = el('a', { class: 'btn ghost small', href: '/api/admin/qr', download: 'qr-carta.png', text: 'Descargar PNG' });
  const urlText = el('p', { class: 'hint', text: `${location.origin}/` });
  const update = () => {
    const m = mesa.value.trim().replace(/[^\w-]/g, '').slice(0, 10);
    const q = m ? `?mesa=${encodeURIComponent(m)}` : '';
    img.src = `/api/admin/qr${q}`;
    link.href = `/api/admin/qr${q}`;
    link.download = m ? `qr-mesa-${m}.png` : 'qr-carta.png';
    urlText.textContent = `${location.origin}/${q}`;
  };
  mesa.addEventListener('input', update);

  const cur = el('input', { type: 'password', autocomplete: 'current-password' });
  const nxt = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8' });
  const pwMsg = el('div');
  const pwForm = el('form', { class: 'card grid' }, el('h2', { text: 'Cambiar contraseña' }),
    field('Contraseña actual', cur), field('Nueva contraseña (mínimo 8 caracteres)', nxt), pwMsg,
    el('div', { class: 'row end' }, el('button', { class: 'btn ghost', type: 'submit', text: 'Cambiar' })));
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    pwMsg.replaceChildren();
    try {
      await api('/api/admin/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current: cur.value, next: nxt.value }) });
      cur.value = ''; nxt.value = '';
      pwMsg.append(notice('ok', 'Contraseña cambiada.'));
    } catch (err) { pwMsg.append(notice('error', err.message)); }
  });

  return el('section', { class: 'stack' },
    el('h1', { text: 'Ajustes y QR' }),
    form,
    el('div', { class: 'card grid qr' },
      el('h2', { text: 'Código QR' }),
      field('Mesa', mesa, 'Cada mesa puede tener su QR; así ves desde qué mesa se abre la carta.'),
      img, urlText, el('div', { class: 'row' }, link)),
    el('div', { class: 'card grid' },
      el('h2', { text: 'Enlaces útiles' }),
      el('a', { href: '/guia.html', target: '_blank', rel: 'noopener', text: 'Guía para escanear platos' }),
      el('a', { href: '/restaurantes.html', target: '_blank', rel: 'noopener', text: 'Página y cuestionario para restaurantes' }),
      el('a', { href: 'https://colab.research.google.com/github/sebastianbouronclem-design/gastro-iq/blob/main/notebooks/triposr_colab.ipynb', target: '_blank', rel: 'noopener', text: 'Generar un modelo 3D desde una foto (TripoSR en Google Colab)' }),
    ),
    pwForm,
  );
}

/* ---------------- Arranque ---------------- */

// Enlaces desde la carta: /panel/#editar=<id>&volver=/plato.html?id=<id>  ·  /panel/#nuevo&volver=/
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const back = h.get('volver');
  return {
    code: h.get('codigo'),
    edit: h.get('editar'),
    add: h.has('nuevo'),
    back: back && back.startsWith('/') && !back.startsWith('//') ? back : null,
  };
}

async function start() {
  const s = await fetch('/api/admin/session', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
  if (!s) { view.replaceChildren(notice('error', 'No se puede conectar con el servidor. Si acaba de arrancar, espera un minuto y recarga.')); return; }
  if (!s.enabled) { view.replaceChildren(notice('error', 'El panel no está configurado en el servidor.')); return; }
  const hash = readHash();
  if (s.needsSetup) {
    if (hash.code) renderSetup(hash.code);
    else view.replaceChildren(el('div', { class: 'card stack login' }, el('h1', { text: 'Activa tu panel' }),
      el('p', { class: 'muted', text: 'Abre el enlace de activación que te han enviado para crear tu contraseña.' })));
    return;
  }
  if (!s.loggedIn) { renderLogin(); return; }
  state.returnTo = hash.back;
  if (hash.edit || hash.add) {
    history.replaceState(null, '', location.pathname);
    try {
      state.data = await api('/api/admin/dishes');
      const dish = hash.edit ? state.data.dishes.find((d) => d.id === hash.edit) : null;
      if (hash.add || dish) { openForm(dish || undefined); return; }
    } catch { /* si falla, se muestra la lista */ }
  }
  route();
}

start();
