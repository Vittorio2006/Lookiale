/**
 * Lookiale v4.0.0 — ObjectTracker (ByteTrack + KalmanBoxFilter)
 * Associazione a due stadi secondo ByteTrack:
 *   1) Match ad alta confidenza (>= highThreshold) con tracce confermate e perse
 *   2) Recupero di detection a bassa confidenza ([lowThreshold, highThreshold)) sulle tracce rimaste
 * Include stato anti-ripetizione per la sintesi vocale (cooldown, ultima zona e urgenza).
 */

import { KalmanBoxFilter } from './KalmanBoxFilter.js';

export function computeIoU(boxA, boxB) {
  const xA = Math.max(boxA[0], boxB[0]);
  const yA = Math.max(boxA[1], boxB[1]);
  const xB = Math.min(boxA[2], boxB[2]);
  const yB = Math.min(boxA[3], boxB[3]);
  const interW = Math.max(0, xB - xA);
  const interH = Math.max(0, yB - yA);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = Math.max(0, boxA[2] - boxA[0]) * Math.max(0, boxA[3] - boxA[1]);
  const areaB = Math.max(0, boxB[2] - boxB[0]) * Math.max(0, boxB[3] - boxB[1]);
  const union = areaA + areaB - interArea;
  return union > 0 ? interArea / union : 0;
}

/**
 * Matching ottimale bipartito greedy ordinato per costo IoU decrescente
 * con compatibilità opzionale di classe (evita scambi ID fra classi diverse).
 */
function matchByIoU(tracks, detections, iouThreshold) {
  const candidates = [];
  for (let t = 0; t < tracks.length; t++) {
    const trk = tracks[t];
    const predBox = trk.predictedBox;
    for (let d = 0; d < detections.length; d++) {
      const det = detections[d];
      const sameClass = trk.className === det.className;
      const iou = computeIoU(predBox, det.bbox);
      const effectiveIou = sameClass ? iou : (iou >= 0.50 ? iou * 0.6 : 0);
      if (effectiveIou >= iouThreshold) {
        candidates.push({ t, d, score: effectiveIou, rawIou: iou });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const matchedTracks = new Set();
  const matchedDets = new Set();
  const matches = [];

  for (const c of candidates) {
    if (matchedTracks.has(c.t) || matchedDets.has(c.d)) continue;
    matchedTracks.add(c.t);
    matchedDets.add(c.d);
    matches.push({ trackIdx: c.t, detIdx: c.d, iou: c.rawIou });
  }

  const unmatchedTrackIndices = [];
  for (let t = 0; t < tracks.length; t++) {
    if (!matchedTracks.has(t)) unmatchedTrackIndices.push(t);
  }
  const unmatchedDetIndices = [];
  for (let d = 0; d < detections.length; d++) {
    if (!matchedDets.has(d)) unmatchedDetIndices.push(d);
  }

  return { matches, unmatchedTrackIndices, unmatchedDetIndices };
}

class Track {
  constructor(id, detection, cfg, nowMs) {
    this.id = id;
    this.className = detection.className;
    this.score = detection.score;
    this.kalman = new KalmanBoxFilter(detection.bbox, {
      processNoisePos: cfg.kalmanProcessNoisePos,
      processNoiseVel: cfg.kalmanProcessNoiseVel,
      measurementNoise: cfg.kalmanMeasurementNoise
    });
    this.predictedBox = [...detection.bbox];
    this.bbox = [...detection.bbox];
    this.hits = 1;
    this.timeSinceUpdate = 0;
    this.state = cfg.minHitsToConfirm <= 1 ? 'tracked' : 'tentative';
    this.createdAt = nowMs;
    this.updatedAt = nowMs;

    // Memoria semantica per moduli temporali (semafori, segnali, trend area e speech deduplication)
    this.trail = [];
    this.areaHistory = [];
    this.metadata = {};
    this.speechState = {
      lastSpokenAt: 0,
      lastZone: null,
      lastProximityZone: null,
      lastUrgency: -1,
      announcedOnce: false,
      lastTrafficState: 'unknown',
      roadSignAnnounced: false
    };
  }

  predict(dt) {
    this.predictedBox = this.kalman.predict(dt);
    this.timeSinceUpdate += 1;
    return this.predictedBox;
  }

  update(detection, cfg, nowMs) {
    this.bbox = this.kalman.update(detection.bbox);
    this.predictedBox = [...this.bbox];
    const sameClass = this.className === detection.className;
    this.score = detection.score;
    if (sameClass || detection.score >= 0.72) {
      this.className = detection.className;
    }
    this.hits += 1;
    this.timeSinceUpdate = 0;
    this.updatedAt = nowMs;

    if (this.hits >= cfg.minHitsToConfirm) {
      this.state = 'tracked';
    }

    const center = this.kalman.getCenter();
    const boxArea = Math.max(1, (this.bbox[2] - this.bbox[0]) * (this.bbox[3] - this.bbox[1]));
    this.trail.push({ x: center.x, y: center.y, t: nowMs });
    if (this.trail.length > 14) this.trail.shift();
    this.areaHistory.push({ area: boxArea, t: nowMs });
    if (this.areaHistory.length > 12) this.areaHistory.shift();
  }

  markLost() {
    if (this.state === 'tracked') {
      this.state = 'lost';
    }
  }

  getVelocity() {
    return this.kalman.getVelocity();
  }

  getAreaTrend() {
    if (this.areaHistory.length < 3) return { areaRatioDeltaPerSec: 0, growing: false };
    const first = this.areaHistory[0];
    const last = this.areaHistory[this.areaHistory.length - 1];
    const dtSec = Math.max(0.08, (last.t - first.t) / 1000);
    const relDelta = (last.area - first.area) / Math.max(1, first.area);
    const rate = relDelta / dtSec;
    return {
      areaRatioDeltaPerSec: Number(rate.toFixed(3)),
      growing: rate >= 0.14
    };
  }
}

export class ObjectTracker {
  constructor(config = {}) {
    this.config = {
      refFrameMs: 120,
      highThreshold: 0.50,
      lowThreshold: 0.18,
      newTrackThreshold: 0.55,
      matchIouThreshold: 0.28,
      lowMatchIouThreshold: 0.20,
      unconfirmedIouThreshold: 0.30,
      maxLostFrames: 18,
      minHitsToConfirm: 2,
      kalmanProcessNoisePos: 0.05,
      kalmanProcessNoiseVel: 0.00625,
      kalmanMeasurementNoise: 0.05,
      ...config
    };

    this.nextId = 1;
    this.tracks = [];
    this.lastTimestampMs = null;
    this.frameCount = 0;
  }

  reset() {
    this.nextId = 1;
    this.tracks = [];
    this.lastTimestampMs = null;
    this.frameCount = 0;
  }

  /**
   * Aggiorna il tracker con le nuove detection del frame corrente.
   * @param {Array<{bbox: number[], score: number, className: string}>} detections
   * @param {number} [nowMs=performance.now()]
   * @returns {Track[]} tracce attive confermate
   */
  update(detections = [], nowMs = performance.now()) {
    this.frameCount += 1;
    const dtFrames = this.lastTimestampMs == null
      ? 1.0
      : Math.max(0.25, Math.min(3.5, (nowMs - this.lastTimestampMs) / Math.max(16, this.config.refFrameMs)));
    this.lastTimestampMs = nowMs;

    // 1. Predizione Kalman su tutte le tracce esistenti
    for (const track of this.tracks) {
      track.predict(dtFrames);
    }

    // 2. Partizione detection ByteTrack (high vs low confidence)
    const highDets = [];
    const lowDets = [];
    for (const det of detections) {
      if (det.score >= this.config.highThreshold) {
        highDets.push(det);
      } else if (det.score >= this.config.lowThreshold) {
        lowDets.push(det);
      }
    }

    const activePool = this.tracks.filter((t) => t.state === 'tracked' || t.state === 'lost');
    const tentativePool = this.tracks.filter((t) => t.state === 'tentative');

    // 3. Prima associazione: tracce tracked/lost <-> highDets
    const stage1 = matchByIoU(activePool, highDets, this.config.matchIouThreshold);
    for (const m of stage1.matches) {
      activePool[m.trackIdx].update(highDets[m.detIdx], this.config, nowMs);
    }

    const remainingActive = stage1.unmatchedTrackIndices.map((idx) => activePool[idx]);
    const remainingHighDets = stage1.unmatchedDetIndices.map((idx) => highDets[idx]);

    // 4. Seconda associazione (core di ByteTrack): tracce tracked residue <-> lowDets
    const trackedResidual = remainingActive.filter((t) => t.state === 'tracked');
    const stage2 = matchByIoU(trackedResidual, lowDets, this.config.lowMatchIouThreshold);
    for (const m of stage2.matches) {
      trackedResidual[m.trackIdx].update(lowDets[m.detIdx], this.config, nowMs);
    }
    for (const idx of stage2.unmatchedTrackIndices) {
      trackedResidual[idx].markLost();
    }

    // 5. Associazione tracce tentative <-> highDets rimaste
    const stage3 = matchByIoU(tentativePool, remainingHighDets, this.config.unconfirmedIouThreshold);
    for (const m of stage3.matches) {
      tentativePool[m.trackIdx].update(remainingHighDets[m.detIdx], this.config, nowMs);
    }

    const unmatchedTentative = stage3.unmatchedTrackIndices.map((idx) => tentativePool[idx]);
    const newCandidates = stage3.unmatchedDetIndices.map((idx) => remainingHighDets[idx]);

    // 6. Creazione nuove tracce da highDets non associate
    const created = [];
    for (const det of newCandidates) {
      if (det.score >= this.config.newTrackThreshold) {
        created.push(new Track(this.nextId++, det, this.config, nowMs));
      }
    }

    // 7. Rimozione tracce tentative mancate o lost oltre maxLostFrames
    const survivors = [];
    for (const t of this.tracks) {
      if (t.state === 'tentative' && unmatchedTentative.includes(t)) {
        continue;
      }
      if (t.state === 'lost' && t.timeSinceUpdate > this.config.maxLostFrames) {
        continue;
      }
      survivors.push(t);
    }

    this.tracks = survivors.concat(created);

    return this.getActiveTracks();
  }

  getActiveTracks() {
    return this.tracks.filter((t) => t.state === 'tracked' && t.timeSinceUpdate <= 2);
  }

  getAllTracks() {
    return [...this.tracks];
  }

  getTrackById(id) {
    return this.tracks.find((t) => t.id === id) || null;
  }
}
