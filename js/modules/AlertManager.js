import { decide } from './Director.js';
/**
 * Lookiale v4.2.0 — AlertManager centralizzato
 * Unico arbitro per TUTTE le comunicazioni vocali, earcon e aptiche:
 * - Object Detection (concentrata sul NEAR FIELD e sui pericoli reali)
 * - OCR / Text Detection (lettura diretta e immediata, senza chiedere il permesso)
 * - Semafori e Segnali stradali
 * - Pointing e richieste vocali utente
 *
 * Filosofia di comunicazione:
 * - FAR FIELD: silenzio assoluto di default (eccezione: veicolo/ostacolo in rapido avvicinamento, semaforo rosso)
 * - MID FIELD: silenzio per oggetti statici/domestici (eccezione: avvicinamento rapido, transizioni semaforo, segnali)
 * - NEAR FIELD: annuncia solo elementi rilevanti che interferiscono col camminamento (mai laptop/libri/tazze/TV)
 * - Anti-ripetizione forte: cooldown lunghi sugli ostacoli statici già annunciati
 * - Sicurezza prioritaria: i pericoli CRITICI (livello 3) non vengono mai soppressi
 */

import { DEFAULT_CONFIG } from '../../config.js';
import { PROXIMITY_ZONES } from './SpatialAnalyzer.js';

export class AlertManager {
  constructor(speechManager, config = {}) {
    this.speech = speechManager;
    this.spatialAudioEnabled = config.spatialAudio ?? true;
    this.hapticsEnabled = config.haptics ?? true;
    this.urgencyCooldownMs = config.urgencyCooldownMs ?? {
      0: 60000,
      1: 35000,
      2: 14000,
      3: 1800
    };
    this.maxNonCriticalPerWindow = config.maxNonCriticalPerWindow ?? DEFAULT_CONFIG.communication.maxNonCriticalPerWindow;
    this.nonCriticalWindowMs = config.nonCriticalWindowMs ?? DEFAULT_CONFIG.communication.nonCriticalWindowMs;
    this.furnitureRepeatCooldownMs = config.furnitureRepeatCooldownMs ?? DEFAULT_CONFIG.communication.furnitureRepeatCooldownMs;

    this.audioCtx = null;
    this.lastEarconAt = 0;
    this.lastAlertMessage = '';
    this.nonCriticalHistory = [];
    this.semanticDedupMap = new Map();
    this.pendingPrompt = null;
    // Avvisi (voce, suoni, vibrazione) solo dopo "iniziamo con la visione artificiale"
    this.visionMode = false;
    this.verbosity = 'normale';
    this.isQuiet = () => false;
    this.context = () => ({});
    this.isReading = () => false;
  }

  unlockAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    if (!this.audioCtx) {
      this.audioCtx = new Ctx();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx.state === 'running';
  }

  needsAudioUnlock() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    return !this.audioCtx || this.audioCtx.state === 'suspended';
  }

  getLastAlert() {
    return this.lastAlertMessage || this.speech.getLastSpoken() || '';
  }

  setPendingPrompt(prompt) {
    this.pendingPrompt = prompt ? { ...prompt, createdAt: performance.now() } : null;
  }

  consumePendingPrompt(nowMs = performance.now()) {
    if (!this.pendingPrompt) return null;
    const ttl = this.pendingPrompt.ttlMs ?? 12000;
    if (nowMs - this.pendingPrompt.createdAt > ttl) {
      this.pendingPrompt = null;
      return null;
    }
    const p = this.pendingPrompt;
    this.pendingPrompt = null;
    return p;
  }

  hasActivePrompt(nowMs = performance.now()) {
    if (!this.pendingPrompt) return false;
    const ttl = this.pendingPrompt.ttlMs ?? 12000;
    if (nowMs - this.pendingPrompt.createdAt > ttl) {
      this.pendingPrompt = null;
      return false;
    }
    return true;
  }

  _canEmitNonCritical(nowMs) {
    this.nonCriticalHistory = this.nonCriticalHistory.filter((t) => nowMs - t < this.nonCriticalWindowMs);
    return this.nonCriticalHistory.length < this.maxNonCriticalPerWindow;
  }

  _recordSemanticKey(key, nowMs) {
    if (!key) return;
    this.semanticDedupMap.set(key, nowMs);
    if (this.semanticDedupMap.size > 50) {
      for (const [k, t] of this.semanticDedupMap.entries()) {
        if (nowMs - t > 45000) this.semanticDedupMap.delete(k);
      }
    }
  }

  _isSemanticDuplicate(key, cooldownMs = 18000, nowMs = performance.now()) {
    if (!key) return false;
    const prev = this.semanticDedupMap.get(key);
    return Boolean(prev && nowMs - prev < cooldownMs);
  }

  /**
   * Valuta se annunciare un oggetto tracciato secondo le regole NEAR / MID / FAR e sicurezza.
   * Restituisce true solo se è stato emesso un annuncio.
   */
  processTrackAlert(track, spatial, obstacle, nowMs = performance.now()) {
    const state = track.speechState;
    const isCritical = obstacle.level >= 3 || Boolean(obstacle.isSafetyHazard);
    if (!this.visionMode) return false;
    const vehicle = /^(car|truck|bus|motorcycle|bicycle|train)$/.test(track.className);
    const light = track.metadata?.trafficLight?.state;
    const kind = isCritical && spatial.hazardCategory !== 'furniture_obstacle' && (vehicle || obstacle.level >= 3)
      ? 'danger' : (light && light !== 'unknown' ? 'light' : 'object');
    const action = decide(kind, {
      ...this.context(),
      central: Math.abs(spatial.stereoPan || 0) < 0.35,
      near: spatial.proximityZone === PROXIMITY_ZONES.NEAR
    });
    if (action === 'drop') return false;
    if (kind === 'danger' && this.speech.muted) this.beep(6, spatial.stereoPan, true);
    if (action === 'stop') { this.beep(6, spatial.stereoPan, true); return false; }
    if (action === 'beep') {
      if (nowMs - (state.beepAt ?? -1e9) > 4000) {
        state.beepAt = nowMs;
        this.beep(2, spatial.stereoPan);
        this.triggerHaptic(1);
      }
      return false;
    }

    // 1. Transizione immediata stato semaforo (es. rosso -> verde)
    const tl = track.metadata?.trafficLight;
    const tlChanged = Boolean(
      tl && tl.state && tl.state !== 'unknown' &&
      state.lastTrafficState !== tl.state
    );
    if (tlChanged) {
      const prev = state.lastTrafficState;
      state.lastTrafficState = tl.state;
      const phrase = prev && prev !== 'unknown'
        ? `${tl.labelIt} ora ${spatial.zone}`
        : `${tl.labelIt} ${spatial.zone}`;
      const priority = tl.state === 'red' ? 3 : 2;
      const spoke = this.speech.speak(phrase, { priority, interrupt: tl.state === 'red', force: true });
      if (spoke || this.speech.muted) {
        this.playSpatialEarcon(spatial.stereoPan, priority, nowMs);
        this.triggerHaptic(priority);
        state.lastSpokenAt = nowMs;
        state.lastZone = spatial.zone;
        state.lastProximityZone = spatial.proximityZone;
        state.lastUrgency = Math.max(state.lastUrgency, priority);
        state.announcedOnce = true;
        this.lastAlertMessage = phrase;
        this._recordSemanticKey(`tl:${tl.state}:${spatial.zone}`, nowMs);
      }
      return true;
    }

    // 2. Segnale stradale rilevato per la prima volta (solo se non troppo lontano o rilevante)
    const rs = track.metadata?.roadSign;
    if (rs && rs.type && rs.type !== 'unknown' && !state.roadSignAnnounced && spatial.proximityZone !== PROXIMITY_ZONES.FAR) {
      state.roadSignAnnounced = true;
      const semKey = `sign:${rs.type}`;
      if (this._isSemanticDuplicate(semKey, 28000, nowMs)) return false;
      const phrase = `${rs.labelIt} ${spatial.zone}`;
      const spoke = this.speech.speak(phrase, { priority: 2, interrupt: false });
      if (spoke || this.speech.muted) {
        this.playSpatialEarcon(spatial.stereoPan, 2, nowMs);
        this.triggerHaptic(1);
        state.lastSpokenAt = nowMs;
        state.lastZone = spatial.zone;
        state.lastProximityZone = spatial.proximityZone;
        state.lastUrgency = Math.max(state.lastUrgency, 2);
        state.announcedOnce = true;
        this.lastAlertMessage = phrase;
        this._recordSemanticKey(semKey, nowMs);
      }
      return true;
    }

    // 3. Rispetta decisione selettiva di ObstacleDetectionEngine (tabletop/FAR/MID statici => SILENZIO)
    if (!obstacle.shouldAlertAuto && !isCritical) {
      return false;
    }

    const isFurniture = spatial.hazardCategory === 'furniture_obstacle';
    const cooldown = isCritical
      ? (this.urgencyCooldownMs[3] ?? 1800)
      : (isFurniture ? this.furnitureRepeatCooldownMs : (this.urgencyCooldownMs[obstacle.level] ?? 14000));

    const zoneChanged = state.lastZone !== null && state.lastZone !== spatial.zone;
    const proxEscalated = state.lastProximityZone !== null &&
      state.lastProximityZone !== PROXIMITY_ZONES.NEAR &&
      spatial.proximityZone === PROXIMITY_ZONES.NEAR;
    const urgencyEscalated = obstacle.level > state.lastUrgency;
    const cooldownExpired = nowMs - state.lastSpokenAt >= cooldown;

    // 4. Anti-ripetizione forte e limite frequenza per comunicazioni non critiche
    if (!isCritical) {
      if (state.announcedOnce && !urgencyEscalated && !proxEscalated && !zoneChanged && !cooldownExpired) {
        return false;
      }
      const semKey = `obj:${track.className}:${spatial.proximityZone}:${spatial.zone}`;
      if (state.announcedOnce && !urgencyEscalated && !proxEscalated && this._isSemanticDuplicate(semKey, cooldown, nowMs)) {
        return false;
      }
      if (!this._canEmitNonCritical(nowMs)) {
        return false;
      }
    } else if (state.announcedOnce && !urgencyEscalated && !cooldownExpired) {
      return false;
    }

    const spokenText = obstacle.messageIt;
    const priority = isCritical ? 3 : obstacle.level;
    // Di norma parla subito. Il bip è un aiuto in più: se sta già parlando, o in modalità essenziale
    const silent = this.verbosity === 'essenziale' && !isCritical;
    if (!isCritical && spatial.proximityZone === PROXIMITY_ZONES.NEAR && (silent || this.speech.isSpeaking?.())) {
      this.beep(2, spatial.stereoPan);
    }
    const spoke = silent || this.speech.speak(spokenText, {
      priority,
      interrupt: isCritical,
      ttl: isCritical ? 0 : 3000
    });

    if (spoke || this.speech.muted || isCritical) {
      if (isCritical) this.playSpatialEarcon(spatial.stereoPan, priority, nowMs);
      this.triggerHaptic(priority);
      state.lastSpokenAt = nowMs;
      state.lastZone = spatial.zone;
      state.lastProximityZone = spatial.proximityZone;
      state.lastUrgency = priority;
      state.announcedOnce = true;
      this.lastAlertMessage = spokenText;
      if (!isCritical) {
        this.nonCriticalHistory.push(nowMs);
      }
      this._recordSemanticKey(`obj:${track.className}:${spatial.proximityZone}:${spatial.zone}`, nowMs);
      return true;
    }
    return false;
  }

  playSpatialEarcon(pan = 0, level = 1, nowMs = performance.now()) {
    if (!this.spatialAudioEnabled || !this.audioCtx || this.audioCtx.state !== 'running' || level < 1) return;
    const minGap = level >= 3 ? 280 : 650;
    if (nowMs - this.lastEarconAt < minGap) return;
    this.lastEarconAt = nowMs;

    const now = this.audioCtx.currentTime;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    const freqMap = { 1: 440, 2: 640, 3: 880 };
    const durMap = { 1: 0.08, 2: 0.14, 3: 0.22 };

    osc.type = level >= 3 ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(freqMap[level] || 520, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(level >= 3 ? 0.18 : 0.09, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + (durMap[level] || 0.12));

    if (typeof this.audioCtx.createStereoPanner === 'function') {
      const panner = this.audioCtx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), now);
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(this.audioCtx.destination);
    } else {
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
    }

    osc.start(now);
    osc.stop(now + (durMap[level] || 0.12) + 0.02);
  }

  playCue(type = 'ready') {
    if (!this.spatialAudioEnabled || !this.audioCtx || this.audioCtx.state !== 'running') return;
    const now = this.audioCtx.currentTime;
    const presets = {
      ready: [523.25, 659.25],
      listen: [587.33, 783.99],
      ocr: [659.25, 880],
      torch: [440, 587.33],
      stop: [440, 329.63]
    };
    const notes = presets[type] || presets.ready;
    notes.forEach((freq, idx) => {
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      const t = now + idx * 0.075;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.06, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.1);
    });
  }

  triggerHaptic(level = 1) {
    if (!this.visionMode || !this.hapticsEnabled) return;
    if (typeof navigator.vibrate !== 'function') { this._buzz(level); return; }
    if (level === 3) navigator.vibrate([120, 60, 120, 60, 180]);
    else if (level === 2) navigator.vibrate([90, 60, 90]);
    else if (level === 1) navigator.vibrate(45);
  }

  beep(count, pan = 0, stop = false) {
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    // Mai sovrapposti; il segnale di stop ha la precedenza
    if (now - (stop ? this.stopAt ?? -9 : this.signalAt ?? -9) < (stop ? 0.9 : 1.2)) return;
    this.signalAt = now;
    if (stop) this.stopAt = now;
    for (let i = 0; i < count; i += 1) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const stereo = ctx.createStereoPanner?.();
      osc.frequency.value = stop ? 1100 : 660;
      gain.gain.value = 0.25;
      osc.connect(gain);
      if (stereo) { stereo.pan.value = Math.max(-1, Math.min(1, pan || 0)); gain.connect(stereo).connect(ctx.destination); }
      else gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * (stop ? 0.11 : 0.35));
      osc.stop(ctx.currentTime + i * (stop ? 0.11 : 0.35) + 0.09);
    }
  }

  _buzz(level) {
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running' || ctx.currentTime - (this.signalAt ?? -9) < 1) return;
    for (let i = 0; i < level; i += 1) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 150;
      gain.gain.value = 0.18;
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.16);
      osc.stop(ctx.currentTime + i * 0.16 + 0.09);
    }
  }

  notifyCustom(message, level = 1, interrupt = false, { semanticKey = null, dedupMs = 0 } = {}) {
    if (this.isReading()) {
      if (arguments[1] >= 3) this.beep(6, 0, true);
      return false;
    }
    const nowMs = performance.now();
    if (semanticKey && dedupMs > 0 && this._isSemanticDuplicate(semanticKey, dedupMs, nowMs)) {
      return false;
    }
    this.lastAlertMessage = message;
    if (semanticKey) this._recordSemanticKey(semanticKey, nowMs);
    this.speech.speak(message, { priority: level, interrupt: interrupt || level >= 2, force: true });
    if (level >= 1) this.triggerHaptic(level);
    return true;
  }

  reset() {
    this.pendingPrompt = null;
    this.nonCriticalHistory = [];
    this.semanticDedupMap.clear();
    this.lastAlertMessage = '';
  }
}
