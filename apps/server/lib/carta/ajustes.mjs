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

/** Responsable del servicio, común a todos los locales. Sin nombre y correo no se enlaza la página de privacidad. */
export async function legalInfo() {
  const rows = await q("SELECT key,value FROM public.settings WHERE key IN ('legal_name','legal_contact','legal_address')");
  const s = Object.fromEntries(rows.map((r) => [r.key.slice(6), r.value]));
  return s.name && s.contact ? { name: s.name, contact: s.contact, address: s.address || '' } : { name: '', contact: '', address: '' };
}
export async function saveLegal(body) {
  const contact = text(body.contact, 120), name = text(body.name, 120);
  if ((name || contact) && !(name && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))) throw new AppError('Escribe el nombre del responsable y un correo válido.');
  for (const [key, value] of [['legal_name', name], ['legal_contact', contact], ['legal_address', text(body.address, 160)]]) {
    await q('INSERT INTO public.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
  }
  return legalInfo();
}
