/**
 * Lookiale v4.0.0 — RoadSignEngine
 * Analizza i segnali stradali europei/italiani tramite segmentazione colore HSV,
 * rapporti di forma e votazione temporale per Track ID ByteTrack.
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
  return { h, s, v: max };
}

export class RoadSignEngine {
  constructor() {
    this.historyByTrack = new Map();
  }

  /**
   * Analizza un crop associato a un segnale (es. stop sign o candidato europeo).
   */
  classify(cropCanvas, trackId, hintClass = '') {
    if (hintClass === 'stop sign') {
      return { type: 'stop', labelIt: 'segnale di stop', confidence: 0.92 };
    }
    if (!cropCanvas || cropCanvas.width < 12 || cropCanvas.height < 12) {
      return { type: 'unknown', labelIt: 'segnale stradale', confidence: 0 };
    }

    const ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
    const { width: w, height: h } = cropCanvas;
    const data = ctx.getImageData(0, 0, w, h).data;
    const pixels = w * h;

    let redPx = 0;
    let bluePx = 0;
    let whiteCenterPx = 0;
    let centerTotal = 0;

    for (let y = 0; y < h; y++) {
      const yRel = y / h;
      for (let x = 0; x < w; x++) {
        const xRel = x / w;
        const i = (y * w + x) * 4;
        const { h: hue, s, v } = rgbToHsv(data[i], data[i + 1], data[i + 2]);
        const isCenter = xRel > 0.25 && xRel < 0.75 && yRel > 0.25 && yRel < 0.75;
        if (isCenter) {
          centerTotal += 1;
          if (s < 0.22 && v > 0.65) whiteCenterPx += 1;
        }
        if (s > 0.35 && v > 0.30) {
          if (hue <= 20 || hue >= 340) redPx += 1;
          else if (hue >= 195 && hue <= 245) bluePx += 1;
        }
      }
    }

    const redRatio = redPx / pixels;
    const blueRatio = bluePx / pixels;
    const whiteCenterRatio = centerTotal > 0 ? whiteCenterPx / centerTotal : 0;
    const aspect = w / h;

    let detected = 'unknown';
    let confidence = 0;

    if (redRatio > 0.42 && aspect >= 0.75 && aspect <= 1.35) {
      detected = 'stop';
      confidence = Math.min(0.9, redRatio + 0.25);
    } else if (redRatio > 0.16 && whiteCenterRatio > 0.35 && aspect >= 0.7 && aspect <= 1.4) {
      detected = 'prohibition_or_yield';
      confidence = Math.min(0.82, redRatio * 1.4 + whiteCenterRatio * 0.4);
    } else if (blueRatio > 0.35 && aspect >= 0.75 && aspect <= 1.35) {
      detected = whiteCenterRatio > 0.18 ? 'pedestrian_crossing_or_mandatory' : 'mandatory';
      confidence = Math.min(0.80, blueRatio + 0.2);
    }

    const hist = this.historyByTrack.get(trackId) || [];
    hist.push(detected);
    if (hist.length > 5) hist.shift();
    this.historyByTrack.set(trackId, hist);

    const freq = {};
    for (const item of hist) freq[item] = (freq[item] || 0) + 1;
    const winner = Object.entries(freq).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unknown';

    const labelMap = {
      stop: 'segnale di stop',
      prohibition_or_yield: 'segnale di divieto o dare precedenza',
      pedestrian_crossing_or_mandatory: 'possibile attraversamento pedonale o obbligo',
      mandatory: 'segnale di obbligo',
      unknown: 'segnale stradale'
    };

    return {
      type: winner,
      labelIt: labelMap[winner],
      confidence: Number(confidence.toFixed(2))
    };
  }

  prune(activeIds) {
    const keep = new Set(activeIds);
    for (const id of this.historyByTrack.keys()) {
      if (!keep.has(id)) this.historyByTrack.delete(id);
    }
  }
}
