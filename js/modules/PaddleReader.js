/** Ponte verso l'OCR neurale PP-OCRv6 che gira in paddle.worker.js */
let worker = null;
let nextId = 0;
const pending = new Map();

function call(bitmap) {
  if (!worker) {
    worker = new Worker(new URL('./paddle.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data.result);
    };
    worker.onerror = () => {
      pending.forEach((job) => job.reject(new Error('OCR non avviato')));
      pending.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      worker?.terminate();
      worker = null;
      reject(new Error('OCR troppo lento'));
    }, 60000);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); }
    });
    worker.postMessage({ id, bitmap }, bitmap ? [bitmap] : []);
  });
}

export const loadPaddle = () => call(null);

export async function readWithPaddle(canvas) {
  const k = Math.min(1, 1280 / Math.max(canvas.width, canvas.height));
  const small = document.createElement('canvas');
  small.width = Math.round(canvas.width * k);
  small.height = Math.round(canvas.height * k);
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  const bitmap = await createImageBitmap(small);
  const rows = await call(bitmap);
  const lines = [];
  for (const row of rows || []) {
    const text = row
      .filter((item) => item.confidence >= 0.6 && /[\p{L}\p{N}]/u.test(item.text))
      .map((item) => item.text.trim())
      .join(' ');
    if (text) lines.push(text);
  }
  // Ricompone accenti staccati e parole spezzate a fine riga
  const text = lines.join('\n')
    .replace(/(\p{L}) ([àìòù])(?!\p{L})/gu, '$1$2')
    .replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2');
  const words = (text.match(/\p{L}{2,}|\p{N}+/gu) || []).length;
  return { text, words };
}
