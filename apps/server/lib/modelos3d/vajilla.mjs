// Vajilla del restaurante. Cada escaneo sobre el tapete mide el plato; si ya se conocía, se reutiliza su forma.
import { q, one } from '../base/db.mjs';
import { AppError } from '../base/errores.mjs';


const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

/** Valida lo que envía el motor: medidas en cm y perfil del borde (radio relativo, altura relativa). */
export function parsePlate(raw) {
  let p = raw;
  if (typeof raw === 'string') { if (raw.length > 12_000) return null; try { p = JSON.parse(raw); } catch { return null; } }
  if (!p || typeof p !== 'object') return null;
  const widthCm = num(p.widthCm, 4, 80); const depthCm = num(p.depthCm, 4, 80); const heightCm = num(p.heightCm, 0.3, 30);
  const n = num(p.n, 1.5, 12);
  const line = (list) => (Array.isArray(list) && list.length >= 3 && list.length <= 80
    && list.every((x) => Array.isArray(x) && x.length === 2 && num(x[0], 0, 1.2) !== null && num(x[1], -0.5, 3) !== null)
    ? list.map(([r, h]) => [Math.round(r * 1e4) / 1e4, Math.round(h * 1e4) / 1e4]) : null);
  const arriba = line(p.arriba); const lateral = line(p.lateral);
  if (!widthCm || !depthCm || !heightCm || !n || !arriba || !lateral) return null;
  return { widthCm, depthCm, heightCm, n, arriba, lateral, cobertura: num(p.cobertura, 0, 1) ?? 0 };
}

const close = (a, b, cm, rel) => Math.abs(a - b) <= Math.max(cm, rel * b);

/** Guarda el plato medido o suma un uso al que ya existía (mismo tamaño y forma). */
export async function learnPlate(plate) {
  if (!plate) return null;
  const rows = await q('SELECT * FROM vajilla ORDER BY uses DESC, id');
  const same = rows.find((r) => close(plate.widthCm, r.width_cm, 0.4, 0.015) && close(plate.depthCm, r.depth_cm, 0.4, 0.015)
    && close(plate.heightCm, r.height_cm, 0.35, 0.12) && Math.abs(plate.n - r.shape.n) < 1.2);
  if (same) {
    const better = plate.cobertura > (same.shape.cobertura || 0) + 0.03;
    await q('UPDATE vajilla SET uses=uses+1, updated_at=now(), shape=CASE WHEN $2 THEN $3::jsonb ELSE shape END WHERE id=$1', [same.id, better, JSON.stringify(shapeOf(plate))]);
    return { id: Number(same.id), name: same.name, known: true };
  }
  const size = (x) => String(Math.round(x * 10) / 10).replace('.', ',');
  const round = Math.abs(plate.widthCm - plate.depthCm) < 0.04 * plate.widthCm && plate.n < 2.8;
  const name = `${plate.heightCm > 0.16 * plate.widthCm ? 'Plato hondo' : round ? 'Plato' : 'Fuente'} de ${round ? size((plate.widthCm + plate.depthCm) / 2) : `${size(plate.widthCm)} × ${size(plate.depthCm)}`} cm`;
  const row = await one('INSERT INTO vajilla(name,width_cm,depth_cm,height_cm,shape) VALUES($1,$2,$3,$4,$5) RETURNING id', [name, plate.widthCm, plate.depthCm, plate.heightCm, JSON.stringify(shapeOf(plate))]);
  return { id: Number(row.id), name, known: false };
}
const shapeOf = ({ n, arriba, lateral, cobertura }) => ({ n, arriba, lateral, cobertura });

/** Para el motor: la forma de cada plato conocido, en el mismo formato en que la envía. */
export async function plateLibrary() {
  return (await q('SELECT * FROM vajilla ORDER BY uses DESC, id LIMIT 40')).map((r) => ({
    id: Number(r.id), name: r.name, widthCm: r.width_cm, depthCm: r.depth_cm, heightCm: r.height_cm, ...r.shape }));
}
export async function listPlates() {
  return (await q('SELECT id,name,width_cm,depth_cm,height_cm,uses,updated_at FROM vajilla ORDER BY uses DESC, id')).map((r) => ({
    id: Number(r.id), name: r.name, widthCm: r.width_cm, depthCm: r.depth_cm, heightCm: r.height_cm, uses: r.uses, updatedAt: r.updated_at }));
}
export async function renamePlate(id, name) {
  const clean = typeof name === 'string' ? name.trim().slice(0, 60) : '';
  if (!clean) throw new AppError('Escribe un nombre para la vajilla.');
  if (!await one('UPDATE vajilla SET name=$2 WHERE id=$1 RETURNING id', [Number(id) || 0, clean])) throw new AppError('Esa vajilla no existe', 404);
}
export async function removePlate(id) { await q('DELETE FROM vajilla WHERE id=$1', [Number(id) || 0]); }
