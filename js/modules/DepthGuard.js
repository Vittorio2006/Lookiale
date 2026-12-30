/** Muro, porta chiusa o grosso ostacolo davanti: due analisi concordi prima di avvisare. */
export function classifyDepth([l, c, r]) {
  if (Math.min(l, c, r) >= 0.78) return 'wall';
  return c >= 0.85 ? 'block' : null;
}

/** Un'ombra è piatta: ha la stessa profondità di ciò che le sta accanto. box = [x1,y1,x2,y2] da 0 a 1. */
export function isFlat(map, [x1, y1, x2, y2]) {
  const median = (a, b) => {
    const v = [];
    for (let y = Math.round(y1 * 63); y <= Math.round((y1 + (y2 - y1) * 0.6) * 63); y += 1) {
      for (let x = Math.max(0, Math.round(a * 63)); x <= Math.min(63, Math.round(b * 63)); x += 1) v.push(map[y * 64 + x]);
    }
    return v.sort((p, q) => p - q)[v.length >> 1];
  };
  const w = x2 - x1;
  const inside = median(x1 + w / 4, x2 - w / 4);
  const sides = [x1 > 0.06 && median(x1 - 0.09, x1 - 0.02), x2 < 0.94 && median(x2 + 0.02, x2 + 0.09)].filter(Boolean);
  return sides.length > 0 && sides.every((s) => inside / s < 1.3);
}

export class DepthGuard {
  constructor(onResult) {
    this.onResult = onResult;
    this.worker = null;
    this.ready = false;
    this.busy = false;
    this.failed = false;
    this.last = null;
    this.sentAt = 0;
    this.canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  }

  /** Ritaglio 3:4 come si aspetta il modello stradale. */
  _street(frame) {
    this.streetCanvas ||= Object.assign(document.createElement('canvas'), { width: 384, height: 512 });
    const ctx = this.streetCanvas.getContext('2d', { willReadFrequently: true });
    const w = Math.min(frame.width, frame.height * 0.75);
    const h = Math.min(frame.height, frame.width / 0.75);
    ctx.drawImage(frame, (frame.width - w) / 2, (frame.height - h) / 2, w, h, 0, 0, 384, 512);
    return ctx.getImageData(0, 0, 384, 512).data;
  }

  update(frame, now) {
    if (this.failed || this.busy || now - this.sentAt < 900) return;
    if (!this.worker) {
      this.worker = new Worker(new URL('./depth.worker.js', import.meta.url), { type: 'module' });
      this.worker.onerror = () => { this.failed = true; this.ready = false; };
      this.worker.onmessage = ({ data }) => {
        this.busy = false;
        if (data.error) { this.failed = true; this.ready = false; return; }
        this.ready = true;
        this.map = data.map;
        this.mapAt = performance.now();
        const kind = classifyDepth(data.columns);
        if (data.pole != null && !kind) {
          const side = data.pole < 0.4 ? 'a sinistra' : data.pole > 0.6 ? 'a destra' : '';
          this.poleX = data.pole;
          this.onResult(`pole ${side}`.trim());
        }
        // Un risultato vecchio non vale più
        if (performance.now() - this.sentAt < 3000) this.onResult(kind && kind === this.last ? kind : null);
        this.last = kind;
      };
    }
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(frame, 0, 0, 256, 256);
    const { data } = ctx.getImageData(0, 0, 256, 256);
    this.busy = true;
    this.sentAt = now;
    // Un fotogramma sì e uno no si cercano anche i pali
    this.count = (this.count || 0) + 1;
    const street = this.count % 2 ? this._street(frame) : null;
    this.worker.postMessage({ rgba: data, street }, street ? [data.buffer, street.buffer] : [data.buffer]);
  }
}
