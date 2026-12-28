/**
 * Lookiale v4.2.0 — OpticalFlowAnalyzer
 * Analisi leggera del flusso ottico (Lucas-Kanade locale su griglia 64×48)
 * con compensazione del movimento della fotocamera (ego-motion mediana) e stima
 * della divergenza radiale (looming) per rilevare oggetti realmente in avvicinamento.
 */

export class OpticalFlowAnalyzer {
  constructor(config = {}) {
    this.width = config.width ?? 64;
    this.height = config.height ?? 48;
    this.blockW = config.blockW ?? 8;
    this.blockH = config.blockH ?? 8;
    this.minGradEnergy = config.minGradEnergy ?? 26;
    this.minDeterminant = config.minDeterminant ?? 220;
    this.maxFlowPx = config.maxFlowPx ?? 6.5;

    this.prevGray = null;
    this.prevTimeMs = null;
    this.lastDtSec = 0.12;
    this.lastFlowField = [];
    this.globalMotion = { dx: 0, dy: 0 };
    this.probeCanvas = null;
    this.probeCtx = null;

    if (typeof document !== 'undefined') {
      this.probeCanvas = document.createElement('canvas');
      this.probeCanvas.width = this.width;
      this.probeCanvas.height = this.height;
      this.probeCtx = this.probeCanvas.getContext('2d', { willReadFrequently: true });
    }
  }

  reset() {
    this.prevGray = null;
    this.prevTimeMs = null;
    this.lastFlowField = [];
    this.globalMotion = { dx: 0, dy: 0 };
  }

  /**
   * Aggiorna il campo di flusso ottico a partire da un Canvas/Video.
   * @param {HTMLCanvasElement|HTMLVideoElement} source
   * @param {number} [nowMs]
   */
  updateFromCanvas(source, nowMs = performance.now()) {
    if (!this.probeCtx || !source) return null;
    const w = this.width;
    const h = this.height;
    this.probeCtx.drawImage(source, 0, 0, w, h);
    const data = this.probeCtx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return this.updateFromGray(gray, w, h, nowMs);
  }

  /**
   * Versione pura (usabile anche in test automatizzati offline) su buffer scala di grigi.
   */
  updateFromGray(gray, w = this.width, h = this.height, nowMs = performance.now()) {
    if (!gray || gray.length !== w * h) return null;
    if (!this.prevGray || this.prevGray.length !== w * h) {
      this.prevGray = new Float32Array(gray);
      this.prevTimeMs = nowMs;
      this.lastFlowField = [];
      this.globalMotion = { dx: 0, dy: 0 };
      return { globalMotion: this.globalMotion, vectors: [], dtSec: this.lastDtSec };
    }

    const rawDt = this.prevTimeMs !== null ? (nowMs - this.prevTimeMs) / 1000 : 0.12;
    const dtSec = Math.max(0.04, Math.min(1.0, Number.isFinite(rawDt) && rawDt > 0 ? rawDt : 0.12));
    this.lastDtSec = dtSec;

    const prev = this.prevGray;
    const vectors = [];
    const dxs = [];
    const dys = [];
    const cols = Math.floor(w / this.blockW);
    const rows = Math.floor(h / this.blockH);

    for (let br = 0; br < rows; br += 1) {
      for (let bc = 0; bc < cols; bc += 1) {
        const x0 = Math.max(1, bc * this.blockW);
        const y0 = Math.max(1, br * this.blockH);
        const x1 = Math.min(w - 1, (bc + 1) * this.blockW);
        const y1 = Math.min(h - 1, (br + 1) * this.blockH);

        let sxx = 0;
        let syy = 0;
        let sxy = 0;
        let sxt = 0;
        let syt = 0;
        let energy = 0;
        let count = 0;

        for (let y = y0; y < y1; y += 1) {
          const row = y * w;
          for (let x = x0; x < x1; x += 1) {
            const idx = row + x;
            const ix = 0.5 * (prev[idx + 1] - prev[idx - 1]);
            const iy = 0.5 * (prev[idx + w] - prev[idx - w]);
            const it = gray[idx] - prev[idx];
            sxx += ix * ix;
            syy += iy * iy;
            sxy += ix * iy;
            sxt += ix * it;
            syt += iy * it;
            energy += Math.abs(ix) + Math.abs(iy);
            count += 1;
          }
        }

        if (!count || (energy / count) < this.minGradEnergy * 0.25) continue;
        const det = sxx * syy - sxy * sxy;
        const trace = sxx + syy;
        const disc = Math.sqrt(Math.max(0, trace * trace - 4 * det));
        const lambdaMin = 0.5 * (trace - disc);
        if (det < this.minDeterminant || lambdaMin < 12) continue;

        let u = (-syy * sxt + sxy * syt) / det;
        let v = (sxy * sxt - sxx * syt) / det;
        if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
        u = Math.max(-this.maxFlowPx, Math.min(this.maxFlowPx, u));
        v = Math.max(-this.maxFlowPx, Math.min(this.maxFlowPx, v));

        const cx = (x0 + x1) * 0.5;
        const cy = (y0 + y1) * 0.5;
        vectors.push({ cx, cy, nx: cx / w, ny: cy / h, u, v });
        dxs.push(u);
        dys.push(v);
      }
    }

    const globalDx = dxs.length ? median(dxs) : 0;
    const globalDy = dys.length ? median(dys) : 0;
    this.globalMotion = { dx: globalDx, dy: globalDy };
    this.lastFlowField = vectors;
    this.prevGray = new Float32Array(gray);
    this.prevTimeMs = nowMs;

    return { globalMotion: this.globalMotion, vectors, dtSec };
  }

  /**
   * Stima moto residuo e divergenza radiale (espansione/looming) dentro un bounding box.
   */
  sampleBoxFlow(bbox, frameW, frameH) {
    if (!this.lastFlowField.length || !bbox || frameW <= 0 || frameH <= 0) {
      return {
        residualDx: 0,
        residualDy: 0,
        speed: 0,
        expansionRatePerSec: 0,
        expansionScore: 0,
        approachingByFlow: false,
        validBlocks: 0
      };
    }

    const nx1 = Math.max(0, Math.min(1, bbox[0] / frameW));
    const ny1 = Math.max(0, Math.min(1, bbox[1] / frameH));
    const nx2 = Math.max(0, Math.min(1, bbox[2] / frameW));
    const ny2 = Math.max(0, Math.min(1, bbox[3] / frameH));
    const ncx = (nx1 + nx2) * 0.5;
    const ncy = (ny1 + ny2) * 0.5;
    const nHalfW = Math.max(0.02, (nx2 - nx1) * 0.5);
    const nHalfH = Math.max(0.02, (ny2 - ny1) * 0.5);

    let sumRx = 0;
    let sumRy = 0;
    let sumDiv = 0;
    let divWeight = 0;
    let count = 0;

    for (const vec of this.lastFlowField) {
      if (vec.nx < nx1 || vec.nx > nx2 || vec.ny < ny1 || vec.ny > ny2) continue;
      const rx = vec.u - this.globalMotion.dx;
      const ry = vec.v - this.globalMotion.dy;
      sumRx += rx;
      sumRy += ry;

      // Posizione relativa normalizzata rispetto al centro del box in [-1..+1]
      const px = (vec.nx - ncx) / nHalfW;
      const py = (vec.ny - ncy) / nHalfH;
      const r2 = px * px + py * py;
      if (r2 >= 0.08) {
        const flowNormX = rx / (this.width * nHalfW);
        const flowNormY = ry / (this.height * nHalfH);
        const radial = (px * flowNormX + py * flowNormY) / r2;
        sumDiv += radial;
        divWeight += 1;
      }
      count += 1;
    }

    if (!count) {
      return {
        residualDx: 0,
        residualDy: 0,
        speed: 0,
        expansionRatePerSec: 0,
        expansionScore: 0,
        approachingByFlow: false,
        validBlocks: 0
      };
    }

    const residualDx = sumRx / count;
    const residualDy = sumRy / count;
    const speed = Math.hypot(residualDx, residualDy) / this.lastDtSec;
    const expansionRatePerSec = divWeight >= 2
      ? Math.max(-2.5, Math.min(3.5, (sumDiv / divWeight) / this.lastDtSec))
      : 0;
    const expansionScore = Math.max(0, Math.min(1, expansionRatePerSec / 0.55));
    const approachingByFlow = divWeight >= 2 && expansionRatePerSec >= 0.14;

    return {
      residualDx: Number(residualDx.toFixed(3)),
      residualDy: Number(residualDy.toFixed(3)),
      speed: Number(speed.toFixed(2)),
      expansionRatePerSec: Number(expansionRatePerSec.toFixed(3)),
      expansionScore: Number(expansionScore.toFixed(3)),
      approachingByFlow,
      validBlocks: count
    };
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) * 0.5
    : sorted[mid];
}
