// Arranque y apagado del servidor. La aplicación se monta en app.mjs.
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import { settled } from './lib/servicio/avisos.mjs';
import { closeDb } from './lib/base/db.mjs';
import { describe } from './lib/base/errores.mjs';
import { saveEvents } from './lib/carta/medicion.mjs';
import { startScanWatcher } from './lib/modelos3d/kiri.mjs';
import { scheduleCleaning } from './lib/servicio/limpieza.mjs';
import { backfillMobile, migrateModelsForAr } from './lib/carta/archivos.mjs';

export { createApp };

/** Render avisa antes de parar (al publicar o al dormirse): se termina lo que está en marcha y se guarda lo pendiente. */
async function stop(server) {
  const limit = setTimeout(() => process.exit(1), 25_000);
  const closed = new Promise((ok) => { server.close(ok); });
  const idle = setInterval(() => server.closeIdleConnections(), 250); // las conexiones que esperan otra petición no cuentan
  await closed;
  clearInterval(idle);
  await saveEvents();
  await settled();
  await closeDb();
  clearTimeout(limit);
  console.log('[apagado] sin nada pendiente');
  process.exit(0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.on('unhandledRejection', (err) => console.error('[error] sin capturar', describe(err)));
  const port = Number(process.env.PORT) || 3000;
  const server = (await createApp()).listen(port, () => {
    console.log(`Gastro IQ escuchando en http://localhost:${port}`);
    startScanWatcher();
    scheduleCleaning();
    migrateModelsForAr().then(backfillMobile).catch((err) => console.error('[modelo]', describe(err)));
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop(server).catch((err) => { console.error('[apagado]', describe(err)); process.exit(1); }));
}
