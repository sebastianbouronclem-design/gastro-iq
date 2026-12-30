// Tapete de escaneo en el móvil: disposición de los marcadores y posición de la cámara a partir de ellos.
// La disposición es la de tools/make-tapete.py (una prueba comprueba que coinciden).
const FORMATOS = { A2: [594, 420, 168, 186, 24, 36, 46, 0], A3: [420, 297, 113, 126, 20, 27, 35, 200] };

/** id → [x, y, lado] en mm desde el centro; x a la derecha e y hacia abajo del papel. */
export function tapete(formato) {
  const [w, h, radio, ra, la, lado, paso, primero] = FORMATOS[formato];
  const tags = new Map();
  for (let k = 0; k < 24; k++) {
    const a = 2 * Math.PI * (k + 0.5) / 24;
    tags.set(primero + k, [ra * Math.cos(a), ra * Math.sin(a), la]);
  }
  const nx = Math.floor((w - 18) / paso), ny = Math.floor((h - 18) / paso), borde = lado * 5 / 8;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i - (nx - 1) / 2) * paso, y = (j - (ny - 1) / 2) * paso;
    if (Math.hypot(Math.max(Math.abs(x) - borde, 0), Math.max(Math.abs(y) - borde, 0)) >= ra + la * 0.72) tags.set(primero + tags.size, [x, y, lado]);
  }
  return { ancho: w, alto: h, radio, tags };
}
const MAPAS = { A2: tapete('A2'), A3: tapete('A3') };
export const formatoDe = (id) => Object.keys(MAPAS).find((f) => MAPAS[f].tags.has(id)) || null;

/** Resuelve A·x = b (8×8) por Gauss con pivote. */
function resolver(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    if (Math.abs(A[p][i]) < 1e-12) return null;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / A[i][i];
      if (!f) continue;
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let c = i + 1; c < n; c++) b[i] -= A[i][c] * b[c];
    b[i] /= A[i][i];
  }
  return b;
}

/** Homografía papel → imagen por mínimos cuadrados. `pares`: [X, Y, u, v] ya normalizados. */
function homografia(pares) {
  const A = Array.from({ length: 8 }, () => Array(8).fill(0)), b = Array(8).fill(0);
  const fila = (r, y) => { for (let i = 0; i < 8; i++) { if (!r[i]) continue; for (let j = 0; j < 8; j++) A[i][j] += r[i] * r[j]; b[i] += r[i] * y; } };
  for (const [X, Y, u, v] of pares) {
    fila([X, Y, 1, 0, 0, 0, -u * X, -u * Y], u);
    fila([0, 0, 0, X, Y, 1, -v * X, -v * Y], v);
  }
  const h = resolver(A, b);
  return h && [...h, 1];
}

/**
 * Posición de la cámara respecto al plato. La distancia focal no se conoce en el navegador: se va
 * aprendiendo de las propias vistas inclinadas (una por cámara, no cambia durante el escaneo).
 */
export class Localizador {
  constructor() { this.num = 0; this.den = 0; this.f = 0.78; this.formato = null; }

  /** marcas: [{ id, corners: [{x,y}×4] }], en una imagen de w × h. Devuelve null si no se puede situar. */
  situar(marcas, w, h) {
    const votos = {};
    for (const m of marcas) { const f = formatoDe(m.id); if (f) votos[f] = (votos[f] || 0) + 1; }
    const formato = Object.keys(votos).sort((a, b) => votos[b] - votos[a])[0];
    if (!formato) return null;
    const mapa = MAPAS[formato], lado = Math.max(w, h);
    const utiles = marcas.filter((m) => mapa.tags.has(m.id));
    if (utiles.length < 2) return null;
    const pares = (lista) => lista.flatMap((m) => {
      const [x, y, l] = mapa.tags.get(m.id), s = l / 2;
      return [[-s, -s], [s, -s], [s, s], [-s, s]].map(([a, b], i) => [(x + a) / 200, (y + b) / 200, (m.corners[i].x - w / 2) / lado, (m.corners[i].y - h / 2) / lado]);
    });
    let buenos = utiles, H = homografia(pares(utiles));
    if (!H) return null;
    // Una lectura falsa no debe mover la cámara: se descartan las que no encajan y se repite.
    const error = (m) => {
      const p = pares([m]);
      return p.reduce((s, [X, Y, u, v]) => { const d = H[6] * X + H[7] * Y + 1; return s + Math.hypot((H[0] * X + H[1] * Y + H[2]) / d - u, (H[3] * X + H[4] * Y + H[5]) / d - v); }, 0) / 4;
    };
    for (let k = 0; k < 2; k++) {
      const e = buenos.map(error), med = [...e].sort((a, b) => a - b)[e.length >> 1];
      const quedan = buenos.filter((_, i) => e[i] <= Math.max(0.004, 3 * med));
      if (quedan.length === buenos.length || quedan.length < 2) break;
      buenos = quedan;
      H = homografia(pares(buenos));
      if (!H) return null;
    }
    const fallo = buenos.reduce((s, m) => s + error(m), 0) / buenos.length;
    if (fallo > 0.012) return null;
    const [a, b, tx, c, d, ty, g, i] = H;
    // Focal: las dos direcciones del papel son perpendiculares y miden lo mismo.
    const k = 1 / (a * a + b * b + c * c + d * d + g * g + i * i);
    const p1 = (a * b + c * d) * k, q1 = g * i * k, p2 = (a * a + c * c - b * b - d * d) * k, q2 = (g * g - i * i) * k;
    if (buenos.length >= 5) {
      this.num -= p1 * q1 + p2 * q2; this.den += p1 * p1 + p2 * p2;
      const inv = this.num / this.den;
      if (this.den > 0.02 && inv > 0) this.f += 0.25 * (Math.min(1.35, Math.max(0.5, 1 / Math.sqrt(inv))) - this.f);
    }
    const f = this.f;
    let r1 = [a / f, c / f, g], r2 = [b / f, d / f, i], t = [tx / f, ty / f, 1];
    const n = 2 / (Math.hypot(...r1) + Math.hypot(...r2));
    r1 = r1.map((x) => x * n); r2 = r2.map((x) => x * n); t = t.map((x) => x * n * 200); // mm
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    // Centro de la cámara en el papel: x, y (hacia abajo) y altura sobre la mesa.
    const x = -dot(r1, t), y = -dot(r2, t), z = dot(r3, t);
    const distancia = Math.hypot(x, y, z);
    if (!(z > 0) || !(distancia > 80 && distancia < 2500)) return null;
    this.formato = formato;
    return {
      formato, tags: buenos.length, error: fallo, distancia,
      elevacion: Math.asin(Math.min(1, z / distancia)) * 180 / Math.PI,
      azimut: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360,
      centro: [tx + 0.5 * (w / lado), ty + 0.5 * (h / lado)].map((v, j) => v / ((j ? h : w) / lado)), // 0–1 en la imagen
      radio: f * mapa.radio / distancia, // tamaño aparente de la zona del plato, en fracción del lado mayor
    };
  }
}

// Tres alturas. Los tramos de cada una bastan para que cada zona se vea desde muchas posiciones.
export const ANILLOS = [
  { nombre: 'Desde arriba', min: 54, max: 80, centro: 64, tramos: 16 },
  { nombre: 'A media altura', min: 33, max: 52, centro: 42, tramos: 24 },
  { nombre: 'Casi a ras de mesa', min: 14, max: 31, centro: 23, tramos: 24 },
];
export const OBJETIVO = ANILLOS.reduce((n, a) => n + a.tramos, 0);

/** Qué vistas hay y cuáles faltan. */
export class Cobertura {
  /** @param solo Set de «anillo:tramo» para pedir únicamente esas vistas (al completar un 3D). */
  constructor(anillos = ANILLOS, solo = null) {
    this.anillos = anillos; this.solo = solo; this.total = 0;
    this.hechas = anillos.map((a, i) => Array.from({ length: a.tramos }, (_, k) => Boolean(solo) && !solo.has(`${i}:${k}`)));
    this.objetivo = this.hechas.flat().filter((x) => !x).length;
  }
  celda({ elevacion, azimut }) {
    const i = this.anillos.findIndex((a) => elevacion >= a.min && elevacion <= a.max);
    return i < 0 ? null : { anillo: i, tramo: Math.floor(azimut / 360 * this.anillos[i].tramos) % this.anillos[i].tramos };
  }
  falta(c) { return !!c && !this.hechas[c.anillo][c.tramo]; }
  marcar(c) { if (!this.falta(c)) return false; this.hechas[c.anillo][c.tramo] = true; this.total++; return true; }
  llenas(i) { return this.hechas[i].filter(Boolean).length; }
  completo(i) { return this.llenas(i) === this.anillos[i].tramos; }
  /** Suficiente para reconstruir aunque queden tramos sueltos: sin huecos de dos seguidos y casi todo hecho. */
  suficiente() {
    if (this.solo) return this.total >= Math.min(this.objetivo, Math.max(4, Math.ceil(this.objetivo * 0.75)));
    return this.anillos.every((a, i) => this.llenas(i) >= Math.ceil(a.tramos * (i === 2 ? 0.7 : 0.85)) &&
      this.hechas[i].every((x, k) => x || this.hechas[i][(k + 1) % a.tramos] || (i === 2 && this.hechas[i][(k + 2) % a.tramos])));
  }
  get terminado() { return this.anillos.every((_, i) => this.completo(i)); }
  /** Siguiente paso: tramo pendiente más cercano en la altura actual; si está completa, otra altura. */
  siguiente(pose) {
    const aqui = this.celda(pose);
    let i = aqui ? aqui.anillo : -1;
    if (i < 0 || this.completo(i)) {
      const libres = this.anillos.map((_, k) => k).filter((k) => !this.completo(k));
      if (!libres.length) return null;
      i = libres.sort((a, b) => Math.abs(this.anillos[a].centro - pose.elevacion) - Math.abs(this.anillos[b].centro - pose.elevacion))[0];
      if (aqui) return { anillo: i, mover: this.anillos[i].centro < pose.elevacion ? 'baja' : 'sube' };
    }
    const n = this.anillos[i].tramos, k = Math.floor(pose.azimut / 360 * n) % n;
    let mejor = null;
    for (let d = 0; d <= n / 2 && mejor === null; d++) for (const s of [1, -1]) if (!this.hechas[i][(k + d * s + n) % n]) { mejor = { grados: Math.round(d * 360 / n), sentido: s }; break; }
    const mover = pose.elevacion < this.anillos[i].min ? 'sube' : pose.elevacion > this.anillos[i].max ? 'baja' : null;
    return { anillo: i, mover, ...mejor };
  }
}

/** Escala de impresión a partir de lo que mide la línea de 10 cm. */
export function escalaImpresa(cm) {
  const n = Number(String(cm).replace(',', '.'));
  return Number.isFinite(n) && n >= 8.5 && n <= 11.5 ? Math.round(n * 100) / 1000 : null;
}
