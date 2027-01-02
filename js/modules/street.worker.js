/** Pali e tipo di superficie (BiSeNetV2 Cityscapes, solo uso non commerciale). */
import { ort } from '../../lib/paddle.js';
const LIB = new URL('../../lib/', import.meta.url).href;
let session = null;

self.onmessage = async ({ data: rgba }) => {
  try {
    ort.env.wasm.wasmPaths = { mjs: `${LIB}ort-loader.js`, wasm: `${LIB}ort-wasm-simd-threaded.wasm` };
    ort.env.wasm.numThreads = 1;
    session ||= await ort.InferenceSession.create(`${LIB}road2.onnx`, { executionProviders: ['wasm'] });
    const size = 384 * 512;
    const input = new Float32Array(3 * size);
    const mean = [0.3257, 0.369, 0.3223];
    const std = [0.2112, 0.2148, 0.2115];
    for (let i = 0; i < size; i += 1) for (let c = 0; c < 3; c += 1) input[c * size + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
    const out = await session.run({ x: new ort.Tensor('float32', input, [1, 3, 512, 384]) });
    const seg = out.y.data;
    const W = 192; const H = 256;
    const raw = new Uint8Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) raw[y * W + x] = out.p.data[y * 2 * 384 + x * 2] > 64 ? 1 : 0;
    // Chiude le piccole interruzioni verticali
    const mask = raw.slice();
    for (let i = W; i < W * (H - 2); i += 1) if (!raw[i] && raw[i - W] && (raw[i + W] || raw[i + 2 * W])) mask[i] = 1;
    const poles = [];
    for (let start = 0; start < W * H; start += 1) {
      if (!mask[start]) continue;
      let x1 = W; let x2 = 0; let y1 = H; let y2 = 0;
      const stack = [start];
      mask[start] = 0;
      while (stack.length) {
        const i = stack.pop();
        const x = i % W; const y = (i - x) / W;
        x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y);
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const j = i + dy * W + dx;
            if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < H && mask[j]) { mask[j] = 0; stack.push(j); }
          }
        }
      }
      const w = x2 - x1 + 1; const h = y2 - y1 + 1;
      if (h >= 30 && h >= 1.6 * w) poles.push({ x1: x1 * 2, x2: x2 * 2 + 1, y1: y1 * 2, y2: y2 * 2 + 1 });
    }
    const map = new Uint8Array(96 * 128);
    for (let i = 0; i < map.length; i += 1) map[i] = seg[(Math.floor(i / 96) * 4 + 2) * 384 + (i % 96) * 4 + 2];
    self.postMessage({ poles, map }, [map.buffer]);
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
