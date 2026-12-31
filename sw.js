/**
 * Lookiale v4.2.0 — Service Worker PWA (strategia Network-First)
 * Memorizza nella cache solo i file locali della shell applicativa per avvio rapido e installabilità.
 * Non intercetta le chiamate verso CDN esterne dei modelli AI.
 */

const CACHE_NAME = 'lookiale-shell-v4.19.0';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './app.js',
  './manifest.json',
  './assets/lookiale-logo.png',
  './assets/lookiale-mark.png',
  './assets/favicon.png',
  './assets/apple-touch-icon.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-512-maskable.png',
  './js/modules/AlertManager.js',
  './js/modules/AutoTorchController.js',
  './js/modules/AutonomousVisionOrchestrator.js',
  './js/modules/CameraManager.js',
  './js/modules/CoordinateMapper.js',
  './js/modules/KalmanBoxFilter.js',
  './js/modules/ObjectDetectionEngine.js',
  './js/modules/ObjectTracker.js',
  './js/modules/ObstacleDetectionEngine.js',
  './js/modules/OpenVocabularyEngine.js',
  './js/modules/OpticalFlowAnalyzer.js',
  './js/modules/PerformanceOrchestrator.js',
  './js/modules/RoadSignEngine.js',
  './js/modules/SceneUnderstandingEngine.js',
  './js/modules/SpatialAnalyzer.js',
  './js/modules/SpeechManager.js',
  './js/modules/StorageManager.js',
  './js/modules/TextAssistant.js',
  './js/modules/PaddleReader.js',
  './js/modules/Navigator.js',
  './js/modules/NavUI.js',
  './js/modules/HealthMonitor.js',
  './js/modules/IOSCompat.js',
  './js/modules/DepthGuard.js',
  './js/modules/Director.js',
  './js/modules/MotionSensor.js',
  './js/modules/StreetGuard.js',
  './js/modules/street.worker.js',
  './js/modules/HelpDialog.js',
  './js/modules/depth.worker.js',
  './js/modules/FrontObstacle.js',
  './js/modules/paddle.worker.js',
  './js/modules/TextDetectionEngine.js',
  './js/modules/TextRecognitionEngine.js',
  './js/modules/TrafficLightEngine.js',
  './js/modules/UIController.js',
  './js/modules/VoiceAssistantManager.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => !['lookiale-esterni', 'lookiale-ocr-v6', CACHE_NAME].includes(k)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Modelli e librerie esterne (versioni fisse): prima la cache, così funzionano senza internet
  if (url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'storage.googleapis.com') {
    event.respondWith(caches.open('lookiale-esterni').then(async (cache) => {
      const hit = await cache.match(request.url);
      if (hit) return hit;
      const res = await fetch(request);
      if (res.ok) cache.put(request.url, res.clone());
      return res;
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Motore OCR (file grandi): prima la cache
  if (url.pathname.includes('/lib/')) {
    event.respondWith(caches.open('lookiale-ocr-v6').then(async (cache) => {
      const hit = await cache.match(request);
      if (hit) return hit;
      const res = await fetch(request);
      if (res.ok) cache.put(request, res.clone());
      return res;
    }));
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
