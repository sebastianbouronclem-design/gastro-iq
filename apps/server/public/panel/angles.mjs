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
export function planCaptura(bottle=false){
  const sectors=bottle?30:36;
  const tilts=bottle?[[36,61],[67,94]]:[[10,25],[40,55],[70,80]];
  return {sectors,tilts,target:sectors*tilts.length};
}
