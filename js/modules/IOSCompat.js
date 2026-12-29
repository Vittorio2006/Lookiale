/** iPhone/iPad: voce, microfono e audio partono solo dopo un tocco. */
export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function showStartGate(app) {
  const gate = document.createElement('button');
  gate.type = 'button';
  gate.id = 'iosGate';
  const other = /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);
  gate.innerHTML = `<strong>Tocca per avviare Lookiale</strong><span>${other
    ? 'Per usare i comandi vocali apri questa pagina con Safari.'
    : 'Poi consenti fotocamera, microfono e posizione.'}</span>`;
  gate.addEventListener('pointerdown', (e) => e.stopPropagation());
  gate.addEventListener('click', () => {
    gate.remove();
    // Queste chiamate devono avvenire subito, dentro il tocco
    const unlock = new SpeechSynthesisUtterance(' ');
    unlock.volume = 0;
    window.speechSynthesis?.speak(unlock);
    app.orchestrator.alerts.unlockAudio();
    window.DeviceMotionEvent?.requestPermission?.().catch(() => {});
    if (app.voice.supported) app.voice.start();
    app._boot();
  });
  document.body.appendChild(gate);
  gate.focus();
}
