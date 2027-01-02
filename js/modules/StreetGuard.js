export class StreetGuard {
  constructor({ onPole, onFail } = {}) {
    Object.assign(this, { onPole, onFail, worker: null, busy: false, failed: false, poles: [], map: null, sentAt: -1e9, mapAt: -1e9 });
    this.canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 448 });
  }

  /** Ruota un punto del modello (256x448) attorno al centro. */
  _turn(x, y, a) {
    const c = Math.cos(a); const s = Math.sin(a);
    return [128 + (x - 128) * c - (y - 224) * s, 224 + (x - 128) * s + (y - 224) * c];
  }

  update(frame, now, roll = 0) {
    if (this.failed || this.busy || now - this.sentAt < 250) return;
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
          const xs = pts.map((q) => ox + (q[0] / 256) * w);
          const ys = pts.map((q) => oy + (q[1] / 448) * h);
          return {
            bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
            x: (ox + ((p.x1 + p.x2) / 512) * w) / this.frameWidth,
            near: (oy + (p.y2 / 448) * h) / this.frameHeight >= 0.58 || (((p.y2 - p.y1) / 448) * h) / this.frameHeight >= 0.4
          };
        });
        const close = this.poles.find((p) => p.near && p.x > 0.18 && p.x < 0.82);
        this.offset = this.moved;
        if (close && Math.abs(this.offset) < this.frameWidth * 0.25) this.onPole?.(close);
      };
    }
    // Solo la zona davanti a te (due terzi centrali): molto più veloce
    const baseW = Math.min(frame.width, frame.height * 0.75);
    const baseH = Math.min(frame.height, frame.width / 0.75);
    const w = (baseW * 2) / 3;
    const h = baseH * 0.875;
    this.crop = { x: (frame.width - w) / 2, y: (frame.height - h) / 2, w, h };
    this.frameWidth = frame.width;
    this.frameHeight = frame.height;
    this.moved = 0;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.roll = roll;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#777';
    ctx.fillRect(0, 0, 256, 448);
    ctx.translate(128, 224);
    ctx.rotate(roll);
    ctx.drawImage(frame, this.crop.x, this.crop.y, w, h, -128, -224, 256, 448);
    const { data } = ctx.getImageData(0, 0, 256, 448);
    this.busy = true;
    this.sentAt = now;
    this.worker.postMessage(data, [data.buffer]);
  }

  /** I riquadri seguono la fotocamera tra un'analisi e l'altra. */
  shift(dx) {
    this.moved = (this.moved || 0) + dx;
    this.offset = (this.offset || 0) + dx;
  }

  boxes(now) {
    // Vecchi, o la fotocamera si è girata altrove: via subito
    if (now - this.mapAt > 2500 || Math.abs(this.offset || 0) > (this.frameWidth || 1) * 0.25) return [];
    return this.poles.map(({ bbox: [a, b, c, d] }) => ({ bbox: [a + this.offset, b, c + this.offset, d], displayLabel: 'palo' }));
  }

  /** Vero se nel riquadro c'è quasi solo terreno: un'ombra, non una persona. null = non so. */
  isShadow([x1, y1, x2, y2], now) {
    if (!this.map || now - this.mapAt > 5000) return null;
    const { x, y, w, h } = this.crop;
    const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
    const a = this._turn(((x1 - x) / w) * 256, ((y1 - y) / h) * 448, this.roll || 0);
    const b = this._turn(((x2 - x) / w) * 256, ((y2 - y) / h) * 448, this.roll || 0);
    let total = 0; let person = 0; let ground = 0;
    for (let j = clamp(Math.min(a[1], b[1]) / 4, 111); j <= clamp(Math.max(a[1], b[1]) / 4, 111); j += 1) {
      for (let i = clamp(Math.min(a[0], b[0]) / 4, 63); i <= clamp(Math.max(a[0], b[0]) / 4, 63); i += 1) {
        const c = this.map[j * 64 + i];
        total += 1;
        if (c === 11 || c === 12) person += 1;
        if (c === 0 || c === 1 || c === 9) ground += 1;
      }
    }
    return total > 0 && person / total < 0.05 && ground / total > 0.65;
  }
}
