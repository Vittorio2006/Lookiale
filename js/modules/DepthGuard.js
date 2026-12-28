/** Muro, porta chiusa o grosso ostacolo davanti: due analisi concordi prima di avvisare. */
export function classifyDepth([l, c, r]) {
  if (Math.min(l, c, r) >= 0.78) return 'wall';
  return c >= 0.85 ? 'block' : null;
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

  update(frame, now) {
    if (this.failed || this.busy || now - this.sentAt < 900) return;
    if (!this.worker) {
      this.worker = new Worker(new URL('./depth.worker.js', import.meta.url), { type: 'module' });
      this.worker.onerror = () => { this.failed = true; this.ready = false; };
      this.worker.onmessage = ({ data }) => {
        this.busy = false;
        if (data.error) { this.failed = true; this.ready = false; return; }
        this.ready = true;
        const kind = classifyDepth(data.columns);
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
    this.worker.postMessage(data, [data.buffer]);
  }
}
