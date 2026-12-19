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

const noop = () => {};
/**
 * Ref for a drag-only handle (panel / timeline grips): gives it a native click listener so Android's touch adjustment
 * counts it as tappable. React's listeners live on the root, so without this a near-miss snaps to a nearby button.
 */
export const tapTarget = (el: HTMLElement | null) => el?.addEventListener('click', noop);

/** Where a pointer is over `el`, as 0…1 of its width / height (clamped to the element). */
export function unitPos(el: Element, ev: Pt) {
  const r = el.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) };
}

type Size = { w: number; h: number };
type Off = { x: number; y: number };

/**
 * Drag a picture (`src` size) that covers a `frame`-sized canvas to choose what shows (Portada on both editors): `set`
 * gets the offset, −1…1 on each axis (0 on an axis where the picture has no room to move). Captures the pointer;
 * `cancel` also ends on pointercancel.
 */
export function panCover(e: Pt & { currentTarget: Element; pointerId: number }, src: Size, frame: Size, from: Off, set: (o: Off) => void, cancel = false) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  const k = Math.max(frame.w / src.w, frame.h / src.h);
  // how far the picture can move in each direction, in screen pixels
  const roomX = ((src.w * k - frame.w) / frame.w) * r.width;
  const roomY = ((src.h * k - frame.h) / frame.h) * r.height;
  const { clientX: x0, clientY: y0 } = e;
  el.setPointerCapture(e.pointerId);
  followPointer(
    (ev) =>
      set({
        x: roomX > 1 ? Math.max(-1, Math.min(1, from.x + ((ev.clientX - x0) * 2) / roomX)) : 0,
        y: roomY > 1 ? Math.max(-1, Math.min(1, from.y + ((ev.clientY - y0) * 2) / roomY)) : 0,
      }),
    undefined,
    { on: el, cancel },
  );
}
