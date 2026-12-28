/**
 * Lookiale v4.0.0 — OpenVocabularyEngine (Transformers.js: OWL-ViT + Depth Anything)
 * Lazy-loading on-demand per non impattare la latenza <= 500 ms del loop principale.
 * - OWL-ViT: ricerca zero-shot di oggetti personalizzati (es. "porta", "farmacia", "bottiglia")
 * - Depth Anything V2 Small: mappa di profondità relativa per fusione con SpatialAnalyzer
 */

import { CDN_URLS } from '../../config.js';

export class OpenVocabularyEngine {
  constructor() {
    this.transformers = null;
    this.owlPipeline = null;
    this.depthPipeline = null;
    this.lastDepth = null;
    this.busy = false;
  }

  async _loadLib(onStatus) {
    if (this.transformers) return this.transformers;
    onStatus?.('Caricamento Transformers.js...');
    this.transformers = await import(CDN_URLS.transformers);
    if (this.transformers.env) {
      this.transformers.env.allowLocalModels = false;
    }
    return this.transformers;
  }

  async findObjects(imageCanvas, candidateLabels = ['door', 'stairs', 'crosswalk'], threshold = 0.16, onStatus) {
    if (this.busy || !imageCanvas) return [];
    this.busy = true;
    try {
      const lib = await this._loadLib(onStatus);
      if (!this.owlPipeline) {
        onStatus?.('Caricamento OWL-ViT (prima esecuzione)...');
        this.owlPipeline = await lib.pipeline('zero-shot-object-detection', 'Xenova/owlvit-base-patch32');
      }
      const dataUrl = imageCanvas.toDataURL('image/jpeg', 0.8);
      const results = await this.owlPipeline(dataUrl, candidateLabels, { threshold });
      return (results || []).map((r) => ({
        bbox: [r.box.xmin, r.box.ymin, r.box.xmax, r.box.ymax],
        score: Number(r.score || 0),
        className: String(r.label || '').toLowerCase()
      }));
    } finally {
      this.busy = false;
    }
  }

  async estimateDepth(imageCanvas, onStatus) {
    if (this.busy || !imageCanvas) return this.lastDepth;
    this.busy = true;
    try {
      const lib = await this._loadLib(onStatus);
      if (!this.depthPipeline) {
        onStatus?.('Caricamento Depth Anything V2...');
        this.depthPipeline = await lib.pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small');
      }
      const dataUrl = imageCanvas.toDataURL('image/jpeg', 0.72);
      const out = await this.depthPipeline(dataUrl);
      const img = out?.depth;
      if (!img || !img.data) return this.lastDepth;

      const w = img.width;
      const h = img.height;
      const raw = img.data;
      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] < minV) minV = raw[i];
        if (raw[i] > maxV) maxV = raw[i];
      }
      const span = Math.max(1e-5, maxV - minV);
      const norm = new Float32Array(w * h);
      // Normalizzazione: 0 = vicino, 1 = lontano (inversione rispetto alla disparity standard)
      for (let i = 0; i < w * h; i++) {
        norm[i] = 1 - (raw[i] - minV) / span;
      }

      this.lastDepth = { map: norm, width: w, height: h, updatedAt: performance.now() };
      return this.lastDepth;
    } finally {
      this.busy = false;
    }
  }

  getLastDepth() {
    if (!this.lastDepth) return null;
    // Scade dopo 4 secondi se la scena cambia
    if (performance.now() - this.lastDepth.updatedAt > 4000) return null;
    return this.lastDepth;
  }
}
