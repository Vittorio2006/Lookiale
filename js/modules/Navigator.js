/** Navigazione a piedi: GPS + Nominatim (indirizzi) + OSRM FOSSGIS (percorsi). Dati © OpenStreetMap. */
const GEO = 'https://nominatim.openstreetmap.org/search';
const ROUTE = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/';
const TURNS = { left: 'gira a sinistra', right: 'gira a destra', 'slight left': 'tieni la sinistra', 'slight right': 'tieni la destra', 'sharp left': 'gira tutto a sinistra', 'sharp right': 'gira tutto a destra', uturn: 'torna indietro' };

export function meters(a, b) {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos((a.lat + b.lat) * r / 2);
  return Math.hypot(x, (b.lat - a.lat) * r) * 6371000;
}
const approx = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} chilometri` : `${Math.max(5, Math.round(m / 5) * 5)} metri`);

export class Navigator {
  constructor({ say, looksIndoor, onStart }) {
    Object.assign(this, { say, looksIndoor, onStart });
    this.stop();
  }

  get awaiting() { return this.state === 'confirm' && performance.now() - this.askedAt < 90000; }
  get awaitingDestination() { return this.state === 'again' && performance.now() - this.askedAt < 60000; }
  get active() { return this.state !== 'idle'; }

  stop() {
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
    this.pos = null;
    this.state = 'idle';
    this.id = (this.id || 0) + 1;
    this.denied = false;
    this.outdoorForced = false;
  }

  _watch() {
    if (this.watch != null) return;
    this.watch = navigator.geolocation.watchPosition(
      (p) => { this.pos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }; this._onFix(); },
      (e) => {
        if (e.code !== 1) return;
        navigator.geolocation.clearWatch(this.watch);
        this.watch = null;
        this.denied = true;
        this.say('Mi serve la posizione. Tocca il pulsante in basso: Consenti la posizione.');
      },
      { enableHighAccuracy: true, maximumAge: 1000 }
    );
  }

  async request(query) {
    if (!navigator.geolocation) return this.say('Questo dispositivo non fornisce la posizione.');
    this.stop();
    this.query = query;
    this.denied = false;
    const id = this.id;
    this.state = 'search';
    this.say(`Cerco ${query}.`);
    this._watch();
    for (let i = 0; !this.pos && !this.denied && i < 60 && id === this.id; i += 1) await new Promise((r) => setTimeout(r, 250));
    if (id !== this.id || this.denied) return null;
    if (!this.pos) { this.stop(); return this.say('Non trovo la tua posizione. Vai all’aperto e riprova.'); }
    try {
      const { lat, lon } = this.pos;
      const search = async (q, extra = '') => (await fetch(`${GEO}?format=jsonv2&limit=8&addressdetails=1&accept-language=it&viewbox=${lon - 0.3},${lat + 0.3},${lon + 0.3},${lat - 0.3}${extra}&q=${encodeURIComponent(q)}`)).json();
      const pause = () => new Promise((r) => setTimeout(r, 1100)); // limite: 1 richiesta al secondo
      let found = await search(query);
      // Una città chiamata per nome vince su una via vicina con lo stesso nome
      const town = found.find((f) => /^(city|town|village|municipality|hamlet)$/.test(f.addresstype) && String(f.name).toLowerCase() === query.toLowerCase().trim());
      if (town) found = [town];
      else {
        // Altrimenti prima cerca nei dintorni (vie, negozi, luoghi)
        await pause();
        const near = await search(query, '&bounded=1');
        if (near.length) found = near;
      }
      if (!found.length && / (a|ad|in) /.test(query)) {
        await pause();
        found = await search(query.replace(/^(.*) (a|ad|in) /, '$1, '));
      }
      if (id !== this.id) return null;
      this.options = found.map((f) => {
        const a = f.address || {};
        const main = f.name || [a.road, a.house_number].filter(Boolean).join(' ') || f.display_name.split(',')[0];
        const town = a.city || a.town || a.village || a.municipality || '';
        const p = { lat: Number(f.lat), lon: Number(f.lon) };
        return { ...p, label: town && town !== main ? `${main}, ${town}` : main, dist: meters(this.pos, p) };
      }).sort((x, y) => x.dist - y.dist);
      if (!this.options.length) { this.stop(); return this.say('Non ho trovato questo indirizzo. Ripetilo aggiungendo il paese.'); }
      return this._ask();
    } catch {
      this.stop();
      return this.say('Non riesco a collegarmi alle mappe. Controlla internet.');
    }
  }

  _ask() {
    const o = this.options[0];
    this.state = 'confirm';
    this.askedAt = performance.now();
    const hours = Math.round(o.dist * 1.3 / 4500);
    const far = o.dist > 5000 ? ` È lontano: a piedi servono almeno ${hours <= 1 ? 'un’ora' : `${hours} ore`}.` : '';
    return this.say(`Ho capito: ${o.label}, a circa ${approx(o.dist)} in linea d’aria.${far} Vuoi andarci?`);
  }

  answer(yes) {
    if (!yes) {
      this.stop();
      this.state = 'again';
      this.askedAt = performance.now();
      return this.say('Va bene. Dimmi di nuovo dove vuoi andare.');
    }
    this.dest = this.options[0];
    this.say('Ok, perfetto.');
    if (this._indoor()) {
      this.state = 'waitOutside';
      return this.say('Sembra che tu sia in un luogo chiuso. Vai all’aperto e iniziamo la navigazione. Se mi sbaglio, dimmi che ti trovi all’aperto.');
    }
    return this._route();
  }

  outside() {
    this.outdoorForced = true;
    if (this.state === 'waitOutside') this._route();
  }

  _indoor() {
    return !this.outdoorForced && (this.pos.acc > 20 || this.looksIndoor(this.state === 'waitOutside' ? 15000 : 60000));
  }

  async _route() {
    const id = this.id;
    this.state = 'routing';
    this.routedAt = performance.now();
    this.say('Calcolo il percorso.');
    try {
      const data = await (await fetch(`${ROUTE}${this.pos.lon},${this.pos.lat};${this.dest.lon},${this.dest.lat}?steps=true&overview=full&geometries=geojson`)).json();
      if (id !== this.id) return;
      const route = data.routes[0];
      this.line = route.geometry.coordinates.map(([lon, lat]) => ({ lon, lat }));
      const all = route.legs[0].steps;
      // Solo le svolte vere e l'arrivo: niente annunci inutili
      this.steps = all.slice(1)
        .filter((s) => s.maneuver.type === 'arrive' || TURNS[s.maneuver.modifier])
        .map((s) => ({ lon: s.maneuver.location[0], lat: s.maneuver.location[1], type: s.maneuver.type, turn: TURNS[s.maneuver.modifier], name: s.name }));
      this._next(0);
      this.off = 0;
      this.state = 'guide';
      this.onStart();
      const street = all[0]?.name ? ` Inizia su ${all[0].name}.` : '';
      this.say(`Percorso di ${approx(route.distance)}.${street} Ti avviso alle svolte.`);
    } catch {
      if (id !== this.id) return;
      this.stop();
      this.say('Non riesco a calcolare il percorso.');
    }
  }

  _next(i) {
    this.i = i;
    this.warned = false;
    this.min = Infinity;
    this.spokeAt = performance.now();
  }

  _offLine() {
    const p = this.pos;
    const k = Math.cos(p.lat * Math.PI / 180);
    let best = Infinity;
    for (let i = 1; i < this.line.length; i += 1) {
      const a = this.line[i - 1];
      const b = this.line[i];
      const dx = (b.lon - a.lon) * k;
      const dy = b.lat - a.lat;
      const t = Math.max(0, Math.min(1, (((p.lon - a.lon) * k) * dx + (p.lat - a.lat) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, meters(p, { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + dy * t }));
    }
    return best;
  }

  _onFix() {
    if (this.state === 'waitOutside' && !this._indoor()) { this._route(); return; }
    if (this.state !== 'guide') return;
    const now = performance.now();
    if (this.pos.acc > 40) {
      if (now - (this.weakAt || 0) > 30000) { this.weakAt = now; this.say('Segnale GPS debole, fai attenzione.'); }
      return;
    }
    const step = this.steps[this.i];
    if (!step) return;
    const d = meters(this.pos, step);
    this.min = Math.min(this.min, d);
    const where = step.name ? ` in ${step.name}` : '';
    if (step.type === 'arrive' && d <= 15) { this.say('Sei arrivato a destinazione.'); this.stop(); return; }
    this.off = this._offLine() > 40 ? this.off + 1 : 0;
    if (this.off >= 3 && now - this.routedAt > 15000) { this._route(); return; }
    if (step.type !== 'arrive' && this.min <= 15 && d > this.min + 15) {
      // Fuori dal percorso: ha tirato dritto. Sul percorso: ha già girato bene
      if (this._offLine() <= 12) this._next(this.i + 1);
      else if (this.say(`Hai superato la svolta. Torna indietro e ${step.turn}.`)) { this.min = d; this.warned = true; }
      return;
    }
    if (step.type !== 'arrive' && d <= 12) {
      if (this.say(`Ora ${step.turn}${where}.`)) this._next(this.i + 1);
    } else if (step.type !== 'arrive' && !this.warned && d <= 35) {
      this.warned = this.say(`Tra ${approx(d)} ${step.turn}${where}.`);
    } else if (step.type !== 'arrive' && this.min < 25 && d > this.min + 15) {
      this._next(this.i + 1);
    } else if (d > this.min + 30) {
      if (this.say('Stai andando nella direzione sbagliata. Girati.')) this.min = d;
    } else if (now - this.spokeAt > 90000) {
      this.spokeAt = now;
      this.status();
    }
  }

  status() {
    const step = this.steps?.[this.i];
    if (this.state !== 'guide' || !step || !this.pos) return this.say('La navigazione non è attiva.');
    const next = step.type === 'arrive' ? 'arrivi a destinazione' : step.turn;
    return this.say(`Continua. Tra ${approx(meters(this.pos, step))} ${next}.`);
  }
}
