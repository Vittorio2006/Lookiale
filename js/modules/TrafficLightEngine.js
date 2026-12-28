/**
 * Lookiale v4.0.0 — TrafficLightEngine
 * Classifica lo stato dei semafori (rosso / giallo / verde) su crop canvas via spazio HSV
 * con votazione temporale per Track ID ByteTrack per eliminare sfarfallii.
 */

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

export class TrafficLightEngine {
  constructor() {
    this.historyByTrack = new Map();
    this.maxHistory = 7;
  }

  /**
   * @param {HTMLCanvasElement} cropCanvas
   * @param {number} trackId
   * @returns {{state: string, labelIt: string, confidence: number}}
   */
  classify(cropCanvas, trackId) {
    if (!cropCanvas || cropCanvas.width < 6 || cropCanvas.height < 10) {
      return { state: 'unknown', labelIt: 'semaforo non leggibile', confidence: 0 };
    }

    const ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
    const { width: w, height: h } = cropCanvas;
    const data = ctx.getImageData(0, 0, w, h).data;

    let redScore = 0;
    let yellowScore = 0;
    let greenScore = 0;

    for (let y = 0; y < h; y++) {
      const yRel = y / h;
      for (let x = 0; x < w; x++) {
        // Esclude i bordi laterali della cassa
        const xRel = x / w;
        if (xRel < 0.14 || xRel > 0.86) continue;

        const idx = (y * w + x) * 4;
        const { h: hue, s, v } = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
        if (v < 0.45 || s < 0.35) continue;

        const brightnessWeight = v * s;
        if ((hue <= 22 || hue >= 338) && yRel <= 0.55) {
          redScore += brightnessWeight * (yRel < 0.4 ? 1.35 : 0.8);
        } else if (hue > 22 && hue <= 62 && yRel >= 0.2 && yRel <= 0.8) {
          yellowScore += brightnessWeight;
        } else if (hue >= 85 && hue <= 185 && yRel >= 0.42) {
          greenScore += brightnessWeight * (yRel > 0.55 ? 1.35 : 0.85);
        }
      }
    }

    const total = redScore + yellowScore + greenScore;
    let instant = 'unknown';
    let ratio = 0;
    if (total > 2.5) {
      if (redScore >= yellowScore && redScore >= greenScore) {
        instant = 'red';
        ratio = redScore / total;
      } else if (greenScore >= redScore && greenScore >= yellowScore) {
        instant = 'green';
        ratio = greenScore / total;
      } else {
        instant = 'yellow';
        ratio = yellowScore / total;
      }
    }

    // Votazione temporale su finestra scorrevole per trackId
    const hist = this.historyByTrack.get(trackId) || [];
    hist.push(instant);
    if (hist.length > this.maxHistory) hist.shift();
    this.historyByTrack.set(trackId, hist);

    const counts = { red: 0, yellow: 0, green: 0, unknown: 0 };
    for (const s of hist) counts[s] = (counts[s] || 0) + 1;

    let winner = 'unknown';
    let bestCount = 0;
    for (const [k, c] of Object.entries(counts)) {
      if (k !== 'unknown' && c > bestCount) {
        bestCount = c;
        winner = k;
      }
    }

    const stableConf = winner === 'unknown' ? 0 : Math.min(0.99, (bestCount / hist.length) * 0.65 + ratio * 0.35);
    const labelMap = {
      red: 'semaforo rosso',
      yellow: 'semaforo giallo',
      green: 'semaforo verde',
      unknown: 'semaforo'
    };
    return { state: winner, labelIt: labelMap[winner], confidence: Number(stableConf.toFixed(2)) };
  }

  prune(activeIds) {
    const keep = new Set(activeIds);
    for (const id of this.historyByTrack.keys()) {
      if (!keep.has(id)) this.historyByTrack.delete(id);
    }
  }
}
