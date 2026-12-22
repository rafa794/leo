import { CUTOUT_MODELS, type CutoutModel } from './aiModels';
import { gpuModelReady } from './nativeAi';
import { hasModel } from './modelCache';
import { onToolRelease } from './toolMemory';
import { newCanvas } from './canvas';

/**
 * "Recorte" for photos (like phone editors): the matte of a picture from MODNet (people) or ISNet (anything),
 * both in ai/cutout.worker.ts; a tapped object from the MagicTouch segmenter; then the outline and the new background
 * are drawn by code. Masks are canvases the picture's size whose ALPHA is the matte (white pixels).
 */

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (m: Float32Array) => void; reject: (e: Error) => void; progress?: (p: number, running: boolean) => void }>();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../ai/cutout.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: number; progress?: number; running?: boolean; ok?: boolean; matte?: Float32Array; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    if (e.data.progress !== undefined && e.data.ok === undefined) return p.progress?.(e.data.progress, !!e.data.running);
    pending.delete(e.data.id);
    if (e.data.ok && e.data.matte) p.resolve(e.data.matte);
    else p.reject(new Error(e.data.error || 'No se pudo recortar'));
  };
  return worker;
}

export const cutoutModelReady = async (m: CutoutModel) => (await hasModel(CUTOUT_MODELS[m].url)) || gpuModelReady(m);

/** how much of a matte autoMask made is kept (0…1, mean alpha) */
const coverage = new WeakMap<HTMLCanvasElement, number>();
export const maskCoverage = (m: HTMLCanvasElement) => coverage.get(m) ?? 1;

/** ISNet's square input */
let isnetSize = 1024;
/** the model's input size for a picture of w × h */
function modelSize(m: CutoutModel, w: number, h: number) {
  if (m === 'isnet') return { w: isnetSize, h: isnetSize };
  const k = 512 / Math.min(w, h);
  const r32 = (x: number) => Math.max(32, Math.round((x * k) / 32) * 32);
  return { w: Math.min(r32(w), 1024), h: Math.min(r32(h), 1024) };
}

/** Matte of `picture` (alpha mask canvas, same size). `onProgress(p, running)`: p = download 0…1, then running. */
export async function autoMask(picture: HTMLCanvasElement, model: CutoutModel, onProgress?: (p: number, running: boolean) => void, signal?: AbortSignal): Promise<HTMLCanvasElement> {
  const W = picture.width;
  const H = picture.height;
  const s = modelSize(model, W, H);
  const small = newCanvas(s.w, s.h);
  const g = small.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(picture, 0, 0, s.w, s.h);
  const rgba = g.getImageData(0, 0, s.w, s.h).data;
  const id = ++seq;
  const matte = await new Promise<Float32Array>((resolve, reject) => {
    // a cancel only stops THIS job: once it has finished, aborting its controller (switching mode, «Ninguno») must not
    // kill the worker, or the next mode opens its model again (S22: ISNet 3.6–9 s every time)
    const stop = () => {
      if (!pending.delete(id)) return;
      // a running model can't be stopped: drop the worker, a new one starts next time
      worker?.terminate();
      worker = null;
      reject(new DOMException('cancelado', 'AbortError'));
    };
    pending.set(id, {
      resolve: (m) => (signal?.removeEventListener('abort', stop), resolve(m)),
      reject: (e) => (signal?.removeEventListener('abort', stop), reject(e)),
      progress: onProgress,
    });
    signal?.addEventListener('abort', stop);
    getWorker().postMessage({ id, model, width: s.w, height: s.h, rgba }, [rgba.buffer]);
  });
  // matte → alpha of a small canvas → stretched to the picture (smooth edges)
  const id2 = g.createImageData(s.w, s.h);
  let sum = 0;
  for (let i = 0; i < matte.length; i++) {
    const a = matte[i];
    sum += a;
    id2.data[i * 4] = id2.data[i * 4 + 1] = id2.data[i * 4 + 2] = 255;
    id2.data[i * 4 + 3] = Math.round((a < 0.04 ? 0 : a > 0.96 ? 1 : a) * 255);
  }
  g.putImageData(id2, 0, 0);
  const mask = newCanvas(W, H);
  const mg = mask.getContext('2d')!;
  mg.imageSmoothingEnabled = true;
  mg.imageSmoothingQuality = 'high';
  mg.drawImage(small, 0, 0, W, H);
  coverage.set(mask, sum / matte.length);
  return mask;
}

/** A tapped object (MagicTouch), as a mask canvas. */
export async function tapMask(picture: HTMLCanvasElement, x: number, y: number): Promise<HTMLCanvasElement> {
  const { selectAt } = await import('../ai/magicTouch');
  const m = await selectAt(picture, x, y);
  const mask = newCanvas(picture.width, picture.height);
  const g = mask.getContext('2d')!;
  const id = g.createImageData(mask.width, mask.height);
  for (let i = 0; i < m.length; i++) {
    id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = 255;
    id.data[i * 4 + 3] = m[i];
  }
  g.putImageData(id, 0, 0);
  // soften the hard edge a little
  const soft = newCanvas(mask.width, mask.height);
  const sg = soft.getContext('2d')!;
  sg.filter = `blur(${Math.max(1, Math.round(Math.max(mask.width, mask.height) / 900))}px)`;
  sg.drawImage(mask, 0, 0);
  return soft;
}

export interface Outline {
  color: string;
  /** 0…1 of the picture's diagonal × 0.03 */
  width: number;
  shadow: boolean;
}
export interface Backdrop {
  kind: 'none' | 'color' | 'gradient' | 'blur' | 'image';
  color?: string;
  gradient?: [string, string];
  image?: CanvasImageSource & { width: number; height: number };
}

/** The person / object alone (picture × mask), the picture's size, transparent around. */
function cutPicture(picture: CanvasImageSource & { width: number; height: number }, mask: HTMLCanvasElement) {
  const c = newCanvas(mask.width, mask.height);
  const g = c.getContext('2d')!;
  g.drawImage(picture, 0, 0, c.width, c.height);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(mask, 0, 0);
  return c;
}

/**
 * The finished picture: backdrop, then the outline (a grown silhouette, optional shadow), then the cut-out.
 * `out` may be reused (live preview); its size is the picture's.
 */
export function composeCutout(
  picture: CanvasImageSource & { width: number; height: number },
  mask: HTMLCanvasElement,
  outline: Outline | null,
  bg: Backdrop,
  out = document.createElement('canvas'),
) {
  const W = mask.width;
  const H = mask.height;
  if (out.width !== W || out.height !== H) {
    out.width = W;
    out.height = H;
  }
  const g = out.getContext('2d')!;
  g.save();
  g.clearRect(0, 0, W, H);
  if (bg.kind === 'color' && bg.color) {
    g.fillStyle = bg.color;
    g.fillRect(0, 0, W, H);
  } else if (bg.kind === 'gradient' && bg.gradient) {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, bg.gradient[0]);
    gr.addColorStop(1, bg.gradient[1]);
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
  } else if (bg.kind === 'blur') {
    g.filter = `blur(${Math.round(Math.max(W, H) * 0.025)}px)`;
    g.drawImage(picture, -W * 0.03, -H * 0.03, W * 1.06, H * 1.06);
    g.filter = 'none';
  } else if (bg.kind === 'image' && bg.image) {
    const k = Math.max(W / bg.image.width, H / bg.image.height);
    g.drawImage(bg.image, (W - bg.image.width * k) / 2, (H - bg.image.height * k) / 2, bg.image.width * k, bg.image.height * k);
  }
  const cut = cutPicture(picture, mask);
  if (outline && outline.width > 0) {
    const r = Math.max(1, Math.hypot(W, H) * 0.03 * outline.width);
    const sil = newCanvas(W, H);
    const sg = sil.getContext('2d')!;
    // grow the shape: the mask drawn all around (a cheap dilation), then filled with the colour
    const n = r < 4 ? 12 : 24;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      sg.drawImage(mask, Math.cos(a) * r, Math.sin(a) * r);
      sg.drawImage(mask, Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5);
    }
    sg.globalCompositeOperation = 'source-in';
    sg.fillStyle = outline.color;
    sg.fillRect(0, 0, W, H);
    if (outline.shadow) {
      g.shadowColor = 'rgba(0,0,0,.45)';
      g.shadowBlur = r * 1.5;
      g.shadowOffsetY = r * 0.6;
    }
    g.drawImage(sil, 0, 0);
    g.shadowColor = 'transparent';
  } else if (outline?.shadow) {
    g.shadowColor = 'rgba(0,0,0,.45)';
    g.shadowBlur = Math.hypot(W, H) * 0.02;
    g.shadowOffsetY = Math.hypot(W, H) * 0.008;
  }
  g.drawImage(cut, 0, 0);
  g.restore();
  return out;
}

// no tool open and nothing running: the model's memory back (it loads again from the cache next time)
onToolRelease(() => {
  if (pending.size) return;
  worker?.terminate();
  worker = null;
});
