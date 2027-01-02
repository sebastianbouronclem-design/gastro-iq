// Añadir un plato en tres pasos: foto, nombre y precio → alérgenos (se guarda) → escanearlo ahora o más tarde.
// Lo demás (descripción, ingredientes, medidas, traducciones) está en «Editar».

/** Secciones que se proponen mientras la carta está vacía. */
export const SECCIONES = { PEN: ['Entradas', 'Fondos', 'Postres', 'Bebidas'], otra: ['Entrantes', 'Principales', 'Postres', 'Bebidas'] };

/** Devuelve el motivo por el que no se puede seguir, o null. */
export function faltaEnPaso1({ name, price, category }) {
  if (!name.trim()) return ['name', 'Escribe el nombre del plato.'];
  const n = Number(price.replace(/[€\s]/g, '').replace(',', '.'));
  if (!price.trim() || !Number.isFinite(n) || n < 0 || n > 10000) return ['price', 'Escribe el precio, por ejemplo 12,50.'];
  if (!category.trim()) return ['category', 'Elige una categoría.'];
  return null;
}

/**
 * @param ctx { el, notice, field, shell, subir(FormData, progreso) → { id }, leer(id) → plato, categorias, alergenos, moneda, signo,
 *              ultima, salir(), escanear(plato), completar(plato), puedeCamara }
 */
export function nuevoPlato(ctx) {
  const { el, notice, field, shell, alergenos, signo } = ctx;
  let photo = null, url = null, category = ctx.ultima || '', paso = 1;

  /* ---- Paso 1 ---- */
  const thumb = el('img', { class: 'wiz-thumb', alt: 'Foto elegida', hidden: true });
  const input = (id, attrs) => {
    const i = el('input', { type: 'file', id, class: 'visually-hidden', ...attrs });
    i.addEventListener('change', () => {
      if (!i.files[0]) return;
      photo = i.files[0];
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(photo);
      thumb.src = url; thumb.hidden = false;
      elegir.hidden = true; cambiar.hidden = false;
    });
    return i;
  };
  const camera = input('camera', { accept: 'image/*', capture: 'environment' });
  const gallery = input('gallery', { accept: 'image/jpeg,image/png,image/webp' });
  const elegir = el('div', { class: 'row' }, el('label', { class: 'btn', for: 'camera', text: 'Hacer foto' }), el('label', { class: 'btn ghost', for: 'gallery', text: 'Elegir de la galería' }));
  const cambiar = el('button', { class: 'btn ghost', type: 'button', text: 'Cambiar foto', hidden: true, onclick: () => { cambiar.hidden = true; elegir.hidden = false; } });
  const name = el('input', { type: 'text', maxlength: 120, autocomplete: 'off', enterkeyhint: 'next' });
  const price = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '12,50', enterkeyhint: 'done' });
  const otra = el('input', { type: 'text', maxlength: 60, placeholder: 'Nombre de la categoría', 'aria-label': 'Categoría nueva', hidden: true });
  const nombres = ctx.categorias.length ? ctx.categorias : SECCIONES[ctx.moneda] || SECCIONES.otra;
  const chip = (text, onclick) => el('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', text, onclick });
  const marcar = (b) => { for (const x of cats.children) x.setAttribute('aria-pressed', String(x === b)); };
  const cats = el('div', { class: 'chips', role: 'group', 'aria-label': 'Categoría' },
    nombres.map((n) => chip(n, (e) => { category = n; otra.hidden = true; marcar(e.currentTarget); })),
    chip('+ Nueva', (e) => { category = ''; otra.hidden = false; marcar(e.currentTarget); otra.focus(); }));
  if (category) marcar([...cats.children].find((b) => b.textContent === category));
  const msg1 = el('div', { role: 'alert' });
  const uno = el('form', { class: 'wiz-body', novalidate: true },
    el('h1', { text: 'Foto, nombre y precio' }),
    el('div', { class: 'wiz-photo' }, thumb, elegir, cambiar, camera, gallery),
    field('Nombre', name),
    field(ctx.moneda === 'PEN' ? 'Precio final, con IGV' : 'Precio', el('span', { class: 'money' }, el('span', { 'aria-hidden': 'true', text: signo }), price)),
    el('div', { class: 'grid tight' }, el('span', { class: 'label', text: 'Categoría' }), cats, otra),
    msg1, el('button', { class: 'btn accent full', type: 'submit', text: 'Siguiente' }));
  uno.addEventListener('submit', (e) => {
    e.preventDefault();
    const falta = faltaEnPaso1({ name: name.value, price: price.value, category: category || otra.value });
    msg1.replaceChildren(...(falta ? [notice('error', falta[1])] : []));
    if (falta) { ({ name, price, category: otra.hidden ? cats.firstElementChild : otra })[falta[0]].focus(); return; }
    ir(2);
  });

  for (const t of ['input', 'click']) uno.addEventListener(t, (e) => { if (e.target.type !== 'submit') msg1.replaceChildren(); });

  /* ---- Paso 2 ---- */
  const opcion = (value, text) => el('label', { class: 'chip' }, el('input', { type: 'checkbox', value, class: 'visually-hidden' }), text);
  const lista = el('div', { class: 'chips', role: 'group', 'aria-label': 'Alérgenos' }, Object.entries(alergenos).map(([k, t]) => opcion(k, t)));
  const ninguno = opcion('', 'No contiene ninguno de esta lista');
  const marcados = () => [...lista.querySelectorAll('input:checked')].map((i) => i.value);
  const nada = ninguno.firstElementChild;
  lista.addEventListener('change', (e) => { if (e.target.checked) nada.checked = false; });
  nada.addEventListener('change', () => { if (nada.checked) for (const i of lista.querySelectorAll('input')) i.checked = false; });
  const msg2 = el('div', { role: 'alert' }), bar = el('span'), progress = el('div', { class: 'progress', hidden: true }, bar);
  const guardar = el('button', { class: 'btn accent full', type: 'submit', text: 'Guardar plato' });
  const nose = el('button', { class: 'link center-link', type: 'button', text: 'Aún no lo sé: guardarlo oculto', onclick: () => enviar(false) });
  const dos = el('form', { class: 'wiz-body', novalidate: true },
    el('h1', { text: '¿Qué alérgenos contiene?' }),
    el('p', { class: 'muted', text: 'Marca todos, también los de salsas y aceites. Si dudas, pregunta en cocina.' }),
    lista, el('div', { class: 'chips sep' }, ninguno), msg2, progress, guardar, nose);
  dos.addEventListener('change', () => msg2.replaceChildren());
  dos.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!marcados().length && !nada.checked) { msg2.replaceChildren(notice('error', 'Marca los que contiene o «No contiene ninguno de esta lista».')); return; }
    enviar(true);
  });
  async function enviar(visible) {
    const data = new FormData();
    data.set('name', name.value); data.set('price', price.value); data.set('category', category || otra.value);
    data.set('published', String(visible));
    // Si no lo sabe, no se guarda nada a medias: el plato queda «sin confirmar».
    if (visible) { for (const a of marcados()) data.append('allergens', a); if (nada.checked) data.set('noAllergens', 'true'); }
    if (photo) data.set('photo', photo, photo.name || 'foto.jpg');
    msg2.replaceChildren(); guardar.disabled = nose.disabled = atras.disabled = true; progress.hidden = false; guardar.textContent = 'Guardando…';
    try {
      const { id } = await ctx.subir(data, (pct) => { bar.style.width = `${pct}%`; });
      const plato = await ctx.leer(id);
      if (!pantalla.isConnected) return;
      hecho(plato, visible);
    } catch (err) { msg2.replaceChildren(notice('error', err.message)); }
    guardar.disabled = nose.disabled = atras.disabled = false; progress.hidden = true; guardar.textContent = 'Guardar plato';
  }

  /* ---- Paso 3 ---- */
  const tres = el('div', { class: 'wiz-body' });
  function hecho(plato, visible) {
    const h1 = el('h1', { tabindex: -1, text: '¿Lo escaneas ahora en 3D?' });
    tres.replaceChildren(
      el('div', { class: 'wiz-done', role: 'status' }, url ? el('img', { src: url, alt: '' }) : el('div', { class: 'noimg', 'aria-hidden': 'true' }),
        el('div', {}, el('h2', { text: plato.name }), el('p', { class: `state ${visible ? 'ok' : 'warn'}`, text: visible ? 'Ya está en tu carta' : 'Guardado y oculto: confirma los alérgenos para enseñarlo' }))),
      h1,
      el('p', { class: 'muted', text: ctx.puedeCamara ? 'Tarda unos dos minutos. Ten el plato servido sobre el tapete.' : 'Se hace con la cámara del móvil: entra en este panel desde tu teléfono.' }),
      ...(ctx.puedeCamara ? [el('button', { class: 'btn accent full', type: 'button', text: 'Escanear ahora', onclick: () => ctx.escanear(plato) })] : []),
      el('button', { class: `btn full ${ctx.puedeCamara ? 'ghost' : 'accent'}`, type: 'button', text: ctx.puedeCamara ? 'Más tarde' : 'Terminar', onclick: () => ctx.salir() }),
      el('button', { class: 'link center-link', type: 'button', text: 'Añadir descripción e ingredientes', onclick: () => ctx.completar(plato) }));
    ir(3); h1.focus({ preventScroll: true });
  }

  /* ---- Marco ---- */
  const atras = el('button', { class: 'link', type: 'button', onclick: () => (paso === 2 ? ir(1) : ctx.salir()) });
  const seg = el('div', { class: 'wiz-seg', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'));
  const cuenta = el('span', { class: 'muted' });
  const pantalla = el('section', { class: 'wizard' }, el('div', { class: 'wiz-top' }, atras, seg, cuenta), uno, dos, tres);
  function ir(n) {
    paso = n;
    [uno, dos, tres].forEach((x, i) => { x.hidden = i + 1 !== n; });
    [...seg.children].forEach((x, i) => x.classList.toggle('on', i < n));
    atras.textContent = n === 1 ? 'Cancelar' : 'Atrás'; atras.style.visibility = n === 3 ? 'hidden' : '';
    cuenta.textContent = `${n} de 3`; cuenta.setAttribute('aria-label', `Paso ${n} de 3`);
    window.scrollTo({ top: 0 });
  }
  ir(1);
  shell(pantalla);
}
