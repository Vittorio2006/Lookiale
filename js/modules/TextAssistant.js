/** Filtro di affidabilità e suddivisione in frasi del testo letto dall'OCR. */
export function cleanReadableText(raw, confidence = 0, minConfidence = 60) {
  const lines = [];
  let words = 0;
  if (confidence >= minConfidence) {
    for (const line of String(raw || '').split(/\n+/)) {
      const tokens = line.trim().split(/\s+/).filter(Boolean);
      const good = tokens.filter((tok) => {
        const w = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
        return /\p{N}/u.test(w) || /^[aeioèé]$/iu.test(w) ||
          (/^[\p{L}'’-]{2,}$/u.test(w) && /[aeiouyàèéìòù]/iu.test(w));
      });
      if (!good.length || good.length / tokens.length < 0.6) continue;
      words += good.filter((w) => /\p{L}{3}|\p{N}/u.test(w)).length;
      lines.push(good.join(' '));
    }
  }
  return { text: words ? lines.join('\n') : '', words };
}

/** Tiene solo parole e righe riconosciute con sicurezza da Tesseract. */
export function extractSureText(data) {
  const lines = [];
  const confs = [];
  for (const line of data?.lines || []) {
    const words = (line.words || []).filter((w) => String(w.text).trim());
    const sure = words.filter((w) => {
      const t = w.text.trim();
      if (t.length === 1) return /^[aeioè0-9]$/i.test(t) && w.confidence >= 80;
      return w.confidence >= 65;
    });
    if (!sure.length || sure.length / words.length < 0.6) continue;
    const avg = sure.reduce((sum, w) => sum + w.confidence, 0) / sure.length;
    if (avg < 72) continue;
    lines.push(sure.map((w) => w.text.trim()).join(' '));
    confs.push(avg);
  }
  const conf = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : 0;
  return cleanReadableText(lines.join('\n'), conf, 72);
}

/** Quota di parole in comune tra due letture: il rumore casuale non si ripete. */
export function agreement(a, b) {
  const set = (t) => new Set(String(t).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []);
  const x = set(a);
  const y = set(b);
  if (!x.size || !y.size) return 0;
  const common = [...x].filter((w) => y.has(w)).length;
  return common / Math.max(x.size, y.size);
}

export function splitIntoChunks(text, max = 160) {
  const chunks = [];
  let current = '';
  for (const word of String(text || '').split(/\s+/).filter(Boolean)) {
    if (current && current.length + word.length + 1 > max) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current} ${word}` : word;
    if (/[.!?;:]$/.test(word) && current.length > max / 3) {
      chunks.push(current);
      current = '';
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** È la voce dell'app risentita dal microfono? Conta anche QUANDO arriva rispetto a quel punto della frase. */
export function isEcho(heard, spoken, elapsedMs) {
  const norm = (t) => (String(t || '').toLowerCase().match(/\p{L}+/gu) || []).join(' ');
  const h = norm(heard);
  const s = norm(spoken);
  const at = h ? s.indexOf(h) : -1;
  if (at < 0) return false;
  const expected = (at + h.length) * 63;
  return elapsedMs > expected * 0.8 - 800 && elapsedMs < expected * 1.2 + 2000;
}

/** Per le frasi-comando: è eco solo se arriva insieme alla parola che l'app dice subito prima. */
export function isPhraseEcho(heard, spoken, phrase) {
  const norm = (t) => (String(t || '').toLowerCase().match(/\p{L}+/gu) || []).join(' ');
  const s = norm(spoken);
  const p = norm(phrase);
  const at = s.indexOf(p);
  const before = at > 0 ? s.slice(0, at).trim().split(' ').pop() : '';
  return Boolean(before) && norm(heard).includes(`${before} ${p}`);
}
