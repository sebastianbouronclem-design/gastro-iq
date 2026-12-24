// Lee los marcadores fuera del hilo principal para que la cámara no dé tirones.
import { AR, IDS } from './vendor/aruco.mjs';

const detector = new AR.Detector({ dictionaryName: 'TAPETE', maxHammingDistance: 4 });
export function leer({ width, height, data }) {
  return detector.detectImage(width, height, data).map((m) => ({ id: IDS[m.id], corners: m.corners.map(({ x, y }) => ({ x: x + 0.5, y: y + 0.5 })) }));
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    let marcas = [];
    try { marcas = leer({ width: data.width, height: data.height, data: new Uint8ClampedArray(data.buffer) }); } catch { /* fotograma ilegible */ }
    self.postMessage({ id: data.id, marcas, buffer: data.buffer }, [data.buffer]);
  };
}
