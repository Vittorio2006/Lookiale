/**
 * Regia unica: decide per ogni segnale se dirlo, suonare o tacere.
 * kind: danger (veicolo, ostacolo pericoloso), light (semaforo), object (oggetti), service (torcia e simili).
 * Ritorna: speak | beep (bip lenti) | stop (bip rapidi) | drop | wait.
 */
export function decide(kind, ctx = {}) {
  const { reading, scanning, navigating, listening, speaking, central, near } = ctx;
  if (kind === 'danger') return reading ? 'stop' : 'speak';
  if (kind === 'light') return reading ? 'drop' : 'speak';
  if (kind === 'service') return reading || scanning || listening || speaking ? 'wait' : 'speak';
  if (reading) return 'drop';
  if (navigating || listening || scanning) return central && near ? 'beep' : 'drop';
  return 'speak';
}
