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
