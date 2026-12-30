/** Profondità (MiDaS small, MIT): quanto è vicino ciò che sta davanti rispetto al terreno ai piedi. */
import { ort } from '../../lib/paddle.js';
const LIB = new URL('../../lib/', import.meta.url).href;
let session = null;
let road = null;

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

/** Palo (classe 5 di Cityscapes) alto e con la base in basso, cioè vicino. */
async function findPole(rgba) {
  road ||= await ort.InferenceSession.create(`${LIB}road.onnx`, { executionProviders: ['wasm'] });
  const size = 384 * 512;
  const input = new Float32Array(3 * size);
  const mean = [0.3257, 0.369, 0.3223];
  const std = [0.2112, 0.2148, 0.2115];
  for (let i = 0; i < size; i += 1) for (let c = 0; c < 3; c += 1) input[c * size + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
  const out = await road.run({ x: new ort.Tensor('float32', input, [1, 3, 512, 384]) });
  const seg = out.y.data;
  const columns = [];
  for (let x = 70; x < 314; x += 1) {
    let rows = 0;
    let bottom = 0;
    for (let y = 120; y < 512; y += 1) if (seg[y * 384 + x] === 5) { rows += 1; bottom = y; }
    if (rows >= 80 && bottom >= 330) columns.push(x);
  }
  return columns.length >= 2 ? columns[columns.length >> 1] / 384 : null;
}

self.onmessage = async ({ data: { rgba, street } }) => {
  try {
    session ||= await load();
    const input = new Float32Array(3 * 65536);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < 65536; i += 1) for (let c = 0; c < 3; c += 1) input[c * 65536 + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, 256, 256]) });
    const o = out[session.outputNames[0]].data;
    const ground = median(o, 40, 216, 225, 256) || 1;
    const map = new Float32Array(4096);
    for (let i = 0; i < 4096; i += 1) map[i] = o[((i >> 6) * 4 + 2) * 256 + (i & 63) * 4 + 2];
    // Sinistra, centro e destra del corridoio di cammino
    const columns = [40, 99, 158].map((x) => median(o, x, x + 58, 60, 170) / ground);
    const pole = street ? await findPole(street).catch(() => null) : null;
    self.postMessage({ columns, pole, map }, [map.buffer]);
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
