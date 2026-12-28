/**
 * Lookiale v4.2.0 — UIController (Zero-UI Full-Screen Edition)
 * Design minimale invariato: solo overlay canvas discreto, indicatore luminoso passivo,
 * sottotitolo effimero, schermata iniziale con logo ufficiale e pulsante power in index.html.
 * Le etichette mostrano la categoria qualitativa (NEAR / MID / FAR), mai metri non calibrati.
 */

import { BRAND_COLORS } from '../../config.js';

const LEVEL_COLOR = {
  0: BRAND_COLORS.routeBlueLight,
  1: BRAND_COLORS.cautionAmber,
  2: BRAND_COLORS.dangerOrange,
  3: BRAND_COLORS.pinRed
};

export class UIController {
  constructor(mapper) {
    this.mapper = mapper;
    this.stage = document.getElementById('appStage');
    this.canvas = document.getElementById('overlayCanvas');
    this.ctx = this.canvas?.getContext('2d') || null;
    this.liveRegion = document.getElementById('ariaLiveRegion');
    this.pulseEl = document.getElementById('brandPulse');
    this.captionEl = document.getElementById('captionWhisper');
    this.bootOverlay = document.getElementById('bootOverlay');
    this.bootHint = document.getElementById('bootHint');
    this.visualOverlay = true;
    this.captionTimer = null;
  }

  resizeOverlay() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  setPulseState(state) {
    if (this.pulseEl) {
      this.pulseEl.dataset.state = state;
    }
  }

  setBootState(phase, message = '') {
    if (!this.bootOverlay) return;
    this.bootOverlay.dataset.phase = phase;
    if (message && this.bootHint) {
      this.bootHint.textContent = message;
    }
    if (phase === 'ready') {
      this.bootOverlay.classList.add('is-hidden');
      this.bootOverlay.setAttribute('aria-hidden', 'true');
    } else {
      this.bootOverlay.classList.remove('is-hidden');
      this.bootOverlay.setAttribute('aria-hidden', 'false');
    }
  }

  setTranscript(text, priority = 0) {
    if (this.liveRegion) {
      this.liveRegion.textContent = text;
    }
    if (this.captionEl) {
      this.captionEl.textContent = text;
      this.captionEl.dataset.level = String(priority);
      this.captionEl.dataset.visible = 'true';
      clearTimeout(this.captionTimer);
      const duration = Math.max(2600, Math.min(8500, text.length * 75));
      this.captionTimer = setTimeout(() => {
        if (this.captionEl) this.captionEl.dataset.visible = 'false';
      }, duration);
    }
  }

  _drawCornerBrackets(x, y, w, h, color, lineWidth) {
    const corner = Math.min(18, Math.max(8, Math.min(w, h) * 0.22));
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    // Top-left
    ctx.moveTo(x, y + corner);
    ctx.lineTo(x, y);
    ctx.lineTo(x + corner, y);
    // Top-right
    ctx.moveTo(x + w - corner, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + corner);
    // Bottom-right
    ctx.moveTo(x + w, y + h - corner);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w - corner, y + h);
    // Bottom-left
    ctx.moveTo(x + corner, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + h - corner);
    ctx.stroke();
  }

  renderOverlay(evaluations = [], pointer = null, pointedTrackId = null, backgroundFrame = null, customMatches = []) {
    if (!this.ctx || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    this.ctx.clearRect(0, 0, rect.width, rect.height);

    // Modalità Demo: disegna la scena sintetica full-screen con mapping cover
    if (backgroundFrame) {
      const { scale, offsetX, offsetY } = this.mapper.getTransform();
      this.ctx.drawImage(
        backgroundFrame,
        offsetX,
        offsetY,
        this.mapper.videoW * scale,
        this.mapper.videoH * scale
      );
    }

    if (!this.visualOverlay) return;

    for (const ev of evaluations) {
      const { track, spatial, obstacle } = ev;
      const box = this.mapper.videoToViewBox(track.bbox);
      const x = box[0];
      const y = box[1];
      const w = Math.max(4, box[2] - box[0]);
      const h = Math.max(4, box[3] - box[1]);
      const isPointed = pointedTrackId !== null && track.id === pointedTrackId;
      const color = isPointed ? BRAND_COLORS.white : (LEVEL_COLOR[obstacle.level] || BRAND_COLORS.routeBlueLight);

      // Opacità più leggera per oggetti FAR sullo sfondo per dare risalto visivo al NEAR FIELD
      const alpha = (obstacle.level >= 2 || isPointed || spatial.proximityZone === 'NEAR')
        ? 1.0
        : (spatial.proximityZone === 'MID' ? 0.68 : 0.36);
      this.ctx.save();
      this.ctx.globalAlpha = alpha;

      // Scia Kalman discreta
      if (track.trail?.length > 2) {
        this.ctx.beginPath();
        track.trail.forEach((pt, idx) => {
          const vp = this.mapper.videoToViewPoint(pt.x, pt.y);
          if (idx === 0) this.ctx.moveTo(vp.x, vp.y);
          else this.ctx.lineTo(vp.x, vp.y);
        });
        this.ctx.strokeStyle = color;
        this.ctx.globalAlpha = alpha * 0.38;
        this.ctx.lineWidth = 2;
        this.ctx.stroke();
        this.ctx.globalAlpha = alpha;
      }

      this._drawCornerBrackets(x, y, w, h, color, obstacle.level >= 2 || isPointed ? 3.5 : 2.2);

      // Pill compatto (label + stato semaforo/segnale + fascia NEAR/MID/FAR)
      const tlState = track.metadata?.trafficLight?.state;
      const rsState = track.metadata?.roadSign?.type;
      let extra = '';
      if (tlState && tlState !== 'unknown') {
        extra = tlState === 'red' ? ' · ROSSO' : (tlState === 'green' ? ' · VERDE' : ' · GIALLO');
      } else if (rsState && rsState !== 'unknown') {
        extra = ` · ${track.metadata.roadSign.labelIt}`;
      }
      const label = `${spatial.labelIt}${extra} · ${spatial.proximityZone}`;

      this.ctx.font = '700 13px "Atkinson Hyperlegible", "Plus Jakarta Sans", sans-serif';
      const tw = this.ctx.measureText(label).width + 16;
      const ly = Math.max(10, y - 28);
      this.ctx.fillStyle = 'rgba(13, 21, 38, 0.78)';
      this.ctx.beginPath();
      if (typeof this.ctx.roundRect === 'function') {
        this.ctx.roundRect(x, ly, tw, 24, 6);
      } else {
        this.ctx.rect(x, ly, tw, 24);
      }
      this.ctx.fill();
      this.ctx.fillStyle = BRAND_COLORS.white;
      this.ctx.fillText(label, x + 8, ly + 16);
      this.ctx.restore();
    }

    // Raggio di puntamento Pointing & Explore
    if (pointer) {
      const origin = this.mapper.videoToViewPoint(pointer.origin.x, pointer.origin.y);
      const target = this.mapper.videoToViewPoint(pointer.target.x, pointer.target.y);
      this.ctx.strokeStyle = BRAND_COLORS.routeBlueLight;
      this.ctx.lineWidth = 3;
      this.ctx.setLineDash([6, 6]);
      this.ctx.beginPath();
      this.ctx.moveTo(origin.x, origin.y);
      this.ctx.lineTo(target.x, target.y);
      this.ctx.stroke();
      this.ctx.setLineDash([]);

      this.ctx.fillStyle = BRAND_COLORS.pinRed;
      this.ctx.beginPath();
      this.ctx.arc(target.x, target.y, 9, 0, Math.PI * 2);
      this.ctx.fill();
    }

    // Highlight ricerca vocale OWL-ViT
    for (const match of customMatches || []) {
      const box = this.mapper.videoToViewBox(match.bbox);
      const x = box[0];
      const y = box[1];
      const w = Math.max(4, box[2] - box[0]);
      const h = Math.max(4, box[3] - box[1]);
      this.ctx.save();
      this.ctx.strokeStyle = BRAND_COLORS.routeBlueLight;
      this.ctx.lineWidth = 3;
      this.ctx.setLineDash([8, 5]);
      this.ctx.strokeRect(x, y, w, h);
      this.ctx.setLineDash([]);
      const lbl = `${match.displayLabel || match.className} (${Math.round(match.score * 100)}%)`;
      this.ctx.font = '700 13px "Atkinson Hyperlegible", "Plus Jakarta Sans", sans-serif';
      const tw = this.ctx.measureText(lbl).width + 16;
      const ly = Math.max(10, y - 28);
      this.ctx.fillStyle = BRAND_COLORS.routeBlue;
      this.ctx.fillRect(x, ly, tw, 24);
      this.ctx.fillStyle = BRAND_COLORS.white;
      this.ctx.fillText(lbl, x + 8, ly + 16);
      this.ctx.restore();
    }
  }
}
