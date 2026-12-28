// Limpieza diaria: lo que la página de privacidad dice que se borra, se borra aunque nadie entre al panel.
import { inRestaurant, q, one, tx, getSetting, setSetting } from '../base/db.mjs';
import { describe } from '../base/errores.mjs';
import { freeSpace } from '../modelos3d/fotogramas.mjs';

const DAY = 24 * 3600_000;
export const KEEP = { audit: '180 days', events: '800 days', feedback: '730 days', upload: '12 hours' };

/** Un local (o la raíz). Devuelve cuánto se borró de cada cosa. */
export async function cleanSite() {
  const gone = await tx(async () => ({
    // El móvil conserva las fotos hasta el final: si vuelve más tarde, las envía otra vez desde el principio.
    envios: (await q(`DELETE FROM scans WHERE status='enviando' AND updated_at < now()-interval '${KEEP.upload}' RETURNING 1`)).length,
    fotos: (await q("DELETE FROM scan_frames f USING scans s WHERE s.id=f.scan_id AND s.status IN ('listo','fallido') RETURNING 1")).length,
    actividad: (await q(`DELETE FROM audit WHERE at < now()-interval '${KEEP.audit}' RETURNING 1`)).length,
    visitas: (await q(`DELETE FROM events WHERE created_at < now()-interval '${KEEP.events}' RETURNING 1`)).length,
    cuestionarios: (await q(`DELETE FROM feedback WHERE created_at < now()-interval '${KEEP.feedback}' RETURNING 1`)).length,
    // Restos de una subida que se cortó a medias. El día de margen deja terminar a las que están en marcha.
    archivos: (await q(`DELETE FROM media m WHERE m.created_at < now()-interval '1 day'
      AND NOT EXISTS (SELECT 1 FROM dishes d WHERE m.id IN (d.photo_id,d.model_id,d.draft_model_id,d.previous_model_id))
      AND NOT EXISTS (SELECT 1 FROM settings s WHERE s.key='logo_id' AND s.value=m.id::text) RETURNING 1`)).length,
  }));
  if ((gone.envios || gone.fotos) && !await one('SELECT 1 FROM scan_frames LIMIT 1')) freeSpace();
  return gone;
}

export async function clean(now = Date.now()) {
  if (now - (Date.parse(await getSetting('limpieza_ultima') || '') || 0) < 0.9 * DAY) return null;
  const total = {};
  for (const site of [null, ...await q('SELECT id,slug FROM public.giq_restaurants ORDER BY id')]) {
    for (const [k, n] of Object.entries(await inRestaurant(site, cleanSite))) total[k] = (total[k] || 0) + n;
  }
  await setSetting('limpieza_ultima', new Date(now).toISOString());
  if (Object.values(total).some(Boolean)) console.log('[limpieza]', Object.entries(total).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(' · '));
  return total;
}

/** Al poco de arrancar (la base de datos ya está despierta) y una vez al día si el servidor sigue encendido. */
export function scheduleCleaning() {
  const run = () => clean().catch((err) => console.error('[limpieza]', describe(err)));
  setTimeout(run, 60_000).unref();
  setInterval(run, DAY).unref();
}
