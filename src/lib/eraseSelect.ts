/**
 * Borrar › «Tocar objeto» / «Lazo» without freezing the page (23 Dec, S22: a loop round a person on a 28 MP photo was
 * ONE 12.6 s task — contrastMap over every pixel — and up to ~1 min when regionPick's dilation ran at full size).
 * Only the part that matters is looked at, scaled down to ≤ SIDE px (createImageBitmap, off the page's thread), the
 * colour work runs in a worker, and the answer is a small red picture drawn enlarged over the mask (GPU).
 */
import type { ByteMask } from './nativeVision';

/** where a small pick goes on the picture */
export interface Crop { x: number; y: number; w: number; h: number; sw: number; sh: number }
export interface Pick { bmp: ImageBitmap; crop: Crop }

const SIDE = 640; // the loop's box (a person: ≈ 640 px long side; the edge is refined by the AI / LaMa's own margin)
const TAP_SIDE = 1024; // the window round a tap (thin pen strokes need a finer look)

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (r: { bmp: ImageBitmap | null; error?: string }) => void>();
function ask(msg: Record<string, unknown>, transfer: Transferable[]): Promise<ImageBitmap | null> {
  if (!worker) {
    worker = new Worker(new URL('../ai/eraseSelect.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      waiting.get(e.data.id)?.(e.data);
      waiting.delete(e.data.id);
    };
  }
  const id = ++seq;
  return new Promise((ok, no) => {
    waiting.set(id, (r) => (r.error ? no(new Error(r.error)) : ok(r.bmp)));
    worker!.postMessage({ ...msg, id }, transfer);
  });
}

function cropOf(pic: { width: number; height: number }, x0: number, y0: number, x1: number, y1: number, side: number): Crop {
  const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0));
  const w = Math.max(1, Math.min(pic.width, Math.ceil(x1)) - x), h = Math.max(1, Math.min(pic.height, Math.ceil(y1)) - y);
  const k = Math.min(1, side / Math.max(w, h));
  return { x, y, w, h, sw: Math.max(1, Math.round(w * k)), sh: Math.max(1, Math.round(h * k)) };
}
const grab = (pic: CanvasImageSource, c: Crop) =>
  createImageBitmap(pic as ImageBitmapSource, c.x, c.y, c.w, c.h, { resizeWidth: c.sw, resizeHeight: c.sh, resizeQuality: 'medium' });

/** The small thing under a tap (picture px), or null. */
export async function tapPick(pic: HTMLCanvasElement, tx: number, ty: number): Promise<Pick | null> {
  const W = pic.width, H = pic.height, R = Math.round(0.18 * Math.max(W, H));
  const crop = cropOf(pic, tx - R, ty - R, tx + R + 1, ty + R + 1, TAP_SIDE);
  const k = crop.sw / crop.w;
  const bmp = await grab(pic, crop);
  const out = await ask(
    { kind: 'tap', bmp, tx: (tx - crop.x) * k, ty: (ty - crop.y) * k, maxArea: 0.03 * W * H * k * k, r: Math.max(2, 0.008 * Math.max(W, H) * k), growBy: Math.max(1, Math.round(2 * k)) },
    [bmp],
  );
  return out ? { bmp: out, crop } : null;
}

/** «Lazo» from colours: the pick inside the loop (picture px), or null (then the AI is asked, see lassoAi). */
export async function lassoPick(pic: HTMLCanvasElement, L: { x: number; y: number }[]): Promise<{ pick: Pick | null; crop: Crop }> {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of L) (x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y));
  const lw = Math.max(4, 0.06 * Math.max(x1 - x0, y1 - y0)); // the loop a little wider
  const crop = cropOf(pic, x0 - lw, y0 - lw, x1 + lw + 1, y1 + lw + 1, SIDE);
  const k = crop.sw / crop.w;
  const pts = new Float32Array(L.length * 2);
  L.forEach((q, i) => ((pts[2 * i] = (q.x - crop.x) * k), (pts[2 * i + 1] = (q.y - crop.y) * k)));
  const bmp = await grab(pic, crop);
  const out = await ask({ kind: 'lasso', bmp, pts: [...pts], lineWidth: Math.max(2, lw * k), growBy: Math.max(1, Math.round(2 * k)) }, [bmp]);
  return { pick: out ? { bmp: out, crop } : null, crop };
}

/**
 * «Lazo» with the AI (the same model as a tap): the loop drawn at the masks' own size; each answer is kept when the
 * object lies mostly inside the loop (a tap on the background gives the background: it spills far outside), and what
 * is kept is clipped to the loop. Returns the union as a small mask of the whole picture, or null.
 */
export function lassoMasks(L: { x: number; y: number }[], masks: ByteMask[], pic: { width: number; height: number }): ByteMask | null {
  if (!masks.length) return null;
  const { w, h } = masks[0];
  const kx = w / pic.width, ky = h / pic.height;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of L) (x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y));
  // a small GPU canvas (≥ 64 k px is accelerated anyway at 512 px), read once
  const g = new OffscreenCanvas(w, h).getContext('2d')!;
  g.beginPath();
  L.forEach((q, i) => (i ? g.lineTo(q.x * kx, q.y * ky) : g.moveTo(q.x * kx, q.y * ky)));
  g.closePath();
  g.fillStyle = g.strokeStyle = '#fff';
  g.lineWidth = Math.max(2, 0.06 * Math.max(x1 - x0, y1 - y0) * kx); // the loop a little wider (edges, hair)
  g.fill();
  g.stroke();
  const a = g.getImageData(0, 0, w, h).data;
  const loop = new Uint8Array(w * h);
  let area = 0;
  for (let i = 0; i < loop.length; i++) if (a[i * 4 + 3] > 127) (loop[i] = 1, area++);
  const out = new Uint8Array(w * h);
  let n = 0;
  for (const m of masks) {
    if (m.w !== w || m.h !== h) continue;
    let inn = 0, all = 0;
    for (let i = 0; i < m.data.length; i++) if (m.data[i] > 127) (all++, loop[i] && inn++);
    if (!all || !(inn / all >= 0.5 || (inn >= area * 0.25 && all <= w * h * 0.5))) continue;
    for (let i = 0; i < m.data.length; i++) if (loop[i] && m.data[i] > out[i]) out[i] = m.data[i];
    n += inn;
  }
  return n >= area * 0.03 ? { data: out, w, h } : null;
}

/** Is the point (picture px) inside the mask? */
export const inMask = (m: ByteMask, pic: { width: number; height: number }, x: number, y: number) =>
  m.data[Math.min(m.h - 1, Math.floor((y / pic.height) * m.h)) * m.w + Math.min(m.w - 1, Math.floor((x / pic.width) * m.w))] > 127;

/** A small mask of the whole picture (0…255) as a red picture to draw enlarged; null when it holds practically nothing. */
export function maskPick(m: ByteMask, pic: { width: number; height: number }): { canvas: HTMLCanvasElement; crop: Crop } | null {
  const img = new ImageData(m.w, m.h);
  const d = img.data;
  let n = 0, x0 = m.w, y0 = m.h, x1 = -1, y1 = -1;
  for (let i = 0; i < m.data.length; i++) {
    const v = m.data[i];
    if (v <= 64) continue;
    const j = i * 4;
    (d[j] = 255), (d[j + 1] = 40), (d[j + 2] = 80);
    d[j + 3] = Math.min(255, (v - 64) * 4); // a steep ramp: enlarged, the edge is smooth but not wider
    if (v > 127) {
      n++;
      const x = i % m.w, y = (i - x) / m.w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (n <= (m.w * m.h) / 5000) return null;
  const canvas = document.createElement('canvas');
  canvas.width = m.w;
  canvas.height = m.h;
  canvas.getContext('2d')!.putImageData(img, 0, 0);
  const kx = pic.width / m.w, ky = pic.height / m.h;
  // the box it covers (one source px of margin: the enlarged edge)
  return { canvas, crop: { x: Math.max(0, (x0 - 1) * kx), y: Math.max(0, (y0 - 1) * ky), w: Math.min(m.w, x1 + 2) * kx - Math.max(0, (x0 - 1) * kx), h: Math.min(m.h, y1 + 2) * ky - Math.max(0, (y0 - 1) * ky), sw: m.w, sh: m.h } };
}
