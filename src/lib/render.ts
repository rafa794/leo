import { beginSide, ease, endSide, transitionState, transitionWindows, visibleWindow } from './transitions';
import { glMix, glReady, isGl } from './glTransition';
import type { Clip, MediaClip, ProjectSettings, Track } from '../types';
import { drawText } from './textDraw';
import { isMediaClip } from '../types';
import { cutout, cutoutPicture } from '../ai/segmenter';
import { aiFxDef, drawAiFx, isFaceFx } from './aiEffects';
import { drawFaceFx, facesFor } from './faceFx';
import { drawFxOverlay } from './fxOverlay';
import { effectDef } from './effects';
import { frameEcho } from './frameEcho';
import { animated, srcTime } from './keyframes';
import { isObjectCut, objectCut } from './objectMask';
import { colorPass, needsColorPass } from './gl';
import { stabAt } from './stabilize';
import { relightFrame } from './relight';
import { UPSCALE_FROM, upscalePass } from './upscale';
import { motionOffset } from './motionMath';
import { prefs } from '../store/prefs';
import { enterInner, frameBack, frameFront, innerPath, mapHits, shapeFramePath } from './frames';
import { drawTexture } from './textures';
import { newCanvas } from './canvas';

export interface FrameSource {
  image: CanvasImageSource;
  width: number;
  height: number;
  /** its own source time, when it isn't exactly the one asked for (dragging) */
  t?: number;
  /** `image` is a smaller copy of this photo (player.ts screenCopy): drawn instead when shown bigger than the copy */
  full?: CanvasImageSource;
  /** shown only a moment (a closed tool's stand-in until its file is made): not enlarged sharply, whose GPU set-up
   * cost ~0.1 s on the S22 for a picture replaced seconds later */
  brief?: boolean;
}

export interface HitBox {
  clipId: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

interface RenderInput {
  time: number;
  tracks: Track[];
  clips: Clip[];
  settings: ProjectSettings;
  /** key = unique leaf path (see flattenLeaves) */
  getSource: (clip: MediaClip, key: string) => FrameSource | null;
  /** canvases reused for compound clips */
  pool: Map<string, HTMLCanvasElement>;
  /** Android's native preview shows the videos / photos / background under the viewer: draw only what lies over them
   * (texts, stickers…) on a transparent canvas (lib/nativePreview.ts) */
  overNative?: boolean;
}

/** What the native preview draws itself: the main track, overlay videos and compounds. */
export const nativeDraws = (c: Clip) => c.trackId === 'main' || c.type === 'video' || c.type === 'compound';

const isActive = (c: Clip, t: number) => t >= c.start && t < c.start + c.duration;

/**
 * "Fondo → Desenfocado": the main-track picture under the playhead, filling the whole canvas, blurred and a bit
 * darker (like the blurred bars of phone editors). Same in preview and export.
 */
function drawBlurredBackground(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, W: number, H: number, input: RenderInput) {
  const main = input.clips.find((c) => c.trackId === 'main' && isMediaClip(c) && c.type !== 'audio' && c.type !== 'compound' && isActive(c, input.time));
  if (!main || !isMediaClip(main)) return;
  const src = input.getSource(main, main.id);
  if (!src?.width || !src.height) return;
  const k = Math.max(W / src.width, H / src.height) * 1.08;
  const w = src.width * k;
  const h = src.height * k;
  const amount = (input.settings.bgBlur ?? 50) / 100;
  // blurred on a ⅛-size copy (the same look, ~60× less work: it was slow on phones), kept for still pictures
  const key = `${W}x${H}|${amount}`;
  let small = blurCache.get(src.image as object);
  if (!small || small.key !== key) {
    const sw = Math.max(8, Math.round(W / 8));
    const sh = Math.max(8, Math.round(H / 8));
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(sw, sh) : newCanvas(sw, sh);
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    g.filter = `blur(${Math.max(1, Math.round((Math.max(W, H) * (0.01 + 0.05 * amount)) / 8))}px) brightness(0.85)`;
    g.drawImage(src.image, (sw - w / 8) / 2, (sh - h / 8) / 2, w / 8, h / 8);
    small = { key, canvas: c };
    const still = (typeof HTMLImageElement !== 'undefined' && src.image instanceof HTMLImageElement) || (typeof ImageBitmap !== 'undefined' && src.image instanceof ImageBitmap);
    if (still) blurCache.set(src.image as object, small);
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small.canvas as CanvasImageSource, 0, 0, W, H);
  ctx.restore();
}
const blurCache = new WeakMap<object, { key: string; canvas: OffscreenCanvas | HTMLCanvasElement }>();

/** Efectos IA on a photo, last drawn by the preview: reused while only the size changes (see drawMedia) */
const fxKept = new WeakMap<object, { sig: string; w: number; c: HTMLCanvasElement; stale: boolean; redo: number }>();
const fxStale = new Set<() => void>();
/** the kept AI effect of a photo must be drawn again at its new size (the preview redraws) */
export const onFxKeptStale = (f: () => void) => void fxStale.add(f);
let previewPool: unknown = null;
let inPreview = false;
/** the preview's canvas pool: frames drawn with it are the preview's, not an export's */
export const setPreviewPool = (p: unknown) => void (previewPool = p);

/** Draws one frame of the composition. Used by both the preview and the exporter. */
let visibleArea: { x: number; y: number; w: number; h: number } | null = null;
let visibleCanvas: unknown = null;
/** The preview's on-screen part of the canvas while the view is zoomed (null = all): the sharp upscaler only works there. */
export function setVisibleArea(v: typeof visibleArea, canvas: unknown) {
  visibleArea = v;
  visibleCanvas = canvas;
}

export function renderFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  W: number,
  H: number,
  input: RenderInput,
  path = '',
): HitBox[] {
  const { time, tracks, clips, settings, getSource, pool } = input;
  inPreview = !!previewPool && pool === previewPool;
  let hits: HitBox[] = [];
  ctx.save();
  // "Marcos" (photos): the frame first, then everything else drawn smaller inside it
  const frame = !path && settings.frame ? settings.frame : null;
  let inner: ReturnType<typeof frameBack> | null = null;
  if (frame) {
    ctx.clearRect(0, 0, W, H);
    inner = frameBack(ctx, W, H, frame);
    innerPath(ctx, inner);
    ctx.clip();
    enterInner(ctx, W, H, inner);
  }
  if (path || settings.bgStyle === 'transparent' || input.overNative) {
    if (!frame) ctx.clearRect(0, 0, W, H);
  } else {
    if (settings.bgStyle === 'gradient' && settings.bgGradient) {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, settings.bgGradient[0]);
      g.addColorStop(1, settings.bgGradient[1]);
      ctx.fillStyle = g;
    } else ctx.fillStyle = settings.background;
    ctx.fillRect(0, 0, W, H);
    if (settings.bgStyle === 'blur') drawBlurredBackground(ctx, W, H, input);
  }
  // "Marco" shape: everything after the background is cut to it
  if (!path && settings.frameShape) {
    shapeFramePath(ctx, settings.frameShape, W, H);
    ctx.clip();
  }

  // transitions between main-track clips (top level only): both clips are drawn during one
  const tw = path ? null : transitionWindows(clips);
  // bottom track first
  for (let ti = tracks.length - 1; ti >= 0; ti--) {
    const track = tracks[ti];
    if (track.hidden || track.kind === 'audio') continue;
    const onTrack = clips.filter((c) => {
      if (c.trackId !== track.id) return false;
      if (input.overNative && !path && nativeDraws(c)) return false;
      const w = tw?.get(c.id);
      if (!w) return isActive(c, time);
      const [a, b] = visibleWindow(c, w);
      return time >= a && time < b;
    });
    if (tw && onTrack.length > 1) onTrack.sort((a, b) => a.start - b.start); // the outgoing clip first, the incoming one over it
    // a WebGL transition: each side is drawn into its own canvas, then both are mixed by its program
    let pair: { id: string; p: number; out?: HTMLCanvasElement; in?: HTMLCanvasElement } | null = null;
    for (const clip of onTrack) {
      const tr = tw ? transitionState(tw.get(clip.id), time) : null;
      if (isMediaClip(clip)) {
        if (clip.type === 'audio') continue;
        let src: FrameSource | null;
        if (clip.type === 'compound') {
          if (!clip.compound || clip.compound.kind === 'audio') continue;
          // render the nested timeline into its own canvas, then treat it like a video frame
          const key = `${path}${clip.id}`;
          let canvas = pool.get(key);
          if (!canvas) {
            canvas = document.createElement('canvas');
            pool.set(key, canvas);
          }
          if (canvas.width !== W || canvas.height !== H) {
            canvas.width = W;
            canvas.height = H;
          }
          const local = clip.trimStart + (time - clip.start) * clip.speed;
          renderFrame(canvas.getContext('2d')!, W, H, { ...input, time: local, tracks: clip.compound.tracks, clips: clip.compound.clips }, `${key}/`);
          src = { image: canvas, width: W, height: H };
        } else src = getSource(clip, path + clip.id);
        if (!src) continue;
        if (tr && isGl(tr.id) && glReady(tr.id)) {
          const key = `__glt_${tr.role}`;
          let layer = pool.get(key);
          if (!layer) pool.set(key, (layer = document.createElement('canvas')));
          if (layer.width !== W || layer.height !== H) (layer.width = W), (layer.height = H);
          const lc = layer.getContext('2d')!;
          lc.fillStyle = settings.background;
          lc.fillRect(0, 0, W, H);
          drawMedia(lc, W, H, clip, src, time);
          pair ??= { id: tr.id, p: ease(tr.p) };
          pair[tr.role] = layer;
          continue;
        }
        if (tr) {
          ctx.save();
          const alpha = beginSide(ctx, W, H, tr.id, tr.role, tr.p);
          if (alpha > 0) drawMedia(ctx, W, H, clip, src, time, alpha);
          ctx.restore();
          endSide(ctx, W, H, tr.id, tr.role, tr.p);
          continue;
        }
        const hit = drawMedia(ctx, W, H, clip, src, time);
        if (hit) hits.push(hit);
      } else {
        hits.push(drawText(ctx, W, H, animated(clip, time), time)); // keyframed position, size, colours…
      }
    }
    if (pair) {
      const mixed = pair.out && pair.in ? glMix(pair.out, pair.in, W, H, pair.id, pair.p) : null;
      if (mixed) ctx.drawImage(mixed, 0, 0, W, H);
      else {
        // one side not ready yet (or no WebGL): cross-fade
        if (pair.out) ctx.drawImage(pair.out, 0, 0);
        if (pair.in) {
          ctx.globalAlpha = pair.out ? pair.p : 1;
          ctx.drawImage(pair.in, 0, 0);
          ctx.globalAlpha = 1;
        }
      }
    }
  }
  // "Texturas" (photos): light leaks, dust, paper… over the picture and its layers
  if (!path && settings.texture) drawTexture(ctx, W, H, settings.texture);
  ctx.restore();
  if (frame && inner) {
    frameFront(ctx, W, H, frame, inner);
    hits = mapHits(hits, W, H, inner);
  }
  return hits;
}

const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);
const backOut = (p: number) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);
const bounceOut = (p: number) => {
  const n = 7.5625;
  const d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
};
const elasticOut = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : Math.pow(2, -10 * p) * Math.sin(((p * 10 - 0.75) * 2 * Math.PI) / 3) + 1);

/** Entrance / exit / loop animation of a media clip at a moment (offsets on top of its transform). */
export function animState(c: MediaClip, time: number) {
  const st = { dx: 0, dy: 0, scale: 1, sx: 1, sy: 1, rot: 0, alpha: 1, blur: 0, reveal: null as null | { l: number; t: number; r: number; b: number }, iris: 1, flash: 0 };
  const local = time - c.start;
  // pseudo-random but repeatable (glitch effects look the same in preview and export)
  const rnd = (k: number) => {
    const x = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const one = (name: string, e: number, p: number, dir: 1 | -1) => {
    const r = 1 - e; // 1 at the far end of the animation, 0 when settled
    switch (name) {
      case 'fade': st.alpha *= e; break;
      case 'zoom-in': st.scale *= 1 - 0.5 * r; st.alpha *= e; break;
      case 'zoom-out': st.scale *= 1 + 0.5 * r; st.alpha *= e; break;
      case 'slide-left': st.dx += dir * r; break;
      case 'slide-right': st.dx -= dir * r; break;
      case 'slide-up': st.dy += dir * r; break;
      case 'slide-down': st.dy -= dir * r; break;
      case 'spin': st.rot -= dir * 180 * r; st.scale *= 1 - 0.7 * r; st.alpha *= e; break;
      case 'pop': st.scale *= Math.max(0, dir === 1 ? backOut(e) : e); break;
      case 'blur': st.blur += 30 * r; st.alpha *= e; break;
      case 'swing': st.rot += 25 * r * Math.sin(r * Math.PI * 3); st.alpha *= Math.min(1, e * 2); break;
      // reveals: the picture appears / disappears from one side
      case 'wipe-left': st.reveal = { l: 0, t: 0, r: r, b: 0 }; break;
      case 'wipe-right': st.reveal = { l: r, t: 0, r: 0, b: 0 }; break;
      case 'wipe-up': st.reveal = { l: 0, t: 0, r: 0, b: r }; break;
      case 'wipe-down': st.reveal = { l: 0, t: r, r: 0, b: 0 }; break;
      case 'iris': st.iris = e; break;
      case 'flip-x': st.sx *= Math.max(0.001, Math.cos((r * Math.PI) / 2)); st.alpha *= Math.min(1, e * 3); break;
      case 'flip-y': st.sy *= Math.max(0.001, Math.cos((r * Math.PI) / 2)); st.alpha *= Math.min(1, e * 3); break;
      case 'zoom-blur': st.scale *= 1 + 0.6 * r; st.blur += 25 * r; st.alpha *= e; break;
      case 'rise': st.dy += dir * 0.25 * r; st.alpha *= e; break;
      case 'drop': st.dy -= dir * 0.6 * (1 - (dir === 1 ? bounceOut(p) : e)); break;
      case 'glitch':
        if (r > 0.02) {
          const k = Math.floor(local * 30);
          st.dx += (rnd(k) - 0.5) * 0.08 * r;
          st.dy += (rnd(k + 7) - 0.5) * 0.03 * r;
          st.alpha *= rnd(k + 3) > 0.25 * r ? 1 : 0.2;
        }
        break;
      case 'rotate-in': st.rot -= dir * 90 * r; st.alpha *= e; break;
      case 'shrink': st.scale *= 1 + 1.2 * r; st.blur += 10 * r; st.alpha *= e; break;
      case 'elastic': st.scale *= dir === 1 ? Math.max(0, elasticOut(p)) : e; break;
      case 'flash': st.alpha *= e; st.flash = Math.max(st.flash, r * 0.9); break;
      case 'squeeze': st.sx *= 1 + 0.8 * r; st.sy *= Math.max(0.05, 1 - 0.9 * r); st.alpha *= e; break;
      case 'tilt': st.rot += dir * 12 * r; st.dy += dir * 0.15 * r; st.alpha *= e; break;
    }
  };
  if (c.animIn && local < c.animIn.duration) {
    const p = Math.max(0, local / c.animIn.duration);
    one(c.animIn.name, easeOut(p), p, 1);
  }
  if (c.animOut) {
    const left = c.duration - local;
    if (left < c.animOut.duration) {
      const p = Math.max(0, left / c.animOut.duration);
      one(c.animOut.name, easeOut(p), p, -1);
    }
  }
  if (c.animLoop) {
    const u = Math.min(1, Math.max(0, local / c.duration));
    const period = Math.max(0.2, c.animLoop.duration);
    const w = (local / period) * Math.PI * 2;
    switch (c.animLoop.name) {
      case 'ken-burns': st.scale *= 1 + 0.18 * u; break;
      case 'zoom-out': st.scale *= 1.18 - 0.18 * u; break;
      case 'shake': st.dx += Math.sin(local * 41) * 0.006; st.dy += Math.cos(local * 33) * 0.006; break;
      case 'pulse': st.scale *= 1 + 0.04 * Math.sin(w); break;
      case 'sway': st.rot += 3 * Math.sin(w); break;
      case 'spin': st.rot += (local / period) * 360; break;
      case 'heartbeat': {
        const ph = (local / period) % 1;
        st.scale *= 1 + 0.07 * Math.max(Math.exp(-Math.pow((ph - 0.1) * 18, 2)), 0.7 * Math.exp(-Math.pow((ph - 0.3) * 18, 2)));
        break;
      }
      case 'float': st.dy += 0.02 * Math.sin(w); break;
      case 'wiggle': st.rot += 4 * Math.sin(w * 2.3) * Math.sin(w * 0.7); break;
      case 'blink': st.alpha *= (local / period) % 1 < 0.85 ? 1 : 0.15; break;
      case 'glitch-loop': {
        const k = Math.floor(local * 24);
        if (rnd(k) > 0.85) {
          st.dx += (rnd(k + 1) - 0.5) * 0.05;
          st.sx *= 1 + (rnd(k + 2) - 0.5) * 0.1;
        }
        break;
      }
      case 'pan-lr': st.scale *= 1.15; st.dx += 0.06 * Math.sin(w / 2); break;
      case 'spin3d': st.sx *= Math.cos(w / 2) || 0.001; break;
      case 'jelly': st.sx *= 1 + 0.05 * Math.sin(w * 2); st.sy *= 1 - 0.05 * Math.sin(w * 2); break;
    }
  }
  if (c.motion) {
    const mo = motionOffset(c.motion, local, c.duration, time);
    st.dx += mo.dx;
    st.dy += mo.dy;
    st.scale *= mo.scale;
    st.rot += mo.rot;
  }
  return st;
}

function drawMedia(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, W: number, H: number, clip0: MediaClip, src: FrameSource, time: number, alphaMul = 1): HitBox | null {
  if (!src.width || !src.height) return null;
  const clip = animated(clip0, time); // keyframes evaluated at this moment
  let image: CanvasImageSource = src.image;
  if (clip.aiFx) {
    /* drawn below, once the size on screen is known */
  } else if (clip.removeBg) {
    const cut = isObjectCut(clip) ? objectCut(clip, src.image, src.width, src.height, src.t ?? srcTime(clip, time)) : cutout(src.image as TexImageSource, src.width, src.height, clip.type === 'video' ? clip.id : '');
    if (cut) image = cut;
  }
  const tr = clip.transform;
  const an = animState(clip, time);
  // "Recortar": keep only part of the source picture
  const cr = clip.crop;
  const sx = cr ? cr.l * src.width : 0;
  const sy = cr ? cr.t * src.height : 0;
  const sw = cr ? Math.max(2, src.width * (1 - cr.l - cr.r)) : src.width;
  const sh = cr ? Math.max(2, src.height * (1 - cr.t - cr.b)) : src.height;
  const fit = Math.min(W / sw, H / sh) * tr.scale * an.scale;
  const w = sw * fit;
  const h = sh * fit;
  if (w < 0.5 || h < 0.5 || clip.opacity * an.alpha <= 0) return null;
  if (src.full && image === src.image && w > (sw * (image as ImageBitmap).width) / src.width + 1) image = src.full;
  const cx = W / 2 + (tr.x + an.dx) * W;
  const cy = H / 2 + (tr.y + an.dy) * H;
  const rotation = tr.rotation + an.rot;

  // color, LUT, chroma key and mask on the GPU
  let fallbackFilter = '';
  if (clip.aiFx) {
    // "Efectos IA": the person is found on this frame, then the effect is drawn around them (lib/aiEffects.ts).
    // At the size the picture is shown (screen in the preview, export size when exporting), never above the
    // source: a 28 MP photo drawn full size on every slider move ran at 5 redraws/s on a phone.
    const k = Math.min(1, fit * 1.25);
    const ew = Math.max(1, Math.round(src.width * k));
    const eh = Math.max(1, Math.round(src.height * k));
    // a photo whose picture only changed size (the panel dragged up / down, the editor resized): the effect drawn
    // before, stretched, while the size settles; drawn again 250 ms after the last change (it was redrawn on the CPU at
    // every pixel of a panel drag, 24 Dec). Never on export, never for videos.
    const sig = `${clip.aiFx.id}|${clip.aiFx.intensity}|${clip.aiFx.color ?? ''}|${clip.removeBg ? 1 : 0}`;
    const still = clip.type === 'image' && inPreview && !aiFxDef(clip.aiFx.id)?.animated; // (an animated one moves)
    const kept = still ? fxKept.get(src.image as object) : undefined;
    if (kept && kept.sig === sig && !kept.stale) {
      image = kept.c;
      if (kept.w !== ew) {
        clearTimeout(kept.redo);
        kept.redo = window.setTimeout(() => ((kept.stale = true), fxStale.forEach((f) => f())), 250);
      }
    } else {
    let drew: CanvasImageSource | null = null;
    if (isFaceFx(clip.aiFx.id)) {
      // «Cara»: follows the faces (lib/faceFx.ts); plain frame until they are found
      const faces = facesFor(src.image, ew, eh, clip.type === 'video' ? clip.id : '', src.t ?? srcTime(clip, time)) ?? [];
      image = drawFaceFx(clip.aiFx, clip.aiFx.color ?? aiFxDef(clip.aiFx.id)?.color ?? '#ffffff', src.image, faces, ew, eh, time - clip.start);
      if (faces.length) drew = image;
    } else {
    const cut = isObjectCut(clip) ? objectCut(clip, src.image, ew, eh, src.t ?? srcTime(clip, time)) : cutout(src.image as TexImageSource, ew, eh, clip.type === 'video' ? clip.id : '');
    if (cut) drew = image = drawAiFx(clip.aiFx, clip.removeBg ? cut : (cutoutPicture() ?? src.image), cut, ew, eh, time - clip.start);
    }
    if (drew && still) {
      // a copy (the effect canvases are reused by the next draw)
      const old = fxKept.get(src.image as object);
      const c = old?.c ?? document.createElement('canvas');
      c.width = ew;
      c.height = eh;
      c.getContext('2d')!.drawImage(drew, 0, 0);
      fxKept.set(src.image as object, { sig, w: ew, c, stale: false, redo: 0 });
    } else if (!drew && kept && kept.sig === sig) image = kept.c; // the person / faces at the new size not there yet: the effect as it was, never the bare photo for a moment (it pulsed when the panel was pulled up, 24 Dec)
    }
  }
  // «Iluminación»: light on the faces analysed for this clip (lib/relight.ts)
  if (clip.relight?.on && clip.relight.data) {
    const lit = relightFrame(clip, image, src.width, src.height, fit, clip.trimStart + (time - clip.start) * clip.speed);
    if (lit) image = lit;
  }
  colorPass.prepare(image, src.width, src.height, w, h, clip);
  if (needsColorPass(clip)) {
    const out = colorPass.run(clip, image, src.width, src.height, w, h, time - clip.start);
    if (out) image = out;
    else {
      const a = clip.adjust;
      fallbackFilter = `brightness(${100 + a.brightness}%) contrast(${100 + a.contrast}%) saturate(${100 + a.saturation}%) `;
    }
  }
  // «Desenfoque de movimiento»: blended with this clip's neighbouring frames (lib/frameEcho.ts)
  if (clip.effect && clip.effect.intensity > 0 && effectDef(clip.effect.id)?.echo) {
    const iw = (image as { width: number }).width || src.width;
    const ih = (image as { height: number }).height || src.height;
    image = frameEcho(clip.id, image, iw, ih, time, clip.effect);
  }

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, clip.opacity * an.alpha * alphaMul));
  if (clip.blend && clip.blend !== 'source-over') ctx.globalCompositeOperation = clip.blend;
  const blur = ((clip.adjust.blur + an.blur) * W) / 1920;
  const filter = fallbackFilter + (blur > 0 ? `blur(${blur}px)` : '');
  if (filter.trim()) ctx.filter = filter.trim();
  ctx.translate(cx, cy);
  if (rotation) ctx.rotate((rotation * Math.PI) / 180);
  if (clip.flipX || clip.flipY) ctx.scale(clip.flipX ? -1 : 1, clip.flipY ? -1 : 1);
  if (an.sx !== 1 || an.sy !== 1) ctx.scale(an.sx, an.sy);
  // reveal / iris animations: only part of the picture is shown
  if (an.reveal) {
    const rv = an.reveal;
    ctx.beginPath();
    ctx.rect(-w / 2 + rv.l * w, -h / 2 + rv.t * h, w * Math.max(0, 1 - rv.l - rv.r), h * Math.max(0, 1 - rv.t - rv.b));
    ctx.clip();
  }
  if (an.iris < 1) {
    ctx.beginPath();
    ctx.arc(0, 0, (Math.hypot(w, h) / 2) * Math.max(0.0001, an.iris), 0, Math.PI * 2);
    ctx.clip();
  }
  // estabilizador: small move / turn / zoom of the picture inside its own frame
  const sb = stabAt(clip, clip.trimStart + (time - clip.start) * clip.speed);
  if (sb) {
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.clip();
    ctx.translate(sb.u * w, sb.v * h);
    ctx.rotate(sb.a);
    ctx.scale(sb.k, sb.k);
  }
  // the color pass (or a scrub frame) may be smaller than the source: the crop in the picture's own pixels
  const kx = ((image as { width: number }).width || src.width) / src.width;
  const ky = ((image as { height: number }).height || src.height) / src.height;
  const sharp = prefs().sharpZoom && !fallbackFilter && !src.brief ? enlargeSharp(ctx, image, w, h, sx * kx, sy * ky, sw * kx, sh * ky) : false;
  if (sharp) {
    /* drawn by enlargeSharp */
  } else if (cr) ctx.drawImage(image, sx * kx, sy * ky, sw * kx, sh * ky, -w / 2, -h / 2, w, h);
  else ctx.drawImage(image, -w / 2, -h / 2, w, h);
  // camera / film decorations of some effects (REC, VHS clock, date, film strip, Polaroid…)
  const ov = clip.effect && clip.effect.intensity > 0 ? effectDef(clip.effect.id)?.overlay : undefined;
  if (ov) drawFxOverlay(ctx, ov, w, h, (time - clip.start) * (clip.effect!.speed || 1), clip.effect!.intensity / 100);
  if (an.flash) {
    // "Destello": a white flash over the picture
    ctx.globalAlpha = an.flash;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.fillStyle = '#fff';
    ctx.fillRect(-w / 2, -h / 2, w, h);
  }
  ctx.restore();
  return { clipId: clip.id, cx, cy, w, h, rotation };
}

/**
 * "Nitidez al ampliar" (Configuración): a picture shown bigger than its own pixels is enlarged with FSR 1
 * (lib/upscale.ts) — only the part that's on the canvas. The context already holds the clip's whole placement
 * (position, turn, flip, stabilizer), so the visible part is found by mapping the canvas corners back.
 * (ix, iy, iw, ih) = the part of `image` drawn at [-w/2, -h/2, w, h]. Returns false to draw the plain picture.
 */
function enlargeSharp(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, image: CanvasImageSource, w: number, h: number, ix: number, iy: number, iw: number, ih: number): boolean {
  const m = ctx.getTransform();
  const dev = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)); // canvas pixels per local unit
  const k = (w / iw) * dev; // canvas pixels per picture pixel
  if (k < UPSCALE_FROM) return false;
  const inv = m.inverse();
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const va = visibleArea && ctx.canvas === visibleCanvas ? visibleArea : null;
  const corners = va ? [[va.x, va.y], [va.x + va.w, va.y], [va.x, va.y + va.h], [va.x + va.w, va.y + va.h]] : [[0, 0], [cw, 0], [0, ch], [cw, ch]];
  for (const [px, py] of corners) {
    const q = inv.transformPoint({ x: px, y: py });
    x0 = Math.min(x0, q.x);
    y0 = Math.min(y0, q.y);
    x1 = Math.max(x1, q.x);
    y1 = Math.max(y1, q.y);
  }
  // → picture pixels, a little margin for the filter, inside the drawn part
  const toX = (lx: number) => ix + ((lx + w / 2) / w) * iw;
  const toY = (ly: number) => iy + ((ly + h / 2) / h) * ih;
  const rx0 = Math.max(ix, Math.floor(toX(x0)) - 2);
  const ry0 = Math.max(iy, Math.floor(toY(y0)) - 2);
  const rx1 = Math.min(ix + iw, Math.ceil(toX(x1)) + 2);
  const ry1 = Math.min(iy + ih, Math.ceil(toY(y1)) + 2);
  if (rx1 - rx0 < 1 || ry1 - ry0 < 1) return false;
  const out = upscalePass.run(image, rx0, ry0, rx1 - rx0, ry1 - ry0, (rx1 - rx0) * k, (ry1 - ry0) * k);
  if (!out) return false;
  const lx = ((rx0 - ix) / iw) * w - w / 2;
  const ly = ((ry0 - iy) / ih) * h - h / 2;
  ctx.drawImage(out, lx, ly, ((rx1 - rx0) / iw) * w, ((ry1 - ry0) / ih) * h);
  return true;
}

export { fontString } from './textDraw';
