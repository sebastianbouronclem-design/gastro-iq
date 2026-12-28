// Trabajo pesado con modelos 3D en un hilo aparte. En el hilo principal, guardar un plato dejaba sin contestar a todas las
// cartas mientras duraba. El hilo nace con cada encargo y muere al terminar: su memoria vuelve entera al sistema.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { AppError } from '../base/errores.mjs';

const MINUTES = 5;
const HEAP_MB = 192; // un modelo desmedido termina con su hilo, no con el servidor
const tooBig = () => new AppError('El modelo es demasiado pesado para prepararlo aquí. Expórtalo con menos calidad.', 413);

const lanes = { panel: Promise.resolve(), carta: Promise.resolve() };
/**
 * Un encargo cada vez: dos modelos a la vez no caben en memoria. El iPhone de un cliente no espera detrás de los del panel.
 * options.give: el archivo se cede al hilo sin copiarlo (con 30 MB se nota) y quien llama ya no puede volver a usarlo.
 */
export function workshop(task, bytes, options = {}) {
  const lane = task === 'iphone' ? 'carta' : 'panel';
  const run = lanes[lane].then(() => start(task, bytes, options));
  lanes[lane] = run.catch(() => {});
  return run;
}

function start(task, bytes, { give, ...options }) {
  const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength; // los buffers pequeños comparten memoria con otros
  const input = give && whole ? new Uint8Array(bytes.buffer) : new Uint8Array(bytes);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { task, input, options }, transferList: [input.buffer], resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
    const timer = setTimeout(() => { worker.terminate(); reject(tooBig()); }, MINUTES * 60_000);
    worker.once('message', ({ ok, value, error }) => (ok ? resolve(value) : reject(error.status ? new AppError(error.message, error.status) : new Error(error.message))));
    worker.once('error', (err) => reject(err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? tooBig() : err));
    worker.once('exit', () => { clearTimeout(timer); reject(new Error('El hilo terminó sin contestar')); });
  });
}

if (!isMainThread && workerData?.task) {
  const { task, input, options } = workerData;
  try {
    const { default: sharp } = await import('sharp');
    sharp.cache(false); sharp.concurrency(1);
    let value;
    if (task === 'modelo') value = await (await import('./preparar.mjs')).prepareForMenu(input, options);
    else if (task === 'adaptar') value = await (await import('./preparar.mjs')).prepareModel(input, options);
    else if (task === 'movil') value = await (await import('./movil.mjs')).compactModel(input);
    else if (task === 'iphone') value = await (await import('./usdz.mjs')).quickLook(input);
    else throw new Error(`Encargo desconocido: ${task}`);
    parentPort.postMessage({ ok: true, value });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: { message: err.message, status: err.status || 0 } });
  }
}
