export class StreetGuard {
  constructor({ onPole, onFail } = {}) {
    Object.assign(this, { onPole, onFail, worker: null, busy: false, failed: false, poles: [], map: null, sentAt: -1e9, mapAt: -1e9 });
    this.canvas = Object.assign(document.createElement('canvas'), { width: 384, height: 512 });
  }

  update(frame, now) {
    if (this.failed || this.busy || now - this.sentAt < 600) return;
    if (!this.worker) {
      this.worker = new Worker(new URL('./street.worker.js', import.meta.url), { type: 'module' });
      const fail = () => { this.failed = true; this.poles = []; this.onFail?.(); };
      this.worker.onerror = fail;
      this.worker.onmessage = ({ data }) => {
        this.busy = false;
        if (data.error) { fail(); return; }
        const { x: ox, y: oy, w, h } = this.crop;
        this.map = data.map;
        this.mapAt = this.sentAt;
        this.seenAt = performance.now();
        this.poles = data.poles.map((p) => ({
          bbox: [ox + (p.x1 / 384) * w, oy + (p.y1 / 512) * h, Math.max(6, ((p.x2 - p.x1) / 384) * w), ((p.y2 - p.y1) / 512) * h],
          x: (p.x1 + p.x2) / 768,
          near: p.y2 >= 320 && p.y2 - p.y1 >= 80
        }));
        const close = this.poles.find((p) => p.near && p.x > 0.18 && p.x < 0.82);
        if (close) this.onPole?.(close);
      };
    }
    // Ritaglio 3:4 come si aspetta il modello
    const w = Math.min(frame.width, frame.height * 0.75);
    const h = Math.min(frame.height, frame.width / 0.75);
    this.crop = { x: (frame.width - w) / 2, y: (frame.height - h) / 2, w, h };
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(frame, this.crop.x, this.crop.y, w, h, 0, 0, 384, 512);
    const { data } = ctx.getImageData(0, 0, 384, 512);
    this.busy = true;
    this.sentAt = now;
    this.worker.postMessage(data, [data.buffer]);
  }

  boxes(now) {
    return now - (this.seenAt || -1e9) < 3000 ? this.poles.map((p) => ({ bbox: p.bbox, displayLabel: 'palo' })) : [];
  }

  /** Vero se nel riquadro c'è quasi solo terreno: un'ombra, non una persona. null = non so. */
  isShadow([bx, by, bw, bh], now) {
    if (!this.map || now - this.mapAt > 5000) return null;
    const { x, y, w, h } = this.crop;
    const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
    let total = 0; let person = 0; let ground = 0;
    for (let j = clamp(((by - y) / h) * 128, 127); j <= clamp(((by + bh - y) / h) * 128, 127); j += 1) {
      for (let i = clamp(((bx - x) / w) * 96, 95); i <= clamp(((bx + bw - x) / w) * 96, 95); i += 1) {
        const c = this.map[j * 96 + i];
        total += 1;
        if (c === 11 || c === 12) person += 1;
        if (c === 0 || c === 1 || c === 9) ground += 1;
      }
    }
    return total > 0 && person / total < 0.05 && ground / total > 0.65;
  }
}
