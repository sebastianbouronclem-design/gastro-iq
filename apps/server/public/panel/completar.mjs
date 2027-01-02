// Completar un 3D: se tocan las partes que salieron mal y el móvil pide solo las vistas que las enseñan.
import { ANILLOS } from './tapete.mjs';
import { perspectiva, ajustarVista } from '/visor.js';

export const MAX_ZONAS = 3;

/**
 * Vistas que hacen falta para ver bien cada zona: Set de «anillo:tramo».
 * Zona: posición y normal en el modelo (metros; x a la derecha del papel, z hacia quien lo mira). Con tapete, el modelo
 * conserva la orientación del papel, así que el ángulo es el mismo que usa la cámara.
 */
export function vistasDe(zonas, radio) {
  const out = new Set();
  const poner = (i, azimut, lados) => { const n = ANILLOS[i].tramos, k = Math.floor((((azimut % 360) + 360) % 360) / 360 * n); for (let d = -lados; d <= lados; d++) out.add(`${i}:${(k + d + n) % n}`); };
  for (const { p, n } of zonas) {
    const grados = (x, z) => Math.atan2(z, x) * 180 / Math.PI, llano = Math.hypot(n.x, n.z) < 0.45;
    if (llano && Math.hypot(p.x, p.z) < 0.25 * radio) { // el centro, mirando hacia arriba: se ve desde cualquier lado
      for (let k = 0; k < ANILLOS[0].tramos; k += 2) out.add(`0:${k}`);
      for (let k = 0; k < ANILLOS[1].tramos; k += 3) out.add(`1:${k}`);
      continue;
    }
    const a = llano ? grados(p.x, p.z) : grados(n.x, n.z);
    poner(0, a, 1); poner(1, a, 2); poner(2, a, llano ? 1 : 2);
  }
  return out;
}

/** @param fotos (vistas) → abre la cámara  ·  volver(aviso) */
export async function renderCompletar(dish, { el, api, notice, shell, loadViewer, puedeCamara, fotos, volver }) {
  const d = dish.draft, info = d ? { ...dish, dimensions: { widthCm: d.widthCm, depthCm: d.depthCm, heightCm: d.heightCm } } : dish;
  await loadViewer().catch(() => {});
  const mv = el('model-viewer', { src: `/${d?.model || dish.model}`, 'camera-controls': true, 'touch-action': 'pan-y', 'disable-tap': true, 'disable-pan': true, 'interaction-prompt': 'none', 'shadow-intensity': '1', 'environment-image': 'neutral',
    ...perspectiva(info), onload: (e) => ajustarVista(e.currentTarget, info), alt: `Modelo de ${dish.name}` });
  const conTapete = Boolean(dish.reusable?.mat), msg = el('div'), zonas = [];
  const hacer = el('button', { class: 'btn accent wide', type: 'button', disabled: true });
  const otra = el('button', { class: 'btn ghost wide', type: 'button', text: 'Volver a calcular sin fotos nuevas' });
  const radio = () => { const t = mv.getDimensions?.(); return t ? Math.max(t.x, t.z) / 2 : 0.13; };
  const pintar = () => {
    mv.querySelectorAll('.zona').forEach((z) => z.remove());
    zonas.forEach((z, i) => mv.append(el('button', { class: 'zona', type: 'button', slot: `hotspot-${i + 1}`, 'data-position': z.p.toString(), 'data-normal': z.n.toString(), 'aria-label': `Quitar la zona ${i + 1}`, text: String(i + 1),
      onclick: (e) => { e.stopPropagation(); zonas.splice(i, 1); pintar(); } })));
    const n = vistasDe(zonas, radio()).size;
    hacer.disabled = !n || !puedeCamara;
    hacer.textContent = n ? `Hacer las fotos que faltan (${n})` : 'Toca primero una zona del 3D';
  };
  let baja = null;
  mv.addEventListener('pointerdown', (e) => { baja = [e.clientX, e.clientY]; });
  mv.addEventListener('click', (e) => { // tocar marca; girar el modelo, no
    if (!conTapete || !baja || Math.hypot(e.clientX - baja[0], e.clientY - baja[1]) > 8) return;
    msg.replaceChildren();
    const punto = mv.positionAndNormalFromPoint?.(e.clientX, e.clientY);
    if (!punto) return msg.replaceChildren(notice('info', 'Toca sobre el plato, justo al lado del hueco.'));
    if (zonas.length === MAX_ZONAS) return msg.replaceChildren(notice('info', `Hasta ${MAX_ZONAS} zonas. Toca un número para quitarla. Si hay más partes mal, es mejor repetir el escaneo.`));
    zonas.push({ p: punto.position, n: punto.normal });
    pintar();
  });
  hacer.onclick = async () => {
    hacer.disabled = otra.disabled = true;
    try { await fotos(vistasDe(zonas, radio())); } catch (err) { msg.replaceChildren(notice('error', err.message)); otra.disabled = false; pintar(); }
  };
  otra.onclick = async () => {
    hacer.disabled = otra.disabled = true;
    try {
      await api(`/api/admin/dishes/${encodeURIComponent(dish.id)}/recalcular`, { method: 'POST' });
      await volver(notice('ok', `Se está calculando otra vez el 3D de «${dish.name}» con las fotos que ya había. Te avisaremos para que lo compares.`));
    } catch (err) { msg.replaceChildren(notice('error', err.message)); otra.disabled = false; pintar(); }
  };
  pintar();
  shell(el('section', { class: 'stack review3d' },
    el('div', { class: 'head' }, el('h1', { text: `Mejora el 3D de «${dish.name}»` }), el('button', { class: 'btn ghost small', type: 'button', text: 'Volver', onclick: () => volver() })),
    el('div', { class: 'card grid' },
      conTapete ? el('p', { class: 'lead', text: `Gira el plato y toca las partes que han salido mal (hasta ${MAX_ZONAS}). Haremos fotos solo de ahí.` }) : null,
      mv,
      conTapete ? notice('warn', 'La comida tiene que estar igual y el plato en el mismo sitio del tapete. Si ya se movió o se sirvió, repite el escaneo entero.')
        : notice('info', 'Este plato se escaneó sin tapete y no se sabe dónde encajarían las fotos nuevas. Para completar por zonas, escanéalo con el tapete.'),
      msg, conTapete ? hacer : null,
      conTapete && !puedeCamara ? el('p', { class: 'hint', text: 'Abre el panel en el móvil para usar la cámara.' }) : null,
      otra, el('p', { class: 'hint', text: 'Volver a calcular usa las fotos que ya guardamos. Sirve cuando el motor 3D ha mejorado desde el escaneo. Lo que hay en la carta no cambia hasta que aceptes el resultado.' }))));
  window.scrollTo({ top: 0 });
}
