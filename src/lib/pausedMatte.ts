import { cutoutLoaded, cutoutStill } from './nativeAi';
import type { NativeCut } from '../ai/segmenter';
import { noteEngine } from './engineLog';

/**
 * Android, paused: the person's matte of the frame on screen, made by the same native model (RVM) that cuts the video
 * while playing and exporting. The page's own model (MediaPipe, ai/segmenter.ts) gives another edge, so the picture
 * changed every time you paused. Player asks for it while it draws a still frame; when it arrives it redraws.
 */
const KEEP = 8;
/** picture fingerprint → its matte (null = native couldn't: the page's matte stays) */
const mattes = new Map<string, HTMLCanvasElement | null>();
let asked: { key: string; jpeg: string; since: number } | null = null;
let running = '';

const finger = document.createElement('canvas');
finger.width = finger.height = 24;
const fx = finger.getContext('2d', { willReadFrequently: true })!;

/** Is the matte of the frame just drawn still on its way? (never true for more than 1.5 s) */
const matteWaiting = () => !!asked && performance.now() - asked.since < 1500;

/** `small` = the frame, ≤ 512 px. The matte as a canvas (its alpha), or null: not here (yet), `done` is called if it comes. */
function pausedMatte(small: HTMLCanvasElement, done: () => void): HTMLCanvasElement | null {
  if (!cutoutLoaded()) return null;
  fx.drawImage(small, 0, 0, 24, 24);
  const d = fx.getImageData(0, 0, 24, 24).data;
  let h = 5381;
  for (let i = 0; i < d.length; i++) h = (h * 33 + d[i]) | 0;
  const key = `${small.width}x${small.height}:${h}`;
  const hit = mattes.get(key);
  if (hit !== undefined) {
    if (asked?.key === key) asked = null;
    return hit;
  }
  if (asked?.key !== key) {
    asked = { key, jpeg: small.toDataURL('image/jpeg', 0.92), since: performance.now() };
    if (!running) void work(done);
    // (too slow: the page's own matte takes over)
    setTimeout(() => asked?.key === key && done(), 1550);
  }
  return null;
}

async function work(done: () => void) {
  while (asked && !mattes.has(asked.key)) {
    const { key, jpeg } = asked;
    running = key;
    const m = await cutoutStill(jpeg.split(',')[1]).catch(() => null);
    mattes.set(key, m && toCanvas(m));
    if (asked?.key === key) asked = null;
    while (mattes.size > KEEP) mattes.delete(mattes.keys().next().value!);
    done();
  }
  running = '';
}

function toCanvas({ w, h, alpha }: { w: number; h: number; alpha: string }) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d')!;
  const im = x.createImageData(w, h);
  const s = atob(alpha);
  for (let i = 0; i < s.length; i++) im.data[i * 4 + 3] = s.charCodeAt(i);
  x.putImageData(im, 0, 0);
  return c;
}

// ---- dragging the playhead -------------------------------------------------------------------------------------
// The page's model stopped the page ~0.4 s a picture (S22: 1.5–1.9 pictures a second). Now the matte comes from the
// same native model, small and without waiting for it: what's shown is the last picture that has its matte, always the
// two together (so the cut never trails behind the person), and the newest picture is asked for as soon as one ends.

/** the model's picture while dragging (as in the native preview) */
const DRAG_SIDE = 320;
/** nobody sees more while dragging */
const DRAG_WIDTH = 1280;
interface Pair extends NativeCut {
  /** what it was made from: the picture itself, or the <video>'s time */
  of: unknown;
}
const pairs = new Map<string, Pair>();
let busySince = 0;
let dragFailed = false;
const tiny = document.createElement('canvas');
const tinyCtx = tiny.getContext('2d', { willReadFrequently: true })!;
/** for device tests */
const stats = { shown: 0, ms: 0, nativeMs: 0 };
(globalThis as unknown as { __orionScrubMatte?: typeof stats }).__orionScrubMatte = stats;

/** Is the first matte of this drag still on its way? (never true for more than 1.5 s) */
const dragWaiting = () => busySince > 0 && performance.now() - busySince < 1500;

/** The newest cut-out of clip `key`; `done` is called when a newer one is ready. null: none (yet, or native can't). */
function dragCut(source: TexImageSource, width: number, height: number, key: string, done: () => void): NativeCut | null {
  if (dragFailed || !cutoutLoaded()) return null;
  const of = source instanceof HTMLVideoElement ? source.currentTime : source;
  const have = pairs.get(key) ?? null;
  if (have?.of === of) return have;
  if (busySince) return dragWaiting() ? have : null; // (stuck: the page's own matte)
  const t0 = (busySince = performance.now());
  const k = Math.min(1, DRAG_WIDTH / Math.max(width, height));
  const pic = document.createElement('canvas');
  pic.width = Math.max(1, Math.round(width * k));
  pic.height = Math.max(1, Math.round(height * k));
  pic.getContext('2d')!.drawImage(source as CanvasImageSource, 0, 0, pic.width, pic.height);
  const q = Math.min(1, DRAG_SIDE / Math.max(width, height));
  tiny.width = Math.max(1, Math.round(width * q));
  tiny.height = Math.max(1, Math.round(height * q));
  tinyCtx.drawImage(source as CanvasImageSource, 0, 0, tiny.width, tiny.height);
  void cutoutStill(tiny.toDataURL('image/jpeg', 0.9).split(',')[1], key)
    .then((m) => {
      pairs.delete(key);
      pairs.set(key, { of, pic, mask: toCanvas(m) });
      while (pairs.size > 3) pairs.delete(pairs.keys().next().value!);
      stats.shown++;
      stats.ms += performance.now() - t0;
      stats.nativeMs += m.ms;
    })
    .catch((e) => {
      dragFailed = true;
      noteEngine('ai:scrub-matte', 'web', `native matte failed: ${String(e)}`);
    })
    .finally(() => {
      busySince = 0;
      done();
    });
  return have;
}

let missing = false;
/** a paused picture, small enough for the model */
const small = document.createElement('canvas');
const smallCtx = small.getContext('2d')!;

/**
 * The player's hook for one drawing of the page (setNativeCut): `dragging` = the playhead is being dragged; `covered` =
 * the last native picture is still on screen and stays until the first matte is here.
 */
export function cutOf(dragging: boolean, covered: boolean, done: () => void): (s: TexImageSource, w: number, h: number, key: string) => NativeCut | null | 'wait' | 'last' {
  missing = false;
  const none = () => (covered ? ((missing = true), 'wait' as const) : ('last' as const));
  return (source, w, h, key) => {
    // (let go, and the <video> isn't there yet: still one of the drag's small pictures)
    if (dragging || source instanceof ImageBitmap) {
      const cut = dragCut(source, w, h, key, done);
      return cut ?? (dragWaiting() ? none() : null);
    }
    const k = Math.min(1, 512 / Math.max(w, h));
    const sw = Math.max(1, Math.round(w * k));
    const sh = Math.max(1, Math.round(h * k));
    if (small.width !== sw || small.height !== sh) {
      small.width = sw;
      small.height = sh;
    }
    smallCtx.drawImage(source as CanvasImageSource, 0, 0, sw, sh);
    const mask = pausedMatte(small, done);
    if (mask) {
      pairs.delete(key); // (the sharp one is on screen: the drag's is old now)
      return { pic: null, mask };
    }
    return !matteWaiting() ? null : covered ? none() : (pairs.get(key) ?? 'last');
  };
}

/** The last drawing lacked a matte that is on its way ('wait'). */
export const cutWaiting = () => missing;
/** Playing: the drag's cut-outs are old. */
export const forgetDrag = () => pairs.clear();
