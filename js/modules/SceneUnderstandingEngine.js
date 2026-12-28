/**
 * Lookiale v4.2.0 — SceneUnderstandingEngine
 * Sintetizza la scena corrente in ordine di prossimità relativa (NEAR -> MID -> FAR),
 * senza mai dichiarare distanze metriche non calibrabili in metri.
 */

import { PROXIMITY_ZONES } from './SpatialAnalyzer.js';

export class SceneUnderstandingEngine {
  getSceneSignature(evaluations = []) {
    if (!evaluations.length) return 'empty';
    const top = [...evaluations]
      .sort((a, b) => (b.spatial.proximityScore ?? 0) - (a.spatial.proximityScore ?? 0))
      .slice(0, 4)
      .map((ev) => {
        const lane = ev.spatial.normX < 0.34 ? 'L' : (ev.spatial.normX > 0.66 ? 'R' : 'C');
        const tl = ev.track.metadata?.trafficLight?.state || '';
        const pz = ev.spatial.proximityZone || 'FAR';
        return `${ev.track.className}:${pz}:${lane}:${tl}`;
      });
    return top.sort().join('|');
  }

  summarize(evaluations = []) {
    if (!evaluations.length) {
      return 'Percorso libero davanti a te. Nessun ostacolo rilevato al momento.';
    }

    const sorted = [...evaluations].sort((a, b) => (b.spatial.proximityScore ?? 0) - (a.spatial.proximityScore ?? 0));
    const lanes = { sinistra: [], davanti: [], destra: [] };
    const trafficLights = [];
    const roadSigns = [];

    for (const ev of sorted) {
      const tl = ev.track.metadata?.trafficLight;
      if (tl && tl.state && tl.state !== 'unknown') {
        trafficLights.push(`${tl.labelIt} ${ev.spatial.zone}`);
      }
      const rs = ev.track.metadata?.roadSign;
      if (rs && rs.type && rs.type !== 'unknown') {
        roadSigns.push(`${rs.labelIt} ${ev.spatial.zone}`);
      }

      if (ev.spatial.normX < 0.34) lanes.sinistra.push(ev);
      else if (ev.spatial.normX > 0.66) lanes.destra.push(ev);
      else lanes.davanti.push(ev);
    }

    const parts = [];
    if (trafficLights.length) parts.push(`Rilevato ${trafficLights[0]}.`);
    if (roadSigns.length) parts.push(`Presente ${roadSigns[0]}.`);

    if (lanes.davanti.length) {
      const top = lanes.davanti[0];
      parts.push(`Davanti: ${top.spatial.labelIt} ${top.spatial.proximityLabelIt}.`);
    } else {
      parts.push('Corridoio centrale libero.');
    }

    if (lanes.sinistra.length) {
      parts.push(`A sinistra: ${lanes.sinistra[0].spatial.labelIt} ${lanes.sinistra[0].spatial.proximityLabelIt}.`);
    }
    if (lanes.destra.length) {
      parts.push(`A destra: ${lanes.destra[0].spatial.labelIt} ${lanes.destra[0].spatial.proximityLabelIt}.`);
    }

    return parts.join(' ');
  }

  answerQuestion(rawQuestion, context = {}) {
    const q = String(rawQuestion || '').toLowerCase();
    const evaluations = context.evaluations || [];
    const lastOcr = context.lastOcr || '';
    const pointedEv = context.pointedEvaluation || null;

    if (/libero|posso passare|sicuro|strada libera/.test(q)) {
      const redLight = evaluations.find((e) => e.track.metadata?.trafficLight?.state === 'red');
      if (redLight) {
        return `Fermo: c'è un semaforo rosso ${redLight.spatial.zone}.`;
      }
      const hazards = evaluations
        .filter((e) => e.spatial.inWalkPath && e.spatial.hazardCategory !== 'tabletop_or_handheld' && e.spatial.proximityZone !== PROXIMITY_ZONES.FAR)
        .sort((a, b) => (b.spatial.proximityScore ?? 0) - (a.spatial.proximityScore ?? 0));
      if (!hazards.length) {
        return 'Sì, il passaggio davanti a te sembra libero al momento.';
      }
      const nearest = hazards[0];
      return `Attenzione, davanti hai ${nearest.spatial.labelIt} ${nearest.spatial.proximityLabelIt}.`;
    }

    if (/semafor/.test(q)) {
      const light = evaluations.find((e) => e.track.className === 'traffic light');
      if (!light) return 'Non vedo nessun semaforo in questo momento.';
      const tl = light.track.metadata?.trafficLight;
      const status = tl && tl.state !== 'unknown' ? tl.labelIt : 'semaforo non leggibile';
      return `${status} ${light.spatial.zone}, ${light.spatial.proximityLabelIt}.`;
    }

    if (/quant[aei].*person|gente|folla/.test(q)) {
      const people = evaluations.filter((e) => e.track.className === 'person');
      if (!people.length) return 'Non vedo persone davanti a te.';
      if (people.length === 1) return `Vedo una persona ${people[0].spatial.zone}, ${people[0].spatial.proximityLabelIt}.`;
      return `Vedo ${people.length} persone nell'inquadratura.`;
    }

    if (/vicin|distanz|dista|davanti/.test(q)) {
      if (!evaluations.length) return 'Nessun ostacolo rilevato.';
      const nearest = [...evaluations].sort((a, b) => (b.spatial.proximityScore ?? 0) - (a.spatial.proximityScore ?? 0))[0];
      return `L'elemento più vicino è ${nearest.spatial.labelIt} ${nearest.spatial.zone}, ${nearest.spatial.proximityLabelIt}.`;
    }

    if (/sinistra/.test(q)) {
      const left = evaluations
        .filter((e) => e.spatial.normX < 0.38)
        .sort((a, b) => (b.spatial.proximityScore ?? 0) - (a.spatial.proximityScore ?? 0));
      if (!left.length) return 'A sinistra non vedo ostacoli.';
      return `A sinistra c'è ${left[0].spatial.labelIt} ${left[0].spatial.proximityLabelIt}.`;
    }

    if (/destra/.test(q)) {
      const right = evaluations
        .filter((e) => e.spatial.normX > 0.62)
        .sort((a, b) => (b.spatial.proximityScore ?? 0) - (a.spatial.proximityScore ?? 0));
      if (!right.length) return 'A destra non vedo ostacoli.';
      return `A destra c'è ${right[0].spatial.labelIt} ${right[0].spatial.proximityLabelIt}.`;
    }

    if (/letto|scritto|ultimo testo/.test(q)) {
      return lastOcr ? `L'ultimo testo letto è: ${lastOcr}` : 'Non ho ancora letto nessun testo recente.';
    }

    if (/indic/.test(q)) {
      if (pointedEv) {
        return `Stai indicando ${pointedEv.spatial.labelIt}, ${pointedEv.spatial.proximityLabelIt}.`;
      }
      return 'Non vedo un dito che indica un oggetto riconosciuto al momento.';
    }

    return this.summarize(evaluations);
  }
}
