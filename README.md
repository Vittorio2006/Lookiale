# Lookiale v4.2.0

*Tecnologia invisibile, autonomia concreta.*

Assistente visivo **autonomo full-screen** progettato per persone non vedenti e ipovedenti. Questa release aggiorna in profondità tre aree critiche lasciando invariati il design minimale, il logo ufficiale, il pulsante di arresto/riattivazione completa (`#powerToggleBtn`), tracking Kalman/ByteTrack, semafori, segnaletica e assistente vocale.

## Novità principali v4.2.0

### 1. OCR autonomo e lettura diretta dei testi
- **Indipendente dalla classificazione oggetti**: `TextDetectionEngine` analizza l'intero fotogramma (griglia `24×18`, gradienti Sobel bidirezionali, transizioni chiaro/scuro orizzontali tipiche dei caratteri, contrasto e nitidezza) senza dipendere da COCO-SSD. Gli oggetti da lettura (`book`, `laptop`, `cell phone`, `tv`) non generano falsi allarmi di collisione né bloccano l'OCR.
- **Lettura immediata senza chiedere permesso**: rimossa la richiesta *"Ho individuato del testo. Vuoi che te lo legga?"*. Appena il testo è leggibile viene letto direttamente ad alta voce tramite `AlertManager`.
- **Pipeline di preprocessing geometrico e radiometrico reale (`TextRecognitionEngine.js`)**:
  - rilevazione quadrilatero prospettico e rettifica tramite omografia 3×3 inversa bilineare;
  - *deskew* automatico (`[-18°, +18°]`) tramite varianza della proiezione orizzontale;
  - *denoise* leggero 3×3, *contrast stretching*, *unsharp mask* e binarizzazione locale adattiva Bradley-Roth via immagine integrale (resiste a ombre e riflessi su pagine e schermi);
  - inversione automatica della polarità (testo chiaro su sfondo scuro) e padding bianco *quiet-zone*;
  - fallback rotazioni (`90°/270°/180°`) e PSM adattivo Tesseract.js v5 (`6` blocco, `3` auto, `11` sparso);
  - ricostruzione di righe/paragrafi in ordine di lettura naturale, ricomposizione trattini di fine riga e filtro di qualità sui token rumorosi.
- **Motori OCR**: fast-path nativa Shape Detection `TextDetector` applicata al crop rettificato (quando supportata dal browser) + fallback locale **Tesseract.js v5 (`ita+eng`)**.
- **Anti-ripetizione intelligente**: dHash percettivo 64-bit e hash FNV-1a impediscono di rileggere la stessa regione stabile; se invece il testo risulta illeggibile (*"Vedo del testo, ma non riesco a leggerlo chiaramente. Prova ad avvicinarti."*), il sistema ritenta automaticamente quando l'area, l'altezza o la nitidezza migliorano.

### 2. Object Detection concentrata sul NEAR FIELD
- **Classificazione `NEAR` / `MID` / `FAR` (`SpatialAnalyzer.js`)**: nessuna distanza metrica fittizia dichiarata in metri senza sensori calibrati. La prossimità combina occupazione immagine, dimensione apparente per classe, posizione nella fascia inferiore dell'inquadratura, eventuale profondità monoculare *Depth Anything V2* (25° percentile ROI), evoluzione temporale (`Kalman` + storico area in `ObjectTracker`) e divergenza radiale da **Optical Flow** (`OpticalFlowAnalyzer.js`, compensato per ego-motion mediana).
- **Centralità ≠ prossimità**: un oggetto piccolo al centro del fotogramma non viene classificato vicino.
- **Separazione prossimità vs pericolosità (`ObstacleDetectionEngine.js`)**:
  - `tabletop_or_handheld` (`laptop`, `book`, `cell phone`, `cup`, `bottle`, `tv`, …): silenzioso e mai allarme di collisione;
  - `furniture_obstacle` (`chair`, `dining table`, `couch`, …): avviso solo in `NEAR FIELD` sul percorso di camminamento e dopo persistenza minima (`3` hit), con cooldown lungo (`32 s`);
  - `vehicle` (`car`, `truck`, `bus`, `motorcycle`, `bicycle`, `scooter`, `train`): se in rapido avvicinamento (`approachingByFlow` o Kalman looming), viene segnalato subito **anche dal `FAR FIELD`**.
- **Arbitraggio su tutte le tracce (`AutonomousVisionOrchestrator.js`)**: un oggetto non pericoloso non oscura mai un veicolo in avvicinamento né un cambio di stato semaforo.

### 3. Torcia automatica intelligente (`AutoTorchController.js`)
- **Attivazione anticipata**: soglia alzata da `32` a `62/255` (o `<= 74` con >55% pixel sottoesposti `< 40`), con finestra mediana su 5 campioni e 3 controlli consecutivi (~3 s a `1 s/check`).
- **Spegnimento automatico con isteresi e tempi minimi**: soglia luce `108/255` (+46 di isteresi), permanenza minima `8 s` accesa / `6 s` spenta.
- **Sensore luce ambientale nativo (`AmbientLightSensor`)**: utilizzato automaticamente se esposto dal dispositivo/browser (`18 lux` on / `45 lux` off), con fallback silenzioso alla stima su frame.
- **Strategia anti-automisurazione (senza sensore luce)**: stima del contributo LED (`postTorchOnLuma - baselineOffLuma`), controllo luminanza periferica e anti-riflesso centrale, e *probe* controllato raro con spegnimento momentaneo (`200 ms`) e *backoff* esponenziale (`20 s → 60 s`) per evitare cicli on/off e lampeggiamenti.
- **Compatibilità e arresto pulito**: verifica esplicita `getTorchSupportInfo()`; allo stop completo (`#powerToggleBtn`, `Escape`, `pagehide`) la torcia viene spenta esplicitamente prima di chiudere le tracce video.

## Avvio rapido

```bash
# Python 3 (zero dipendenze)
python3 server.py
python3 server.py --https   # Consigliato su smartphone per fotocamera e microfono

# Node.js >= 18
npm start
npm run start:https
```

Test rapido senza fotocamera: `http://localhost:8080/?demo=1`

## Verifica statica e test offline

```bash
# Controllo sintassi JS (richiede Node.js >= 18)
npm run check
```

---
*Versione:* `4.2.0` — Tutti i 23 moduli JS locali sono registrati in `sw.js`.

## Comandi vocali (4.2.1)
- All'avvio: solo riquadri e nomi, senza avvisi né vibrazione.
- "Iniziamo con la visione artificiale" / "Disattiva visione artificiale".
- "Riesci a vedere del testo?" poi "Leggimelo" (o "sì").
- "Ferma la lettura" / "Basta" / tocco sullo schermo; "Non leggere più" disattiva anche la domanda automatica.

## 4.4.0
- Torcia: "accendi/spegni la torcia", "torcia automatica".
- Navigatore: "voglio andare a ...", "sì/no", "sono fuori", "quanto manca", "ferma la navigazione". Mappe © OpenStreetMap (Nominatim e OSRM FOSSGIS, uso leggero non commerciale); la posizione viene inviata a questi servizi.
- L'avviso di muro/porta è una stima visiva, non un sensore di distanza.

## Requisito permanente
Ogni funzione, nuova o modificata, deve funzionare sia su Android (Chrome) sia su iPhone (Safari, iOS 16.4 o successivo).

## 4.13.0
- "Modalità essenziale / normale / dettagliata". Oggetti vicini: bip, poi la voce.
- Muro/porta: stima della profondità con MiDaS small (MIT), soglie da tarare con prove reali.
- Lettura guidata prima dell'OCR.

## 4.15.1
- Oggetti vicini: voce diretta. Bip solo per muri/porte, durante un'altra frase, in navigazione, in lettura (pericoli) e in modalità essenziale.

## 4.18.0
- Pali: BiSeNetV2 (codice MIT) con pesi addestrati su Cityscapes: **solo uso non commerciale**.
