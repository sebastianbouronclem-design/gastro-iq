// Ajustes de cada local (nombre, moneda, avisos de la carta) y datos del responsable del servicio.
import { q, setSetting } from '../base/db.mjs';
import { text, truthy } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';

// Moneda oficial de los precios y formato en el que se escriben.
export const CURRENCIES = { EUR: 'es-ES', PEN: 'es-PE', USD: 'es-PE' };

/** Todos los ajustes del local en una sola consulta. */
export async function allSettings() {
  return Object.fromEntries((await q('SELECT key, value FROM settings')).map((r) => [r.key, r.value]));
}

export async function getSettings(all) {
  const s = all || await allSettings();
  return {
    name: s.name || 'Mi restaurante',
    tagline: s.tagline || '',
    demo: s.demo !== 'false',
    currency: CURRENCIES[s.currency] ? s.currency : 'EUR',
    locale: CURRENCIES[s.currency] || 'es-ES',
    priceNote: s.price_note || '',
  };
}

export async function saveSettings(body) {
  const entries = {
    name: text(body.name, 80) || 'Mi restaurante',
    tagline: text(body.tagline, 140),
    demo: truthy(body.demo) ? 'true' : 'false',
  };
  if (body.currency !== undefined) {
    if (!CURRENCIES[body.currency]) throw new AppError('Moneda no admitida.');
    entries.currency = body.currency;
  }
  if (body.priceNote !== undefined) entries.price_note = text(body.priceNote, 160);
  for (const [key, value] of Object.entries(entries)) {
    await setSetting(key, value);
  }
  return getSettings();
}

/** Responsable del servicio, común a todos los locales. Es público. Sin nombre y correo no se enlaza la página de privacidad. */
const LEGAL = { name: 120, contact: 120, address: 160, doc: 20, whatsapp: 15 };
export async function legalInfo() {
  const rows = await q("SELECT key,value FROM public.settings WHERE key LIKE 'legal!_%' ESCAPE '!'");
  const s = Object.fromEntries(rows.map((r) => [r.key.slice(6), r.value]));
  const full = s.name && s.contact;
  return Object.fromEntries(Object.keys(LEGAL).map((k) => [k, full ? s[k] || '' : '']));
}
export async function saveLegal(body) {
  const v = Object.fromEntries(Object.entries(LEGAL).map(([k, max]) => [k, text(k === 'whatsapp' ? String(body[k] || '').replace(/[\s().+-]/g, '') : body[k], max + 1)]));
  if (Object.values(v).some(Boolean)) {
    if (!v.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.contact)) throw new AppError('Escribe el nombre del responsable y un correo válido.');
    if (!v.address) throw new AppError('Falta el domicilio: la ley pide publicarlo.');
    if (v.whatsapp && !/^[1-9]\d{8,14}$/.test(v.whatsapp)) throw new AppError('Escribe el WhatsApp con el código del país, por ejemplo +51 999 999 999.');
    if (v.doc && !/^[A-Za-z0-9-]{6,20}$/.test(v.doc)) throw new AppError('Revisa el RUC o NIF.');
  }
  for (const [key, value] of Object.entries(v)) {
    await q('INSERT INTO public.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [`legal_${key}`, value.slice(0, LEGAL[key])]);
  }
  return legalInfo();
}
