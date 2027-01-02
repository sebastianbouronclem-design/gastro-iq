/**
 * Escaneo guiado por el tapete: la cámara sabe dónde está por los marcadores, así que no hace falta
 * brújula ni seguir un orden. La persona rodea el plato y cada zona que falta se fotografía sola.
 */
import { maximaResolucion } from './video-selection.mjs';
import { Localizador, Cobertura, ANILLOS } from './tapete.mjs';

const LADO_FOTO = 2880;   // lado mayor de cada foto: 0,2 mm por píxel a medio metro
const LADO_LECTURA = 1280; // suficiente para leer los marcadores a ras de mesa
const SVG = 'http://www.w3.org/2000/svg';

function cupula() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '-52 -52 104 104');
  svg.setAttribute('class', 'mat-dome');
  svg.setAttribute('aria-hidden', 'true');
  const giro = document.createElementNS(SVG, 'g');
  svg.append(giro);
  const celdas = ANILLOS.map((a, i) => {
    const [r0, r1] = [[8, 20], [22, 34], [36, 48]][i];
    return Array.from({ length: a.tramos }, (_, k) => {
      const p = document.createElementNS(SVG, 'path');
      const g = 0.03, a0 = (k + g) / a.tramos * 2 * Math.PI, a1 = (k + 1 - g) / a.tramos * 2 * Math.PI;
      const q = (r, t) => `${(r * Math.cos(t)).toFixed(2)} ${(r * Math.sin(t)).toFixed(2)}`;
      p.setAttribute('d', `M${q(r0, a0)}L${q(r1, a0)}A${r1} ${r1} 0 0 1 ${q(r1, a1)}L${q(r0, a1)}A${r0} ${r0} 0 0 0 ${q(r0, a0)}Z`);
      giro.append(p);
      return p;
    });
  });
  const yo = document.createElementNS(SVG, 'circle');
  yo.setAttribute('r', '3.4'); yo.setAttribute('class', 'yo');
  svg.append(yo);
  let angulo = 0;
  return {
    svg,
    pintar(cob, pose, destino) {
      cob.hechas.forEach((fila, i) => fila.forEach((ok, k) => {
        const c = ok ? 'ok' : destino?.anillo === i ? 'toca' : '';
        if (celdas[i][k].getAttribute('class') !== c) celdas[i][k].setAttribute('class', c);
      }));
      if (!pose) { yo.setAttribute('visibility', 'hidden'); return; }
      // Quien graba está siempre abajo: el dibujo gira con la persona.
      const quiere = 90 - pose.azimut;
      angulo += ((quiere - angulo) % 360 + 540) % 360 - 180;
      giro.style.transform = `rotate(${angulo.toFixed(1)}deg)`;
      yo.removeAttribute('visibility');
      yo.setAttribute('cy', String(pose.elevacion > 53 ? 14 : pose.elevacion > 32 ? 28 : 42));
    },
  };
}

/** Lector de marcadores en segundo plano; una lectura a la vez. */
function lector() {
  const worker = new Worker(new URL('./tapete-worker.mjs', import.meta.url), { type: 'module' });
  let espera = null, n = 0;
  worker.onmessage = ({ data }) => { espera?.ok(data.marcas); espera = null; };
  worker.onerror = () => { espera?.ko(new Error('Este navegador no puede leer el tapete.')); espera = null; };
  return {
    leer: (img) => new Promise((ok, ko) => { espera = { ok, ko }; worker.postMessage({ id: ++n, width: img.width, height: img.height, buffer: img.data.buffer }, [img.data.buffer]); }),
    cerrar: () => { worker.terminate(); espera?.ok([]); },
  };
}

/** ¿Aparece el tapete en estas imágenes? (vídeo de la galería). Devuelve el formato o null. */
export async function buscarTapete(blobs) {
  const r = lector();
  const votos = {};
  try {
    for (const blob of blobs) {
      const bmp = await createImageBitmap(blob).catch(() => null);
      if (!bmp) continue;
      const k = Math.min(1, LADO_LECTURA / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(bmp, 0, 0, c.width, c.height);
      const w = bmp.width; bmp.close?.();
      const pose = w && new Localizador().situar(await r.leer(x.getImageData(0, 0, c.width, c.height)), c.width, c.height);
      if (pose) votos[pose.formato] = (votos[pose.formato] || 0) + 1;
    }
  } catch { return null; } finally { r.cerrar(); }
  const [f, n] = Object.entries(votos).sort((a, b) => b[1] - a[1])[0] || [];
  return n >= Math.max(2, blobs.length / 2) ? f : null;
}

/**
 * Nitidez en un recorte a resolución de foto alrededor de un marcador: sus bordes son iguales en todos los
 * escaneos. Medirla en el plato fallaba con la loza blanca, que casi no tiene bordes.
 */
export function nitidez({ data, width, height }) {
  const g = new Float32Array(width * height);
  let suma = 0, cuad = 0;
  for (let i = 0; i < g.length; i++) { const y = g[i] = (77 * data[4 * i] + 150 * data[4 * i + 1] + 29 * data[4 * i + 2]) / 256; suma += y; cuad += y * y; }
  const varianza = cuad / g.length - (suma / g.length) ** 2;
  if (varianza < 60) return 0;
  let e = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - width] - g[i + width];
    e += l * l;
  }
  return Math.sqrt(e / g.length / varianza);
}
/** Luz media de la escena (0–255) con una muestra de píxeles. */
export function luz({ data }) {
  let s = 0, n = 0;
  for (let i = 0; i < data.length; i += 4 * 97) { s += (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) / 256; n++; }
  return s / Math.max(1, n);
}

/** Textos según la situación. Separado para poder probarlo sin cámara. */
export function consejo(pose, cob) {
  if (!pose) return { texto: 'Apunta al plato. Tienen que verse los cuadros negros del tapete.', mal: true };
  if (pose.radio > 0.38 || pose.tags < 3) return { texto: 'Aléjate un poco.', mal: true };
  if (pose.radio < 0.15) return { texto: 'Acércate un poco.', mal: true };
  const [x, y] = pose.centro;
  if (x < 0.24 || x > 0.76 || y < 0.26 || y > 0.74) return { texto: 'Pon el plato en el centro de la pantalla.', mal: true };
  const s = cob.siguiente(pose);
  if (!s) return { texto: '¡Listo! Ya están todas las vistas.', destino: s };
  if (s.mover) return { texto: s.mover === 'baja' ? `Baja la cámara: ${ANILLOS[s.anillo].nombre.toLowerCase()}.` : `Sube la cámara: ${ANILLOS[s.anillo].nombre.toLowerCase()}.`, mover: s.mover, destino: s };
  if (s.grados < 24) return { texto: 'Perfecto. Rodea el plato despacio, sin parar.', destino: s };
  // El ángulo crece hacia la izquierda de quien mira el plato.
  return { texto: `Sigue hacia tu ${s.sentido > 0 ? 'izquierda' : 'derecha'}.`, mover: s.sentido > 0 ? 'izquierda' : 'derecha', destino: s };
}

/** @param meta recibe { mat } al terminar; meta.sinTapete = true si la persona prefiere seguir sin él. */
export async function* matCapture({ el, toJpeg, meta, solo = null }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } },
  }).catch((err) => {
    throw new Error(err?.name === 'NotAllowedError'
      ? 'Sin permiso para la cámara. Actívalo en los ajustes del navegador para esta web y vuelve a intentarlo.'
      : 'No se pudo abrir la cámara del móvil.');
  });
  const track = stream.getVideoTracks()[0];
  await maximaResolucion(track);
  const video = el('video', { class: 'guide-video', playsinline: '', muted: '', autoplay: '' });
  video.muted = true; video.playsInline = true; video.srcObject = stream;
  const domo = cupula(), cob = new Cobertura(ANILLOS, solo), loc = new Localizador(), marcas = lector();
  const cuenta = el('strong', { class: 'mat-count', text: `0 de ${cob.objetivo}` });
  const texto = el('p', { class: 'mat-tip', role: 'status', text: 'Buscando el tapete…' });
  const flecha = el('span', { class: 'mat-arrow', 'aria-hidden': 'true' });
  const barra = el('progress', { max: cob.objetivo, value: 0, 'aria-label': 'Vistas guardadas' });
  const enviadas = el('small', { class: 'sync-count', text: '0 enviadas' });
  const cancelar = el('button', { class: 'btn ghost', type: 'button', text: 'Cancelar' });
  const terminar = el('button', { class: 'btn accent', type: 'button', text: 'Terminar', hidden: true });
  const sin = el('button', { class: 'btn ghost', type: 'button', text: 'No tengo tapete', hidden: true });
  const overlay = el('div', { class: 'guide mat', role: 'dialog', 'aria-label': 'Escaneo guiado del plato' },
    video, domo.svg,
    el('div', { class: 'mat-panel' }, el('div', { class: 'mat-line' }, cuenta, enviadas), barra,
      el('div', { class: 'mat-line' }, flecha, texto), el('div', { class: 'row' }, cancelar, sin, terminar)));
  document.body.append(overlay);
  document.body.classList.add('guide-open');
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* la pantalla puede apagarse */ }

  const cola = []; let wake = null, fin = false, fallo = null;
  const acabar = (err = null) => { if (fin) return; fallo = err; fin = true; wake?.(); };
  cancelar.onclick = () => acabar(new Error('Escaneo cancelado.'));
  terminar.onclick = () => acabar();
  sin.onclick = () => { meta.sinTapete = true; acabar(new Error('sin tapete')); };
  // Una llamada corta la cámara: si ya hay vistas suficientes, se aprovecha lo hecho.
  const cortada = () => acabar(cob.suficiente() ? null : new Error('Se interrumpió la cámara. Abre de nuevo el escaneo.'));
  track?.addEventListener('ended', cortada);
  video.addEventListener('error', cortada);
  video.play().catch(cortada);

  const lienzo = () => document.createElement('canvas');
  let foto = lienzo(), mejor = lienzo();
  const chico = lienzo(), nitido = lienzo(); nitido.width = nitido.height = 192;
  const cx = chico.getContext('2d', { willReadFrequently: true }), cn = nitido.getContext('2d', { willReadFrequently: true });
  let candidata = null, antes = null, vel = 0, visto = performance.now(), anilloHecho = [];
  const notas = ANILLOS.map(() => []);
  const mediana = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];
  const decir = (t, clase = '') => { if (texto.textContent !== t) texto.textContent = t; overlay.dataset.status = clase; };
  const apuntar = (hacia) => { flecha.dataset.hacia = hacia || ''; };

  async function guardar() {
    const c = candidata; candidata = null;
    if (!c || !cob.falta(c.celda)) return;
    const blob = await toJpeg(mejor, 0.88);
    if (fin || !blob?.size) return;
    cob.marcar(c.celda);
    notas[c.celda.anillo].push(c.nota);
    meta.basta = cob.suficiente();
    cola.push(blob); wake?.();
    cuenta.textContent = `${cob.total} de ${cob.objetivo}`;
    barra.value = cob.total;
    const lleno = cob.completo(c.celda.anillo) && !anilloHecho[c.celda.anillo];
    if (lleno) anilloHecho[c.celda.anillo] = true;
    navigator.vibrate?.(lleno ? [90, 60, 90] : 18);
    terminar.hidden = !cob.suficiente();
    if (cob.terminado) acabar();
  }

  async function paso() {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || video.readyState < 2) return;
    const ahora = performance.now();
    // La misma imagen sirve para situarse y para guardarse: así la foto está justo donde se cree que está.
    const k = Math.min(1, LADO_FOTO / Math.max(w, h)), W = Math.round(w * k), H = Math.round(h * k);
    if (foto.width !== W || foto.height !== H) { foto.width = W; foto.height = H; }
    foto.getContext('2d').drawImage(video, 0, 0, W, H);
    const q = Math.min(1, LADO_LECTURA / Math.max(W, H)), a = Math.round(W * q), b = Math.round(H * q);
    if (chico.width !== a || chico.height !== b) { chico.width = a; chico.height = b; }
    cx.drawImage(foto, 0, 0, a, b);
    const img = cx.getImageData(0, 0, a, b), claridad = luz(img);
    const leidas = await marcas.leer(img);
    if (fin) return;
    const pose = loc.situar(leidas, a, b);
    if (pose) { visto = ahora; meta.mat = pose.formato; sin.hidden = true; } else if (ahora - visto > 7000 && !cob.total && !solo) sin.hidden = false;
    const c = consejo(pose, cob);
    domo.pintar(cob, pose, c.destino);
    if (!pose || c.mal) {
      if (pose || ahora - visto > 700) { decir(c.texto, 'wait'); apuntar(''); }
      if (candidata && ahora - candidata.t0 > 500) await guardar();
      antes = null;
      return;
    }
    // Velocidad real alrededor del plato, no del giro del móvil.
    const dt = antes ? (ahora - antes.t) / 1000 : 0;
    vel = dt > 0 && dt < 1 ? 0.6 * vel + 0.4 * Math.abs((pose.azimut - antes.az + 540) % 360 - 180) * Math.cos(pose.elevacion * Math.PI / 180) / dt : 0;
    antes = { az: pose.azimut, t: ahora };
    // Nitidez en el marcador más cercano al plato, sin reducir la foto.
    const medio = (m) => [m.corners.reduce((s, p) => s + p.x, 0) / 4 / a, m.corners.reduce((s, p) => s + p.y, 0) / 4 / b];
    const [mx, my] = leidas.map(medio).sort((p, r) => Math.hypot(p[0] - pose.centro[0], p[1] - pose.centro[1]) - Math.hypot(r[0] - pose.centro[0], r[1] - pose.centro[1]))[0];
    const px = Math.max(0, Math.min(W - 192, mx * W - 96)), py = Math.max(0, Math.min(H - 192, my * H - 96));
    cn.drawImage(foto, px, py, 192, 192, 0, 0, 192, 192);
    const nota = nitidez(cn.getImageData(0, 0, 192, 192));
    const celda = cob.celda(pose), clave = celda && `${celda.anillo}:${celda.tramo}`;
    if (candidata && (candidata.clave !== clave || (candidata.n >= 2 && ahora - candidata.t0 > 420))) await guardar();
    if (fin) return;
    const ref = celda && notas[celda.anillo].length > 4 ? mediana(notas[celda.anillo]) : 0;
    let aviso = null;
    if (vel > 38) aviso = 'Más despacio.';
    else if (cob.falta(celda)) {
      if (claridad < 42) aviso = 'Hace falta más luz.';
      else if (nota < 0.6 * ref) aviso = 'Imagen movida: más despacio.';
      else {
        if (!candidata) candidata = { clave, celda, t0: ahora, n: 0, nota: -1 };
        candidata.n++;
        if (nota > candidata.nota) { candidata.nota = nota; [mejor, foto] = [foto, mejor]; }
      }
    }
    decir(aviso || c.texto, aviso ? 'wait' : 'ok');
    apuntar(aviso ? '' : c.mover);
  }

  (async () => {
    while (!fin) {
      try { await paso(); } catch (err) { acabar(err); }
      await new Promise((r) => { if (video.requestVideoFrameCallback && !video.paused) { const t = setTimeout(r, 250); video.requestVideoFrameCallback(() => { clearTimeout(t); r(); }); } else setTimeout(r, 60); });
    }
  })();

  try {
    for (;;) {
      if (cola.length) { yield cola.shift(); continue; }
      if (fin) break;
      await new Promise((r) => { wake = r; });
      wake = null;
    }
    if (fallo) throw fallo;
  } finally {
    fin = true;
    marcas.cerrar();
    track?.removeEventListener('ended', cortada);
    stream.getTracks().forEach((t) => t.stop());
    lock?.release?.().catch?.(() => {});
    overlay.remove();
    document.body.classList.remove('guide-open');
  }
}
