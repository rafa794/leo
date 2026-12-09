/** Pointer drags shared by the editors (viewer, panels, colour pickers, photo tools). */

type Pt = { clientX: number; clientY: number };

/**
 * Follows one drag after a pointerdown: `move` on every pointermove, then `end` once when the pointer lifts (also on
 * pointercancel when `cancel` is set) and nothing more is heard. Listens on `window`, or on `on`: an element that
 * captured the pointer (`setPointerCapture`). Returns `stop`, which stops listening without calling `end`.
 */
export function followPointer(move: (ev: PointerEvent) => void, end?: (ev: PointerEvent) => void, { on = window, cancel = false }: { on?: EventTarget; cancel?: boolean } = {}) {
  const mv = move as EventListener;
  const up = (ev: Event) => {
    stop();
    end?.(ev as PointerEvent);
  };
  const stop = () => {
    on.removeEventListener('pointermove', mv);
    on.removeEventListener('pointerup', up);
    if (cancel) on.removeEventListener('pointercancel', up);
  };
  on.addEventListener('pointermove', mv);
  on.addEventListener('pointerup', up);
  if (cancel) on.addEventListener('pointercancel', up);
  return stop;
}

/** Where a pointer is over `el`, as 0…1 of its width / height (clamped to the element). */
export function unitPos(el: Element, ev: Pt) {
  const r = el.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) };
}
