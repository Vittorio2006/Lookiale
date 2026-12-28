/**
 * Lookiale v4.0.0 — CoordinateMapper
 * Mappa accuratamente coordinate fra frame video sorgente, canvas overlay CSS (cover/contain)
 * e bounding box normalizzati [0..1] con gestione opzionale dello specchio orizzontale.
 */

export class CoordinateMapper {
  constructor() {
    this.videoW = 640;
    this.videoH = 480;
    this.viewW = 640;
    this.viewH = 480;
    this.fit = 'cover';
    this.mirror = false;
  }

  updateGeometry({ videoW, videoH, viewW, viewH, fit = 'cover', mirror = false }) {
    if (videoW > 0) this.videoW = videoW;
    if (videoH > 0) this.videoH = videoH;
    if (viewW > 0) this.viewW = viewW;
    if (viewH > 0) this.viewH = viewH;
    this.fit = fit;
    this.mirror = Boolean(mirror);
  }

  getTransform() {
    const videoAspect = this.videoW / this.videoH;
    const viewAspect = this.viewW / this.viewH;
    let scale = 1;
    let offsetX = 0;
    let offsetY = 0;

    if (this.fit === 'cover') {
      if (viewAspect > videoAspect) {
        scale = this.viewW / this.videoW;
        offsetY = (this.viewH - this.videoH * scale) * 0.5;
      } else {
        scale = this.viewH / this.videoH;
        offsetX = (this.viewW - this.videoW * scale) * 0.5;
      }
    } else {
      if (viewAspect > videoAspect) {
        scale = this.viewH / this.videoH;
        offsetX = (this.viewW - this.videoW * scale) * 0.5;
      } else {
        scale = this.viewW / this.videoW;
        offsetY = (this.viewH - this.videoH * scale) * 0.5;
      }
    }

    return { scale, offsetX, offsetY };
  }

  videoToViewPoint(x, y) {
    const { scale, offsetX, offsetY } = this.getTransform();
    const mappedX = this.mirror ? (this.videoW - x) : x;
    return {
      x: mappedX * scale + offsetX,
      y: y * scale + offsetY
    };
  }

  videoToViewBox(bbox) {
    const p1 = this.videoToViewPoint(bbox[0], bbox[1]);
    const p2 = this.videoToViewPoint(bbox[2], bbox[3]);
    return [
      Math.min(p1.x, p2.x),
      Math.min(p1.y, p2.y),
      Math.max(p1.x, p2.x),
      Math.max(p1.y, p2.y)
    ];
  }

  normalizedToVideoBox(normBox) {
    return [
      normBox[0] * this.videoW,
      normBox[1] * this.videoH,
      normBox[2] * this.videoW,
      normBox[3] * this.videoH
    ];
  }

  videoToNormalizedBox(bbox) {
    return [
      Math.max(0, Math.min(1, bbox[0] / this.videoW)),
      Math.max(0, Math.min(1, bbox[1] / this.videoH)),
      Math.max(0, Math.min(1, bbox[2] / this.videoW)),
      Math.max(0, Math.min(1, bbox[3] / this.videoH))
    ];
  }

  clampVideoBox(bbox) {
    return [
      Math.max(0, Math.min(this.videoW, bbox[0])),
      Math.max(0, Math.min(this.videoH, bbox[1])),
      Math.max(0, Math.min(this.videoW, bbox[2])),
      Math.max(0, Math.min(this.videoH, bbox[3]))
    ];
  }
}
