/** Pali e tipo di superficie (BiSeNetV2 Cityscapes, solo uso non commerciale). */
import { ort } from '../../lib/paddle.js';
const LIB = new URL('../../lib/', import.meta.url).href;
let session = null;

self.onmessage = async ({ data: rgba }) => {
  try {
    ort.env.wasm.wasmPaths = { mjs: `${LIB}ort-loader.js`, wasm: `${LIB}ort-wasm-simd-threaded.wasm` };
    ort.env.wasm.numThreads = 1;
    session ||= await ort.InferenceSession.create(`${LIB}road.onnx`, { executionProviders: ['wasm'] });
    const size = 384 * 512;
    const input = new Float32Array(3 * size);
    const mean = [0.3257, 0.369, 0.3223];
    const std = [0.2112, 0.2148, 0.2115];
    for (let i = 0; i < size; i += 1) for (let c = 0; c < 3; c += 1) input[c * size + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
    const seg = (await session.run({ x: new ort.Tensor('float32', input, [1, 3, 512, 384]) })).y.data;
    // Colonne con abbastanza pixel "palo", raggruppate in singoli pali
    const poles = [];
    let group = null;
    for (let x = 0; x < 384; x += 1) {
      let rows = 0; let top = 512; let bottom = 0;
      for (let y = 0; y < 512; y += 1) if (seg[y * 384 + x] === 5) { rows += 1; top = Math.min(top, y); bottom = y; }
      if (rows < 60) continue;
      if (group && x - group.x2 <= 4) Object.assign(group, { x2: x, y1: Math.min(group.y1, top), y2: Math.max(group.y2, bottom) });
      else { group = { x1: x, x2: x, y1: top, y2: bottom }; poles.push(group); }
    }
    const map = new Uint8Array(96 * 128);
    for (let i = 0; i < map.length; i += 1) map[i] = seg[(Math.floor(i / 96) * 4 + 2) * 384 + (i % 96) * 4 + 2];
    self.postMessage({ poles: poles.filter((p) => p.x2 - p.x1 < 110), map }, [map.buffer]);
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
