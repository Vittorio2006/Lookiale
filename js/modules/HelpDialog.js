import { isEcho } from './TextAssistant.js';
/** Aiuto a voce: capisce risposte libere e, se non ci riesce, passa a domande sì/no. */
const TOPICS = [
  { id: 'camminare', ask: 'Camminare?', confirm: 'Vuoi sapere degli avvisi mentre cammini?',
    re: /\b(uno|prim[ao]|cammin\w*|ostacol\w*|avvis\w*|muov\w*|sbattere|urtare)\b/,
    text: 'Per ricevere gli avvisi di’: iniziamo con la visione artificiale. Ti dico a voce cosa hai davanti. I bip rapidi vogliono dire fermati.' },
  { id: 'leggere', ask: 'Leggere?', confirm: 'Vuoi sapere come si legge?',
    re: /\b(due|second[ao]|legg\w*|lettura|scritt\w*|cartell\w*|bollett\w*|fogli\w*|test[oi]|document\w*|men[uù]|etichett\w*)\b/,
    text: 'Di’: leggi, e ti aiuto a inquadrare il foglio. Per fermarmi mentre leggo di’: basta.' },
  { id: 'navigare', ask: 'Andare in un posto?', confirm: 'Vuoi sapere come andare in un posto?',
    re: /\b(tre|terz[ao]|andare|posto|navig\w*|percorso|indirizzo|raggiung\w*|strada|mappa|luogo)\b/,
    text: 'Di’: voglio andare a, e poi il nome della via o del paese. Ti chiedo conferma e ti guido alle svolte. Per uscire di’: esci.' },
  { id: 'torcia', ask: 'La torcia?', confirm: 'Vuoi sapere della torcia?',
    re: /\b(quattro|quart[ao]|torcia|luce|buio|illumin\w*)\b/,
    text: 'La torcia si accende da sola quando è buio. Puoi anche dire: accendi la torcia, oppure spegni la torcia.' },
  { id: 'modalita', ask: 'Le modalità?', confirm: 'Vuoi sapere delle modalità?',
    re: /\b(cinque|quint[ao]|modalit\w*|parole|essenziale|normale)\b/,
    text: 'Ci sono due modalità. Di’: modalità normale, e ti dico a voce cosa hai davanti. Di’: modalità essenziale, e per gli oggetti vicini senti solo un bip, mentre i pericoli li dico a voce.' }
];
const MENU = 'Posso aiutarti in cinque cose. Uno, camminare. Due, leggere. Tre, andare in un posto. Quattro, la torcia. Cinque, le modalità. Quale ti interessa?';
const CLOSE = /\b(basta|stop|chiudi|chiudere|fermati|esci|niente|lascia (stare|perdere))\b/;
const YES = /(^|\s)(sì|si|esatto|certo|ok|okay|va bene|questa|questo|giusto)(\s|$)/;
const NO = /(^|\s)(no|non|prossim[ao]|avanti)(\s|$)/;
const words = (t) => String(t || '').toLowerCase().match(/\p{L}+/gu) || [];

export class HelpDialog {
  constructor({ speech, onCommand }) {
    Object.assign(this, { speech, onCommand, state: 'idle', gen: 0 });
    this.parse = () => null;
  }

  get active() { return this.state !== 'idle'; }

  start() {
    this.speech.setMuted(false);
    this.state = 'menu';
    this._say(MENU);
  }

  close(message = '') {
    if (!this.active) return;
    this.state = 'idle';
    this.gen += 1;
    clearTimeout(this.timer);
    this.speech.cancelAll();
    if (message) this.speech.speak(message, { priority: 1, force: true });
  }

  _say(text) {
    const gen = ++this.gen;
    if (this.speech.isSpeaking()) this.speech.cancelAll();
    this.last = text;
    clearTimeout(this.timer);
    this.speech.speak(text, {
      priority: 1,
      force: true,
      onDone: (cancelled) => {
        if (gen !== this.gen) return;
        // Interrotta da un pericolo: la ripete. Altrimenti aspetta la risposta
        if (cancelled) this.timer = setTimeout(() => { if (gen === this.gen) this._say(text); }, 2000);
        else this.timer = setTimeout(() => this.close('Chiudo l’aiuto. Quando vuoi, chiedimi: cosa puoi fare?'), 12000);
      }
    });
  }

  _explain(topic) {
    this.state = 'more';
    this._say(`${topic.text} Vuoi sapere altro?`);
  }

  _ask(i) {
    if (i >= TOPICS.length) return this.close('Va bene, chiudo l’aiuto.');
    this.state = 'yesno';
    this.index = i;
    return this._say(TOPICS[i].ask);
  }

  /** @param {string} transcript @param {boolean} isFinal @param {string} spoken frase che l'app sta dicendo o ha appena detto */
  hear(transcript, isFinal, spoken = '') {
    let t = String(transcript || '').toLowerCase().replace(/[.,?!]/g, ' ').replace(/\s+/g, ' ').trim();
    const said = new Set(words(spoken));
    const all = words(t);
    if (!all.length) return;
    // Lo stop vale anche mentre parla: breve, oppure parola che l'app non sta dicendo
    const stop = t.match(CLOSE)?.[0] || (/va bene basta|ok basta/.test(t) ? 'basta' : '');
    if (stop && (all.length <= 3 || !said.has(stop))) return this.close('Va bene.');
    if (!isFinal || (this.speech.isSpeaking() && isEcho(t, spoken, performance.now() - this.speech.lastTextAt))) return;
    // Scarta l'eco, tenendo ciò che segue la fine della domanda
    const tail = t.split(/interessa|sapere altro/)[1];
    if (tail?.trim()) t = tail.trim();
    else if (tail !== undefined || (all.length >= 6 && all.filter((w) => said.has(w)).length / all.length >= 0.75)) return;
    if (/\bripeti\b|non ho sentito/.test(t)) return this._say(this.last);

    const intent = this.parse(t);
    const command = intent && (['torch', 'vision', 'verbosity'].includes(intent.type) ||
      (intent.type === 'navigate' && !/^(un |qualche )?(posto|luogo|parte)/.test(intent.query)) ||
      (intent.type === 'ocr' && /\bleggi(mi|melo|lo)?\b/.test(t)));
    if (command) {
      this.close();
      return this.onCommand(intent);
    }

    const found = TOPICS.filter((topic) => topic.re.test(t));
    if (this.state === 'yesno') {
      if (NO.test(t)) return this._ask(this.index + 1);
      if (YES.test(t) || found.includes(TOPICS[this.index])) return this._explain(TOPICS[this.index]);
      if (found.length === 1) return this._explain(found[0]);
      return this._say(`Rispondi sì o no. ${TOPICS[this.index].ask}`);
    }
    if (this.state === 'confirm') {
      if (NO.test(t)) return this._ask(0);
      if (YES.test(t)) return this._explain(this.topic);
    }
    if (found.length === 1) return this._explain(found[0]);
    if (found.length > 1) {
      this.state = 'confirm';
      [this.topic] = found;
      return this._say(this.topic.confirm);
    }
    if (this.state === 'more') {
      if (NO.test(t) || /va bene|^ok$|grazie/.test(t)) return this.close('Va bene.');
      if (YES.test(t)) { this.state = 'menu'; return this._say(MENU); }
    }
    this.state = 'yesno';
    this.index = 0;
    return this._say(`Non ho capito bene. Te le dico una alla volta: rispondi sì a quella che vuoi. ${TOPICS[0].ask}`);
  }
}
