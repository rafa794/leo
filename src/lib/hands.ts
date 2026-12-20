/**
 * Work nobody is waiting for (the full-size photo after a tool closes) steps aside while a finger is on the screen or has
 * just left it. Never for long: someone who doesn't stop touching still gets it, slowly; and not at all in a hurry (an
 * export, Leo going to the background).
 */
let touching = 0, last = -1e9, hurried = 0;
if (typeof window !== 'undefined') {
  const on = (t: string, f: (e: Event) => void) => window.addEventListener(t, f, { capture: true, passive: true });
  const note = () => (last = performance.now());
  for (const t of ['touchstart', 'touchend', 'touchcancel']) on(t, (e) => ((touching = (e as TouchEvent).touches.length), note()));
  on('touchmove', note);
  on('wheel', note);
  for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'pointermove'])
    on(t, (e) => {
      const p = e as PointerEvent;
      if (p.pointerType === 'touch' || (t === 'pointermove' && !p.buttons)) return;
      touching = t === 'pointerdown' || t === 'pointermove' ? 1 : 0;
      note();
    });
}
const REST = 350, MOST = 400;
/** Waits (≤ `MOST` ms each time it is asked) while the screen is being touched. Call it between short pieces of work. */
export async function freeHands() {
  const t = performance.now();
  while (!hurried && typeof document !== 'undefined' && document.visibilityState === 'visible' && performance.now() - t < MOST && (touching > 0 || performance.now() - last < REST)) await new Promise((r) => setTimeout(r, 40));
}
/** While `job` runs nothing steps aside (somebody is waiting for it). */
export async function inAHurry<T>(job: Promise<T>): Promise<T> {
  hurried++;
  try {
    return await job;
  } finally {
    hurried--;
  }
}
