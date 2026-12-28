/**
 * Lookiale v4.2.0 — CameraManager
 * Gestisce fotocamera posteriore (getUserMedia), acquisizione frame offscreen,
 * diagnostica compatibilità torcia, spegnimento LED pulito prima di track.stop(),
 * statistiche luminanza (media, centrale, periferica, sottoesposizione), movimento
 * e densità bordi su tutto il frame (non solo al centro).
 */

export class CameraManager {
  constructor(videoEl, config = {}) {
    this.videoEl = videoEl;
    this.config = {
      facingMode: 'environment',
      idealWidth: 640,
      idealHeight: 480,
      maxWidth: 1280,
      maxHeight: 720,
      mirrorPreview: false,
      ...config
    };
    this.stream = null;
    this.track = null;
    this.torchEnabled = false;
    this.demoMode = false;
    this.captureCanvas = document.createElement('canvas');
    this.captureCtx = this.captureCanvas.getContext('2d', { willReadFrequently: true });

    // Mini canvas 48x36 per luminanza (centro/periferia), motion diff e densità bordi globale
    this.probeCanvas = document.createElement('canvas');
    this.probeCanvas.width = 48;
    this.probeCanvas.height = 36;
    this.probeCtx = this.probeCanvas.getContext('2d', { willReadFrequently: true });
    this.prevLumaFrame = null;

    this.demoTick = 0;
  }

  async start() {
    this.demoMode = false;
    this.prevLumaFrame = null;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Fotocamera non supportata dal browser. Usa HTTPS o localhost.');
    }

    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: this.config.facingMode },
        width: { ideal: this.config.idealWidth, max: this.config.maxWidth },
        height: { ideal: this.config.idealHeight, max: this.config.maxHeight }
      }
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      if (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      } else {
        throw err;
      }
    }

    this.track = this.stream.getVideoTracks()[0] || null;
    this.videoEl.srcObject = this.stream;
    this.videoEl.playsInline = true;
    this.videoEl.muted = true;
    await this.videoEl.play();

    this.captureCanvas.width = this.videoEl.videoWidth || this.config.idealWidth;
    this.captureCanvas.height = this.videoEl.videoHeight || this.config.idealHeight;

    return this.getDimensions();
  }

  startDemoMode() {
    this.stop();
    this.demoMode = true;
    this.prevLumaFrame = null;
    this.captureCanvas.width = 640;
    this.captureCanvas.height = 480;
    this.demoTick = 0;
    return this.getDimensions();
  }

  async turnOffTorchBeforeStop() {
    if (!this.track || !this.torchEnabled) {
      this.torchEnabled = false;
      return;
    }
    try {
      await Promise.race([
        this.track.applyConstraints({ advanced: [{ torch: false }] }),
        new Promise((resolve) => setTimeout(resolve, 250))
      ]);
    } catch {
      // ignora se già disconnessa o non supportata
    } finally {
      this.torchEnabled = false;
    }
  }

  stop() {
    if (this.track && this.torchEnabled && typeof this.track.applyConstraints === 'function') {
      try {
        this.track.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
      } catch {
        // ignora
      }
    }
    this.torchEnabled = false;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
      this.track = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.demoMode = false;
    this.prevLumaFrame = null;
  }

  isActive() {
    if (this.demoMode) return true;
    return Boolean(this.stream && this.videoEl && this.videoEl.readyState >= 2);
  }

  getDimensions() {
    if (this.demoMode) return { width: 640, height: 480 };
    const w = this.videoEl?.videoWidth || 640;
    const h = this.videoEl?.videoHeight || 480;
    const k = Math.min(1, 640 / Math.max(w, h));
    return { width: Math.round(w * k), height: Math.round(h * k) };
  }

  /** Fotogramma a risoluzione piena, usato solo per leggere il testo. */
  captureOcrCanvas() {
    if (this.demoMode) return this.captureFrameCanvas();
    if (!this.isActive() || !this.videoEl.videoWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = this.videoEl.videoWidth;
    canvas.height = this.videoEl.videoHeight;
    canvas.getContext('2d').drawImage(this.videoEl, 0, 0);
    return canvas;
  }

  getTorchSupportInfo() {
    if (this.demoMode) {
      return { supported: false, reason: 'modalita_demo' };
    }
    if (!this.track) {
      return { supported: false, reason: 'track_non_attiva' };
    }
    if (typeof this.track.getCapabilities !== 'function') {
      return { supported: false, reason: 'capabilities_non_supportate' };
    }
    try {
      const caps = this.track.getCapabilities();
      if (caps && caps.torch) {
        return { supported: true, reason: 'ok' };
      }
      return { supported: false, reason: 'hardware_o_browser_senza_torch' };
    } catch {
      return { supported: false, reason: 'errore_lettura_capabilities' };
    }
  }

  hasTorchCapability() {
    return this.getTorchSupportInfo().supported;
  }

  async toggleTorch(forceState) {
    if (!this.hasTorchCapability()) return false;
    const next = typeof forceState === 'boolean' ? forceState : !this.torchEnabled;
    try {
      await this.track.applyConstraints({ advanced: [{ torch: next }] });
      this.torchEnabled = next;
      return this.torchEnabled;
    } catch {
      return this.torchEnabled;
    }
  }

  async switchCamera() {
    await this.turnOffTorchBeforeStop();
    this.config.facingMode = this.config.facingMode === 'environment' ? 'user' : 'environment';
    this.stop();
    return this.start();
  }

  /**
   * Analisi fotometrica leggera 48×36:
   * - luminanza media globale, centrale e periferica (utile per compensare riflesso flash)
   * - rapporto pixel sottoesposti (<40) e sovraesposti (>220)
   * - differenza di movimento tra frame
   * - densità bordi globale e centrale
   */
  analyzeFrameStats() {
    const src = this.captureCanvas;
    if (!src || src.width === 0 || src.height === 0) {
      return {
        luminance: 128,
        centerLuminance: 128,
        peripheralLuminance: 128,
        underexposedRatio: 0,
        overexposedRatio: 0,
        motion: 999,
        edgeDensity: 0,
        centerEdgeDensity: 0
      };
    }

    const pw = this.probeCanvas.width;
    const ph = this.probeCanvas.height;
    this.probeCtx.drawImage(src, 0, 0, pw, ph);
    const data = this.probeCtx.getImageData(0, 0, pw, ph).data;
    const count = pw * ph;
    const luma = new Float32Array(count);

    let sumLuma = 0;
    let sumCenter = 0;
    let centerCount = 0;
    let sumPeriph = 0;
    let periphCount = 0;
    let underexposed = 0;
    let overexposed = 0;
    let sumMotion = 0;

    const cx0 = Math.floor(pw * 0.28);
    const cx1 = Math.ceil(pw * 0.72);
    const cy0 = Math.floor(ph * 0.28);
    const cy1 = Math.ceil(ph * 0.72);

    for (let r = 0; r < ph; r += 1) {
      for (let c = 0; c < pw; c += 1) {
        const i = r * pw + c;
        const idx = i * 4;
        const y = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        luma[i] = y;
        sumLuma += y;
        if (y < 40) underexposed += 1;
        else if (y > 220) overexposed += 1;

        const isCenter = c >= cx0 && c < cx1 && r >= cy0 && r < cy1;
        const isOuterBand = c < Math.floor(pw * 0.18) || c >= Math.ceil(pw * 0.82) ||
          r < Math.floor(ph * 0.18) || r >= Math.ceil(ph * 0.82);

        if (isCenter) {
          sumCenter += y;
          centerCount += 1;
        }
        if (isOuterBand) {
          sumPeriph += y;
          periphCount += 1;
        }

        if (this.prevLumaFrame && this.prevLumaFrame.length === count) {
          sumMotion += Math.abs(y - this.prevLumaFrame[i]);
        }
      }
    }

    const motion = (this.prevLumaFrame && this.prevLumaFrame.length === count)
      ? sumMotion / count
      : 0;
    this.prevLumaFrame = luma;

    let edgeHitsAll = 0;
    let totalAll = 0;
    let edgeHitsCenter = 0;
    let totalCenter = 0;

    for (let r = 1; r < ph - 1; r += 1) {
      for (let c = 1; c < pw - 1; c += 1) {
        const cur = luma[r * pw + c];
        const gx = Math.abs(cur - luma[r * pw + (c - 1)]);
        const gy = Math.abs(cur - luma[(r - 1) * pw + c]);
        const hit = (gx + gy) > 26;
        if (hit) edgeHitsAll += 1;
        totalAll += 1;

        if (c >= cx0 && c < cx1 && r >= cy0 && r < cy1) {
          if (hit) edgeHitsCenter += 1;
          totalCenter += 1;
        }
      }
    }

    return {
      luminance: sumLuma / count,
      centerLuminance: centerCount > 0 ? sumCenter / centerCount : sumLuma / count,
      peripheralLuminance: periphCount > 0 ? sumPeriph / periphCount : sumLuma / count,
      underexposedRatio: underexposed / count,
      overexposedRatio: overexposed / count,
      motion,
      edgeDensity: totalAll > 0 ? edgeHitsAll / totalAll : 0,
      centerEdgeDensity: totalCenter > 0 ? edgeHitsCenter / totalCenter : 0
    };
  }

  /**
   * Acquisisce un nuovo frame reale e ne calcola le statistiche senza sporcare lo storico motion
   * (usato durante la verifica controllata della luce ambientale del probe torcia).
   */
  sampleFreshFrameStats() {
    const savedPrev = this.prevLumaFrame;
    this.captureFrameCanvas();
    const stats = this.analyzeFrameStats();
    this.prevLumaFrame = savedPrev;
    return stats;
  }

  captureFrameCanvas() {
    if (this.demoMode) {
      this.demoTick += 1;
      const ctx = this.captureCtx;
      const w = this.captureCanvas.width;
      const h = this.captureCanvas.height;

      // Scena urbana sintetica ad alto contrasto in palette Lookiale
      ctx.fillStyle = '#0D1526';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#18243E';
      ctx.fillRect(0, h * 0.56, w, h * 0.44);

      // Strisce pedonali sintetiche
      ctx.fillStyle = 'rgba(227, 232, 238, 0.28)';
      for (let i = 0; i < 5; i++) {
        ctx.fillRect(150 + i * 75, h * 0.72, 42, 85);
      }

      // Insegna testo simulata (per test visivo & OCR demo)
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(18, 66, 128, 36);
      ctx.fillStyle = '#0D1526';
      ctx.font = '700 18px sans-serif';
      ctx.fillText('FARMACIA', 32, 91);

      // Semaforo sintetico (ciclo rosso/verde)
      const isGreen = (Math.floor(this.demoTick / 32) % 2) === 1;
      ctx.fillStyle = '#111827';
      ctx.fillRect(465, 95, 42, 110);
      ctx.fillStyle = isGreen ? '#334155' : '#EA4335';
      ctx.beginPath();
      ctx.arc(486, 125, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isGreen ? '#22C55E' : '#334155';
      ctx.beginPath();
      ctx.arc(486, 175, 13, 0, Math.PI * 2);
      ctx.fill();

      // Bicicletta simulata
      ctx.fillStyle = '#334155';
      ctx.fillRect(60, 290, 85, 70);
      ctx.strokeStyle = '#E3E8EE';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(78, 342, 16, 0, Math.PI * 2);
      ctx.arc(127, 342, 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(78, 342);
      ctx.lineTo(104, 314);
      ctx.lineTo(127, 342);
      ctx.stroke();

      // Pedone simulato in avvicinamento
      const phase = (this.demoTick % 120) / 120;
      const pw = 45 + phase * 55;
      const ph = 115 + phase * 115;
      const px = 210 + Math.sin(phase * Math.PI * 2) * 35;
      const py = 285 - ph * 0.4;
      ctx.fillStyle = '#5EA2FF';
      ctx.fillRect(px, py + ph * 0.24, pw, ph * 0.76);
      ctx.fillStyle = '#E3E8EE';
      ctx.beginPath();
      ctx.arc(px + pw * 0.5, py + ph * 0.13, Math.min(pw, ph) * 0.24, 0, Math.PI * 2);
      ctx.fill();
      return this.captureCanvas;
    }

    if (!this.isActive()) return null;
    const { width, height } = this.getDimensions();
    if (!this.videoEl.videoWidth || !width || !height) return null;

    if (this.captureCanvas.width !== width || this.captureCanvas.height !== height) {
      this.captureCanvas.width = width;
      this.captureCanvas.height = height;
    }
    this.captureCtx.drawImage(this.videoEl, 0, 0, width, height);
    return this.captureCanvas;
  }

  cropRegion(bbox, padRatio = 0.05) {
    const source = this.captureCanvas;
    if (!source || source.width === 0 || source.height === 0) return null;
    const bw = bbox[2] - bbox[0];
    const bh = bbox[3] - bbox[1];
    const px = bw * padRatio;
    const py = bh * padRatio;
    const sx = Math.max(0, Math.floor(bbox[0] - px));
    const sy = Math.max(0, Math.floor(bbox[1] - py));
    const ex = Math.min(source.width, Math.ceil(bbox[2] + px));
    const ey = Math.min(source.height, Math.ceil(bbox[3] + py));
    const cw = Math.max(1, ex - sx);
    const ch = Math.max(1, ey - sy);

    const out = document.createElement('canvas');
    out.width = cw;
    out.height = ch;
    const octx = out.getContext('2d', { willReadFrequently: true });
    octx.drawImage(source, sx, sy, cw, ch, 0, 0, cw, ch);
    return out;
  }
}
