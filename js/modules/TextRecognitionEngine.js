/**
 * Lookiale v4.2.0 — TextRecognitionEngine
 * Pipeline OCR autonoma multi-stadio, indipendente da Object Detection:
 * 1) Text Detection dedicata (TextDetectionEngine, griglia 24×18 + transizioni tratto + dHash)
 * 2) Preprocessing geometrico e radiometrico reale in pure JS/Canvas:
 *    - Correzione prospettiva (rilevazione quadrilatero + omografia 3×3 inversa bilineare)
 *    - Deskew automatico (massimizzazione varianza proiezione orizzontale, [-18°, +18°])
 *    - Riduzione rumore leggera + normalizzazione contrasto + unsharp mask
 *    - Binarizzazione locale adattiva via immagine integrale (resiste a ombre e riflessi)
 *    - Rilevazione automatica polarità (testo chiaro su sfondo scuro / insegne / schermi dark)
 *    - Padding bianco quiet-zone per migliorare il riconoscimento ai bordi
 * 3) Motori OCR:
 *    - Fast-path nativa Shape Detection `TextDetector` applicata al crop rettificato (se disponibile)
 *    - Tesseract.js v5 (`ita+eng`) con PSM adattivo (`6` blocco, `3` auto, `11` testo sparso)
 *      e fallback rotazioni 90°/270°/180° su testi ruotati/verticali
 * 4) Ricostruzione strutturata righe/paragrafi, ricomposizione trattini di fine riga e filtro anti-rumore
 * 5) Tracciamento regioni persistente: evita riletture duplicate ma ritenta automaticamente
 *    quando l'utente si avvicina o migliora nitidezza/inquadratura.
 */

import { CDN_URLS } from '../../config.js';
import {
  TextDetectionEngine,
  boxIoU,
  hammingDistanceHex
} from './TextDetectionEngine.js';

export function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-zàèéìòù0-9]+/gi, ' ')
    .trim();
}

export function hashStringFNV1a(str) {
  const s = normalizeText(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function tokenSimilarity(a, b) {
  const ta = new Set(normalizeText(a).split(' ').filter((w) => w.length > 1));
  const tb = new Set(normalizeText(b).split(' ').filter((w) => w.length > 1));
  if (!ta.size || !tb.size) return normalizeText(a) === normalizeText(b) && normalizeText(a).length > 0 ? 1 : 0;
  let inter = 0;
  for (const w of ta) {
    if (tb.has(w)) inter += 1;
  }
  return inter / Math.max(ta.size, tb.size);
}

/**
 * Risolve il sistema lineare 8×8 per la matrice omografica proiettiva 3×3 (src -> dst)
 * tramite eliminazione gaussiana con pivoting parziale.
 */
export function solveHomographyMatrix(srcPts, dstPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = srcPts[i];
    const [u, v] = dstPts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  // Gaussian elimination with partial pivoting
  for (let col = 0; col < 8; col += 1) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let r = col + 1; r < 8; r += 1) {
      if (Math.abs(A[r][col]) > maxVal) {
        maxVal = Math.abs(A[r][col]);
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;
    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }
    const piv = A[col][col];
    for (let r = col + 1; r < 8; r += 1) {
      const f = A[r][col] / piv;
      for (let c = col; c < 8; c += 1) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }

  const h = new Float64Array(9);
  for (let r = 7; r >= 0; r -= 1) {
    let s = b[r];
    for (let c = r + 1; c < 8; c += 1) s -= A[r][c] * h[c];
    h[r] = s / A[r][r];
  }
  h[8] = 1;
  return h;
}

/**
 * Controlla la convessità di un quadrilatero ordinato [TL, TR, BR, BL].
 */
function isConvexQuad(pts) {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Individua un eventuale quadrilatero prospettico chiaro (foglio/cartello inclinato) dentro il crop.
 * Restituisce [TL, TR, BR, BL] se significativamente trapezoidale, altrimenti null.
 */
export function detectPerspectiveQuad(gray, w, h) {
  if (!gray || w < 48 || h < 48) return null;

  // Soglia luminanza dinamica: isola i bordi/contenuto più distanti dallo sfondo esterno
  let borderSum = 0;
  let borderCount = 0;
  for (let x = 0; x < w; x += 1) {
    borderSum += gray[x] + gray[(h - 1) * w + x];
    borderCount += 2;
  }
  for (let y = 1; y < h - 1; y += 1) {
    borderSum += gray[y * w] + gray[y * w + (w - 1)];
    borderCount += 2;
  }
  const bgMean = borderSum / Math.max(1, borderCount);

  let minDiffPts = [];
  const diffThresh = 32;
  const step = Math.max(1, Math.floor(Math.min(w, h) / 64));

  let tl = null, tr = null, br = null, bl = null;
  let tlVal = Infinity, trVal = -Infinity, brVal = -Infinity, blVal = Infinity;
  let hitCount = 0;

  for (let y = 2; y < h - 2; y += step) {
    for (let x = 2; x < w - 2; x += step) {
      const idx = y * w + x;
      const diffBg = Math.abs(gray[idx] - bgMean);
      const gx = Math.abs(gray[idx + 1] - gray[idx - 1]);
      const gy = Math.abs(gray[idx + w] - gray[idx - w]);
      if (diffBg > diffThresh || gx + gy > 48) {
        hitCount += 1;
        const s = x + y;
        const d = x - y;
        if (s < tlVal) { tlVal = s; tl = [x, y]; }
        if (d > trVal) { trVal = d; tr = [x, y]; }
        if (s > brVal) { brVal = s; br = [x, y]; }
        if (d < blVal) { blVal = d; bl = [x, y]; }
      }
    }
  }

  if (hitCount < 40 || !tl || !tr || !br || !bl) return null;
  const quad = [tl, tr, br, bl];
  if (!isConvexQuad(quad)) return null;

  // Area tramite shoelace
  let area2 = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const areaRatio = Math.abs(area2 * 0.5) / (w * h);
  if (areaRatio < 0.25 || areaRatio > 0.94) return null;

  // Applica correzione solo se c'è una distorsione prospettica/inclinazione percepibile
  const topW = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const botW = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
  const leftH = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  const rightH = Math.hypot(br[0] - tr[0], br[1] - tr[1]);
  const widthSkew = Math.abs(topW - botW) / Math.max(1, Math.max(topW, botW));
  const heightSkew = Math.abs(leftH - rightH) / Math.max(1, Math.max(leftH, rightH));
  const tiltTop = Math.abs(tr[1] - tl[1]) / Math.max(1, topW);

  if (widthSkew < 0.08 && heightSkew < 0.08 && tiltTop < 0.06) {
    return null;
  }

  minDiffPts = quad;
  return minDiffPts;
}

/**
 * Stima l'inclinazione residua del testo in gradi [-18..+18] massimizzando
 * la varianza della proiezione orizzontale (righe orizzontali => picco netto).
 */
export function estimateSkewAngleFromGray(gray, w, h) {
  if (!gray || w < 32 || h < 20) return 0;

  // Riduzione rapida <= 128px di lato massimo per velocità mobile
  const maxDim = Math.max(w, h);
  const scale = maxDim > 128 ? 128 / maxDim : 1;
  const sw = Math.max(24, Math.round(w * scale));
  const sh = Math.max(16, Math.round(h * scale));
  const bin = new Uint8Array(sw * sh);

  let sum = 0;
  for (let y = 0; y < sh; y += 1) {
    const sy = Math.min(h - 1, Math.floor(y / scale));
    for (let x = 0; x < sw; x += 1) {
      const sx = Math.min(w - 1, Math.floor(x / scale));
      sum += gray[sy * w + sx];
    }
  }
  const mean = sum / (sw * sh);

  for (let y = 0; y < sh; y += 1) {
    const sy = Math.min(h - 1, Math.floor(y / scale));
    for (let x = 0; x < sw; x += 1) {
      const sx = Math.min(w - 1, Math.floor(x / scale));
      const v = gray[sy * w + sx];
      bin[y * sw + x] = Math.abs(v - mean) > 22 ? 1 : 0;
    }
  }

  const evalAngle = (deg) => {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = sw * 0.5;
    const cy = sh * 0.5;
    const rows = new Float32Array(sh);
    for (let y = 0; y < sh; y += 1) {
      const dy = y - cy;
      for (let x = 0; x < sw; x += 1) {
        if (!bin[y * sw + x]) continue;
        const dx = x - cx;
        const ry = Math.round(dx * sin + dy * cos + cy);
        if (ry >= 0 && ry < sh) rows[ry] += 1;
      }
    }
    let m = 0;
    for (let i = 0; i < sh; i += 1) m += rows[i];
    m /= sh;
    let variance = 0;
    for (let i = 0; i < sh; i += 1) {
      const d = rows[i] - m;
      variance += d * d;
    }
    return variance / sh;
  };

  const zeroScore = evalAngle(0);
  let bestAngle = 0;
  let bestScore = zeroScore;

  for (let deg = -18; deg <= 18; deg += 2) {
    if (deg === 0) continue;
    const s = evalAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = deg;
    }
  }

  const baseAngle = bestAngle;
  for (let deg = baseAngle - 1.5; deg <= baseAngle + 1.5; deg += 0.5) {
    if (Math.abs(deg) > 18) continue;
    const s = evalAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = deg;
    }
  }

  // Applica deskew solo se il guadagno di varianza è significativo (>= 12%)
  if (Math.abs(bestAngle) < 1.5 || bestScore < zeroScore * 1.12) return 0;
  return Number(bestAngle.toFixed(1));
}

/**
 * Binarizzazione locale adattiva Bradley-Roth via immagine integrale
 * (robusta a ombre su pagine curve, riflessi su schermi e luce non uniforme).
 */
export function adaptiveThresholdGray(gray, w, h, windowRadius = 11, sensitivity = 0.13) {
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));

  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    const intRow = (y + 1) * stride;
    const prevRow = y * stride;
    const gRow = y * w;
    for (let x = 0; x < w; x += 1) {
      rowSum += gray[gRow + x];
      integral[intRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }

  const out = new Uint8Array(w * h);
  let darkPixels = 0;
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - windowRadius);
    const y1 = Math.min(h - 1, y + windowRadius);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - windowRadius);
      const x1 = Math.min(w - 1, x + windowRadius);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = integral[(y1 + 1) * stride + (x1 + 1)]
        - integral[y0 * stride + (x1 + 1)]
        - integral[(y1 + 1) * stride + x0]
        + integral[y0 * stride + x0];
      const localMean = sum / Math.max(1, count);
      const val = gray[y * w + x] < localMean * (1 - sensitivity) ? 0 : 255;
      out[y * w + x] = val;
      if (val === 0) darkPixels += 1;
    }
  }

  // Rilevazione polarità automatica: se la maggioranza della cornice è scura (testo chiaro su sfondo scuro)
  // inverti affinché il motore OCR riceva sempre testo scuro su sfondo chiaro.
  let borderDark = 0;
  let borderTotal = 0;
  for (let x = 0; x < w; x += 1) {
    if (out[x] === 0) borderDark += 1;
    if (out[(h - 1) * w + x] === 0) borderDark += 1;
    borderTotal += 2;
  }
  for (let y = 1; y < h - 1; y += 1) {
    if (out[y * w] === 0) borderDark += 1;
    if (out[y * w + (w - 1)] === 0) borderDark += 1;
    borderTotal += 2;
  }
  const shouldInvert = (borderDark / Math.max(1, borderTotal)) > 0.58 && (darkPixels / out.length) > 0.48;
  if (shouldInvert) {
    for (let i = 0; i < out.length; i += 1) out[i] = 255 - out[i];
  }
  return { binary: out, inverted: shouldInvert };
}

/**
 * Ricostruisce righe e paragrafi in ordine di lettura naturale (alto→basso, sinistra→destra),
 * riunisce parole spezzate da trattino a fine riga e filtra token rumorosi.
 */
export function reconstructStructuredText(tesseractData, maxChars = 550) {
  if (!tesseractData) return { text: '', lines: [], wordCount: 0, avgWordConf: 0 };

  const paragraphs = Array.isArray(tesseractData.paragraphs) && tesseractData.paragraphs.length
    ? tesseractData.paragraphs
    : null;

  let reconstructedLines = [];
  let keptConfs = [];

  if (paragraphs) {
    const cleanParagraphs = [];
    for (const para of paragraphs) {
      const lines = Array.isArray(para.lines) ? para.lines : [];
      const sortedLines = [...lines].sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0));
      const paraLineTexts = [];

      for (const line of sortedLines) {
        const words = Array.isArray(line.words) ? line.words : [];
        if (words.length) {
          const sortedWords = [...words].sort((a, b) => (a.bbox?.x0 ?? 0) - (b.bbox?.x0 ?? 0));
          const goodTokens = [];
          for (const w of sortedWords) {
            const token = String(w.text || '').replace(/[|~`_^\\]+/g, '').trim();
            if (!token) continue;
            const hasAlnum = /[a-zA-ZàèéìòùÀÈÉÌÒÙ0-9]/.test(token);
            const conf = Number(w.confidence ?? 0);
            if (!hasAlnum && !/^[.,:;!?€%°'"()\/-]+$/.test(token)) continue;
            if (token.length === 1 && !/[aieouAIEOU0-9€]/.test(token) && conf < 55) continue;
            if (conf < 26 && !/^\d+[.,]?\d*$/.test(token)) continue;
            goodTokens.push(token);
            keptConfs.push(conf);
          }
          if (goodTokens.length) {
            paraLineTexts.push(goodTokens.join(' '));
          }
        } else {
          const fallbackLine = cleanRawText(line.text || '');
          if (fallbackLine) paraLineTexts.push(fallbackLine);
        }
      }

      if (paraLineTexts.length) {
        // Ricomposizione parole spezzate con trattino a fine riga: "informa-\nzione" -> "informazione"
        let mergedPara = paraLineTexts[0];
        for (let i = 1; i < paraLineTexts.length; i += 1) {
          const next = paraLineTexts[i];
          if (/[a-zàèéìòù]-\s*$/i.test(mergedPara) && /^[a-zàèéìòù]/i.test(next)) {
            mergedPara = mergedPara.replace(/-\s*$/, '') + next;
          } else {
            mergedPara += ` ${next}`;
          }
        }
        cleanParagraphs.push(mergedPara);
        reconstructedLines.push(...paraLineTexts);
      }
    }

    const joined = cleanParagraphs.join('. ').replace(/\.\./g, '.').replace(/\s+/g, ' ').trim().slice(0, maxChars);
    if (joined) {
      const avgWordConf = keptConfs.length
        ? keptConfs.reduce((a, b) => a + b, 0) / keptConfs.length
        : Number(tesseractData.confidence || 0);
      return {
        text: joined,
        lines: reconstructedLines,
        wordCount: joined.split(/\s+/).filter(Boolean).length,
        avgWordConf: Math.round(avgWordConf)
      };
    }
  }

  // Fallback su testo grezzo suddiviso per righe
  const rawLines = String(tesseractData.text || '')
    .split(/\r?\n/)
    .map((l) => cleanRawText(l))
    .filter((l) => l.length >= 2);
  let merged = '';
  for (const line of rawLines) {
    if (!merged) merged = line;
    else if (/[a-zàèéìòù]-\s*$/i.test(merged) && /^[a-zàèéìòù]/i.test(line)) {
      merged = merged.replace(/-\s*$/, '') + line;
    } else {
      merged += ` ${line}`;
    }
  }
  const finalText = merged.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  return {
    text: finalText,
    lines: rawLines,
    wordCount: finalText ? finalText.split(/\s+/).filter(Boolean).length : 0,
    avgWordConf: Math.round(Number(tesseractData.confidence || 0))
  };
}

function cleanRawText(raw) {
  return String(raw || '')
    .replace(/[|~`_^\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Calcola un punteggio di qualità realistico [0..100] per rifiutare testo spazzatura
 * da trame, tende o rumore visivo, mantenendo validi numeri civici, prezzi e sigle.
 */
export function evaluateTextQuality(text, rawConfidence = 0) {
  const clean = cleanRawText(text);
  if (!clean) return { quality: 0, valid: false, alphaCount: 0, vowelRatio: 0 };

  const alnums = clean.match(/[a-zA-ZàèéìòùÀÈÉÌÒÙ0-9]/g) || [];
  const letters = clean.match(/[a-zA-ZàèéìòùÀÈÉÌÒÙ]/g) || [];
  const vowels = clean.match(/[aeiouàèéìòùAEIOUÀÈÉÌÒÙ]/g) || [];
  const symbols = clean.match(/[^a-zA-ZàèéìòùÀÈÉÌÒÙ0-9\s.,:;!?€%°'"()\/-]/g) || [];
  const digits = clean.match(/[0-9]/g) || [];

  const alphaCount = alnums.length;
  const charLen = Math.max(1, clean.replace(/\s+/g, '').length);
  const alnumRatio = alphaCount / charLen;
  const symbolPenalty = (symbols.length / charLen) * 45;
  const vowelRatio = letters.length ? vowels.length / letters.length : 0;

  // Testi numerici puri (es. numero civico "42", orario "09:30", prezzo "12,50") restano validi
  const mostlyNumeric = digits.length >= 2 && digits.length / Math.max(1, alphaCount) >= 0.5;
  const vowelPenalty = !mostlyNumeric && letters.length >= 6 && (vowelRatio < 0.14 || vowelRatio > 0.78) ? 28 : 0;

  const quality = Math.max(0, Math.min(100, rawConfidence * 0.72 + alnumRatio * 28 - symbolPenalty - vowelPenalty));
  const minCharsOk = alphaCount >= 3 || (digits.length >= 2 && rawConfidence >= 58);
  const valid = minCharsOk && alnumRatio >= 0.55 && quality >= 36;

  return {
    quality: Math.round(quality),
    valid,
    alphaCount,
    vowelRatio: Number(vowelRatio.toFixed(2))
  };
}

export class TextRecognitionEngine {
  constructor(config = {}) {
    this.lang = config.lang ?? 'ita+eng';
    this.minConfidence = config.minConfidence ?? 48;
    this.maxCharacters = config.maxCharacters ?? 550;
    this.duplicateCooldownMs = config.duplicateCooldownMs ?? 45000;
    this.duplicateSimilarity = config.duplicateSimilarity ?? 0.72;
    this.visualHashMaxDistance = config.visualHashMaxDistance ?? 8;
    this.regionCacheTtlMs = config.regionCacheTtlMs ?? 35000;
    this.approachAreaGrowthRatio = config.approachAreaGrowthRatio ?? 1.18;
    this.approachSharpnessGain = config.approachSharpnessGain ?? 1.22;
    this.enablePerspectiveCorrection = config.enablePerspectiveCorrection ?? true;
    this.enableDeskew = config.enableDeskew ?? true;
    this.enableRotationFallback = config.enableRotationFallback ?? true;

    this.textDetector = new TextDetectionEngine(config);
    this.nativeDetector = (typeof window !== 'undefined' && 'TextDetector' in window)
      ? new window.TextDetector()
      : null;

    this.worker = null;
    this.currentPsm = null;
    this.busy = false;
    this.recentTexts = [];
    this.trackedRegions = [];
    this.nextRegionId = 1;
    this.lastReadText = '';
    this.lastReadAt = 0;
    this.lastEngineUsed = 'none';
  }

  isWorkerReady() {
    return Boolean(this.worker || this.nativeDetector);
  }

  async ensureWorker(onStatus) {
    if (this.worker) return this.worker;
    onStatus?.('Inizializzazione motore OCR locale…');
    const mod = await import(CDN_URLS.tesseract);
    const createWorker = mod.createWorker || mod.default?.createWorker;
    if (!createWorker) {
      throw new Error('Modulo Tesseract.js non disponibile.');
    }
    this.worker = await createWorker(this.lang);
    await this._setWorkerPsm('6');
    return this.worker;
  }

  async _setWorkerPsm(psm = '6') {
    if (!this.worker || this.currentPsm === psm) return;
    if (typeof this.worker.setParameters === 'function') {
      try {
        await this.worker.setParameters({
          tessedit_pageseg_mode: String(psm),
          preserve_interword_spaces: '1'
        });
        this.currentPsm = String(psm);
      } catch {
        // Alcune versioni browser semplificate non espongono tutti i parametri
      }
    }
  }

  detectTextRegions(sourceCanvas) {
    return this.textDetector.detectRegions(sourceCanvas);
  }

  getLastRead() {
    return this.lastReadText;
  }

  isDuplicateText(candidateText, nowMs = performance.now()) {
    this.recentTexts = this.recentTexts.filter((entry) => nowMs - entry.at < this.duplicateCooldownMs);
    const candHash = hashStringFNV1a(candidateText);
    for (const entry of this.recentTexts) {
      if (entry.hash === candHash) return true;
      if (tokenSimilarity(candidateText, entry.text) >= this.duplicateSimilarity) return true;
    }
    return false;
  }

  _pruneTrackedRegions(nowMs) {
    this.trackedRegions = this.trackedRegions.filter((r) => nowMs - r.lastSeenAt < this.regionCacheTtlMs);
  }

  _findMatchingTrackedRegion(region, nowMs = performance.now()) {
    this._pruneTrackedRegions(nowMs);
    let best = null;
    let bestScore = 0;

    for (const tracked of this.trackedRegions) {
      const iou = boxIoU(region.bbox, tracked.bbox);
      const hashDist = hammingDistanceHex(region.visualHash, tracked.visualHash);
      const hashSim = Math.max(0, 1 - hashDist / 24);
      const score = Math.max(iou, hashSim * 0.72);
      if ((iou >= 0.25 || hashDist <= this.visualHashMaxDistance) && score > bestScore) {
        bestScore = score;
        best = tracked;
      }
    }
    return best;
  }

  /**
   * Decide se eseguire OCR su una regione rilevata:
   * - Nuova regione: sì
   * - Regione già letta con stesso hash/visualHash e cooldown attivo: NO (evita riletture!)
   * - Regione precedentemente illeggibile o parziale: SI se l'utente si è avvicinato,
   *   la nitidezza è migliorata, oppure l'inquadratura è cambiata.
   */
  shouldProcessRegion(region, nowMs = performance.now()) {
    const tracked = this._findMatchingTrackedRegion(region, nowMs);
    if (!tracked) {
      return { shouldProcess: true, reason: 'new_region', tracked: null };
    }

    tracked.lastSeenAt = nowMs;
    tracked.bbox = [...region.bbox];

    if (tracked.status === 'read') {
      const sameVisual = hammingDistanceHex(region.visualHash, tracked.visualHash) <= this.visualHashMaxDistance;
      if (sameVisual && nowMs - tracked.lastAttemptAt < this.duplicateCooldownMs) {
        return { shouldProcess: false, reason: 'already_read_same_view', tracked };
      }
      if (nowMs - tracked.lastAttemptAt < 10000) {
        return { shouldProcess: false, reason: 'read_cooldown', tracked };
      }
      return { shouldProcess: true, reason: 'view_changed_after_read', tracked };
    }

    // Regione illeggibile o parziale -> riprova automaticamente se migliorano scala, nitidezza o angolo
    const areaImproved = region.areaRatio >= tracked.lastAreaRatio * this.approachAreaGrowthRatio;
    const heightImproved = region.estimatedHeightPx >= (tracked.lastHeightPx + 2.0);
    const sharpnessImproved = region.sharpness >= tracked.lastSharpness * this.approachSharpnessGain;
    const visualShifted = hammingDistanceHex(region.visualHash, tracked.visualHash) > 14;
    const retryTimeout = nowMs - tracked.lastAttemptAt >= 4500;

    if (areaImproved || heightImproved || sharpnessImproved || visualShifted || (region.readable && retryTimeout)) {
      return { shouldProcess: true, reason: 'improved_or_closer', tracked };
    }
    return { shouldProcess: false, reason: 'awaiting_closer_view', tracked };
  }

  _updateTrackedRegion(existing, region, outcome, nowMs = performance.now()) {
    const entry = existing || {
      id: this.nextRegionId++,
      bbox: [...region.bbox],
      visualHash: region.visualHash,
      status: 'pending',
      textHash: '',
      text: '',
      confidence: 0,
      attempts: 0,
      lastAreaRatio: region.areaRatio,
      lastHeightPx: region.estimatedHeightPx,
      lastSharpness: region.sharpness,
      lastAttemptAt: nowMs,
      lastSeenAt: nowMs,
      lastUnreadableNoticeAt: 0
    };

    entry.bbox = [...region.bbox];
    entry.visualHash = region.visualHash;
    entry.attempts += 1;
    entry.lastAreaRatio = region.areaRatio;
    entry.lastHeightPx = region.estimatedHeightPx;
    entry.lastSharpness = region.sharpness;
    entry.lastAttemptAt = nowMs;
    entry.lastSeenAt = nowMs;
    entry.status = outcome.status;
    if (outcome.text) {
      entry.text = outcome.text;
      entry.textHash = hashStringFNV1a(outcome.text);
      entry.confidence = outcome.confidence || 0;
    }

    if (!existing) {
      this.trackedRegions.push(entry);
      if (this.trackedRegions.length > 16) this.trackedRegions.shift();
    }
    return entry;
  }

  _rememberSpokenText(text, nowMs = performance.now()) {
    const hash = hashStringFNV1a(text);
    this.recentTexts.push({ text, hash, at: nowMs });
    if (this.recentTexts.length > 12) this.recentTexts.shift();
    this.lastReadText = text;
    this.lastReadAt = nowMs;
  }

  /**
   * Estrae e rettifica il crop (omografia prospettica opzionale + upscale + deskew).
   */
  _extractAndRectifyCrop(sourceCanvas, roiBox = null, { scale = 1.0, applyPerspective = true, applyDeskew = true } = {}) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    let sx = 0;
    let sy = 0;
    let cw = w;
    let ch = h;

    if (roiBox && roiBox.length === 4) {
      sx = Math.max(0, Math.floor(roiBox[0]));
      sy = Math.max(0, Math.floor(roiBox[1]));
      cw = Math.max(24, Math.min(w - sx, Math.ceil(roiBox[2] - roiBox[0])));
      ch = Math.max(24, Math.min(h - sy, Math.ceil(roiBox[3] - roiBox[1])));
    }

    const rawCanvas = document.createElement('canvas');
    rawCanvas.width = cw;
    rawCanvas.height = ch;
    const rctx = rawCanvas.getContext('2d', { willReadFrequently: true });
    rctx.drawImage(sourceCanvas, sx, sy, cw, ch, 0, 0, cw, ch);

    let workingCanvas = rawCanvas;

    // 1. Correzione prospettiva 4-punti (quando si rileva un quadrilatero trapezoidale netto)
    if (applyPerspective && cw >= 64 && ch >= 64) {
      const rData = rctx.getImageData(0, 0, cw, ch).data;
      const gray = new Float32Array(cw * ch);
      for (let i = 0, p = 0; i < rData.length; i += 4, p += 1) {
        gray[p] = 0.299 * rData[i] + 0.587 * rData[i + 1] + 0.114 * rData[i + 2];
      }
      const quad = detectPerspectiveQuad(gray, cw, ch);
      if (quad) {
        const warped = this._warpQuad(rData, cw, ch, quad);
        if (warped) workingCanvas = warped;
      }
    }

    // 2. Upscale morbido (obiettivo: altezza media dei caratteri comoda per Tesseract)
    const targetW = Math.min(1440, Math.max(96, Math.round(workingCanvas.width * scale)));
    const targetH = Math.min(1440, Math.max(48, Math.round(workingCanvas.height * scale)));
    const scaled = document.createElement('canvas');
    scaled.width = targetW;
    scaled.height = targetH;
    const sctx = scaled.getContext('2d', { willReadFrequently: true });
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(workingCanvas, 0, 0, targetW, targetH);

    // 3. Deskew automatico [-18°..+18°]
    if (applyDeskew && targetW >= 48 && targetH >= 24) {
      const sd = sctx.getImageData(0, 0, targetW, targetH).data;
      const sGray = new Float32Array(targetW * targetH);
      for (let i = 0, p = 0; i < sd.length; i += 4, p += 1) {
        sGray[p] = 0.299 * sd[i] + 0.587 * sd[i + 1] + 0.114 * sd[i + 2];
      }
      const skewDeg = estimateSkewAngleFromGray(sGray, targetW, targetH);
      if (skewDeg !== 0) {
        return this._rotateCanvas(scaled, -skewDeg);
      }
    }

    return scaled;
  }

  _warpQuad(srcRgba, srcW, srcH, quad) {
    const [tl, tr, br, bl] = quad;
    const dstW = Math.max(48, Math.min(1200, Math.round(Math.max(
      Math.hypot(tr[0] - tl[0], tr[1] - tl[1]),
      Math.hypot(br[0] - bl[0], br[1] - bl[1])
    ))));
    const dstH = Math.max(32, Math.min(1200, Math.round(Math.max(
      Math.hypot(bl[0] - tl[0], bl[1] - tl[1]),
      Math.hypot(br[0] - tr[0], br[1] - tr[1])
    ))));

    const aspect = dstW / dstH;
    if (aspect < 0.15 || aspect > 10) return null;

    // Omografia inversa: dst -> src
    const Hinv = solveHomographyMatrix(
      [[0, 0], [dstW - 1, 0], [dstW - 1, dstH - 1], [0, dstH - 1]],
      quad
    );
    if (!Hinv) return null;

    const out = document.createElement('canvas');
    out.width = dstW;
    out.height = dstH;
    const octx = out.getContext('2d', { willReadFrequently: true });
    const outImg = octx.createImageData(dstW, dstH);
    const dst = outImg.data;

    for (let v = 0; v < dstH; v += 1) {
      for (let u = 0; u < dstW; u += 1) {
        const denom = Hinv[6] * u + Hinv[7] * v + Hinv[8];
        if (Math.abs(denom) < 1e-6) continue;
        const x = (Hinv[0] * u + Hinv[1] * v + Hinv[2]) / denom;
        const y = (Hinv[3] * u + Hinv[4] * v + Hinv[5]) / denom;
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const di = (v * dstW + u) * 4;

        if (x0 >= 0 && y0 >= 0 && x0 + 1 < srcW && y0 + 1 < srcH) {
          const fx = x - x0;
          const fy = y - y0;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;
          const i00 = (y0 * srcW + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + srcW * 4;
          const i11 = i01 + 4;
          dst[di] = srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11;
          dst[di + 1] = srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11;
          dst[di + 2] = srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11;
          dst[di + 3] = 255;
        } else {
          dst[di] = 255;
          dst[di + 1] = 255;
          dst[di + 2] = 255;
          dst[di + 3] = 255;
        }
      }
    }
    octx.putImageData(outImg, 0, 0);
    return out;
  }

  _rotateCanvas(canvas, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const newW = Math.max(24, Math.round(canvas.width * cos + canvas.height * sin));
    const newH = Math.max(24, Math.round(canvas.width * sin + canvas.height * cos));
    const out = document.createElement('canvas');
    out.width = newW;
    out.height = newH;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, newW, newH);
    ctx.translate(newW * 0.5, newH * 0.5);
    ctx.rotate(rad);
    ctx.drawImage(canvas, -canvas.width * 0.5, -canvas.height * 0.5);
    return out;
  }

  /**
   * Preprocessing radiometrico: denoise leggero, contrast stretch, unsharp mask,
   * binarizzazione locale adattiva opzionale + polarità automatica + quiet-zone padding.
   */
  _enhanceCropCanvas(inputCanvas, { binarize = false, denoise = true, padPx = 12 } = {}) {
    const w = inputCanvas.width;
    const h = inputCanvas.height;
    const ctxIn = inputCanvas.getContext('2d', { willReadFrequently: true });
    const src = ctxIn.getImageData(0, 0, w, h).data;
    const n = w * h;
    const gray = new Float32Array(n);

    let minL = 255;
    let maxL = 0;
    for (let i = 0, p = 0; i < src.length; i += 4, p += 1) {
      const l = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
      gray[p] = l;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }

    // 1. Leggero denoise 3×3 (blend con media pesata centrale per non impastare i bordi fini)
    let smooth = gray;
    if (denoise && w >= 16 && h >= 16) {
      smooth = new Float32Array(n);
      smooth.set(gray);
      for (let y = 1; y < h - 1; y += 1) {
        const row = y * w;
        for (let x = 1; x < w - 1; x += 1) {
          const idx = row + x;
          const avg = (
            gray[idx - w - 1] + gray[idx - w] + gray[idx - w + 1] +
            gray[idx - 1] + gray[idx] * 4 + gray[idx + 1] +
            gray[idx + w - 1] + gray[idx + w] + gray[idx + w + 1]
          ) / 12;
          smooth[idx] = avg;
        }
      }
    }

    // 2. Contrast stretch + unsharp mask morbida
    const range = Math.max(20, maxL - minL);
    const enhanced = new Float32Array(n);
    for (let p = 0; p < n; p += 1) {
      enhanced[p] = Math.max(0, Math.min(255, ((smooth[p] - minL) * 255) / range));
    }

    let finalVals;
    if (binarize) {
      const radius = Math.max(9, Math.min(23, Math.round(Math.min(w, h) * 0.08)));
      finalVals = adaptiveThresholdGray(enhanced, w, h, radius, 0.13).binary;
    } else {
      finalVals = new Uint8Array(n);
      for (let y = 0; y < h; y += 1) {
        const row = y * w;
        for (let x = 0; x < w; x += 1) {
          const idx = row + x;
          let val = enhanced[idx];
          if (x > 0 && x < w - 1 && y > 0 && y < h - 1) {
            const blur = (enhanced[idx - 1] + enhanced[idx + 1] + enhanced[idx - w] + enhanced[idx + w]) * 0.25;
            val = Math.max(0, Math.min(255, val + (val - blur) * 0.55));
          }
          finalVals[idx] = Math.round(val);
        }
      }
    }

    const out = document.createElement('canvas');
    out.width = w + padPx * 2;
    out.height = h + padPx * 2;
    const octx = out.getContext('2d', { willReadFrequently: true });
    octx.fillStyle = '#FFFFFF';
    octx.fillRect(0, 0, out.width, out.height);

    const img = octx.createImageData(w, h);
    const d = img.data;
    for (let p = 0, i = 0; p < n; p += 1, i += 4) {
      const v = finalVals[p];
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
    octx.putImageData(img, padPx, padPx);
    return out;
  }

  /**
   * Fast-path nativa `TextDetector` (Shape Detection API) eseguita sul crop già rettificato,
   * ordinando i risultati in ordine di lettura naturale (alto→basso, sinistra→destra).
   */
  async _tryNativeDetector(canvas) {
    if (!this.nativeDetector || !canvas) return null;
    try {
      const detected = await this.nativeDetector.detect(canvas);
      if (!detected || !detected.length) return null;

      const items = detected
        .map((d) => ({
          text: cleanRawText(d.rawValue || ''),
          y: d.boundingBox?.y ?? 0,
          x: d.boundingBox?.x ?? 0,
          h: d.boundingBox?.height ?? 20
        }))
        .filter((it) => it.text.length >= 1);

      if (!items.length) return null;
      const heights = items.map((i) => i.h).sort((a, b) => a - b);
      const lineTol = Math.max(10, (heights[Math.floor(heights.length / 2)] || 20) * 0.6);

      items.sort((a, b) => (Math.abs(a.y - b.y) <= lineTol ? a.x - b.x : a.y - b.y));
      const joined = items.map((i) => i.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, this.maxCharacters);
      const qual = evaluateTextQuality(joined, 78);
      if (!qual.valid) return null;

      this.lastEngineUsed = 'native-text-detector';
      return { text: joined, confidence: qual.quality, quality: qual.quality, partial: qual.quality < 62, engine: 'native' };
    } catch {
      return null;
    }
  }

  async _runTesseractPass(worker, canvas, psm = '6') {
    await this._setWorkerPsm(psm);
    const { data } = await worker.recognize(canvas);
    const structured = reconstructStructuredText(data, this.maxCharacters);
    const qual = evaluateTextQuality(structured.text, structured.avgWordConf);
    return {
      text: structured.text,
      lines: structured.lines,
      confidence: structured.avgWordConf,
      quality: qual.quality,
      valid: qual.valid,
      alphaCount: qual.alphaCount,
      psm
    };
  }

  /**
   * Pipeline OCR completa:
   * - Se chiamata in autonomia (`suppressDuplicates: true`), controlla lo stato della regione
   *   per evitare riletture inutili ma ritentare appena ci si avvicina / migliora la nitidezza.
   * - Se chiamata esplicitamente dall'utente (`suppressDuplicates: false`), esegue sempre
   *   la pipeline multi-scala/prospettiva/binarizzazione/rotazione e restituisce il miglior risultato.
   */
  async readText(sourceCanvas, { region = null, roiBox = null, onStatus, suppressDuplicates = false } = {}) {
    if (this.busy) {
      return { text: '', confidence: 0, busy: true };
    }

    const nowMs = performance.now();
    const detectedRegions = region ? [region] : (roiBox ? [{ bbox: roiBox, areaRatio: 1, estimatedHeightPx: 30, sharpness: 100, visualHash: '0000000000000000', readable: true }] : this.detectTextRegions(sourceCanvas));
    const primaryRegion = detectedRegions[0] || null;
    const targetBox = roiBox || primaryRegion?.bbox || null;

    let trackedRef = null;
    if (suppressDuplicates && primaryRegion) {
      const decision = this.shouldProcessRegion(primaryRegion, nowMs);
      trackedRef = decision.tracked;
      if (!decision.shouldProcess) {
        return { text: '', confidence: 0, duplicate: true, skipReason: decision.reason, regions: detectedRegions };
      }
    }

    this.busy = true;
    try {
      const baseScale = primaryRegion
        ? (primaryRegion.estimatedHeightPx < 16 ? 2.4 : (primaryRegion.estimatedHeightPx < 24 ? 1.8 : 1.35))
        : 1.25;

      const rectified = this._extractAndRectifyCrop(sourceCanvas, targetBox, {
        scale: baseScale,
        applyPerspective: this.enablePerspectiveCorrection,
        applyDeskew: this.enableDeskew
      });

      const grayEnhanced = this._enhanceCropCanvas(rectified, { binarize: false, denoise: true, padPx: 12 });

      // 1. Fast-path nativa sul crop già rettificato
      const nativeRes = await this._tryNativeDetector(grayEnhanced);
      if (nativeRes && nativeRes.text && nativeRes.quality >= 60) {
        if (suppressDuplicates && this.isDuplicateText(nativeRes.text, nowMs)) {
          if (primaryRegion) this._updateTrackedRegion(trackedRef, primaryRegion, { status: 'read', text: nativeRes.text, confidence: nativeRes.confidence }, nowMs);
          return { ...nativeRes, duplicate: true, regions: detectedRegions };
        }
        if (primaryRegion) this._updateTrackedRegion(trackedRef, primaryRegion, { status: 'read', text: nativeRes.text, confidence: nativeRes.confidence }, nowMs);
        this._rememberSpokenText(nativeRes.text, nowMs);
        return { ...nativeRes, regions: detectedRegions };
      }

      // 2. Tesseract.js v5 (`ita+eng`) multi-pass adattivo
      const worker = await this.ensureWorker(onStatus);
      const initialPsm = (targetBox && primaryRegion && primaryRegion.areaRatio < 0.55) ? '6' : '3';
      let best = await this._runTesseractPass(worker, grayEnhanced, initialPsm);

      // 3. Pass 2: binarizzazione locale adattiva + polarità automatica (ottima su ombre, libri curvi, schermi scuri, cartelli)
      if (!best.valid || best.quality < 68 || best.confidence < this.minConfidence) {
        const binEnhanced = this._enhanceCropCanvas(rectified, { binarize: true, denoise: true, padPx: 14 });
        const binPass = await this._runTesseractPass(worker, binEnhanced, initialPsm);
        if (binPass.quality > best.quality || (binPass.valid && !best.valid)) {
          best = binPass;
        }

        // 4. Pass 3: testo sparso (numeri civici, cartelli, insegne isolate)
        if ((!best.valid || best.quality < 56) && targetBox) {
          const sparsePass = await this._runTesseractPass(worker, binEnhanced, '11');
          if (sparsePass.quality > best.quality || (sparsePass.valid && !best.valid)) {
            best = sparsePass;
          }
        }

        // 5. Fallback orientamento (90°/270° per colonne verticali o 180° per foglio capovolto)
        if (this.enableRotationFallback && (!best.valid || best.quality < 48)) {
          const angles = rectified.height > rectified.width * 1.25 ? [90, 270, 180] : [180, 90, 270];
          for (const deg of angles) {
            const rot = this._rotateCanvas(binEnhanced, deg);
            const rotPass = await this._runTesseractPass(worker, rot, '6');
            if (rotPass.quality > best.quality + 6) {
              best = rotPass;
              if (best.valid && best.quality >= 70) break;
            }
          }
        }
      }

      this.lastEngineUsed = 'tesseract-v5-pipeline';

      if (!best.text || !best.valid || best.confidence < this.minConfidence) {
        if (primaryRegion) {
          this._updateTrackedRegion(trackedRef, primaryRegion, { status: 'unreadable', text: best.text, confidence: best.confidence }, nowMs);
        }
        return {
          text: best.valid ? best.text : '',
          confidence: best.confidence,
          quality: best.quality,
          tooSmall: Boolean(primaryRegion?.tooSmall),
          tooBlurry: Boolean(primaryRegion?.tooBlurry),
          lowContrast: Boolean(primaryRegion?.lowContrast),
          hasTextRegion: Boolean(primaryRegion),
          lowConfidence: true,
          regions: detectedRegions,
          engine: this.lastEngineUsed
        };
      }

      if (suppressDuplicates && this.isDuplicateText(best.text, nowMs)) {
        if (primaryRegion) {
          this._updateTrackedRegion(trackedRef, primaryRegion, { status: 'read', text: best.text, confidence: best.confidence }, nowMs);
        }
        return { text: best.text, confidence: best.confidence, quality: best.quality, duplicate: true, regions: detectedRegions };
      }

      const isPartial = best.quality < 62 || best.confidence < 66;
      if (primaryRegion) {
        this._updateTrackedRegion(trackedRef, primaryRegion, {
          status: isPartial ? 'partial' : 'read',
          text: best.text,
          confidence: best.confidence
        }, nowMs);
      }
      this._rememberSpokenText(best.text, nowMs);

      return {
        text: best.text,
        lines: best.lines,
        confidence: best.confidence,
        quality: best.quality,
        partial: isPartial,
        regions: detectedRegions,
        engine: this.lastEngineUsed
      };
    } finally {
      this.busy = false;
    }
  }

  /** Lettura semplice del fotogramma intero: niente raddrizzamenti o rotazioni, che inventano testo. */
  async readPage(canvas, { binarize = false } = {}) {
    const worker = await this.ensureWorker();
    await this._setWorkerPsm('3');
    const input = binarize ? this._enhanceCropCanvas(canvas, { binarize: true }) : canvas;
    const { data } = await worker.recognize(input);
    return data;
  }

  async terminate() {
    if (this.worker) {
      try {
        await this.worker.terminate();
      } catch {
        // ignora
      }
      this.worker = null;
      this.currentPsm = null;
    }
    this.trackedRegions = [];
    this.recentTexts = [];
    this.busy = false;
  }
}
