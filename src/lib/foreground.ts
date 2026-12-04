/**
 * "The user is doing something live" (dragging the playhead or playing): background work (filmstrips, waveforms…)
 * must give the decoder and the CPU back at once, or the preview stutters right after importing a video.
 * The player reports it; background loops `await whenFree()` between their steps.
 */
let scrubbing = false;
let playing = false;
let lastBusy = 0;
const waiters: (() => void)[] = [];

export const userBusy = () => scrubbing || playing;

function changed() {
  if (userBusy()) {
    lastBusy = performance.now();
    return;
  }
  lastBusy = performance.now();
  // a short breather after the finger lifts (you often drag again straight away)
  setTimeout(() => {
    if (userBusy() || performance.now() - lastBusy < 350) return;
    waiters.splice(0).forEach((w) => w());
  }, 400);
}

export function setForeground(kind: 'scrub' | 'play', on: boolean) {
  if (kind === 'scrub') scrubbing = on;
  else playing = on;
  changed();
}

/** Resolves at once when nothing live is going on, otherwise when it stops (plus a short pause). */
export function whenFree(): Promise<void> {
  if (!userBusy() && performance.now() - lastBusy > 350) return Promise.resolve();
  return new Promise((r) => {
    waiters.push(r);
    if (!userBusy()) changed();
  });
}
