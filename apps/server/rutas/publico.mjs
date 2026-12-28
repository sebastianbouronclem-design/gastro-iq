// Lo que ve un cliente que abre la carta: sin sesión, sin cookies y sin nada que lo identifique.
import { join } from 'node:path';
import express from 'express';
import { restaurant, one } from '../lib/base/db.mjs';
import { getSettings } from '../lib/carta/ajustes.mjs';
import { publicFiles, publicMenu, themeCss } from '../lib/carta/carta.mjs';
import { UUID } from '../lib/base/comun.mjs';
import { rateLimit, sameOrigin } from '../lib/base/http.mjs';
import { exchangeRates } from '../lib/carta/idiomas.mjs';
import { recordEvent, saveFeedback } from '../lib/carta/medicion.mjs';
import { syncScans } from '../lib/modelos3d/kiri.mjs';
import { prefix } from '../lib/servicio/locales.mjs';
import { getFile, mediaBytes, mediaHead } from '../lib/carta/archivos.mjs';
import { workshop } from '../lib/modelos3d/taller.mjs';
import { quickRoute, sendRanges } from '../lib/carta/entrega.mjs';

export const tableLabel = (v) => (typeof v === 'string' && /^[\w-]{1,10}$/.test(v) ? v : '');

/** Direcciones comunes a todos los locales. */
export function commonRoutes(app, { wrap, legalInfo, signupOpen }) {
  // El QR apunta a una identidad permanente. La redirección se resuelve en cada visita.
  app.get('/q/:key', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let path = '/';
    if (req.params.key !== 'carta') {
      const row = UUID.test(req.params.key) && await one('SELECT slug,active FROM public.giq_restaurants WHERE qr_key=$1', [req.params.key]);
      if (!row) return res.sendStatus(404);
      if (!row.active) return res.status(403).send('Restaurante no disponible.');
      path = `/r/${row.slug}/`;
    }
    const mesa = tableLabel(req.query.mesa);
    res.redirect(302, `${path}?qr=1${mesa ? `&mesa=${mesa}` : ''}`);
  }));
  app.get('/api/legal', wrap(async (_req, res) => res.set('Cache-Control', 'public, max-age=300').json(await legalInfo())));
  app.get('/privacidad', (_req, res) => res.redirect(302, '/privacidad.html'));
  app.get('/registro', (_req, res) => res.redirect(302, signupOpen ? '/panel/?registro' : '/restaurantes.html'));
}

export function publicRoutes(site, { auth, wrap, json, version }) {
  // No toca la base de datos: quien vigile esta dirección no la mantiene despierta.
  site.get('/healthz', (_req, res) => res.json({ ok: true, version }));

  // La carta lee menu.json; en el laboratorio es un archivo y aquí sale de la base de datos.
  site.get(['/menu.json', '/api/menu'], wrap(async (req, res) => {
    res.set('Cache-Control', 'no-cache').type('json').send(await publicMenu(typeof req.query.lang === 'string' ? req.query.lang : undefined));
  }));
  site.get('/api/rates', wrap(async (_req, res) => {
    const r = await exchangeRates();
    // Incompletos no se guardan: el siguiente intento puede traer lo que falta.
    res.set('Cache-Control', r.complete ? 'public, max-age=3600' : 'no-store').json({ base: 'EUR', date: r.date, rates: r.values });
  }));
  // Diseño elegido en el panel. no-cache + ETag: los cambios se ven en la siguiente visita.
  site.get('/theme.css', wrap(async (_req, res) => res.set('Cache-Control', 'no-cache').type('text/css').send(await themeCss())));

  /* ---------- Fotos y modelos ----------
   * Cualquiera puede ver los de platos publicados. Los demás (platos ocultos, borradores, versiones anteriores) exigen sesión. */
  const allowed = wrap(async (req, res, next) => {
    const id = req.params.id || req.params.file.split('.')[0];
    if (!UUID.test(id)) return res.status(404).end();
    const file = (await publicFiles()).get(id);
    if (!file && !await auth.sessionUser(req)) return res.status(404).end();
    res.locals.file = file;
    // Un archivo no cambia nunca, pero un plato se puede ocultar: se guarda en el móvil del cliente, no en intermediarios.
    res.locals.mediaCache = file ? 'private, max-age=604800, immutable' : 'private, no-store';
    next();
  });
  site.get('/quick/:id.usdz', allowed, rateLimit({ windowMs: 60_000, max: 100 }), quickRoute((id) => getFile(id, true), (bytes) => workshop('iphone', bytes)));
  site.get(['/media/:file', '/mobile/:file'], allowed, wrap(async (req, res) => {
    const [, id, ext] = /^([0-9a-f-]{36})\.(glb|webp)$/.exec(req.params.file) || [];
    const mobile = req.path.startsWith('/mobile/');
    if (!id || (mobile && ext !== 'glb')) return res.status(404).end();
    const known = res.locals.file;
    const file = known ? { mime: known.mime, sha256: mobile ? known.mobile : known.sha256 } : await mediaHead(id, mobile);
    if (!file?.sha256) return res.status(404).end();
    const etag = `"${file.sha256}"`;
    res.set({ 'Content-Type': file.mime, 'Cache-Control': res.locals.mediaCache, ETag: etag });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    const bytes = await mediaBytes(id, file.sha256, mobile);
    if (!bytes) return res.status(404).end();
    if (file.mime !== 'model/gltf-binary') return res.send(bytes);
    res.set('Accept-Ranges', 'bytes');
    sendRanges(req, res, bytes);
  }));

  site.post('/api/events', rateLimit({ windowMs: 60_000, max: 120 }), json, (req, res) => { recordEvent(req.body); res.status(204).end(); });
  site.post('/api/feedback', rateLimit({ windowMs: 3_600_000, max: 10, message: 'Has enviado varias respuestas. Prueba más tarde.' }), json, wrap(async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Envía el cuestionario desde la página de Gastro IQ.' });
    await saveFeedback(req.body);
    res.status(201).json({ ok: true });
  }));

  // KIRI avisa aquí cuando termina un escaneo. No se confía en el contenido: solo sirve para volver a consultar el estado.
  site.post('/api/kiri/webhook', rateLimit({ windowMs: 60_000, max: 30 }), (_req, res) => {
    if (restaurant()) return res.status(404).end();
    syncScans().catch(() => {});
    res.json({ ok: true });
  });
}

export function staticFiles(site, { wrap, cartaDir, panelDir }) {
  site.use('/fonts', express.static(join(cartaDir, 'fonts'), { maxAge: '30d', immutable: true }));
  // El panel se puede poner en la pantalla de inicio (en iPhone es la única forma de recibir avisos).
  site.get('/panel/manifest.webmanifest', wrap(async (_req, res) => {
    const start = `${prefix()}/panel/`;
    res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(JSON.stringify({
      id: start, start_url: start, scope: start, name: `Mi carta · ${(await getSettings()).name}`, short_name: 'Mi carta', lang: 'es', display: 'standalone', background_color: '#f4f4f2', theme_color: '#141414',
      icons: [{ src: 'icono-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icono-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
    }));
  }));
  site.use('/panel', express.static(panelDir, { maxAge: 0 }));
  site.use(express.static(cartaDir, { maxAge: '5m', index: 'index.html' }));
  site.use('/api', (_req, res) => res.status(404).json({ error: 'No encontrado' }));
}
