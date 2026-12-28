/**
 * Lookiale v4.0.0 — SpeechManager
 * Coda vocale prioritaria su Web Speech API (it-IT).
 * Livello CRITICO (3) interrompe immediatamente i messaggi meno urgenti.
 * Espone hook onSpeakingChange per evitare auto-ascolto del microfono.
 */

export class SpeechManager {
  constructor(config = {}, onTranscript = null, onSpeakingChange = null) {
    this.rate = config.rate ?? 1.08;
    this.pitch = config.pitch ?? 1.0;
    this.volume = config.volume ?? 1.0;
    this.preferredLang = config.preferredLang ?? 'it-IT';
    this.maxQueueSize = config.maxQueueSize ?? 5;
    this.onTranscript = onTranscript;
    this.onSpeakingChange = onSpeakingChange;

    this.synth = window.speechSynthesis || null;
    this.voice = null;
    this.queue = [];
    this.speaking = false;
    this.currentPriority = -1;
    this.muted = false;
    this.lastText = '';
    this.lastTextAt = 0;

    if (this.synth) {
      this._selectVoice();
      if (typeof this.synth.onvoiceschanged !== 'undefined') {
        this.synth.onvoiceschanged = () => this._selectVoice();
      }
    }
  }

  _selectVoice() {
    if (!this.synth) return;
    const voices = this.synth.getVoices() || [];
    const exact = voices.filter((v) => v.lang.toLowerCase() === this.preferredLang.toLowerCase());
    const preferred = exact.find((v) => /natural|neural|google|alice|luca|elsa/i.test(v.name));
    const prefix = voices.find((v) => v.lang.toLowerCase().startsWith('it'));
    this.voice = preferred || exact[0] || prefix || voices[0] || null;
  }

  setRate(rate) {
    this.rate = Math.max(0.75, Math.min(1.6, Number(rate) || 1.08));
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) this.cancelAll();
  }

  getLastSpoken() {
    return this.lastText;
  }

  isSpeaking() {
    return this.speaking;
  }

  speak(text, { priority = 1, interrupt = false, force = false, onDone = null, ttl = 0 } = {}) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    this.onTranscript?.(clean, priority);

    if (this.muted || !this.synth) {
      this.lastText = clean;
      this.lastTextAt = performance.now();
      return false;
    }

    const now = performance.now();
    if (!force && clean === this.lastText && now - this.lastTextAt < 2600) {
      return false;
    }

    if (interrupt || priority >= 3 || (priority > this.currentPriority && this.speaking)) {
      this.cancelAll();
    } else if (this.queue.some((item) => item.text === clean)) {
      return false;
    }

    this.queue.push({ text: clean, priority, timestamp: now, onDone, ttl });
    this.queue.sort((a, b) => b.priority - a.priority || a.timestamp - b.timestamp);
    if (this.queue.length > this.maxQueueSize) {
      this.queue = this.queue.slice(0, this.maxQueueSize);
    }

    this._pump();
    return true;
  }

  _setSpeaking(flag) {
    if (this.speaking !== flag) {
      this.speaking = flag;
      this.onSpeakingChange?.(flag);
    }
  }

  _pump() {
    if (performance.now() - (this.cancelledAt || -1000) < 150) {
      setTimeout(() => this._pump(), 160);
      return;
    }
    if (this.speaking || !this.queue.length || !this.synth) return;
    const next = this.queue.shift();
    if (next.ttl && performance.now() - next.timestamp > next.ttl) {
      next.onDone?.(true);
      this._pump();
      return;
    }
    this._setSpeaking(true);
    this.currentPriority = next.priority;
    this.lastText = next.text;
    this.lastTextAt = performance.now();
    this.current = next;
    const generation = this.generation || 0;

    const utt = new SpeechSynthesisUtterance(next.text);
    utt.lang = this.voice?.lang || this.preferredLang;
    if (this.voice) utt.voice = this.voice;
    utt.rate = this.rate;
    utt.pitch = this.pitch;
    utt.volume = this.volume;

    let settled = false;
    const watchdog = setTimeout(() => finish(), Math.max(4500, next.text.length * 145));
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      // Evento tardivo di una frase annullata: non deve toccare quella in corso
      if (generation !== (this.generation || 0)) return;
      this.current = null;
      this.endedAt = performance.now();
      next.onDone?.(false);
      this.currentPriority = -1;
      this._setSpeaking(false);
      setTimeout(() => this._pump(), 45);
    };
    utt.onend = finish;
    utt.onerror = finish;
    try {
      this.synth.speak(utt);
    } catch {
      finish();
    }
  }

  cancelAll() {
    const dropped = [this.current, ...this.queue];
    this.current = null;
    this.generation = (this.generation || 0) + 1;
    this.cancelledAt = performance.now();
    this.queue = [];
    this.currentPriority = -1;
    this._setSpeaking(false);
    try {
      this.synth?.cancel();
    } catch {
      // ignora
    }
    dropped.forEach((item) => item?.onDone?.(true));
  }
}
