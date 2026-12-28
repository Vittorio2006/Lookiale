/**
 * Lookiale v4.0.0 — PointingGestureEngine (MediaPipe HandLandmarker)
 * Modalità Pointing & Explore: individua il dito indice esteso, proietta il raggio
 * nella scena e seleziona l'oggetto tracciato da ByteTrack più vicino al punto indicato.
 */

import { CDN_URLS } from '../../config.js';

export class PointingGestureEngine {
  constructor() {
    this.handLandmarker = null;
    this.ready = false;
    this.loading = false;
  }

  async init(onStatus) {
    if (this.ready || this.loading) return this.ready;
    this.loading = true;
    try {
      onStatus?.('Caricamento MediaPipe Hands...');
      const vision = await import(CDN_URLS.mediapipeTasks);
      const fileset = await vision.FilesetResolver.forVisionTasks(CDN_URLS.mediapipeWasm);
      this.handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: CDN_URLS.handLandmarkerModel },
        runningMode: 'VIDEO',
        numHands: 1
      });
      this.ready = true;
      onStatus?.('Modalità Indica & Esplora attiva.');
      return true;
    } catch (err) {
      this.ready = false;
      throw err;
    } finally {
      this.loading = false;
    }
  }

  /**
   * Restituisce punta indice e direzione stimata in coordinate video px, se il dito è esteso.
   */
  detectPointer(videoEl, frameW, frameH, timestampMs = performance.now()) {
    if (!this.ready || !this.handLandmarker || !videoEl || videoEl.readyState < 2) {
      return null;
    }
    const result = this.handLandmarker.detectForVideo(videoEl, timestampMs);
    const landmarks = result?.landmarks?.[0];
    if (!landmarks || landmarks.length < 9) return null;

    const mcp = landmarks[5]; // nocca indice
    const pip = landmarks[6];
    const tip = landmarks[8]; // punta indice

    // Verifica estensione dell'indice rispetto alla direzione nocca->punta
    const dx = tip.x - mcp.x;
    const dy = tip.y - mcp.y;
    const length = Math.hypot(dx, dy);
    if (length < 0.06) return null;

    return {
      origin: { x: pip.x * frameW, y: pip.y * frameH },
      tip: { x: tip.x * frameW, y: tip.y * frameH },
      // Estensione del raggio in avanti davanti alla punta del dito
      target: {
        x: Math.max(0, Math.min(frameW, (tip.x + dx * 1.15) * frameW)),
        y: Math.max(0, Math.min(frameH, (tip.y + dy * 1.15) * frameH))
      }
    };
  }

  /**
   * Seleziona la traccia il cui bounding box contiene o è più vicina al target del puntamento.
   */
  pickTrack(pointer, tracks) {
    if (!pointer || !tracks?.length) return null;
    let bestTrack = null;
    let bestDist = Infinity;

    for (const t of tracks) {
      const [x1, y1, x2, y2] = t.bbox;
      const cx = (x1 + x2) * 0.5;
      const cy = (y1 + y2) * 0.5;
      const inside = pointer.target.x >= x1 && pointer.target.x <= x2
        && pointer.target.y >= y1 && pointer.target.y <= y2;
      const d = inside ? 0 : Math.hypot(cx - pointer.target.x, cy - pointer.target.y);
      if (d < bestDist && d < 180) {
        bestDist = d;
        bestTrack = t;
      }
    }
    return bestTrack;
  }
}
