/** Stima (senza sensore di distanza) di muro o porta davanti: immagine che si "allarga" mentre cammini. */
export class FrontObstacle {
  constructor() { this.hits = 0; this.loomAt = -1e9; this.flatSince = 0; this.saidAt = -1e9; this.canvas = null; }

  expansion(flow, w = 64, h = 48) {
    const v = (flow?.vectors || []).filter((p) => p.nx > 0.15 && p.nx < 0.85 && p.ny > 0.1 && p.ny < 0.9);
    if (v.length < 8) return 0;
    let num = 0; let den = 0; let outward = 0;
    for (const p of v) {
      const rx = p.nx - 0.5; const ry = p.ny - 0.5;
      const dot = rx * (p.u - flow.globalMotion.dx) / w + ry * (p.v - flow.globalMotion.dy) / h;
      num += dot; den += rx * rx + ry * ry;
      if (dot > 0) outward += 1;
    }
    return outward / v.length >= 0.65 && den ? num / den / flow.dtSec : 0;
  }

  _flat(frame) {
    this.canvas ||= Object.assign(document.createElement('canvas'), { width: 48, height: 36 });
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(frame, frame.width * 0.2, frame.height * 0.2, frame.width * 0.6, frame.height * 0.6, 0, 0, 48, 36);
    const d = ctx.getImageData(0, 0, 48, 36).data;
    let grad = 0; let luma = 0;
    for (let i = 0; i < d.length - 4; i += 4) { grad += Math.abs(d[i + 1] - d[i + 5]); luma += d[i + 1]; }
    return grad / (48 * 36) < 4 && luma / (48 * 36) > 45;
  }

  update(flow, frame, now, width, height) {
    this.hits = this.expansion(flow, width, height) > 0.35 ? this.hits + 1 : 0;
    if (this.hits >= 2) this.loomAt = now;
    this.flatSince = this._flat(frame) ? this.flatSince || now : 0;
    if (now - this.saidAt < 6000) return null;
    const wall = this.flatSince && now - this.flatSince > 700 && now - this.loomAt < 4000;
    if (!wall && this.hits < 3) return null;
    this.saidAt = now;
    this.hits = 0;
    return wall ? 'Fermati, c’è qualcosa davanti a te. Potrebbe essere un muro o una porta chiusa.'
      : 'Fermati, c’è qualcosa davanti a te.';
  }
}
