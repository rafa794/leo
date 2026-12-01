import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { syncTasks } from './busy';
import { importFile } from './media';
import { mb } from './modelCache';
import { sourceFrame } from './objectRemoval';

/**
 * "Mejorar calidad" / "Ampliar con IA" for photos (×2 / ×4): Real-ESRGAN general v3 (xinntao, BSD-3-Clause) run on
 * the CPU in src/ai/upscale.worker.ts. The photo is cut into tiles (256 px + 24 px of context on each side, only the
 * middle of each result is kept, so there are no seams and a 12 MP photo never needs much memory). The model always
 * enlarges ×4; ×2 (or less, when the result would be too big) is the ×4 result shrunk with high-quality smoothing.
 * Transparency is enlarged with plain smoothing and put back on top.
 *
 * NOT src/lib/upscale.ts: that one is the FSR shader used by "Nitidez al ampliar".
 */

/** realesr-general-x4v3 (official weights, byte-identical) exported to ONNX, fp32, 4.9 MB, pinned to a commit. */
export const UPSCALE_MODEL_URL =
  'https://huggingface.co/vlad-grig/realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx';

/** What the model does by itself. */
const MODEL_SCALE = 4;
export const TILE = 256;
export const TILE_PAD = 24;
/** Biggest result: long side and pixel count (a 40 MP canvas is 160 MB of RGBA). */
export const MAX_SIDE = 8192;
export const MAX_PIXELS = 40e6;

/* ---------------- pure helpers ---------------- */

/**
 * Size of the result for a w × h photo enlarged `factor` times, kept within `maxSide` / `maxPixels`. `scale` may end
 * up below the factor asked for (e.g. a 12 MP photo ×2 → ×1.83), never below 1.
 */
export function upscaleSize(w: number, h: number, factor: number, maxSide = MAX_SIDE, maxPixels = MAX_PIXELS) {
  const fit = Math.min(maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  const scale = Math.max(1, Math.min(factor, fit));
  return { scale, width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), capped: scale < factor };
}

export interface Tile {
  /** the part of the photo this tile is responsible for */
  x: number;
  y: number;
  w: number;
  h: number;
  /** what is sent to the model: the same with up to `pad` px of context around it (inside the photo) */
  px: number;
  py: number;
  pw: number;
  ph: number;
}

/** Cuts a w × h picture into tiles of at most `tile` px (plus `pad` px of context on each side). */
export function tileGrid(w: number, h: number, tile = TILE, pad = TILE_PAD): Tile[] {
  const out: Tile[] = [];
  // even sizes: the last row / column isn't a thin sliver
  const nx = Math.ceil(w / tile);
  const ny = Math.ceil(h / tile);
  const tw = Math.ceil(w / nx);
  const th = Math.ceil(h / ny);
  for (let y = 0; y < h; y += th) {
    for (let x = 0; x < w; x += tw) {
      const cw = Math.min(tw, w - x);
      const ch = Math.min(th, h - y);
      const px = Math.max(0, x - pad);
      const py = Math.max(0, y - pad);
      out.push({ x, y, w: cw, h: ch, px, py, pw: Math.min(w, x + cw + pad) - px, ph: Math.min(h, y + ch + pad) - py });
    }
  }
  return out;
}

/** Lower limit on phones / small machines (a huge canvas can crash the tab there). */
function maxPixels() {
  const mem = (globalThis.navigator as Navigator & { deviceMemory?: number } | undefined)?.deviceMemory ?? 8;
  return mem <= 4 ? 16e6 : MAX_PIXELS;
}

/* ---------------- worker ---------------- */

type Reply = { id: number; ok?: boolean; rgba?: Uint8ClampedArray; error?: string; loaded?: number; total?: number };
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: Uint8ClampedArray | null) => void; reject: (e: Error) => void; progress?: (l: number, t: number) => void }>();

function killWorker(err: Error) {
  worker?.terminate();
  worker = null;
  waiting.forEach((w) => w.reject(err));
  waiting.clear();
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../ai/upscale.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<Reply>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    if (e.data.ok === undefined) return w.progress?.(e.data.loaded ?? 0, e.data.total ?? 0);
    waiting.delete(e.data.id);
    if (e.data.ok) w.resolve(e.data.rgba ?? null);
    else w.reject(new Error(e.data.error || 'No se pudo mejorar la calidad'));
  };
  worker.onerror = (e) => killWorker(new Error(e.message || 'No se pudo cargar el modelo de IA'));
  return worker;
}

function call(msg: Record<string, unknown>, signal?: AbortSignal, progress?: (l: number, t: number) => void, transfer: Transferable[] = []) {
  if (signal?.aborted) return Promise.reject(new DOMException('Cancelado', 'AbortError'));
  const id = ++seq;
  return new Promise<Uint8ClampedArray | null>((resolve, reject) => {
    // cancelling stops the tile (or download) at once: the worker is thrown away, the next use loads the model again
    // from the cache (a fraction of a second)
    const onAbort = () => killWorker(new DOMException('Cancelado', 'AbortError') as Error);
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => signal?.removeEventListener('abort', onAbort);
    waiting.set(id, {
      resolve: (v) => (done(), resolve(v)),
      reject: (e) => (done(), reject(e)),
      progress,
    });
    getWorker().postMessage({ ...msg, id, url: UPSCALE_MODEL_URL }, transfer);
  });
}

/* ---------------- canvas work ---------------- */

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

/** True when some pixel isn't fully opaque (read in strips, so a big photo isn't copied whole). */
function hasAlpha(c: HTMLCanvasElement) {
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  for (let y = 0; y < c.height; y += 256) {
    const d = ctx.getImageData(0, y, c.width, Math.min(256, c.height - y)).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
  }
  return false;
}

/**
 * Fills the transparent surroundings of the object with its own blurred colours (the model only sees RGB; without
 * this, a dark halo of the "invisible" black pixels appears along the edges once the alpha is put back).
 */
function bleed(src: HTMLCanvasElement) {
  const c = canvas(src.width, src.height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  for (const r of [24, 8, 2]) {
    ctx.filter = `blur(${r}px)`;
    ctx.drawImage(src, 0, 0);
  }
  ctx.filter = 'none';
  ctx.drawImage(src, 0, 0);
  return c;
}

/**
 * Enlarges a picture with the AI model. `factor` 2 or 4 (lowered if the result would be bigger than 8192 px /
 * 40 MP). Progress: 0..1 with a label ("Descargando modelo… 3 / 5 MB", "Mejorando calidad… 40 %").
 */
export async function upscaleCanvas(
  src: HTMLCanvasElement | ImageBitmap,
  factor: 2 | 4,
  opts: { onProgress?: (p: number, label: string) => void; signal?: AbortSignal } = {},
): Promise<HTMLCanvasElement> {
  const { onProgress, signal } = opts;
  const w = src.width;
  const h = src.height;
  if (!w || !h) throw new Error('La imagen está vacía');
  let source: HTMLCanvasElement;
  if (src instanceof HTMLCanvasElement) source = src;
  else {
    source = canvas(w, h);
    source.getContext('2d')!.drawImage(src, 0, 0);
  }
  const alpha = hasAlpha(source);
  const rgbSource = alpha ? bleed(source) : source;
  const sctx = rgbSource.getContext('2d', { willReadFrequently: true })!;

  const size = upscaleSize(w, h, factor, MAX_SIDE, maxPixels());
  const s = size.scale;
  const out = canvas(size.width, size.height);
  const octx = out.getContext('2d')!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';

  onProgress?.(0, 'Preparando el modelo de IA…');
  await call({ load: true }, signal, (loaded, total) => onProgress?.(total ? loaded / total : 0, `Descargando modelo… ${Math.round(loaded / 1048576)} / ${mb(total)}`));

  const tiles = tileGrid(w, h);
  const tmp = canvas(1, 1);
  const tctx = tmp.getContext('2d')!;
  onProgress?.(0, 'Mejorando calidad… 0 %');
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const img = sctx.getImageData(t.px, t.py, t.pw, t.ph);
    const res = await call({ width: t.pw, height: t.ph, rgba: img.data }, signal, undefined, [img.data.buffer]);
    if (!res) throw new Error('No se pudo mejorar la calidad');
    const W = t.pw * MODEL_SCALE;
    const H = t.ph * MODEL_SCALE;
    if (tmp.width !== W || tmp.height !== H) {
      tmp.width = W;
      tmp.height = H;
    }
    tctx.putImageData(new ImageData(new Uint8ClampedArray(res.buffer as ArrayBuffer), W, H), 0, 0);
    // the whole tile (context included, so the smoothing near the cut sees real neighbours), clipped to its own part
    const x0 = Math.round(t.x * s);
    const y0 = Math.round(t.y * s);
    octx.save();
    octx.beginPath();
    octx.rect(x0, y0, Math.round((t.x + t.w) * s) - x0, Math.round((t.y + t.h) * s) - y0);
    octx.clip();
    octx.drawImage(tmp, t.px * s, t.py * s, t.pw * s, t.ph * s);
    octx.restore();
    const p = (i + 1) / tiles.length;
    onProgress?.(p, `Mejorando calidad… ${Math.round(p * 100)} %`);
  }
  if (alpha) {
    // keep the result only where the (smoothly enlarged) original is visible
    octx.globalCompositeOperation = 'destination-in';
    octx.drawImage(source, 0, 0, size.width, size.height);
    octx.globalCompositeOperation = 'source-over';
  }
  return out;
}

/* ---------------- jobs (bottom-right card) ---------------- */

export interface UpscaleJob {
  clipId: string;
  factor: 2 | 4;
  progress: number;
  label: string;
  ctrl: AbortController;
}
const jobs = new Map<string, UpscaleJob>();
const listeners = new Set<() => void>();
const emit = () => {
  listeners.forEach((f) => f());
  syncTasks('upscale', 'Mejorando calidad', [...jobs.values()].map((j) => ({ id: j.clipId, progress: j.progress, cancel: () => cancelUpscale(j.clipId) })));
};
export const onUpscaleJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const upscaleJob = (clipId: string) => jobs.get(clipId);
export const cancelUpscale = (clipId: string) => jobs.get(clipId)?.ctrl.abort();

const find = (id: string) => useEditor.getState().clips.find((c) => c.id === id) as MediaClip | undefined;

/**
 * Photo clip: enlarges its picture ×2 / ×4 in the background, stores the result in the project (`generated`) and
 * switches the clip to it (one undo step). Keeps transparency (PNG) when the photo has it, JPEG 0.95 otherwise.
 */
export async function upscalePhotoClip(clipId: string, factor: 2 | 4) {
  const st0 = useEditor.getState();
  const clip = find(clipId);
  const media = clip && st0.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || jobs.has(clipId)) return;
  if (media.kind !== 'image' || media.animated) {
    st0.setStatus('Solo se pueden mejorar fotos');
    return;
  }
  const job: UpscaleJob = { clipId, factor, progress: 0, label: 'Preparando el modelo de IA…', ctrl: new AbortController() };
  jobs.set(clipId, job);
  emit();
  try {
    const src = await sourceFrame(clip, media, st0.time);
    const out = await upscaleCanvas(src, factor, {
      signal: job.ctrl.signal,
      onProgress: (p, label) => {
        job.progress = p;
        job.label = label;
        emit();
      },
    });
    if (job.ctrl.signal.aborted) return;
    job.label = 'Guardando…';
    emit();
    const png = hasAlpha(src);
    const type = png ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, type, 0.95));
    if (!blob) throw new Error('La imagen es demasiado grande para este dispositivo');
    const name = `${media.name.replace(/\.[^.]+$/, '')} (mejorada ×${factor}).${png ? 'png' : 'jpg'}`;
    const item = await importFile(new File([blob], name, { type }));
    item.generated = true;
    const st = useEditor.getState();
    st.addMedia(item);
    if (find(clipId)) {
      st.checkpoint();
      const c = find(clipId);
      st.updateClip(clipId, { mediaId: item.id, orig: c?.orig ?? c?.mediaId, cropFrom: undefined }, false);
      st.setStatus('Calidad mejorada');
    }
  } catch (e) {
    if (!job.ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo mejorar la calidad');
  } finally {
    jobs.delete(clipId);
    emit();
  }
}
