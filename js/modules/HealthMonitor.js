/** Avvisa quando l'app non "vede" davvero e salva i file esterni per l'uso senza internet. */
const HOSTS = /^https:\/\/(cdn\.jsdelivr\.net|storage\.googleapis\.com)\//;
const OCR_FILES = ['paddle.js', 'ort-loader.js', 'ort-wasm-simd-threaded.wasm', 'PP-OCRv6_det_small.onnx', 'PP-OCRv6_rec_small.onnx', 'dict.txt', 'depth.onnx', 'road3.onnx', 'leaflet.js', 'leaflet.css', 'protomaps-leaflet.js'];

const PROBLEMS = {
  model: [0, 'Attenzione: il riconoscimento degli ostacoli non è disponibile. Non fare affidamento sugli avvisi.'],
  camera: [2000, 'Attenzione: la fotocamera si è interrotta. Non sto vedendo nulla.'],
  stall: [0, 'Attenzione: il rilevamento degli ostacoli si è bloccato.'],
  dark: [4000, 'Attenzione: non vedo nulla. È troppo buio o la fotocamera è coperta.'],
  flat: [8000, 'Attenzione: l’immagine è sfocata o uniforme. Controlla e pulisci la fotocamera.']
};

export class HealthMonitor {
  constructor(app) {
    this.app = app;
    this.canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
    this._reset();
    setInterval(() => this._tick(), 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.hiddenAt = Date.now(); return; }
      app.lastProcessedAt = performance.now();
      if (app.running && app.alerts.visionMode && this.hiddenAt && Date.now() - this.hiddenAt > 20000) {
        app.alerts.notifyCustom('Lo schermo si era spento. Riparto.', 2, true);
      }
    });
    window.addEventListener('offline', () => {
      if (app.running) this._alertsWithoutVoice();
    });
  }

  /** Senza rete il riconoscimento vocale del browser può non funzionare: gli avvisi si attivano da soli. */
  _alertsWithoutVoice() {
    const app = this.app;
    app.alerts.visionMode = true;
    app.alerts.notifyCustom(`Sei senza internet: i comandi vocali e il navigatore potrebbero non funzionare.${app.detector.ready ? ' Ho attivato gli avvisi sugli ostacoli.' : ''}`, 2, true);
  }

  _reset() {
    Object.assign(this, { kind: null, since: 0, saidAt: -1e9, announced: false, runningSince: 0 });
  }

  _detect(now) {
    const app = this.app;
    if (!app.detector.ready) {
      if (navigator.onLine && !app.detector.loading && now - (this.retryAt || 0) > 30000) {
        this.retryAt = now;
        app.detector.init().catch(() => {});
      }
      return 'model';
    }
    if (app.probing) return this.kind; // la torcia sta verificando la luce
    const video = app.camera.videoEl;
    const track = video?.srcObject?.getVideoTracks?.()[0];
    if (!track || track.readyState === 'ended' || track.muted) return 'camera';
    if (now - Math.max(app.lastProcessedAt || 0, this.runningSince) > 15000) return 'stall';
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, 64, 48);
    const d = ctx.getImageData(0, 0, 64, 48).data;
    let luma = 0; let grad = 0;
    for (let i = 0; i < d.length - 4; i += 4) { luma += d[i + 1]; grad += Math.abs(d[i + 1] - d[i + 5]); }
    if (luma / 3071 < 18) return 'dark';
    return grad / 3071 < 1.5 ? 'flat' : null;
  }

  _tick() {
    const app = this.app;
    const now = performance.now();
    if (!app.running || app.paused || app.camera.demoMode || document.hidden) { this._reset(); return; }
    if (!this.runningSince) {
      this.runningSince = now;
      setTimeout(() => this.saveForOffline(), 8000);
      setTimeout(() => this.saveForOffline(), 60000);
      if (!navigator.onLine) this._alertsWithoutVoice();
    }
    const kind = this._detect(now);
    // Fotocamera persa (chiamata, altra app): la riapre da sola
    if (kind === 'camera' && now - (this.cameraRetryAt || 0) > 8000) {
      this.cameraRetryAt = now;
      app.camera.start().catch(() => {});
    }
    if (kind !== this.kind) {
      if (!kind && this.announced) app.alerts.notifyCustom('Ora vedo di nuovo.', 2, true);
      if (!kind) this.announced = false;
      this.kind = kind;
      this.since = now;
      this.saidAt = -1e9;
    }
    // Il guasto del riconoscimento si dice sempre; il resto solo se gli avvisi sono attivi
    if (!kind || (kind !== 'model' && !app.alerts.visionMode)) return;
    // Un foglio inquadrato per leggerlo è "uniforme": non è un guasto
    if (kind === 'flat' && (app.reading || app.scanning)) return;
    let [wait, message] = PROBLEMS[kind];
    if (kind === 'dark' && app.camera.hasTorchCapability()) {
      // Prima si lascia il tempo alla torcia automatica
      if (app.torchOverride === 'auto') wait = 7000;
      if (!app.camera.torchEnabled) message += ' Puoi dire: accendi la torcia.';
    }
    if (now - this.since < wait || now - this.saidAt < (kind === 'model' ? 90000 : 30000)) return;
    if (app.alerts.notifyCustom(message, 2, true) !== false) {
      this.saidAt = now;
      this.announced = true;
    }
  }

  async saveForOffline() {
    if (!window.caches || !navigator.onLine) return;
    try {
      const external = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => HOSTS.test(u));
      const groups = [['lookiale-esterni', external], ['lookiale-ocr-v6', OCR_FILES.map((f) => new URL(`../../lib/${f}`, import.meta.url).href)]];
      for (const [name, urls] of groups) {
        const cache = await caches.open(name);
        for (const url of new Set(urls)) if (!(await cache.match(url))) await cache.add(url);
      }
      const saved = await (await caches.open('lookiale-esterni')).keys();
      if (this.app.detector.ready && saved.some((r) => r.url.endsWith('model.json')) && !localStorage.getItem('lookiale-offline')) {
        localStorage.setItem('lookiale-offline', '1');
        this.app.alerts.notifyCustom('Ora posso riconoscere ostacoli e leggere anche senza internet.', 1);
      }
    } catch {
      // Spazio insufficiente o rete assente: si riproverà al prossimo avvio
    }
  }
}
