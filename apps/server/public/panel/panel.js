import { crearEnvios, almacenMovil } from './envios.mjs?v=024';
import { avisosCard, ofrecer, mantener, desactivar } from './avisos.mjs?v=020';
import { perspectiva, ajustarVista } from '/visor.js';
import { encuadrePlato, Selector, medirVideo, maximaResolucion, mejorVista, regionGuia, diagnostico, suficiente, rumbo } from './video-selection.mjs?v=015';
import { planCaptura, inclinacion, Orbit, sectorDe, SECTORES } from './angles.mjs?v=018';
import { matCapture, buscarTapete } from './captura.mjs?v=024';
import { OBJETIVO, escalaImpresa } from './tapete.mjs';
import { renderReview, twoFactorCard, activityCard, platesCard, companyPage } from './extras.mjs?v=025';
import { listaPlatos } from './platos.mjs?v=025';
import { nuevoPlato } from './nuevo.mjs?v=025';
import { inicio, barra as barraNav, menuMas, opciones } from './inicio.mjs?v=025';
import { renderCompletar } from './completar.mjs?v=024';
// Gastro IQ · Panel del restaurante (laboratorio)
// Sin build ni dependencias. Todo el texto entra con textContent (nunca innerHTML).

const view = document.getElementById('view');
const topActions = document.getElementById('topActions');
const siteRoot = location.pathname.match(/^\/r\/[a-z0-9-]+(?=\/)/)?.[0] || '';
const scoped = path => typeof path === 'string' && /^\/(?!\/)/.test(path) && !path.startsWith(siteRoot + '/') ? siteRoot + path : path;
const localFetch = (path, opts) => fetch(scoped(path), opts);
const canDesign = () => Boolean(state.me?.isOwner);
/** Comercial: entra en la carta principal sin ser propietario. Solo ve lo suyo; el servidor aplica la misma regla. */
const isSeller = () => !siteRoot && Boolean(state.me) && !state.me.isOwner;
const state = { tab: 'platos', data: null };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : ['src','href'].includes(k) ? scoped(v) : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** Precio en la moneda de la carta. */
const money = (cents) => new Intl.NumberFormat(state.data?.locale || 'es-PE', { style: 'currency', currency: state.data?.currency || 'PEN' }).format(cents / 100);
const CURRENCY_NAMES = { PEN: 'Soles (S/)', USD: 'Dólares (US$)', EUR: 'Euros (€)' };
const CURRENCY_SIGN = { PEN: 'S/', USD: 'US$', EUR: '€' };
const mb = (bytes) => {
  if (!bytes) return '';
  if (bytes < 100 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1048576).toFixed(1).replace('.', ',')} MB`;
};
const notice = (kind, text) => el('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status', text });

async function api(path, opts = {}) {
  const res = await localFetch(path, { credentials: 'same-origin', ...opts });
  if (res.status === 401) { renderLogin(); throw Object.assign(new Error('Sesión caducada'),{status:401}); }
  if (res.status === 204) return null;
  const type = res.headers.get('content-type') || '';
  const body = type.includes('json') ? await res.json() : null;
  if (!res.ok) throw Object.assign(new Error(body?.error || `Error ${res.status}`),{status:res.status});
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
    const submit=form.querySelector('button[type=submit]');
    if(submit.disabled)return;
    submit.disabled=true;
    const label=submit.textContent;
    submit.textContent='Un momento…';
    try { await onSubmit(); } catch (err) { msg.append(notice('error', err.message)); }
    finally{submit.disabled=false;submit.textContent=label;}
  });
  view.replaceChildren(form);
  fields[0][1].focus();
}

async function postJson(path, data) {
  const res = await localFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || 'No se pudo completar'), { otp: body.otp === true });
  return body;
}

const lastEmail = () => { try { return localStorage.getItem('giq_email' + siteRoot) || ''; } catch { return ''; } };
const rememberEmail = (e) => { try { localStorage.setItem('giq_email' + siteRoot, e); } catch { /* sin almacenamiento */ } };

function renderSignup(){
  const email=el('input',{type:'email',name:'email',autocomplete:'username',inputmode:'email',required:true,maxlength:254,placeholder:'hola@turestaurante.com'});
  const password=el('input',{type:'password',name:'password',autocomplete:'new-password',required:true,minlength:8,maxlength:200,placeholder:'Mínimo 8 caracteres'});
  const name=el('input',{type:'text',name:'restaurant',autocomplete:'organization',maxlength:80,placeholder:'Mi restaurante'});
  document.title='Crear mi carta · Gastro IQ';
  passwordForm({
    title:'Crea tu carta 3D',intro:'Tu restaurante tendrá su propio panel y un QR para compartir con tus clientes.',
    fields:[['Correo electrónico',email],['Contraseña',password],['Nombre del restaurante (opcional)',name]],
    button:'Crear mi carta',onSubmit:async()=>{
      const result=await postJson('/api/admin/register',{email:email.value,password:password.value,name:name.value});
      password.value='';
      location.replace(result.panel);
    }
  });
  const form=view.querySelector('form');
  form.classList.add('signup');
  form.append(el('p',{class:'hint center',text:'Gastro IQ procesa tus capturas en el motor 3D central. Puedes empezar desde el móvil.'}),
    el('a',{class:'access-link',href:'/entrar',text:'Ya tengo cuenta · Entrar'}));
}

/** Por qué no se pudo entrar con Google. El motivo llega en la dirección al volver. */
const ACCESO = {
  'sin-acceso': 'Esa cuenta de Google no tiene acceso. Pide a tu restaurante que te invite con ese mismo correo, o entra con otra cuenta.',
  'dos-pasos': 'Tu cuenta tiene la verificación en dos pasos de Gastro IQ. Entra con tu contraseña y el código.',
  cancelado: 'No has terminado de entrar con Google. Puedes intentarlo otra vez.',
  caducado: 'La entrada con Google ha caducado o no se pudo comprobar. Inténtalo otra vez.',
  google: 'Google no responde en este momento. Prueba en un minuto o entra con tu contraseña.',
};
/** Va a la página de Google y vuelve: aquí no se carga nada suyo. */
function googleButton(invite) {
  const q = new URLSearchParams();
  if (siteRoot) q.set('local', siteRoot.slice(3));
  if (invite) q.set('invitacion', invite);
  const a = el('a', { class: 'btn google wide', text: 'Continuar con Google' });
  a.href = '/auth/google' + (q.size ? '?' + q : ''); // siempre en la raíz: es la única dirección autorizada en Google
  return a;
}
const orPassword = (text) => el('p', { class: 'or' }, el('span', { text }));

/** Quien trabaja en varios restaurantes elige en cuál entrar. */
async function renderChoice() {
  topActions.hidden = true;
  const res = await fetch('/api/acceso/locales', { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) { history.replaceState(null, '', '/panel/?entrar'); renderLogin(ACCESO.caducado); return; }
  const { locales } = await res.json(), msg = el('div');
  view.replaceChildren(el('div', { class: 'card stack login' }, el('h1', { text: '¿Dónde quieres entrar?' }), msg,
    locales.map((l) => el('button', { class: 'btn wide', type: 'button', text: l.root ? `${l.name} · Administración` : l.name, onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      const r = await fetch('/api/acceso/entrar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: l.id }) }).catch(() => null);
      const body = await r?.json().catch(() => null);
      if (r?.ok) location.replace(body.panel); else { btn.disabled = false; msg.replaceChildren(notice('error', body?.error || 'Sin conexión. Inténtalo de nuevo.')); }
    } }))));
}

function renderLogin(message) {
  const email = el('input', { type: 'email', autocomplete: 'username', inputmode: 'email', required: true, value: lastEmail() });
  const input = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  const otp = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6 });
  passwordForm({
    title: 'Entrar', intro: 'Con tu correo y tu contraseña. La sesión queda abierta 90 días en este dispositivo.', button: 'Entrar', message,
    fields: [['Correo', email], ['Contraseña', input], ['Código de tu app de verificación', otp]],
    onSubmit: async () => {
      let result;
      try { result=await postJson('/api/admin/login',{email:email.value,password:input.value,otp:otp.value.trim()||undefined,directory:!siteRoot&&new URLSearchParams(location.search).has('entrar')}); }
      catch(err){ if(err.otp){otp.closest('label').hidden=false;otp.value='';otp.focus();} throw err; }
      if(result.panel){input.value='';location.replace(result.panel);return;}
      rememberEmail(email.value.trim().toLowerCase());
      input.value = '';
      start();
    },
  });
  otp.closest('label').hidden = true;
  if (state.google) {
    view.querySelector('.login .muted').textContent = 'La sesión queda abierta 90 días en este dispositivo.';
    const why = view.querySelector('.login .notice');
    view.querySelector('.login .field').before(...(why ? [why] : []), googleButton(), orPassword('o con tu correo y contraseña'));
    document.activeElement?.blur(); // que el teclado no tape el botón de Google
  }
  view.querySelector('form').append(el('p', { class: 'hint', text: siteRoot ? '¿Olvidaste la contraseña? Pide un enlace nuevo al propietario del restaurante.' : '¿Olvidaste la contraseña? Escríbenos y te enviamos un enlace nuevo.' }));
  if(!siteRoot&&state.signup)view.querySelector('form').append(el('a',{class:'access-link',href:'/registro',text:'Crear una cuenta para mi restaurante'}));
  if (email.value && !state.google) input.focus();
}

// Invitación de un propietario: la persona ve su correo y crea su contraseña.
async function renderInvite(code) {
  let info;
  try {
    const res = await localFetch('/api/admin/invite/ver', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    info = await res.json();
    if (!res.ok) throw new Error(info.error || 'Invitación no válida');
  } catch (err) {
    topActions.hidden = true;
    view.replaceChildren(el('div', { class: 'card stack login' }, el('h1', { text: 'Invitación no válida' }),
      el('p', { class: 'muted', text: err.message }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Ir a entrar', onclick: () => { history.replaceState(null, '', location.pathname); renderLogin(); } })));
    return;
  }
  const pw = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  const pw2 = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  const user = el('input', { type: 'email', autocomplete: 'username', value: info.email, readonly: true });
  passwordForm({
    title: info.name ? `Hola, ${info.name}` : 'Te han invitado',
    intro: state.google ? 'Entra con Google, sin contraseña, o crea una para este correo.' : 'Crea tu contraseña para editar la carta del restaurante. Entrarás siempre con este correo.',
    button: 'Crear contraseña y entrar',
    fields: [['Correo', user], ['Nueva contraseña (mínimo 8 caracteres)', pw], ['Repítela', pw2]],
    onSubmit: async () => {
      if (pw.value.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
      if (pw.value !== pw2.value) throw new Error('Las dos contraseñas no coinciden.');
      await postJson('/api/admin/invite', { code, password: pw.value });
      rememberEmail(info.email);
      history.replaceState(null, '', location.pathname);
      start();
    },
  });
  if (state.google) { view.querySelector('.login .field').before(googleButton(code), orPassword('o crea una contraseña')); document.activeElement?.blur(); }
  else pw.focus();
}

function renderSetup(code) {
  const email = el('input', { type: 'email', autocomplete: 'username', inputmode: 'email', required: true, value: lastEmail() });
  const name = el('input', { type: 'text', autocomplete: 'name', maxlength: 60 });
  const pw = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  const pw2 = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  passwordForm({
    title: 'Crea tu cuenta de propietario',
    intro: 'Con tu correo y una contraseña podrás editar la carta desde cualquier móvil e invitar a tu equipo. Quien escanee el QR solo podrá verla.',
    button: 'Crear cuenta y entrar',
    fields: [['Correo', email], ['Tu nombre (opcional)', name], ['Contraseña (mínimo 8 caracteres)', pw], ['Repítela', pw2]],
    onSubmit: async () => {
      if (pw.value.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
      if (pw.value !== pw2.value) throw new Error('Las dos contraseñas no coinciden.');
      await postJson('/api/admin/setup', { code, email: email.value, name: name.value, password: pw.value });
      rememberEmail(email.value.trim().toLowerCase());
      history.replaceState(null, '', location.pathname);
      start();
    },
  });
}

async function salir() {
  if (envios?.vivos.size && !await confirmDialog('¿Salir con fotos sin enviar?', 'Las fotos se quedan guardadas en este móvil y se enviarán cuando vuelvas a entrar.', 'Salir')) return;
  await desactivar(api).catch(() => {}); // los avisos son de quien ha entrado
  await localFetch('/api/admin/logout', { method: 'POST' });
  location.href = siteRoot + '/';
}
document.getElementById('logout').addEventListener('click', salir);

/* ---------------- Estructura ---------------- */

// La administración conserva sus pestañas. Los restaurantes y los comerciales usan la barra de abajo: Inicio, Platos, QR y Más.
const TABS = [
  ['restaurantes', 'Restaurantes'], ['comerciales', 'Comerciales'], ['empresa', 'Tu empresa'], ['consumo', 'Motor 3D'], ['cuestionarios', 'Cuestionarios'],
  ['platos', 'Platos'], ['diseno', 'Diseño'], ['estadisticas', 'Visitas'], ['ajustes', 'Ajustes y QR'],
];
const nav = document.getElementById('nav');
const isAdmin = () => state.me?.superadmin === true;
const rol = () => ({ owner: canDesign(), seller: isSeller() });
const ir = (tab) => { state.tab = tab; window.scrollTo({ top: 0 }); return route(); };

/** foco: pantallas con su propio botón de salida (añadir o editar un plato). Se quita la navegación para no perder lo escrito. */
function shell(content, { foco = false } = {}) {
  topActions.hidden = false;
  const conNav = !isAdmin() && !foco;
  nav.hidden = !conNav;
  document.body.classList.toggle('con-nav', conNav);
  document.body.classList.toggle('foco', foco && !isAdmin());
  document.getElementById('logout').hidden = !isAdmin(); // en los locales está en «Más»
  if (!isAdmin()) { nav.replaceChildren(...barraNav({ el, rol: rol(), tab: state.tab, ir })); view.replaceChildren(content); return; }
  view.replaceChildren(el('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => el('button', {
    type: 'button', role: 'tab', 'aria-selected': String(state.tab === id), text: label, onclick: () => ir(id),
  }))), content);
}

/** Pantallas de la administración y las que comparten todos. */
const PAGES = {
  platos: () => renderDishes(), diseno: () => renderDesign(), estadisticas: () => renderStats(), ajustes: () => renderSettings(),
};
const ADMIN_PAGES = {
  restaurantes: () => restaurantsView(), comerciales: () => renderTeam(), consumo: () => usagePage(), cuestionarios: () => renderFeedback(),
  empresa: () => companyPage({ el, api, notice, field, email: state.me.email }),
};
/** Las de dentro de «Más» y las de la barra. */
const LOCAL_PAGES = {
  inicio: () => renderHome(), qr: () => page('QR de tu carta', qrCard()), mas: () => menuMas({ el, rol: rol(), ir, salir, quien: state.me?.name || state.me?.email }),
  restaurante: () => page('Nombre, moneda y precios', restaurantCard()), idiomas: () => page('Idiomas', renderLanguageSettings()), equipo: () => page('Equipo', renderTeam()),
  vajilla: () => page('Tu vajilla', platesCard(cardCtx())), actividad: () => page('Actividad reciente', activityCard(cardCtx())), motor: () => page('Motor 3D', renderWorkerSettings()),
  avisos: () => page('Avisos', avisosCard(cardCtx())), cuenta: () => page('Contraseña y sesión', accountCards()),
};
const cardCtx = () => ({ el, api, notice, field, confirmDialog, superadmin: isAdmin() });
const dentroDeMas = (tab) => opciones(rol()).some(([, lista]) => lista.some(([id]) => id === tab));
const volverAMas = () => el('button', { class: 'link back', type: 'button', text: '← Más', onclick: () => ir('mas') });

async function page(title, cards) {
  const list = [await cards].flat().filter(Boolean);
  for (const c of list) if (c.matches?.('details')) c.open = true;
  return el('section', { class: `stack${list.length === 1 ? ' solo' : ''}` }, el('h1', { text: title }), list);
}

async function route() {
  const tab = state.tab, loading = el('p', { class: 'muted', text: 'Cargando…' });
  const make = (isAdmin() ? ADMIN_PAGES[tab] || PAGES[tab] : LOCAL_PAGES[tab] || PAGES[tab]) || PAGES.platos;
  shell(loading);
  let content;
  try {
    content = await make();
    if (!isAdmin() && dentroDeMas(tab)) content.prepend(volverAMas());
  } catch (err) { content = notice('error', err.message); }
  // Si mientras cargaba se ha ido a otra pantalla, esta ya no está y no se pinta.
  loading.replaceWith(content);
}

/* ---------------- Inicio ---------------- */

const qrFlag = 'giq_qr' + siteRoot;
const qrUsed = () => { try { return localStorage.getItem(qrFlag) === '1'; } catch { return false; } };
const markQr = () => { try { localStorage.setItem(qrFlag, '1'); } catch { /* sin almacenamiento */ } };

async function renderHome() {
  const [data, week, year] = await Promise.all([api('/api/admin/dishes'), api('/api/admin/stats?days=7').catch(() => null), qrUsed() ? null : api('/api/admin/stats?days=365').catch(() => null)]);
  state.data = data;
  return inicio({ el, dishes: data.dishes, stats: week, qr: qrUsed() || year?.totals?.qr > 0,
    hacer: { nuevo: () => openForm(), qr: () => ir('qr'), visitas: () => ir('estadisticas'), ...dishActions() } });
}

/* ---------------- Platos ---------------- */

const dishUrl = (d, rest = '') => `/api/admin/dishes/${encodeURIComponent(d.id)}${rest}`;
/** Vuelve a la lista con un aviso arriba. */
async function toList(flash) { state.tab = 'platos'; shell(await renderDishes(flash)); window.scrollTo({ top: 0 }); }
const review = (d) => renderReview(d, { el, api, notice, shell, loadViewer, confirmDialog, rescan: () => renderScan(d), mejorar: () => mejorar3d(d),
    back: toList });

/** Lo que se puede hacer con un plato, desde la lista, su menú o el inicio. */
function dishActions() {
  const ask = (title, text, label, path, opts, done) => async (d) => {
    if (!await confirmDialog(title(d), text, label)) return;
    try { await api(path(d), opts); await toList(notice('ok', done(d))); } catch (err) { alertInline(err.message); }
  };
  const edit = async (d) => { state.langs ??= await api('/api/admin/languages').catch(() => null); openForm(d); };
  return {
    revisar: review, editar: edit, escanear: (d) => renderScan(d),
    alergenos: async (d) => { await edit(d); document.getElementById('alergenos')?.scrollIntoView({ block: 'start' }); },
    cancelar: ask(() => '¿Cancelar el escaneo?', 'Se borran las fotos grabadas y tendrás que grabar de nuevo.', 'Cancelar escaneo', (d) => `/api/admin/scans/${d.scanId}/cancel`, { method: 'POST' }, () => 'Escaneo cancelado.'),
    restaurar: ask(() => '¿Volver al 3D anterior?', 'Se cambia el modelo de la carta por el que había antes. Puedes deshacerlo igual.', 'Volver', (d) => dishUrl(d, '/modelo/anterior'), { method: 'POST' }, (d) => `«${d.name}» vuelve a tener el 3D anterior.`),
    eliminar: ask((d) => `¿Eliminar «${d.name}»?`, 'Se borran también su foto y su modelo 3D. No se puede deshacer.', 'Eliminar', (d) => dishUrl(d), { method: 'DELETE' }, (d) => `«${d.name}» eliminado.`),
  };
}

async function renderDishes(flash) {
  [state.data, state.langs] = await Promise.all([api('/api/admin/dishes'), api('/api/admin/languages').catch(() => null)]);
  const { dishes } = state.data;
  const wrap = el('section');
  wrap.append(el('div', { class: 'head' },
    el('h1', { text: 'Platos' }),
    el('button', { class: 'btn accent', type: 'button', text: '+ Añadir', 'aria-label': 'Añadir plato', onclick: () => openForm() }),
  ));
  if (flash) { flash.classList.add('flash'); wrap.append(flash); }
  if (!dishes.length) {
    wrap.append(el('p', { class: 'card muted', text: isSeller() ? 'Aquí verás los platos que añadas tú. Pulsa «Añadir» para crear el primero y escanearlo.' : 'Todavía no hay platos. Pulsa «Añadir» para crear el primero.' }));
    return wrap;
  }
  wrap.append(listaPlatos(dishes, { el, money, notice, isSeller: isSeller(), hacer: dishActions(),
    mostrar: (d, published) => api(dishUrl(d, '/published'), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published }) }) }));
  if (dishes.some((d) => ['enviando', 'en_cola', 'procesando'].includes(d.scanStatus))) {
    clearTimeout(state.scanRefresh);
    state.scanRefresh = setTimeout(async () => {
      if (state.tab !== 'platos' || !document.body.contains(wrap) || document.querySelector('dialog[open]')) return;
      await api('/api/admin/scans').catch(() => {});
      if (document.body.contains(wrap) && !document.querySelector('dialog[open]')) wrap.replaceWith(await renderDishes());
    }, 30_000);
  }
  return wrap;
}

function alertInline(text) {
  view.lastElementChild.prepend(notice('error', text));
  window.scrollTo({ top: 0 });
}

function field(label, input, hint) {
  return el('label', { class: 'field' }, label, input, hint ? el('small', { text: hint }) : null);
}

/** Envía el formulario con progreso. Devuelve la respuesta del servidor. */
function sendDish(data, dish, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(dish ? 'PUT' : 'POST', scoped(dish ? dishUrl(dish) : '/api/admin/dishes'));
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress?.(Math.round((ev.loaded / ev.total) * 100)); };
    xhr.onerror = () => reject(new Error('Sin conexión con el servidor. Inténtalo de nuevo.'));
    xhr.onload = () => {
      let body = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* respuesta vacía */ }
      if (xhr.status === 401) { renderLogin('La sesión ha caducado. Vuelve a entrar.'); reject(new Error('Sesión caducada')); return; }
      if (xhr.status >= 400) reject(new Error(body.error || `Error ${xhr.status}`)); else resolve(body);
    };
    xhr.send(data);
  });
}

function addDish() {
  const d = state.data;
  nuevoPlato({ el, notice, field, shell: (c) => shell(c, { foco: true }), alergenos: d.allergenNames, categorias: d.categories.map((c) => c.name),
    moneda: d.currency, signo: CURRENCY_SIGN[d.currency] || d.currency, puedeCamara: canGuide(),
    subir: (data, progress) => sendDish(data, null, progress),
    leer: async (id) => { state.data = await api('/api/admin/dishes'); return state.data.dishes.find((x) => x.id === id); },
    salir: () => leaveForm(), escanear: (dish) => renderScan(dish), 
    completar: async (dish) => { await dishActions().editar(dish); const box = document.getElementById('detalles'); box.open = true; box.scrollIntoView({ block: 'start' }); } });
}

/** Sin plato, el alta en tres pasos. Con plato, todos sus datos. */
function openForm(dish) {
  if (!dish) { addDish(); return; }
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
  const noAllergens = el('input', { type: 'checkbox', name: 'noAllergens', value: 'true', checked: dish?.allergensKnown && !dish.allergens?.length });
  noAllergens.addEventListener('change', () => { if (noAllergens.checked) for (const c of allergens.querySelectorAll('input')) c.checked = false; });
  allergens.addEventListener('change', (e) => { if (e.target.checked) noAllergens.checked = false; });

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
  const reorient = async (body, label) => {
    msg.replaceChildren(notice('info', 'Girando el modelo…'));
    try {
      await api(`/api/admin/dishes/${encodeURIComponent(dish.id)}/reorient`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      await showSaved({ id: dish.id, model: null }, `Modelo de «${dish.name}» corregido (${label}).`);
      const fresh = state.data.dishes.find((x) => x.id === dish.id);
      if (fresh?.model) {
        await loadViewer().catch(() => {});
        view.lastElementChild.insertBefore(el('div', { class: 'card stack' }, el('h2', { text: 'Vista previa' }),
          el('model-viewer', { src: `/${fresh.model}`, 'camera-controls': true, ...perspectiva(fresh), onload: e => ajustarVista(e.currentTarget, fresh) })), view.lastElementChild.children[2] || null);
      }
    } catch (err) { msg.replaceChildren(notice('error', err.message)); }
  };
  const currentModel = dish.model ? el('div', { class: 'grid' },
    el('div', { class: 'current' },
      `Tiene modelo 3D (${mb(dish.modelBytes)}). Si subes otro, se reemplaza.`,
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'removeModel', value: 'true' }), 'Quitar modelo')),
    el('div', { class: 'row' },
      el('span', { class: 'hint', text: '¿Se ve mal en la carta?' }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Está tumbado', onclick: () => reorient({ up: 'z' }, 'levantado') }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Está boca abajo', onclick: () => reorient({ flip: true }, 'girado') }))) : null;

  const otherLangs = (state.langs?.languages || []).filter((l) => l !== 'es');
  const langName = (code) => state.langs?.supported?.find((x) => x.code === code)?.name || code;
  const trBlocks = otherLangs.map((code) => {
    const tr = dish?.i18n?.[code] || {};
    const inp = (field, attrs = {}) => {
      const val = field === 'ingredients' ? (tr.ingredients || []).join(', ') : (tr[field] || '');
      if (attrs.multiline) { const ta = el('textarea', { name: `tr_${code}_${field}`, maxlength: 600 }); ta.value = val; return ta; }
      return el('input', { type: 'text', name: `tr_${code}_${field}`, maxlength: 120, value: val });
    };
    return el('fieldset', {},
      el('legend', { text: `${langName(code)}${tr.auto ? ' · traducción automática' : ''}` }),
      el('div', { class: 'grid' },
        field('Nombre', inp('name')), field('Descripción', inp('description', { multiline: true })),
        field('Ingredientes', inp('ingredients'), 'Separados por comas'), field('Ración', inp('portion'))));
  });
  const translations = otherLangs.length ? el('details', { class: 'card' },
    el('summary', { text: `Traducciones (${otherLangs.map((c) => c.toUpperCase()).join(', ')})` }),
    el('p', { class: 'hint', text: 'Si dejas un idioma vacío, se usa el español. En «Idiomas» puedes traducir automáticamente todo lo que falte y después revisarlo aquí. Si cambias el texto en español, las traducciones automáticas se borran para volver a generarlas.' }),
    el('div', { class: 'grid' }, trBlocks)) : null;

  const msg = el('div');
  const bar = el('span');
  const progress = el('div', { class: 'progress', hidden: true }, bar);
  const progressText = el('p', { class: 'hint', hidden: true });
  const submit = el('button', { class: 'btn accent wide', type: 'submit', text: 'Guardar' });

  const form = el('form', { class: 'grid', novalidate: true },
    el('div', { class: 'head' },
      el('h1', { text: 'Editar plato' }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Cancelar', onclick: () => leaveForm() }),
    ),
    el('div', { class: 'card grid' },
      el('div', { class: 'photo-box' }, preview,
        el('div', { class: 'grid' },
          el('div', { class: 'row' },
            el('label', { class: 'btn', for: 'camera', text: '📷 Hacer foto' }), camera,
            el('label', { class: 'btn ghost', for: 'gallery', text: 'Elegir de la galería' }), gallery),
          photoHint,
          dish.poster ? el('label', { class: 'check' }, removePhoto, 'Quitar foto') : null)),
      field('Nombre del plato', name),
      catList,
      el('div', { class: 'cols' }, field(`Precio (${CURRENCY_SIGN[state.data.currency] || state.data.currency})`, price, state.data.currency === 'PEN' ? 'Precio final, con IGV incluido' : null), field('Categoría', category, 'Elige una o escribe una nueva')),
      published,
    ),
    el('div', { class: 'card grid', id: 'alergenos' },
      el('h2', { text: 'Alérgenos' }),
      el('p', { class: 'hint', text: 'Hacen falta para mostrar el plato. Marca todos los que contiene, incluidas salsas y aceites. Si dudas, pregunta en cocina.' }),
      allergens,
      el('label', { class: 'check big' }, noAllergens, 'No contiene ninguno de esta lista')),
    el('details', { class: 'card', id: 'detalles', open: dish.description || dish.ingredients?.length ? true : null },
      el('summary', { text: 'Más detalles (descripción, ingredientes, ración)' }),
      el('div', { class: 'grid' }, field('Descripción', desc), field('Ingredientes', ingredients, 'Separados por comas'), field('Ración', portion), featured)),
    el('div', { class: 'card row' }, el('div', {}, el('strong', { text: dish.model ? 'Este plato ya tiene 3D' : 'Todavía no tiene 3D' }), el('p', { class: 'hint', text: 'Se crea escaneando el plato con el móvil sobre el tapete.' })), el('button', { class: 'btn', type: 'button', text: dish.model ? 'Repetir el escaneo' : 'Escanear', onclick: () => renderScan(dish) })),
    el('details', { class: 'card' },
      el('summary', { text: 'Avanzado: medidas o modelo 3D propio' }),
      el('div', { class: 'grid' },
        el('p', { class: 'hint', text: 'Solo si ya tienes un archivo .glb hecho por un profesional o con otra aplicación. Las medidas hacen que en la mesa salga a su tamaño real.' }),
        el('div', { class: 'cols' }, field('Diámetro o lado mayor (cm)', width), field('Fondo (cm)', depth, 'Solo si es rectangular'), field('Alto (cm)', height)),
        field('Texto del tamaño en la carta', sizeLabel),
        currentModel,
        field('Subir modelo 3D (.glb)', model, 'Hasta 30 MB. Se ajusta a la medida y se optimiza para móvil.'),
        field('Origen del modelo', status),
        el('div', { class: 'row' }, up, flip),
        el('a', { href: '/guia.html', target: '_blank', rel: 'noopener', text: 'Guía para escanear platos' }))),
    translations,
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
    const visible = form.querySelector('[name="published"]').checked;
    if (visible && !noAllergens.checked && !allergens.querySelector('input:checked')) {
      msg.append(notice('error', 'Indica los alérgenos o marca «No contiene ninguno de esta lista». Si aún no lo sabes, desmarca «Visible en la carta» y guárdalo.'));
      noAllergens.closest('.card').scrollIntoView({ block: 'center' });
      return;
    }
    const data = new FormData(form);
    if (!visible) data.set('published', 'false');
    data.delete('photo');
    if (photoFile) data.set('photo', photoFile, photoFile.name || 'foto.jpg');
    if (!model.files.length) data.delete('model');

    submit.disabled = true;
    progress.hidden = false; progressText.hidden = false;
    progressText.textContent = 'Guardando…';
    sendDish(data, dish, (pct) => {
      bar.style.width = `${pct}%`;
      progressText.textContent = pct < 100 ? `Subiendo… ${pct} %` : (model.files.length ? 'Procesando el modelo 3D (puede tardar hasta un minuto)…' : 'Guardando…');
    }).then(async (body) => {
      if (state.returnTo && !body.model) { location.href = state.returnTo; return; }
      await showSaved(body, `Cambios guardados.${body.foto3d ? ' El motor 3D procesará la foto.' : ''}`);
    }).catch((err) => msg.append(notice('error', err.message)))
      .finally(() => { submit.disabled = false; progress.hidden = true; progressText.hidden = true; });
  });

  shell(form, { foco: true });
  window.scrollTo({ top: 0 });
}

function leaveForm() {
  if (state.returnTo) { location.href = state.returnTo; return; }
  route();
}

async function showSaved(result, text) {
  const parts = [text];
  state.tab = 'platos';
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
        el('model-viewer', { src: `/${dish.model}`, 'camera-controls': true, ...perspectiva(dish), onload: e => ajustarVista(e.currentTarget, dish), alt: `Modelo de ${dish.name}` }),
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

async function renderStats(site = null, days = 30) {
  const path = site ? '/api/admin/restaurants/' + site.slug + '/stats' : '/api/admin/stats';
  const s = await api(path + '?days=' + days);
  const t = s.totals;
  const dashboard = el('section', {class:'stack'});
  const period = el('div',{class:'row'}, [7,30,90].map(n=>el('button',{
    class:'btn small'+(days===n?'':' ghost'), text:n+' días', 'aria-pressed':String(days===n),
    onclick:async()=>{
      try { dashboard.replaceWith(await renderStats(site,n)); }
      catch(err){ dashboard.prepend(notice('error',err.message)); }
    }
  })));
  function kpi(key,label){
    const value=t[key]||0;
    const before=s.previous[key]||0;
    const change=before?Math.round((value/before-1)*100):null;
    const delta=change===null?'Antes · 0':(change>0?'+':'')+change+' % · antes '+before;
    return el('div',{class:'kpi'},el('span',{text:label}),el('b',{text:value}),el('small',{class:'muted',text:delta}));
  }
  function table(headers,data,empty){
    if(!data.length)return el('p',{class:'muted',text:empty});
    return el('div',{class:'scroll'},el('table',{},
      el('thead',{},el('tr',{},headers.map((text,i)=>el('th',{class:i?'num':'',text})))),
      el('tbody',{},data.map(row=>el('tr',{},row.map((text,i)=>el('td',{class:i?'num':'',text})))))));
  }
  const views=t.dish_view||0;
  const interest=views?((t.ar_click||0)*100/views).toLocaleString('es-ES',{maximumFractionDigits:1}):'—';
  dashboard.append(
    el('div',{class:'head'},el('h1',{text:site?site.name:'Estadísticas comerciales'}),period),
    el('p',{class:'muted',text:'Últimos '+days+' días frente a los '+days+' anteriores.'}),
    el('div',{class:'kpis'},kpi('menu_open','Aperturas de carta'),kpi('qr','Desde enlace QR'),
      kpi('dish_view','Vistas de platos'),kpi('ar_click','Pulsaciones en AR'),
      kpi('ar_session','Inicios WebXR'),kpi('model_error','Errores del visor')),
    el('article',{class:'card grid'},el('h2',{text:'Interés por los platos'}),
      el('p',{text:views?interest+' pulsaciones de AR por cada 100 vistas de platos.':'Aún no hay vistas de platos.'}),
      table(['Plato','Vistas','Pulsaciones AR','WebXR','Errores'],s.perDish.map(d=>[d.name,d.views,d.ar_clicks,d.ar_sessions,d.errors]),'Aún no hay platos.')),
    el('article',{class:'card grid'},el('h2',{text:'Actividad por mesa'}),
      table(['Mesa','Aperturas','Desde QR','Vistas','Pulsaciones AR'],s.tables.map(r=>[r.mesa,r.opens,r.qr,r.views,r.clicks]),'Utiliza el QR de cada mesa para distinguir su actividad.')),
    el('p',{class:'hint',text:'Se cuentan acciones anónimas, incluidas las repetidas. Las aperturas desde enlaces QR ya están incluidas en el total. WebXR solo informa de sesiones compatibles. Estos datos no indican clientes únicos ni ventas.'}));
  if(site)dashboard.prepend(el('button',{class:'btn ghost small',text:'Volver a restaurantes',onclick:route}));
  return dashboard;
}
/* ---------------- Cuestionarios ---------------- */

const FEEDBACK_LABELS = {
  nombre: 'Nombre', local: 'Local', ciudad: 'Distrito o ciudad', tipo: 'Tipo', platos: 'Nº de platos', interes: 'Interés (1–5)', platos_3d: 'Platos que digitalizaría',
  precio: 'Pagaría al mes', piloto: 'Quiere piloto', comentarios: 'Comentarios', contacto: 'Contacto', consentimiento: 'Consentimiento',
};

async function renderFeedback() {
  const list = await api('/api/admin/feedback');
  const wrap = el('section', {},
    el('div', { class: 'head' },
      el('div', {}, el('h1', { text: 'Cuestionarios' }), el('span', { class: 'muted', text: `${list.length} respuestas` })),
      el('a', { class: 'btn ghost small', href: '/restaurantes.html', target: '_blank', rel: 'noopener', text: 'Abrir página de venta' })),
  );
  if (!list.length) {
    wrap.append(el('p', { class: 'card muted', text: 'Aún no hay respuestas. Comparte la página de venta con los locales que visites.' }));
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

async function restaurantCard() {
  const s = await api('/api/admin/settings');
  const name = el('input', { type: 'text', value: s.name, maxlength: 80 });
  const tagline = el('input', { type: 'text', value: s.tagline, maxlength: 140 });
  const demo = el('input', { type: 'checkbox', checked: s.demo });
  const currency = el('select', {}, Object.entries(CURRENCY_NAMES).map(([value, text]) => el('option', { value, text, selected: s.currency === value })));
  const priceNote = el('input', { type: 'text', value: s.priceNote, maxlength: 160, placeholder: 'Precios con IGV. Recargo al consumo del 10 % incluido.' });
  const msg = el('div');
  const save = el('button', { class: 'btn', type: 'submit', text: 'Guardar' });
  const form = el('form', { class: 'card grid' },
    el('h2', { text: 'Restaurante' }),
    field('Nombre', name), field('Subtítulo', tagline),
    field('Moneda de los precios', currency, 'Cambia solo la moneda: los números de tus precios se quedan igual.'),
    field('Nota sobre los precios (opcional)', priceNote, 'En Perú el precio de la carta debe ser el final. Si cobras recargo al consumo, dilo aquí.'),
    el('label', { class: 'check' }, demo, 'Mostrar aviso «carta de demostración»'),
    msg,
    el('div', { class: 'row end' }, save),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.replaceChildren();
    save.disabled = true;
    try {
      await api('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.value, tagline: tagline.value, demo: demo.checked, currency: currency.value, priceNote: priceNote.value }) });
      msg.append(notice('ok', 'Guardado.'));
    } catch (err) { msg.append(notice('error', err.message)); }
    save.disabled = false;
    if (!isAdmin()) showBrand(name.value);
  });
  return form;
}

async function qrCard() {
  const mesa = el('input', { type: 'text', placeholder: 'Ej.: 4 (vacío = carta general)', maxlength: 10, pattern: '[A-Za-z0-9_-]*' });
  const img = el('img', { alt: 'Código QR', src: '/api/admin/qr' });
  const link = el('a', { class: 'btn ghost small', href: '/api/admin/qr', download: 'qr-carta.png', text: 'Descargar PNG' });
  const {url}=await api('/api/admin/qr/link');
  const svg=el('a',{class:'btn ghost small',text:'SVG para imprenta'});
  const urlText=el('input',{type:'text',readonly:true,'aria-label':'Enlace permanente'});
  const copy=el('button',{class:'btn small',text:'Copiar enlace',onclick:async()=>{
    try { await navigator.clipboard.writeText(urlText.value); copy.textContent='Copiado'; }
    catch { urlText.select(); copy.textContent='Copia el texto seleccionado'; }
  }});
  const update=()=>{
    const m=mesa.value.trim();
    const valid=!m || /^[A-Za-z0-9_-]{1,10}$/.test(m);
    mesa.setCustomValidity(valid?'':'Usa letras sin tildes, números o guiones.');
    for(const node of [img,link,svg,urlText,copy])node.hidden=!valid;
    if(!valid){mesa.reportValidity();return;}
    const q=m?'?mesa='+encodeURIComponent(m):'';
    const filename='qr-'+(siteRoot.slice(3)||'carta')+(m?'-mesa-'+m:'');
    img.src=link.href=siteRoot+'/api/admin/qr'+q;
    svg.href=link.href+(m?'&':'?')+'format=svg';
    link.download=filename+'.png';
    svg.download=filename+'.svg';
    urlText.value=url+q;
    copy.textContent='Copiar enlace';
  };
  mesa.addEventListener('input',update);
  update();
  for (const a of [link, svg]) a.addEventListener('click', markQr); // el paso «Pon el QR en tus mesas» queda hecho
  return el('div', { class: 'card grid qr' },
    el('h2', { text: 'QR de la carta' }),
    field('Mesa', mesa, 'Cada mesa puede tener su QR; así ves desde qué mesa se abre la carta.'),
    el('p',{class:'hint',text:'Puedes cambiar platos, precios y diseño sin volver a imprimir el QR.'}),
    img, urlText, el('div', { class: 'row' }, link,svg,copy));
}

/** Contraseña, verificación en dos pasos y sesiones de quien ha entrado. */
async function accountCards() {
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
      await mantener(api); // los avisos se apuntan de nuevo solo en este dispositivo
      pwMsg.append(notice('ok', 'Contraseña cambiada. Se ha cerrado tu sesión en los demás dispositivos.'));
    } catch (err) { pwMsg.append(notice('error', err.message)); }
  });

  const sesMsg = el('div');
  const sesBtn = el('button', { class: 'btn ghost', type: 'button', text: 'Cerrar en los demás dispositivos', onclick: async () => {
    if (!await confirmDialog('¿Cerrar tu sesión en los demás dispositivos?', 'En este seguirás dentro. En los demás habrá que volver a entrar y dejarán de llegar los avisos.', 'Cerrar')) return;
    sesBtn.disabled = true;
    try { await api('/api/admin/sesiones/cerrar', { method: 'POST' }); await mantener(api); sesMsg.replaceChildren(notice('ok', 'Hecho. Solo queda abierta en este dispositivo.')); } catch (err) { sesMsg.replaceChildren(notice('error', err.message)); }
    sesBtn.disabled = false;
  } });
  const sesCard = el('div', { class: 'card grid' }, el('h2', { text: 'Tu sesión' }),
    el('p', { class: 'hint', text: 'Si pierdes un móvil o dejas el panel abierto en otro sitio, ciérralo desde aquí.' }), sesMsg, el('div', { class: 'row end' }, sesBtn));

  // Quien entra solo con Google no tiene contraseña aquí: su seguridad está en su cuenta de Google.
  const local = state.me?.password !== false;
  const access = local ? await twoFactorCard(cardCtx()) : el('div', { class: 'card grid' }, el('h2', { text: 'Tu acceso' }), el('p', { class: 'hint', text: `Entras con Google (${state.me.google}). La verificación en dos pasos se activa en tu cuenta de Google.` }));
  return [access, sesCard, local && pwForm];
}

/** «Ajustes y QR» de la administración: todo en una página. Los restaurantes lo tienen repartido en «QR» y «Más». */
async function renderSettings() {
  const ctx = cardCtx();
  const kiri = !siteRoot && (await kiriStatus())?.configured && renderKiriSettings();
  const cards = await Promise.all([qrCard(), avisosCard(ctx), restaurantCard(), renderLanguageSettings(), platesCard(ctx), accountCards(), activityCard(ctx), renderWorkerSettings(), kiri]);
  return el('section', { class: 'stack' }, el('h1', { text: 'Ajustes y QR' }), cards.flat());
}

/* ---------------- Escaneo 3D con KIRI Engine ---------------- */

const SCAN_TARGET = 60;   // fotos objetivo (KIRI pide 20–300; enviamos 20–100)
const SCAN_MIN = 20;
const SCAN_MAX = 100;
const FRAME_MAX_SIDE = 1920;

async function kiriStatus() {
  try { return await api('/api/admin/kiri'); } catch { return null; }
}

function scaledCanvas(source, w, h, maxSide = FRAME_MAX_SIDE) {
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c;
}
const toJpeg = (canvas, quality = 0.82) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));

async function workerStatus() {
  try { return await api('/api/admin/worker'); } catch { return null; }
}

function workerLine(w) {
  if(w?.central)return !w.paired?'Motor temporalmente no disponible.':w.online?'Conectado. Todo listo para escanear.':'Las capturas se guardarán en cola hasta que vuelva el motor.';
  if (!w?.paired) return 'Sin conectar. Genera una clave y ponla en Gastro IQ Motor.';
  if (w.online) return `Conectado ahora${w.machine?.name ? ` (${w.machine.name})` : ''}.`;
  return w.lastSeen ? `Apagado o sin conexión (visto por última vez ${new Date(w.lastSeen).toLocaleString('es-ES')}). Las grabaciones esperarán en cola.` : 'Clave creada, pero el ordenador aún no se ha conectado.';
}

/* ---------------- 3D: foto, varias fotos o vídeo (un paso) ---------------- */

const CAPTURE_MAX = 72;        // imágenes por plato (con 20+ se hace 3D real)
const VIDEO_FRAMES = 48;       // fotogramas que se sacan de un vídeo
const CAPTURE_SIDE = 2880;     // lado mayor de cada imagen subida: la textura del 3D real sale de ellas
const BATCH = 3;               // imágenes por petición: se suben mientras se siguen sacando
const PLATE_SIZES = [['Pequeño', 18], ['Normal', 26], ['Grande', 30]];

async function imageToJpeg(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bmp) throw new Error(`No se pudo leer «${file.name}». Usa fotos JPG, PNG o WebP.`);
  const blob = await toJpeg(scaledCanvas(bmp, bmp.width, bmp.height, CAPTURE_SIDE), .88);
  bmp.close?.();
  return blob;
}

// Se conserva una sola imagen grande y tres firmas pequeñas por tramo.
async function* videoFrames(file, n, onCount, bottle=false) {
  const v=document.createElement('video');
  v.muted=true; v.playsInline=true; v.preload='auto';
  v.style.cssText='position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.append(v);
  const url=URL.createObjectURL(file);
  const wait=(event,action)=>new Promise((ok,ko)=>{
    const finish=err=>{
      clearTimeout(timer);
      v.removeEventListener(event,success); v.removeEventListener('error',fail);
      if(err)ko(err); else ok();
    };
    const success=()=>finish(),fail=()=>finish(new Error('No se pudo leer el vídeo. Prueba a grabar con la cámara del panel.'));
    const timer=setTimeout(fail,15000);
    v.addEventListener(event,success);v.addEventListener('error',fail);
    try{action();}catch(e){finish(e);}
  });
  try {
    await wait('loadeddata',()=>{v.src=url;});
    if(!Number.isFinite(v.duration)||v.duration<=0)throw Error('Vídeo sin duración válida.');
    n=Math.min(n,Math.max(20,Math.round(v.duration*2)));
    onCount?.(n);
    const work=document.createElement('canvas'),side=work.width=work.height=160;
    const ctx=work.getContext('2d',{willReadFrequently:true}),history=[];
    const w=v.videoWidth,h=v.videoHeight,crop=Math.min(w,h)*(bottle ? .54 : .82);
    const seek=async time=>{
      if(v.currentTime!==time)await wait('seeked',()=>{v.currentTime=time;});
    };
    for(let i=0;i<n;i++){
      const candidates=[];
      for(const fraction of [.18,.5,.82]){
        const time=(i+fraction)*v.duration/n;
        await seek(time);
        const ch=bottle ? .86*h : crop,cw=bottle?Math.min(.64*w,.5*ch):crop;
        ctx.drawImage(v,(w-cw)/2,(h-ch)/2,cw,ch,0,0,side,side);
        const pixels=ctx.getImageData(0,0,side,side).data;
        const frame=medirVideo(pixels,side);
        if(frame){
          const {alert,factor}=diagnostico(pixels,side,bottle);
          candidates.push({...frame,time,alert,score:frame.score*factor});
          if(fraction===.5 && suficiente(candidates,history))break;
        }
      }
      const best=mejorVista(candidates,history);
      if(!best)continue;
      await seek(best.time);
      history.push(best);
      const canvas=scaledCanvas(v,w,h,CAPTURE_SIDE);
      const blob=await toJpeg(canvas,.88);
      canvas.width=canvas.height=1;
      if(!blob?.size)throw Error('No se pudo codificar el fotograma.');
      yield blob;
    }
  }finally{
    v.pause();v.removeAttribute('src');v.load();v.remove();URL.revokeObjectURL(url);
  }
}

const pickEvenly = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / n)]));

/**
 * Vídeo continuo por alturas. Solo se suben los mejores fotogramas.
 */

const canGuide = () => !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

async function askCompass() {
  // iOS pide permiso para la brújula y solo dentro de un toque del usuario.
  try {
    if (typeof DeviceOrientationEvent?.requestPermission === 'function') return (await DeviceOrientationEvent.requestPermission()) === 'granted';
  } catch { return false; }
  return 'DeviceOrientationEvent' in window;
}

async function* guidedCapture(compassOk, bottle = false) {
  const {sectors:GUIDE_SECTORS,tilts}=planCaptura(bottle);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } },
  }).catch((err) => {
    throw new Error(err?.name === 'NotAllowedError'
      ? 'Sin permiso para la cámara. Actívalo en los ajustes del navegador para esta web y vuelve a intentarlo.'
      : 'No se pudo abrir la cámara del móvil.');
  });
  await maximaResolucion(stream.getVideoTracks()[0]);
  const video = el('video', { class: 'guide-video', playsinline: '', muted: '', autoplay: '' });
  video.muted = true; video.playsInline = true; video.srcObject = stream;
  const work = document.createElement('canvas');
  const ring = el('div', { class: 'guide-ring', 'aria-hidden': 'true', hidden: !compassOk });
  const sectors = Array.from({ length: GUIDE_SECTORS }, (_, i) => {
    const s = el('span', { class: 'guide-sector' });
    s.style.transform = `rotate(${(i * 360) / GUIDE_SECTORS}deg)`;
    ring.append(s);
    return s;
  });
  const resolution=el('small');
  video.addEventListener('resize',()=>{
    const w=video.videoWidth,h=video.videoHeight,k=Math.min(1,CAPTURE_SIDE/Math.max(w,h));
    resolution.textContent=' · '+w+'×'+h+(k<1?' → '+Math.round(w*k)+'×'+Math.round(h*k):'');
  });
  const counter = el('strong', { class: 'guide-count', text: '0' });
  const loopTag = el('span', { class: 'guide-loop', text: bottle?'Fase 1 de 3 · Tapón y cuello':'Fase 1 de 3 · Superficie' });
  const tip = el('p', { class: 'guide-tip', text: 'Centra el producto y espera la cuenta atrás.' });
  const done = el('button', { class: 'btn accent', type: 'button', text: 'Empezar fase', disabled: true, hidden: true });
  const cancel = el('button', { class: 'btn ghost', type: 'button', text: 'Cancelar' });
  const manual = el('button', { class: 'btn ghost', type: 'button', text: 'Modo manual', hidden: true });
  const meter=el('progress',{class:'capture-meter',max:GUIDE_SECTORS,value:0,'aria-label':'Fotogramas guardados'});
  const angle=el('span'),signal=el('span',{text:'Buscando enfoque'});
  const target=el('div',{class:'guide-target','aria-hidden':'true'});
  const overlay = el('div', { class: bottle?'guide bottle-mode':'guide', role: 'dialog', 'aria-label': 'Escaneo guiado del plato' },
    video, target, ring,
    el('div', { class: 'guide-top' }, loopTag, el('div', {}, counter, resolution),meter),
    el('div', { class: 'guide-bottom' }, el('div',{class:'capture-stats'},angle,signal),tip, el('div', { class: 'row' }, cancel, manual, done)));
  document.body.append(overlay);
  document.body.classList.add('guide-open');
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* la pantalla puede apagarse */ }

  // Brújula (giro alrededor del plato) e inclinación del móvil (altura de la vuelta).
  let heading = null; let start = null; let tilt = null;
  const onOrient = (e) => {
    tilt = inclinacion(e.beta, e.gamma);
    const a = typeof e.webkitCompassHeading === 'number' ? e.webkitCompassHeading : (e.alpha == null ? null : 360 - e.alpha);
    if (!Number.isFinite(a) || a < 0) return;
    if (start == null) start = a;
    heading = (a - start + 360) % 360;
  };
  if (compassOk) window.addEventListener('deviceorientation', onOrient);

  const queue = []; let wake = null; let finished = false; let failure = null;
  const push = (item) => { queue.push(item); wake?.(); };
  cancel.onclick = () => { failure = new Error('Escaneo cancelado.'); finished = true; wake?.(); };

  const names=bottle?['Tapón y cuello','Etiqueta y cuerpo','Base y parte inferior']:['Superficie','Volumen','Borde y base'];
  const tips=bottle?['Mira desde arriba e incluye el tapón y la base.','Baja a la etiqueta y mantén la botella entera.','Baja casi al nivel de la mesa y conserva el tapón en pantalla.']:
    ['Desde arriba, deja margen alrededor del plato.','Baja a media altura y encaja el plato en el óvalo.','Baja casi a ras de mesa para ver el borde y el pie.'];
  const LOOPS=names.map((name,i)=>({label:'Fase '+(i+1)+' de 3 · '+name,tip:tips[i],tilt:tilts[i]}));
  const stage=el('div',{class:'phase-card',role:'status'});
  const stageTitle=el('strong'),instruction=el('span'),clock=el('b');
  stage.append(stageTitle,instruction,clock);
  overlay.append(stage);
  const sync=el('small',{class:'sync-count',text:'0 enviadas'});
  meter.after(sync);
  const selector=new Selector();
  const startedAt=performance.now();
  let loop=0,loopCount=0,busy=false,last=startedAt;
  let orbit,perSector,readySince=null,transition=true,checkpoint=false;
  let manualMode=!compassOk,armed=false;
  const range=()=>[90-tilts[loop][1],90-tilts[loop][0]].join('–')+'°';
  function refresh(){
    counter.textContent=manualMode?'Tramo '+Math.min(4,Math.floor((loopCount-(checkpoint?1:0))/6)+1)+'/4 · '+loopCount+'/'+SECTORES+' fotos':loopCount*360/SECTORES+'° / 360° · '+loopCount+'/'+SECTORES;
    meter.value=loopCount;
  }
  function phase(){
    orbit=new Orbit();perSector=orbit.covered;
    selector.reset();
    loopCount=0;readySince=null;transition=true;armed=false;checkpoint=false;
    start=null;heading=null;last=performance.now();
    overlay.dataset.phase=String(loop);
    for(const s of sectors){delete s.dataset.n;s.classList.remove('current','goal');}
    activeSector=destino=motionSample=null;fast=false;
    target.style.aspectRatio=bottle?'auto':String([1.05,1.42,2.8][loop]);
    loopTag.textContent=LOOPS[loop].label;
    stageTitle.textContent=loop?'✓ Fase '+loop+' terminada':'Prepara la primera vuelta';
    instruction.textContent=LOOPS[loop].label+' · '+range()+' sobre la mesa';
    clock.textContent=loop?'↓':'◎';stage.hidden=false;
    tip.textContent=tips[loop];
    done.hidden=true;manual.hidden=true;
    ring.hidden=manualMode;
    refresh();
  }
  function advance(){
    navigator.vibrate?.([100,75,100]);
    if(loop===2){finished=true;wake?.();return;}
    loop++;phase();
  }
  function useManual(){
    manualMode=true;manual.hidden=true;ring.hidden=true;readySince=null;
    window.removeEventListener('deviceorientation',onOrient);
    selector.best=null;tilt=heading=null;
    refresh();
    if(loopCount===SECTORES)requestConfirmation();
  }
  manual.onclick=useManual;
  function requestConfirmation(){
    checkpoint=true;selector.best=null;refresh();
    done.hidden=done.disabled=false;
    done.textContent=loopCount===SECTORES?'He vuelto al inicio':'Confirmar ¼';
    tip.textContent=loopCount===SECTORES?'Cobertura sin verificar. Vuelve al punto inicial y confirma solo si rodeaste todo el objeto.':
      'Sin brújula. Confirma al llegar al '+loopCount/6+'º cuarto de vuelta o continúa caminando hasta la marca.';
    guideStatus('Confirmación manual');
  }
  done.onclick=()=>{
    if(transition){armed=true;done.hidden=true;return;}
    if(!checkpoint)return;
    checkpoint=false;done.hidden=true;refresh();
    if(loopCount===SECTORES)advance();
    else tip.textContent='Avanza otro cuarto de vuelta en el mismo sentido.';
  };
  if(bottle){
    target.style.borderRadius='18%';target.style.width='min(41vw,29vh)';target.style.height='62vh';
  }
  // Se analiza el flujo local sin crear un archivo de vídeo ni capturar audio.
  const winnerCanvas = document.createElement('canvas');
  const side = work.width = work.height = 160;
  const ctx = work.getContext('2d', { willReadFrequently:true });
  let motionSample=null,fast=false;
  let lastSample=-Infinity,activeSector=null,destino=null;
  const guideStatus=(text,ok=false)=>{
    if(signal.textContent!==text)signal.textContent=text;
    const status=ok?'ok':'wait';
    if(overlay.dataset.status!==status)overlay.dataset.status=status;
  };
  phase();
  let lastTime = -1;
  const tick = async () => {
    if (finished || busy || !video.videoWidth) return;

    const now = performance.now();
    if (now-lastSample<65 || video.readyState < 2 || lastTime === video.currentTime) return;
    lastSample=now;
    lastTime = video.currentTime;
    const conf=LOOPS[loop];
    if(!manualMode && (heading==null||tilt==null) && now-last>2500 && !loopCount)useManual();
    if(!manualMode && now-last>6500 && !busy)manual.hidden=false;
    if(checkpoint)return;
    const valid=manualMode || (tilt!=null && tilt>=conf.tilt[0] && tilt<=conf.tilt[1]);
    angle.textContent=manualMode?'Manual · '+range():tilt==null?'Buscando inclinación':Math.round(90-tilt)+'° · objetivo '+range();
    if(transition){
      if(manualMode&&!armed){
        guideStatus('Sin brújula');
        tip.textContent=tips[loop]+' Haz cuatro cuartos de vuelta y confirma cada uno.';
        done.textContent='Empezar fase';done.hidden=done.disabled=false;
        return;
      }
      if(!valid||(!manualMode&&heading==null)){
        readySince=null;clock.textContent='↕';
        tip.textContent=tilt==null?tips[loop]:tilt<conf.tilt[0]?'Baja la cámara y apunta al centro.':'Sube la cámara y apunta al centro.';
        guideStatus('Ajusta la altura');return;
      }
      readySince??=now;
      const remaining=Math.ceil((3000-now+readySince)/1000);
      if(remaining>0){
        clock.textContent=String(remaining);guideStatus('Mantén la posición',true);return;
      }
      if(!manualMode){start=(start+heading)%360;heading=0;}
      transition=false;stage.hidden=true;last=now;manual.hidden=true;
      navigator.vibrate?.(60);
    }
    if(!manualMode&&heading==null){manual.hidden=false;guideStatus('Sin orientación');return;}
    const sector=manualMode?null:sectorDe(heading);
    if(loopCount===SECTORES){
      if(manualMode){requestConfirmation();return;}
      ctx.drawImage(video,...regionGuia(video.videoWidth,video.videoHeight,innerWidth,innerHeight,bottle),0,0,side,side);
      const current=medirVideo(ctx.getImageData(0,0,side,side).data,side);
      if(valid&&orbit.closure(heading,current?.signature)){advance();return;}
      guideStatus('Cierra la vuelta');
      const turn=(orbit.first*360/SECTORES-heading+360)%360;
      tip.textContent=Math.min(turn,360-turn)<=7?'Repite el encuadre inicial para confirmar el cierre.':'Regresa a la marca inicial · '+Math.round(Math.min(turn,360-turn))+'° '+(turn>180?'en sentido antihorario.':'en sentido horario.');
      sectors[orbit.first].classList.add('goal');
      return;
    }
    if(heading==null)fast=false;
    else if(!motionSample||now-motionSample.at>=400){
      fast=!!motionSample&&Math.abs((heading-motionSample.angle+540)%360-180)*1000/(now-motionSample.at)>32;
      motionSample={angle:heading,at:now};
    }
    if(sector!==activeSector){
      if(activeSector!=null)sectors[activeSector].classList.remove('current');
      if(sector!=null)sectors[sector].classList.add('current');
      activeSector=sector;
    }
    ring.hidden=sector==null;
    const pendiente=rumbo(perSector,sector);
    if(destino!==(pendiente?.destino??null)){
      if(destino!=null)sectors[destino].classList.remove('goal');
      destino=pendiente?.destino??null;
      if(destino!=null)sectors[destino].classList.add('goal');
    }
    const winner = selector.cerrar(now, valid ? sector : -1);
    if (winner && (manualMode || winner.sector!=null && !perSector[winner.sector])) {
      manual.hidden=true;
      busy = true;
      let blob;
      try { blob = await toJpeg(winnerCanvas, .88); }
      finally { busy = false; }
      if (finished) return;
      if (!blob?.size) throw new Error('No se pudo guardar el fotograma. Repite el escaneo.');
      selector.confirmar(winner);
      push(blob);
      last = now;
      loopCount++;
      if(!manualMode){
        orbit.add(winner.sector,winner.signature);
        sectors[winner.sector].dataset.n='2';
      }
      refresh();
      guideStatus('✓ Guardado',true);
      if(manualMode&&loopCount%6===0)requestConfirmation();
      return;
    }
    if (!valid) {
      guideStatus('Ajusta la inclinación');
      tip.textContent = tilt < conf.tilt[0] ? (conf.high||'Baja la cámara y apunta al centro.') : (conf.low||'Sube la cámara y apunta al centro.');
      return;
    }
    if (sector != null && perSector[sector]) {
      guideStatus('Zona cubierta',true);
      tip.textContent = pendiente
        ? 'Rodea el objeto unos '+pendiente.grados+'° en sentido '+pendiente.sentido+' hasta la marca amarilla.'
        : 'Sigue hacia los tramos sin marcar del círculo.';
      return;
    }
    const w = video.videoWidth, h = video.videoHeight;
    const region=regionGuia(w,h,window.innerWidth,window.innerHeight,bottle);
    ctx.drawImage(video,...region,0,0,side,side);
    const pixels=ctx.getImageData(0,0,side,side).data;
    let {alert,factor}=diagnostico(pixels,side,bottle);
    if(fast&&!alert){alert="Más despacio";factor*=.75;}
    if(!bottle&&!alert){
      const vw=window.innerWidth,vh=window.innerHeight,scale=Math.max(vw/w,vh/h);
      const span=Math.min(vw,.7*vh)/scale;
      ctx.drawImage(video,(w-span)/2,(h-span)/2-.05*vh/scale,span,span,0,0,side,side);
      ({alert,factor}=encuadrePlato(ctx.getImageData(0,0,side,side).data,side,loop));
    }
    const frame=medirVideo(pixels,side);
    if(frame)frame.score*=factor;
    // Un recorte sin reducir discrimina el desenfoque fino que desaparece en la miniatura.
    if(frame && w>=side && h>=side){
      ctx.drawImage(video,Math.floor((w-side)/2),Math.floor((h-side)/2),side,side,0,0,side,side);
      const detail=medirVideo(ctx.getImageData(0,0,side,side).data,side);
      if(detail)frame.score*=1+Math.min(.35,detail.score/100);
    }
    const result = selector.evaluar(frame,sector,now);
    if(sector!=null && ['calidad','repetido'].includes(result))sectors[sector].dataset.n='1';
    if (result === 'calidad') {
      guideStatus(alert||'Enfoca de nuevo');
      tip.textContent = 'Muévete más despacio y comprueba la luz y el enfoque.';
      return;
    }
    if (result === 'repetido') {
      guideStatus(alert||'Vista repetida');
      tip.textContent = 'Avanza un poco para cambiar de vista.';
      return;
    }
    guideStatus(alert||'Enfoque correcto',!alert);
    tip.textContent = alert==='Más despacio'?'Tarda unos 30 segundos en completar cada vuelta.':alert==='Evita reflejos'?'Usa luz difusa y evita apuntar al foco.':conf.tip;
    if (result !== 'guardar') return;
    const k = Math.min(1, CAPTURE_SIDE / Math.max(w,h));
    const width = Math.round(w*k), height = Math.round(h*k);
    if (winnerCanvas.width !== width || winnerCanvas.height !== height) {
      winnerCanvas.width = width;
      winnerCanvas.height = height;
    }
    winnerCanvas.getContext('2d').drawImage(video,0,0,width,height);
  };
  const fail = err => {
    if (finished) return;
    failure = err;
    finished = true;
    wake?.();
  };
  const interrupted = () => fail(new Error('Se interrumpió la cámara. Abre de nuevo el escaneo.'));
  stream.getVideoTracks()[0]?.addEventListener('ended', interrupted);
  video.addEventListener('error', interrupted);
  video.play().catch(interrupted);
  let callback;
  const sample = () => {
    if (finished) return;
    tick().catch(fail);
    callback = video.requestVideoFrameCallback(sample);
  };
  let timer;
  if (video.requestVideoFrameCallback) sample();
  else timer = setInterval(() => tick().catch(fail), 70);

  try {
    while (true) {
      if (queue.length) { yield queue.shift(); continue; }
      if (finished) break;
      await new Promise((r) => { wake = r; });
      wake = null;
    }
    if (failure) throw failure;
  } finally {
    finished = true;
    clearInterval(timer);
    if (callback != null) video.cancelVideoFrameCallback?.(callback);
    video.removeEventListener('error', interrupted);
    stream.getVideoTracks()[0]?.removeEventListener('ended', interrupted);
    window.removeEventListener('deviceorientation', onOrient);
    stream.getTracks().forEach((t) => t.stop());
    lock?.release?.().catch?.(() => {});
    overlay.remove();
    document.body.classList.remove('guide-open');
  }
}

/* ---------------- Envío de los escaneos: sigue en cualquier pantalla y al volver a abrir el panel ---------------- */

const recibido = (name, r, worker) => (r.engine === 'real'
  ? `Escaneo de «${name}» recibido (${r.frames} fotos). El 3D tarda unos minutos${worker?.online ? '' : ' desde que el motor se conecte'}. Te aparecerá en Platos para que lo revises antes de ponerlo en la carta.`
  : `Foto de «${name}» recibida. El 3D aproximado estará en un momento; lo verás en Platos para revisarlo.`);

let envios = null;
const barra = document.getElementById('envios');
const tarjetas = new Map(); // clave del envío → su tarjeta

async function gestorEnvios() {
  if (envios) return envios;
  const almacen = await almacenMovil();
  const con = async (path, opts, signal) => {
    const abort = new AbortController(), cancel = () => abort.abort(), timer = setTimeout(cancel, 90_000);
    signal?.addEventListener('abort', cancel, { once: true });
    try { return await api(path, { ...opts, signal: abort.signal }); } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
  };
  const captura = (id) => `/api/admin/capturas/${id}`;
  envios ??= crearEnvios({
    almacen, sitio: siteRoot, tanda: BATCH, alCambiar: pintarEnvio, alTerminar: envioHecho,
    red: {
      abrir: (id, completar) => con(`/api/admin/dishes/${encodeURIComponent(id)}/captura`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ completar: completar === true }) }),
      estado: (id) => con(captura(id)),
      fotos: (id, blobs, desde, signal) => {
        const fd = new FormData();
        fd.append('offset', String(desde));
        blobs.forEach((b, i) => fd.append('fotos', b, `foto-${desde + i + 1}.jpg`));
        return con(`${captura(id)}/fotos`, { method: 'POST', body: fd }, signal);
      },
      listo: (id, cuerpo, signal) => con(`${captura(id)}/listo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }, signal),
      cancelar: (id) => con(captura(id), { method: 'DELETE' }),
    },
  });
  envios.dura = almacen.dura;
  return envios;
}

function pintarEnvio(e) {
  const { ficha: f } = e, name = `«${f.plato.name}»`;
  if (['hecho', 'descartado', 'otra'].includes(e.estado)) { tarjetas.get(f.clave)?.remove(); tarjetas.delete(f.clave); return; }
  if (e.pintar) { e.pintar(); return; }
  const btn = (text, cls, fn) => el('button', { class: `btn small ${cls}`, type: 'button', text, onclick: fn });
  const quitar = btn('Descartar', 'ghost', async () => { if (await confirmDialog(`¿Descartar el escaneo de ${name}?`, 'Se borran sus fotos y tendrás que repetirlo.', 'Descartar')) envios.descartar(e); });
  const [texto, ...acciones] = e.estado === 'cortado' ? [`El escaneo de ${name} se cortó con ${f.total} fotos. Son suficientes para probar.`, btn('Enviar las que hay', 'accent', () => envios.seguir(e)), quitar]
    : e.estado === 'detenido' ? [`No se pudo enviar el escaneo de ${name}: ${e.error}`, !e.definitivo && btn('Reintentar', '', () => envios.seguir(e)), quitar]
      : [`${e.estado === 'sin-red' ? (e.lleno ? 'En espera: hay muchos escaneos por procesar. Seguirá solo' : 'Sin conexión. Seguirá solo') : 'Enviando'} · ${name} · ${f.enviadas} de ${f.total} fotos`, quitar];
  const card = el('div', { class: `notice ${e.estado === 'detenido' ? 'error' : e.estado === 'enviando' ? 'info' : 'warn'} envio` }, el('span', { text: texto }), el('div', { class: 'row' }, acciones),
    el('div', { class: 'progress' }, el('span', { style: `width:${Math.round(f.enviadas / Math.max(1, f.total) * 100)}%` })));
  // Mientras llegan tandas solo cambian el texto y la barra: el botón no se mueve bajo el dedo.
  const old = tarjetas.get(f.clave);
  if (old && old.dataset.estado === e.estado) { old.firstChild.textContent = texto; old.lastChild.firstChild.style.width = card.lastChild.firstChild.style.width; return; }
  card.dataset.estado = e.estado;
  if (old) old.replaceWith(card); else barra.append(card);
  tarjetas.set(f.clave, card);
}

async function envioHecho(e, r) {
  const worker = await workerStatus();
  const card = notice('ok', recibido(e.ficha.plato.name, r, worker));
  const offer = await ofrecer({ el, api, notice });
  if (offer) card.append(offer);
  card.append(el('button', { class: 'btn ghost small', type: 'button', text: 'Cerrar', onclick: () => card.remove() }));
  barra.append(card);
  e.alAcabar?.();
  // Si está en la lista, que aparezca «en cola» sin tener que recargar.
  if (document.querySelector('[data-lista="platos"]') && !document.querySelector('dialog[open]')) view.lastElementChild.replaceWith(await renderDishes());
}

/** Al entrar: continúa con lo que quedó a medias en este móvil. */
async function retomarEnvios() {
  try {
    const { perdidos } = await (await gestorEnvios()).reanudar();
    for (const e of perdidos) {
      const card = notice('warn', `El escaneo de «${e.ficha.plato.name}» se cortó antes de tener vistas suficientes. Hay que repetirlo.`);
      card.append(el('button', { class: 'btn ghost small', type: 'button', text: 'Entendido', onclick: () => card.remove() }));
      barra.append(card);
    }
  } catch (err) { console.warn('[envíos]', err); }
}
window.addEventListener('beforeunload', (e) => {
  const fuera = [...(envios?.vivos.values() || [])].some((x) => ['enviando', 'sin-red'].includes(x.estado) && (!x.ficha.lista || !envios.dura));
  if (fuera) { e.preventDefault(); e.returnValue = ''; } // solo se pierde lo que aún se está fotografiando o no se pudo guardar
});

/** Lo que mide de verdad la línea de 10 cm del tapete impreso. Se pregunta una vez por móvil. */
const savedScale = () => { try { return localStorage.getItem('giq_tapete') || '10'; } catch { return '10'; } };

/** Completar un 3D que ya existe: por zonas y con pocas fotos, o recalcularlo con las que hay. */
function mejorar3d(dish) {
  const volver = async (flash) => { state.tab = 'platos'; shell(await renderDishes(flash)); window.scrollTo({ top: 0 }); };
  return renderCompletar(dish, { el, api, notice, shell, loadViewer, puedeCamara: canGuide(), volver,
    fotos: async (vistas) => {
      const scan = await (await gestorEnvios()).nuevo({ id: dish.id, name: dish.name, completar: true });
      const meta = {};
      scan.envio.pintar = () => { const tag = document.querySelector('.guide .sync-count'); if (tag) tag.textContent = scan.envio.estado === 'sin-red' ? 'Sin conexión' : `${scan.envio.ficha.enviadas} enviadas`; };
      try {
        for await (const blob of matCapture({ el, toJpeg, meta, solo: vistas })) await scan.add(blob, { basta: meta.basta === true });
        scan.envio.pintar = null;
        await scan.lista({});
      } catch (err) { scan.envio.pintar = null; await scan.cancelar(); throw err; }
      await volver(notice('ok', 'Fotos guardadas. Se envían solas y se unen a las que ya había. Te avisaremos cuando puedas comparar el resultado.'));
    } });
}

async function renderScan(dish) {
  state.tab = 'platos'; // al terminar o cancelar se vuelve a la lista
  const [worker, kiri] = await Promise.all([workerStatus(), kiriStatus()]);
  const advanced = !worker?.central && (kiri?.configured || /meshroom/i.test(worker?.machine?.engine || ''));
  const msg = el('div');
  let dimensions;

  // ---- Plato con tapete: el camino normal. El tamaño lo mide el tapete, no se pregunta. ----
  const plate = el('input', { type: 'radio', name: 'scanKind', value: 'plate', checked: true });
  const bottle = el('input', { type: 'radio', name: 'scanKind', value: 'bottle' });
  const modes = el('fieldset', { class: 'capture-kinds' },
    el('legend', { text: '¿Qué vas a escanear?' }),
    el('label', {}, plate, el('span', { text: 'Plato de comida' })),
    el('label', {}, bottle, el('span', { text: 'Botella' })));
  const pdf = (name, text) => el('a', { class: 'btn ghost small', href: `/tapete/${name}.pdf`, target: '_blank', rel: 'noopener', text });
  const scale = el('input', { type: 'text', inputmode: 'decimal', value: savedScale().replace('.', ','), size: 5 });
  const scaleNote = el('small', { class: 'hint' });
  const readScale = () => {
    const k = escalaImpresa(scale.value);
    scaleNote.textContent = k ? (Math.abs(k - 1) < 0.004 ? 'Tamaño correcto.' : 'Se corregirá el tamaño del 3D.') : 'Mide otra vez: debería estar entre 8,5 y 11,5 cm. Si no, reimprime al 100 %.';
    if (k) try { localStorage.setItem('giq_tapete', String(k * 10)); } catch { /* sin almacenamiento */ }
    return k;
  };
  scale.addEventListener('input', readScale);
  const matCard = el('div', { class: 'grid' },
    el('ol', { class: 'steps' },
      el('li', {}, el('strong', { text: 'Imprime el tapete (solo la primera vez). ' }), 'A2 en una copistería, o dos hojas A3 unidas por la línea. El A3 sencillo vale para platos de hasta 22 cm.',
        el('div', { class: 'row' }, pdf('tapete-A2', 'PDF A2'), pdf('tapete-A2-en-dos-hojas-A3', 'A2 en dos hojas A3'), pdf('tapete-A3', 'PDF A3'))),
      el('li', {}, el('strong', { text: 'Pon el plato en el centro. ' }), 'El lado más bonito, hacia la palabra «FRENTE». Luz de día o suave, sin sombras fuertes ni flash.'),
      el('li', {}, el('strong', { text: 'Pulsa Escanear y rodea el plato despacio. ' }), 'Las fotos se hacen solas: primero desde arriba, luego a media altura y por último casi a ras de mesa. Tarda unos dos minutos. No muevas el plato.')),
    el('details', {}, el('summary', { text: 'Comprobar el tamaño de impresión' }),
      el('label', {}, '¿Cuántos centímetros mide la línea de «10,0 cm» del papel?', scale), scaleNote));

  // ---- Plato sin tapete: solo si no se puede imprimir. ----
  let widthCm = dish.dimensions?.widthCm || 26;
  const sizes = [...PLATE_SIZES];
  if (!sizes.some(([, cm]) => cm === widthCm)) sizes.unshift([`Actual (${String(widthCm).replace('.', ',')} cm)`, widthCm]);
  const sizeBtns = sizes.map(([label, cm]) => el('button', {
    type: 'button', class: 'seg-btn', 'aria-pressed': String(cm === widthCm), text: cm === widthCm || label.startsWith('Actual') ? label : `${label} · ${cm} cm`,
    onclick: (e) => { widthCm = cm; sizeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); },
  }));
  const plainBtn = el('button', { class: 'btn light', type: 'button', text: 'Escanear sin tapete' });
  const plain = el('details', { class: 'plain-scan' }, el('summary', { text: 'No tengo el tapete' }),
    el('p', { class: 'hint', text: 'Puedes escanear igual, pero el borde del plato y el tamaño salen peor. Elige el tamaño del plato:' }),
    el('div', { class: 'seg' }, sizeBtns), plainBtn);

  // ---- Botella ----
  const measure = () => el('input', { type:'number', inputmode:'decimal', min:1, step:'any', placeholder:'cm' });
  const diameter = measure(), height = measure();
  const units=el('select',{},el('option',{value:'1',text:'Centímetros (cm)'}),el('option',{value:'10',text:'Milímetros (mm)'}));
  const preview=el('output',{class:'size-preview'});
  function showSize(){
    const d=diameter.valueAsNumber/Number(units.value),h=height.valueAsNumber/Number(units.value);
    diameter.placeholder=height.placeholder=units.value==='1'?'cm':'mm';
    preview.textContent=d>0&&h>0?'En mesa · Ø '+d+' × '+h+' cm'+(d>18||h>55?' · Revisa las unidades y mide el ancho, no el contorno.':''):'Mide de lado a lado por la parte más ancha.';
  }
  for(const input of [diameter,height,units])input.addEventListener('input',showSize);
  showSize();
  const bottleSize = el('div', { class:'grid', hidden:true },
    el('p', { class: 'lead', text: 'Haz tres vueltas con la botella quieta: tapón, etiqueta y base. Mantén la botella entera a la vista.' }),
    el('label', {}, 'Unidad de medida', units),
    el('label', {}, 'Diámetro máximo del cuerpo', diameter),
    el('label', {}, 'Altura hasta el tapón', height),preview,
    el('p', { class:'hint', text:'Solo envases redondos de pie. Usa luz suave y evita reflejos. En vidrio transparente pueden faltar detalles.' }));

  const advancedBtn = advanced ? el('button', { class: 'btn ghost small', type: 'button', text: 'Grabar una vuelta con Meshroom o KIRI (avanzado)', onclick: () => renderRecording(dish) }) : null;
  const guideBtn = canGuide()
    ? el('button', { class: 'btn accent big-choice wide', type: 'button' }, el('span', { class: 'scan-icon', 'aria-hidden':'true' }), el('span', { text: 'Escanear' }))
    : null;
  const engineLine = el('p', { class: 'hint', text: workerLine(worker) });
  const updateGuide = () => {
    const active = bottle.checked;
    matCard.hidden = plain.hidden = active;
    bottleSize.hidden = !active;
    msg.replaceChildren();
    if (active && !worker?.machine?.bottle) msg.append(notice('warn', 'El escaneo de botellas no está disponible en este momento.'));
  };
  /** Medidas y modo del escaneo, o undefined si falta algo. */
  function preparar(conTapete) {
    if (bottle.checked) {
      if (!worker?.machine?.bottle) { updateGuide(); return; }
      const d = diameter.valueAsNumber/Number(units.value), h = height.valueAsNumber/Number(units.value);
      if (!(d >= 1 && d <= 50 && h <= 150 && h/d >= 1.4 && h/d <= 9)) {
        msg.replaceChildren(notice('error', 'Comprueba el diámetro y la altura en centímetros. La altura debe ser entre 1,4 y 9 veces el diámetro.'));
        return;
      }
      dimensions = { bottle:true, widthCm:d, heightCm:h };
    } else if (conTapete) {
      const matScale = readScale();
      if (!matScale) { msg.replaceChildren(notice('error', scaleNote.textContent)); return; }
      dimensions = { matScale };
    } else dimensions = { widthCm };
    return true;
  }
  const videoFile=el('input',{type:'file',accept:'video/*',hidden:true});
  const importBtn=el('button',{type:'button',class:'btn ghost wide',text:'Usar un vídeo de la galería',onclick:()=>{
    if(preparar(true))videoFile.click();
  }});
  videoFile.onchange=()=>{
    const file=videoFile.files?.[0];videoFile.value='';
    if(file && preparar(true))prepare([file]);
  };
  async function sinTapete() {
    if (!preparar(false)) return;
    busy(true);
    const compassOk = await askCompass();
    prepare([], guidedCapture(compassOk, dimensions.bottle));
  }
  plainBtn.addEventListener('click', sinTapete);
  guideBtn?.addEventListener('click', async () => {
    if (bottle.checked) { sinTapete(); return; }
    if (!preparar(true)) return;
    busy(true);
    const meta = {};
    await prepare([], matCapture({ el, toJpeg, meta }), meta);
    // Eligió seguir sin tapete desde la cámara: se le enseña esa opción con sus tamaños.
    if (meta.sinTapete) { msg.replaceChildren(notice('info', 'Elige el tamaño del plato y pulsa «Escanear sin tapete».')); plain.open = true; plainBtn.scrollIntoView({ block: 'center' }); }
  });
  const thumbs = el('div', { class: 'thumbs' });
  const status = el('p', { class: 'scan-count' });
  const bar = el('span');
  const progress = el('div', { class: 'progress', hidden: true }, bar);
  modes.addEventListener('change', updateGuide);
  updateGuide();
  const busy = (on) => {
    if(advancedBtn)advancedBtn.disabled=on;
    importBtn.disabled=modes.disabled=on;
    for(const input of [diameter,height,units,plainBtn,scale,...sizeBtns])input.disabled=on;
    if (guideBtn) guideBtn.disabled=on;
  };

  let expected = 0; // imágenes que se esperan (se ajusta al conocer la duración del vídeo)
  // Todas las imágenes (de fotos o de vídeo), una a una, para subirlas en cuanto están listas.
  async function* frameSource(list) {
    const videos = list.filter((f) => f.type.startsWith('video/'));
    const cap=bottle.checked?60:CAPTURE_MAX;
    const images = pickEvenly(list.filter((f) => !f.type.startsWith('video/')), cap);
    for (const f of images) yield await imageToJpeg(f);
    let room = cap - images.length;
    expected = images.length;
    for (let k = 0; k < videos.length && room > 0; k++) {
      const n = Math.min(room, Math.max(20, Math.floor(VIDEO_FRAMES / videos.length)));
      let real = n;
      yield* videoFrames(videos[k], n, (c) => { real = c; expected += c; },dimensions?.bottle);
      room -= real;
    }
  }

  async function prepare(files, live = null, meta = null) {
    msg.replaceChildren();
    const list = [...(files || [])];
    if (!list.length && !live) return;
    busy(true);
    thumbs.replaceChildren();
    progress.hidden = false; bar.style.width = '0%';
    const isVideo = !!live || list.some((f) => f.type.startsWith('video/'));
    expected = meta ? OBJETIVO : live ? planCaptura(bottle.checked).target : Math.min(bottle.checked?60:CAPTURE_MAX, list.filter((f) => !f.type.startsWith('video/')).length + (isVideo ? VIDEO_FRAMES : 0));
    const datos = (mat) => ({ ...dimensions, mat: mat || undefined, matScale: mat ? dimensions.matScale : undefined, widthCm: mat ? undefined : dimensions.widthCm ?? (dimensions.bottle ? undefined : widthCm) });
    let scan, made = 0;
    try {
      scan = await (await gestorEnvios()).nuevo(dish, datos(null));
      // El avance del envío se ve dentro de la cámara; la barra general queda para después.
      const show = () => {
        const f = scan.envio.ficha, red = scan.envio.estado === 'sin-red' ? (scan.envio.lleno ? 'Guardadas en el móvil' : 'Sin conexión') : `${f.enviadas} enviadas`;
        status.textContent = `${made}/${expected} capturadas · ${red}`;
        const tag = document.querySelector('.guide .sync-count');
        if (tag) tag.textContent = red;
        bar.style.width = `${Math.round(made / Math.max(expected, 1) * 100)}%`;
      };
      scan.envio.pintar = show;
      const muestra = [];
      for await (const blob of (live || frameSource(list))) {
        await scan.add(blob, meta ? { basta: meta.basta === true, cuerpo: datos(meta.mat) } : undefined);
        if (!live && muestra.length < 6 && made % 6 === 0) muestra.push(blob);
        made++; show();
      }
      if (isVideo && made < 20) throw Error('Se necesitan al menos 20 vistas distintas y nítidas. Repite el escaneo más despacio.');
      // Un vídeo de la galería también puede estar grabado sobre el tapete.
      if (!live && !dimensions.bottle) status.textContent = 'Comprobando el tapete…';
      const mat = meta?.mat || (!live && !dimensions.bottle ? await buscarTapete(muestra) : null);
      scan.envio.pintar = null;
      await scan.lista(datos(mat));
      await capturado(scan.envio);
    } catch (err) {
      if (scan) { scan.envio.pintar = null; await scan.cancelar(); }
      if (!meta?.sinTapete) msg.replaceChildren(notice('error', err.message));
      status.textContent = ''; progress.hidden = true;
      busy(false);
    }
  }

  /** Las fotos ya están a salvo en el móvil: se puede seguir usando el panel mientras se envían. */
  async function capturado(envio) {
    const back = state.returnTo;
    state.returnTo = null;
    const text = envios.dura ? 'Fotos guardadas en este móvil. Se envían solas: puedes seguir usando el panel. Si se cierra, el envío continúa al volver a abrirlo.' : 'Se están enviando las fotos. No cierres el panel hasta que termine.';
    if (!back) { state.tab = 'platos'; shell(await renderDishes(notice('ok', text))); window.scrollTo({ top: 0 }); return; }
    const link = el('a', { class: 'btn', href: back, text: '← Volver a la carta', hidden: envio.estado !== 'hecho' });
    envio.alAcabar = () => { link.hidden = false; };
    shell(el('section', { class: 'stack' }, notice('ok', text), link));
  }

  async function finished(r) {
    const done = notice('ok', recibido(dish.name, r, worker));
    const back = state.returnTo;
    state.returnTo = null;
    if (back) shell(el('section', { class: 'stack' }, done, el('a', { class: 'btn', href: back, text: '← Volver a la carta' })));
    else view.lastElementChild.replaceWith(await renderDishes(done));
  }

  // «Usar la foto que ya tiene»: sin subir nada.
  async function send() {
    busy(true);
    try {
      await finished(await api(`/api/admin/dishes/${encodeURIComponent(dish.id)}/scan-foto`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ widthCm }) }));
    } catch (err) {
      msg.replaceChildren(notice('error', err.message));
      busy(false);
    }
  }


  shell(el('section', { class: 'stack' },
    el('div', { class: 'head' },
      el('h1', { text: `3D de «${dish.name}»` }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Cancelar', onclick: leaveForm })),
    dish.reusable && dish.model && !dish.draft ? el('div', { class: 'card grid' }, el('p', { text: '¿El 3D que tienes está casi bien? No hace falta repetirlo entero.' }),
      el('button', { class: 'btn wide', type: 'button', text: dish.reusable.mat ? 'Completar con más fotos' : 'Mejorar el 3D que ya tienes', onclick: () => mejorar3d(dish) })) : null,
    el('div', { class: 'card grid scan-studio' },
      modes, matCard, bottleSize,
      guideBtn || notice('warn', 'Abre el panel en el móvil para usar la cámara.'),
      thumbs, progress, status, msg, engineLine, importBtn, videoFile, plain),
    advancedBtn,
  ));
}

async function renderRecording(dish) {
  const [info, worker] = await Promise.all([kiriStatus(), workerStatus()]);
  let engine = info?.configured && !worker?.paired ? 'kiri' : 'local';
  const frames = [];
  let stream = null; let timer = null;

  const stopCamera = () => {
    clearInterval(timer); timer = null;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
  };

  const width = el('input', { type: 'number', min: '1', max: '200', step: '0.1', inputmode: 'decimal', value: dish.dimensions?.widthCm ?? '' });
  const height = el('input', { type: 'number', min: '0.1', max: '100', step: '0.1', inputmode: 'decimal', value: dish.dimensions?.heightCm ?? '' });
  const video = el('video', { class: 'scan-video', playsinline: true, muted: true, autoplay: true, hidden: true });
  const counter = el('p', { class: 'scan-count', text: '' });
  const bar = el('span');
  const progress = el('div', { class: 'progress' }, bar);
  const msg = el('div');
  const send = el('button', { class: 'btn accent wide', type: 'button', text: '', disabled: true });
  const engineHint = el('p', { class: 'hint' });
  const setEngine = (value) => {
    engine = value;
    send.textContent = engine === 'kiri' ? 'Enviar a KIRI (1 crédito)' : 'Enviar a mi ordenador (gratis)';
    engineHint.textContent = engine === 'kiri'
      ? `${info.usedThisMonth} de ${info.monthlyLimit} escaneos este mes${info.balance !== null ? ` · ${info.balance} créditos en KIRI` : ''}. Cada escaneo gasta 1 crédito aunque salga mal.`
      : `Tu ordenador: ${workerLine(worker)} Las fotos se guardan hasta que tu ordenador las procesa y después se borran.`;
    update();
  };
  const engineChoice = el('div', { class: 'checks' },
    el('label', { class: 'check' }, el('input', { type: 'radio', name: 'engine', value: 'local', checked: engine === 'local', onchange: () => setEngine('local') }), 'Mi ordenador (gratis)'),
    el('label', { class: 'check' }, el('input', { type: 'radio', name: 'engine', value: 'kiri', checked: engine === 'kiri', disabled: !info?.configured, onchange: () => setEngine('kiri') }),
      info?.configured ? 'KIRI Engine (1 crédito)' : 'KIRI Engine (no conectado)'));
  const recBtn = el('button', { class: 'btn', type: 'button', text: '📹 Grabar con la cámara' });
  const videoInput = el('input', { type: 'file', accept: 'video/*', class: 'visually-hidden', id: 'scanVideo' });
  const reset = el('button', { class: 'btn ghost small', type: 'button', text: 'Empezar de nuevo', hidden: true });

  const update = () => {
    const n = frames.length;
    bar.style.width = `${Math.min(100, (n / SCAN_TARGET) * 100)}%`;
    counter.textContent = n ? `${n} fotos${n < SCAN_MIN ? ` · faltan ${SCAN_MIN - n} como mínimo` : n < SCAN_TARGET ? ' · sigue girando hasta completar la vuelta' : ' · ¡suficientes!'}` : '';
    send.disabled = n < SCAN_MIN || (engine === 'kiri' && !info?.configured);
    reset.hidden = n === 0;
  };

  async function grab() {
    if (!video.videoWidth || frames.length >= SCAN_MAX) return;
    frames.push(await toJpeg(scaledCanvas(video, video.videoWidth, video.videoHeight)));
    update();
    if (frames.length >= SCAN_MAX) stopRecording();
  }

  function stopRecording() {
    stopCamera();
    video.hidden = true;
    recBtn.textContent = '📹 Grabar otra vez';
    update();
  }

  recBtn.addEventListener('click', async () => {
    msg.replaceChildren();
    if (timer) { stopRecording(); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
    } catch {
      msg.append(notice('error', 'No se pudo abrir la cámara. Da permiso a la cámara en el navegador o usa «Usar un vídeo».'));
      return;
    }
    video.srcObject = stream;
    video.hidden = false;
    await video.play().catch(() => {});
    recBtn.textContent = '⏹ Terminar';
    timer = setInterval(grab, 1000); // una foto por segundo mientras rodeas el plato
  });

  videoInput.addEventListener('change', async () => {
    const file = videoInput.files[0];
    if (!file) return;
    msg.replaceChildren(notice('info', 'Sacando fotos del vídeo…'));
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.src = URL.createObjectURL(file);
    try {
      await new Promise((ok, ko) => { v.onloadeddata = ok; v.onerror = () => ko(new Error('formato')); });
      const n = Math.max(SCAN_MIN + 10, Math.min(SCAN_TARGET + 20, Math.round(v.duration)));
      frames.length = 0;
      for (let i = 0; i < n; i++) {
        await new Promise((ok) => { v.onseeked = ok; v.currentTime = ((i + 0.5) * v.duration) / n; });
        frames.push(await toJpeg(scaledCanvas(v, v.videoWidth, v.videoHeight)));
        update();
      }
      msg.replaceChildren(notice('ok', `Listas ${frames.length} fotos sacadas del vídeo.`));
    } catch {
      msg.replaceChildren(notice('error', 'Este navegador no puede leer ese vídeo. Prueba a grabar con la cámara desde aquí.'));
    } finally {
      URL.revokeObjectURL(v.src);
      videoInput.value = '';
    }
  });

  reset.addEventListener('click', () => { frames.length = 0; update(); });

  send.addEventListener('click', () => {
    msg.replaceChildren();
    if (!width.value) { msg.append(notice('error', 'Indica el diámetro (o lado mayor) real del plato en cm.')); width.focus(); return; }
    const data = new FormData();
    frames.forEach((b, i) => data.append('frames', b, `foto-${i + 1}.jpg`));
    data.set('widthCm', width.value);
    if (height.value) data.set('heightCm', height.value);
    data.set('engine', engine);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', scoped(`/api/admin/dishes/${encodeURIComponent(dish.id)}/scan`));
    send.disabled = true; recBtn.disabled = true;
    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = Math.round((ev.loaded / ev.total) * 100);
      counter.textContent = pct < 100 ? `Subiendo fotos… ${pct} %` : (engine === 'kiri' ? 'Enviando a KIRI…' : 'Guardando en la cola…');
    };
    xhr.onerror = () => { send.disabled = false; recBtn.disabled = false; msg.append(notice('error', 'Sin conexión. Inténtalo de nuevo.')); };
    xhr.onload = async () => {
      recBtn.disabled = false;
      let body = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* vacío */ }
      if (xhr.status === 401) return renderLogin('La sesión ha caducado.');
      if (xhr.status >= 400) { send.disabled = false; msg.append(notice('error', body.error || `Error ${xhr.status}`)); update(); return; }
      stopCamera();
      const back = state.returnTo;
      state.returnTo = null;
      const done = notice('ok', engine === 'kiri'
        ? `Enviado a KIRI. El modelo 3D de «${dish.name}» tardará unos minutos; se pondrá solo en la carta. Puedes cerrar esta pantalla.`
        : `Grabación guardada. Tu ordenador la procesará con Meshroom (suele tardar entre 10 y 40 minutos) y el modelo aparecerá solo en la carta. ${worker?.online ? '' : 'Ahora mismo tu ordenador no está conectado: enciéndelo y abre el motor 3D.'}`);
      if (back) { shell(el('section', { class: 'stack' }, done, el('a', { class: 'btn', href: back, text: '← Volver a la carta' }))); return; }
      view.lastElementChild.replaceWith(await renderDishes(done));
    };
    xhr.send(data);
  });

  const leave = () => { stopCamera(); leaveForm(); };

  const head = el('div', { class: 'head' },
    el('h1', { text: `Grabar una vuelta: ${dish.name}` }),
    el('button', { class: 'btn ghost small', type: 'button', text: 'Cancelar', onclick: leave }));

  shell(el('section', { class: 'stack' },
    head,
    el('div', { class: 'card grid' },
      el('h2', { text: '1. Mide el plato' }),
      el('div', { class: 'cols' }, field('Diámetro o lado mayor (cm)', width), field('Alto (cm)', height, 'Opcional'))),
    el('div', { class: 'card grid' },
      el('h2', { text: '2. Rodea el plato' }),
      el('div', { class: 'row' }, recBtn, el('label', { class: 'btn ghost', for: 'scanVideo', text: 'Usar un vídeo' }), videoInput, reset),
      video, progress, counter,
      el('ul', { class: 'tips' },
        el('li', { text: 'Plato quieto sobre una mesa con algo de textura; luz de ventana, sin flash.' }),
        el('li', { text: 'Da una vuelta completa despacio (≈ 1 minuto): primero a la altura del plato y luego desde más arriba.' }),
        el('li', { text: 'Que el plato se vea entero en todo momento. Se toma una foto por segundo.' }))),
    el('div', { class: 'card grid' },
      el('h2', { text: '3. ¿Quién genera el 3D?' }),
      engineChoice, engineHint,
      msg, el('div', { class: 'row end' }, send)),
  ));
  setEngine(engine);
}

const SCAN_LABEL = { enviando: ['Enviando fotos', 'warn'], en_cola: ['3D en cola', 'warn'], procesando: ['3D procesándose', 'warn'], fallido: ['Escaneo fallido', 'off'] };
const scanBadge = (d) => {
  const l = SCAN_LABEL[d.scanStatus];
  if (!l) return null;
  const who = d.scanEngine === 'ia' ? 'IA' : ['real','local'].includes(d.scanEngine) ? 'Motor 3D' : 'KIRI';
  return el('span', { class: `badge ${l[1]}`, title: d.scanError || '', text: ['fallido', 'enviando'].includes(d.scanStatus) ? l[0] : `${l[0]} (${who})` });
};

/* ---------------- Equipo (solo propietarios) ---------------- */

// Enlace de invitación: se comparte por WhatsApp, por correo o en mano. No se envía nada automáticamente.
function inviteBox(user, link, demo = false) {
  const input = el('input', { type: 'text', readonly: true, value: link, class: 'hex', 'aria-label': 'Enlace de invitación' });
  const copied = el('span', { class: 'hint' });
  const text = `Hola${user.name ? ` ${user.name}` : ''}, ${demo ? 'te doy acceso a la demo de Gastro IQ: podrás escanear platos y enseñarlos' : 'te doy acceso para editar la carta del restaurante'}. Abre este enlace para entrar (caduca en 7 días): ${link}`;
  return el('div', { class: 'notice ok stack invite-box' },
    el('strong', { text: `Enlace para ${user.email}` }),
    el('span', { text: 'Compártelo solo con esa persona. Sirve una vez y caduca en 7 días. ' + (state.google ? 'Podrá entrar con Google o crear una contraseña.' : 'Entrará siempre con su correo y la contraseña que cree.') }),
    input,
    el('div', { class: 'row' },
      el('button', { class: 'btn small', type: 'button', text: 'Copiar enlace', onclick: async () => {
        try { await navigator.clipboard.writeText(link); copied.textContent = 'Copiado'; } catch { input.select(); copied.textContent = 'Selecciónalo y cópialo'; }
      } }),
      el('a', { class: 'btn ghost small', href: `https://wa.me/?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener', text: 'Enviar por WhatsApp' }),
      el('a', { class: 'btn ghost small', href: `mailto:${user.email}?subject=${encodeURIComponent('Acceso a la carta')}&body=${encodeURIComponent(text)}`, text: 'Enviar por correo' }),
      copied));
}

async function renderTeam() {
  if (!state.me?.isOwner) return null;
  const box = el('div', { class: 'card grid' });
  const draw = async (flash) => {
    const { users } = await api('/api/admin/users');
    const email = el('input', { type: 'email', inputmode: 'email', required: true, maxlength: 254, placeholder: 'correo@ejemplo.com' });
    const name = el('input', { type: 'text', maxlength: 60, placeholder: 'Nombre (opcional)' });
    const owner = el('input', { type: 'checkbox' });
    const msg = el('div');
    const form = el('form', { class: 'grid' },
      el('div', { class: 'cols' }, field('Correo', email), field('Nombre', name)),
      siteRoot ? el('label', { class: 'check' }, owner, 'Propietario con gestión del equipo, diseño y ajustes') : null,
      msg,
      el('div', { class: 'row end' }, el('button', { class: 'btn', type: 'submit', text: 'Crear enlace de invitación' })));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.replaceChildren();
      try {
        const r = await api('/api/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.value, name: name.value, isOwner: owner.checked }) });
        await draw(inviteBox(r.user, r.link, !siteRoot));
      } catch (err) { msg.append(notice('error', err.message)); }
    });

    const rows = users.map((u) => {
      const status = u.status === 'activo'
        ? (u.lastLoginAt ? `Último acceso: ${new Date(u.lastLoginAt).toLocaleDateString('es-ES')}` : 'Activo')
        : `Invitación pendiente${u.inviteExpires ? ` · caduca el ${new Date(u.inviteExpires).toLocaleDateString('es-ES')}` : ''}`;
      const rowMsg = el('div');
      const actions = u.you ? [el('span', { class: 'badge', text: 'Tú' })] : [
        el('button', { class: 'btn ghost small', type: 'button', text: u.status === 'activo' ? 'Restablecer acceso' : 'Nuevo enlace', onclick: async () => {
          const ok = u.status !== 'activo' || await confirmDialog('¿Restablecer el acceso?', `Se cerrarán las sesiones de ${u.email} y su contraseña actual dejará de valer. Le darás un enlace nuevo para volver a entrar.`, 'Restablecer');
          if (!ok) return;
          try { const r = await api(`/api/admin/users/${u.id}/invite`, { method: 'POST' }); await draw(inviteBox(r.user, r.link, !siteRoot)); } catch (err) { rowMsg.replaceChildren(notice('error', err.message)); }
        } }),
        el('button', { class: 'btn ghost small', type: 'button', text: u.isOwner ? 'Cambiar a equipo' : 'Hacer propietario', onclick: async () => {
          try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isOwner: !u.isOwner }) }); await draw(); } catch (err) { rowMsg.replaceChildren(notice('error', err.message)); }
        } }),
        el('button', { class: 'btn danger small', type: 'button', text: 'Quitar acceso', onclick: async () => {
          if (!await confirmDialog('¿Quitar el acceso?', `${u.email} no podrá volver a entrar al panel y se cerrarán sus sesiones al momento.`, 'Quitar acceso')) return;
          try { await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); await draw(); } catch (err) { rowMsg.replaceChildren(notice('error', err.message)); }
        } }),
      ];
      return el('div', { class: 'member' },
        el('div', {},
          el('strong', { text: u.name || u.email }),
          u.name ? el('div', { class: 'hint', text: u.email }) : null,
          u.google ? el('div', { class: 'hint', text: `Entra con Google (${u.google})` }) : null,
          el('div', { class: 'badges' },
            el('span', { class: `badge${u.isOwner ? ' on' : ''}`, text: u.isOwner ? 'Propietario' : 'Equipo' }),
            el('span', { class: 'hint', text: status }))),
        el('div', { class: 'row' }, actions),
        rowMsg);
    });

    box.replaceChildren(...[
      el('h2', { text: siteRoot ? 'Equipo' : 'Comerciales de la demo' }),
      el('p', { class: 'hint', text: !siteRoot ? 'Escribe su correo, pulsa «Crear enlace de invitación» y envíaselo por WhatsApp. Podrá añadir platos, escanearlos en 3D y enseñar la carta. Solo verá y cambiará los platos que añada él, y no podrá eliminar ninguno. No verá tus restaurantes ni tus ajustes.' : 'Cada persona entra con su propia cuenta, y su sesión queda abierta 90 días en su móvil. El equipo puede gestionar platos y escaneos. Los propietarios también gestionan accesos y ajustes.' }),
      flash || null,
      ...(siteRoot ? [el('div', { class: 'stack' }, rows), el('h3', { text: 'Invitar a alguien' }), form]
        : [form, el('h3', { text: 'Quién tiene acceso' }), el('div', { class: 'stack' }, rows)]),
    ].filter(Boolean));
  };
  await draw();
  return box;
}

/* ---------------- Diseño de la carta ---------------- */

let themeLib = null;
const loadThemeLib = () => (themeLib ??= import('/theme.mjs'));

// Letras disponibles cargadas una vez en el panel, para ver cada una en su propio tipo.
async function ensurePanelFonts() {
  if (document.getElementById('giq-fonts')) return;
  const { fontFaces, FONTS } = await loadThemeLib();
  document.head.append(el('style', { id: 'giq-fonts', text: fontFaces(Object.keys(FONTS), '/fonts/') }));
}

async function renderDesign() {
  const lib = await loadThemeLib();
  await ensurePanelFonts();
  const [info, dishes] = await Promise.all([api('/api/admin/design'), api('/api/admin/dishes').catch(() => ({ dishes: [] }))]);
  const { FONTS, PRESETS, RADII, MOTIONS, normalizeTheme, presetTheme, checkTheme, contrast, mix, luminance } = lib;
  const family = (id) => (id === 'system' ? FONTS.system.fallback : `"GIQ ${FONTS[id].name}", ${FONTS[id].fallback}`);

  let saved = info.theme;
  let theme = { ...saved };
  const msg = el('div');
  const status = el('span', { class: 'hint', text: '' });

  /* Vista previa: la carta real en un marco, con el diseño aún sin guardar. */
  const firstDish = dishes.dishes?.find((d) => d.published && d.model) || dishes.dishes?.find((d) => d.published);
  const frame = el('iframe', { class: 'preview-frame', title: 'Vista previa de la carta', src: '/?vista=1' });
  const send = (replay = false) => frame.contentWindow?.postMessage({ type: 'giq-theme', theme, replay }, location.origin);
  frame.addEventListener('load', () => send(false));
  const pageBtns = [['/?vista=1', 'Carta'], [firstDish ? `/plato.html?id=${encodeURIComponent(firstDish.id)}&vista=1` : null, 'Ficha de un plato']]
    .filter(([src]) => src)
    .map(([src, label], i) => el('button', {
      type: 'button', class: 'seg-btn', 'aria-pressed': String(i === 0), text: label,
      onclick: (e) => { pageBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); frame.src = scoped(src); },
    }));
  const replayBtn = el('button', { type: 'button', class: 'btn ghost small', text: '▶ Ver animación', onclick: () => send(true) });
  const previewBox = el('div', { class: 'preview' },
    el('div', { class: 'row between' }, el('div', { class: 'seg' }, pageBtns), replayBtn),
    el('div', { class: 'phone' }, frame),
    el('p', { class: 'hint', text: 'Así la verán tus clientes. Puedes tocar los platos dentro de la vista previa.' }));

  /* Controles */
  const presetBtns = Object.entries(PRESETS).map(([id, p]) => el('button', {
    type: 'button', class: 'preset', 'data-id': id,
    style: `background:${p.bg};color:${p.text};border-color:${mix(p.bg, p.text, 0.2)}`,
    onclick: () => { theme = presetTheme(id); sync(true); },
  },
  el('span', { class: 'preset-name', text: p.name, style: `font-family:${family(p.headingFont)};font-weight:${FONTS[p.headingFont].weight}` }),
  el('span', { class: 'swatches' }, [p.surface, p.accent, p.text].map((c) => el('i', { style: `background:${c}` })))));

  const fontSelect = (key, onlyBody) => {
    const s = el('select', {}, Object.entries(FONTS).filter(([, f]) => !onlyBody || f.body)
      .map(([id, f]) => el('option', { value: id, text: f.name })));
    s.addEventListener('change', () => { theme[key] = s.value; sync(); });
    return s;
  };
  const headSel = fontSelect('headingFont', false);
  const bodySel = fontSelect('bodyFont', true);
  const sampleHead = el('div', { class: 'sample-head', text: 'Hamburguesa clásica' });
  const sampleBody = el('div', { class: 'sample-body', text: 'Ternera, cheddar y cebolla caramelizada · 13,50 €' });

  const COLORS = [['bg', 'Fondo'], ['surface', 'Tarjetas'], ['text', 'Texto'], ['accent', 'Color principal (botones)']];
  const colorInputs = Object.fromEntries(COLORS.map(([key]) => {
    const picker = el('input', { type: 'color', 'aria-label': key });
    const hex = el('input', { type: 'text', maxlength: 7, spellcheck: 'false', class: 'hex', 'aria-label': `${key} (código)` });
    picker.addEventListener('input', () => { theme[key] = picker.value; sync(); });
    hex.addEventListener('change', () => {
      const v = hex.value.trim().replace(/^([0-9a-f]{6})$/i, '#$1');
      if (/^#[0-9a-f]{6}$/i.test(v)) { theme[key] = v.toLowerCase(); sync(); } else hex.value = theme[key];
    });
    return [key, { picker, hex }];
  }));
  const checksBox = el('div', { class: 'stack' });
  // Arreglo automático: acerca el texto al negro o al blanco hasta que se lea bien sobre fondo y tarjetas.
  const fixBtn = el('button', { type: 'button', class: 'btn ghost small', text: 'Ajustar el texto para que se lea bien', onclick: () => {
    // Busca un contraste cómodo (7:1); si los colores no lo permiten, el mínimo (4,5:1).
    const target = luminance(theme.bg) < 0.2 ? '#ffffff' : '#000000';
    const ok = (c, min) => contrast(c, theme.bg) >= min && contrast(c, theme.surface) >= min;
    const steps = Array.from({ length: 21 }, (_, i) => mix(theme.text, target, i / 20));
    theme.text = steps.find((c) => ok(c, 7)) || steps.find((c) => ok(c, 4.5)) || target;
    sync();
  } });

  const segGroup = (options, key, onPick) => {
    const btns = Object.entries(options).map(([id, o]) => el('button', {
      type: 'button', class: 'seg-btn', 'data-id': id, text: o.name,
      onclick: () => { theme[key] = id; sync(false); onPick?.(); },
    }));
    return [el('div', { class: 'seg', role: 'group' }, btns), btns];
  };
  const [radiusSeg, radiusBtns] = segGroup(RADII, 'radius');
  const [motionSeg, motionBtns] = segGroup(MOTIONS, 'motion', () => setTimeout(() => send(true), 50));

  /* Logo */
  let logoUrl = info.logo;
  const logoImg = el('img', { class: 'logo-prev', alt: 'Logo actual' });
  const logoFile = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const logoDel = el('button', { type: 'button', class: 'btn ghost small', text: 'Quitar logo' });
  const logoMsg = el('div');
  const showLogo = () => { logoImg.hidden = !logoUrl; if (logoUrl) logoImg.src = `${scoped(logoUrl)}?v=${Date.now()}`; logoDel.hidden = !logoUrl; };
  logoFile.addEventListener('change', async () => {
    const file = logoFile.files?.[0];
    if (!file) return;
    logoMsg.replaceChildren(notice('info', 'Subiendo logo…'));
    const fd = new FormData();
    fd.append('photo', file);
    try {
      logoUrl = (await api('/api/admin/design/logo', { method: 'POST', body: fd })).logo;
      showLogo(); logoMsg.replaceChildren(notice('ok', 'Logo guardado.'));
      frame.contentWindow?.location.reload();
    } catch (err) { logoMsg.replaceChildren(notice('error', err.message)); }
    logoFile.value = '';
  });
  logoDel.addEventListener('click', async () => {
    try {
      logoUrl = (await api('/api/admin/design/logo', { method: 'DELETE' })).logo;
      showLogo(); logoMsg.replaceChildren(notice('ok', 'Logo quitado.'));
      frame.contentWindow?.location.reload();
    } catch (err) { logoMsg.replaceChildren(notice('error', err.message)); }
  });
  showLogo();

  /* Guardar */
  const saveBtn = el('button', { class: 'btn accent', type: 'button', text: 'Guardar' });
  const resetBtn = el('button', { class: 'btn ghost', type: 'button', text: 'Descartar', onclick: () => { theme = { ...saved }; sync(true); msg.replaceChildren(); } });
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    msg.replaceChildren();
    try {
      const r = await api('/api/admin/design', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(theme) });
      saved = r.theme; theme = { ...saved };
      sync(false);
      msg.replaceChildren(notice('ok', 'Diseño guardado. Tus clientes lo verán la próxima vez que abran la carta.'));
    } catch (err) { msg.replaceChildren(notice('error', err.message)); }
    saveBtn.disabled = false;
    sync(false);
  });

  // Refleja el estado en todos los controles y en la vista previa.
  function sync(replay = false) {
    theme = normalizeTheme(theme);
    presetBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === theme.preset)));
    headSel.value = theme.headingFont;
    bodySel.value = theme.bodyFont;
    sampleHead.style.fontFamily = family(theme.headingFont);
    sampleHead.style.fontWeight = FONTS[theme.headingFont].weight;
    sampleBody.style.fontFamily = family(theme.bodyFont);
    for (const [key, { picker, hex }] of Object.entries(colorInputs)) {
      picker.value = theme[key];
      if (document.activeElement !== hex) hex.value = theme[key];
    }
    radiusBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === theme.radius)));
    motionBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === theme.motion)));
    const { errors, warnings } = checkTheme(theme);
    checksBox.replaceChildren(
      ...errors.map((e) => notice('error', e.text)),
      ...warnings.map((w) => el('div', { class: 'notice warn', role: 'status', text: w.text })),
      ...(errors.length ? [el('div', {}, fixBtn)] : []),
    );
    const dirty = JSON.stringify(normalizeTheme(saved)) !== JSON.stringify(theme);
    saveBtn.disabled = !dirty || errors.length > 0;
    resetBtn.hidden = !dirty;
    status.textContent = errors.length ? 'Corrige los colores para poder guardar.' : dirty ? 'Cambios sin guardar' : 'Guardado';
    send(replay);
  }

  const controls = el('div', { class: 'stack' },
    el('div', { class: 'card grid' },
      el('h2', { text: 'Estilos listos' }),
      el('p', { class: 'hint', text: 'Elige uno como punto de partida. Después puedes cambiar la letra y los colores.' }),
      el('div', { class: 'presets' }, presetBtns)),
    el('div', { class: 'card grid' },
      el('h2', { text: 'Letra' }),
      el('div', { class: 'cols' }, field('Títulos', headSel), field('Textos', bodySel)),
      el('div', { class: 'sample' }, sampleHead, sampleBody),
      el('p', { class: 'hint', text: 'Las letras más decorativas solo se ofrecen para títulos. Precios y alérgenos mantienen siempre un tamaño mínimo legible.' })),
    el('div', { class: 'card grid' },
      el('h2', { text: 'Colores' }),
      el('div', { class: 'colors' }, COLORS.map(([key, label]) => el('label', { class: 'color-row' },
        colorInputs[key].picker, el('span', { text: label }), colorInputs[key].hex))),
      checksBox),
    el('div', { class: 'card grid' },
      el('h2', { text: 'Esquinas' }), radiusSeg,
      el('h2', { text: 'Movimiento al cargar' }), motionSeg,
      el('p', { class: 'hint', text: 'Los platos aparecen uno tras otro, las fotos se revelan al cargar y el modelo 3D gira unos segundos. Si el cliente tiene activado «reducir movimiento» en su móvil, no se anima nada.' })),
    el('div', { class: 'card grid' },
      el('h2', { text: 'Logo' }),
      logoImg,
      field('Subir logo (PNG con fondo transparente, JPG o WebP)', logoFile),
      el('div', { class: 'row' }, logoDel),
      logoMsg),
  );

  const peekBtn = el('button', { type: 'button', class: 'btn ghost peek', text: 'Vista previa', onclick: () => previewBox.scrollIntoView({ behavior: 'smooth', block: 'start' }) });
  const bar = el('div', { class: 'savebar' }, status, el('div', { class: 'row' }, peekBtn, resetBtn, saveBtn));
  sync(false);
  return el('section', {},
    el('h1', { text: 'Diseño de la carta' }),
    el('div', { class: 'design' }, previewBox, controls),
    msg,
    bar);
}

async function renderLanguageSettings() {
  const cfg = await api('/api/admin/languages');
  const data = await api('/api/admin/dishes');
  const msg = el('div');
  const boxes = cfg.supported.map((l) => el('label', { class: 'check' },
    el('input', { type: 'checkbox', value: l.code, checked: cfg.languages.includes(l.code), disabled: l.code === 'es' }), l.name));
  const others = cfg.languages.filter((c) => c !== 'es');

  const taglineInputs = others.map((code) => [code, el('input', { type: 'text', maxlength: 140, value: cfg.taglineI18n?.[code]?.text || '' })]);
  const catRows = data.categories.map((c) => [c, others.map((code) => [code, el('input', { type: 'text', maxlength: 60, value: c.i18n?.[code]?.name || '', 'aria-label': `${c.name} (${code})` })])]);

  const save = async () => {
    const languages = boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
    await api('/api/admin/languages', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      languages, taglineI18n: Object.fromEntries(taglineInputs.map(([code, i]) => [code, i.value])),
    }) });
    if (catRows.length && others.length) {
      await api('/api/admin/categories/i18n', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(catRows.map(([c, ins]) => [c.id, Object.fromEntries(ins.map(([code, i]) => [code, i.value]))]))) });
    }
  };

  const translateBtn = el('button', { class: 'btn', type: 'button', text: 'Traducir automáticamente lo que falta', disabled: !others.length });
  translateBtn.addEventListener('click', async () => {
    translateBtn.disabled = true;
    msg.replaceChildren(notice('info', 'Traduciendo… puede tardar un minuto.'));
    try {
      await save();
      const r = await api('/api/admin/translate-missing', { method: 'POST' });
      await ir(isAdmin() ? 'ajustes' : 'idiomas');
      view.lastElementChild.prepend(notice('ok', `Listo: ${r.translated} textos traducidos. Revísalos en cada plato (Editar → Traducciones).`));
    } catch (err) {
      msg.replaceChildren(notice('error', err.message));
      translateBtn.disabled = false;
    }
  });

  const form = el('form', { class: 'card grid' },
    el('h2', { text: 'Idiomas' }),
    el('p', { class: 'hint', text: 'La carta se abre en el idioma del móvil de cada cliente (si está activado aquí) y tiene un selector de idioma. Los textos de la interfaz y los alérgenos ya están traducidos; los de tus platos los escribes tú o usas la traducción automática gratuita y la revisas.' }),
    el('div', { class: 'checks' }, boxes),
    others.length ? el('details', {},
      el('summary', { text: 'Subtítulo y categorías traducidos' }),
      el('div', { class: 'grid' },
        taglineInputs.map(([code, i]) => field(`Subtítulo (${code.toUpperCase()})`, i)),
        catRows.map(([c, ins]) => el('fieldset', {}, el('legend', { text: c.name }), el('div', { class: 'cols' }, ins.map(([code, i]) => field(code.toUpperCase(), i))))))) : null,
    msg,
    el('div', { class: 'row end' }, translateBtn, el('button', { class: 'btn ghost', type: 'submit', text: 'Guardar' })),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await save(); await ir(isAdmin() ? 'ajustes' : 'idiomas'); view.lastElementChild.prepend(notice('ok', 'Idiomas guardados.')); }
    catch (err) { msg.replaceChildren(notice('error', err.message)); }
  });
  return form;
}

async function renderWorkerSettings() {
  const w = await workerStatus();
  if(!w && siteRoot)return notice('warn','No se pudo consultar el motor 3D. Recarga la página.');
  if(w?.central)return el('div',{class:'card grid'},el('h2',{text:'Motor 3D'}),
    el('p',{text:w.paired?workerLine(w):'Solicita al administrador que vuelva a vincular el motor.'}),
    el('p',{class:'muted',text:w.waiting+' en cola · '+w.processing+' en proceso'}));
  const msg = el('div');
  const card = el('div', { class: 'card grid' },
    el('h2', { text: 'Mi ordenador: escaneo 3D gratis' }),
    el('p', { class: 'hint', text: 'Configura Gastro IQ Motor 3D con la clave de este restaurante y la dirección ' + location.origin + siteRoot + '. Solo procesará los escaneos de esta carta.' }),
    el('p', { class: `badge ${w?.online ? 'on' : w?.paired ? 'warn' : ''}`, text: workerLine(w) }),
    w && (w.waiting || w.processing) ? el('p', { class: 'hint', text: `En cola: ${w.waiting} · procesándose: ${w.processing}` }) : null,
    msg,
    el('div', { class: 'row' },
      el('button', { class: 'btn', type: 'button', text: w?.paired ? 'Generar clave nueva' : 'Generar clave del ordenador', onclick: async () => {
        if (w?.paired && !await confirmDialog('¿Generar una clave nueva?', 'La clave anterior dejará de funcionar y tendrás que poner la nueva en el archivo .env del ordenador.', 'Generar')) return;
        try {
          const { token } = await api('/api/admin/worker/token', { method: 'POST' });
          const out = el('input', { type: 'text', readonly: true, value: token, class: 'mono' });
          msg.replaceChildren(el('div', { class: 'notice info grid' },
            el('b', { text: 'Copia esta clave ahora: no se volverá a mostrar.' }),
            out,
            el('div', { class: 'row' },
              el('button', { class: 'btn small', type: 'button', text: 'Copiar', onclick: async (e) => {
                const btn = e.currentTarget;
                try { await navigator.clipboard.writeText(token); btn.textContent = 'Copiada'; } catch { out.select(); }
              } })),
            el('span', { text: 'Pégala en el archivo .env de tu ordenador como GASTRO_WORKER_TOKEN=…' })));
          out.select();
        } catch (err) { msg.replaceChildren(notice('error', err.message)); }
      } }),
      w?.paired ? el('button', { class: 'btn ghost', type: 'button', text: 'Desconectar', onclick: async () => {
        if (!await confirmDialog('¿Desconectar tu ordenador?', 'La clave deja de funcionar. Las grabaciones en cola se mantienen.', 'Desconectar')) return;
        await api('/api/admin/worker/token', { method: 'DELETE' }).catch(() => {});
        route();
      } }) : null),
  );
  return card;
}

async function renderKiriSettings() {
  const info = await kiriStatus();
  const key = el('input', { type: 'password', autocomplete: 'off', placeholder: info?.configured ? `Guardada (${info.keyHint})` : 'kiri-…' });
  const limit = el('input', { type: 'number', min: '0', max: '500', step: '1', value: info?.monthlyLimit ?? 10 });
  const msg = el('div');
  const form = el('form', { class: 'card grid' },
    el('h2', { text: 'Escaneo 3D con KIRI Engine' }),
    el('p', { class: 'hint', text: info?.configured
      ? `Conectado. ${info.usedThisMonth} de ${info.monthlyLimit} escaneos este mes${info.balance !== null ? ` · ${info.balance} créditos disponibles` : ''}.`
      : 'Crea una cuenta de desarrollador en KIRI Engine, genera una clave de API (empieza por «kiri-») y pégala aquí. Al darte de alta KIRI regala créditos de prueba; cada escaneo gasta 1.' }),
    info?.fromEnv ? null : field('Clave de API de KIRI', key, info?.configured ? 'Déjalo vacío para mantener la actual.' : 'Se guarda cifrada y no se vuelve a mostrar.'),
    field('Máximo de escaneos al mes', limit, 'Freno de gasto: al llegar al límite no se envían más escaneos.'),
    el('a', { href: 'https://www.kiriengine.app/api', target: '_blank', rel: 'noopener', text: 'Abrir KIRI Engine API (crear cuenta y clave)' }),
    msg,
    el('div', { class: 'row end' },
      info?.configured && !info.fromEnv ? el('button', { class: 'btn ghost', type: 'button', text: 'Desconectar', onclick: async () => {
        if (!await confirmDialog('¿Desconectar KIRI?', 'Se borra la clave guardada. Los modelos ya creados se mantienen.', 'Desconectar')) return;
        try { await api('/api/admin/kiri', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: '' }) }); route(); }
        catch (err) { msg.replaceChildren(notice('error', err.message)); }
      } }) : null,
      el('button', { class: 'btn', type: 'submit', text: 'Guardar' })),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.replaceChildren(notice('info', 'Comprobando con KIRI…'));
    const body = { monthlyLimit: Number(limit.value) };
    if (key.value.trim()) body.apiKey = key.value.trim();
    try {
      await api('/api/admin/kiri', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      key.value = '';
      route();
    } catch (err) { msg.replaceChildren(notice('error', err.message)); }
  });
  return form;
}

/* ---------------- Arranque ---------------- */

// Enlaces desde la carta: /panel/#editar=<id>&volver=/plato.html?id=<id>  ·  /panel/#nuevo&volver=/
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const back = h.get('volver');
  return {
    code: h.get('codigo'),
    invite: h.get('invitacion'),
    edit: h.get('editar'),
    scan: h.get('escanear'),
    dishes: h.has('platos'),
    add: h.has('nuevo'),
    design: h.has('diseno'),
    back: back && back.startsWith(siteRoot + '/') && /^(?:index[.]html|plato[.]html)?(?:[?].*)?$/.test(back.slice(siteRoot.length+1)) ? back : null,
  };
}

/** En los locales, arriba va el nombre del restaurante. */
function showBrand(name) {
  document.getElementById('brandName').textContent = name || 'Mi carta';
  document.getElementById('brandTag').hidden = true;
}

async function start() {
  const s = await localFetch('/api/admin/session', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
  state.signup = s?.signup === true;
  state.google = s?.google === true;
  const qs = new URLSearchParams(location.search), why = ACCESO[qs.get('acceso')];
  if (why) history.replaceState(null, '', location.pathname + (qs.has('entrar') ? '?entrar' : '') + location.hash);
  if (!s) { view.replaceChildren(notice('error', 'No se puede conectar con el servidor. Si acaba de arrancar, espera un minuto y recarga.')); return; }
  if (!s.enabled) { view.replaceChildren(notice('error', 'El panel no está configurado en el servidor.')); return; }
  if(!siteRoot && location.search==='?registro'){renderSignup();return;}
  if(!siteRoot && qs.has('elegir')){await renderChoice();return;}
  if(!siteRoot && qs.has('entrar')){renderLogin(why);return;}
  const hash = readHash();
  if (hash.invite) { await renderInvite(hash.invite); return; }
  if (hash.code) { renderSetup(hash.code); return; }
  if (s.needsSetup) {
    view.replaceChildren(el('div', { class: 'card stack login' }, el('h1', { text: 'Activa tu panel' }), why && notice('info', why),
      el('p', { class: 'muted', text: `Abre el enlace de invitación que te han enviado${state.google && siteRoot ? ', o entra con Google si te invitaron con ese correo' : ' para crear tu cuenta'}.` }),
      state.google && siteRoot && googleButton()));
    return;
  }
  if (!s.loggedIn) { renderLogin(why); return; }
  state.me = s.user;
  state.tab = hash.dishes || isSeller() ? 'platos' : isAdmin() ? 'restaurantes' : 'inicio';
  if (hash.dishes) history.replaceState(null, '', location.pathname);
  retomarEnvios();
  mantener(api);
  if (!isAdmin()) api('/api/admin/settings').then((c) => showBrand(c.name)).catch(() => {});
  const who = document.getElementById('who');
  if (who) who.textContent = s.user?.name || s.user?.email || '';
  state.returnTo = hash.back;
  if (hash.scan) {
    history.replaceState(null, '', location.pathname);
    try {
      state.data = await api('/api/admin/dishes');
      const dish = state.data.dishes.find((d) => d.id === hash.scan);
      if (dish) { await renderScan(dish); return; }
    } catch { /* lista */ }
  }
  if (hash.edit || hash.add) {
    history.replaceState(null, '', location.pathname);
    try {
      [state.data, state.langs] = await Promise.all([api('/api/admin/dishes'), api('/api/admin/languages').catch(() => null)]);
      const dish = hash.edit ? state.data.dishes.find((d) => d.id === hash.edit) : null;
      if (hash.add || dish) { openForm(dish || undefined); return; }
    } catch { /* si falla, se muestra la lista */ }
  }
  if (hash.design && canDesign()) { history.replaceState(null, '', location.pathname); state.tab = 'diseno'; }
  route();
}

// Al tocar un aviso con el panel ya abierto se va a la lista, sin recargar.
navigator.serviceWorker?.addEventListener('message', ({ data }) => { if (data?.aviso && state.me && !document.body.classList.contains('guide-open')) { state.tab = data.aviso.endsWith('#platos') ? 'platos' : state.tab; route(); } });
start();

// Administración de plataforma. Los enlaces a los paneles exigen la cuenta del local.
async function restaurantsView() {
  const root = '/api/admin/restaurants';
  const write = (path, method, data) => api(root + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const list = el('div', { class: 'stack' }), backup = el('div');
  const message = el('div', { 'aria-live': 'polite' });
  const name = el('input', { type: 'text', required: true, maxlength: 80, placeholder: 'La Terraza' });
  const email = el('input', { required: true, type: 'email', autocomplete: 'off' });
  const slug = el('input', { type: 'text', required: true, minlength: 2, maxlength: 48, pattern: '[a-z0-9]+(?:-[a-z0-9]+)*', placeholder: 'la-terraza' });
  const create = el('button', { type: 'submit', class: 'btn', text: 'Crear e invitar' });
  const form = el('form', { class: 'card grid' },
    el('h2', { text: 'Nuevo restaurante' }), field('Nombre comercial', name),
    field('Dirección de la carta', slug, 'Se usará en el QR permanente. Por ejemplo, /r/la-terraza/'),
    field('Correo del propietario', email), el('div', { class: 'row end' }, create));
  let manual = false;
  slug.oninput = () => { manual = !!slug.value; };
  name.oninput = () => {
    if (!manual) slug.value = name.value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').slice(0,48).replace(/^-|-$/g, '');
  };
  async function run(button, action) {
    button.disabled = true;
    message.replaceChildren();
    try {
      message.append(await action());
      await refresh();
    } catch (error) { message.append(notice('error', error.message)); }
    finally { button.disabled = false; message.scrollIntoView({block:'nearest'}); }
  }
  form.onsubmit = event => {
    event.preventDefault();
    run(create, async () => {
      const payload = {name:name.value, slug:slug.value, email:email.value.trim()};
      const result = await write('', 'POST', payload);
      form.reset();
      manual = false;
      return inviteBox({email:payload.email}, result.link);
    });
  };
  const link = (href, text) => el('a', { class:'btn ghost small', href, text, target:'_blank', rel:'noopener' });
  function card(site) {
    const enable=!site.connected;
    const label=site.connected?'Desvincular motor':site.central?'Volver a vincular':'Vincular motor 3D';
    const motor=el('button',{class:'btn ghost small',text:label});
    motor.onclick=async()=>{
      if(!await confirmDialog(label+' · '+site.name, enable ?
        'El ordenador con la clave actual de Gastro IQ podrá descargar las capturas y publicar modelos de este local. Confirma que solo tu laptop tiene esa clave.' :
        'El ordenador central dejará de recibir los trabajos del local.',label))return;
      run(motor,async()=>{
        await write('/'+site.slug+'/motor','PUT',{enabled:enable});
        return notice('ok',site.name+(enable?' vinculado al motor central.':' desvinculado.'));
      });
    };
    const stats=el('button',{class:'btn small',text:'Estadísticas',onclick:async()=>{
      try { const page=await renderStats(site); if(stats.isConnected){ shell(page); window.scrollTo(0,0); } }
      catch(err){message.replaceChildren(notice('error',err.message));}
    }});
    const action = site.active ? 'Suspender' : 'Reactivar';
    const toggle = el('button', { class:'btn ghost small', text:action });
    toggle.onclick = async () => {
      if (!await confirmDialog(action+' '+site.name+'?', site.active ?
        'Se cerrarán las sesiones y el QR dejará de mostrar la carta. Se conservarán los datos.' :
        'La carta volverá a estar disponible con el mismo QR.', action)) return;
      run(toggle, async () => {
        await write('/'+site.slug, 'PATCH', {active:!site.active});
        return notice('ok', site.name + (site.active ? ' suspendido.' : ' reactivado.'));
      });
    };
    const owners = site.owners.map(owner => {
      const renew = el('button', {class:'btn ghost small', text:'Renovar invitación'});
      renew.onclick = async () => {
        if (!await confirmDialog('¿Renovar invitación?', 'El enlace anterior de '+owner.email+' quedará anulado.', 'Renovar')) return;
        run(renew, async () => inviteBox(owner, (await write('/'+site.slug+'/invite','POST',{id:owner.id})).link));
      };
      const reset = el('button', {class:'btn ghost small', text:'Restablecer acceso'});
      reset.onclick = async () => {
        if (!await confirmDialog('¿Restablecer el acceso?', owner.email+' tendrá que volver a entrar con el enlace nuevo: su contraseña actual y su verificación en dos pasos dejan de valer. Hazlo solo si te lo ha pedido esa persona.', 'Restablecer')) return;
        run(reset, async () => inviteBox(owner, (await write('/'+site.slug+'/invite','POST',{id:owner.id,reset:true})).link));
      };
      return el('div',{class:'row'}, el('span',{text:owner.email + (owner.activated ? ' · Propietario' : ' · Pendiente')}),
        site.active && (owner.activated ? reset : renew));
    });
    return el('article', {class:'card grid'},
      el('div',{class:'row'},el('h2',{text:site.name}),el('span',{class:site.active?'badge on':'badge',text:site.active?'Activo':'Suspendido'})),
      el('p',{class:'muted',text:'/r/'+site.slug+'/ · '+site.dishes+' platos publicados · '+site.members+' cuentas activadas'}),
      el('p',{text:'30 días · '+site.opens+' aperturas · '+site.clicks+' pulsaciones de AR'}),
      el('p',{class:'muted',text:(site.connected?'Motor central':site.central?'Motor pendiente de reconexión':'Sin motor central')+' · '+site.waiting+' en cola'}),
      owners, el('div',{class:'row'},stats,el('button',{class:'btn ghost small',text:'Consumo 3D',onclick:()=>openUsage(site.slug)}),site.active && motor,site.active && link(site.menu,'Ver carta'), site.active && link(site.panel,'Acceso del local'), toggle));
  }
  async function refresh() {
    const {restaurants, backup:copia} = await api(root);
    const dias = copia ? (Date.now() - new Date(copia.at)) / 86400_000 : null;
    backup.replaceChildren(copia && dias < 3 ? el('p', { class: 'hint', text: `Última copia de seguridad: ${dateUsage(copia.at)} · ${copia.files} archivos · ${bytesUsage(copia.bytes)}` })
      : notice('warn', copia ? `Hace ${Math.floor(dias)} días que no se guarda una copia de seguridad. Enciende la laptop y abre Gastro IQ Motor.` : 'Todavía no hay ninguna copia de seguridad. Se hace sola al abrir Gastro IQ Motor (0.19 o posterior) en la laptop.'));
    list.replaceChildren(...restaurants.map(card));
    if (!restaurants.length) list.append(el('p',{class:'muted',text:'Aquí aparecerá tu primer restaurante.'}));
  }
  await refresh();
  const company = (await api('/api/admin/restaurants/legal')).name;
  return el('section',{class:'stack'}, el('h1',{text:'Restaurantes'}), backup,
    company ? null : el('div', { class: 'notice warn row' }, el('span', { text: 'Faltan tus datos de responsable en la página de privacidad.' }), el('button', { class: 'btn small', type: 'button', text: 'Rellenar', onclick: () => { state.tab = 'empresa'; route(); } })),
    state.signup && el('div',{class:'card stack'},el('h2',{text:'Registro abierto'}),
      el('p',{class:'muted',text:'Comparte este enlace. Cada restaurante crea su carta y se conecta al motor central.'}),
      el('a',{href:'/registro',target:'_blank',rel:'noopener',text:location.origin+'/registro'}),
      el('button',{class:'btn accent',type:'button',text:'Copiar enlace de registro',onclick:async e=>{
        const btn=e.currentTarget;
        try{await navigator.clipboard.writeText(location.origin+'/registro');btn.textContent='Enlace copiado';}
        catch{message.replaceChildren(notice('info',location.origin+'/registro'));}
      }})),
    el('details',{class:'card',open:!state.signup||null},el('summary',{text:'Dar de alta un restaurante'}),form), message, list);
}

const usageLabels={models:'Modelos',mb:'Archivos (MB)',minutes:'Minutos',repeats:'Regeneraciones',watts:'Potencia media (W)',tariff:'Precio por kWh'};
const fmtUsage=(n,unit='')=>n==null?'—':Number(n).toLocaleString('es-ES',{maximumFractionDigits:2})+unit;
const dateUsage=d=>d?new Date(d).toLocaleString('es-ES',{dateStyle:'medium',timeStyle:'short'}):'—';
const bytesUsage=n=>n==null?'—':mb(Number(n));
const usageTable=(headers,rows)=>el('div',{class:'scroll'},el('table',{},
  el('thead',{},el('tr',{},headers.map(text=>el('th',{text})))),
  el('tbody',{},rows.map(row=>el('tr',{},row.map(v=>el('td',{},v??'—')))))));
const usageButton=(text,onclick)=>el('button',{type:'button',class:'btn small ghost',text,onclick});
function usageAlerts(r){
  return r.alerts.map(a=>notice(a.level===100?'error':'warn',r.name+' · '+usageLabels[a.key]+' al '+a.level+' % o más. El procesamiento sigue activo.'));
}
async function openUsage(slug){
  state.tab='consumo';
  const wait=el('p',{text:'Consultando producción…'});
  shell(wait);
  try{wait.replaceWith(await usagePage(slug));window.scrollTo(0,0);}
  catch(err){wait.replaceWith(notice('error',err.message));}
}
function usageLimits(r,path){
  const fields={};
  const form=el('form',{class:'grid'});
  const currency=el('select',{},['EUR','PEN'].map(c=>el('option',{value:c,text:c,selected:r.limits.currency===c})));
  for(const [key,label] of Object.entries(usageLabels)){
    const input=el('input',{type:'number',min:0,max:1e9,step:['models','repeats'].includes(key)?1:'any',value:r.limits[key]||''});
    fields[key]=input;
    form.append(field(label,input));
  }
  const message=el('div');
  form.append(field('Moneda',currency),el('button',{type:'submit',class:'btn',text:'Guardar límites'}),message);
  form.onsubmit=async e=>{
    e.preventDefault();
    try{
      const values=Object.fromEntries(Object.entries(fields).map(([key,input])=>[key,Number(input.value)]));
      await api(path+'/limits',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...values,currency:currency.value})});
      await openUsage(r.slug);
    }catch(err){message.replaceChildren(notice('error',err.message));}
  };
  return el('details',{class:'card'},el('summary',{text:'Límites y coste eléctrico'}),
    el('p',{class:'hint',text:'Los avisos al 80 % y 100 % no bloquean trabajos. Deja en blanco para desactivar un límite. Para estimar el coste, indica la potencia media medida del equipo y tu tarifa eléctrica.'}),form);
}
function usageProduct(d,r,path){
  const msg=el('div'),viewer=el('div'),actions=el('div',{class:'row'});
  const info=el('div',{class:'grid'},el('p',{class:'hint',text:'Alta · '+dateUsage(d.created_at)+'   /   Modelo · '+dateUsage(d.processed)}));
  const url=path+'/model/'+d.model_id;
  const own=state.me?.superadmin||state.me?.isOwner;
  if(d.model_id){
    actions.append(usageButton('Ver 3D',async()=>{
      if(viewer.childElementCount){viewer.replaceChildren();return;}
      try{await loadViewer();viewer.replaceChildren(el('model-viewer',{src:url,'camera-controls':true,alt:d.name,...perspectiva({bottle:d.bottle,dimensions:{widthCm:d.width_cm,heightCm:d.height_cm,depthCm:d.depth_cm}})}));}
      catch{msg.replaceChildren(notice('error','No se pudo cargar el visor.'));}
    }),el('a',{class:'btn small ghost',href:url,download:d.id+'.glb',text:'Descargar GLB'}));
    if(own&&!d.reviewed_at)actions.append(usageButton('Marcar revisado',async e=>{
      const btn=e.currentTarget;try{await api(path+'/review/'+d.model_id,{method:'POST'});btn.remove();msg.replaceChildren(notice('ok','Revisión registrada.'));}
      catch(err){msg.replaceChildren(notice('error',err.message));}
    }));
    const rows=[['GLB recibido / optimizado / móvil',[d.input_bytes,d.size_bytes,d.mobile_bytes].map(bytesUsage).join(' / ')],
      ['Medidas en cm (ancho × fondo × alto)',[d.width_cm,d.depth_cm,d.height_cm].map(x=>fmtUsage(x)).join(' × ')],
      ['Motor · tiempo',d.engine+' · '+fmtUsage(d.seconds,' s')],['Textura · triángulos',(d.texture||'—')+' · '+fmtUsage(d.triangles)],
      ['Fotogramas recibidos / usados',fmtUsage(d.frames)+' / '+fmtUsage(d.selected)],['Revisado',dateUsage(d.reviewed_at)]];
    if(state.me?.superadmin)rows.push(['CPU · GPU · RAM máxima',[fmtUsage(d.cpu,'%'),fmtUsage(d.gpu,'%'),fmtUsage(d.ram,' GiB')].join(' · ')]);
    info.append(usageTable(['Ficha técnica','Valor'],rows));
  }
  if(own&&d.photo&&!d.bottle)actions.append(usageButton('Regenerar desde foto',async e=>{
    const btn=e.currentTarget;
    if(!await confirmDialog('Regenerar '+d.name+'?', 'Se usará la foto de carta para crear una aproximación con IA. Al publicar el resultado se sustituirá el modelo actual.','Enviar al motor'))return;
    btn.disabled=true;
    try{await api(path+'/regenerate/'+encodeURIComponent(d.id),{method:'POST'});msg.replaceChildren(notice('ok','Enviado a la cola.'));}
    catch(err){btn.disabled=false;msg.replaceChildren(notice('error',err.message));}
  }));
  const versions=r.versions.filter(x=>x.dish_id===d.id);
  const scans=r.scans.filter(x=>x.dish_id===d.id);
  const band=d.score==null?'Sin medición':d.score<65?'Nueva captura':d.warning||d.score<80?'Revisión manual':d.score>=90?'Excelente':'Buena';
  if(d.score!=null){
    const badge=el('strong',{text:fmtUsage(d.score,'/100')+' · '+band});
    badge.style.color=d.score<65?'#a61729':d.warning||d.score<80?'#865200':'#166536';
    info.prepend(badge);
  }
  info.append(actions,msg,viewer);
  if(versions.length)info.append(usageTable(['Versión','Motor','Peso','Calidad'],versions.map(v=>[dateUsage(v.created_at),v.engine,bytesUsage(v.size_bytes),fmtUsage(v.score,'/100')])));
  if(scans.length)info.append(usageTable(['Captura','Estado','Fotos','Detalle'],scans.map(v=>[dateUsage(v.created_at),v.status,v.frames,v.error])));
  return el('details',{class:'card'},el('summary',{},el('div',{},el('strong',{text:d.name+' · '+(d.published?'Publicado':'Borrador')}),
    el('div',{class:'muted',text:(d.model_id?bytesUsage(d.size_bytes)+' · '+fmtUsage(d.score,'/100')+' · '+band+' · '+dateUsage(d.processed):'Sin modelo · '+dateUsage(d.created_at))}))),info);
}
async function usagePage(slug){
  const global=state.me?.superadmin;
  const page=el('section',{class:'stack'});
  if(global&&slug===undefined){
    const all=await api('/api/admin/usage/all');
    page.append(el('h1',{text:'Consumo y producción 3D'}),el('p',{class:'muted',text:'Mes actual (UTC) · Selecciona un establecimiento para ver su inventario y configurar los avisos.'}),
      el('div',{class:'card'},usageTable(['Establecimiento','Modelos','MB actuales','Minutos','Calidad','Fallidos','Electricidad est.'],all.map(r=>{
        const t=r.totals;
        return [usageButton(r.name+' · '+(r.slug||'Principal'),()=>openUsage(r.slug)),t.models,fmtUsage(t.mb),fmtUsage(t.minutes),fmtUsage(t.quality,'/100'),t.failures,fmtUsage(t.cost,' '+r.limits.currency)];
      }))),...all.flatMap(usageAlerts));
    return page;
  }
  const path=slug?'/api/admin/restaurants/'+slug+'/usage':'/api/admin/usage';
  const r=await api(path),t=r.totals;
  if(global)page.append(usageButton('Todos los establecimientos',()=>openUsage()));
  const kpi=(key,label,unit='')=>el('div',{class:'kpi'},el('span',{text:label}),el('b',{text:fmtUsage(t[key],unit)}),
    r.limits[key]?el('small',{text:'de '+r.limits[key]}):null);
  page.append(el('h1',{text:r.name}),el('p',{class:'muted',text:'Producción del mes (UTC) · Archivos e inventario actuales'}),
    ...usageAlerts(r),el('div',{class:'kpis'},kpi('models','Modelos añadidos'),kpi('mb','Archivos (MB)'),kpi('minutes','Minutos medidos'),
    kpi('quality','Calidad media','/100'),kpi('repeats','Regeneraciones'),kpi('failures','Escaneos fallidos'),kpi('attempts','Intentos medidos'),kpi('errors','Intentos con error'),
    global&&[kpi('cpu','CPU media',' %'),kpi('gpu','GPU media',' %'),kpi('ram','RAM máxima',' GiB'),kpi('cost','Electricidad est.',' '+r.limits.currency)]),
    el('p',{class:'hint',text:'Fotos y modelos · '+bytesUsage(t.media)+'   /   Copias móviles · '+bytesUsage(t.mobile)+'   /   Capturas temporales · '+bytesUsage(t.inputs)+'. El guion indica que no hay medición.'}));
  if(global)page.append(el('p',{class:'hint',text:'Los porcentajes son medias de los trabajos medidos en el equipo completo. El coste usa los minutos registrados, la potencia y la tarifa configuradas.'}),usageLimits(r,path));
  const search=el('input',{type:'search',placeholder:'Buscar producto','aria-label':'Buscar producto'});
  const list=el('div',{class:'stack'});
  search.oninput=()=>list.replaceChildren(...r.products.filter(d=>d.name.toLowerCase().includes(search.value.trim().toLowerCase())).map(d=>usageProduct(d,r,path)));
  search.oninput();
  page.append(el('h2',{text:'Inventario · '+t.products+' productos · '+t.inventory+' con modelo'}),search,list);
  if(r.runs.length)page.append(el('h2',{text:'Intentos del mes'}),usageTable(['Producto','Fecha','Motor','Resultado','Segundos','Calidad',...(global?['CPU','GPU','RAM máx.']:[])],
    r.runs.map(x=>[x.dish_id,dateUsage(x.recorded_at),x.engine,x.failed?'Error':x.warning?'Alerta':'Procesado',fmtUsage(x.seconds),fmtUsage(x.score,'/100'),
      ...(global?[fmtUsage(x.cpu,'%'),fmtUsage(x.gpu,'%'),fmtUsage(x.ram,' GiB')]:[])])));
  return page;
}
