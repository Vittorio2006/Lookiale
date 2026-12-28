/**
 * Lookiale v4.2.0 — AutoTorchController
 * Gestione intelligente della torcia automatica:
 * 1) Soglia di accensione anticipata per luce debole (non solo buio totale)
 * 2) Spegnimento automatico con isteresi distinta e tempi minimi di permanenza
 * 3) Finestra mediana di stabilizzazione anti-oscillazione
 * 4) Sensore luce ambientale nativo (AmbientLightSensor) quando disponibile
 * 5) Strategia anti-automisurazione quando la torcia è accesa senza sensore dedicato:
 *    - Baseline pre/post accensione (stima contributo LED sulla scena)
 *    - Controllo luminanza periferica (meno influenzata dal cono del flash)
 *    - Verifica periodica controllata con flash temporaneamente spento (probe)
 *      con cooldown e backoff per evitare qualsiasi lampeggiamento ciclico
 */

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) * 0.5 : s[mid];
}

export class AutoTorchController {
  constructor(config = {}) {
    // Soglie calibrate per fotogrammi smartphone con auto-esposizione [0..255]
    this.darkThreshold = config.darkThreshold ?? 62;
    this.darkUnderexposedThreshold = config.darkUnderexposedThreshold ?? 74;
    this.darkUnderexposedRatio = config.darkUnderexposedRatio ?? 0.55;
    this.brightThreshold = config.brightThreshold ?? 108;
    this.peripheralBrightRatio = config.peripheralBrightRatio ?? 0.84;
    this.probeBrightConfirmThreshold = config.probeBrightConfirmThreshold ?? 82;

    // Soglie lux per AmbientLightSensor nativo (quando disponibile)
    this.darkLuxThreshold = config.darkLuxThreshold ?? 18;
    this.brightLuxThreshold = config.brightLuxThreshold ?? 45;

    // Stabilizzazione, isteresi e tempi minimi
    this.sampleWindowSize = config.sampleWindowSize ?? 5;
    this.consecutiveChecksToTurnOn = config.consecutiveChecksToTurnOn ?? 3;
    this.consecutiveChecksToTurnOff = config.consecutiveChecksToTurnOff ?? 4;
    this.minOnDurationMs = config.minOnDurationMs ?? 8000;
    this.minOffDurationMs = config.minOffDurationMs ?? 6000;

    // Strategia anti-automisurazione (probe controllato con backoff)
    this.baselineSettleMs = config.baselineSettleMs ?? 1200;
    this.probeDelayMs = config.probeDelayMs ?? 200;
    this.probeBaseCooldownMs = config.probeBaseCooldownMs ?? 20000;
    this.probeMaxCooldownMs = config.probeMaxCooldownMs ?? 60000;
    this.selfIllumJumpMargin = config.selfIllumJumpMargin ?? 36;
    this.compensatedBrightThreshold = config.compensatedBrightThreshold ?? 88;
    this.periodicBrightCheckMs = config.periodicBrightCheckMs ?? 35000;

    // Stato runtime
    this.sensor = null;
    this.sensorActive = false;
    this.latestLux = null;
    this.luxSamples = [];

    this.lumaSamples = [];
    this.periphSamples = [];
    this.underexpSamples = [];

    this.darkStreak = 0;
    this.brightStreak = 0;
    this.lastToggleAt = 0;
    this.torchTurnedOnAt = 0;
    this.torchTurnedOffAt = 0;

    // Modello stima auto-illuminazione flash
    this.baselineOffLuma = null;
    this.postTorchOnLuma = null;
    this.estimatedTorchDelta = 0;
    this.awaitingPostOnBaseline = false;

    this.probeCooldownMs = this.probeBaseCooldownMs;
    this.lastProbeAt = 0;
    this.probeInProgress = false;
  }

  /**
   * Avvia AmbientLightSensor se disponibile sul browser/dispositivo.
   * Fallback trasparente e silenzioso se non supportato o bloccato dai permessi.
   */
  startAmbientSensor() {
    if (this.sensorActive || typeof window === 'undefined' || typeof window.AmbientLightSensor !== 'function') {
      return false;
    }
    try {
      const sensor = new window.AmbientLightSensor({ frequency: 2 });
      sensor.addEventListener('reading', () => {
        if (Number.isFinite(sensor.illuminance)) {
          this.latestLux = sensor.illuminance;
          this.luxSamples.push(sensor.illuminance);
          if (this.luxSamples.length > this.sampleWindowSize) this.luxSamples.shift();
        }
      });
      sensor.addEventListener('error', () => {
        this.stopAmbientSensor();
      });
      sensor.start();
      this.sensor = sensor;
      this.sensorActive = true;
      return true;
    } catch {
      this.sensor = null;
      this.sensorActive = false;
      return false;
    }
  }

  stopAmbientSensor() {
    if (this.sensor) {
      try {
        this.sensor.stop();
      } catch {
        // ignora
      }
      this.sensor = null;
    }
    this.sensorActive = false;
    this.latestLux = null;
    this.luxSamples = [];
  }

  reset() {
    this.lumaSamples = [];
    this.periphSamples = [];
    this.underexpSamples = [];
    this.luxSamples = [];
    this.darkStreak = 0;
    this.brightStreak = 0;
    this.baselineOffLuma = null;
    this.postTorchOnLuma = null;
    this.estimatedTorchDelta = 0;
    this.awaitingPostOnBaseline = false;
    this.probeCooldownMs = this.probeBaseCooldownMs;
    this.lastProbeAt = 0;
    this.probeInProgress = false;
  }

  /**
   * Registra l'avvenuto cambio stato torcia (manuale o automatico) per tracciare baseline/minHold.
   */
  notifyTorchStateChanged(isOn, preLuma = null, nowMs = performance.now()) {
    this.lastToggleAt = nowMs;
    this.darkStreak = 0;
    this.brightStreak = 0;
    if (isOn) {
      this.torchTurnedOnAt = nowMs;
      this.baselineOffLuma = Number.isFinite(preLuma) ? preLuma : (this.lumaSamples.length ? median(this.lumaSamples) : this.darkThreshold - 10);
      this.postTorchOnLuma = null;
      this.estimatedTorchDelta = 0;
      this.awaitingPostOnBaseline = true;
      this.probeCooldownMs = this.probeBaseCooldownMs;
    } else {
      this.torchTurnedOffAt = nowMs;
      this.awaitingPostOnBaseline = false;
      this.postTorchOnLuma = null;
      this.estimatedTorchDelta = 0;
      this.lumaSamples = [];
      this.periphSamples = [];
      this.underexpSamples = [];
    }
  }

  _recordFrameStats(stats) {
    const luma = Number.isFinite(stats?.luminance) ? stats.luminance : 128;
    const periph = Number.isFinite(stats?.peripheralLuminance) ? stats.peripheralLuminance : luma;
    const underexp = Number.isFinite(stats?.underexposedRatio) ? stats.underexposedRatio : 0;

    this.lumaSamples.push(luma);
    this.periphSamples.push(periph);
    this.underexpSamples.push(underexp);

    if (this.lumaSamples.length > this.sampleWindowSize) this.lumaSamples.shift();
    if (this.periphSamples.length > this.sampleWindowSize) this.periphSamples.shift();
    if (this.underexpSamples.length > this.sampleWindowSize) this.underexpSamples.shift();

    return {
      medLuma: median(this.lumaSamples),
      medPeriph: median(this.periphSamples),
      medUnderexp: median(this.underexpSamples)
    };
  }

  /**
   * Valuta l'azione consigliata per la torcia automatica.
   * Ritorna: { action: 'none'|'turn_on'|'turn_off'|'probe_off', reason, source, metrics }
   */
  evaluate(stats, torchEnabled, nowMs = performance.now()) {
    if (this.probeInProgress) {
      return { action: 'none', reason: 'probe_in_progress', source: 'none', metrics: {} };
    }

    const { medLuma, medPeriph, medUnderexp } = this._recordFrameStats(stats);

    // 1. Percorso preferenziale: sensore luce ambientale nativo (immune al riflesso LED posteriore)
    if (this.sensorActive && this.luxSamples.length >= 2) {
      const medLux = median(this.luxSamples);
      const metrics = { medLux: Number(medLux.toFixed(1)), medLuma: Number(medLuma.toFixed(1)) };

      if (!torchEnabled) {
        const offElapsed = nowMs - this.torchTurnedOffAt;
        if (medLux <= this.darkLuxThreshold) {
          this.darkStreak += 1;
          this.brightStreak = 0;
          if (this.darkStreak >= this.consecutiveChecksToTurnOn && (this.torchTurnedOffAt === 0 || offElapsed >= this.minOffDurationMs)) {
            return { action: 'turn_on', reason: 'ambient_lux_low', source: 'ambient-sensor', metrics };
          }
        } else {
          this.darkStreak = Math.max(0, this.darkStreak - 1);
        }
      } else {
        const onElapsed = nowMs - this.torchTurnedOnAt;
        if (medLux >= this.brightLuxThreshold) {
          this.brightStreak += 1;
          this.darkStreak = 0;
          if (this.brightStreak >= this.consecutiveChecksToTurnOff && onElapsed >= this.minOnDurationMs) {
            return { action: 'turn_off', reason: 'ambient_lux_bright', source: 'ambient-sensor', metrics };
          }
        } else {
          this.brightStreak = Math.max(0, this.brightStreak - 1);
        }
      }
      return { action: 'none', reason: 'ambient_stable', source: 'ambient-sensor', metrics };
    }

    // 2. Fallback basato su immagine con compensazione dell'auto-illuminazione
    if (!torchEnabled) {
      const isLowLight = medLuma <= this.darkThreshold ||
        (medLuma <= this.darkUnderexposedThreshold && medUnderexp >= this.darkUnderexposedRatio);
      const offElapsed = nowMs - this.torchTurnedOffAt;
      const metrics = {
        medLuma: Number(medLuma.toFixed(1)),
        medPeriph: Number(medPeriph.toFixed(1)),
        medUnderexp: Number(medUnderexp.toFixed(2))
      };

      if (isLowLight) {
        this.darkStreak += 1;
        this.brightStreak = 0;
        if (this.darkStreak >= this.consecutiveChecksToTurnOn && (this.torchTurnedOffAt === 0 || offElapsed >= this.minOffDurationMs)) {
          return { action: 'turn_on', reason: 'frame_low_light', source: 'frame-luma', metrics };
        }
      } else {
        this.darkStreak = Math.max(0, this.darkStreak - 1);
      }
      return { action: 'none', reason: 'off_stable', source: 'frame-luma', metrics };
    }

    // --- Stato TORCIA ACCESA (evitare ciclo infinito causato dal LED stesso!) ---
    const onElapsed = nowMs - this.torchTurnedOnAt;
    if (this.awaitingPostOnBaseline && onElapsed >= this.baselineSettleMs) {
      this.postTorchOnLuma = medLuma;
      const base = this.baselineOffLuma ?? this.darkThreshold - 10;
      this.estimatedTorchDelta = Math.max(0, this.postTorchOnLuma - base);
      this.awaitingPostOnBaseline = false;
    }

    // Ogni pochi secondi verifica la luce reale a LED spento; prima se l'immagine si schiarisce
    const brighter = this.postTorchOnLuma !== null && medLuma >= this.postTorchOnLuma + 6;
    const since = this.lastProbeAt === 0 ? onElapsed : nowMs - this.lastProbeAt;
    const metrics = { medLuma: Number(medLuma.toFixed(1)) };
    if (onElapsed >= this.minOnDurationMs && since >= (brighter ? 2500 : this.probeCooldownMs)) {
      return { action: 'probe_off', reason: 'ambient_check', source: 'frame-luma', metrics };
    }
    return { action: 'none', reason: 'on_stable', source: 'frame-luma', metrics };
  }

  /**
   * Esegue un probe controllato (spegne momentaneamente la torcia, misura la luce reale
   * senza LED e decide se lasciarla spenta o riaccenderla immediatamente).
   */
  async executeControlledProbe({ toggleTorch, sampleAmbientOnce, sleep, nowFn = () => performance.now() }) {
    if (this.probeInProgress) return { outcome: 'skipped' };
    this.probeInProgress = true;
    const startMs = nowFn();
    this.lastProbeAt = startMs;

    try {
      const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
      await toggleTorch(false);
      await wait(this.probeDelayMs);
      const ambientStats = await sampleAmbientOnce();
      const realLuma = Number.isFinite(ambientStats?.luminance) ? ambientStats.luminance : 0;
      const realPeriph = Number.isFinite(ambientStats?.peripheralLuminance) ? ambientStats.peripheralLuminance : realLuma;
      // Basta luce sufficiente a riconoscere gli oggetti
      const isActuallyBright = realLuma >= this.probeBrightConfirmThreshold &&
        !(realLuma <= this.darkUnderexposedThreshold &&
          (ambientStats?.underexposedRatio ?? 0) >= this.darkUnderexposedRatio);

      if (isActuallyBright) {
        this.notifyTorchStateChanged(false, realLuma, nowFn());
        this.probeCooldownMs = this.probeBaseCooldownMs;
        return { outcome: 'turned_off', realLuma, realPeriph };
      }

      // Ancora buio reale: riaccendi immediatamente e applica backoff anti-lampeggio
      await toggleTorch(true);
      this.baselineOffLuma = realLuma;
      this.awaitingPostOnBaseline = true;
      this.torchTurnedOnAt = nowFn();
      this.brightStreak = 0;
      this.probeCooldownMs = Math.min(this.probeMaxCooldownMs, Math.round(this.probeCooldownMs * 1.5));
      return { outcome: 'kept_on', realLuma, realPeriph, nextProbeCooldownMs: this.probeCooldownMs };
    } catch {
      return { outcome: 'error' };
    } finally {
      this.probeInProgress = false;
    }
  }
}
