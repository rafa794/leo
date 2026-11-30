import { isMediaClip, type Clip, type MediaClip } from '../types';
import { isGl } from './glTransition';

const MAIN_TRACK = 'main'; // (store/editor's MAIN_TRACK; not imported to keep the renderer free of the store)

/**
 * Transitions between two clips of the main track ("Transiciones").
 *
 * Stored on the FIRST clip (`clip.transition`) and centred on the cut: half before, half after. Nothing moves on the
 * timeline and the video doesn't get shorter. During the transition the first clip keeps playing its footage past
 * the cut (or holds its last frame when there's no more) and the second one starts a little earlier.
 *
 * The first 16 are plain 2D canvas work (alpha, move, clip, scale). The ~330 "gl:" ones (lib/glTransition.ts) mix
 * the two pictures in one small WebGL pass; render.ts draws both sides into their own canvases for them.
 */

export interface Transition {
  id: string;
  duration: number;
}

export const TRANSITIONS: { id: string; name: string; c: string }[] = [
  { id: 'fade', name: 'Fundido', c: 'basico' },
  { id: 'black', name: 'A negro', c: 'basico' },
  { id: 'white', name: 'A blanco', c: 'luz' },
  { id: 'slide-left', name: 'Deslizar ←', c: 'deslizar' },
  { id: 'slide-right', name: 'Deslizar →', c: 'deslizar' },
  { id: 'slide-up', name: 'Deslizar ↑', c: 'deslizar' },
  { id: 'slide-down', name: 'Deslizar ↓', c: 'deslizar' },
  { id: 'push-left', name: 'Empujar ←', c: 'deslizar' },
  { id: 'push-right', name: 'Empujar →', c: 'deslizar' },
  { id: 'push-up', name: 'Empujar ↑', c: 'deslizar' },
  { id: 'wipe-left', name: 'Barrido ←', c: 'mascara' },
  { id: 'wipe-right', name: 'Barrido →', c: 'mascara' },
  { id: 'circle', name: 'Círculo', c: 'mascara' },
  { id: 'zoom-in', name: 'Acercar', c: 'camara' },
  { id: 'zoom-out', name: 'Alejar', c: 'camara' },
  { id: 'spin', name: 'Girar', c: 'camara' },
];

/** The groups shown in the panels (like other mobile editors). */
export const TRANSITION_CATS: [string, string][] = [
  ['basico', 'Básico'],
  ['deslizar', 'Deslizar'],
  ['camara', 'Cámara'],
  ['luz', 'Luz'],
  ['desenfocar', 'Desenfocar'],
  ['mascara', 'Máscara'],
  ['3d', '3D'],
  ['falla', 'Falla'],
  ['distorsion', 'Distorsión'],
  ['creativas', 'Creativas'],
];

/** "Tendencias": a hand-picked first page. */
export const TRENDING = [
  'fade', 'gl:CrossZoom', 'gl:WindowSlices', 'gl:GlitchMemories', 'gl:Swirl', 'gl:Dreamy', 'gl:CrossWarp', 'gl:DoomMelt', 'gl:Cube', 'gl:ZoomInCircles',
  'gl:BurnThrough', 'gl:RadialWipe', 'gl:DirectionalWarp', 'gl:Ripple', 'gl:Pixelize', 'gl:Bounce', 'gl:FilmBurn', 'gl:Overexposure', 'gl:Kaleidoscope',
  'gl:Wind', 'gl:HeartWipe', 'gl:Mosaic', 'gl:PolkaDotsCurtain', 'gl:StereoViewer', 'gl:Morph', 'gl:LuminanceMelt', 'gl:WarpSpeed', 'gl:PuzzleCube',
  'circle', 'spin', 'push-left', 'white',
];

export const isTransition = (id: string) => isGl(id) || TRANSITIONS.some((t) => t.id === id);

export const DEFAULT_TRANSITION: Transition = { id: 'fade', duration: 0.6 };
export const MIN_TRANSITION = 0.1;
export const MAX_TRANSITION = 3;

export interface Side {
  id: string;
  /** half the transition, in seconds */
  h: number;
  /** the cut (end of the first clip) */
  cut: number;
}

export interface Windows {
  /** a transition into this clip (from the one before) */
  pre?: Side;
  /** a transition out of this clip (into the next one) */
  post?: Side;
}

const cache = new WeakMap<Clip[], Map<string, Windows>>();

/** Transition windows of the main-track clips (by clip id). */
export function transitionWindows(clips: Clip[]): Map<string, Windows> {
  const hit = cache.get(clips);
  if (hit) return hit;
  const out = new Map<string, Windows>();
  const main = clips.filter((c) => c.trackId === MAIN_TRACK && isMediaClip(c) && c.type !== 'audio').sort((a, b) => a.start - b.start) as MediaClip[];
  for (let i = 0; i < main.length - 1; i++) {
    const a = main[i];
    const b = main[i + 1];
    const tr = a.transition;
    if (!tr || !isTransition(tr.id)) continue;
    const cut = a.start + a.duration;
    if (Math.abs(b.start - cut) > 0.02) continue; // not touching
    const h = Math.max(0, Math.min(tr.duration / 2, a.duration / 2, b.duration / 2));
    if (h < 0.02) continue;
    const side = { id: tr.id, h, cut };
    out.set(a.id, { ...out.get(a.id), post: side });
    out.set(b.id, { ...out.get(b.id), pre: side });
  }
  cache.set(clips, out);
  return out;
}

/** Is this main-track clip on screen at time t (its own time, or inside a transition)? */
export function visibleWindow(c: Clip, w: Windows | undefined): [number, number] {
  return [c.start - (w?.pre?.h ?? 0), c.start + c.duration + (w?.post?.h ?? 0)];
}

/** Which side of a transition this clip is playing at time t, and how far along it is (0 → 1). */
export function transitionState(w: Windows | undefined, t: number): { id: string; role: 'out' | 'in'; p: number } | null {
  if (!w) return null;
  const s = w.post && t >= w.post.cut - w.post.h ? { side: w.post, role: 'out' as const } : w.pre && t < w.pre.cut + w.pre.h ? { side: w.pre, role: 'in' as const } : null;
  if (!s) return null;
  const p = Math.max(0, Math.min(1, (t - (s.side.cut - s.side.h)) / (2 * s.side.h)));
  return { id: s.side.id, role: s.role, p };
}

export const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/**
 * Sets up the canvas before drawing one side of a transition (call inside save / restore).
 * Returns the opacity to draw it with, or 0 to skip it. The first clip is drawn before the second.
 */
export function beginSide(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, W: number, H: number, id: string, role: 'out' | 'in', p: number): number {
  const e = ease(p);
  const out = role === 'out';
  const zoomAt = (k: number) => {
    ctx.translate(W / 2, H / 2);
    ctx.scale(k, k);
    ctx.translate(-W / 2, -H / 2);
  };
  switch (id) {
    case 'fade':
      return out ? 1 : e;
    default:
      if (isGl(id)) return out ? 1 : e; // a GL one that can't be drawn: cross-fade
    case 'black':
    case 'white':
      return out ? 1 : p < 0.5 ? 0 : 1;
    case 'slide-left':
      if (!out) ctx.translate(W * (1 - e), 0);
      return 1;
    case 'slide-right':
      if (!out) ctx.translate(-W * (1 - e), 0);
      return 1;
    case 'slide-up':
      if (!out) ctx.translate(0, H * (1 - e));
      return 1;
    case 'slide-down':
      if (!out) ctx.translate(0, -H * (1 - e));
      return 1;
    case 'push-left':
      ctx.translate(out ? -W * e : W * (1 - e), 0);
      return 1;
    case 'push-right':
      ctx.translate(out ? W * e : -W * (1 - e), 0);
      return 1;
    case 'push-up':
      ctx.translate(0, out ? -H * e : H * (1 - e));
      return 1;
    case 'wipe-left':
      if (!out) {
        ctx.beginPath();
        ctx.rect(W * (1 - e), 0, W * e + 1, H);
        ctx.clip();
      }
      return 1;
    case 'wipe-right':
      if (!out) {
        ctx.beginPath();
        ctx.rect(0, 0, W * e, H);
        ctx.clip();
      }
      return 1;
    case 'circle':
      if (!out) {
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, (e * Math.hypot(W, H)) / 2 + 0.5, 0, Math.PI * 2);
        ctx.clip();
      }
      return 1;
    case 'zoom-in':
      if (out) zoomAt(1 + 0.6 * e);
      else zoomAt(1.4 - 0.4 * e);
      return out ? 1 : e;
    case 'zoom-out':
      if (out) zoomAt(1 - 0.35 * e);
      else zoomAt(0.65 + 0.35 * e);
      return out ? 1 : e;
    case 'spin': {
      const a = out ? e * Math.PI : (1 - e) * -Math.PI;
      const k = out ? 1 - 0.8 * e : 0.2 + 0.8 * e;
      ctx.translate(W / 2, H / 2);
      ctx.rotate(a);
      ctx.scale(k, k);
      ctx.translate(-W / 2, -H / 2);
      return out ? 1 - e * 0.5 : e;
    }
  }
  return 1;
}

/** Overlays drawn after a side (the "to black / to white" colour). */
export function endSide(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, W: number, H: number, id: string, role: 'out' | 'in', p: number) {
  if (id !== 'black' && id !== 'white') return;
  const a = role === 'out' ? Math.min(1, p * 2) : Math.min(1, (1 - p) * 2);
  if (role === 'in' && p < 0.5) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = a;
  ctx.fillStyle = id === 'black' ? '#000' : '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}
