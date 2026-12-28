/** Navigatore sovrapposto alla fotocamera a tutto schermo. */
import { meters } from './Navigator.js';

const fmt = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(m / 5) * 5} m`);
const HELP = 'Se non compare la richiesta, la posizione è bloccata. iPhone: Impostazioni > Privacy > Localizzazione, attivala anche per Safari. Android: tocca il lucchetto accanto all’indirizzo > Autorizzazioni > Posizione, e attiva il GPS. Poi ricarica.';

export function askLocation(onOk, onFail) {
  navigator.geolocation?.getCurrentPosition(() => onOk?.(), (e) => onFail?.(e), { enableHighAccuracy: true, timeout: 20000 });
}

export class NavUI {
  constructor(nav) {
    this.nav = nav;
    this.panel = document.createElement('section');
    this.panel.id = 'navPanel';
    this.panel.hidden = true;
    this.panel.setAttribute('aria-label', 'Navigatore');
    this.panel.innerHTML = `<div class="nav-map"></div>
      <div class="nav-turn"><svg viewBox="0 0 24 24" aria-hidden="true"><path></path></svg><div><strong></strong><span></span></div></div>
      <div class="nav-sheet"><div class="nav-info"><strong></strong><p></p></div>
        <form class="nav-form"><input type="search" placeholder="Via, città o luogo" aria-label="Destinazione" enterkeyhint="search"><button>Cerca</button></form>
        <div class="nav-actions"><button type="button" class="nav-main"></button><button type="button" class="nav-alt"></button></div></div>`;
    document.body.appendChild(this.panel);
    // Tocchi e tasti sul navigatore non devono attivare le scorciatoie dell'app
    this.panel.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.panel.addEventListener('keydown', (e) => e.stopPropagation());
    const q = (s) => this.panel.querySelector(s);
    [this.mapBox, this.turn, this.path, this.dist, this.action, this.title, this.text, this.form, this.input, this.main, this.alt] =
      ['.nav-map', '.nav-turn', 'path', '.nav-turn strong', '.nav-turn span', '.nav-info strong', '.nav-info p', 'form', 'input', '.nav-main', '.nav-alt'].map(q);
    this.follow = true;
    const button = (cls, label, path, onClick) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: cls });
      b.setAttribute('aria-label', label);
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
      for (const type of ['pointerdown', 'mousedown', 'touchstart', 'dblclick']) b.addEventListener(type, (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      this.mapBox.appendChild(b);
      return b;
    };
    button('nav-expand', 'Ingrandisci o riduci la mappa', 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', () => {
      this.mapBox.classList.toggle('big');
      this.map?.invalidateSize();
    });
    this.recenter = button('nav-recenter', 'Torna alla mia posizione', 'M12 2v4M12 18v4M2 12h4M18 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', () => {
      this.follow = true;
      this.recenter.hidden = true;
      this._drawMap();
    });
    this.recenter.hidden = true;
    // Appena l'utente sposta o ingrandisce la mappa, smette di ricentrarla
    const free = () => { this.follow = false; this.recenter.hidden = false; };
    this.mapBox.addEventListener('wheel', free, { passive: true });
    this.mapBox.addEventListener('pointerdown', free);
    this.mapBox.addEventListener('touchstart', free, { passive: true });
    this.main.onclick = () => this.onMain?.();
    this.alt.onclick = () => this.onAlt?.();
    this.form.onsubmit = (e) => {
      e.preventDefault();
      const value = this.input.value.trim();
      if (value) { this.input.value = ''; this.input.blur(); nav.request(value); }
    };
    this.mode = '';
    setInterval(() => this.render(), 500);
  }

  _buttons(main, onMain, alt, onAlt) {
    Object.assign(this, { onMain, onAlt });
    for (const [b, label] of [[this.main, main], [this.alt, alt]]) {
      b.hidden = !label;
      if (label && b.textContent !== label) b.textContent = label;
    }
  }

  _show(title, text) {
    for (const [el, v] of [[this.title, title], [this.text, text]]) if (el.textContent !== v) el.textContent = v;
  }

  render() {
    const n = this.nav;
    if (n.state === 'again' && !n.awaitingDestination) n.stop();
    const mode = n.denied ? 'denied' : n.state;
    this.panel.hidden = mode === 'idle';
    this.panel.dataset.mode = mode;
    const guiding = mode === 'guide';
    this.turn.hidden = !guiding;
    this.form.hidden = mode !== 'again';
    if (guiding !== document.body.classList.contains('nav-guide')) {
      document.body.classList.toggle('nav-guide', guiding);
      if (guiding) this._loadMap();
    }
    const stop = () => n.stop();
    if (mode === 'denied') {
      this._show('Serve la posizione', this.help || 'Tocca il pulsante e scegli Consenti.');
      this._buttons('Consenti la posizione', () => askLocation(
        () => { n.denied = false; n.request(n.query); },
        () => { this.help = HELP; }
      ), 'Annulla', stop);
    } else if (mode === 'confirm') {
      const o = n.options[0];
      this._show(o.label, `${fmt(o.dist)} in linea d’aria. Vuoi andarci?`);
      this._buttons('Indicazioni', () => n.answer(true), 'No, cambia', () => n.answer(false));
    } else if (mode === 'again') {
      this._show('Dove vuoi andare?', 'Dillo a voce oppure scrivilo.');
      this._buttons('', null, 'Annulla', stop);
    } else if (mode === 'waitOutside') {
      this._show('Esci all’aperto', 'La guida parte appena sei fuori.');
      this._buttons('Sono fuori', () => n.outside(), 'Annulla', stop);
    } else if (mode === 'search' || mode === 'routing') {
      this._show(mode === 'search' ? 'Cerco la destinazione' : 'Calcolo il percorso', 'Un momento.');
      this._buttons('', null, 'Annulla', stop);
    } else if (guiding) {
      this._guide();
      this._buttons('Ripeti', () => n.status(), 'Esci', stop);
    }
  }

  _guide() {
    const n = this.nav;
    const step = n.steps[n.i];
    if (!step || !n.pos) return;
    const arrive = step.type === 'arrive';
    const turn = arrive ? 'Arrivo a destinazione' : step.turn[0].toUpperCase() + step.turn.slice(1);
    const icon = arrive ? 'M6 21V4h12l-3 4.500 3 4.500H6'
      : /sinistra/.test(turn) ? 'M19 21v-8a3 3 0 0 0-3-3H5m5-5-5 5 5 5'
        : /destra/.test(turn) ? 'M5 21v-8a3 3 0 0 1 3-3h11m-5-5 5 5-5 5'
          : 'M17 21V9a5 5 0 0 0-10 0v8m-4-4 4 4 4-4';
    if (this.path.getAttribute('d') !== icon) this.path.setAttribute('d', icon);
    let near = 0;
    n.line.forEach((p, i) => { if (meters(n.pos, p) < meters(n.pos, n.line[near])) near = i; });
    let left = meters(n.pos, n.line[near]);
    for (let i = near + 1; i < n.line.length; i += 1) left += meters(n.line[i - 1], n.line[i]);
    const min = Math.max(1, Math.round(left / 75));
    const eta = new Date(Date.now() + min * 60000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    this.dist.textContent = fmt(meters(n.pos, step));
    this.action.textContent = step.name ? `${turn}, ${step.name}` : turn;
    this._show(`${min} min`, `${fmt(left)}, arrivo alle ${eta}`);
    this._drawMap();
  }

  /** Mappa a immagini (OpenStreetMap, con edifici): non usa la scheda grafica, che serve al riconoscimento. */
  async _loadMap() {
    this.loading ||= (async () => {
      const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL('../../lib/leaflet.css', import.meta.url).href });
      const js = Object.assign(document.createElement('script'), { src: new URL('../../lib/leaflet.js', import.meta.url).href });
      document.head.append(css, js);
      await new Promise((ok, fail) => { js.onload = ok; js.onerror = fail; });
      const L = window.L;
      this.map = L.map(this.mapBox, { zoomControl: false }).setView([0, 0], 18);
      this.map.attributionControl.setPrefix(false);
      this.casing = L.polyline([], { color: '#1558b0', weight: 11 }).addTo(this.map);
      this.route = L.polyline([], { color: '#4285f4', weight: 7 }).addTo(this.map);
      this.me = L.circleMarker([0, 0], { radius: 9, color: '#fff', weight: 4, fillColor: '#4285f4', fillOpacity: 1 }).addTo(this.map);
      this.end = L.circleMarker([0, 0], { radius: 9, color: '#fff', weight: 3, fillColor: '#ea4335', fillOpacity: 1 }).addTo(this.map);
      await this._addBase(L).catch(() => {
        // Ripiego: immagini standard di OpenStreetMap
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(this.map);
      });
    })().catch(() => { this.loading = null; });
    await this.loading;
    this.map?.invalidateSize();
  }

  /** Mappa disegnata su canvas (senza GPU) dai dati vettoriali OpenFreeMap, con uno stile pulito. */
  async _addBase(L) {
    const info = await (await fetch('https://tiles.openfreemap.org/planet')).json();
    await new Promise((ok, fail) => {
      const js = Object.assign(document.createElement('script'), { src: new URL('../../lib/protomaps-leaflet.js', import.meta.url).href, onload: ok, onerror: fail });
      document.head.append(js);
    });
    const P = window.protomapsL;
    const only = (...classes) => (z, f) => classes.includes(f.props.class);
    const area = (dataLayer, fill, extra = {}, filter) => ({ dataLayer, filter, symbolizer: new P.PolygonSymbolizer({ fill, ...extra }) });
    const road = (color, width, filter) => ({ dataLayer: 'transportation', filter, symbolizer: new P.LineSymbolizer({ color, width, lineCap: 'round', lineJoin: 'round' }) });
    const minor = only('minor', 'service', 'track');
    const middle = only('secondary', 'tertiary');
    const major = only('motorway', 'trunk', 'primary');
    const label = (dataLayer, Symbolizer, size, fill) => ({ dataLayer, symbolizer: new Symbolizer({ labelProps: ['name'], fill, stroke: '#ffffff', width: 3, font: `500 ${size}px Roboto, system-ui, sans-serif` }) });
    P.leafletLayer({
      url: info.tiles[0],
      maxDataZoom: 14,
      maxZoom: 19,
      backgroundColor: '#f5f3ef',
      attribution: '© OpenStreetMap, OpenFreeMap',
      paintRules: [
        area('landcover', '#d3ecc8', {}, only('grass', 'wood', 'farmland')),
        area('park', '#c3e6b5'),
        area('water', '#a5d3f7'),
        area('building', '#e3ded6', { stroke: '#cbc4b8', width: 1 }),
        road('#d9d5cd', 11, minor), road('#d3cec4', 15, middle), road('#e9b949', 18, major),
        road('#d9d5cd', 3, only('path')),
        road('#ffffff', 8, minor), road('#ffffff', 12, middle), road('#fde293', 14, major)
      ],
      labelRules: [
        label('transportation_name', P.LineLabelSymbolizer, 12, '#4a4f55'),
        label('poi', P.CenteredTextSymbolizer, 11, '#8a5a2b')
      ]
    }).addTo(this.map);
  }

  _drawMap() {
    const n = this.nav;
    if (!this.map || !this.end || !n.pos) return;
    if (this.line !== n.line) {
      this.line = n.line;
      this.follow = true;
      this.recenter.hidden = true;
      const points = n.line.map((p) => [p.lat, p.lon]);
      this.casing.setLatLngs(points);
      this.route.setLatLngs(points);
      this.end.setLatLng([n.dest.lat, n.dest.lon]);
    }
    this.me.setLatLng([n.pos.lat, n.pos.lon]);
    if (this.follow) this.map.setView([n.pos.lat, n.pos.lon], this.map.getZoom() || 18, { animate: false });
  }
}
