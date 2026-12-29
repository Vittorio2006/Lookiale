/** Riconosce se stai camminando dal ritmo dei passi (accelerometro). null = non si sa. */
export class MotionSensor {
  constructor() {
    this.peaks = [];
    this.gravity = 9.8;
    this.above = false;
    this.lastEventAt = -1e9;
    window.addEventListener('devicemotion', (e) => {
      const a = e.accelerationIncludingGravity;
      if (a?.x != null) this.add(Math.hypot(a.x, a.y, a.z), performance.now());
    });
  }

  add(magnitude, now) {
    this.lastEventAt = now;
    this.gravity = this.gravity * 0.9 + magnitude * 0.1;
    const high = magnitude - this.gravity > 1.1;
    if (high && !this.above && now - (this.peaks.at(-1) ?? -1e9) > 300) this.peaks.push(now);
    this.above = high;
    this.peaks = this.peaks.filter((t) => now - t < 2500);
  }

  walking(now = performance.now()) {
    if (now - this.lastEventAt > 2000) return null;
    return this.peaks.filter((t) => now - t < 2500).length >= 3;
  }
}

/** Mentre cammini un veicolo conta come "in movimento" solo se si sposta di lato rispetto allo sfondo. */
export function isCrossing(track, frameWidth, backgroundPerSec, now) {
  const cx = (track.bbox[0] + track.bbox[2] / 2) / frameWidth;
  const prev = track.lateral;
  let hits = prev?.hits || 0;
  if (prev && now > prev.t) {
    const v = (cx - prev.cx) / ((now - prev.t) / 1000) - backgroundPerSec;
    const inward = cx < 0.5 ? v : -v; // le auto ferme, avvicinandoti, scivolano verso il bordo
    hits = inward > 0.12 || inward < -0.45 ? hits + 1 : 0;
  }
  track.lateral = { cx, t: now, hits };
  return hits >= 3;
}
