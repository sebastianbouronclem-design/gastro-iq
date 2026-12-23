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

// Coordenadas del retículo en el vídeo original (object-fit: cover).
export function regionGuia(w,h,vw,vh,bottle){
  const scale=Math.max(vw/w,vh/h);
  const a=(bottle?Math.min(.41*vw,.29*vh):Math.min(.62*vw,.46*vh))/scale;
  const b=bottle ? .62*vh/scale : a;
  return [(w-a)/2,h/2-.05*vh/scale-b/2,a,b];
}

// Estimación óptica por franjas. Una superficie lisa no implica que falte una pieza.
export function diagnostico(rgba,side,bottle){
  const bands=['Tapón','Etiqueta','Base'];
  const zones=[0,1,2].map(()=>({n:0,light:0,white:0,edges:0}));
  for(let y=1;y<side-1;y+=2)for(let x=1;x<side-1;x+=2){
    const i=4*(y*side+x), g=rgba[i+1];
    const zone=zones[Math.floor(3*y/side)];
    zone.n++;
    zone.light+=(rgba[i]+2*g+rgba[i+2])/4;
    if(Math.min(rgba[i],g,rgba[i+2])>246)zone.white++;
    if(Math.abs(g-rgba[i-3])+Math.abs(g-rgba[i+1-side*4])>15)zone.edges++;
  }
  const total=zones.reduce((s,z)=>s+z.n,0);
  const mean=zones.reduce((s,z)=>s+z.light,0)/total;
  const glare=Math.max(...zones.map(z=>z.white/z.n));
  const weak=zones.findIndex(z=>z.edges/z.n<.012);
  const alert=mean<35?'Más luz':mean>232?'Baja la exposición':glare>.24?'Evita reflejos':
    bottle && weak>=0?'Revisa · '+bands[weak]:'';
  const factor=(1-.45*Math.min(1,glare))*(bottle ? .7+.1*zones.filter(z=>z.edges/z.n>=.012).length:1);
  return {alert,factor};
}

// Solo ahorrar la tercera búsqueda si ya hay una referencia temporal y buena nitidez.
export function suficiente(frames,history){
  if(history.length<5 || frames.length<2)return false;
  const last=frames.at(-1);
  const scores=history.slice(-9).map(f=>f.score).sort((a,b)=>a-b);
  return !last.alert && last.score>=scores[Math.floor(scores.length/2)] &&
    mejorVista(frames,history)===last;
}

export function rumbo(zonas,actual){
  const n=zonas.length;
  if(actual==null || !zonas[actual])return null;
  for(let i=1;i<=Math.floor(n/2);i++){
    for(const signo of [1,-1]){
      const destino=(actual+i*signo+n)%n;
      if(!zonas[destino])return {destino,grados:Math.round(i*360/n),sentido:signo>0?'horario':'antihorario'};
    }
  }
  return null;
}

// Estimación orientativa. Exigir dos bordes repetibles en varias líneas antes de sugerir un cambio.
export function encuadrePlato(pixels,side,loop){
  const left=[],right=[];
  const neutral={alert:'',factor:1};
  for(let j=-5;j<=5;j++){
    const y=Math.round(side*(.5+j*.025/[1.05,1.42,2.8][loop]));
    const edge=dir=>{
      for(let k=4;k<side*.29;k++){
        const x=dir>0?k:side-1-k;
        const i=4*(side*y+x);
        let diff=0;
        for(let c=0;c<3;c++)diff+=Math.abs(pixels[i+c+4]-pixels[i+c-4]);
        if(diff<=90)continue;
        let noise=0;
        for(let c=0;c<3;c++)for(const sign of [-1,1]){
          for(let j=1;j<4;j++)noise+=Math.abs(pixels[i+c+sign*j*4]-pixels[i+c+sign*(j+1)*4]);
        }
        if(noise<Math.min(230,diff*1.4))return x/side;
      }
    };
    const a=edge(1),b=edge(-1);
    if(a!=null&&b!=null){left.push(a);right.push(b);}
  }
  if(left.length<7)return neutral;
  const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
  const l=median(left),r=median(right);
  if([left,right].some(a=>a[Math.floor(.8*a.length)]-a[Math.floor(.2*a.length)]>.055))return neutral;
  const alert=Math.abs(l+r-1)>.09?'Centra el plato':r-l>.87?'Aléjate un poco':r-l<.73?'Acércate un poco':'';
  return alert?{alert,factor:.75}:neutral;
}
