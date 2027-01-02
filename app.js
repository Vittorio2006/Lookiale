/**
 * Lookiale v4.2.0 — Entry point autonomo minimale
 * Unico controllo visivo: pulsante di arresto completo / riattivazione (#powerToggleBtn).
 */

import { isIOS, showStartGate } from './js/modules/IOSCompat.js';
import { HealthMonitor } from './js/modules/HealthMonitor.js';
import { NavUI, askLocation } from './js/modules/NavUI.js';
import { DEFAULT_CONFIG } from './config.js';
import { AutonomousVisionOrchestrator } from './js/modules/AutonomousVisionOrchestrator.js';
import { VoiceAssistantManager } from './js/modules/VoiceAssistantManager.js';

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
}

class LookialeAutonomousApp {
  constructor() {
    this.voice = null;
    this.hardStopped = false;

    this.orchestrator = new AutonomousVisionOrchestrator({
      onReadingChange: () => this.voice?.resumeAfterSpeech(),
      onSpeakingChange: (speaking) => {
        if (!this.voice || this.hardStopped) return;
        if (speaking) this.voice.pauseForSpeech();
        else this.voice.resumeAfterSpeech();
      }
    });

    this.voice = new VoiceAssistantManager(DEFAULT_CONFIG.voice, {
      onIntent: (intent) => {
        if (this.hardStopped) return;
        this.orchestrator.handleVoiceIntent(intent);
      },
      onListeningChange: (active) => {
        if (!this.hardStopped) this.orchestrator.setListeningIndicator(active);
      },
      isTtsSpeaking: () => this.orchestrator.speech.isSpeaking(),
      isReading: () => this.orchestrator.reading,
      readingText: () => this.orchestrator.readingText || '',
      spokenText: () => {
        const sp = this.orchestrator.speech;
        return sp.isSpeaking() || performance.now() - (sp.endedAt || -1e9) < 2500 ? sp.lastText || '' : '';
      }
    });

    // Senza riconoscimento vocale non si potrebbe attivare la modalità: avvisi sempre attivi
    if (!this.voice.supported) this.orchestrator.alerts.visionMode = true;

    this.demoRequested = new URLSearchParams(window.location.search).get('demo') === '1';
    this.lastTapAt = 0;
    this.longPressTimer = null;

    this.powerBtn = document.getElementById('powerToggleBtn');
    this.stoppedBanner = document.getElementById('stoppedBanner');

    this.navUI = new NavUI(this.orchestrator.nav);
    this.health = new HealthMonitor(this.orchestrator);
    this.orchestrator.userSpeaking = () => performance.now() - (this.voice.heardAt ?? -1e9) < 2500;
    // Mostra cosa arriva dal microfono: serve a capire se ti sente
    const heard = Object.assign(document.createElement('div'), { id: 'heardText' });
    heard.setAttribute('aria-hidden', 'true');
    document.body.appendChild(heard);
    this.voice.onHeard = (text) => {
      heard.textContent = `Sento: ${text.slice(-70)}`;
      clearTimeout(this.heardTimer);
      this.heardTimer = setTimeout(() => { heard.textContent = ''; }, 4000);
    };
    this.voice.dialog = this.orchestrator.help;
    this.voice.spokenElapsed = () => performance.now() - this.orchestrator.speech.lastTextAt;
    this.voice.onInterrupt = () => { if (this.orchestrator.speech.isSpeaking()) this.orchestrator.speech.cancelAll(); };
    this.orchestrator.help.parse = (text) => this.voice.parseIntent(text);
    this.voice.onUnavailable = () => {
      const { alerts } = this.orchestrator;
      if (this.voiceWarned) return;
      this.voiceWarned = true;
      alerts.visionMode = true;
      alerts.notifyCustom('I comandi vocali non sono disponibili. Ho attivato gli avvisi. Tieni premuto sullo schermo per leggere.', 2, true);
    };
    this.voice.isAwaitingConfirm = () => this.orchestrator.nav.awaiting;
    this.voice.isNavigating = () => this.orchestrator.nav.active;
    this.voice.isAwaitingDestination = () => this.orchestrator.nav.awaitingDestination;
    this._bindPowerButton();
    this._bindGlobalGestures();
    registerServiceWorker();
    if (isIOS) showStartGate(this);
    else this._boot();
  }

  _updatePowerUI(stopped) {
    if (this.powerBtn) {
      this.powerBtn.dataset.state = stopped ? 'stopped' : 'active';
      this.powerBtn.setAttribute('aria-pressed', stopped ? 'true' : 'false');
      this.powerBtn.setAttribute(
        'aria-label',
        stopped ? 'Riattiva Lookiale' : 'Arresta completamente Lookiale'
      );
      this.powerBtn.title = stopped ? 'Riattiva Lookiale' : 'Arresta Lookiale';
    }
    if (this.stoppedBanner) {
      this.stoppedBanner.dataset.visible = stopped ? 'true' : 'false';
    }
  }

  _bindPowerButton() {
    if (!this.powerBtn) return;
    this.powerBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.powerBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (this.hardStopped) {
        await this.reactivate();
      } else {
        await this.hardStop();
      }
    });
  }

  async hardStop() {
    this.hardStopped = true;
    clearTimeout(this.longPressTimer);
    this.voice?.stop();
    await this.orchestrator.hardStop();
    this._updatePowerUI(true);
  }

  async reactivate() {
    this.hardStopped = false;
    this._updatePowerUI(false);
    // Su iPhone il microfono va riaperto subito, dentro il tocco
    if (this.voice?.supported) this.voice.start();
    await this._boot();
  }

  async _boot() {
    const started = await this.orchestrator.start(this.demoRequested);
    if (started && !this.demoRequested) askLocation();
    if (started && !this.hardStopped && DEFAULT_CONFIG.autonomous.voiceEnabled) {
      this.voice.start();
    }
  }

  _bindGlobalGestures() {
    const unlockAndRetry = () => {
      if (this.hardStopped) return;
      this.orchestrator.alerts.unlockAudio();
      if (!this.orchestrator.running) {
        this._boot();
      } else if (DEFAULT_CONFIG.autonomous.voiceEnabled && !this.voice.enabled && this.voice.supported) {
        this.voice.start();
      }
    };

    window.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('#powerToggleBtn')) return;
      if (e.button && e.button !== 0) return;
      if (this.hardStopped) return;
      unlockAndRetry();
      // Richiesta della posizione anche al primo tocco (alcuni telefoni la mostrano solo così)
      if (!this.locationAsked) { this.locationAsked = true; askLocation(); }
      this.orchestrator.help.close();
      // Un tocco mentre parla lo zittisce, così può ascoltarti
      if (!this.orchestrator.reading && this.orchestrator.speech.isSpeaking()) {
        this.orchestrator.speech.cancelAll();
        this.voice.resumeAfterSpeech();
        return;
      }
      // Un tocco durante la lettura la ferma
      if (this.orchestrator.reading) {
        this.orchestrator.stopReading();
        return;
      }

      clearTimeout(this.longPressTimer);
      this.longPressTimer = setTimeout(() => {
        if (!this.hardStopped && this.orchestrator.running && !this.orchestrator.paused) {
          this.orchestrator.runOcrNow();
        }
      }, 650);

      const now = performance.now();
      if (now - this.lastTapAt < 340 && !this.hardStopped && this.orchestrator.running && !this.orchestrator.paused) {
        this.lastTapAt = 0;
        clearTimeout(this.longPressTimer);
        this.orchestrator.describeScene();
      } else {
        this.lastTapAt = now;
      }
    });

    const cancelPress = () => clearTimeout(this.longPressTimer);
    window.addEventListener('pointerup', cancelPress);
    window.addEventListener('pointercancel', cancelPress);
    window.addEventListener('pointermove', cancelPress);

    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        if (this.hardStopped) this.reactivate();
        else this.hardStop();
        return;
      }
      if (this.hardStopped) return;
      if (k === 's') this.orchestrator.describeScene();
      else if (k === 'o') this.orchestrator.runOcrNow();
      else if (k === 'd') this.orchestrator.start(true);
      else if (k === 'm') {
        const next = !this.orchestrator.speech.muted;
        this.orchestrator.speech.setMuted(next);
        if (!next) this.orchestrator.alerts.notifyCustom('Audio riattivato.', 1);
      } else if (k === ' ') {
        e.preventDefault();
        if (!this.orchestrator.running) this._boot();
        else if (this.orchestrator.paused) this.orchestrator.resume();
        else this.orchestrator.pause();
      }
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.lookialeApp = new LookialeAutonomousApp();
});
