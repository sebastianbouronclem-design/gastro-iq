// Lista de platos: de cada uno se ve lo que toca hacer y si está en la carta. El resto, en el menú «⋯».

export const enCurso = (d) => ['enviando', 'en_cola', 'procesando'].includes(d.scanStatus);

const ESPERA = { enviando: 'Enviando las fotos', en_cola: 'Fotos recibidas, esperando turno', procesando: 'Creando el 3D' };
const LISTO = { ia: ['3D aproximado, hecho con IA', 'warn'], provisional: ['3D de ejemplo', 'warn'] };

/** Lo que se dice del 3D de un plato y la única acción que toca. tarea: qué hace el botón. */
export function situacion(d) {
  if (d.draft) return { tarea: 'revisar', boton: 'Revisar 3D nuevo' };
  const s = enCurso(d) ? { texto: ESPERA[d.scanStatus], tono: 'warn' }
    : d.scanStatus === 'fallido' && d.scanError ? { texto: d.scanError, tono: 'off', ...(d.model ? {} : { tarea: 'escanear', boton: 'Escanear otra vez' }) }
    : !d.model ? { tarea: 'escanear', boton: 'Escanear en 3D' }
    : { texto: (LISTO[d.modelStatus] || ['3D listo'])[0], tono: (LISTO[d.modelStatus] || [0, 'ok'])[1] };
  // Sin alérgenos confirmados no se puede enseñar: va antes que el 3D.
  return d.allergensKnown ? s : { texto: s.texto, tono: s.tono, tarea: 'alergenos', boton: 'Poner alérgenos' };
}

/** Primero lo que espera una decisión del restaurante; lo demás, en el orden de la carta. */
export const ordenar = (dishes) => [...dishes.filter((d) => d.draft), ...dishes.filter((d) => !d.draft)];

/** Menú inferior de un plato. Se cierra con «Cerrar», tocando fuera o con Atrás/Esc. */
function menu(d, { el, money, hacer, isSeller }) {
  const dlg = document.getElementById('sheet');
  const op = (text, tarea, cls) => el('button', { class: `op ${cls || ''}`, type: 'button', text, onclick: () => { dlg.close(); hacer[tarea](d); } });
  dlg.replaceChildren(el('div', { class: 'sheet-box' },
    el('div', { class: 'sheet-head' }, foto(d, el), el('div', {}, el('h2', { id: 'sheetTitle', text: d.name }), el('p', { class: 'muted', text: `${d.categoryName} · ${money(d.priceCents)}` }))),
    op('Editar', 'editar'),
    el('a', { class: 'op', href: `/plato.html?id=${encodeURIComponent(d.id)}`, target: '_blank', rel: 'noopener', text: 'Ver en la carta', onclick: () => dlg.close() }),
    d.scanEngine === 'local' && ['en_cola', 'procesando'].includes(d.scanStatus) ? op('Cancelar el escaneo', 'cancelar') : op(d.model ? 'Repetir el 3D' : 'Escanear en 3D', 'escanear'),
    d.canRestore ? op('Volver al 3D anterior', 'restaurar') : null,
    isSeller ? null : op('Eliminar', 'eliminar', 'danger'),
    el('button', { class: 'btn ghost wide', type: 'button', text: 'Cerrar', onclick: () => dlg.close() })));
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  dlg.showModal();
}

export const foto = (d, el) => (d.poster ? el('img', { src: `/${d.poster}`, alt: '', loading: 'lazy' }) : el('div', { class: 'noimg', 'aria-hidden': 'true' }));

/**
 * @param ctx { el, money, notice, isSeller, mostrar(d, visible), hacer: { revisar, editar, escanear, alergenos, cancelar, restaurar, eliminar } }
 */
export function listaPlatos(dishes, ctx) {
  const { el, money, notice, isSeller, mostrar, hacer } = ctx;
  return el('div', { class: 'stack', 'data-lista': 'platos' }, ordenar(dishes).map((d) => {
    const s = situacion(d), aviso = el('div', { class: 'dish-msg' });
    const rotulo = el('small', { 'aria-hidden': 'true' });
    const sw = el('button', { class: 'switch', type: 'button', role: 'switch', 'aria-label': `«${d.name}» visible en la carta` }, el('i', { 'aria-hidden': 'true' }), rotulo);
    const fila = el('article', { class: 'dish' }, foto(d, el),
      el('div', { class: 'dish-text' }, el('h3', { text: d.name }),
        el('p', { class: 'meta', text: `${d.categoryName} · ${money(d.priceCents)}${d.author && !isSeller ? ` · de ${d.author}` : ''}` }),
        s.texto ? el('p', { class: `state ${s.tono}`, text: s.texto }) : null,
        s.boton ? el('button', { class: `btn small ${s.tarea === 'revisar' ? '' : 'ghost'}`, type: 'button', text: s.boton, onclick: () => hacer[s.tarea](d) }) : null),
      sw,
      el('button', { class: 'dots', type: 'button', 'aria-label': `Más opciones de «${d.name}»`, 'aria-haspopup': 'dialog', text: '⋯', onclick: () => menu(d, ctx) }),
      aviso);
    const pintar = () => { sw.setAttribute('aria-checked', String(d.published)); rotulo.textContent = d.published ? 'Visible' : 'Oculto'; fila.classList.toggle('is-off', !d.published); };
    sw.addEventListener('click', async () => {
      const antes = d.published;
      sw.disabled = true; aviso.replaceChildren(); d.published = !antes; pintar(); // se ve al momento; si falla, vuelve
      try { await mostrar(d, !antes); } catch (err) { d.published = antes; pintar(); aviso.replaceChildren(notice('error', err.message)); }
      sw.disabled = false; sw.focus({ preventScroll: true });
    });
    pintar();
    return fila;
  }));
}
