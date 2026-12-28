/**
 * Lookiale v4.2.0 — Configurazione centrale autonoma
 * Filosofia: osservazione continua, lettura diretta del testo, avvisi concentrati sul NEAR FIELD,
 * torcia intelligente con isteresi e compensazione dell'auto-illuminazione.
 * Palette ufficiale: Blu Notte (#0D1526), Blu Percorso (#1A73E8), Rosso Pin (#EA4335),
 * Grigio Mappa (#E3E8EE), Bianco Puro (#FFFFFF)
 */

export const APP_META = {
  name: 'Lookiale',
  version: '4.2.0',
  locale: 'it-IT',
  tagline: 'Tecnologia invisibile, autonomia concreta.'
};

export const BRAND_COLORS = {
  navy: '#0D1526',
  navyElevated: '#152038',
  navyBorder: '#243456',
  routeBlue: '#1A73E8',
  routeBlueLight: '#5EA2FF',
  pinRed: '#EA4335',
  mapGray: '#E3E8EE',
  white: '#FFFFFF',
  safeGreen: '#22C55E',
  cautionAmber: '#F59E0B',
  dangerOrange: '#F97316'
};

export const CDN_URLS = {
  tfjs: 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
  cocoSsd: 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js',
  tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js',
  transformers: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.1.2',
  mediapipeTasks: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs',
  mediapipeWasm: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm',
  handLandmarkerModel: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'
};

export const DEFAULT_CONFIG = {
  camera: {
    facingMode: 'environment',
    idealWidth: 1280,
    idealHeight: 720,
    maxWidth: 1920,
    maxHeight: 1920,
    mirrorPreview: false
  },

  // Performance Orchestrator (target latenza <= 500 ms)
  performance: {
    targetLatencyMs: 500,
    baseDetectIntervalMs: 120,
    minDetectIntervalMs: 80,
    maxDetectIntervalMs: 420,
    trafficLightIntervalMs: 320,
    roadSignIntervalMs: 520,
    pointingIntervalMs: 280,
    depthIntervalMs: 2400,
    autoOcrIntervalMs: 1250,     // Text detection continua indipendente senza impattare detection
    autoTorchIntervalMs: 1000,   // Controllo reattivo e stabilizzato della luminosità
    autoSceneIntervalMs: 30000,
    batterySaveThreshold: 0.25,
    maxDetectionsPerFrame: 20
  },

  detection: {
    baseModel: 'lite_mobilenet_v2',
    highConfThreshold: 0.50,
    lowConfThreshold: 0.18,
    minBoxAreaRatio: 0.0025
  },

  tracker: {
    refFrameMs: 120,
    highThreshold: 0.50,
    lowThreshold: 0.18,
    newTrackThreshold: 0.55,
    matchIouThreshold: 0.28,
    lowMatchIouThreshold: 0.20,
    unconfirmedIouThreshold: 0.30,
    maxLostFrames: 18,
    minHitsToConfirm: 2,
    kalmanProcessNoisePos: 0.05,
    kalmanProcessNoiseVel: 0.00625,
    kalmanMeasurementNoise: 0.05
  },

  // Prossimità relativa multi-indicatore (senza dichiarare metri non calibrati)
  proximity: {
    nearThreshold: 0.60,
    midThreshold: 0.34,
    verticalFieldOfViewDeg: 52,
    horizontalFieldOfViewDeg: 66,
    approachingScaleRate: 0.16,
    fastApproachScaleRate: 0.28,
    flowApproachRate: 0.14
  },

  // Parametri legacy mantenuti per compatibilità interna con eventuali riferimenti
  obstacles: {
    level1DistanceM: 4.5,
    level2DistanceM: 2.5,
    level3DistanceM: 1.2,
    approachingScaleRate: 0.22,
    criticalTtcSeconds: 2.2,
    minHitsForFurnitureAlert: 3,
    verticalFieldOfViewDeg: 52,
    horizontalFieldOfViewDeg: 66
  },

  speech: {
    rate: 1.08,
    pitch: 1.0,
    volume: 1.0,
    preferredLang: 'it-IT',
    repeatCooldownMs: 14000,
    urgencyCooldownMs: {
      0: 60000,   // FAR / sfondo: silenzioso di default
      1: 35000,   // MID / informativo: raramente annunciato
      2: 14000,   // NEAR rilevante sul percorso / avvicinamento
      3: 1800     // Pericoli critici (es. veicolo in avvicinamento): sempre prioritari
    },
    maxQueueSize: 5
  },

  // Torcia automatica anticipata con isteresi, stabilizzazione e anti-automisurazione
  autoTorch: {
    enabled: true,
    darkThreshold: 62,
    darkUnderexposedThreshold: 74,
    darkUnderexposedRatio: 0.55,
    brightThreshold: 108,
    peripheralBrightRatio: 0.84,
    probeBrightConfirmThreshold: 68,
    darkLuxThreshold: 18,
    brightLuxThreshold: 25,
    sampleWindowSize: 5,
    consecutiveChecksToTurnOn: 3,
    consecutiveChecksToTurnOff: 2,
    minOnDurationMs: 3000,
    minOffDurationMs: 6000,
    baselineSettleMs: 1200,
    probeDelayMs: 700,
    probeBaseCooldownMs: 5000,
    probeMaxCooldownMs: 12000,
    selfIllumJumpMargin: 36,
    compensatedBrightThreshold: 88,
    periodicBrightCheckMs: 35000
  },

  // Pipeline OCR continua e diretta: Text Detection -> Prospettiva/Deskew -> Contrast/Sauvola -> OCR -> Ricostruzione
  ocr: {
    lang: 'ita+eng',
    minConfidence: 48,
    maxCharacters: 2000,
    autoEnabled: true,
    autoReadDirectly: false,      // Chiede sempre prima di leggere
    stabilityMotionMax: 26,       // Tollera piccoli micro-movimenti della mano
    minEdgeDensity: 0.032,        // Pre-filtro leggero su tutto il frame
    minRegionScore: 0.25,
    minReadableHeightPx: 14,
    minReadableContrast: 0.22,
    minSharpness: 18,             // Varianza del Laplaciano minima sul crop
    tooSmallNoticeCooldownMs: 18000,
    duplicateCooldownMs: 45000,
    duplicateSimilarity: 0.72,
    visualHashMaxDistance: 8,
    regionCacheTtlMs: 35000,
    approachAreaGrowthRatio: 1.18, // Riprova automaticamente se l'utente si avvicina >= 18%
    approachSharpnessGain: 1.22,
    maxRegionsPerFrame: 4,
    enablePerspectiveCorrection: true,
    enableDeskew: true,
    enableRotationFallback: true
  },

  // Funzionalità autonome (modalità predefinita silenziosa ma OCR immediato)
  autonomous: {
    trafficLights: true,
    roadSigns: true,
    spatialAudio: true,
    haptics: true,
    autoPointing: true,
    autoSceneSummary: false,     // Silenzio di default: descrizione completa su richiesta
    autoTorch: true,
    autoOcr: true,
    enableDepth: false,
    voiceEnabled: true,
    visualOverlay: true
  },

  voice: {
    lang: 'it-IT',
    continuous: true,
    restartDelayMs: 650,
    maxBackoffMs: 6000
  },

  // Classificazione semantica per distinguere prossimità vs pericolosità reale
  communication: {
    criticalClasses: [
      'car', 'truck', 'bus', 'motorcycle', 'train', 'bicycle', 'scooter', 'stairs'
    ],
    mediumClasses: [
      'person', 'door', 'traffic light', 'stop sign', 'dog', 'fire hydrant', 'pole'
    ],
    lowClasses: [
      'chair', 'dining table', 'couch', 'laptop', 'book', 'tv', 'bed',
      'potted plant', 'bench', 'bottle', 'cup', 'cell phone', 'backpack',
      'handbag', 'suitcase', 'umbrella', 'cat', 'parking meter', 'toilet'
    ],
    tabletopOrHandheldClasses: [
      'laptop', 'book', 'cell phone', 'cup', 'bottle', 'tv', 'cat',
      'handbag', 'backpack', 'umbrella', 'keyboard', 'mouse', 'remote'
    ],
    furnitureObstacleClasses: [
      'chair', 'dining table', 'couch', 'bed', 'bench', 'toilet',
      'suitcase', 'potted plant', 'parking meter'
    ],
    maxNonCriticalPerWindow: 1,
    nonCriticalWindowMs: 12000,
    furnitureRepeatCooldownMs: 32000
  },

  priorityClasses: [
    'person', 'bicycle', 'car', 'motorcycle', 'bus', 'truck',
    'traffic light', 'stop sign', 'fire hydrant', 'bench',
    'dog', 'chair', 'stairs', 'potted plant', 'suitcase', 'backpack'
  ]
};

// Mappa italiana -> inglese per ricerche zero-shot OWL-ViT via voce
export const ITALIAN_TO_OWL_LABELS = {
  'porta': 'door', 'porte': 'door',
  'scale': 'stairs', 'scalini': 'stairs', 'gradini': 'stairs',
  'strisce': 'crosswalk', 'strisce pedonali': 'crosswalk', 'attraversamento': 'crosswalk',
  'marciapiede': 'sidewalk',
  'sedia': 'chair', 'sedie': 'chair', 'poltrona': 'armchair', 'divano': 'couch',
  'tavolo': 'dining table', 'scrivania': 'desk', 'letto': 'bed',
  'bottiglia': 'bottle', 'acqua': 'water bottle', 'bicchiere': 'glass cup', 'tazza': 'cup',
  'chiavi': 'keys', 'chiave': 'key', 'telefono': 'cell phone', 'cellulare': 'cell phone',
  'smartphone': 'cell phone', 'occhiali': 'glasses', 'borsa': 'handbag',
  'zaino': 'backpack', 'valigia': 'suitcase', 'ombrello': 'umbrella',
  'portafoglio': 'wallet', 'scarpa': 'shoe', 'scarpe': 'shoes',
  'cane': 'dog', 'gatto': 'cat', 'persona': 'person', 'persone': 'person',
  'auto': 'car', 'macchina': 'car', 'macchine': 'car',
  'bici': 'bicycle', 'bicicletta': 'bicycle',
  'moto': 'motorcycle', 'scooter': 'scooter', 'monopattino': 'scooter',
  'autobus': 'bus', 'bus': 'bus', 'camion': 'truck', 'furgone': 'van',
  'semaforo': 'traffic light', 'stop': 'stop sign',
  'cartello': 'street sign', 'segnale': 'road sign',
  'palo': 'pole', 'paletto': 'bollard', 'panchina': 'bench', 'cestino': 'trash can',
  'farmacia': 'pharmacy sign', 'uscita': 'exit sign', 'entrata': 'entrance door',
  'ascensore': 'elevator door', 'bagno': 'restroom sign',
  'computer': 'laptop', 'portatile': 'laptop', 'tv': 'television', 'schermo': 'monitor',
  'finestra': 'window', 'specchio': 'mirror', 'vaso': 'potted plant', 'pianta': 'potted plant',
  'cibo': 'food', 'libro': 'book', 'penna': 'pen', 'treno': 'train', 'barca': 'boat',
  'cappello': 'hat', 'giacca': 'jacket'
};

export function translateQueryToEnglish(rawItalian) {
  const clean = String(rawItalian || '')
    .toLowerCase()
    .replace(/^(il|lo|la|i|gli|le|un|uno|una|del|dello|della|dei|degli|delle|un po' di)\s+/i, '')
    .trim();
  if (!clean) return { italian: '', english: '' };
  if (ITALIAN_TO_OWL_LABELS[clean]) {
    return { italian: clean, english: ITALIAN_TO_OWL_LABELS[clean] };
  }
  for (const [it, en] of Object.entries(ITALIAN_TO_OWL_LABELS)) {
    if (clean.includes(it)) {
      return { italian: clean, english: en };
    }
  }
  return { italian: clean, english: clean };
}

export const COCO_CLASS_META = {
  person: { label: 'persona', realHeightM: 1.70, weight: 1.25, hazardCategory: 'person_or_animal', typicalAreaNear: 0.14 },
  bicycle: { label: 'bicicletta', realHeightM: 1.05, weight: 1.3, hazardCategory: 'vehicle', typicalAreaNear: 0.12 },
  car: { label: 'auto', realHeightM: 1.50, weight: 1.45, hazardCategory: 'vehicle', typicalAreaNear: 0.14 },
  motorcycle: { label: 'moto o scooter', realHeightM: 1.15, weight: 1.4, hazardCategory: 'vehicle', typicalAreaNear: 0.12 },
  bus: { label: 'autobus', realHeightM: 3.10, weight: 1.5, hazardCategory: 'vehicle', typicalAreaNear: 0.22 },
  train: { label: 'treno', realHeightM: 3.60, weight: 1.5, hazardCategory: 'vehicle', typicalAreaNear: 0.24 },
  truck: { label: 'camion o furgone', realHeightM: 2.50, weight: 1.45, hazardCategory: 'vehicle', typicalAreaNear: 0.20 },
  'traffic light': { label: 'semaforo', realHeightM: 0.90, weight: 1.3, hazardCategory: 'signal', typicalAreaNear: 0.08 },
  'fire hydrant': { label: 'idrante', realHeightM: 0.75, weight: 1.1, hazardCategory: 'structural_hazard', typicalAreaNear: 0.09 },
  'stop sign': { label: 'segnale di stop', realHeightM: 0.75, weight: 1.1, hazardCategory: 'signal', typicalAreaNear: 0.08 },
  'parking meter': { label: 'parcometro', realHeightM: 1.20, weight: 1.05, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.09 },
  bench: { label: 'panchina', realHeightM: 0.85, weight: 1.1, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.14 },
  dog: { label: 'cane', realHeightM: 0.55, weight: 1.15, hazardCategory: 'person_or_animal', typicalAreaNear: 0.09 },
  cat: { label: 'gatto', realHeightM: 0.30, weight: 0.7, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.08 },
  backpack: { label: 'zaino', realHeightM: 0.45, weight: 0.8, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.14 },
  umbrella: { label: 'ombrello', realHeightM: 0.95, weight: 0.8, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.14 },
  handbag: { label: 'borsa', realHeightM: 0.35, weight: 0.7, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.12 },
  suitcase: { label: 'valigia', realHeightM: 0.65, weight: 1.05, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.12 },
  chair: { label: 'sedia', realHeightM: 0.85, weight: 1.05, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.15 },
  couch: { label: 'divano', realHeightM: 0.90, weight: 1.0, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.22 },
  'potted plant': { label: 'vaso con pianta', realHeightM: 0.80, weight: 0.95, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.14 },
  bed: { label: 'letto', realHeightM: 0.60, weight: 0.9, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.24 },
  'dining table': { label: 'tavolo', realHeightM: 0.76, weight: 1.05, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.20 },
  toilet: { label: 'sanitario', realHeightM: 0.75, weight: 0.85, hazardCategory: 'furniture_obstacle', typicalAreaNear: 0.16 },
  tv: { label: 'schermo o TV', realHeightM: 0.60, weight: 0.65, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.20 },
  laptop: { label: 'computer portatile', realHeightM: 0.25, weight: 0.45, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.18 },
  book: { label: 'libro', realHeightM: 0.22, weight: 0.3, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.18 },
  'cell phone': { label: 'smartphone', realHeightM: 0.16, weight: 0.35, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.16 },
  bottle: { label: 'bottiglia', realHeightM: 0.24, weight: 0.4, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.14 },
  cup: { label: 'tazza o bicchiere', realHeightM: 0.12, weight: 0.35, hazardCategory: 'tabletop_or_handheld', typicalAreaNear: 0.12 },
  door: { label: 'porta', realHeightM: 2.05, weight: 1.15, hazardCategory: 'structural_hazard', typicalAreaNear: 0.20 },
  stairs: { label: 'scale', realHeightM: 1.50, weight: 1.45, hazardCategory: 'structural_hazard', typicalAreaNear: 0.16 },
  pole: { label: 'palo o paletto', realHeightM: 1.10, weight: 1.3, hazardCategory: 'structural_hazard', typicalAreaNear: 0.08 },
  scooter: { label: 'monopattino', realHeightM: 1.15, weight: 1.4, hazardCategory: 'vehicle', typicalAreaNear: 0.11 }
};

export function getClassMeta(rawClass) {
  const key = String(rawClass || '').toLowerCase().trim();
  return COCO_CLASS_META[key] || {
    label: key || 'ostacolo',
    realHeightM: 1.0,
    weight: 1.0,
    hazardCategory: 'furniture_obstacle',
    typicalAreaNear: 0.15
  };
}

export function getObjectCommunicationTier(rawClass, config = DEFAULT_CONFIG.communication) {
  const key = String(rawClass || '').toLowerCase().trim();
  if (config?.criticalClasses?.includes(key)) return 'critical';
  if (config?.mediumClasses?.includes(key)) return 'medium';
  return 'low';
}

export function getObjectHazardCategory(rawClass) {
  return getClassMeta(rawClass).hazardCategory || 'furniture_obstacle';
}
