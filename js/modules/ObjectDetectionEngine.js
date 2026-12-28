/**
 * Lookiale v4.0.0 — ObjectDetectionEngine
 * Integrazione TensorFlow.js + COCO-SSD con caricamento dinamico via CDN,
 * warm-up automatico, selezione backend (webgl/cpu) e supporto demo desktop.
 */

import { CDN_URLS } from '../../config.js';

const pendingScripts = new Map();

function loadScriptOnce(url) {
  if (pendingScripts.has(url)) {
    return pendingScripts.get(url);
  }
  const existing = document.querySelector(`script[src="${url}"]`);
  if (existing && existing.dataset.loaded === 'true') {
    return Promise.resolve();
  }
  const promise = new Promise((resolve, reject) => {
    const script = existing || document.createElement('script');
    const onLoad = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    const onError = () => {
      pendingScripts.delete(url);
      reject(new Error(`Impossibile caricare lo script: ${url}`));
    };
    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });
    if (!existing) {
      script.src = url;
      script.async = true;
      script.crossOrigin = 'anonymous';
      document.head.appendChild(script);
    }
  });
  pendingScripts.set(url, promise);
  return promise;
}

export class ObjectDetectionEngine {
  constructor(config = {}) {
    this.config = {
      baseModel: 'lite_mobilenet_v2',
      lowConfThreshold: 0.18,
      maxDetections: 20,
      minBoxAreaRatio: 0.0025,
      ...config
    };
    this.model = null;
    this.backend = 'non attivo';
    this.ready = false;
    this.loading = false;
    this.demoCounter = 0;
  }

  async init(onStatus) {
    if (this.ready || this.loading) return this.ready;
    this.loading = true;
    try {
      onStatus?.('Caricamento TensorFlow.js...');
      if (!window.tf) {
        await loadScriptOnce(CDN_URLS.tfjs);
      }
      if (window.tf?.ready) {
        try {
          await window.tf.setBackend('webgl');
        } catch {
          await window.tf.setBackend('cpu');
        }
        await window.tf.ready();
        this.backend = window.tf.getBackend() || 'cpu';
      }

      onStatus?.('Caricamento modello COCO-SSD...');
      if (!window.cocoSsd) {
        await loadScriptOnce(CDN_URLS.cocoSsd);
      }
      this.model = await window.cocoSsd.load({ base: this.config.baseModel });
      this.ready = true;
      onStatus?.(`AI locale pronta (${this.backend})`);
      return true;
    } catch (err) {
      this.ready = false;
      this.backend = 'fallback-demo';
      onStatus?.('Modello offline non raggiungibile: modalità simulazione disponibile.');
      throw err;
    } finally {
      this.loading = false;
    }
  }

  async detect(sourceElement, { demoMode = false, demoTick = null } = {}) {
    if (demoMode) {
      return this._generateDemoDetections(demoTick);
    }
    if (!this.ready || !this.model || !sourceElement) return [];

    const w = sourceElement.videoWidth || sourceElement.width || 640;
    const h = sourceElement.videoHeight || sourceElement.height || 480;
    const frameArea = Math.max(1, w * h);

    const raw = await this.model.detect(
      sourceElement,
      this.config.maxDetections,
      this.config.lowConfThreshold
    );

    return raw
      .map((item) => {
        const [x, y, bw, bh] = item.bbox;
        return {
          bbox: [x, y, x + bw, y + bh],
          score: Number(item.score || 0),
          className: String(item.class || '').toLowerCase()
        };
      })
      .filter((d) => {
        const area = (d.bbox[2] - d.bbox[0]) * (d.bbox[3] - d.bbox[1]);
        return area / frameArea >= this.config.minBoxAreaRatio;
      });
  }

  _generateDemoDetections(demoTick = null) {
    if (Number.isFinite(demoTick)) {
      this.demoCounter = demoTick;
    } else {
      this.demoCounter += 1;
    }
    const phase = (this.demoCounter % 120) / 120;
    const pw = 45 + phase * 55;
    const ph = 115 + phase * 115;
    const px = 210 + Math.sin(phase * Math.PI * 2) * 35;
    const py = 285 - ph * 0.4;
    return [
      {
        bbox: [px, py, px + pw, py + ph],
        score: 0.88 - (Math.sin(phase * 9) * 0.05),
        className: 'person'
      },
      {
        bbox: [465, 95, 507, 205],
        score: 0.81,
        className: 'traffic light'
      },
      {
        bbox: [60, 290, 145, 360],
        score: 0.34,
        className: 'bicycle'
      }
    ];
  }
}
