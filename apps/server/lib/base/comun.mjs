// Ayudantes pequeños que usan varios módulos.
import { createHash } from 'node:crypto';

export const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const text = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const truthy = (v) => v === true || v === 'true' || v === 'on' || v === '1';

/** Número positivo escrito por una persona («26,5»), o null. */
export function positive(v) {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Medida que se enseña en la carta: «26 cm · 4,5 cm de alto». */
export function sizeText(widthCm, heightCm) {
  if (!widthCm) return '';
  const cm = (n) => `${String(Math.round(n * 10) / 10).replace('.', ',')} cm`;
  return heightCm ? `${cm(widthCm)} · ${cm(heightCm)} de alto` : cm(widthCm);
}

export const slug = (value) => String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** JSON guardado por el servidor. Si está dañado, el valor por defecto en vez de un error. */
export function parseJson(value, fallback = null) {
  try { return JSON.parse(value) ?? fallback; } catch { return fallback; }
}
