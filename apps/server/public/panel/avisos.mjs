// Avisos en este móvil: permiso, alta en el servicio del navegador y registro en el servidor.
const b64 = (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const iOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalada = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** 'si' · 'instalar' (iPhone: solo desde la pantalla de inicio) · 'no' */
export function admite() {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'si';
  return iOS() && !instalada() ? 'instalar' : 'no';
}
const registro = () => navigator.serviceWorker.getRegistration('./').catch(() => null);
export async function activos() {
  if (admite() !== 'si' || Notification.permission !== 'granted') return null;
  return (await registro())?.pushManager.getSubscription() ?? null;
}
const mismaClave = (sub, key) => { const a = new Uint8Array(sub.options.applicationServerKey || []); const b = b64(key); return a.length === b.length && a.every((v, i) => v === b[i]); };

async function apuntar(api) {
  const { key } = await api('/api/admin/avisos');
  const reg = await navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' });
  await navigator.serviceWorker.ready.catch(() => {});
  let sub = await reg.pushManager.getSubscription();
  if (sub && !mismaClave(sub, key)) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
  await api('/api/admin/avisos', json('POST', sub.toJSON()));
  return sub;
}
/** Hay que llamarla desde un toque de la persona: el navegador lo exige para pedir permiso. */
export async function activar(api) {
  const permiso = await Notification.requestPermission();
  if (permiso !== 'granted') throw new Error(permiso === 'denied' ? 'Los avisos están bloqueados para esta web. Actívalos en los ajustes del navegador y vuelve a intentarlo.' : 'No se dio permiso para los avisos.');
  let sub;
  try { sub = await apuntar(api); } catch (err) { throw err.status ? err : new Error('Este navegador no pudo activar los avisos. Prueba con Chrome en Android o con el panel instalado en iPhone.'); }
  await api('/api/admin/avisos/prueba', json('POST', { endpoint: sub.endpoint }));
}
export async function desactivar(api) {
  const sub = await activos();
  if (!sub) return;
  await api('/api/admin/avisos', json('DELETE', { endpoint: sub.endpoint })).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
/** Al abrir el panel: si este móvil ya los tenía, se asegura de que el servidor lo sigue sabiendo. */
export async function mantener(api) { if (await activos()) await apuntar(api).catch(() => {}); }

const PASOS_IPHONE = ['Pulsa el botón Compartir de Safari.', 'Elige «Añadir a pantalla de inicio».', 'Abre Gastro IQ desde el icono nuevo, entra y activa los avisos.'];
export async function avisosCard({ el, api, notice, superadmin }) {
  const box = el('div', { class: 'card grid' });
  const draw = async (flash) => {
    const title = el('h2', { text: 'Avisos en este móvil' }), msg = el('div', {}, flash || null), modo = admite();
    const para = superadmin ? 'Te avisamos cuando un 3D está listo, cuando hay que repetirlo y cuando hay escaneos esperando con la laptop apagada.' : 'Te avisamos cuando un 3D está listo para revisar o cuando hay que repetir un escaneo.';
    if (modo === 'instalar') { box.replaceChildren(title, el('p', { class: 'hint', text: para }), el('p', { text: 'En iPhone, primero hay que poner el panel en la pantalla de inicio:' }), el('ol', { class: 'steps' }, PASOS_IPHONE.map((t) => el('li', { text: t })))); return; }
    if (modo === 'no') { box.replaceChildren(title, el('p', { class: 'hint', text: `${para} Este navegador no los admite: usa Chrome en Android, o Safari en un iPhone con iOS 16.4 o posterior.` })); return; }
    const on = await activos();
    const btn = el('button', { class: `btn ${on ? 'ghost' : 'accent'}`, type: 'button', text: on ? 'Desactivar' : 'Activar avisos', onclick: async () => {
      btn.disabled = true;
      try { await (on ? desactivar : activar)(api); await draw(notice('ok', on ? 'Avisos desactivados en este móvil.' : 'Listo. Te acabamos de enviar uno de prueba.')); } catch (err) { btn.disabled = false; msg.replaceChildren(notice('error', err.message)); }
    } });
    box.replaceChildren(title, el('p', { class: 'hint', text: on ? 'Activados. Cada persona los activa en su propio móvil.' : para }), msg, el('div', { class: 'row end' }, btn));
  };
  await draw();
  return box;
}
/** Ofrecimiento breve justo después de escanear, que es cuando interesa. Nada si ya están o no se puede. */
export async function ofrecer({ el, api, notice }) {
  if (admite() !== 'si' || Notification.permission === 'denied' || await activos()) return null;
  const box = el('div', { class: 'row' });
  const btn = el('button', { class: 'btn small', type: 'button', text: 'Avísame cuando esté listo', onclick: async () => {
    btn.disabled = true;
    try { await activar(api); box.replaceChildren(notice('ok', 'Hecho: te avisaremos en este móvil.')); } catch (err) { box.replaceChildren(notice('error', err.message)); }
  } });
  box.append(btn);
  return box;
}
