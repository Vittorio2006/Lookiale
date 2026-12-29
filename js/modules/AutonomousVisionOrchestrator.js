/**
 * Lookiale v4.2.0 — AutonomousVisionOrchestrator
 * Motore centrale che coordina in autonomia e con UI minimale invariata:
 * 1) Rilevamento continuo COCO-SSD + tracking Kalman/ByteTrack (con areaHistory)
 * 2) Optical Flow locale compensato (ego-motion mediana + divergenza radiale / looming)
 * 3) Prossimità multi-indicatore NEAR / MID / FAR (senza metri non calibrati)
 * 4) Separazione prossimità vs pericolosità + comunicazione selettiva (AlertManager)
 * 5) Semafori HSV + segnali stradali europei con transizioni di stato
 * 6) OCR autonomo continuo e diretto (TextDetection 24×18 -> omografia/deskew/Sauvola -> lettura immediata senza chiedere permesso)
 * 7) Torcia automatica anticipata con AutoTorchController (AmbientLightSensor + isteresi + anti-automisurazione + probe con backoff)
 * 8) Pointing & Explore automatico (MediaPipe lazy-loaded)
 * 9) Ricerca zero-shot OWL-ViT + Depth Anything V2 su richiesta vocale
 * 10) Wake Lock schermo & arresto completo pulito (torcia spenta prima del rilascio track)
 */

import { APP_META, DEFAULT_CONFIG, translateQueryToEnglish } from '../../config.js';
import { CameraManager } from './CameraManager.js';
import { CoordinateMapper } from './CoordinateMapper.js';
import { ObjectDetectionEngine } from './ObjectDetectionEngine.js';
import { ObjectTracker } from './ObjectTracker.js';
import { OpticalFlowAnalyzer } from './OpticalFlowAnalyzer.js';
import { SpatialAnalyzer } from './SpatialAnalyzer.js';
import { ObstacleDetectionEngine } from './ObstacleDetectionEngine.js';
import { TrafficLightEngine } from './TrafficLightEngine.js';
import { RoadSignEngine } from './RoadSignEngine.js';
import { regionsOverlapBox } from './TextDetectionEngine.js';
import { TextRecognitionEngine } from './TextRecognitionEngine.js';
import { OpenVocabularyEngine } from './OpenVocabularyEngine.js';
import { PointingGestureEngine } from './PointingGestureEngine.js';
import { SceneUnderstandingEngine } from './SceneUnderstandingEngine.js';
import { PerformanceOrchestrator } from './PerformanceOrchestrator.js';
import { AutoTorchController } from './AutoTorchController.js';
import { SpeechManager } from './SpeechManager.js';
import { AlertManager } from './AlertManager.js';
import { loadPaddle, readWithPaddle } from './PaddleReader.js';
import { agreement, splitIntoChunks } from './TextAssistant.js';
import { Navigator } from './Navigator.js';
import { FrontObstacle } from './FrontObstacle.js';
import { isIOS } from './IOSCompat.js';
import { DepthGuard, isFlat } from './DepthGuard.js';
import { decide } from './Director.js';
import { HelpDialog } from './HelpDialog.js';
import { MotionSensor, isCrossing } from './MotionSensor.js';
import { StorageManager } from './StorageManager.js';
import { UIController } from './UIController.js';

export class AutonomousVisionOrchestrator {
  constructor({ onSpeakingChange, onReadingChange } = {}) {
    this.onReadingChange = onReadingChange;
    this.reading = false;
    this.scanning = false;
    this.textToken = 0;
    this.foundText = null;
    this.autoAsk = true;
    this.textAsked = false;
    this.lastTextSeenAt = 0;
    this.lastAutoTryAt = 0;
    this.storage = new StorageManager({
      speechRate: DEFAULT_CONFIG.speech.rate,
      spatialAudio: DEFAULT_CONFIG.autonomous.spatialAudio,
      haptics: DEFAULT_CONFIG.autonomous.haptics,
      enableDepth: DEFAULT_CONFIG.autonomous.enableDepth,
      autoOcr: DEFAULT_CONFIG.autonomous.autoOcr,
      autoTorch: DEFAULT_CONFIG.autonomous.autoTorch,
      autoPointing: DEFAULT_CONFIG.autonomous.autoPointing,
      autoSceneSummary: DEFAULT_CONFIG.autonomous.autoSceneSummary
    });
    this.settings = this.storage.load();

    this.videoEl = document.getElementById('cameraFeed');
    this.mapper = new CoordinateMapper();
    this.ui = new UIController(this.mapper);
    this.ui.visualOverlay = DEFAULT_CONFIG.autonomous.visualOverlay;

    this.camera = new CameraManager(this.videoEl, DEFAULT_CONFIG.camera);
    this.detector = new ObjectDetectionEngine({
      ...DEFAULT_CONFIG.detection,
      maxDetections: DEFAULT_CONFIG.performance.maxDetectionsPerFrame
    });
    this.tracker = new ObjectTracker(DEFAULT_CONFIG.tracker);
    this.opticalFlow = new OpticalFlowAnalyzer();
    this.spatial = new SpatialAnalyzer({
      ...DEFAULT_CONFIG.proximity,
      refFrameMs: DEFAULT_CONFIG.tracker.refFrameMs
    });
    this.obstacles = new ObstacleDetectionEngine(DEFAULT_CONFIG.obstacles);
    this.trafficLights = new TrafficLightEngine();
    this.roadSigns = new RoadSignEngine();
    this.ocr = new TextRecognitionEngine(DEFAULT_CONFIG.ocr);
    this.openVocab = new OpenVocabularyEngine();
    this.pointing = new PointingGestureEngine();
    this.scene = new SceneUnderstandingEngine();
    this.perf = new PerformanceOrchestrator(DEFAULT_CONFIG.performance);
    this.autoTorch = new AutoTorchController(DEFAULT_CONFIG.autoTorch);

    this.speech = new SpeechManager(
      { ...DEFAULT_CONFIG.speech, rate: this.settings.speechRate },
      (text, priority) => this.ui.setTranscript(text, priority),
      (speaking) => {
        if (this.running) {
          this.ui.setPulseState(speaking ? 'speaking' : (this.isListening ? 'listening' : 'scanning'));
        }
        onSpeakingChange?.(speaking);
      }
    );

    this.alerts = new AlertManager(this.speech, {
      spatialAudio: this.settings.spatialAudio,
      haptics: this.settings.haptics,
      urgencyCooldownMs: DEFAULT_CONFIG.speech.urgencyCooldownMs,
      maxNonCriticalPerWindow: DEFAULT_CONFIG.communication.maxNonCriticalPerWindow,
      nonCriticalWindowMs: DEFAULT_CONFIG.communication.nonCriticalWindowMs,
      furnitureRepeatCooldownMs: DEFAULT_CONFIG.communication.furnitureRepeatCooldownMs
    });

    this.alerts.isReading = () => this.reading;
    this.alerts.context = () => this._context();
    this.userSpeaking = () => false;
    this.pendingTorch = null;
    this.saidTorch = false;
    this.sawClear = false;
    setInterval(() => this._flushTorch(), 1000);
    this.front = new FrontObstacle();
    this.motion = new MotionSensor();
    this.help = new HelpDialog({ speech: this.speech, onCommand: (intent) => this.handleVoiceIntent(intent) });
    this.depthGuard = new DepthGuard((kind) => this._onDepth(kind));
    this.lastIndoorAt = -1e9;
    this.nav = new Navigator({
      say: (m) => this._navSay(m),
      looksIndoor: (ms) => performance.now() - this.lastIndoorAt < ms,
      onStart: () => { this.alerts.visionMode = true; }
    });
    this.alerts.isQuiet = () => this.reading || this.scanning || this.alerts.hasActivePrompt();

    this.running = false;
    this.paused = false;
    this.isListening = false;
    this.rafId = null;
    this.isProcessingFrame = false;
    this.wakeLock = null;

    this.lastEvaluations = [];
    this.lastTextRegions = [];
    this.lastPointer = null;
    this.lastPointedTrackId = null;
    this.lastSpokenPointedTrackId = null;
    this.lastPointedAt = 0;
    this.lastCustomMatches = [];
    this.customMatchesUntil = 0;
    this.lastSceneSignature = '';

    // Auto-torch state & manual override
    this.torchOverride = 'auto'; // 'auto' | 'on' | 'off'
    this.torchSupportInfo = { supported: false, reason: 'non_inizializzata' };
    this.lastUnreadableNoticeAt = 0;

    // Auto-pointing lazy init guard
    this.pointingAttempted = false;
    this.pointingAvailable = false;

    window.addEventListener('resize', () => this.ui.resizeOverlay());
    document.addEventListener('visibilitychange', () => this._handleVisibilityChange());
    window.addEventListener('pagehide', () => {
      this.autoTorch.stopAmbientSensor();
      this.camera.turnOffTorchBeforeStop().catch(() => {});
      this._releaseWakeLock();
    });
  }

  setListeningIndicator(active) {
    this.isListening = Boolean(active);
    if (this.running && !this.paused && !this.speech.isSpeaking()) {
      this.ui.setPulseState(this.isListening ? 'listening' : 'scanning');
    }
  }

  async _acquireWakeLock() {
    if (!('wakeLock' in navigator) || this.wakeLock) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
    } catch {
      // Non supportato o rifiutato: continua normalmente
    }
  }

  _releaseWakeLock() {
    if (this.wakeLock) {
      this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
  }

  async _handleVisibilityChange() {
    if (document.hidden) {
      this._releaseWakeLock();
      return;
    }
    if (this.running && !this.paused) {
      await this._acquireWakeLock();
    }
  }

  async start(demoMode = false) {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.paused = false;
    this.tracker.reset();
    this.opticalFlow.reset();
    this.autoTorch.reset();
    this.lastTextRegions = [];
    this.lastCustomMatches = [];
    this.customMatchesUntil = 0;
    this.lastSceneSignature = '';
    this.lastSpokenPointedTrackId = null;
    this.lastUnreadableNoticeAt = 0;

    this.ui.setPulseState('boot');
    this.ui.setBootState('boot', demoMode ? 'Avvio scena demo…' : 'Attivazione fotocamera…');

    try {
      if (demoMode) {
        this.camera.startDemoMode();
        this.torchSupportInfo = { supported: false, reason: 'modalita_demo' };
      } else {
        await this.camera.start();
        this.torchSupportInfo = this.camera.getTorchSupportInfo();
        if (this.settings.autoTorch) {
          this.autoTorch.startAmbientSensor();
        }
        this.ui.setBootState('boot', 'Caricamento visione AI locale…');
        await this.detector.init((msg) => this.ui.setBootState('boot', msg)).catch(() => {});
      }

      this.running = true;
      this.ui.resizeOverlay();
      this.ui.setBootState('ready');
      this.ui.setPulseState(this.isListening ? 'listening' : 'scanning');
      await this._acquireWakeLock();

      if (!demoMode && this.settings.autoPointing && !this.pointingAttempted) {
        this._initPointingLazy();
      }

      this.alerts.unlockAudio();
      this.alerts.playCue('ready');
      this.alerts.notifyCustom(
        demoMode
          ? `${APP_META.name} demo attiva.`
          : `${APP_META.name} attivo.`,
        1
      );

      if (!this.alerts.visionMode) {
        this.alerts.notifyCustom('Per ricevere gli avvisi devi dire: iniziamo con la visione artificiale. Per sapere cosa posso fare, chiedimi: cosa puoi fare?', 1);
      }

      // Carica l'OCR in anticipo, così la prima lettura non aspetta
      if (!isIOS) loadPaddle().catch(() => {}); // su iPhone si risparmia memoria

      this._loop();
      return true;
    } catch (err) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Permesso fotocamera negato. Tocca lo schermo per riprovare.'
        : 'Fotocamera non disponibile. Tocca per riprovare o dì modalità demo.';
      this.ui.setBootState('error', msg);
      this.ui.setPulseState('alert');
      this.alerts.notifyCustom(msg, 2);
      return false;
    }
  }

  async _initPointingLazy() {
    this.pointingAttempted = true;
    try {
      await this.pointing.init();
      this.pointingAvailable = true;
    } catch {
      this.pointingAvailable = false;
    }
  }

  pause() {
    if (!this.running || this.paused) return;
    this.stopReading();
    this.paused = true;
    this.ui.setPulseState('paused');
    this.alerts.notifyCustom('Lookiale in pausa. Dì riprendi per continuare.', 1);
  }

  resume() {
    if (!this.running || !this.paused) return;
    this.paused = false;
    this.ui.setPulseState(this.isListening ? 'listening' : 'scanning');
    this.alerts.notifyCustom('Lookiale riattivato.', 1);
  }

  stop() {
    this.running = false;
    this.paused = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.autoTorch.stopAmbientSensor();
    this.camera.stop();
    this._releaseWakeLock();
    this.ui.renderOverlay([], null, null, null, []);
    this.ui.setPulseState('boot');
  }

  /**
   * Arresto totale di sicurezza e privacy:
   * - Ferma loop rAF, tracking, optical flow, semafori, segnali, gesti
   * - Termina il worker OCR e resetta cache regioni
   * - Spegne esplicitamente la torcia hardware PRIMA di rilasciare la traccia video
   * - Ferma AmbientLightSensor e rilascia WakeLock
   */
  async hardStop() {
    this.running = false;
    this.paused = false;
    this.isProcessingFrame = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.help.close();
    this.stopReading();
    this.nav.stop();
    this.speech.cancelAll();
    this.alerts.reset();
    this.alerts.visionMode = false;
    this.autoAsk = true;
    this.textAsked = false;
    this.foundText = null;
    this.pendingTorch = null;
    this.saidTorch = false;
    this.tracker.reset();
    this.opticalFlow.reset();
    this.autoTorch.stopAmbientSensor();
    this.autoTorch.reset();
    this.lastEvaluations = [];
    this.lastTextRegions = [];
    this.lastPointer = null;
    this.lastPointedTrackId = null;
    this.lastCustomMatches = [];
    this.customMatchesUntil = 0;
    this.lastSceneSignature = '';
    try {
      await this.ocr.terminate();
    } catch {
      // ignora
    }
    await this.camera.turnOffTorchBeforeStop();
    this.camera.stop();
    this._releaseWakeLock();
    this.ui.renderOverlay([], null, null, null, []);
    this.ui.setPulseState('paused');
    this.ui.setTranscript('', 0);
  }

  _loop() {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(() => this._loop());
    if (this.paused || document.hidden) return;

    const nowMs = performance.now();
    if (this.isProcessingFrame && nowMs - this.processingSince > 8000) this.isProcessingFrame = false;
    if (!this.isProcessingFrame && this.perf.shouldRunDetection(nowMs)) {
      this._processStep(nowMs);
    }
  }

  async _processStep(nowMs) {
    this.isProcessingFrame = true;
    this.processingSince = nowMs;
    const t0 = performance.now();
    try {
      const frame = this.camera.captureFrameCanvas();
      if (!frame) return;

      const dims = this.camera.getDimensions();
      const overlayRect = this.ui.canvas?.getBoundingClientRect() || dims;
      this.mapper.updateGeometry({
        videoW: dims.width,
        videoH: dims.height,
        viewW: overlayRect.width,
        viewH: overlayRect.height,
        fit: 'cover',
        mirror: false
      });

      const stats = this.camera.analyzeFrameStats();

      // 0. Aggiornamento campo Optical Flow (compensato per movimento della camera)
      const flow = this.opticalFlow.updateFromCanvas(frame, nowMs);
      if (this.alerts.visionMode && !this.probing) this.depthGuard.update(frame, nowMs);
      // Stima basata sul movimento solo finché il modello di profondità non è pronto
      if (!this.depthGuard.ready && this.alerts.visionMode && !this.reading && !this.scanning && !this.probing) {
        const front = this.front.update(flow, frame, nowMs, this.opticalFlow.width, this.opticalFlow.height);
        if (front) this.alerts.notifyCustom(front, 3, true);
      }

      // 1. Torcia automatica intelligente (AmbientLightSensor / luminanza stabilizzata + anti-automisurazione)
      if (this.settings.autoTorch && !this.camera.demoMode && this.perf.shouldRunAutoTorch(nowMs, DEFAULT_CONFIG.performance.autoTorchIntervalMs)) {
        await this._evaluateAutoTorch(stats, nowMs);
      }

      // 2. Rilevamento + Tracking ByteTrack + Kalman
      const detections = await this.detector.detect(frame, {
        demoMode: this.camera.demoMode,
        demoTick: this.camera.demoMode ? this.camera.demoTick : null
      });
      this.lastProcessedAt = performance.now();
      const activeTracks = this.tracker.update(detections, nowMs);
      const activeIds = activeTracks.map((t) => t.id);

      // 3. Semafori HSV + Segnali stradali europei
      if (DEFAULT_CONFIG.autonomous.trafficLights && this.perf.shouldRunTrafficLight(nowMs, DEFAULT_CONFIG.performance.trafficLightIntervalMs)) {
        for (const t of activeTracks) {
          if (t.className === 'traffic light') {
            const crop = this.camera.cropRegion(t.bbox, 0.04);
            t.metadata.trafficLight = this.trafficLights.classify(crop, t.id);
          }
        }
        this.trafficLights.prune(activeIds);
      }

      if (DEFAULT_CONFIG.autonomous.roadSigns && this.perf.shouldRunRoadSign(nowMs, DEFAULT_CONFIG.performance.roadSignIntervalMs)) {
        for (const t of activeTracks) {
          if (t.className === 'stop sign') {
            const crop = this.camera.cropRegion(t.bbox, 0.05);
            t.metadata.roadSign = this.roadSigns.classify(crop, t.id, t.className);
          }
        }
        this.roadSigns.prune(activeIds);
      }

      // 4. Depth Anything opzionale in background
      if (this.settings.enableDepth && !this.camera.demoMode && this.perf.shouldRunDepth(nowMs, DEFAULT_CONFIG.performance.depthIntervalMs)) {
        this.openVocab.estimateDepth(frame).catch(() => {});
      }
      const depth = this.openVocab.getLastDepth();

      // 5. Analisi spaziale multi-cue (NEAR / MID / FAR) + separazione prossimità/pericolo
      if (activeTracks.some((t) => /^(chair|laptop|keyboard|couch|bed|tv|dining table|refrigerator|toilet|oven|sink|microwave)$/.test(t.className))) {
        this.lastIndoorAt = nowMs;
      }
      const walking = this.motion.walking(nowMs);
      const background = flow?.dtSec ? flow.globalMotion.dx / this.opticalFlow.width / flow.dtSec : 0;
      this.lastTracks = activeTracks;
      this.frameWidth = dims.width;
      const evaluations = activeTracks.map((track) => {
        const flowInfo = this.opticalFlow.sampleBoxFlow(track.bbox, dims.width, dims.height);
        const sp = this.spatial.analyze(
          track,
          dims.width,
          dims.height,
          depth?.map || null,
          depth?.width || 0,
          depth?.height || 0,
          flowInfo
        );
        const textOverlaps = this.lastTextRegions.some((r) => regionsOverlapBox(r.bbox, track.bbox));
        // Se cammino io, un veicolo che si ingrandisce non è per forza in movimento
        const vehicle = /^(car|truck|bus|motorcycle|bicycle|train)$/.test(track.className);
        const parked = vehicle && !isCrossing(track, dims.width, background, nowMs) && walking === true;
        if (parked) { sp.approaching = false; sp.fastApproach = false; }
        const ob = this.obstacles.evaluate(track, sp, { textOverlaps });
        if (parked) {
          ob.level = Math.min(ob.level, 2);
          ob.isSafetyHazard = false;
          ob.messageIt = String(ob.messageIt || '').replace(/^Stop! /, '');
          // Un veicolo fermo si annuncia una volta, non in continuazione
          if (nowMs - (track.parkedSaidAt ?? -1e9) < 30000) ob.shouldAlertAuto = false;
          else if (ob.shouldAlertAuto) track.parkedSaidAt = nowMs;
        }
        // Ombra scambiata per persona: piatta, in basso e riconosciuta con poca sicurezza
        const guard = this.depthGuard;
        if (track.className === 'person' && (track.score ?? 1) < 0.75 && guard.map && nowMs - guard.mapAt < 2500) {
          const [x, y, w, h] = track.bbox;
          const box = [x / dims.width, y / dims.height, (x + w) / dims.width, (y + h) / dims.height];
          if (box[3] > 0.7 && isFlat(guard.map, box)) ob.shouldAlertAuto = false;
        }
        return { track, spatial: sp, obstacle: ob };
      }).sort((a, b) => b.obstacle.priorityScore - a.obstacle.priorityScore);

      this.lastEvaluations = evaluations;

      // 6. Pointing & Explore automatico (senza dichiarare metri non calibrati)
      this.lastPointer = null;
      this.lastPointedTrackId = null;
      if (
        this.settings.autoPointing &&
        this.alerts.visionMode && !this.alerts.isQuiet() && !this.nav.active &&
        this.pointingAvailable &&
        !this.camera.demoMode &&
        this.perf.shouldRunPointing(nowMs, DEFAULT_CONFIG.performance.pointingIntervalMs)
      ) {
        const pointer = this.pointing.detectPointer(this.videoEl, dims.width, dims.height, nowMs);
        if (pointer) {
          this.lastPointer = pointer;
          const picked = this.pointing.pickTrack(pointer, activeTracks);
          if (picked) {
            this.lastPointedTrackId = picked.id;
            if (picked.id !== this.lastSpokenPointedTrackId || nowMs - this.lastPointedAt > 4500) {
              this.lastSpokenPointedTrackId = picked.id;
              this.lastPointedAt = nowMs;
              const ev = evaluations.find((e) => e.track.id === picked.id);
              if (ev) {
                this.alerts.notifyCustom(`Stai indicando ${ev.spatial.labelIt}, ${ev.spatial.proximityLabelIt}.`, 1);
              }
            }
          }
        }
      }

      // 7. Arbitraggio avvisi prioritari su TUTTE le tracce (massimo 1 annuncio per frame):
      // garantisce che un libro/sedia non oscuri mai un veicolo in avvicinamento o un semaforo cambiato!
      let maxSafetyLevel = 0;
      let alertEmitted = false;
      for (const ev of evaluations) {
        if (ev.obstacle.isSafetyHazard || ev.obstacle.level >= 3) {
          maxSafetyLevel = Math.max(maxSafetyLevel, ev.obstacle.level);
        }
        if (!alertEmitted) {
          const emitted = this.alerts.processTrackAlert(ev.track, ev.spatial, ev.obstacle, nowMs);
          if (emitted) alertEmitted = true;
        }
      }
      if (maxSafetyLevel >= 3) {
        this.ui.setPulseState('alert');
      }

      // 8. Auto-OCR continuo e diretto (completamente indipendente da Object Detection!):
      // non viene MAI bloccato da oggetti non pericolosi come `book`, `laptop`, `tv` o `cup`.
      const hasAnyEdgeDensity = Math.max(stats.edgeDensity, stats.centerEdgeDensity) >= DEFAULT_CONFIG.ocr.minEdgeDensity;
      if (
        this.settings.autoOcr &&
        !this.camera.demoMode &&
        maxSafetyLevel < 3 &&
        this.autoAsk && !this.alerts.isQuiet() && !this.nav.active &&
        !this.ocr.busy &&
        !this.speech.isSpeaking() &&
        stats.motion <= DEFAULT_CONFIG.ocr.stabilityMotionMax &&
        hasAnyEdgeDensity &&
        this.perf.shouldRunAutoOcr(nowMs, DEFAULT_CONFIG.performance.autoOcrIntervalMs)
      ) {
        this._runAutoTextCheck(frame, evaluations.some((e) => e.track.className === 'book'));
      }

      // 9. Riepilogo scena automatico disattivo di default (descrizione completa solo su richiesta)
      if (
        this.settings.autoSceneSummary && this.alerts.visionMode && !this.alerts.isQuiet() &&
        maxSafetyLevel < 2 &&
        !this.speech.isSpeaking() &&
        this.perf.shouldRunAutoScene(nowMs, DEFAULT_CONFIG.performance.autoSceneIntervalMs)
      ) {
        const sig = this.scene.getSceneSignature(evaluations);
        if (sig !== this.lastSceneSignature && evaluations.length > 0) {
          this.lastSceneSignature = sig;
          this.alerts.notifyCustom(this.scene.summarize(evaluations), 0);
        }
      }

      const activeCustom = nowMs < this.customMatchesUntil ? this.lastCustomMatches : [];
      this.ui.renderOverlay(
        evaluations,
        this.lastPointer,
        this.lastPointedTrackId,
        this.camera.demoMode ? frame : null,
        activeCustom
      );

      this.perf.recordLatency(performance.now() - t0);
    } catch {
      // Mantiene loop resiliente anche su singoli frame corrotti
    } finally {
      this.isProcessingFrame = false;
    }
  }

  async _evaluateAutoTorch(stats, nowMs) {
    if (this.torchOverride !== 'auto') return;
    if (!this.camera.hasTorchCapability()) return;

    const decision = this.autoTorch.evaluate(stats, this.camera.torchEnabled, nowMs);

    if (decision.action === 'turn_on' && !this.camera.torchEnabled) {
      const ok = await this.camera.toggleTorch(true);
      if (ok) {
        this.autoTorch.notifyTorchStateChanged(true, stats.luminance, performance.now());
        this.alerts.playCue('torch');
        this.pendingTorch = true;
      }
      return;
    }

    if (decision.action === 'turn_off' && this.camera.torchEnabled) {
      await this.camera.toggleTorch(false);
      this.autoTorch.notifyTorchStateChanged(false, stats.luminance, performance.now());
      this.pendingTorch = false;
      return;
    }

    if (decision.action === 'probe_off' && this.camera.torchEnabled) {
      this.probing = true;
      const probe = await this.autoTorch.executeControlledProbe({
        // Se nel frattempo è arrivato un comando vocale, si rispetta quello
        toggleTorch: (on) => this.camera.toggleTorch(this.torchOverride === 'auto' ? on : this.torchOverride === 'on'),
        sampleAmbientOnce: () => this.camera.sampleFreshFrameStats()
      });
      this.probing = false;
      if (this.torchOverride !== 'auto') return;
      if (probe.outcome === 'turned_off') {
        this.pendingTorch = false;
      }
    }
  }

  /** Controllo automatico: non legge mai da solo, chiede una sola volta se c'è molto testo affidabile. */
  async _runAutoTextCheck(frame, hasBook) {
    try {
      const top = this.ocr.detectTextRegions(frame)?.[0];
      this.lastTextRegions = top ? [top] : [];
      const now = performance.now();
      if (this.reading || now < (this.noAskUntil || 0)) return;
      if (now - this.lastTextSeenAt > 20000) this.textAsked = false;
      if (!top || top.tooSmall || top.tooBlurry) return;
      if (!(hasBook || top.areaRatio >= 0.08 || top.estimatedLineBands >= 3)) return;
      this.lastTextSeenAt = now;
      if (this.textAsked || now - this.lastAutoTryAt < 20000) return;
      this.lastAutoTryAt = now;
      const token = this.textToken;
      const clean = await this._readStable(token, 1);
      if (token !== this.textToken || !this.running || this.paused || this.alerts.isQuiet()) return;
      if (clean.words < (hasBook ? 5 : 8)) return;
      if (performance.now() < (this.noAskUntil || 0) || agreement(clean.text, this.readingText || '') >= 0.3) return;
      this.textAsked = true;
      this._offerReading(clean.text, 'Vedo del testo. Vuoi che te lo legga?');
    } catch {
      // Silenzioso in automatico
    }
  }

  _offerReading(text, question) {
    if (this.reading) return;
    this.foundText = { text, at: performance.now() };
    this.alerts.setPendingPrompt({ type: 'ocr_read', text, ttlMs: 14000 });
    this.alerts.notifyCustom(question, 1, true);
  }

  /** Scansione su richiesta. Restituisce null se annullata. */
  async _scanText() {
    if (this.scanning) {
      this.alerts.notifyCustom('Sto già cercando, un attimo.', 1, true);
      return null;
    }
    const token = ++this.textToken;
    this.scanning = true;
    const slow = setTimeout(() => {
      if (token === this.textToken && this.scanning) this.alerts.notifyCustom('Sto ancora leggendo. La prima volta ci vuole di più.', 1);
    }, 7000);
    try {
      for (let i = 0; this.ocr.busy && i < 100; i += 1) await new Promise((r) => setTimeout(r, 200));
      if (token !== this.textToken) return null;
      await this._guideFraming(token).catch(() => {});
      if (token !== this.textToken) return null;
      const read = await this._readStable(token);
      if (token !== this.textToken) return null;
      return { text: read.text, unreadable: read.busy || read.seen };
    } catch {
      if (token === this.textToken) this.alerts.notifyCustom('Servizio di lettura non disponibile.', 1, true);
      return null;
    } finally {
      clearTimeout(slow);
      if (token === this.textToken) this.scanning = false;
    }
  }

  /** Fino a 3 fotogrammi ad alta risoluzione: si ferma al primo con testo sicuro. */
  async _readStable(token, frames = 3) {
    if (this.ocr.busy) return { busy: true, text: '', words: 0 };
    this.ocr.busy = true;
    try {
      for (let i = 0; i < frames && token === this.textToken; i += 1) {
        const frame = this.camera.captureOcrCanvas();
        if (!frame) break;
        const read = await readWithPaddle(frame);
        if (read.words) return { ...read, seen: true };
        await new Promise((r) => setTimeout(r, 300));
      }
      return { text: '', words: 0, seen: false };
    } finally {
      this.ocr.busy = false;
    }
  }

  async checkText() {
    this.autoAsk = true;
    this.alerts.consumePendingPrompt();
    this.alerts.notifyCustom('Controllo.', 1, true);
    const found = await this._scanText();
    if (!found) return;
    if (found.text) this._offerReading(found.text, 'Sì, riesco a vedere del testo. Vuoi che te lo legga?');
    else {
      this.alerts.notifyCustom(found.unreadable
        ? 'Sì, ma non riesco a leggerlo bene. Prova ad avvicinarti.'
        : 'No, non riesco a vedere del testo.', 1, true);
    }
  }

  async runOcrNow() {
    this.alerts.unlockAudio();
    this.autoAsk = true;
    const pending = this.alerts.consumePendingPrompt();
    const recent = this.foundText && performance.now() - this.foundText.at < 15000 ? this.foundText.text : '';
    if (pending?.text || recent) {
      this.startReading(pending?.text || recent);
      return;
    }
    this.alerts.notifyCustom('Cerco il testo. Tieni fermo il telefono.', 1, true);
    const found = await this._scanText();
    if (!found) return;
    if (found.text) this.startReading(found.text);
    else {
      this.alerts.notifyCustom(found.unreadable
        ? 'Vedo del testo, ma non riesco a leggerlo bene. Prova ad avvicinarti.'
        : 'Non riesco a vedere del testo.', 1, true);
    }
  }

  startReading(text) {
    this.stopReading();
    this.speech.cancelAll();
    this.speech.setMuted(false);
    this.foundText = null;
    this.textAsked = true;
    this.reading = true;
    this.onReadingChange?.(true);
    this.alerts.lastAlertMessage = text;
    this.alerts.playCue('ocr');
    const chunks = splitIntoChunks(text);
    this.readingText = text;
    const token = this.textToken;
    const next = (i) => {
      if (token !== this.textToken) return;
      if (i >= chunks.length) {
        this.reading = false;
        this._holdAutoAsk();
        this.alerts.notifyCustom('Fine della lettura.', 1);
        return;
      }
      // Se un pericolo critico interrompe la frase, viene ripresa subito dopo
      this.speech.speak(chunks[i], {
        priority: 1,
        force: true,
        onDone: (cancelled) => setTimeout(() => next(cancelled ? i : i + 1), 60)
      });
    };
    next(0);
  }

  _holdAutoAsk() {
    this.noAskUntil = performance.now() + 60000;
    this.lastTextSeenAt = performance.now();
    this.textAsked = true;
  }

  stopReading() {
    if (this.reading) this._holdAutoAsk();
    const was = this.reading || this.scanning || this.alerts.hasActivePrompt();
    this.textToken += 1;
    this.reading = false;
    this.scanning = false;
    this.foundText = null;
    this.alerts.consumePendingPrompt();
    if (was) this.speech.cancelAll();
    return was;
  }

  describeScene() {
    this.alerts.unlockAudio();
    this.perf.markAutoSceneNow();
    const summary = this.scene.summarize(this.lastEvaluations);
    this.lastSceneSignature = this.scene.getSceneSignature(this.lastEvaluations);
    this.alerts.notifyCustom(summary, 2, true);
  }

  async searchObject(rawQuery) {
    this.alerts.unlockAudio();
    const { italian, english } = translateQueryToEnglish(rawQuery);
    if (!english) return;

    const liveMatch = this.lastEvaluations.find(
      (ev) => ev.track.className === english || ev.spatial.labelIt.includes(italian)
    );
    if (liveMatch) {
      this.lastCustomMatches = [{
        bbox: liveMatch.track.bbox,
        score: liveMatch.track.score,
        className: liveMatch.track.className,
        displayLabel: italian
      }];
      this.customMatchesUntil = performance.now() + 5000;
      this.alerts.notifyCustom(
        `Trovato ${italian} ${liveMatch.spatial.zone}, ${liveMatch.spatial.proximityLabelIt}.`,
        2,
        true
      );
      return;
    }

    const frame = this.camera.captureFrameCanvas();
    if (!frame) {
      this.alerts.notifyCustom('Fotocamera non ancora attiva.', 1);
      return;
    }

    this.alerts.notifyCustom(`Cerco ${italian} nell'inquadratura.`, 1);
    try {
      const found = await this.openVocab.findObjects(frame, [english], 0.16);
      if (!found.length) {
        this.alerts.notifyCustom(`${italian} non trovato davanti a te.`, 1);
        return;
      }
      const dims = this.camera.getDimensions();
      const top = found.sort((a, b) => b.score - a.score)[0];
      this.lastCustomMatches = [{ ...top, displayLabel: italian }];
      this.customMatchesUntil = performance.now() + 5500;
      const fakeTrack = { bbox: top.bbox, className: top.className, getVelocity: () => ({ relativeScaleRate: 0 }) };
      const sp = this.spatial.analyze(fakeTrack, dims.width, dims.height);
      this.alerts.notifyCustom(
        `Trovato ${italian} ${sp.zone}, ${sp.proximityLabelIt}.`,
        2,
        true
      );
    } catch {
      this.alerts.notifyCustom('Ricerca avanzata non disponibile al momento.', 1);
    }
  }

  async setTorchMode(state) {
    if (state === 'auto') {
      this.torchOverride = 'auto';
      this.settings.autoTorch = true;
      this.storage.save(this.settings);
      if (!this.camera.demoMode) {
        this.autoTorch.startAmbientSensor();
      }
      const support = this.camera.getTorchSupportInfo();
      if (!support.supported) {
        this.alerts.notifyCustom('Torcia automatica attiva, ma questo dispositivo o browser non espone il controllo del flash.', 1);
      } else {
        this.alerts.notifyCustom('Torcia impostata in modalità automatica.', 1);
      }
      return;
    }

    const support = this.camera.getTorchSupportInfo();
    if (!support.supported) {
      this.alerts.notifyCustom('Il controllo della torcia non è supportato da questo dispositivo o browser.', 1);
      return;
    }

    this.torchOverride = state;
    const stats = this.camera.analyzeFrameStats();
    const ok = await this.camera.toggleTorch(state === 'on');
    this.autoTorch.notifyTorchStateChanged(Boolean(this.camera.torchEnabled), stats.luminance, performance.now());
    this.alerts.playCue('torch');
    this.saidTorch = state === 'on' && Boolean(ok);
    this.pendingTorch = null;
    if (state === 'on') {
      this.alerts.notifyCustom(ok ? 'Torcia accesa.' : 'Impossibile attivare la torcia su questo dispositivo.', 1);
    } else {
      this.alerts.notifyCustom('Torcia spenta.', 1);
    }
  }

  _context() {
    return {
      reading: this.reading,
      scanning: this.scanning,
      navigating: this.nav.active,
      listening: this.help.active || this.userSpeaking() || this.alerts.hasActivePrompt() || this.nav.awaiting || this.nav.awaitingDestination,
      speaking: this.speech.isSpeaking()
    };
  }

  /** La torcia si annuncia una volta sola, in un momento libero. */
  _flushTorch() {
    if (this.pendingTorch === null || !this.running || decide('service', this._context()) !== 'speak') return;
    const on = this.pendingTorch;
    this.pendingTorch = null;
    if (on === this.saidTorch) return;
    this.saidTorch = on;
    this.alerts.notifyCustom(on ? 'Torcia accesa.' : 'Torcia spenta.', 1);
  }

  _onDepth(kind) {
    // Se si inquadra un foglio per leggerlo, quella superficie è voluta: conta solo un muro comparso dopo
    const busyText = this.reading || this.scanning;
    if (!busyText) this.sawClear = false;
    else if (!kind) this.sawClear = true;
    if (!kind || !this.running || this.paused || !this.alerts.visionMode || (busyText && !this.sawClear)) return;
    if (this.reading) { this.alerts.beep(6, 0, true); return; }
    const now = performance.now();
    if (kind.startsWith('pole')) {
      const x = this.depthGuard.poleX * this.frameWidth;
      // Una persona in piedi è stretta e verticale: non è un palo
      if ((this.lastTracks || []).some((t) => t.className === 'person' && x >= t.bbox[0] && x <= t.bbox[0] + t.bbox[2])) return;
      if (now - (this.poleSaidAt || -1e9) < 8000) return;
      this.poleSaidAt = now;
      this.alerts.triggerHaptic(2);
      this.alerts.notifyCustom(`Attenzione, palo davanti${kind.slice(4)}.`, 3, true);
      return;
    }
    this.alerts.beep(6, 0, true);
    this.alerts.triggerHaptic(3);
    if (now - (this.wallSaidAt || -1e9) < 10000) return;
    this.wallSaidAt = now;
    this.alerts.notifyCustom(kind === 'wall' ? 'Fermati. Muro o porta davanti a te.' : 'Fermati. Ostacolo davanti a te.', 3, true);
  }

  /** Aiuta a inquadrare il foglio prima di leggerlo. */
  async _guideFraming(token) {
    let said = '';
    for (let i = 0; i < 5 && token === this.textToken; i += 1) {
      const frame = this.camera.captureFrameCanvas();
      const region = frame && this.ocr.detectTextRegions(frame)?.[0];
      if (!region) return;
      const [x1, y1, x2, y2] = region.bbox;
      const left = x1 / frame.width < 0.03;
      const right = x2 / frame.width > 0.97;
      const cx = (x1 + x2) / 2 / frame.width;
      const cy = (y1 + y2) / 2 / frame.height;
      let hint = '';
      if (left && right) hint = 'Allontana un po’ il telefono.';
      else if (left || cx < 0.33) hint = 'Sposta il telefono a sinistra.';
      else if (right || cx > 0.67) hint = 'Sposta il telefono a destra.';
      else if (cy < 0.28) hint = 'Alza un po’ il telefono.';
      else if (cy > 0.72) hint = 'Abbassa un po’ il telefono.';
      else if (region.areaRatio < 0.05) hint = 'Avvicinati un po’.';
      if (!hint) { if (said) this.alerts.notifyCustom('Perfetto, resta fermo.', 1, true); return; }
      if (hint !== said) this.alerts.notifyCustom(hint, 1, true);
      said = hint;
      await new Promise((r) => setTimeout(r, 1800));
    }
  }

  /** Le indicazioni interrotte da un pericolo vengono ripetute subito dopo. */
  _navSay(message, retry = true) {
    if (this.reading) return false;
    const id = this.nav?.id;
    this.alerts.lastAlertMessage = message;
    this.speech.speak(message, {
      priority: 2,
      force: true,
      onDone: (cancelled) => {
        if (cancelled && retry) setTimeout(() => { if (id === this.nav.id) this._navSay(message, false); }, 1500);
      }
    });
    return true;
  }

  handleVoiceIntent(intent) {
    if (intent.type !== 'help') this.help.close();
    if (this.nav.awaiting && ['confirmYes', 'confirmNo'].includes(intent.type)) {
      this.nav.answer(intent.type === 'confirmYes');
      return;
    }
    if (intent.type === 'navigate') { this.stopReading(); this.nav.request(intent.query); return; }
    if (intent.type === 'navStop') {
      this.nav.stop();
      this.speech.cancelAll();
      this.alerts.notifyCustom('Navigazione interrotta.', 1);
      return;
    }
    if (intent.type === 'navStatus') { this.nav.status(); return; }
    if (intent.type === 'outside') { this.nav.outside(); return; }
    const busyWithText = this.reading || this.scanning || this.alerts.hasActivePrompt();
    if (busyWithText && ['stop', 'pause', 'confirmNo', 'mute'].includes(intent.type)) {
      this.stopReading();
      this.alerts.notifyCustom('Va bene.', 1);
      return;
    }
    switch (intent.type) {
      case 'vision':
        this.alerts.visionMode = intent.enabled;
        if (!intent.enabled) navigator.vibrate?.(0);
        this.alerts.notifyCustom(`Visione artificiale ${intent.enabled ? 'attivata' : 'disattivata'}.`, 1, true);
        break;
      case 'verbosity':
        this.alerts.verbosity = intent.level;
        this.alerts.notifyCustom(`Modalità ${intent.level}.`, 1, true);
        break;
      case 'textCheck':
        this.checkText();
        break;
      case 'stopReading':
        this.stopReading();
        if (intent.forever) this.autoAsk = false;
        this.alerts.notifyCustom('Va bene, non leggo.', 1, true);
        break;
      case 'confirmYes': {
        const pending = this.alerts.consumePendingPrompt();
        if (pending?.text) this.startReading(pending.text);
        break;
      }
      case 'describe':
        this.describeScene();
        break;
      case 'ocr':
        this.runOcrNow();
        break;
      case 'search':
        this.searchObject(intent.query);
        break;
      case 'torch':
        this.setTorchMode(intent.state);
        break;
      case 'depth':
        this.settings.enableDepth = Boolean(intent.enabled);
        this.storage.save(this.settings);
        this.alerts.notifyCustom(
          intent.enabled ? 'Stima profondità avanzata attivata.' : 'Stima profondità avanzata disattivata.',
          1
        );
        break;
      case 'mute':
        this.speech.setMuted(Boolean(intent.muted));
        if (!intent.muted) this.alerts.notifyCustom('Audio vocale riattivato.', 1);
        break;
      case 'speechRate':
        this.settings.speechRate = intent.reset
          ? DEFAULT_CONFIG.speech.rate
          : Math.max(0.8, Math.min(1.5, Number((this.settings.speechRate + intent.delta).toFixed(2))));
        this.speech.setRate(this.settings.speechRate);
        this.storage.save(this.settings);
        this.alerts.notifyCustom('Velocità voce aggiornata.', 1);
        break;
      case 'haptics':
        this.settings.haptics = Boolean(intent.enabled);
        this.alerts.hapticsEnabled = this.settings.haptics;
        this.storage.save(this.settings);
        this.alerts.notifyCustom(intent.enabled ? 'Vibrazione attivata.' : 'Vibrazione disattivata.', 1);
        break;
      case 'demo':
        this.start(true);
        break;
      case 'camera':
        this.start(false);
        break;
      case 'pause':
        this.pause();
        break;
      case 'resume':
        this.resume();
        break;
      case 'repeat': {
        const last = this.alerts.getLastAlert();
        this.alerts.notifyCustom(last || 'Nessun messaggio precedente da ripetere.', 1, true);
        break;
      }
      case 'pointing': {
        const pointed = this.lastEvaluations.find((e) => e.track.id === this.lastPointedTrackId) || null;
        const reply = this.scene.answerQuestion('cosa sto indicando', {
          evaluations: this.lastEvaluations,
          lastOcr: this.ocr.getLastRead(),
          pointedEvaluation: pointed
        });
        this.alerts.notifyCustom(reply, 2, true);
        break;
      }
      case 'question': {
        const pointed = this.lastEvaluations.find((e) => e.track.id === this.lastPointedTrackId) || null;
        const reply = this.scene.answerQuestion(intent.query, {
          evaluations: this.lastEvaluations,
          lastOcr: this.ocr.getLastRead(),
          pointedEvaluation: pointed
        });
        this.alerts.notifyCustom(reply, 2, true);
        break;
      }
      case 'help':
        this.stopReading();
        this.help.start();
        break;
      default:
        break;
    }
  }
}
