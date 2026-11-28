import { prefs } from '../store/prefs';

/** "Exportación terminada": two soft notes (made here, no sound file) and a short buzz on phones. */
export function exportDoneChime() {
  if (!prefs().exportSound) return;
  try {
    navigator.vibrate?.([40, 60, 40]);
  } catch {
    /* no vibration here */
  }
  try {
    const ctx = new AudioContext();
    const t0 = ctx.currentTime + 0.02;
    [880, 1318.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      const t = t0 + i * 0.14;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.5);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    /* no audio */
  }
}
