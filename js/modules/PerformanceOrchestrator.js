/**
 * Lookiale v4.0.0 — PerformanceOrchestrator
 * Gestisce budget temporale (target <= 500 ms), monitora FPS e latenza EMA,
 * stato batteria e scheduling adattivo di tutti i moduli autonomi.
 */

export class PerformanceOrchestrator {
  constructor(config = {}) {
    this.targetLatencyMs = config.targetLatencyMs ?? 500;
    this.baseDetectIntervalMs = config.baseDetectIntervalMs ?? 120;
    this.minDetectIntervalMs = config.minDetectIntervalMs ?? 80;
    this.maxDetectIntervalMs = config.maxDetectIntervalMs ?? 420;
    this.batterySaveThreshold = config.batterySaveThreshold ?? 0.25;

    this.currentIntervalMs = this.baseDetectIntervalMs;
    this.emaLatencyMs = 0;
    this.fps = 0;
    this.lastRunAt = 0;
    this.lastTrafficAt = 0;
    this.lastSignAt = 0;
    this.lastPointingAt = 0;
    this.lastDepthAt = 0;
    this.lastAutoOcrAt = 0;
    this.lastAutoTorchAt = 0;
    this.lastAutoSceneAt = 0;
    this.batteryLevel = 1.0;
    this.powerSaveActive = false;

    this._initBatteryMonitor();
  }

  async _initBatteryMonitor() {
    if (typeof navigator.getBattery !== 'function') return;
    try {
      const battery = await navigator.getBattery();
      const update = () => {
        this.batteryLevel = battery.level;
        this.powerSaveActive = !battery.charging && battery.level <= this.batterySaveThreshold;
      };
      update();
      battery.addEventListener('levelchange', update);
      battery.addEventListener('chargingchange', update);
    } catch {
      // Silenzioso se bloccato dal browser
    }
  }

  shouldRunDetection(nowMs) {
    const interval = this.powerSaveActive
      ? Math.max(this.currentIntervalMs, 260)
      : this.currentIntervalMs;
    if (nowMs - this.lastRunAt >= interval) {
      this.lastRunAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunTrafficLight(nowMs, baseMs = 300) {
    if (nowMs - this.lastTrafficAt >= (this.powerSaveActive ? baseMs * 2 : baseMs)) {
      this.lastTrafficAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunRoadSign(nowMs, baseMs = 520) {
    if (nowMs - this.lastSignAt >= (this.powerSaveActive ? baseMs * 2 : baseMs)) {
      this.lastSignAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunPointing(nowMs, baseMs = 260) {
    if (this.powerSaveActive) return false;
    if (nowMs - this.lastPointingAt >= baseMs) {
      this.lastPointingAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunDepth(nowMs, baseMs = 2200) {
    if (this.powerSaveActive) return false;
    if (nowMs - this.lastDepthAt >= baseMs) {
      this.lastDepthAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunAutoOcr(nowMs, baseMs = 3800) {
    const effective = this.powerSaveActive ? baseMs * 2.2 : baseMs;
    if (nowMs - this.lastAutoOcrAt >= effective) {
      this.lastAutoOcrAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunAutoTorch(nowMs, baseMs = 1500) {
    if (nowMs - this.lastAutoTorchAt >= baseMs) {
      this.lastAutoTorchAt = nowMs;
      return true;
    }
    return false;
  }

  shouldRunAutoScene(nowMs, baseMs = 22000) {
    const effective = this.powerSaveActive ? baseMs * 1.5 : baseMs;
    if (nowMs - this.lastAutoSceneAt >= effective) {
      this.lastAutoSceneAt = nowMs;
      return true;
    }
    return false;
  }

  markAutoSceneNow(nowMs = performance.now()) {
    this.lastAutoSceneAt = nowMs;
  }

  recordLatency(durationMs) {
    this.emaLatencyMs = this.emaLatencyMs === 0
      ? durationMs
      : this.emaLatencyMs * 0.78 + durationMs * 0.22;

    if (this.emaLatencyMs > this.targetLatencyMs * 0.75) {
      this.currentIntervalMs = Math.min(this.maxDetectIntervalMs, this.currentIntervalMs + 25);
    } else if (this.emaLatencyMs < this.targetLatencyMs * 0.35) {
      this.currentIntervalMs = Math.max(this.minDetectIntervalMs, this.currentIntervalMs - 10);
    }

    const effectivePeriod = Math.max(this.currentIntervalMs, durationMs);
    this.fps = Math.round(1000 / Math.max(1, effectivePeriod));
  }

  getTelemetry() {
    return {
      fps: this.fps,
      latencyMs: Math.round(this.emaLatencyMs),
      intervalMs: Math.round(this.currentIntervalMs),
      powerSave: this.powerSaveActive,
      batteryPct: Math.round(this.batteryLevel * 100)
    };
  }
}
