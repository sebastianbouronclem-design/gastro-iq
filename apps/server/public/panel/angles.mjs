// Ángulo del eje óptico respecto de la vertical, también en horizontal.
export function inclinacion(beta, gamma) {
  if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return null;
  const r = Math.PI / 180;
  return Math.acos(Math.cos(beta*r) * Math.cos(gamma*r)) / r;
}

export function cobertura(sectors, min) {
  return sectors.filter(Boolean).length >= min &&
    sectors.every((n,i) => n || sectors[(i+1) % sectors.length]);
}

// El sensor mide desde la vertical. Al operador de platos le mostramos elevación sobre la mesa.
export const SECTORES=24; // tres vueltas de 24 vistas: 72 fotos, el máximo por escaneo
export function planCaptura(bottle=false){
  const sectors=SECTORES;
  const tilts=bottle?[[36,55],[56,74],[75,90]]:[[10,25],[40,55],[70,80]];
  return {sectors,tilts,target:sectors*tilts.length};
}

// El rumbo representa la orientación del teléfono, no una posición física medida.
const PASO=360/SECTORES;
export const sectorDe=degrees=>Math.floor(((degrees+360+PASO/2)%360)/PASO);
export function difference(a,b){
  let sum=0;
  for(let i=0;i<a.length;i++)sum+=Math.abs(a[i]-b[i]);
  return sum/a.length;
}
export class Orbit {
  constructor(){
    this.covered=Array(SECTORES).fill(0);
    this.anchor=null;
    this.range=0;
    this.first=null;
  }
  add(sector,signature){
    if(sector==null||this.covered[sector])return false;
    this.covered[sector]=1;
    if(!this.anchor){this.anchor=signature;this.first=sector;}
    this.range=Math.max(this.range,difference(this.anchor,signature));
    return true;
  }
  closure(degrees,signature){
    if(degrees==null||!this.covered.every(Boolean)||!this.anchor)return false;
    const dist=Math.abs(degrees-this.first*PASO);
    return Math.min(dist,360-dist)<=7 && this.range>=5 && !!signature &&
      difference(this.anchor,signature)<=Math.min(24,this.range*.68);
  }
}
