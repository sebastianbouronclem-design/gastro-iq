/**
 * Envíos que no se pierden. Cada foto se guarda en el móvil antes de enviarla y no se borra hasta que el servidor
 * confirma el escaneo completo. Si se cierra la pestaña, se apaga el móvil o se va la red, al volver a abrir el panel
 * el envío sigue por donde iba; y si el servidor ya no tiene lo que llegó, se manda otra vez desde el principio.
 */
const DB = 'giq-envios';
const CADUCA = 3 * 24 * 3600_000; // pasado ese tiempo el plato ya no es el mismo
const SIN_DISCO = 64 * 1024 * 1024;

/** Repite ante fallos de red o del servidor; no insiste en lo que no se arregla repitiendo. */
export async function retryUpload(request, signal, notify, delay = 1000) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await request(); } catch (err) {
      if (signal.aborted || (err.status && err.status < 500 && ![408, 429].includes(err.status))) throw err;
      notify(err);
      await new Promise((resolve, reject) => {
        const go = () => { clear(); resolve(); };
        const stop = () => { clear(); reject(signal.reason); };
        // 507: el servidor no tiene sitio hasta que se procese algún escaneo. Preguntar a cada rato no lo acelera.
        const timer = setTimeout(go, err.status === 507 ? delay * 300 : Math.min(15000, delay * 2 ** Math.min(attempt, 4)));
        const clear = () => { clearTimeout(timer); signal.removeEventListener('abort', stop); globalThis.removeEventListener?.('online', go); };
        signal.addEventListener('abort', stop, { once: true });
        globalThis.addEventListener?.('online', go, { once: true }); // en cuanto vuelve la red, sin esperar el turno
      });
    }
  }
}

/* ---------- Dónde se guardan las fotos ---------- */
/** Navegación privada o almacenamiento desactivado: solo dura mientras la pantalla siga abierta. */
export function almacenMemoria() {
  const fichas = new Map(), fotos = new Map(); let bytes = 0;
  const quitar = (k) => { const b = fotos.get(k); if (b) { bytes -= b.size || 0; fotos.delete(k); } };
  return {
    dura: false,
    fichas: async () => [...fichas.values()].map((f) => ({ ...f })), guardar: async (f) => { fichas.set(f.clave, { ...f }); },
    async poner(clave, i, blob) { if (bytes + (blob.size || 0) > SIN_DISCO) throw new Error('sin sitio'); fotos.set(`${clave}/${i}`, blob); bytes += blob.size || 0; },
    foto: async (clave, i) => fotos.get(`${clave}/${i}`), quitar: async (clave, i) => quitar(`${clave}/${i}`),
    async borrar(clave) { fichas.delete(clave); for (const k of [...fotos.keys()]) if (k.startsWith(`${clave}/`)) quitar(k); },
  };
}
export async function almacenMovil() {
  let db;
  try {
    db = await new Promise((ok, ko) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('fichas', { keyPath: 'clave' }); r.result.createObjectStore('fotos'); };
      r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ko(r.error);
    });
  } catch { return almacenMemoria(); }
  const run = (store, mode, op) => new Promise((ok, ko) => {
    const tx = db.transaction(store, mode); const req = op(tx.objectStore(store));
    tx.oncomplete = () => ok(req?.result); tx.onabort = tx.onerror = () => ko(tx.error || new Error('sin sitio'));
  });
  const rango = (clave) => IDBKeyRange.bound([clave, 0], [clave, Infinity]);
  try { indexedDB.deleteDatabase('giq-capture-16'); } catch { /* restos de versiones anteriores */ }
  navigator.storage?.persist?.().catch(() => {}); // que el móvil no lo borre si le falta espacio
  return {
    dura: true,
    fichas: () => run('fichas', 'readonly', (s) => s.getAll()), guardar: (f) => run('fichas', 'readwrite', (s) => s.put({ ...f })),
    poner: (clave, i, blob) => run('fotos', 'readwrite', (s) => s.put(blob, [clave, i])), foto: (clave, i) => run('fotos', 'readonly', (s) => s.get([clave, i])),
    quitar: (clave, i) => run('fotos', 'readwrite', (s) => s.delete([clave, i])),
    async borrar(clave) { await run('fotos', 'readwrite', (s) => s.delete(rango(clave))); await run('fichas', 'readwrite', (s) => s.delete(clave)); },
  };
}

const respuesta = (err) => err.status && err.status < 500 && ![408, 429].includes(err.status);
/** Una sola pestaña envía cada escaneo. Donde no exista el candado no pasa nada: el servidor acepta repeticiones iguales. */
const conCandado = (clave, fn) => (globalThis.navigator?.locks ? navigator.locks.request(`giq-envio-${clave}`, { ifAvailable: true }, (c) => (c ? fn() : 'otra')) : fn());

/**
 * @param red { abrir(plato), estado(id), fotos(id, blobs, desde, signal), listo(id, cuerpo, signal), cancelar(id) }
 * @param alCambiar  se llama con cada avance  ·  alTerminar(envio, respuesta)
 */
export function crearEnvios({ almacen, red, sitio = '', alCambiar = () => {}, alTerminar = () => {}, ahora = Date.now, tanda = 3, espera = 1000 }) {
  const vivos = new Map();
  const cambio = (e) => alCambiar(e);

  function preparar(ficha) {
    const e = { ficha, estado: 'enviando', error: null, ctl: new AbortController(), despertar: null, reinicios: 0, trabajo: null, fallo: null };
    vivos.set(ficha.clave, e);
    return e;
  }
  const guardar = (e) => almacen.guardar({ ...e.ficha, visto: ahora() });
  const insistir = async (e, fn) => {
    const r = await retryUpload(fn, e.ctl.signal, (err) => { e.lleno = err?.status === 507; if (e.estado !== 'sin-red') { e.estado = 'sin-red'; cambio(e); } }, espera);
    e.estado = 'enviando';
    return r;
  };

  async function desdeCero(e) {
    if (e.ficha.sinInicio || ++e.reinicios > 3) throw Object.assign(new Error('El servidor no conserva las primeras fotos. Repite el escaneo.'), { status: 410 });
    e.ficha.captura = null; e.ficha.enviadas = 0;
    await guardar(e);
  }
  /** El servidor no acepta la tanda o ya no tiene la captura: se le pregunta por dónde va. */
  async function cuadrar(e) {
    let s;
    try { s = await insistir(e, () => red.estado(e.ficha.captura)); } catch (err) { if (err.status === 404) return desdeCero(e); throw err; }
    if (s.status !== 'enviando') return s.frames === e.ficha.total ? s : desdeCero(e); // el final llegó, pero no su respuesta
    if (s.frames > e.ficha.total || (s.frames === e.ficha.enviadas && ++e.reinicios > 2)) { await red.cancelar(e.ficha.captura).catch(() => {}); return desdeCero(e); }
    if (e.ficha.sinInicio && s.frames < e.ficha.enviadas) return desdeCero(e);
    e.ficha.enviadas = s.frames;
    await guardar(e);
  }

  async function enviar(e) {
    const f = e.ficha, señal = e.ctl.signal;
    for (;;) {
      señal.throwIfAborted();
      if (f.captura == null) { f.captura = (await insistir(e, () => red.abrir(f.plato.id, f.plato.completar))).id; f.enviadas = 0; await guardar(e); }
      const quedan = f.total - f.enviadas;
      if (quedan >= tanda || (f.lista && quedan > 0)) {
        const desde = f.enviadas, n = Math.min(tanda, quedan);
        const blobs = await Promise.all(Array.from({ length: n }, (_, i) => almacen.foto(f.clave, desde + i)));
        if (blobs.some((b) => !b)) throw Object.assign(new Error('Falta una foto en este móvil. Repite el escaneo.'), { status: 410 });
        try {
          const r = await insistir(e, () => red.fotos(f.captura, blobs, desde, señal));
          if (r?.frames !== desde + n) throw Object.assign(new Error('No coincide'), { status: 409 });
        } catch (err) {
          if (![404, 409].includes(err.status)) throw err;
          const fin = await cuadrar(e); if (fin) return fin;
          continue;
        }
        f.enviadas = desde + n;
        await guardar(e);
        if (!almacen.dura || f.sinInicio) { f.sinInicio = true; for (let i = 0; i < n; i++) await almacen.quitar(f.clave, desde + i); }
        cambio(e);
        continue;
      }
      if (f.lista) {
        try { return await insistir(e, () => red.listo(f.captura, { ...f.cuerpo, expected: f.total }, señal)); } catch (err) {
          if (![404, 409].includes(err.status)) throw err;
          const fin = await cuadrar(e); if (fin) return fin;
          continue;
        }
      }
      await new Promise((ok) => { e.despertar = ok; señal.addEventListener('abort', ok, { once: true }); });
    }
  }

  function trabajar(e) {
    e.estado = 'enviando'; e.error = null; e.fallo = null;
    e.trabajo = conCandado(e.ficha.clave, async () => {
      try {
        const r = await enviar(e);
        await almacen.borrar(e.ficha.clave).catch(() => {});
        vivos.delete(e.ficha.clave);
        e.estado = 'hecho'; cambio(e);
        alTerminar(e, r);
      } catch (err) {
        if (e.ctl.signal.aborted) return;
        // Sesión caducada, plato ocupado… Las fotos siguen guardadas: se puede reintentar o descartar.
        e.fallo = err; e.error = err.message; e.estado = 'detenido'; e.definitivo = err.status === 410 || err.status === 400;
        cambio(e);
      }
    }).then((r) => { if (r === 'otra') { e.estado = 'otra'; cambio(e); } });
    return e.trabajo;
  }

  const publico = {
    vivos,
    /** Empieza un escaneo. Si el servidor dice que no se puede (plato ocupado, motor sin vincular), falla antes de abrir la cámara. */
    async nuevo(plato, cuerpo = {}, tope = 6000) {
      // Un escaneo nuevo sustituye al que quedara a medias del mismo plato: el servidor solo admite uno.
      for (const o of [...vivos.values()]) if (o.ficha.plato.id === plato.id) await publico.descartar(o);
      let captura = null;
      try { captura = (await Promise.race([red.abrir(plato.id, plato.completar), new Promise((_ok, ko) => { setTimeout(() => ko(new Error('tarda')), tope); })])).id; } catch (err) { if (respuesta(err)) throw err; }
      const ficha = { clave: `${ahora()}-${[...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join('')}`, sitio, plato: { id: plato.id, name: plato.name, completar: plato.completar || undefined }, captura, total: 0, enviadas: 0, lista: false, basta: false, cuerpo, creado: ahora() };
      const e = preparar(ficha);
      await guardar(e);
      trabajar(e);
      return {
        envio: e,
        async add(blob, extra) {
          if (e.fallo && !e.ctl.signal.aborted && respuesta(e.fallo)) throw e.fallo;
          e.ctl.signal.throwIfAborted();
          try { await almacen.poner(ficha.clave, ficha.total, blob); } catch {
            // Sin espacio: se sueltan las que ya llegaron. A partir de aquí no se puede empezar de cero.
            for (let i = 0; i < ficha.enviadas; i++) await almacen.quitar(ficha.clave, i);
            ficha.sinInicio = true;
            try { await almacen.poner(ficha.clave, ficha.total, blob); } catch { throw new Error('No queda espacio en el teléfono. Libera un poco y repite el escaneo.'); }
          }
          ficha.total++;
          if (extra) { ficha.basta = extra.basta ?? ficha.basta; if (extra.cuerpo) ficha.cuerpo = { ...ficha.cuerpo, ...extra.cuerpo }; }
          await guardar(e);
          e.despertar?.(); cambio(e);
        },
        /** Ya no hay más fotos. A partir de aquí termina solo, aunque se cambie de pantalla. */
        async lista(datos) { ficha.cuerpo = { ...ficha.cuerpo, ...datos }; ficha.lista = true; await guardar(e); e.despertar?.(); cambio(e); },
        cancelar: () => publico.descartar(e),
      };
    },

    /** Al abrir el panel: sigue con lo que quedó a medias. → { siguen, cortados, perdidos } */
    async reanudar() {
      const siguen = [], cortados = [], perdidos = [];
      for (const ficha of await almacen.fichas()) {
        if (ficha.sitio !== sitio) continue;
        const ya = vivos.get(ficha.clave);
        if (ya) { if (ya.estado === 'detenido' && !ya.definitivo) { trabajar(ya); siguen.push(ya); } continue; }
        if (ahora() - ficha.creado > CADUCA || !ficha.total) { await almacen.borrar(ficha.clave); continue; }
        // ¿Se está escaneando ahora mismo en otra pestaña?
        if (!ficha.lista && await conCandado(ficha.clave, async () => 'libre') === 'otra') continue;
        const e = preparar(ficha);
        if (ficha.lista) { trabajar(e); siguen.push(e); } else if (ficha.basta) { e.estado = 'cortado'; cortados.push(e); } else { perdidos.push(e); await publico.descartar(e); }
        cambio(e);
      }
      return { siguen, cortados, perdidos };
    },
    /** Enviar lo que hay (escaneo cortado con vistas suficientes) o volver a intentarlo. */
    async seguir(e) { if (!e.ficha.lista) { e.ficha.lista = true; await guardar(e); } e.reinicios = 0; trabajar(e); cambio(e); },
    async descartar(e) {
      e.ctl.abort(new Error('Envío cancelado.')); e.estado = 'descartado';
      vivos.delete(e.ficha.clave);
      await almacen.borrar(e.ficha.clave).catch(() => {});
      if (e.ficha.captura != null) red.cancelar(e.ficha.captura).catch(() => {});
      cambio(e);
    },
  };
  return publico;
}
