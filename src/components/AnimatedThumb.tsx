import { useEffect, useRef, useState } from 'react';
import { onFontLoaded } from '../lib/fonts';

/**
 * Shared animated tile (phone panels, items 15–19): only tiles on screen — or just around it — animate. Frames are
 * made when a tile comes into view (one tile per frame, so opening a panel never freezes) and dropped when it
 * leaves, so a long gallery doesn't keep hundreds of pictures in memory. One clock drives every tile.
 */

/* ---- one IntersectionObserver for every tile ---- */
const watchers = new Map<Element, (on: boolean) => void>();
let io: IntersectionObserver | null = null;
function observe(el: Element, cb: (on: boolean) => void) {
  if (typeof IntersectionObserver === 'undefined') {
    cb(true);
    return () => {};
  }
  io ??= new IntersectionObserver((entries) => entries.forEach((e) => watchers.get(e.target)?.(e.isIntersecting)), { rootMargin: '120px' });
  watchers.set(el, cb);
  io.observe(el);
  return () => {
    watchers.delete(el);
    io?.unobserve(el);
  };
}

/** True while the element is on screen or within ~120 px of it. */
export function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    return el ? observe(el, setOn) : undefined;
  }, []);
  return [ref, on] as const;
}

/* ---- one clock for every animated tile ---- */
const ticks = new Set<(n: number) => void>();
let timer = 0;
let n = 0;
function onTick(cb: (n: number) => void) {
  ticks.add(cb);
  if (!timer) timer = window.setInterval(() => ((n = (n + 1) % 1e6), ticks.forEach((f) => f(n))), 125);
  return () => {
    ticks.delete(cb);
    if (!ticks.size) (clearInterval(timer), (timer = 0));
  };
}

/* ---- frames are made one tile at a time ---- */
const queue: (() => void)[] = [];
let busy = false;
function enqueue(job: () => void) {
  queue.push(job);
  if (busy) return;
  busy = true;
  const run = () => {
    const j = queue.shift();
    if (!j) return void (busy = false);
    j();
    window.setTimeout(run, 16);
  };
  window.setTimeout(run, 0);
}

/**
 * `still`: the picture when not animating (or until the frames are ready) — a function = drawn only when the tile
 * shows up, and forgotten when it leaves (lazy gallery). `make`: builds the frames (called when the tile shows up).
 * `drop`: forgets them (called when it leaves). Until there is a picture, the tile shimmers (loading).
 */
export default function AnimatedThumb({ still, make, drop, className }: { still?: string | (() => string); make?: () => string[]; drop?: () => void; className?: string }) {
  const [ref, on] = useInView<HTMLSpanElement>();
  const [list, setList] = useState<string[] | null>(null);
  const [lazyStill, setLazyStill] = useState<string | null>(null);
  const [i, setI] = useState(0);
  const makeRef = useRef(make);
  makeRef.current = make;
  const dropRef = useRef(drop);
  dropRef.current = drop;
  const stillRef = useRef(still);
  stillRef.current = still;
  // a font arriving redraws the tiles on screen (they may have been drawn with the fallback font)
  const [fontV, setFontV] = useState(0);
  useEffect(() => {
    if (!on) return;
    // (debounced: a gallery's fonts arrive one after another)
    let t = 0;
    const off = onFontLoaded(() => (clearTimeout(t), (t = window.setTimeout(() => setFontV((v) => v + 1), 300))));
    return () => (clearTimeout(t), off());
  }, [on]);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    if (typeof stillRef.current === 'function') enqueue(() => alive && typeof stillRef.current === 'function' && setLazyStill(stillRef.current()));
    if (makeRef.current) enqueue(() => alive && setList(makeRef.current?.() ?? null));
    return () => {
      alive = false;
      setList(null);
      setLazyStill(null);
      dropRef.current?.();
    };
  }, [on, fontV]);
  useEffect(() => (list && list.length > 1 ? onTick((k) => setI(k % list.length)) : undefined), [list]);
  const pic = typeof still === 'function' ? lazyStill : still;
  const src = list?.length ? list[i % list.length] : pic;
  // a fixed wrapper: the observed element never changes when the picture arrives
  return (
    <span ref={ref} className={`at-wrap ${className ?? ''} ${!src && typeof still === 'function' ? 'loading' : ''}`}>
      {src ? <img src={src} alt="" draggable={false} /> : typeof still === 'function' ? null : <span className="look-none">∅</span>}
    </span>
  );
}

