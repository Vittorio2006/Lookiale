export class StreetGuard {
  constructor({ onPole, onFail } = {}) {
    Object.assign(this, { onPole, onFail, worker: null, busy: false, failed: false, poles: [], map: null, sentAt: -1e9, mapAt: -1e9 });
    this.canvas = Object.assign(document.createElement('canvas'), { width: 384, height: 512 });
  }

  /** Ruota un punto del modello (384x512) di un angolo attorno al centro. */
  _turn(x, y, a) {
    const c = Math.cos(a); const s = Math.sin(a);
    return [192 + (x - 192) * c - (y - 256) * s, 256 + (x - 192) * s + (y - 256) * c];
  }

  update(frame, now, roll = 0) {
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
        this.poles = data.poles.map((p) => {
          const pts = [[p.x1, p.y1], [p.x2, p.y1], [p.x1, p.y2], [p.x2, p.y2]].map(([px, py]) => this._turn(px, py, -this.roll));
          const xs = pts.map((q) => ox + (q[0] / 384) * w);
          const ys = pts.map((q) => oy + (q[1] / 512) * h);
          return {
            bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
            x: (p.x1 + p.x2) / 768,
            near: p.y2 >= 310 || p.y2 - p.y1 >= 230
          };
        });
        const close = this.poles.find((p) => p.near && p.x > 0.18 && p.x < 0.82);
        if (close) this.onPole?.(close);
      };
    }
    // Ritaglio 3:4 come si aspetta il modello
    const w = Math.min(frame.width, frame.height * 0.75);
    const h = Math.min(frame.height, frame.width / 0.75);
    this.crop = { x: (frame.width - w) / 2, y: (frame.height - h) / 2, w, h };
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.roll = roll;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#777';
    ctx.fillRect(0, 0, 384, 512);
    ctx.translate(192, 256);
    ctx.rotate(roll);
    ctx.drawImage(frame, this.crop.x, this.crop.y, w, h, -192, -256, 384, 512);
    const { data } = ctx.getImageData(0, 0, 384, 512);
    this.busy = true;
    this.sentAt = now;
    this.worker.postMessage(data, [data.buffer]);
  }

  boxes(now) {
    return now - (this.seenAt || -1e9) < 3000 ? this.poles.map((p) => ({ bbox: p.bbox, displayLabel: 'palo' })) : [];
  }

  /** Vero se nel riquadro c'è quasi solo terreno: un'ombra, non una persona. null = non so. */
  isShadow([x1, y1, x2, y2], now) {
    if (!this.map || now - this.mapAt > 5000) return null;
    const { x, y, w, h } = this.crop;
    const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
    const a = this._turn(((x1 - x) / w) * 384, ((y1 - y) / h) * 512, this.roll || 0);
    const b = this._turn(((x2 - x) / w) * 384, ((y2 - y) / h) * 512, this.roll || 0);
    let total = 0; let person = 0; let ground = 0;
    for (let j = clamp(Math.min(a[1], b[1]) / 4, 127); j <= clamp(Math.max(a[1], b[1]) / 4, 127); j += 1) {
      for (let i = clamp(Math.min(a[0], b[0]) / 4, 95); i <= clamp(Math.max(a[0], b[0]) / 4, 95); i += 1) {
        const c = this.map[j * 96 + i];
        total += 1;
        if (c === 11 || c === 12) person += 1;
        if (c === 0 || c === 1 || c === 9) ground += 1;
      }
    }
    return total > 0 && person / total < 0.05 && ground / total > 0.65;
  }
}
