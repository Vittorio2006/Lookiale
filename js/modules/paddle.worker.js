/** OCR in un thread separato: lo schermo e il rilevamento ostacoli restano fluidi. */
import { PaddleOcrService, ort } from '../../lib/paddle.js';
const LIB = new URL('../../lib/', import.meta.url).href;
let service = null;

async function load() {
  ort.env.wasm.wasmPaths = { mjs: `${LIB}ort-loader.js`, wasm: `${LIB}ort-wasm-simd-threaded.wasm` };
  ort.env.wasm.numThreads = 1;
  const [detection, recognition, charactersDictionary] = await Promise.all(
    ['PP-OCRv6_det_small.onnx', 'PP-OCRv6_rec_small.onnx', 'dict.txt'].map(async (name) => {
      const res = await fetch(LIB + name);
      if (!res.ok) throw new Error(`File OCR mancante: ${name}`);
      return res.arrayBuffer();
    })
  );
  const s = new PaddleOcrService({
    model: { detection, recognition, charactersDictionary },
    detection: { maxSideLength: 960 },
    session: { executionProviders: ['wasm'] }
  });
  await s.initialize();
  return s;
}

self.onmessage = async ({ data: { id, bitmap } }) => {
  try {
    service ||= load().catch((err) => { service = null; throw err; });
    const engine = await service;
    let result = null;
    if (bitmap) {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      const out = await engine.recognize(canvas, { noCache: true });
      result = out.lines.map((row) => row.map(({ text, confidence }) => ({ text, confidence })));
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
