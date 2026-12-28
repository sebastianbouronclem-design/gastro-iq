// Memoria del servidor. Las lecturas que se repiten (carta, locales, cola del motor) se contestan sin despertar a la base
// de datos y se olvidan todas con cualquier cambio del panel o del motor. Hay una sola instancia del servidor.
import { AppError } from './errores.mjs';

let generation = 0;
const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
export function changed() { generation += 1; for (const fn of listeners) fn(); }

/**
 * remember(clave, leer) → valor. `ttl` limita lo que puede tardar en verse un cambio hecho fuera del servidor.
 * keep: si la base de datos no responde, vale lo último leído, siempre que no haya habido cambios después.
 */
export function memory({ ttl, keep = false, max = 500 }) {
  const values = new Map(); const reading = new Map();
  onChange(() => { values.clear(); reading.clear(); });
  return function remember(key, read) {
    const hit = values.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    if (reading.has(key)) return reading.get(key);
    const from = generation;
    const job = (async () => {
      try {
        const value = await read();
        // Si algo cambió mientras se leía, este valor puede ser el viejo: se entrega, pero no se guarda.
        if (from === generation && value != null) {
          if (values.size >= max) values.delete(values.keys().next().value);
          values.set(key, { value, at: Date.now() });
        }
        return value;
      } catch (err) {
        if (keep && hit && from === generation && !(err instanceof AppError)) return hit.value;
        throw err;
      } finally { if (reading.get(key) === job) reading.delete(key); }
    })();
    reading.set(key, job);
    return job;
  };
}
