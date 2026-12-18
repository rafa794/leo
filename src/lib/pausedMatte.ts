import { cutoutLoaded, cutoutStill } from './nativeAi';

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
export const matteWaiting = () => !!asked && performance.now() - asked.since < 1500;

/** `small` = the frame, ≤ 512 px. The matte as a canvas (its alpha), or null: not here (yet), `done` is called if it comes. */
export function pausedMatte(small: HTMLCanvasElement, done: () => void): HTMLCanvasElement | null {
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
