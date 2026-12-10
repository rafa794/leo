/**
 * «Desenfoque de movimiento» (CapCut style frame echo): the clip's picture is blended with its neighbouring frames.
 * Each clip keeps a short history of its own coloured frames (the output of the WebGL colour pass), and the frame on
 * screen is a weighted average of a few of them, picked at FIXED time offsets — so a phone that drops frames in the
 * preview and an export at 60 fps blend the same moments. Only 2D drawImage calls (GPU-composited, no readback).
 *
 * Limits (honest): the history is built while playing / exporting, so right after a jump (scrub, seek) the picture is
 * shown without echoes until a few frames have played. «Hacia delante» / «Ambas» need frames that come later, so the
 * picture is shown slightly late (at most the trail length, ≤ 0.2 s; ≤ 0.1 s for «Ambas»).
 */
import type { ClipEffect } from '../types';

export type EchoDir = 'both' | 'fwd' | 'back';

/** longest trail (Desenfoque 100), seconds */
export const MAX_SPAN = 0.2;

export interface EchoPlan {
  /** how far back (seconds) the main picture is taken from */
  base: number;
  /** the echoes: how far back each one is, and its weight against the main picture (1) */
  echoes: { at: number; w: number }[];
}

/** Which past moments to blend for these settings (pure: also used by the unit test). */
export function echoPlan(fx: Pick<ClipEffect, 'intensity' | 'mix' | 'dir' | 'times'>): EchoPlan {
  const span = (Math.max(0, Math.min(100, fx.intensity)) / 100) * MAX_SPAN;
  const mix = Math.max(0, Math.min(100, fx.mix ?? 60)) / 100;
  const n = Math.max(1, Math.min(4, Math.round(fx.times ?? 2)));
  const dir = fx.dir ?? 'back';
  if (span <= 0 || mix <= 0) return { base: 0, echoes: [] };
  const w = (k: number) => mix * (1 - (k - 1) / (n + 1));
  const echoes: EchoPlan['echoes'] = [];
  if (dir === 'back') {
    for (let k = 1; k <= n; k++) echoes.push({ at: (span * k) / n, w: w(k) });
    return { base: 0, echoes };
  }
  if (dir === 'fwd') {
    // the picture is the one `span` ago; the echoes are the newer frames after it
    for (let k = 1; k <= n; k++) echoes.push({ at: span - (span * k) / n, w: w(k) });
    return { base: span, echoes };
  }
  const half = span / 2;
  for (let k = 1; k <= n; k++) {
    echoes.push({ at: half + (half * k) / n, w: w(k) }, { at: half - (half * k) / n, w: w(k) });
  }
  return { base: half, echoes };
}

/** Index of the frame whose time is nearest to `t` (within `tol`), or -1. */
export function nearestFrame(times: number[], t: number, tol: number): number {
  let best = -1;
  let bd = tol;
  for (let i = 0; i < times.length; i++) {
    const d = Math.abs(times[i] - t);
    if (d <= bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

/** The time jump that still counts as "playing on" (slower ones, or going back, start a new history). */
const MAX_STEP = 0.25;
const MAX_DIM = 1920;
const MAX_FRAMES = 14;

interface Frame {
  t: number;
  c: HTMLCanvasElement | OffscreenCanvas;
}
interface History {
  frames: Frame[];
  spare: (HTMLCanvasElement | OffscreenCanvas)[];
  last: number;
  used: number;
}
const histories = new Map<string, History>();
let useCounter = 0;
let out: HTMLCanvasElement | OffscreenCanvas | null = null;

function canvas(w: number, h: number) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
const ctx2d = (c: HTMLCanvasElement | OffscreenCanvas) => c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * The picture of clip `key` at timeline time `t` with the echo blended in. `image` is this frame (already coloured).
 * Returns `image` itself when there is nothing to blend yet.
 */
export function frameEcho(key: string, image: CanvasImageSource, iw: number, ih: number, t: number, fx: ClipEffect): CanvasImageSource {
  const plan = echoPlan(fx);
  const k = Math.min(1, MAX_DIM / Math.max(iw, ih, 1));
  const w = Math.max(1, Math.round(iw * k));
  const h = Math.max(1, Math.round(ih * k));
  let hs = histories.get(key);
  if (!hs) {
    hs = { frames: [], spare: [], last: -1e9, used: 0 };
    histories.set(key, hs);
    if (histories.size > 6) {
      // forget the clip not drawn for the longest time
      let old = '';
      let ou = Infinity;
      for (const [id, v] of histories) if (v.used < ou) [old, ou] = [id, v.used];
      histories.delete(old);
    }
  }
  hs.used = ++useCounter;
  const dt = t - hs.last;
  if (dt < -1e-4 || dt > MAX_STEP || (hs.frames[0] && (hs.frames[0].c.width !== w || hs.frames[0].c.height !== h))) {
    hs.spare.push(...hs.frames.map((f) => f.c));
    hs.frames = [];
  }
  // keep this frame (the same moment again, e.g. paused while moving a slider: replace it)
  const same = hs.frames.length && Math.abs(dt) <= 1e-4;
  let fr: Frame;
  if (same) fr = hs.frames[hs.frames.length - 1];
  else {
    let c = hs.spare.pop();
    if (!c || c.width !== w || c.height !== h) c = canvas(w, h);
    fr = { t, c };
    hs.frames.push(fr);
  }
  const fc = ctx2d(fr.c);
  fc.clearRect(0, 0, w, h);
  fc.drawImage(image, 0, 0, w, h);
  hs.last = t;
  // drop what no echo can reach any more
  const keep = MAX_SPAN + 0.06;
  while (hs.frames.length > MAX_FRAMES || (hs.frames.length > 1 && t - hs.frames[0].t > keep)) hs.spare.push(hs.frames.shift()!.c);
  hs.spare.length = Math.min(hs.spare.length, 3);

  if (!plan.echoes.length || hs.frames.length < 2) return image;
  const times = hs.frames.map((f) => f.t);
  const tol = 0.045; // about one frame at 24 fps on either side
  const bi = nearestFrame(times, t - plan.base, tol);
  // not enough history yet for a late picture: show the oldest one we have (the picture catches up as it plays)
  const base = bi >= 0 ? hs.frames[bi] : plan.base > 0 ? hs.frames[0] : fr;
  if (!out) out = canvas(w, h);
  if (out.width !== w || out.height !== h) [out.width, out.height] = [w, h];
  const o = ctx2d(out);
  o.save();
  o.globalCompositeOperation = 'copy';
  o.globalAlpha = 1;
  o.drawImage(base.c, 0, 0);
  o.globalCompositeOperation = 'source-over';
  let total = 1;
  for (const e of plan.echoes) {
    const i = nearestFrame(times, t - e.at, tol);
    if (i < 0 || hs.frames[i] === base) continue;
    total += e.w;
    o.globalAlpha = e.w / total; // running weighted average
    o.drawImage(hs.frames[i].c, 0, 0);
  }
  o.restore();
  return out;
}

/** Forget every history (e.g. a new project). */
export function clearFrameEcho() {
  histories.clear();
}
