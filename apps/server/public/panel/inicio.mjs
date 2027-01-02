// Pantalla de inicio del restaurante y menú «Más». Aquí solo se decide qué enseñar; cada acción la pone panel.js.
import { situacion, enCurso, foto } from './platos.mjs?v=025';

/**
 * Los tres pasos para poner la carta en marcha. qr: alguien ha abierto la carta con el QR o ya se descargó.
 * activo: el primero que puede hacer el restaurante ahora (si el 3D se está creando, no se le hace esperar).
 */
export function pasos(dishes, qr) {
  const conModelo = dishes.some((d) => d.model && d.modelStatus !== 'provisional');
  const revisar = dishes.find((d) => d.draft), espera = dishes.find(enCurso);
  const fallo = dishes.find((d) => !d.model && situacion(d).boton === 'Escanear otra vez');
  const lista = [
    { id: 'plato', hecho: dishes.length > 0 },
    { id: 'escaneo', hecho: conModelo, revisar, espera: revisar ? undefined : espera, fallo, siguiente: fallo || dishes.find((d) => !d.model && !enCurso(d)) },
    { id: 'qr', hecho: Boolean(qr) },
  ];
  const activo = lista.find((p) => !p.hecho && !p.espera);
  return { lista, activo: activo?.id || null, completo: lista.every((p) => p.hecho) };
}

/** Platos que esperan algo del restaurante, lo más urgente primero. Que falte el 3D no es un problema pendiente. */
export function pendientes(dishes) {
  const peso = { revisar: 0, alergenos: 1, escanear: 2 };
  return dishes.map((d) => ({ d, s: situacion(d) })).filter(({ s }) => s.boton && s.boton !== 'Escanear en 3D').sort((a, b) => peso[a.s.tarea] - peso[b.s.tarea]);
}

/** @param ctx { el, dishes, stats, qr, hacer: { nuevo, qr, visitas, revisar, escanear, alergenos } } */
export function inicio({ el, dishes, stats, qr, hacer }) {
  const p = pasos(dishes, qr);
  if (!p.completo) return primerosPasos({ el, p, hacer });
  const cola = pendientes(dishes), curso = dishes.filter(enCurso).length;
  const veces = stats?.totals?.menu_open || 0, top = stats?.perDish?.find((d) => d.views > 0);
  return el('section', { class: 'stack home' },
    el('div', { class: 'head' }, el('h1', { text: 'Tu carta' }), el('button', { class: 'btn accent', type: 'button', text: '+ Añadir plato', onclick: hacer.nuevo })),
    el('div', { class: 'card' }, el('h2', { text: cola.length ? 'Te espera' : 'Todo al día' }),
      cola.length ? el('div', { class: 'todo' }, cola.slice(0, 5).map(({ d, s }) => el('div', {}, foto(d, el), el('strong', { text: d.name }),
        el('button', { class: `btn small ${s.tarea === 'revisar' ? '' : 'ghost'}`, type: 'button', text: s.boton, onclick: () => hacer[s.tarea](d) }))))
        : el('p', { class: 'muted', text: 'No tienes nada pendiente.' }),
      cola.length > 5 ? el('p', { class: 'hint', text: `Y ${cola.length - 5} más en Platos.` }) : null,
      curso ? el('p', { class: 'hint', text: curso === 1 ? 'Hay un 3D en marcha.' : `Hay ${curso} modelos 3D en marcha.` }) : null),
    stats ? el('div', { class: 'card' }, el('h2', { text: 'Últimos 7 días' }),
      el('p', { text: veces === 0 ? 'Todavía nadie ha abierto tu carta esta semana.' : `Tu carta se ha abierto ${veces} ${veces === 1 ? 'vez' : 'veces'}.` }),
      top ? el('p', { text: `El plato más visto es ${top.name}.` }) : null,
      el('button', { class: 'link', type: 'button', text: 'Ver todas las visitas', onclick: hacer.visitas })) : null);
}

function primerosPasos({ el, p, hacer }) {
  const [plato, esc, qr] = p.lista, hayPlatos = plato.hecho;
  const textos = {
    plato: ['Crea tu primer plato', plato.hecho ? 'Hecho.' : 'Foto, nombre, precio y alérgenos.', ['Añadir plato', hacer.nuevo]],
    escaneo: ['Escanéalo en 3D',
      esc.hecho ? 'Hecho.' : esc.revisar ? `El 3D de «${esc.revisar.name}» está listo. Míralo y decide si va a la carta.`
        : esc.espera ? `Estamos creando el 3D de «${esc.espera.name}». Mientras, puedes seguir.`
        : esc.fallo ? situacion(esc.fallo).texto : 'Unos dos minutos con el móvil. Necesitas el tapete impreso.',
      esc.revisar ? ['Revisar el 3D', () => hacer.revisar(esc.revisar)] : esc.siguiente ? [esc.fallo ? 'Escanear otra vez' : 'Escanear', () => hacer.escanear(esc.siguiente)] : null],
    qr: ['Pon el QR en tus mesas', qr.hecho ? 'Hecho.' : 'Descárgalo e imprímelo. No cambia aunque cambies la carta.', ['Ver mi QR', hacer.qr]],
  };
  const restantes = p.lista.filter((x) => !x.hecho).length;
  return el('section', { class: 'stack home' },
    el('div', {}, el('h1', { text: 'Pon tu carta en marcha' }),
      el('p', { class: 'muted', text: restantes === 3 ? 'Son tres pasos. Puedes parar y seguir cuando quieras.' : restantes === 2 ? 'Te quedan dos pasos.' : 'Te queda un paso.' })),
    el('ol', { class: 'card setup' }, p.lista.map((x, i) => {
      const [titulo, texto, accion] = textos[x.id], activo = p.activo === x.id;
      // Los pasos siguientes también se pueden abrir, sin competir con el botón principal.
      const boton = !x.hecho && !x.espera && accion && (activo || hayPlatos);
      return el('li', { class: x.hecho ? 'done' : activo ? 'now' : '', 'aria-current': activo ? 'step' : null },
        el('span', { class: 'num', 'aria-hidden': 'true', text: x.hecho ? '✓' : String(i + 1) }),
        el('div', {}, el('h2', { text: titulo }), el('p', { text: texto }),
          boton ? el('button', { class: `btn ${activo ? 'accent' : 'ghost small'}`, type: 'button', text: accion[0], onclick: accion[1] }) : null));
    })));
}

/* ---------------- Navegación ---------------- */

const ICONOS = {
  inicio: 'M4 11 12 4l8 7v9h-5v-6H9v6H4z', platos: 'M3.5 12a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0M7.5 12a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20h2', mas: 'M5 7h14M5 12h14M5 17h14',
};
function icono(id) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  path.setAttribute('d', ICONOS[id]); svg.append(path);
  return svg;
}

/** Lo que hay dentro de «Más», según quién entra. Lo que no está aquí lo niega también el servidor. */
export function opciones({ owner, seller }) {
  return [
    ['Tu carta', [owner && ['diseno', 'Diseño de la carta'], owner && ['restaurante', 'Nombre, moneda y precios'], owner && ['idiomas', 'Idiomas'], !seller && ['vajilla', 'Tu vajilla']]],
    ['Tu negocio', [!seller && ['estadisticas', 'Visitas'], owner && ['equipo', 'Equipo'], owner && ['actividad', 'Actividad reciente'], owner && ['motor', 'Motor 3D']]],
    ['Tú', [['avisos', 'Avisos en este móvil'], ['cuenta', 'Contraseña y sesión']]],
  ].map(([t, l]) => [t, l.filter(Boolean)]).filter(([, l]) => l.length);
}
export const principales = ({ seller }) => [!seller && ['inicio', 'Inicio'], ['platos', 'Platos'], ['qr', 'QR'], ['mas', 'Más']].filter(Boolean);

export function barra({ el, rol, tab, ir }) {
  const dentro = principales(rol).some(([id]) => id === tab) ? tab : 'mas';
  return principales(rol).map(([id, text]) => el('button', { type: 'button', 'aria-current': id === dentro ? 'page' : null, onclick: () => ir(id) }, icono(id), el('span', { text })));
}

export function menuMas({ el, rol, ir, salir, quien }) {
  return el('section', { class: 'stack' }, el('h1', { text: 'Más' }),
    opciones(rol).map(([titulo, lista]) => el('div', { class: 'grid tight' }, el('h2', { class: 'group', text: titulo }),
      el('div', { class: 'card menu' }, lista.map(([id, text]) => el('button', { class: 'op', type: 'button', onclick: () => ir(id) }, el('span', { text }), el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' })))))),
    el('div', { class: 'card menu' }, el('a', { class: 'op', href: '/guia.html', target: '_blank', rel: 'noopener' }, el('span', { text: 'Guía para escanear' }), el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' })),
      el('button', { class: 'op danger', type: 'button', text: 'Salir', onclick: salir })),
    quien ? el('p', { class: 'hint center', text: `Has entrado como ${quien}` }) : null);
}
