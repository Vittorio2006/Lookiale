/** Profondità (MiDaS small, MIT): quanto è vicino ciò che sta davanti rispetto al terreno ai piedi. */
import { ort } from '../../lib/paddle.js';
const LIB = new URL('../../lib/', import.meta.url).href;
let session = null;

async function load() {
  ort.env.wasm.wasmPaths = { mjs: `${LIB}ort-loader.js`, wasm: `${LIB}ort-wasm-simd-threaded.wasm` };
  ort.env.wasm.numThreads = 1;
  return ort.InferenceSession.create(`${LIB}depth.onnx`, { executionProviders: ['wasm'] });
}

const median = (o, x1, x2, y1, y2) => {
  const v = [];
  for (let y = y1; y < y2; y += 2) for (let x = x1; x < x2; x += 2) v.push(o[y * 256 + x]);
  return v.sort((a, b) => a - b)[v.length >> 1];
};

self.onmessage = async ({ data: rgba }) => {
  try {
    session ||= await load();
    const input = new Float32Array(3 * 65536);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < 65536; i += 1) for (let c = 0; c < 3; c += 1) input[c * 65536 + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, 256, 256]) });
    const o = out[session.outputNames[0]].data;
    const ground = median(o, 40, 216, 225, 256) || 1;
    // Palo: striscia verticale stretta, molto più vicina di ciò che ha ai lati
    const hits = [];
    for (let x = 40; x < 216; x += 1) {
      let n = 0;
      for (let y = 50; y < 175; y += 3) if (o[y * 256 + x] > Math.max(o[y * 256 + x - 24], o[y * 256 + x + 24]) * 1.18 + 15) n += 1;
      if (n > 27) hits.push(x);
    }
    let pole = null;
    if (hits.length >= 3 && hits.length <= 45) {
      const x = hits[hits.length >> 1];
      if (median(o, x - 2, x + 3, 50, 175) / ground >= 0.45) pole = x / 256;
    }
    const map = new Float32Array(4096);
    for (let i = 0; i < 4096; i += 1) map[i] = o[((i >> 6) * 4 + 2) * 256 + (i & 63) * 4 + 2];
    // Sinistra, centro e destra del corridoio di cammino
    self.postMessage({ columns: [40, 99, 158].map((x) => median(o, x, x + 58, 60, 170) / ground), pole, map }, [map.buffer]);
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
