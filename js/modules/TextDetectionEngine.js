/**
 * Lookiale v4.2.0 — TextDetectionEngine
 * Modulo dedicato alla sola TEXT DETECTION, completamente indipendente dalla Object Detection.
 *
 * Funziona su fogli, libri aperti, insegne, cartelli, numeri civici, etichette, menu e schermi
 * utilizzando una griglia 24×18 con:
 * - densità gradienti Sobel bidirezionali
 * - densità di transizioni chiaro/scuro orizzontali (tipica dei tratti di caratteri e cifre)
 * - contrasto locale e nitidezza (varianza del Laplaciano)
 * - clustering connesso con fusione di parole sulla stessa riga e righe nello stesso paragrafo
 * - dHash percettivo 64-bit per riconoscere regioni già lette o variate
 */

export function computeDHashFromGray(gray, srcW, srcH, bbox = null) {
  if (!gray || !srcW || !srcH) return '0000000000000000';
  const x0 = bbox ? Math.max(0, Math.floor(bbox[0])) : 0;
  const y0 = bbox ? Math.max(0, Math.floor(bbox[1])) : 0;
  const x1 = bbox ? Math.min(srcW, Math.ceil(bbox[2])) : srcW;
  const y1 = bbox ? Math.min(srcH, Math.ceil(bbox[3])) : srcH;
  const rw = Math.max(1, x1 - x0);
  const rh = Math.max(1, y1 - y0);

  const sample = new Float32Array(9 * 8);
  for (let r = 0; r < 8; r += 1) {
    const sy = Math.min(srcH - 1, Math.floor(y0 + ((r + 0.5) / 8) * rh));
    for (let c = 0; c < 9; c += 1) {
      const sx = Math.min(srcW - 1, Math.floor(x0 + ((c + 0.5) / 9) * rw));
      sample[r * 9 + c] = gray[sy * srcW + sx];
    }
  }

  let hex = '';
  let nibble = 0;
  let bitCount = 0;
  for (let r = 0; r < 8; r += 1) {
    for (let c = 0; c < 8; c += 1) {
      const bit = sample[r * 9 + c] < sample[r * 9 + c + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bitCount += 1;
      if (bitCount === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bitCount = 0;
      }
    }
  }
  return hex;
}

export function hammingDistanceHex(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i += 1) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

export function boxIoU(a, b) {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[2], b[2]);
  const y2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, x2 - x1);
  const ih = Math.max(0, y2 - y1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return inter / Math.max(1, areaA + areaB - inter);
}

export class TextDetectionEngine {
  constructor(config = {}) {
    this.minRegionScore = config.minRegionScore ?? 0.25;
    this.minReadableHeightPx = config.minReadableHeightPx ?? 14;
    this.minReadableContrast = config.minReadableContrast ?? 0.22;
    this.minSharpness = config.minSharpness ?? 18;
    this.maxRegions = config.maxRegionsPerFrame ?? 4;
    this.gridCols = config.gridCols ?? 24;
    this.gridRows = config.gridRows ?? 18;
    this.procWidth = config.procWidth ?? 240;
  }

  /**
   * Analizza un canvas e restituisce regioni candidate contenenti testo.
   */
  detectRegions(canvas) {
    if (!canvas || !canvas.width || !canvas.height) return [];
    const srcW = canvas.width;
    const srcH = canvas.height;

    const procW = this.procWidth;
    const procH = Math.max(120, Math.round((srcH / srcW) * procW));
    const small = document.createElement('canvas');
    small.width = procW;
    small.height = procH;
    const ctx = small.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [];
    ctx.drawImage(canvas, 0, 0, procW, procH);

    const imgData = ctx.getImageData(0, 0, procW, procH).data;
    const gray = new Float32Array(procW * procH);
    for (let i = 0, p = 0; i < imgData.length; i += 4, p += 1) {
      gray[p] = 0.299 * imgData[i] + 0.587 * imgData[i + 1] + 0.114 * imgData[i + 2];
    }

    return this.detectRegionsFromGray(gray, procW, procH, srcW, srcH);
  }

  /**
   * Core algoritmico puro su buffer scala di grigi (riutilizzabile nei test offline).
   */
  detectRegionsFromGray(gray, procW, procH, srcW = procW, srcH = procH) {
    if (!gray || gray.length !== procW * procH) return [];

    const cellW = procW / this.gridCols;
    const cellH = procH / this.gridRows;
    const activeCells = [];

    for (let r = 0; r < this.gridRows; r += 1) {
      for (let c = 0; c < this.gridCols; c += 1) {
        const x0 = Math.floor(c * cellW);
        const y0 = Math.floor(r * cellH);
        const x1 = Math.min(procW - 1, Math.floor((c + 1) * cellW));
        const y1 = Math.min(procH - 1, Math.floor((r + 1) * cellH));

        let edgeCount = 0;
        let gradSum = 0;
        let lapSum = 0;
        let lapSqSum = 0;
        let total = 0;
        let minLum = 255;
        let maxLum = 0;
        let lumSum = 0;

        for (let y = y0 + 1; y < y1; y += 1) {
          const rowIdx = y * procW;
          for (let x = x0 + 1; x < x1; x += 1) {
            const idx = rowIdx + x;
            const lum = gray[idx];
            lumSum += lum;
            if (lum < minLum) minLum = lum;
            if (lum > maxLum) maxLum = lum;

            const gx = Math.abs(gray[idx + 1] - gray[idx - 1]);
            const gy = Math.abs(gray[idx + procW] - gray[idx - procW]);
            const mag = gx * 1.15 + gy * 0.85;
            gradSum += mag;
            if (mag > 38) edgeCount += 1;

            const lap = -4 * lum + gray[idx - 1] + gray[idx + 1] + gray[idx - procW] + gray[idx + procW];
            lapSum += lap;
            lapSqSum += lap * lap;
            total += 1;
          }
        }

        if (total < 6) continue;
        const meanLum = lumSum / total;
        const contrast = (maxLum - minLum) / 255;
        if (contrast < 0.16) continue;

        // Conta transizioni chiaro/scuro orizzontali tipiche dei glifi di testo
        let transitions = 0;
        let rowSamples = 0;
        const stepDelta = Math.max(14, (maxLum - minLum) * 0.18);
        for (let y = y0 + 1; y < y1; y += 1) {
          const rowIdx = y * procW;
          let prevSign = 0;
          for (let x = x0 + 1; x < x1; x += 1) {
            const diff = gray[rowIdx + x] - meanLum;
            const sign = diff > stepDelta ? 1 : (diff < -stepDelta ? -1 : 0);
            if (sign !== 0 && prevSign !== 0 && sign !== prevSign) {
              transitions += 1;
            }
            if (sign !== 0) prevSign = sign;
            rowSamples += 1;
          }
        }

        const density = edgeCount / total;
        const avgGrad = gradSum / total / 255;
        const strokeRate = transitions / Math.max(1, rowSamples);
        const lapMean = lapSum / total;
        const sharpness = Math.max(0, (lapSqSum / total) - lapMean * lapMean) / 10;

        // Formula bilanciata: premia aree con tratti alternati + gradienti + contrasto
        const score = Math.min(
          1,
          density * 1.45 + strokeRate * 2.25 + contrast * 0.25 + avgGrad * 0.75
        );

        if (score >= this.minRegionScore && density >= 0.045 && strokeRate >= 0.035 && contrast >= 0.20) {
          activeCells.push({ r, c, score, density, strokeRate, contrast, sharpness });
        }
      }
    }

    if (!activeCells.length) return [];

    // Connected-component clustering (tolleranza 2 celle orizzontali, 1 verticale per unire parole sulla stessa riga)
    const visited = new Set();
    const cellMap = new Map(activeCells.map((cell) => [`${cell.r},${cell.c}`, cell]));
    const clusters = [];

    for (const start of activeCells) {
      const startKey = `${start.r},${start.c}`;
      if (visited.has(startKey)) continue;
      const queue = [start];
      visited.add(startKey);
      let minR = start.r;
      let maxR = start.r;
      let minC = start.c;
      let maxC = start.c;
      let scoreSum = 0;
      let sharpSum = 0;
      let contrastSum = 0;
      let strokeSum = 0;
      let count = 0;

      while (queue.length) {
        const cur = queue.shift();
        scoreSum += cur.score;
        sharpSum += cur.sharpness;
        contrastSum += cur.contrast;
        strokeSum += cur.strokeRate;
        count += 1;
        if (cur.r < minR) minR = cur.r;
        if (cur.r > maxR) maxR = cur.r;
        if (cur.c < minC) minC = cur.c;
        if (cur.c > maxC) maxC = cur.c;

        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            if (dr === 0 && dc === 0) continue;
            const nk = `${cur.r + dr},${cur.c + dc}`;
            if (!visited.has(nk) && cellMap.has(nk)) {
              visited.add(nk);
              queue.push(cellMap.get(nk));
            }
          }
        }
      }

      if (count < 2) continue;

      const pBox = [
        Math.max(0, minC * cellW - cellW * 0.6),
        Math.max(0, minR * cellH - cellH * 0.5),
        Math.min(procW, (maxC + 1) * cellW + cellW * 0.6),
        Math.min(procH, (maxR + 1) * cellH + cellH * 0.5)
      ];

      clusters.push({
        pBox,
        minR,
        maxR,
        minC,
        maxC,
        cellCount: count,
        scoreSum,
        sharpSum,
        contrastSum,
        strokeSum
      });
    }

    // Fusione verticale/orizzontale leggera per riunire righe vicine dello stesso paragrafo/pagina
    const merged = this._mergeParagraphClusters(clusters);

    const sx = srcW / procW;
    const sy = srcH / procH;
    const results = merged.map((cl) => {
      const bx1 = Math.max(0, cl.pBox[0] * sx);
      const by1 = Math.max(0, cl.pBox[1] * sy);
      const bx2 = Math.min(srcW, cl.pBox[2] * sx);
      const by2 = Math.min(srcH, cl.pBox[3] * sy);
      const bw = Math.max(1, bx2 - bx1);
      const bh = Math.max(1, by2 - by1);
      const areaRatio = (bw * bh) / Math.max(1, srcW * srcH);
      const avgScore = cl.scoreSum / cl.cellCount;
      const avgSharp = cl.sharpSum / cl.cellCount;
      const avgContrast = cl.contrastSum / cl.cellCount;
      const avgStroke = cl.strokeSum / cl.cellCount;
      const estimatedLineBands = Math.max(1, cl.maxR - cl.minR + 1);
      const estimatedHeightPx = bh / estimatedLineBands;

      const tooSmall = estimatedHeightPx < this.minReadableHeightPx || areaRatio < 0.015;
      const lowContrast = avgContrast < this.minReadableContrast;
      const tooBlurry = avgSharp < this.minSharpness;
      const visualHash = computeDHashFromGray(gray, procW, procH, cl.pBox);

      return {
        bbox: [Math.round(bx1), Math.round(by1), Math.round(bx2), Math.round(by2)],
        score: Number(avgScore.toFixed(3)),
        strokeRate: Number(avgStroke.toFixed(3)),
        contrast: Number(avgContrast.toFixed(3)),
        sharpness: Number(avgSharp.toFixed(1)),
        areaRatio: Number(areaRatio.toFixed(4)),
        estimatedHeightPx: Number(estimatedHeightPx.toFixed(1)),
        estimatedLineBands,
        visualHash,
        tooSmall,
        lowContrast,
        tooBlurry,
        readable: !tooSmall && !lowContrast && !tooBlurry
      };
    });

    results.sort((a, b) => {
      const rankA = a.score * 0.55 + Math.min(0.4, a.areaRatio * 1.4) + (a.readable ? 0.15 : 0);
      const rankB = b.score * 0.55 + Math.min(0.4, b.areaRatio * 1.4) + (b.readable ? 0.15 : 0);
      return rankB - rankA;
    });

    return results.slice(0, this.maxRegions);
  }

  _mergeParagraphClusters(clusters) {
    if (clusters.length <= 1) return clusters;
    const pool = clusters.map((c) => ({ ...c, pBox: [...c.pBox] }));
    let changed = true;

    while (changed) {
      changed = false;
      for (let i = 0; i < pool.length; i += 1) {
        if (!pool[i]) continue;
        for (let j = i + 1; j < pool.length; j += 1) {
          if (!pool[j]) continue;
          const a = pool[i];
          const b = pool[j];

          const overlapX = Math.max(0, Math.min(a.pBox[2], b.pBox[2]) - Math.max(a.pBox[0], b.pBox[0]));
          const minW = Math.min(a.pBox[2] - a.pBox[0], b.pBox[2] - b.pBox[0]);
          const vertGapCells = Math.max(a.minR - b.maxR - 1, b.minR - a.maxR - 1);
          const horizGapCells = Math.max(a.minC - b.maxC - 1, b.minC - a.maxC - 1);
          const overlapY = Math.max(0, Math.min(a.pBox[3], b.pBox[3]) - Math.max(a.pBox[1], b.pBox[1]));

          const sameParagraph = (overlapX >= minW * 0.35 && vertGapCells <= 1) ||
            (overlapY > 0 && horizGapCells <= 2 && Math.abs(a.minR - b.minR) <= 2);

          if (sameParagraph) {
            a.pBox = [
              Math.min(a.pBox[0], b.pBox[0]),
              Math.min(a.pBox[1], b.pBox[1]),
              Math.max(a.pBox[2], b.pBox[2]),
              Math.max(a.pBox[3], b.pBox[3])
            ];
            a.minR = Math.min(a.minR, b.minR);
            a.maxR = Math.max(a.maxR, b.maxR);
            a.minC = Math.min(a.minC, b.minC);
            a.maxC = Math.max(a.maxC, b.maxC);
            a.cellCount += b.cellCount;
            a.scoreSum += b.scoreSum;
            a.sharpSum += b.sharpSum;
            a.contrastSum += b.contrastSum;
            a.strokeSum += b.strokeSum;
            pool[j] = null;
            changed = true;
          }
        }
      }
    }

    return pool.filter(Boolean);
  }
}

export function regionsOverlapBox(textBbox, objBbox, minOverlapRatio = 0.25) {
  if (!textBbox || !objBbox) return false;
  const x1 = Math.max(textBbox[0], objBbox[0]);
  const y1 = Math.max(textBbox[1], objBbox[1]);
  const x2 = Math.min(textBbox[2], objBbox[2]);
  const y2 = Math.min(textBbox[3], objBbox[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return false;
  const tArea = Math.max(1, (textBbox[2] - textBbox[0]) * (textBbox[3] - textBbox[1]));
  const oArea = Math.max(1, (objBbox[2] - objBbox[0]) * (objBbox[3] - objBbox[1]));
  return (inter / Math.min(tArea, oArea)) >= minOverlapRatio;
}
