import { useEffect, useRef, useState } from 'react';
import { drawText } from '../lib/textDraw';
import { onFontLoaded } from '../lib/fonts';
import type { TextClip, TextStyle } from '../types';
import { textScene } from './textThumbs';
import { useInView } from './AnimatedThumb';

/**
 * A text template / effect tile drawn LIVE by the real renderer on its own small canvas (item 31): every tile on
 * screen appears in the same frame (no one-after-another cascade), animated ones move at ~30 fps from one shared
 * clock, and a tile that leaves the screen gives its canvas memory back. Still looks are drawn once.
 */

type Tile = { cv: HTMLCanvasElement; clip: TextClip; cycle: number; inDur: number; loop: boolean; drawn: number };
const tiles = new Set<Tile>();
let raf = 0;
let last = 0;
const t0 = performance.now();
function frame(now: number) {
  raf = tiles.size ? requestAnimationFrame(frame) : 0;
  if (now - last < 31) return; // ~30 fps is plenty for a thumbnail and halves the work
  last = now;
  const sec = (now - t0) / 1000;
  for (const tl of tiles) {
    const t = tl.cycle ? sec % tl.cycle : 0;
    // a still look, or the hold after an entrance: draw once
    const phase = !tl.cycle ? -1 : !tl.loop && t > tl.inDur ? -2 : t;
    if (phase < 0 && tl.drawn === phase) continue;
    tl.drawn = phase;
    const ctx = tl.cv.getContext('2d');
    if (!ctx) continue;
    ctx.clearRect(0, 0, tl.cv.width, tl.cv.height);
    drawText(ctx, tl.cv.width, tl.cv.height, tl.clip, phase === -1 ? 50 : phase === -2 ? tl.inDur + 0.3 : t);
  }
}
function add(tl: Tile) {
  tiles.add(tl);
  last = 0; // a tile that just showed up is drawn on the very next frame, with the others
  raf ||= requestAnimationFrame(frame);
}

export default function LiveTextThumb({ text, style, anim, size = 88, maxFs }: { text: string; style: Partial<TextStyle>; anim?: TextClip['anim']; size?: number; maxFs?: number }) {
  const [ref, on] = useInView<HTMLSpanElement>();
  const cv = useRef<HTMLCanvasElement>(null);
  const [fontV, setFontV] = useState(0);
  const key = JSON.stringify([text, style, anim]);
  useEffect(() => {
    const el = cv.current;
    if (!on || !el) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    el.width = el.height = Math.round(size * dpr);
    const { clip, ready } = textScene(text, style, anim, size, size, maxFs);
    const inDur = anim?.in?.dur ?? 0;
    const loopDur = anim?.loop ? (anim.loop.dur ?? 1.2) : 0;
    const cycle = inDur || loopDur ? inDur + (loopDur ? loopDur * Math.max(1, Math.round(2 / loopDur)) : 1.4) : 0;
    const tl: Tile = { cv: el, clip, cycle, inDur, loop: !!loopDur, drawn: 0 };
    add(tl);
    // its font may still be on the way: build it again once it lands (debounced, galleries load many)
    let tm = 0;
    const off = ready ? () => {} : onFontLoaded(() => (clearTimeout(tm), (tm = window.setTimeout(() => setFontV((v) => v + 1), 200))));
    return () => {
      clearTimeout(tm);
      off();
      tiles.delete(tl);
      el.width = el.height = 0; // off screen: give the memory back
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, key, size, maxFs, fontV]);
  return (
    <span ref={ref} className="at-wrap live-thumb">
      <canvas ref={cv} />
    </span>
  );
}
