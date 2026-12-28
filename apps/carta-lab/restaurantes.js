// Página de venta: plato de muestra en 3D, WhatsApp y formulario. Fuera del HTML para que la política de seguridad no permita código incrustado.
import { montarVisor } from './visor.js';

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return node;
}

/** Se enseña un plato escaneado de verdad que la administración haya marcado como «Plato destacado»; si no hay, el de ejemplo. */
async function sample() {
  const [menu, texts] = await Promise.all([fetch('menu.json').then((r) => r.json()).catch(() => null), fetch('i18n.json').then((r) => r.json())]);
  const T = texts.languages.es; const t = (key, vars = {}) => String(T[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  const real = menu?.dishes?.find((d) => d.featured && d.model && d.modelStatus === 'escaneado');
  const dish = real || { id: 'hamburguesa', name: 'Hamburguesa', model: 'models/hamburguesa.glb', poster: 'posters/hamburguesa.webp', modelStatus: 'provisional', dimensions: { widthCm: 22 } };
  $('muestra-pie').textContent = real ? `${dish.name}, escaneado con un celular. Gíralo con el dedo.` : 'Plato de ejemplo dibujado por computadora. Gíralo con el dedo.';
  montarVisor({ box: $('muestra'), dish, note: el('p'), el, t, track: () => {}, spinModel: () => {} });
}
sample().catch(() => { $('muestra').closest('figure').remove(); });

fetch('/api/legal').then((r) => (r.ok ? r.json() : null)).then((info) => {
  if (!info?.whatsapp) return;
  $('whatsapp').append(el('a', { class: 'btn', target: '_blank', rel: 'noopener', text: 'Escríbenos por WhatsApp',
    href: `https://wa.me/${info.whatsapp}?text=${encodeURIComponent('Hola, quiero la carta en 3D de Gastro IQ para mi local.')}` }));
  $('whatsapp').hidden = false;
}).catch(() => {});

const form = $('form'); const msg = $('msg');
const show = (kind, text) => { msg.className = `msg ${kind}`; msg.textContent = text; };
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  data.consentimiento = form.consentimiento.checked;
  const missing = [['nombre', 'tu nombre'], ['local', 'el nombre del local'], ['contacto', 'un WhatsApp o correo']].find(([k]) => !data[k].trim());
  if (missing) { show('err', `Falta ${missing[1]}.`); form[missing[0]].focus(); return; }
  if (!data.consentimiento) { show('err', 'Marca la casilla para que podamos guardar tus datos y escribirte.'); form.consentimiento.focus(); return; }
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    const res = await fetch('api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (res.status === 404 || res.status === 405) throw new Error('Esta copia de la página no recibe mensajes. Ábrela desde el enlace que te hemos pasado.');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'No se pudo enviar. Inténtalo de nuevo.');
    form.reset();
    show('ok', '¡Gracias! Hemos recibido tus datos y te escribiremos.');
  } catch (err) {
    show('err', err.message);
  } finally {
    btn.disabled = false;
  }
});
