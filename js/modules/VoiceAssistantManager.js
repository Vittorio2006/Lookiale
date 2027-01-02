import { isEcho, isPhraseEcho } from './TextAssistant.js';
/**
 * Lookiale v4.1.0 — VoiceAssistantManager
 * Ascolto continuo hands-free in italiano (Web Speech API SpeechRecognition).
 * - Self-healing restart con backoff
 * - Protezione anti-eco quando Lookiale sta parlando (TTS)
 * - Gestione risposte rapide sì / no per domande contestuali (es. lettura testo)
 * - Parser di intenti naturali in italiano
 */

export class VoiceAssistantManager {
  constructor(config = {}, { onIntent, onListeningChange, isTtsSpeaking, isReading, readingText, spokenText } = {}) {
    this.lang = config.lang ?? 'it-IT';
    this.restartDelayMs = config.restartDelayMs ?? 650;
    this.maxBackoffMs = config.maxBackoffMs ?? 6000;
    this.onIntent = onIntent;
    this.onListeningChange = onListeningChange;
    this.isTtsSpeaking = isTtsSpeaking || (() => false);
    // Durante la lettura il microfono resta acceso, così si può dire "basta"
    this.isReading = isReading || (() => false);
    this.readingText = readingText || (() => '');
    this.spokenText = spokenText || (() => '');
    this._blocked = () => false;

    this.RecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.recognition = null;
    this.enabled = false;
    this.listening = false;
    this.restartTimer = null;
    this.backoffMs = this.restartDelayMs;
    this.supported = Boolean(this.RecognitionCtor);
  }

  start() {
    if (!this.supported) return false;
    this.enabled = true;
    this._ensureInstance();
    this._safeStart();
    return true;
  }

  stop() {
    this.enabled = false;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // ignora
      }
      try {
        this.recognition.stop();
      } catch {
        // ignora
      }
    }
    this._setListening(false);
  }

  pauseForSpeech() {
    return; // il microfono non si spegne più mentre l'app parla
    try {
      this.recognition.abort();
    } catch {
      // ignora
    }
  }

  resumeAfterSpeech() {
    if (!this.enabled) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      if (this.enabled && !this._blocked()) {
        this._safeStart();
      }
    }, 280);
  }

  _setListening(flag) {
    if (this.listening !== flag) {
      this.listening = flag;
      this.onListeningChange?.(flag);
    }
  }

  _ensureInstance() {
    if (this.recognition || !this.RecognitionCtor) return;
    const rec = new this.RecognitionCtor();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      this.backoffMs = this.restartDelayMs;
      this._setListening(true);
    };

    rec.onresult = (event) => {
      const results = event.results;
      if (!results || !results.length) return;
      const latest = results[results.length - 1];
      this.onHeard?.(String(latest[0]?.transcript || ''));
      // Durante l'aiuto le risposte le interpreta il dialogo
      if (this.dialog?.active) {
        this.heardAt = performance.now();
        this.dialog.hear(latest[0]?.transcript, latest.isFinal, this.spokenText());
        return;
      }
      const own = () => {
        const said = new Set(this.spokenText().toLowerCase().match(/\p{L}+/gu) || []);
        return ` ${(String(latest[0]?.transcript || '').toLowerCase().match(/\p{L}+/gu) || []).filter((w) => !said.has(w)).join(' ')} `;
      };
      if (this.isAwaitingConfirm?.()) {
        const words = own();
        if (/ (no|sbagliato|cambia|annulla) /.test(words)) { this.onIntent?.({ type: 'confirmNo' }); return; }
        if (/ (sì|si|ok|okay|va bene|certo|esatto|giusto|andiamo|confermo|perfetto|vai) /.test(words)) { this.onIntent?.({ type: 'confirmYes' }); return; }
      }
      if (this.isNavigating?.() && !this.isReading() && / (esci|uscire|termina|chiudi|annulla) /.test(own())) {
        this.onIntent?.({ type: 'navStop' });
        return;
      }
      // Dopo un "no" la frase successiva è la nuova destinazione
      if (this.isAwaitingDestination?.()) {
        if (!latest.isFinal) return;
        const heard = String(latest[0]?.transcript || '').trim().toLowerCase().replace(/[.?!]+$/, '');
        const said = new Set(this.spokenText().toLowerCase().match(/\p{L}+/gu) || []);
        const words = heard.split(/\s+/);
        if (!heard || words.filter((w) => said.has(w)).length >= words.length / 2) return;
        const intent = this.parseIntent(heard);
        if (['navigate', 'navStop', 'torch', 'vision'].includes(intent?.type)) this.onIntent?.(intent);
        else if (/^(annulla|basta|stop|niente|lascia stare)$/.test(heard)) this.onIntent?.({ type: 'navStop' });
        else if (!/^(sì|si|no|ok)$/.test(heard)) this.onIntent?.({ type: 'navigate', query: heard.replace(/^(no,? )?(ad |a |in |al |alla |all['’]|da )/, '') });
        return;
      }
      if (!this.spokenText()) this.heardAt = performance.now();
      // Mentre l'app parla il microfono resta acceso: contano solo i comandi che non sono la sua eco
      const spoken = `${this.spokenText()} ${this.isReading() ? this.readingText() : ''}`.toLowerCase();
      if (spoken.trim()) {
        const heard = String(latest[0]?.transcript || '').trim().toLowerCase();
        if (!this.isReading()) {
          const fixed = heard.match(/(iniziamo con la |attiva (la )?)visione artificiale|cosa (mi )?(puoi|sai) fare|(accendi|spegni) (la )?torcia/)?.[0];
          if (fixed && !isPhraseEcho(heard, spoken, fixed)) {
            if (performance.now() - (this.fired?.[fixed] ?? -1e9) < 6000) return;
            (this.fired ||= {})[fixed] = performance.now();
            this.onInterrupt?.();
            this.onIntent?.(this.parseIntent(fixed));
            return;
          }
          if (fixed || !latest.isFinal || heard.split(/\s+/).length > 9) return;
          const command = this.parseIntent(heard);
          if (command && command.type !== 'pause' && !isEcho(heard, spoken, this.spokenElapsed?.() ?? 0)) {
            this.onInterrupt?.();
            this.onIntent?.(command);
          }
          return;
        }
        const word = heard.match(/non leggere|\b(basta|fermati|fermo|ferma|stop)\b/)?.[0];
        if (!word || spoken.includes(word)) return;
        this.onIntent?.({ type: 'stopReading', forever: word === 'non leggere' });
        return;
      }
      if (!latest.isFinal) return;
      const transcript = String(latest[0]?.transcript || '').trim();
      if (!transcript) return;

      const intent = this.parseIntent(transcript);
      // Mentre legge si accettano solo comandi di stop (il resto può essere eco)
      const isStop = intent && (intent.type === 'stopReading' ||
        (['stop', 'pause', 'confirmNo', 'mute'].includes(intent.type) && transcript.split(/\s+/).length <= 3));
      if (intent && (!this.isReading() || isStop)) {
        this.onIntent?.(intent, transcript);
      }
    };

    rec.onerror = (event) => {
      if (['not-allowed', 'service-not-allowed', 'language-not-supported'].includes(event?.error)) this.onUnavailable?.();
      const err = event?.error;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.enabled = false;
        this._setListening(false);
        return;
      }
      if (err === 'network') {
        this.backoffMs = Math.min(this.maxBackoffMs, this.backoffMs * 1.6);
      }
    };

    rec.onend = () => {
      this._setListening(false);
      if (!this.enabled) return;
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (this.enabled && !this._blocked()) {
          this._safeStart();
        }
      }, this.backoffMs);
    };

    this.recognition = rec;
  }

  _safeStart() {
    if (!this.recognition || this.listening || !this.enabled || this._blocked()) return;
    try {
      this.recognition.start();
    } catch {
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => this._safeStart(), 900);
    }
  }

  parseIntent(rawTranscript) {
    const t = String(rawTranscript || '')
      .toLowerCase()
      .replace(/[.,!?;:]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!t) return null;

    // Navigatore (prima di tutto: un indirizzo può contenere parole-comando)
    if (/(ferm|interromp|annull|basta|stop|chiudi|termina|esc|uscire)\w*.*(navigazion|navigatore|percorso)/.test(t)) return { type: 'navStop' };
    if (/quanto manca|dove devo andare/.test(t)) return { type: 'navStatus' };
    if (/(sono|mi trovo) (già )?(fuori|all.aperto)/.test(t)) return { type: 'outside' };
    const dest = t.match(/(?:voglio andare|vorrei andare|portami|accompagnami|naviga(?:re)?|andiamo|vai(?= a| in ))\s+(?:ad |a |in |al |alla |allo |all['’]|da |verso |fino a )?(.{3,})/);
    if (dest) return { type: 'navigate', query: dest[1].replace(/[.?!]+$/, '') };

    const level = t.match(/(?:modalità|parla) (essenziale|normale|dettagliat)/)?.[1];
    if (level) return { type: 'verbosity', level: level === 'dettagliat' ? 'dettagliata' : level };
    if (/meno parole|parla meno/.test(t)) return { type: 'verbosity', level: 'essenziale' };
    // Modalità visione artificiale (avvisi vocali e vibrazione)
    // Si disattiva solo con una frase precisa: rumori ed eco non bastano
    if (/^(ok |per favore )?(disattiva|spegni|ferma|basta|stop|chiudi|termina)( con)? (la )?(visione artificiale|gli avvisi)$/.test(t)) return { type: 'vision', enabled: false };
    if (/visione artificiale/.test(t) && !/(disattiva|spegni|ferm|basta|stop|chiudi|termina)/.test(t)) return { type: 'vision', enabled: true };
    // Stop lettura
    if (/non (me )?(lo |la )?legger|(ferm\w*|basta|stop|interrompi|smetti)\b.*\b(lettura|leggere)/.test(t)) {
      return { type: 'stopReading', forever: /non (me )?(lo |la )?legger/.test(t) };
    }
    if (/^(basta|ferma|fermo)$/.test(t)) return { type: 'stop' };
    // "Riesci a vedere del testo?"
    if (/(vedi|vedere|c'è|rilevi)\b.*\b(testo|scritt[oae])/.test(t) && !/legg|cosa|che c'è/.test(t)) {
      return { type: 'textCheck' };
    }

    // 0. Risposte sì / no a domande pendenti (es. "Ho individuato del testo. Vuoi che te lo legga?")
    if (/^(sì|si|sì grazie|si grazie|certo|va bene|ok|dimmi|vai)$/.test(t)) {
      return { type: 'confirmYes' };
    }
    if (/^(no|non importa|lascia stare|ignora|basta così)$/.test(t)) {
      return { type: 'confirmNo' };
    }

    // 1. Ricerca oggetto specifico
    const searchMatch = t.match(/^(?:lookiale\s+)?(?:cerca|trova|dov'è|dove si trova|dove sono|individuami)\s+(.+)$/i);
    if (searchMatch && searchMatch[1]) {
      const target = searchMatch[1].trim();
      if (!/semafor/.test(target)) {
        return { type: 'search', query: target };
      }
    }

    // 2. OCR / lettura testo immediata su richiesta
    if (/(\blegg(?!a)\w*|cosa c'è scritto|che c'è scritto|cosa dice|leggi il testo|leggi il cartello|leggi quello che ho davanti|cartello|etichetta|scritta)/.test(t)) {
      return { type: 'ocr' };
    }

    // 3. Torcia manuale o automatica
    if (/(torcia|luce|flash) automatic/.test(t)) return { type: 'torch', state: 'auto' };
    if (/\b(spegni|spegnere|disattiva)\b.*\b(torcia|luce|flash)/.test(t)) return { type: 'torch', state: 'off' };
    if (/\b(accendi|accendere|attiva)\b.*\b(torcia|luce|flash)/.test(t)) return { type: 'torch', state: 'on' };

    // 4. Profondità Depth Anything
    if (/(attiva.*profondit|profondit.*on|usa profondità)/.test(t)) {
      return { type: 'depth', enabled: true };
    }
    if (/(disattiva.*profondit|spegni.*profondit|profondit.*off)/.test(t)) {
      return { type: 'depth', enabled: false };
    }

    // 5. Audio / muto / velocità voce / vibrazione
    if (/^(silenzio|zitto|muto|spegni audio|taci)$/.test(t) || /modalità silenziosa/.test(t)) {
      return { type: 'mute', muted: true };
    }
    if (/(riattiva audio|attiva audio|parla|togli muto|audio on)/.test(t)) {
      return { type: 'mute', muted: false };
    }
    if (/(più veloce|parla veloce|aumenta velocità)/.test(t)) {
      return { type: 'speechRate', delta: 0.12 };
    }
    if (/(più lento|parla piano|rallenta)/.test(t)) {
      return { type: 'speechRate', delta: -0.12 };
    }
    if (/(velocità normale)/.test(t)) {
      return { type: 'speechRate', reset: true };
    }
    if (/(spegni vibrazione|disattiva vibrazione)/.test(t)) {
      return { type: 'haptics', enabled: false };
    }
    if (/(attiva vibrazione|accendi vibrazione)/.test(t)) {
      return { type: 'haptics', enabled: true };
    }

    // 6. Demo / Fotocamera / Pausa / Riprendi
    if (/(attiva demo|modalità demo|avvia demo|simulazione)/.test(t)) {
      return { type: 'demo' };
    }
    if (/(torna alla camera|usa fotocamera|modalità reale|avvia camera)/.test(t)) {
      return { type: 'camera' };
    }
    if (/^(fermati|stop|arresta)$/.test(t)) return { type: 'stop' };
    if (/^(riprendi|continua|riparti)$/.test(t)) {
      return { type: 'resume' };
    }

    // 7. Ripeti / Aiuto
    if (/(ripeti|come scusa|non ho sentito)/.test(t)) {
      return { type: 'repeat' };
    }
    if (/(aiuto|aiutami|comandi|cosa (mi )?(puoi|sai) fare|che cosa fai|come (funzion|ti uso|si usa))/.test(t)) {
      return { type: 'help' };
    }

    // 9. Descrizione ambiente su richiesta
    if (/(descrivi|cosa vedi|che c'è|com'è la scena|panoramica|scena|ambiente)/.test(t)) {
      return { type: 'describe' };
    }

    // 10. Domande contestuali
    if (/(semafor|libero|posso passare|sicuro|vicin|distanz|dista|sinistra|destra|davanti|persone|gente|ultimo testo)/.test(t)) {
      return { type: 'question', query: t };
    }

    return null;
  }
}
