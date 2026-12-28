/**
 * Lookiale v4.2.0 — SpatialAnalyzer (Multi-Cue Proximity: NEAR / MID / FAR)
 * Non dichiara distanze metriche in metri non calibrabili su singola fotocamera monoculare.
 * Combina più indicatori indipendenti:
 * 1) Occupazione area nell'immagine
 * 2) Dimensione apparente normalizzata per classe
 * 3) Posizione verticale del punto di appoggio (parte inferiore dell'inquadratura)
 * 4) Mappa di profondità relativa Depth Anything V2 (25° percentile ROI, se attiva)
 * 5) Evoluzione temporale delle dimensioni (Kalman + storico area nel tracking)
 * 6) Divergenza radiale da Optical Flow (compensato per ego-motion camera)
 *
 * NOTA: un oggetto piccolo al centro dell'immagine NON viene classificato vicino!
 */

import { getClassMeta, getObjectHazardCategory } from '../../config.js';

export const PROXIMITY_ZONES = {
  FAR: 'FAR',
  MID: 'MID',
  NEAR: 'NEAR'
};

export class SpatialAnalyzer {
  constructor(config = {}) {
    this.nearThreshold = config.nearThreshold ?? 0.60;
    this.midThreshold = config.midThreshold ?? 0.34;
    this.approachingScaleRate = config.approachingScaleRate ?? 0.16;
    this.fastApproachScaleRate = config.fastApproachScaleRate ?? 0.28;
    this.flowApproachRate = config.flowApproachRate ?? 0.14;
    this.refFrameSec = Math.max(0.016, (config.refFrameMs ?? 120) / 1000);
  }

  /**
   * Campiona il 25° percentile della profondità nella ROI del bounding box
   * (più robusto del singolo pixel centrale rispetto a fori o sfondo).
   */
  _sampleRoiDepth(depthMap, depthW, depthH, nx1, ny1, nx2, ny2) {
    const x0 = Math.max(0, Math.min(depthW - 1, Math.floor((nx1 + (nx2 - nx1) * 0.2) * depthW)));
    const x1 = Math.max(x0, Math.min(depthW - 1, Math.ceil((nx2 - (nx2 - nx1) * 0.2) * depthW) - 1));
    const y0 = Math.max(0, Math.min(depthH - 1, Math.floor((ny1 + (ny2 - ny1) * 0.25) * depthH)));
    const y1 = Math.max(y0, Math.min(depthH - 1, Math.ceil((ny2 - (ny2 - ny1) * 0.1) * depthH) - 1));

    const vals = [];
    const stepX = Math.max(1, Math.ceil((x1 - x0 + 1) / 8));
    const stepY = Math.max(1, Math.ceil((y1 - y0 + 1) / 8));
    for (let y = y0; y <= y1; y += stepY) {
      for (let x = x0; x <= x1; x += stepX) {
        const v = depthMap[y * depthW + x];
        if (Number.isFinite(v)) vals.push(v);
      }
    }
    if (!vals.length) return null;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.25)];
  }

  /**
   * Analizza una traccia ByteTrack con eventuali dati Depth e Optical Flow.
   */
  analyze(track, frameW, frameH, depthMap = null, depthW = 0, depthH = 0, flowInfo = null) {
    const fw = Math.max(1, frameW);
    const fh = Math.max(1, frameH);
    const [x1, y1, x2, y2] = track.bbox;
    const bw = Math.max(1, x2 - x1);
    const bh = Math.max(1, y2 - y1);
    const cx = (x1 + x2) * 0.5;
    const cy = (y1 + y2) * 0.5;

    const nx1 = Math.max(0, Math.min(1, x1 / fw));
    const ny1 = Math.max(0, Math.min(1, y1 / fh));
    const nx2 = Math.max(0, Math.min(1, x2 / fw));
    const ny2 = Math.max(0, Math.min(1, y2 / fh));
    const normX = Math.max(0, Math.min(1, cx / fw));
    const normY = Math.max(0, Math.min(1, cy / fh));
    const normBottomY = ny2;
    const widthRatio = bw / fw;
    const heightRatio = bh / fh;
    const areaRatio = Math.max(0, Math.min(1, (bw * bh) / (fw * fh)));

    // 5 zone direzionali orizzontali + stereo pan [-1..+1]
    const stereoPan = Math.max(-1, Math.min(1, (normX - 0.5) * 2));
    let zone = 'davanti';
    let clock = 12;
    if (normX < 0.22) {
      zone = 'a sinistra';
      clock = 10;
    } else if (normX < 0.40) {
      zone = 'davanti a sinistra';
      clock = 11;
    } else if (normX <= 0.60) {
      zone = 'davanti';
      clock = 12;
    } else if (normX <= 0.78) {
      zone = 'davanti a destra';
      clock = 1;
    } else {
      zone = 'a destra';
      clock = 2;
    }

    const meta = getClassMeta(track.className);
    const hazardCategory = getObjectHazardCategory(track.className);
    const typicalAreaNear = meta.typicalAreaNear ?? 0.15;

    // Indicatori normalizzati [0..1] (0 = sfondo lontano, 1 = vicinissimo)
    // C1: Occupazione immagine assoluta
    const areaScore = Math.max(0, Math.min(1, Math.sqrt(areaRatio) / 0.56));

    // C2: Dimensione apparente rispetto alla classe attesa
    const apparentSizeScore = Math.max(0, Math.min(1, areaRatio / Math.max(0.06, typicalAreaNear)));

    // C3: Posizione inferiore nell'inquadratura (piano di camminamento; oggetti alti nello sfondo restano bassi)
    const groundContactScore = Math.max(0, Math.min(1, (normBottomY - 0.34) / 0.60));

    // C4: Profondità monoculare relativa (se disponibile: 0=vicino, 1=lontano -> invertito in closeness)
    let depthScore = null;
    let depthSource = 'multi-cue-monocular';
    if (depthMap && depthW > 0 && depthH > 0) {
      const roiRelDepth = this._sampleRoiDepth(depthMap, depthW, depthH, nx1, ny1, nx2, ny2);
      if (roiRelDepth !== null) {
        depthScore = Math.max(0, Math.min(1, 1 - roiRelDepth));
        depthSource = 'multi-cue-with-depth';
      }
    }

    // C5: Evoluzione temporale dimensioni (Kalman + storico area)
    const vel = track.getVelocity ? track.getVelocity() : { vx: 0, vy: 0, vs: 0, relativeScaleRate: 0 };
    const kalmanAreaRatePerSec = (vel.relativeScaleRate || 0) / this.refFrameSec;
    const sqrtAreaRatePerSec = 0.5 * kalmanAreaRatePerSec;
    const trend = track.getAreaTrend ? track.getAreaTrend() : { areaRatioDeltaPerSec: 0, growing: false };
    const combinedGrowthRate = Math.max(sqrtAreaRatePerSec, trend.areaRatioDeltaPerSec * 0.5);
    const temporalScore = Math.max(0, Math.min(1, combinedGrowthRate / 0.40));

    // C6: Optical Flow (divergenza radiale compensata per movimento della camera)
    const flowExpRate = flowInfo?.expansionRatePerSec ?? 0;
    const flowScore = flowInfo?.expansionScore ?? 0;
    const approachingByFlow = Boolean(flowInfo?.approachingByFlow);

    // Pesi combinati (NOTA: normX / centralità non gonfia MAI la prossimità!)
    let proximityScore;
    if (depthScore !== null) {
      proximityScore =
        areaScore * 0.20 +
        apparentSizeScore * 0.22 +
        groundContactScore * 0.18 +
        depthScore * 0.26 +
        temporalScore * 0.08 +
        flowScore * 0.06;
    } else {
      proximityScore =
        areaScore * 0.26 +
        apparentSizeScore * 0.30 +
        groundContactScore * 0.26 +
        temporalScore * 0.10 +
        flowScore * 0.08;
    }

    // Salvaguardia esplicita: un oggetto piccolo e non appoggiato in basso NON è mai NEAR solo perché al centro
    if (areaRatio < 0.065 && normBottomY < 0.68 && (depthScore === null || depthScore < 0.72)) {
      proximityScore = Math.min(proximityScore, this.midThreshold + 0.12);
    }
    if (areaRatio < 0.025 && (depthScore === null || depthScore < 0.65)) {
      proximityScore = Math.min(proximityScore, this.midThreshold - 0.05);
    }

    proximityScore = Math.max(0, Math.min(1, proximityScore));

    // Classificazione NEAR / MID / FAR
    let proximityZone = PROXIMITY_ZONES.FAR;
    if (proximityScore >= this.nearThreshold || (areaRatio >= 0.28 && normBottomY >= 0.72)) {
      proximityZone = PROXIMITY_ZONES.NEAR;
    } else if (proximityScore >= this.midThreshold) {
      proximityZone = PROXIMITY_ZONES.MID;
    }

    // Etichetta qualitativa naturale (senza metri fittizi non calibrati!)
    let proximityLabelIt = 'lontano';
    if (proximityScore >= 0.78) proximityLabelIt = 'molto vicino';
    else if (proximityZone === PROXIMITY_ZONES.NEAR) proximityLabelIt = 'vicino';
    else if (proximityZone === PROXIMITY_ZONES.MID) proximityLabelIt = 'a media distanza';

    const approaching = combinedGrowthRate >= this.approachingScaleRate || approachingByFlow;
    const fastApproach = combinedGrowthRate >= this.fastApproachScaleRate ||
      (approachingByFlow && flowExpRate >= this.flowApproachRate * 1.65) ||
      (combinedGrowthRate >= this.approachingScaleRate && approachingByFlow);

    // Corridoio di camminamento (usato SOLO per valutare interferenza/pericolo, MAI per la distanza!)
    const inCenterCorridor = normX >= 0.28 && normX <= 0.72;
    const onWalkingPlane = normBottomY >= 0.56 || areaRatio >= 0.18;
    const inWalkPath = inCenterCorridor && onWalkingPlane;

    // Indicatori di prossimità relativa compatibili con ordinamento (0 = vicinissimo, 1 = lontanissimo)
    const relativeDistance = Number((1 - proximityScore).toFixed(3));

    return {
      zone,
      clock,
      stereoPan,
      normX,
      normY,
      normBottomY,
      widthRatio: Number(widthRatio.toFixed(3)),
      heightRatio: Number(heightRatio.toFixed(3)),
      areaRatio: Number(areaRatio.toFixed(4)),
      proximityScore: Number(proximityScore.toFixed(3)),
      proximityZone,
      proximityLabelIt,
      relativeDistance,
      hasCalibratedMetricDepth: false,
      depthSource,
      depthScore: depthScore !== null ? Number(depthScore.toFixed(3)) : null,
      approaching,
      fastApproach,
      approachingByFlow,
      areaRate: Number((kalmanAreaRatePerSec || 0).toFixed(3)),
      sqrtAreaRatePerSec: Number(sqrtAreaRatePerSec.toFixed(3)),
      flowExpansionRate: Number(flowExpRate.toFixed(3)),
      inCenterCorridor,
      onWalkingPlane,
      inWalkPath,
      hazardCategory,
      labelIt: meta.label,
      weight: meta.weight,
      cues: {
        areaScore: Number(areaScore.toFixed(3)),
        apparentSizeScore: Number(apparentSizeScore.toFixed(3)),
        groundContactScore: Number(groundContactScore.toFixed(3)),
        depthScore: depthScore !== null ? Number(depthScore.toFixed(3)) : null,
        temporalScore: Number(temporalScore.toFixed(3)),
        flowScore: Number(flowScore.toFixed(3))
      }
    };
  }
}
