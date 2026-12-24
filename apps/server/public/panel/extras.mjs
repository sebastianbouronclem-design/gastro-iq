// Piezas del panel que no dependen del resto: revisar un 3D, verificación en dos pasos, actividad, vajilla y datos legales.
// Reciben las utilidades del panel (el, api, notice…) para no duplicarlas.
import { perspectiva, ajustarVista } from '/visor.js';

const json = (method, data) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) });
const cm = (n) => String(n).replace('.', ',');

/** Frase para el restaurante, no una nota técnica. */
export function veredicto(d) {
  if (d.status === 'ia') return ['warn', 'Modelo aproximado, creado con IA desde una foto. La carta lo dirá. Un escaneo completo queda mucho mejor.'];
  if (d.likeness == null) return ['info', 'No se ha podido comparar con las fotos. Míralo bien por todos los lados.'];
  if (d.likeness >= 80) return ['ok', 'Muy parecido a las fotos.'];
  if (d.likeness >= 60) return ['ok', 'Se parece a las fotos. Comprueba el borde y los detalles.'];
  return ['warn', 'Se parece poco a las fotos. Te recomendamos repetir el escaneo con más luz y más despacio.'];
}

/** Pantalla para dar el visto bueno al 3D antes de que lo vean los clientes. */
export async function renderReview(dish, { el, api, notice, shell, loadViewer, back, rescan, confirmDialog }) {
  const d = dish.draft, base = `/api/admin/dishes/${encodeURIComponent(dish.id)}`;
  await loadViewer().catch(() => {});
  const vista = { ...dish, dimensions: { widthCm: d.widthCm, depthCm: d.depthCm, heightCm: d.heightCm } };
  const visor = (model, info, name) => el('model-viewer', { src: `/${model}`, 'camera-controls': true, 'touch-action': 'pan-y', 'interaction-prompt': 'none', 'shadow-intensity': '1', 'environment-image': 'neutral',
    ...perspectiva(info), onload: (e) => ajustarVista(e.currentTarget, info), alt: name });
  const mv = visor(d.model, vista, `Modelo nuevo de ${dish.name}`);
  const msg = el('div');
  const [kind, text] = veredicto(d);
  const usePhoto = el('input', { type: 'checkbox', checked: !dish.poster });
  const ok = el('button', { class: 'btn accent wide', type: 'button', text: 'Ponerlo en la carta' });
  const again = el('button', { class: 'btn ghost wide', type: 'button', text: 'No está bien: repetir el escaneo' });
  const work = async (button, action) => {
    msg.replaceChildren();
    ok.disabled = again.disabled = true;
    const label = button.textContent; button.textContent = 'Un momento…';
    try { await action(); } catch (err) { msg.replaceChildren(notice('error', err.message)); button.textContent = label; ok.disabled = again.disabled = false; }
  };
  ok.onclick = () => work(ok, async () => {
    if (usePhoto.checked) {
      const blob = await mv.toBlob({ mimeType: 'image/png', idealAspect: true }).catch(() => null);
      if (blob) {
        const fd = new FormData();
        fd.append('photo', blob, 'vista.png');
        await api(`${base}/foto`, { method: 'POST', body: fd });
      }
    }
    await api(`${base}/modelo/aprobar`, { method: 'POST' });
    await back(notice('ok', `El 3D de «${dish.name}» ya está en la carta.${dish.published ? '' : ' El plato sigue oculto: pulsa «Mostrar» cuando quieras publicarlo.'}`));
  });
  again.onclick = async () => {
    if (!await confirmDialog('¿Repetir el escaneo?', 'Este 3D se descarta. Lo que hay ahora en la carta no cambia.', 'Repetir')) return;
    work(again, async () => { await api(`${base}/modelo/rechazar`, { method: 'POST' }); rescan(); });
  };
  shell(el('section', { class: 'stack review3d' },
    el('div', { class: 'head' }, el('h1', { text: `Revisa el 3D de «${dish.name}»` }), el('button', { class: 'btn ghost small', type: 'button', text: 'Luego', onclick: () => back() })),
    el('div', { class: 'card grid' },
      mv,
      el('p', { class: 'hint', text: 'Gíralo con el dedo y acércalo. ¿Se parece a tu plato? Los clientes no lo ven hasta que lo aceptes.' }),
      notice(kind, text),
      el('p', { class: 'hint', text: d.medido
        ? `Medido con el tapete: ${cm(d.widthCm)} × ${cm(d.depthCm)} cm y ${cm(d.heightCm)} cm de alto. En la mesa saldrá a tamaño real.`
        : `Tamaño: ${cm(d.widthCm)} cm de ancho, según la medida que indicaste.` }),
      el('label', { class: 'check' }, usePhoto, 'Usar esta vista como foto del plato'),
      msg, ok, again),
    dish.model ? el('details', { class: 'card' }, el('summary', { text: 'Comparar con el que hay ahora en la carta' }), visor(dish.model, dish, `Modelo actual de ${dish.name}`)) : null));
  window.scrollTo({ top: 0 });
}

/** Verificación en dos pasos de la propia cuenta. */
export async function twoFactorCard({ el, api, notice, field }) {
  const box = el('div', { class: 'card grid' });
  const draw = async (flash) => {
    const s = await api('/api/admin/2fa'), msg = el('div', {}, flash || null);
    const password = el('input', { type: 'password', autocomplete: 'current-password', required: true });
    const title = el('h2', { text: 'Verificación en dos pasos' });
    const form = (fields, label, cls, send) => {
      const f = el('form', { class: 'grid' }, fields, msg, el('div', { class: 'row end' }, el('button', { class: `btn ${cls}`, type: 'submit', text: label })));
      f.addEventListener('submit', async (e) => { e.preventDefault(); try { await draw(notice('ok', await send())); } catch (err) { msg.replaceChildren(notice('error', err.message)); } });
      return f;
    };
    if (s.enabled) {
      box.replaceChildren(title, el('p', { class: 'hint', text: 'Activada. Al entrar en un dispositivo nuevo te pedirá el código de tu app.' }),
        el('details', {}, el('summary', { text: 'Desactivar' }), form(field('Tu contraseña', password), 'Desactivar', 'ghost', async () => {
          await api('/api/admin/2fa', json('DELETE', { password: password.value })); return 'Verificación desactivada.'; })));
      return;
    }
    const code = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true });
    box.replaceChildren(title,
      el('p', { class: 'hint', text: 'Recomendada para propietarios: aunque alguien sepa tu contraseña, no podrá entrar sin tu móvil.' }),
      el('details', {}, el('summary', { text: 'Activar' }), form([
        el('p', { text: '1. Abre Google Authenticator, Microsoft Authenticator o similar y escanea este código:' }),
        el('img', { src: s.qr, width: 200, height: 200, alt: 'Código para la app de verificación' }),
        el('p', { class: 'hint mono', text: `Si no puedes escanearlo, escribe esta clave: ${s.key.match(/.{1,4}/g).join(' ')}` }),
        field('2. Código de 6 cifras de la app', code), field('3. Tu contraseña', password)], 'Activar', 'accent', async () => {
        await api('/api/admin/2fa', json('POST', { token: s.token, code: code.value, password: password.value })); return 'Listo: tu cuenta tiene verificación en dos pasos. Se han cerrado las demás sesiones.'; })), msg);
  };
  await draw();
  return box;
}

export async function activityCard({ el, api }) {
  const rows = await api('/api/admin/actividad');
  return el('details', { class: 'card' }, el('summary', { text: 'Actividad reciente' }),
    el('p', { class: 'hint', text: 'Quién ha cambiado qué en los últimos 180 días.' }),
    rows.length ? el('ul', { class: 'activity' }, rows.map((r) => el('li', {}, el('strong', { text: r.action }), r.target ? ` · ${r.target}` : '',
      el('small', { text: `${r.actor} · ${new Date(r.at).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })}` })))) : el('p', { class: 'muted', text: 'Todavía no hay actividad.' }));
}

export async function platesCard({ el, api, confirmDialog }) {
  const box = el('details', { class: 'card' });
  const draw = async () => {
    const { plates } = await api('/api/admin/vajilla');
    box.replaceChildren(el('summary', { text: `Tu vajilla (${plates.length})` }),
      el('p', { class: 'hint', text: 'Cada vez que escaneas sobre el tapete se mide el plato. Si ya lo conocemos, el siguiente escaneo sale mejor.' }),
      plates.length ? el('ul', { class: 'activity' }, plates.map((p) => {
        const name = el('input', { type: 'text', value: p.name, maxlength: 60, 'aria-label': 'Nombre del plato vacío' });
        name.addEventListener('change', () => api(`/api/admin/vajilla/${p.id}`, json('PATCH', { name: name.value })).catch(() => { name.value = p.name; }));
        return el('li', { class: 'row' }, name, el('small', { text: `${cm(p.widthCm)} × ${cm(p.depthCm)} × ${cm(p.heightCm)} cm · ${p.uses} ${p.uses === 1 ? 'escaneo' : 'escaneos'}` }),
          el('button', { class: 'btn ghost small', type: 'button', text: 'Olvidar', onclick: async () => {
            if (await confirmDialog(`¿Olvidar «${p.name}»?`, 'Los modelos ya creados no cambian. Se volverá a medir en el próximo escaneo.', 'Olvidar')) { await api(`/api/admin/vajilla/${p.id}`, { method: 'DELETE' }); draw(); }
          } }));
      })) : el('p', { class: 'muted', text: 'Aparecerá aquí con tu primer escaneo.' }));
  };
  await draw();
  return box;
}

/** Datos del responsable para la página de privacidad (solo administración). */
export async function legalCard({ el, api, notice, field }) {
  const s = await api('/api/admin/restaurants/legal'), msg = el('div');
  const name = el('input', { type: 'text', maxlength: 120, value: s.name }), contact = el('input', { type: 'email', maxlength: 120, value: s.contact });
  const address = el('input', { type: 'text', maxlength: 160, value: s.address });
  const form = el('form', { class: 'grid' },
    el('p', { class: 'hint', text: 'Aparecen en la página de privacidad. Sin nombre y correo, la página no se enlaza desde las cartas. Pide a un abogado que revise el texto antes de vender el servicio.' }),
    field('Nombre o razón social', name), field('Correo de contacto', contact), field('Dirección', address), msg,
    el('div', { class: 'row end' }, el('a', { class: 'btn ghost small', href: '/privacidad.html', target: '_blank', rel: 'noopener', text: 'Ver página' }), el('button', { class: 'btn', type: 'submit', text: 'Guardar' })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/admin/restaurants/legal', json('PUT', { name: name.value, contact: contact.value, address: address.value })); msg.replaceChildren(notice('ok', 'Guardado.')); }
    catch (err) { msg.replaceChildren(notice('error', err.message)); }
  });
  return el('details', { class: 'card' }, el('summary', { text: 'Privacidad: datos del responsable' }), form);
}
