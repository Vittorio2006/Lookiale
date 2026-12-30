/**
 * Lookiale v4.2.0 — ObstacleDetectionEngine
 * Separa nettamente PROSSIMITÀ (NEAR / MID / FAR) da PERICOLOSITÀ REALE:
 * - Oggetti da tavolo o tenuti in mano (`laptop`, `book`, `cell phone`, `cup`, `bottle`, `tv`):
 *   NON generano mai allarmi di collisione nemmeno quando sono vicinissimi alla fotocamera!
 * - Arredo domestico (`chair`, `dining table`, `couch`, `bed`, ...):
 *   genera avviso solo se è nel NEAR FIELD, plausibilmente sul percorso di camminamento
 *   e persistente (evita falsi allarmi istantanei su mobili di passaggio o sullo sfondo).
 * - Veicoli (`car`, `truck`, `bus`, `motorcycle`, `bicycle`, `scooter`, `train`):
 *   se si avvicinano rapidamente vengono segnalati SUBITO anche se partono dal FAR FIELD!
 * - Nessuna distanza metrica dichiarata in metri senza sensori calibrati.
 */

import { PROXIMITY_ZONES } from './SpatialAnalyzer.js';

export const OBSTACLE_LEVELS = {
  INFO: 0,
  ATTENZIONE: 1,
  PERICOLO: 2,
  CRITICO: 3
};

export const LEVEL_LABELS = {
  0: 'SFONDO',
  1: 'VICINO',
  2: 'ATTENZIONE',
  3: 'CRITICO'
};

export class ObstacleDetectionEngine {
  constructor(config = {}) {
    this.minHitsForFurnitureAlert = config.minHitsForFurnitureAlert ?? 3;
  }

  /**
   * Valuta rischio reale [0..3], flag di sicurezza `isSafetyHazard`, `shouldAlertAuto` e frase vocale naturale.
   */
  evaluate(track, spatial, context = {}) {
    const prox = spatial.proximityZone;
    const cat = spatial.hazardCategory || 'furniture_obstacle';
    const hits = track.hits ?? 1;
    const inPath = spatial.inWalkPath;
    const isCentral = spatial.inCenterCorridor;
    const approaching = spatial.approaching;
    const fastApproach = spatial.fastApproach;
    const textOverlapsSurface = Boolean(context.textOverlaps);

    let level = OBSTACLE_LEVELS.INFO;
    let isSafetyHazard = false;
    let shouldAlertAuto = false;
    let reason = 'background_silent';

    if (cat === 'tabletop_or_handheld') {
      // Un portatile su un tavolo, una tazza o un libro tenuto vicino per leggerlo
      // NON devono generare allarmi "Stop!" né interrompere la lettura OCR!
      level = OBSTACLE_LEVELS.INFO;
      isSafetyHazard = false;
      shouldAlertAuto = false;
      reason = textOverlapsSurface ? 'reading_surface_silent' : 'non_hazard_tabletop';
    } else if (cat === 'vehicle') {
      // Regola di sicurezza: veicoli in avvicinamento NON vengono ignorati nemmeno nel FAR FIELD!
      if (fastApproach && (isCentral || prox !== PROXIMITY_ZONES.FAR)) {
        level = OBSTACLE_LEVELS.CRITICO;
        isSafetyHazard = true;
        shouldAlertAuto = true;
        reason = prox === PROXIMITY_ZONES.FAR ? 'far_vehicle_fast_approach' : 'vehicle_fast_approach';
      } else if (prox === PROXIMITY_ZONES.NEAR && (isCentral || approaching)) {
        level = OBSTACLE_LEVELS.CRITICO;
        isSafetyHazard = true;
        shouldAlertAuto = true;
        reason = 'vehicle_near';
      } else if (approaching && isCentral) {
        level = OBSTACLE_LEVELS.PERICOLO;
        isSafetyHazard = true;
        shouldAlertAuto = true;
        reason = 'vehicle_approaching';
      } else if (prox === PROXIMITY_ZONES.MID && isCentral) {
        level = OBSTACLE_LEVELS.ATTENZIONE;
        reason = 'vehicle_mid_monitored';
      } else {
        level = OBSTACLE_LEVELS.INFO;
        reason = 'vehicle_far_static';
      }
    } else if (cat === 'structural_hazard') {
      if (track.className === 'stairs' && prox === PROXIMITY_ZONES.NEAR && isCentral) {
        level = OBSTACLE_LEVELS.CRITICO;
        isSafetyHazard = true;
        shouldAlertAuto = true;
        reason = 'stairs_near';
      } else if (prox === PROXIMITY_ZONES.NEAR && inPath) {
        level = fastApproach ? OBSTACLE_LEVELS.CRITICO : OBSTACLE_LEVELS.PERICOLO;
        isSafetyHazard = fastApproach;
        shouldAlertAuto = hits >= 2;
        reason = 'structural_near_path';
      } else if (prox === PROXIMITY_ZONES.MID && isCentral && approaching) {
        level = OBSTACLE_LEVELS.ATTENZIONE;
        reason = 'structural_mid_approaching';
      }
    } else if (cat === 'person_or_animal') {
      if (prox === PROXIMITY_ZONES.NEAR && inPath && fastApproach) {
        level = OBSTACLE_LEVELS.CRITICO;
        isSafetyHazard = true;
        shouldAlertAuto = true;
        reason = 'person_collision_risk';
      } else if (prox === PROXIMITY_ZONES.NEAR && inPath) {
        level = OBSTACLE_LEVELS.PERICOLO;
        shouldAlertAuto = hits >= 2;
        reason = 'person_near_path';
      } else if (prox === PROXIMITY_ZONES.MID && isCentral && fastApproach) {
        level = OBSTACLE_LEVELS.PERICOLO;
        isSafetyHazard = true;
        shouldAlertAuto = true;
        reason = 'person_fast_approach';
      } else if (prox === PROXIMITY_ZONES.NEAR) {
        level = OBSTACLE_LEVELS.ATTENZIONE;
        reason = 'person_near_side';
      }
    } else if (cat === 'signal') {
      // Semafori e segnali sono gestiti specificamente da AlertManager (transizioni stato / prima rilevazione)
      level = prox === PROXIMITY_ZONES.NEAR ? OBSTACLE_LEVELS.ATTENZIONE : OBSTACLE_LEVELS.INFO;
      reason = 'signal_managed_separately';
    } else {
      // furniture_obstacle: sedie, tavoli, divani, valigie...
      // Silenzio assoluto in FAR e MID; avviso solo se NEAR sul percorso di camminamento e persistente!
      if (prox === PROXIMITY_ZONES.NEAR && inPath && hits >= this.minHitsForFurnitureAlert) {
        level = OBSTACLE_LEVELS.PERICOLO;
        shouldAlertAuto = true;
        reason = 'furniture_near_walk_path';
      } else if (prox === PROXIMITY_ZONES.NEAR && inPath) {
        level = OBSTACLE_LEVELS.ATTENZIONE;
        reason = 'furniture_near_pending_persistence';
      } else {
        level = OBSTACLE_LEVELS.INFO;
        reason = prox === PROXIMITY_ZONES.FAR ? 'furniture_far_silent' : 'furniture_not_blocking';
      }
    }

    const proxBonus = prox === PROXIMITY_ZONES.NEAR ? 180 : (prox === PROXIMITY_ZONES.MID ? 60 : 0);
    const hazardBonus = isSafetyHazard ? 400 : 0;
    const score = hazardBonus + (level + 1) * 120 * spatial.weight + proxBonus + spatial.proximityScore * 90 + (inPath ? 35 : 0);

    return {
      level,
      levelLabel: LEVEL_LABELS[level],
      isSafetyHazard,
      shouldAlertAuto,
      reason,
      priorityScore: Number(score.toFixed(1)),
      messageIt: this._buildPhrase(track, spatial, level, reason)
    };
  }

  _buildPhrase(track, spatial, level, reason) {
    const label = spatial.labelIt.charAt(0).toUpperCase() + spatial.labelIt.slice(1);
    // Solo persone, animali e veicoli si muovono: gli oggetti "si avvicinano" perché cammini tu
    const moves = /^(person|car|truck|bus|motorcycle|bicycle|train|dog|cat|horse|cow|sheep)$/.test(track.className);
    const coming = moves && (/fast_approach|collision/.test(reason) || (level >= OBSTACLE_LEVELS.PERICOLO && spatial.approaching));
    const near = spatial.proximityZone === PROXIMITY_ZONES.NEAR && !coming;
    const phrase = near ? `${label} vicino a te, ${spatial.zone}` : `${label}${coming ? ' in arrivo' : ''} ${spatial.zone}`;
    if (level === OBSTACLE_LEVELS.CRITICO) return `Stop! ${phrase}`;
    return coming ? `Attenzione, ${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}` : phrase;
  }
}
