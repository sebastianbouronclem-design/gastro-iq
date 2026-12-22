// La miniatura corresponde al centro del vídeo, donde se encuadra el plato.
export function medirVideo(rgba, side) {
  const gray = new Uint8Array(side * side);
  let sum = 0, clipped = 0, energy = 0;
  for (let i = 0; i < gray.length; i++) {
    const k = i * 4;
    const y = gray[i] = (77*rgba[k] + 150*rgba[k+1] + 29*rgba[k+2]) >> 8;
    sum += y;
    if (y <= 5 || y >= 250) clipped++;
  }
  const mean = sum / gray.length;
  if (mean < 18 || mean > 242 || clipped > gray.length * .65) return null;
  for (let row = 1; row < side-1; row++) {
    for (let col = 1; col < side-1; col++) {
      const i = row*side + col;
      const lap = 4*gray[i] - gray[i-1] - gray[i+1] - gray[i-side] - gray[i+side];
      energy += Math.min(lap*lap, 4096);
    }
  }
  const score = Math.sqrt(energy / ((side-2)**2)) * (1 - clipped / gray.length);
  if (score < 2) return null;
  // Promediar bloques reduce el ruido del sensor antes de comparar dos vistas.
  const signature = new Float32Array(16*16);
  const block = side / 16;
  for (let i = 0; i < gray.length; i++) {
    signature[Math.floor(i / (side*block))*16 + Math.floor((i%side)/block)] += (gray[i]-mean)/(block*block);
  }
  return { score, signature };
}

export function repetido(a,b) {
  let diff = 0;
  for (let i=0; i<a.length; i++) diff += Math.abs(a[i]-b[i]);
  return diff/a.length < 2.2;
}

// Solo se retiene un fotograma grande. Se cierra la ventana al cambiar de
// sector o tras un intervalo corto si el usuario sigue en el mismo ángulo.
export class Selector {
  constructor() { this.reset(); }
  reset() {
    this.best = null;
    this.history = [];
    this.scores = [];
  }
  cerrar(now, sector) {
    if (!this.best) return null;
    const elapsed = now-this.best.start;
    if (sector === this.best.sector && elapsed < (sector == null ? 850 : 650)) return null;
    const winner = this.best;
    this.best = null;
    return winner.samples >= 2 && elapsed >= 100 ? winner : null;
  }
  evaluar(frame, sector, now) {
    if (!frame) return 'calidad';
    const median = [...this.scores].sort((a,b)=>a-b)[Math.floor(this.scores.length/2)];
    this.scores.push(frame.score);
    if (this.scores.length > 25) this.scores.shift();
    if (median && frame.score < .65*median) return 'calidad';
    if (this.history.some(s => repetido(frame.signature,s))) return 'repetido';
    if (!this.best) this.best = { sector, start:now, score:0, samples:0 };
    this.best.samples++;
    if (frame.score <= this.best.score) return 'esperar';
    Object.assign(this.best, frame);
    return 'guardar';
  }
  confirmar(winner) {
    this.history.push(winner.signature);
  }
}

// Negociar con la pista elegida, sin cambiar de cámara ni interpolar píxeles.
export async function maximaResolucion(track) {
  if(!track?.applyConstraints)return;
  const before=track.getSettings?.()||{};
  const caps=track.getCapabilities?.()||{};
  const width=caps.width?.max||7680, height=caps.height?.max||4320;
  try {
    await track.applyConstraints({width:{ideal:width},height:{ideal:height},resizeMode:{ideal:'none'}});
    const next=track.getSettings?.()||{};
    if(next.width*next.height<before.width*before.height){
      await track.applyConstraints({width:{ideal:before.width},height:{ideal:before.height}});
    }
  }catch{ /* La pista original sigue siendo válida si no admite ajustes. */ }
}

// Muestreo temporal de vídeos importados. Comparar vistas en miniatura antes de codificar.
export function mejorVista(frames,history) {
  const valid=frames.filter(f=>f && !history.some(s=>repetido(s.signature,f.signature)));
  const scores=history.map(s=>s.score).filter(Number.isFinite).sort((a,b)=>a-b);
  const threshold=(scores[Math.floor(scores.length/2)]||0)*.55;
  return valid.filter(f=>f.score>=threshold).sort((a,b)=>b.score-a.score)[0];
}
