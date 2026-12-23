import { BufferTarget, CanvasSink, Conversion, Mp4OutputFormat, Output, QUALITY_VERY_HIGH } from 'mediabunny';
import { useEditor } from '../store/editor';
import type { Key, KeyTracks, MediaClip, MediaItem } from '../types';
import { importFile, loadThumbnails, loadWaveform, openInput } from './media';
import { syncTasks } from './busy';
import { onToolRelease } from './toolMemory';
import { canvasBlob } from './canvas';
import { draftPicture, lastGood, screenCopy, screenOf, settled } from './draftPicture';
import { encodeOnPhone } from './nativePhotoSave';
import { isNative } from './platform';
import { fillSide, regionChange, REUSE_THRESHOLD, STILL_SIDE, videoEraseAllowed } from './videoErase';
import { fetchGpuModel, freeEraseNative, gpuModelMb, gpuModelReady, nativeErase, nativeTimes, toB64, type ErasePlan } from './nativeAi';

/**
 * "Borrar objetos": the user paints what to remove on a frame of the clip; an inpainting model (src/ai/inpaint.worker.ts)
 * fills it in. Photos: LaMa ("Alta calidad", rebuilds the surroundings) or MI-GAN ("Rápido"). Videos: MI-GAN repaints
 * the same area on every frame of the part the clip uses (works best with a steady camera and things that stay in
 * place: logos, a person standing, a bin…). Both make new media inside the project (`generated`), switch the clip to
 * it, and can be undone.
 *
 * What makes it look real (not a smudge): the painted area is grown a little (strokes rarely cover the object's edge,
 * its shadow or its blur), the model sees plenty of surroundings, and its result is blended back with a soft edge.
 */
export type EraseQuality = 'high' | 'fast';
type Model = 'lama' | 'migan';

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: Uint8ClampedArray | null) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();
const base = () => new URL(import.meta.env.BASE_URL, location.href).href;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../ai/inpaint.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: number; ok?: boolean; progress?: number; rgba?: Uint8ClampedArray; error?: string }>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    if (e.data.progress !== undefined && e.data.ok === undefined) return w.progress?.(e.data.progress);
    waiting.delete(e.data.id);
    if (e.data.ok) w.resolve(e.data.rgba ?? null);
    else w.reject(new Error(e.data.error || 'No se pudo borrar'));
  };
  worker.onerror = (e) => {
    waiting.forEach((w) => w.reject(new Error(e.message || 'No se pudo cargar el borrador')));
    waiting.clear();
    worker = null;
  };
  return worker;
}

function call(msg: Record<string, unknown>, transfer: Transferable[] = [], progress?: (p: number) => void) {
  const id = ++seq;
  return new Promise<Uint8ClampedArray | null>((resolve, reject) => {
    waiting.set(id, { resolve, reject, progress });
    getWorker().postMessage({ ...msg, id, base: base() }, transfer);
  });
}

const modelOf = (q: EraseQuality): Model => (q === 'high' ? 'lama' : 'migan');

/** Loads the model ahead of time (the first use takes a few seconds; LaMa is downloaded once, ~200 MB). */
export const warmupEraser = async (quality: EraseQuality = 'fast', progress?: (p: number) => void) => {
  await lamaHere(quality, progress);
  await call({ warmup: true, model: modelOf(quality) }, [], progress);
};
/** Android with a GPU: LaMa's GPU files (97 MB, once) instead of the 200 MB ONNX one */
const lamaHere = async (q: EraseQuality, progress?: (p: number) => void) => {
  if (q !== 'high' || !gpuModelMb('lama') || (await gpuModelReady('lama'))) return;
  await fetchGpuModel('lama', progress).catch(() => false);
  progress?.(1);
};

/** Bounding box of the painted area (null if nothing is painted). */
export function maskBox(mask: Uint8Array, w: number, h: number) {
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/**
 * The square-ish area sent to the model: the painted box with plenty of surroundings (the model needs context to
 * guess what is behind), at least `min` px, inside the picture. Keeps 4K frames fast.
 */
export function cropAround(box: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number, min = 512, ctx = 2.5) {
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  const side = Math.min(Math.max(w, h), Math.max(min, Math.round(Math.max(bw, bh) * ctx)));
  const cw = Math.min(w, side);
  const ch = Math.min(h, side);
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const x = Math.round(Math.max(0, Math.min(w - cw, cx - cw / 2)));
  const y = Math.round(Math.max(0, Math.min(h - ch, cy - ch / 2)));
  return { x, y, w: cw, h: ch };
}

/**
 * Grows the mask by `r` px (a disc, done as two cheap passes of a distance-ish square/diamond mix). 255 = erase.
 */
function dilateMask(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r < 1) return mask;
  // horizontal then vertical running max (square), r/√2 then a second pass: close to a disc for our purpose
  const pass = (src: Uint8Array, rad: number) => {
    const tmp = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let last = -1e9;
      for (let x = 0; x < w; x++) {
        if (src[row + x]) last = x;
        if (x - last <= rad) tmp[row + x] = 255;
      }
      last = 1e9;
      for (let x = w - 1; x >= 0; x--) {
        if (src[row + x]) last = x;
        if (last - x <= rad) tmp[row + x] = 255;
      }
    }
    const out = new Uint8Array(src.length);
    for (let x = 0; x < w; x++) {
      let last = -1e9;
      for (let y = 0; y < h; y++) {
        if (tmp[y * w + x]) last = y;
        if (y - last <= rad) out[y * w + x] = 255;
      }
      last = 1e9;
      for (let y = h - 1; y >= 0; y--) {
        if (tmp[y * w + x]) last = y;
        if (last - y <= rad) out[y * w + x] = 255;
      }
    }
    return out;
  };
  return pass(mask, Math.max(1, Math.round(r * 0.75)));
}

/** How much to grow a painted area: a little, more for bigger objects (their edges / shadows / motion blur). */
const growBy = (box: { x0: number; y0: number; x1: number; y1: number }) =>
  Math.round(Math.min(36, Math.max(4, Math.max(box.x1 - box.x0, box.y1 - box.y0) * 0.04))); // big objects: their edge / shadow too

/** The mask inside a crop. */
function cropMask(mask: Uint8Array, w: number, c: { x: number; y: number; w: number; h: number }) {
  const m = new Uint8Array(c.w * c.h);
  for (let y = 0; y < c.h; y++) m.set(mask.subarray((c.y + y) * w + c.x, (c.y + y) * w + c.x + c.w), y * c.w);
  return m;
}

/** A crop's mask at the model's size (S × S). */
function modelMask(m: Uint8Array, w: number, h: number, S: number) {
  const sm = new Uint8Array(S * S);
  for (let y = 0; y < S; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / S));
    for (let x = 0; x < S; x++) sm[y * S + x] = m[sy * w + Math.min(w - 1, Math.floor(((x + 0.5) * w) / S))];
  }
  // nearest-neighbour shrinking can drop thin strokes: grow by one pixel at 512
  return dilateMask(sm, S, S, 2);
}

/** The area where a moving background is followed: the box and about as much again on every side. */
function around(b: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number) {
  const m = Math.round(Math.max(b.x1 - b.x0, b.y1 - b.y0) * 1.1 + 60);
  const x = Math.max(0, b.x0 - m);
  const y = Math.max(0, b.y0 - m);
  return { x, y, w: Math.min(w, b.x1 + m) - x, h: Math.min(h, b.y1 + m) - y };
}

/** How soft the fill's edge is. */
const featherOf = (box: { x0: number; y0: number; x1: number; y1: number }) => Math.max(2, Math.round(growBy(box) * 0.6));

const zip = async (b: Uint8Array) => toB64(new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()));

/**
 * Android («Borrar en vídeo» as a native job): what eraseOnCanvas works out from the mask, once for all the pictures. `quick`: the
 * plan for moving videos, a closer crop and a smaller model (S22: 0.2 s a picture instead of 0.7).
 * `real`: where the real background is looked for, the hole and a wide area round it (side 0: nothing is resized).
 */
async function erasePlan(mask0: Uint8Array, w: number, h: number, how: 'steady' | 'quick' | 'real'): Promise<ErasePlan> {
  const box0 = maskBox(mask0, w, h)!;
  const mask = dilateMask(mask0, w, h, growBy(box0));
  const box = maskBox(mask, w, h)!;
  const c = how === 'real' ? around(box, w, h) : cropAround(box, w, h, 512, how === 'quick' ? 1.8 : 3);
  const S = how === 'real' ? 0 : how === 'quick' ? fillSide(Math.max(c.w, c.h)) : STILL_SIDE;
  const m = cropMask(mask, w, c);
  const ring = dilateMask(m, c.w, c.h, 10).map((v, i) => (m[i] ? 0 : v));
  return { crop: [c.x, c.y, c.w, c.h, S], small: await zip(S ? modelMask(m, c.w, c.h, S) : m), soft: await zip(softMask(m, c.w, c.h, featherOf(box0))), ring: await zip(ring) };
}

/** The area a fill can touch (grown + feather), and the box around it whose changes decide if a frame needs a new fill. */
function touched(mask: Uint8Array, w: number, h: number) {
  const b0 = maskBox(mask, w, h);
  if (!b0) return null;
  const g = dilateMask(mask, w, h, growBy(b0) * 2 + 4);
  const bb = maskBox(g, w, h)!;
  const m = Math.round(growBy(b0) * 2 + 8);
  const x = Math.max(0, bb.x0 - m);
  const y = Math.max(0, bb.y0 - m);
  return { g, box: { x, y, w: Math.min(w, bb.x1 + m + 1) - x, h: Math.min(h, bb.y1 + m + 1) - y } };
}

/** A mask canvas (painted = alpha) as bytes, the canvas size, 255 = erase. */
function bytesOf(m: HTMLCanvasElement | OffscreenCanvas): Uint8Array {
  const g = m.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  const px = g.getImageData(0, 0, m.width, m.height).data;
  const out = new Uint8Array(m.width * m.height);
  for (let i = 0; i < out.length; i++) if (px[i * 4 + 3] > 20) out[i] = 255;
  return out;
}

/**
 * LaMa with the mask as a canvas, every full-size step on the GPU (23 Dec, S22: a person on a 28 MP photo makes the
 * crop the whole picture, and the old blend — getImageData, dilations, soft edge, grain, putImageData, all loops over
 * 28 MP on the page — was a 6 s task plus a 1 s one, the loader jumping). Here only 512 px pictures are read; the fill
 * goes back enlarged with its soft edge as alpha, the photo's grain added by a noise pattern, in 1024 px tiles.
 */
async function eraseLamaGpu(canvas: HTMLCanvasElement, maskC: HTMLCanvasElement | OffscreenCanvas, progress?: (p: number) => void) {
  const w = canvas.width, h = canvas.height;
  // 1) where the paint is, from a ≤ 512 px look at the mask (one cell of margin)
  const k0 = Math.min(1, 512 / Math.max(w, h));
  const lw = Math.max(1, Math.round(w * k0)), lh = Math.max(1, Math.round(h * k0));
  const look = new OffscreenCanvas(lw, lh).getContext('2d')!; // (a GPU canvas: drawing the 28 MP mask into a CPU one read all of it back)
  look.drawImage(maskC, 0, 0, lw, lh);
  const la = look.getImageData(0, 0, lw, lh).data;
  let bx0 = lw, by0 = lh, bx1 = -1, by1 = -1;
  for (let y = 0; y < lh; y++)
    for (let x = 0; x < lw; x++)
      if (la[(y * lw + x) * 4 + 3]) (x < bx0 && (bx0 = x), x > bx1 && (bx1 = x), y < by0 && (by0 = y), y > by1 && (by1 = y));
  if (bx1 < 0) return;
  const box0 = { x0: Math.max(0, Math.floor((bx0 - 1) / k0)), y0: Math.max(0, Math.floor((by0 - 1) / k0)), x1: Math.min(w, Math.ceil((bx1 + 2) / k0)), y1: Math.min(h, Math.ceil((by1 + 2) / k0)) };
  const g = growBy(box0), fe = featherOf(box0);
  await lamaHere('high', progress);
  const c = cropAround({ x0: box0.x0 - g, y0: box0.y0 - g, x1: box0.x1 + g, y1: box0.y1 + g }, w, h, 512, 3);
  // 2) the model's picture and mask (512 × 512)
  const S = 512, ks = S / Math.max(c.w, c.h); // (px of the model per photo px, the crop's long side)
  const pic = new OffscreenCanvas(S, S).getContext('2d')!;
  pic.imageSmoothingQuality = 'high';
  pic.drawImage(canvas, c.x, c.y, c.w, c.h, 0, 0, S, S);
  const px = pic.getImageData(0, 0, S, S);
  const mk = new OffscreenCanvas(S, S).getContext('2d')!;
  mk.drawImage(maskC, c.x, c.y, c.w, c.h, 0, 0, S, S);
  const ma = mk.getImageData(0, 0, S, S).data;
  let m: Uint8Array = new Uint8Array(S * S);
  for (let i = 0; i < m.length; i++) if (ma[i * 4 + 3] > 20) m[i] = 255;
  m = dilateMask(m, S, S, Math.max(1, Math.round(g * ks))); // edges / shadows too
  const hole = dilateMask(m, S, S, 1); // (a thin stroke shrunk to 512 px must not slip through)
  const out = await call({ model: 'lama', width: S, height: S, rgba: px.data, mask: hole }, [px.data.buffer, hole.buffer], progress);
  if (!out) return;
  // 3) the fill with its soft edge as alpha, at 512
  const soft = softMask(m, S, S, Math.max(1, Math.round(fe * ks)));
  const fill = new ImageData(new Uint8ClampedArray(out), S, S);
  let sx0 = S, sy0 = S, sx1 = -1, sy1 = -1;
  for (let i = 0; i < soft.length; i++) {
    fill.data[i * 4 + 3] = soft[i];
    if (soft[i]) {
      const x = i % S, y = (i - x) / S;
      if (x < sx0) sx0 = x;
      if (x > sx1) sx1 = x;
      if (y < sy0) sy0 = y;
      sy1 = y;
    }
  }
  if (sx1 < 0) return;
  const fo = new OffscreenCanvas(S, S); // the fill, opaque (the grain is laid on it)
  fo.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(out).map((v, i) => ((i & 3) === 3 ? 255 : v)), S, S), 0, 0);
  const fc = new OffscreenCanvas(S, S); // the same with its soft edge as alpha
  fc.getContext('2d')!.putImageData(fill, 0, 0);
  // 4) the photo's own fine grain, measured on a few full-size patches just outside the hole
  const kx = c.w / S, ky = c.h / S;
  const hb = { x: Math.max(0, Math.floor(c.x + (sx0 - 1) * kx)), y: Math.max(0, Math.floor(c.y + (sy0 - 1) * ky)) } as { x: number; y: number; w: number; h: number };
  hb.w = Math.min(w, Math.ceil(c.x + (sx1 + 2) * kx)) - hb.x;
  hb.h = Math.min(h, Math.ceil(c.y + (sy1 + 2) * ky)) - hb.y;
  const sd = kx > 1.3 ? grainAround(canvas, hb) : 0;
  let noise: CanvasPattern | null = null;
  const tile = document.createElement('canvas');
  const T = 1024;
  tile.width = Math.min(T, hb.w);
  tile.height = Math.min(T, hb.h);
  const tg = tile.getContext('2d')!;
  if (sd >= 0.6) {
    const n = new OffscreenCanvas(256, 256), ng = n.getContext('2d')!, img = ng.createImageData(256, 256);
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 256 * 256; i++) {
      // overlay with mid-grey ≈ adding (v − 128) × 2 · base: centred noise of the measured strength
      const v = 128 + (rnd() + rnd() + rnd() - 1.5) * sd * 0.9 * 0.5;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    ng.putImageData(img, 0, 0);
    noise = tg.createPattern(n, 'repeat');
  }
  // 5) back onto the photo, tile by tile (no 28 MP scratch canvas: big canvases pushed the S22 off the GPU)
  const ctx = canvas.getContext('2d')!;
  const src = (x: number, y: number, tw: number, th: number) => [(x - c.x) / kx, (y - c.y) / ky, tw / kx, th / ky] as const;
  for (let y = hb.y; y < hb.y + hb.h; y += T)
    for (let x = hb.x; x < hb.x + hb.w; x += T) {
      const tw = Math.min(T, hb.x + hb.w - x), th = Math.min(T, hb.y + hb.h - y);
      tg.globalCompositeOperation = 'copy';
      tg.imageSmoothingEnabled = true;
      tg.imageSmoothingQuality = 'high';
      tg.drawImage(fo, ...src(x, y, tw, th), 0, 0, tw, th);
      if (noise) {
        // the grain on the opaque fill (pattern anchored to the photo, so tiles join)
        tg.globalCompositeOperation = 'overlay';
        tg.save();
        tg.translate(-(x % 256), -(y % 256));
        tg.fillStyle = noise;
        tg.fillRect(x % 256, y % 256, tw, th);
        tg.restore();
      }
      // its soft edge: the fill's alpha
      tg.globalCompositeOperation = 'destination-in';
      tg.drawImage(fc, ...src(x, y, tw, th), 0, 0, tw, th);
      ctx.drawImage(tile, 0, 0, tw, th, x, y, tw, th);
    }
  tile.width = tile.height = 0;
}

/** The photo's fine-grain strength (sd of luminance minus its 4 neighbours) on patches around a box. */
function grainAround(canvas: HTMLCanvasElement, b: { x: number; y: number; w: number; h: number }): number {
  const P = 96, W = canvas.width, H = canvas.height;
  if (W < P || H < P) return 0;
  const spots = [
    [b.x - P - 4, b.y + b.h / 2 - P / 2],
    [b.x + b.w + 4, b.y + b.h / 2 - P / 2],
    [b.x + b.w / 2 - P / 2, b.y - P - 4],
    [b.x + b.w / 2 - P / 2, b.y + b.h + 4],
  ];
  // the patches copied (GPU) side by side into one 512 px canvas, read once: never a read of the photo itself
  const g = new OffscreenCanvas(512, 512).getContext('2d')!;
  let k = 0;
  for (const [sx, sy] of spots) {
    const x = Math.round(Math.max(0, Math.min(W - P, sx))), y = Math.round(Math.max(0, Math.min(H - P, sy)));
    if (x + P > b.x && x < b.x + b.w && y + P > b.y && y < b.y + b.h) continue; // (no room outside the hole there)
    g.drawImage(canvas, x, y, P, P, k * P, 0, P, P);
    k++;
  }
  if (!k) return 0;
  const o = g.getImageData(0, 0, k * P, P).data, RW = k * P;
  const L = (i: number) => o[i * 4] * 0.299 + o[i * 4 + 1] * 0.587 + o[i * 4 + 2] * 0.114;
  let sum = 0, sum2 = 0, n = 0;
  for (let q = 0; q < k; q++)
    for (let yy = 1; yy < P - 1; yy++)
      for (let xx = q * P + 1; xx < (q + 1) * P - 1; xx++) {
        const i = yy * RW + xx;
        const hf = L(i) - (L(i - 1) + L(i + 1) + L(i - RW) + L(i + RW)) / 4;
        sum += hf;
        sum2 += hf * hf;
        n++;
      }
  if (n < 50) return 0;
  return Math.min(14, Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)));
}

/**
 * Fills the painted area of a canvas (in place). `mask` is the canvas size: bytes (255 = erase) or a canvas whose
 * painted pixels (alpha) are the area — with LaMa on a page canvas that one goes the GPU way (eraseLamaGpu).
 */
export async function eraseOnCanvas(canvas: HTMLCanvasElement | OffscreenCanvas, maskIn: Uint8Array | HTMLCanvasElement | OffscreenCanvas, quality: EraseQuality = 'fast', progress?: (p: number) => void) {
  if (!(maskIn instanceof Uint8Array) && quality === 'high' && canvas instanceof HTMLCanvasElement) return eraseLamaGpu(canvas, maskIn, progress);
  const mask0 = maskIn instanceof Uint8Array ? maskIn : bytesOf(maskIn);
  const w = canvas.width;
  const h = canvas.height;
  const box0 = maskBox(mask0, w, h);
  if (!box0) return;
  const mask = dilateMask(mask0, w, h, growBy(box0));
  const box = maskBox(mask, w, h)!;
  const model = modelOf(quality);
  await lamaHere(quality, progress);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  const c = cropAround(box, w, h, 512, model === 'lama' ? 3 : 2.5);
  const img = ctx.getImageData(c.x, c.y, c.w, c.h);
  const m = cropMask(mask, w, c);

  // the model's picture of the crop (LaMa only takes 512 × 512: the crop is resized there and back)
  let filled: ImageData;
  if (model === 'lama') {
    const S = 512;
    const small = new OffscreenCanvas(S, S);
    const sctx = small.getContext('2d')!;
    sctx.imageSmoothingQuality = 'high';
    const crop = new OffscreenCanvas(c.w, c.h);
    crop.getContext('2d')!.putImageData(img, 0, 0);
    sctx.drawImage(crop, 0, 0, S, S);
    const sm2 = modelMask(m, c.w, c.h, S);
    const px = sctx.getImageData(0, 0, S, S);
    const out = await call({ model, width: S, height: S, rgba: px.data, mask: sm2 }, [px.data.buffer, sm2.buffer], progress);
    if (!out) return;
    sctx.putImageData(new ImageData(new Uint8ClampedArray(out), S, S), 0, 0);
    const big = new OffscreenCanvas(c.w, c.h);
    const bctx = big.getContext('2d')!;
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(small, 0, 0, c.w, c.h);
    filled = bctx.getImageData(0, 0, c.w, c.h);
  } else {
    const copy = new ImageData(new Uint8ClampedArray(img.data), c.w, c.h);
    const mc = new Uint8Array(m);
    const out = await call({ model, width: c.w, height: c.h, rgba: copy.data, mask: mc }, [copy.data.buffer, mc.buffer], progress);
    if (!out) return;
    filled = new ImageData(new Uint8ClampedArray(out), c.w, c.h);
  }

  // blend back with a soft edge: inside the (grown) area the model's pixels, fading to the original over a few px
  const soft = softMask(m, c.w, c.h, featherOf(box0));
  const o = img.data;
  const f = filled.data;
  for (let i = 0; i < soft.length; i++) {
    const a = soft[i] / 255;
    if (!a) continue;
    const j = i * 4;
    o[j] = o[j] + (f[j] - o[j]) * a;
    o[j + 1] = o[j + 1] + (f[j + 1] - o[j + 1]) * a;
    o[j + 2] = o[j + 2] + (f[j + 2] - o[j + 2]) * a;
  }
  // the model worked on a shrunk copy: its fill is smoother than the photo, so give it back the photo's grain
  if (model === 'lama' && c.w / 512 > 1.3) addGrain(o, m, soft, c.w, c.h);
  ctx.putImageData(img, c.x, c.y);
}

/**
 * The photo's own fine grain (measured on a ring just outside the hole) sprinkled over the filled part, so a fill made
 * on a smaller copy doesn't look smoother than the rest of the picture.
 */
function addGrain(o: Uint8ClampedArray, m: Uint8Array, soft: Uint8Array, w: number, h: number) {
  const ring = dilateMask(m, w, h, 10);
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!ring[i] || m[i]) continue;
      const L = (k: number) => o[k * 4] * 0.299 + o[k * 4 + 1] * 0.587 + o[k * 4 + 2] * 0.114;
      const hf = L(i) - (L(i - 1) + L(i + 1) + L(i - w) + L(i + w)) / 4;
      sum += hf;
      sum2 += hf * hf;
      n++;
    }
  if (n < 50) return;
  const sd = Math.min(14, Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)));
  if (sd < 0.6) return;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < soft.length; i++) {
    const a = soft[i] / 255;
    if (!a) continue;
    const g = (rnd() + rnd() + rnd() - 1.5) * sd * 0.9 * a;
    const j = i * 4;
    o[j] += g;
    o[j + 1] += g;
    o[j + 2] += g;
  }
}

/** A blurred copy of a 0/255 mask (box blur, two passes), but never below the original inside the hole. */
function softMask(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const grown = dilateMask(m, w, h, Math.ceil(r / 2));
  const blur = (src: Float32Array, horiz: boolean) => {
    const out = new Float32Array(src.length);
    const n = horiz ? w : h;
    const lines = horiz ? h : w;
    for (let l = 0; l < lines; l++) {
      let acc = 0;
      const at = (k: number) => (horiz ? l * w + k : k * w + l);
      for (let k = -r; k <= r; k++) acc += src[at(Math.min(n - 1, Math.max(0, k)))];
      for (let k = 0; k < n; k++) {
        out[at(k)] = acc / (2 * r + 1);
        acc += src[at(Math.min(n - 1, k + r + 1))] - src[at(Math.max(0, k - r))];
      }
    }
    return out;
  };
  let f = Float32Array.from(grown);
  f = blur(blur(f, true), false);
  const res = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) res[i] = m[i] ? 255 : Math.round(f[i]);
  return res;
}

/* ---------------- jobs (progress shown in the dialog) ---------------- */

interface EraseJob {
  clipId: string;
  progress: number;
  label: string;
  ctrl: AbortController;
}
const jobs = new Map<string, EraseJob>();
const listeners = new Set<() => void>();
const emit = () => {
  listeners.forEach((f) => f());
  syncTasks('erase', 'Borrando objetos', [...jobs.values()].map((j) => ({ id: j.clipId, progress: j.progress, cancel: () => cancelErase(j.clipId) })));
};
export const onEraseJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const eraseJob = (clipId: string) => jobs.get(clipId);
export const cancelErase = (clipId: string) => jobs.get(clipId)?.ctrl.abort();

const find = (id: string) => useEditor.getState().clips.find((c) => c.id === id) as MediaClip | undefined;

/** Keyframes (source time) moved to a file that starts at source second `a`. */
function shiftKeys(kf: KeyTracks | undefined, a: number): KeyTracks | undefined {
  if (!kf) return kf;
  const out: KeyTracks = {};
  for (const [p, keys] of Object.entries(kf)) if (keys?.length) out[p] = keys.map((k): Key => ({ ...k, t: k.t - a }));
  return out;
}

/** The source frame the editor shows for this clip at the playhead (full size), for painting the mask on. */
export async function sourceFrame(clip: MediaClip, media0: MediaItem, time: number): Promise<HTMLCanvasElement> {
  const media = await settled(media0); // (the tool before this one may still be writing its picture)
  const canvas = document.createElement('canvas');
  if (media.kind === 'image') {
    // decoded off the main thread (an <img> + decode() still decoded 28 MP photos on it when drawn)
    const img = await createImageBitmap(await (await fetch(media.url)).blob());
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    img.close();
    return canvas;
  }
  const t = Math.max(0, Math.min(media.duration - 0.001, clip.trimStart + (Math.max(clip.start, Math.min(time, clip.start + clip.duration - 0.001)) - clip.start) * clip.speed));
  const track = await openInput(media.file).getPrimaryVideoTrack();
  if (!track) throw new Error('No se pudo leer el vídeo');
  const frame = await new CanvasSink(track).getCanvas(t);
  if (!frame) throw new Error('No se pudo leer ese fotograma');
  canvas.width = frame.canvas.width;
  canvas.height = frame.canvas.height;
  canvas.getContext('2d')!.drawImage(frame.canvas, 0, 0);
  return canvas;
}

/**
 * Photo tools that bake their result (erase, clone, mosaic, face retouch, upscale…): the new picture becomes new media
 * inside the project and the clip switches to it, as one undo step.
 */
/**
 * canvas → file. A big canvas we may free goes to a worker as an ImageBitmap and is freed at once: toBlob read a
 * 28 MP picture back on the main thread (part of the freeze after Retrato's save). Same encoder, same settings.
 */
export async function encodePicture(canvas: HTMLCanvasElement, type: string, q: number, free: boolean): Promise<Blob> {
  if (!canvas.width || !canvas.height) throw new Error('No se pudo guardar la foto');
  const native = await encodeOnPhone(canvas, type, q);
  if (native) return native;
  const viaCanvas = () => canvasBlob(canvas, type, q) as Promise<Blob>;
  if (!free || canvas.width * canvas.height < 4_000_000 || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return viaCanvas();
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(canvas);
  } catch {
    return viaCanvas();
  }
  canvas.width = canvas.height = 0; // the bitmap holds the pixels now
  const w = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
  try {
    const r = await new Promise<{ blob?: Blob; error?: string }>((res) => {
      w.onmessage = (e) => res(e.data);
      w.onerror = (e) => res({ error: String(e.message) });
      w.postMessage({ bmp, type, q }, [bmp]);
    });
    if (!r.blob) throw new Error(r.error || 'No se pudo guardar la foto');
    return r.blob;
  } finally {
    w.terminate();
  }
}

export async function replacePicture(clipId: string, media: MediaItem, canvas: HTMLCanvasElement, suffix: string, status: string, forcePng = false, patch: Partial<MediaClip> = {}, freeCanvas = false) {
  const type = forcePng || /\.png$/i.test(media.name) ? 'image/png' : 'image/jpeg';
  return pictureSoon(clipId, media, screenCopy(canvas), canvas.width, canvas.height, type, suffix, status, async () => {
    const t0 = performance.now();
    const blob = await encodePicture(canvas, type, 0.95, freeCanvas);
    pictureTimes.encode = Math.round(performance.now() - t0);
    // a big photo's pixels go before the new file is decoded again (two 28 MP copies at once crashed phones)
    if (freeCanvas) canvas.width = canvas.height = 0;
    return blob;
  }, patch);
}
/** (where the time of the last replaced picture went, ms: for the measuring scripts, `window.__orionPicTimes`) */
export const pictureTimes: Record<string, number> = {};
if (typeof window !== 'undefined') (window as unknown as { __orionPicTimes: typeof pictureTimes }).__orionPicTimes = pictureTimes;

/** The photo a tool opens on: at full size, or what is on screen while the tool before is still writing it (nobody waits:
 *  what is done on it is done again on the full-size one, see `fullFrame`). width × height: the photo's own size. */
export async function openFrame(clip: MediaClip, media: MediaItem, time: number): Promise<{ frame: HTMLCanvasElement; width: number; height: number; draft: boolean }> {
  const screen = screenOf(media);
  if (screen) return { frame: screen, width: media.width, height: media.height, draft: true };
  const frame = await sourceFrame(clip, media, time);
  return { frame, width: frame.width, height: frame.height, draft: false };
}

/**
 * The clip switches now (one undo step) to a picture whose full-size file `make` is still going to write; `shown` is drawn
 * until then (lib/draftPicture.ts).
 */
export async function pictureSoon(clipId: string, media: MediaItem, shown: HTMLCanvasElement, width: number, height: number, type: string, suffix: string, status: string, make: () => Promise<Blob>, patch: Partial<MediaClip> = {}, task = true) {
  const name = `${media.name.replace(/\.[^.]+$/, '').replace(/ \([^)]*\)$/, '')} (${suffix}).${type === 'image/png' ? 'png' : 'jpg'}`;
  const before = find(clipId);
  const item = await draftPicture({
    from: media.id, shown, width, height, name, type, make, task,
    failed: (e) => {
      // never a file: back to the picture it had
      const st = useEditor.getState(), c = find(clipId);
      if (c?.mediaId === item.id && before) st.updateClip(clipId, { mediaId: lastGood(before.mediaId, st.media) ?? before.mediaId, orig: before.orig, cropFrom: before.cropFrom, integrateFrom: before.integrateFrom }, false);
      st.setStatus(e instanceof Error ? e.message : 'No se pudo guardar la foto');
    },
  });
  const s = useEditor.getState();
  s.checkpoint();
  s.addMedia(item);
  const clip = find(clipId);
  // "Comparar" shows the very first picture of this clip
  // any other baked change ends an earlier crop's "start again from the uncropped picture" (it would lose this change)
  s.updateClip(clipId, { mediaId: item.id, orig: clip?.orig ?? clip?.mediaId, cropFrom: undefined, integrateFrom: undefined, ...patch }, false);
  s.setStatus(status);
  return item;
}
/** (where the time of the last «Borrar en vídeo» went, ms: for the measuring scripts) */
export const eraseTimes: Record<string, number> = {};
/** Android: the whole job native (EraseVideo.java), or null → the page does it. */
async function eraseNative(media: MediaItem, mask: Uint8Array, maskW: number, maskH: number, a: number, b: number, onProgress: (p: number) => void, signal: AbortSignal) {
  const w = media.width;
  const h = media.height;
  const t = w && h ? touched(scaleMask(mask, maskW, maskH, w, h), w, h) : null;
  if (!w || !h || !t) return null;
  const m = scaleMask(mask, maskW, maskH, w, h);
  const t0 = performance.now();
  const [steady, moving, real] = await Promise.all([erasePlan(m, w, h, 'steady'), erasePlan(m, w, h, 'quick'), erasePlan(m, w, h, 'real')]);
  eraseTimes.plans = Math.round(performance.now() - t0);
  try {
    return await nativeErase(media, { w, h, a, b, box: [t.box.x, t.box.y, t.box.w, t.box.h], same: REUSE_THRESHOLD, steady, moving, real }, onProgress, signal);
  } finally {
    Object.assign(eraseTimes, nativeTimes);
    freeEraseNative();
  }
}

/** The new video becomes media of the project and the clip switches to it (one undo step). */
async function finishErase(clipId: string, media: MediaItem, video: Blob, a: number, ran: number, reused: number, real = false) {
  const t0 = performance.now();
  const item = await importFile(new File([video], `${media.name.replace(/\.[^.]+$/, '')} (sin objetos).mp4`, { type: 'video/mp4' }));
  item.generated = true;
  eraseTimes.import = Math.round(performance.now() - t0);
  const st = useEditor.getState();
  st.addMedia(item);
  loadWaveform(item).then((wf) => wf && useEditor.getState().updateMedia(item.id, { waveform: wf }));
  loadThumbnails(item).then((t) => t?.length && useEditor.getState().updateMedia(item.id, { thumbnails: t }));
  const cur = find(clipId);
  if (!cur) return;
  st.checkpoint();
  st.updateClip(cur.id, { mediaId: item.id, trimStart: 0, keyframes: shiftKeys(cur.keyframes, a), stab: undefined, reversedFrom: undefined }, false);
  st.setStatus(real ? `Objeto borrado del vídeo con el fondo real (IA en ${ran} fotogramas)` : `Objeto borrado del vídeo (IA en ${ran} fotogramas, ${reused} reutilizados)`);
}

/**
 * Video: repaints the area on every frame of the part of the video the clip uses (sound copied as is), then switches
 * the clip to the new file. LaMa on frames that change; frames that barely change around the area reuse the last fill
 * (`regionChange`), so a logo on a steady shot costs a few model runs, not one per frame. Android: one native job (`eraseNative`);
 * the page's way only for short clips there.
 */
export async function eraseInVideo(clipId: string, mask: Uint8Array, maskW: number, maskH: number) {
  const st0 = useEditor.getState();
  const clip = find(clipId);
  const media = clip && st0.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || media.kind !== 'video' || jobs.has(clipId)) return;
  if (!videoEraseAllowed(clip.duration * clip.speed, isNative, true)) {
    st0.setStatus('En el móvil solo se puede borrar en clips cortos: córtalo primero');
    return;
  }
  const job: EraseJob = { clipId, progress: 0, label: 'Cargando el modelo…', ctrl: new AbortController() };
  jobs.set(clipId, job);
  emit();
  // LaMa (the photo tool's «Alta calidad»): rebuilds what's behind a logo far better than MI-GAN
  const quality: EraseQuality = 'high';
  let ran = 0;
  let reused = 0;
  const a = clip.trimStart;
  const b = Math.min(media.duration, clip.trimStart + clip.duration * clip.speed);
  const step = (p: number) => {
    job.progress = p;
    job.label = `Borrando… ${Math.round(p * 100)} %`;
    emit();
  };
  try {
    const native = isNative ? await eraseNative(media, mask, maskW, maskH, a, b, step, job.ctrl.signal) : null;
    if (native) {
      await finishErase(clipId, media, native.blob, a, native.filled, native.reused, native.real);
      return;
    }
    if (!videoEraseAllowed(b - a, isNative)) throw new Error('En este móvil solo se puede borrar en clips cortos: córtalo primero');
    // «Cancelar» while LaMa is still loading must end the job at once (the model keeps loading for next time)
    await Promise.race([
      warmupEraser(quality),
      new Promise((_, rej) => job.ctrl.signal.addEventListener('abort', () => rej(new DOMException('Cancelado', 'AbortError')), { once: true })),
    ]);
    const input = openInput(media.file);
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    let canvas: OffscreenCanvas | null = null;
    let scaled: Uint8Array | null = null;
    let box: { x: number; y: number; w: number; h: number } | null = null;
    let region: Uint8Array | null = null;
    let paste: Uint8Array | null = null;
    let lastSrc: Uint8ClampedArray | null = null;
    let lastOut: Uint8ClampedArray | null = null;
    const conversion = await Conversion.init({
      input,
      output,
      trim: { start: a, end: b },
      video: {
        forceTranscode: true,
        bitrate: QUALITY_VERY_HIGH,
        process: async (sample) => {
          if (job.ctrl.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
          const w = sample.displayWidth;
          const h = sample.displayHeight;
          if (!canvas || canvas.width !== w || canvas.height !== h) {
            canvas = new OffscreenCanvas(w, h);
            scaled = scaleMask(mask, maskW, maskH, w, h);
            const t = touched(scaled, w, h);
            if (t) {
              const { g } = t;
              box = t.box;
              region = new Uint8Array(box.w * box.h);
              paste = new Uint8Array(box.w * box.h);
              for (let y = 0; y < box.h; y++)
                for (let x = 0; x < box.w; x++) {
                  region[y * box.w + x] = 1;
                  paste[y * box.w + x] = g[(box.y + y) * w + box.x + x];
                }
            }
            lastSrc = lastOut = null;
          }
          const ctx = canvas.getContext('2d')!;
          sample.draw(ctx, 0, 0, w, h);
          if (!box) return canvas;
          const src = ctx.getImageData(box.x, box.y, box.w, box.h);
          // barely changed since the last frame the model filled: paste that fill (only over the area it touched)
          if (lastSrc && lastOut && regionChange(src.data, lastSrc, region!) < REUSE_THRESHOLD) {
            const o = src.data;
            for (let i = 0; i < paste!.length; i++)
              if (paste![i]) {
                const j = i * 4;
                o[j] = lastOut[j];
                o[j + 1] = lastOut[j + 1];
                o[j + 2] = lastOut[j + 2];
              }
            ctx.putImageData(src, box.x, box.y);
            reused++;
            return canvas;
          }
          await eraseOnCanvas(canvas, scaled!, quality);
          lastSrc = src.data;
          lastOut = ctx.getImageData(box.x, box.y, box.w, box.h).data;
          ran++;
          return canvas;
        },
      },
    });
    if (!conversion.isValid) throw new Error('Este vídeo no se puede procesar en este dispositivo');
    conversion.onProgress = step;
    job.ctrl.signal.addEventListener('abort', () => void conversion.cancel());
    await conversion.execute();
    // (a video it can't decode gives a file with the sound alone: the clip stays as it was)
    if (!ran && !reused) throw new Error('Este vídeo no se puede procesar en este dispositivo');
    await finishErase(clipId, media, new Blob([(output.target as BufferTarget).buffer!]), a, ran, reused);
  } catch (e) {
    if (!job.ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo borrar');
  } finally {
    jobs.delete(clipId);
    emit();
  }
}

/** Nearest-neighbour resize of a mask (the painting is done on one frame; video frames may be another size). */
export function scaleMask(mask: Uint8Array, w: number, h: number, W: number, H: number) {
  if (w === W && h === H) return mask;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.floor((y * h) / H)) * w;
    for (let x = 0; x < W; x++) out[y * W + x] = mask[sy + Math.min(w - 1, Math.floor((x * w) / W))];
  }
  return out;
}

// no tool open and nothing running: LaMa's memory back (it loads again from the cache next time)
onToolRelease(() => {
  if (waiting.size || jobs.size) return;
  if (isNative) freeEraseNative();
  worker?.terminate();
  worker = null;
});
