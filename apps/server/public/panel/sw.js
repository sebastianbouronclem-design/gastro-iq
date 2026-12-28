// Solo para los avisos: no guarda páginas ni interviene en las peticiones.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* aviso sin contenido */ }
  e.waitUntil(self.registration.showNotification(m.title || 'Gastro IQ', {
    body: m.body || '', tag: m.tag, renotify: Boolean(m.tag), icon: 'icono-192.png', badge: 'insignia.png', lang: 'es', data: { url: m.url },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  // Solo se abre el propio panel, diga lo que diga el aviso.
  const scope = new URL(self.registration.scope);
  const url = new URL(e.notification.data?.url || scope.href, scope);
  const target = url.origin === scope.origin && url.pathname.startsWith(scope.pathname) ? url.href : scope.href;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => c.url.startsWith(scope.href));
    if (!open) return self.clients.openWindow(target);
    await open.focus();
    open.postMessage({ aviso: target }); // sin recargar: puede haber un envío en marcha
  })());
});
