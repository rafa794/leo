import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { syncTasks } from './busy';
import { mb } from './modelCache';
import { replacePicture, sourceFrame } from './objectRemoval';
import { onToolRelease } from './toolMemory';
import { newCanvas } from './canvas';
import { sleep } from './util';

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
const UPSCALE_MODEL_URL =
  'https://huggingface.co/vlad-grig/realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx';

/** What the model does by itself. */
const MODEL_SCALE = 4;
export const TILE = 256;
const TILE_PAD = 24;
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

/**
 * Phones: the biggest picture «Mejorar» (quick or AI) leaves in the editor. Bigger looked no sharper on a phone screen
 * but made every drag / zoom / later tool lag, and an 8192 px result (S22, 8 GB → 40 MP) ran Leo out of memory
 * (23 Dec 2026). The AI model still works ×4, so a smaller result is its ×4 picture shrunk: more detail per pixel.
 */
export const EDIT_SIDE = 4096;
export const EDIT_PIXELS = 16e6;
const PHONE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const editSide = () => (PHONE ? EDIT_SIDE : MAX_SIDE);
const editPixels = () => (PHONE ? Math.min(EDIT_PIXELS, maxPixels()) : maxPixels());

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


/**
 * «Mejorar»'s clarity + levels on the GPU (WebGL2): v + (v − soft)·0.35, then (· − lo)·span; alpha kept. `soft` is the
 * small blurred copy, enlarged by the texture filter. null = no WebGL2 / too big: the caller does it on the CPU.
 */
let clarity: { c: HTMLCanvasElement; gl: WebGL2RenderingContext; p: WebGLProgram } | null | false = null;
function clarityGpu(pic: HTMLCanvasElement, soft: HTMLCanvasElement, lo: number, span: number): HTMLCanvasElement | null {
  if (clarity === false) return null;
  if (!clarity) {
    const c = newCanvas(1, 1);
    const gl = c.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return (clarity = false), null;
    const sh = (t: number, s: string) => {
      const x = gl.createShader(t)!;
      gl.shaderSource(x, s);
      gl.compileShader(x);
      return x;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
      out vec2 uv; void main(){ vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; uv = q; gl_Position = vec4(q * 2.0 - 1.0, 0, 1); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float; in vec2 uv; uniform sampler2D pic, soft; uniform float lo, span; out vec4 o;
      void main(){ vec2 t = vec2(uv.x, 1.0 - uv.y); vec4 v = texture(pic, t) * 255.0; vec3 b = texture(soft, t).rgb * 255.0;
        vec3 r = (v.rgb + (v.rgb - b) * 0.35 - lo) * span; o = vec4(clamp(floor(r + 0.5), 0.0, 255.0) / 255.0, v.a / 255.0); }`));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return (clarity = false), null;
    clarity = { c, gl, p };
  }
  const { c, gl, p } = clarity;
  const W = pic.width;
  const H = pic.height;
  if (Math.max(W, H) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
  c.width = W;
  c.height = H;
  gl.viewport(0, 0, W, H);
  gl.useProgram(p);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  const texs = [pic, soft].map((src, i) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, i ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    return t;
  });
  gl.uniform1i(gl.getUniformLocation(p, 'pic'), 0);
  gl.uniform1i(gl.getUniformLocation(p, 'soft'), 1);
  gl.uniform1f(gl.getUniformLocation(p, 'lo'), lo);
  gl.uniform1f(gl.getUniformLocation(p, 'span'), span);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  texs.forEach((t) => gl.deleteTexture(t));
  return gl.isContextLost() ? null : c;
}

/** The clarity canvas back to 1 × 1 (it stayed at the photo's size after «Mejorar»). */
function clarityRelease() {
  if (clarity) clarity.c.width = clarity.c.height = 1;
}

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
  const c = newCanvas(src.width, src.height);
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
  opts: { onProgress?: (p: number, label: string) => void; signal?: AbortSignal; budgetMs?: number; tile?: number; pad?: number } = {},
): Promise<HTMLCanvasElement> {
  const { onProgress, signal, budgetMs } = opts;
  const w = src.width;
  const h = src.height;
  if (!w || !h) throw new Error('La imagen está vacía');
  let source: HTMLCanvasElement;
  if (src instanceof HTMLCanvasElement) source = src;
  else {
    source = newCanvas(w, h);
    source.getContext('2d')!.drawImage(src, 0, 0);
  }
  const alpha = hasAlpha(source);
  const rgbSource = alpha ? bleed(source) : source;
  const sctx = rgbSource.getContext('2d', { willReadFrequently: true })!;

  const size = upscaleSize(w, h, factor, editSide(), editPixels());
  const s = size.scale;
  const out = newCanvas(size.width, size.height);
  const octx = out.getContext('2d')!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';

  onProgress?.(0, 'Preparando el modelo de IA…');
  await call({ load: true }, signal, (loaded, total) => onProgress?.(total ? loaded / total : 0, `Descargando modelo… ${Math.round(loaded / 1048576)} / ${mb(total)}`));

  // bigger tiles waste less on their overlapping borders (24 px of 256 = 41 % extra work; 12 of 400 = 12 %)
  const tiles = tileGrid(w, h, opts.tile ?? TILE, opts.pad ?? TILE_PAD);
  const tmp = newCanvas(1, 1);
  const tctx = tmp.getContext('2d')!;
  onProgress?.(0, 'Mejorando calidad… 0 %');
  const times: number[] = [];
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const img = sctx.getImageData(t.px, t.py, t.pw, t.ph);
    const t0 = performance.now();
    const res = await call({ width: t.pw, height: t.ph, rgba: img.data }, signal, undefined, [img.data.buffer]);
    times.push(performance.now() - t0);
    // a time limit (phones' "Mejorar"): after two tiles we know this device's speed; too slow → a smaller picture
    if (budgetMs && i === 1 && tiles.length > 2) {
      const est = Math.min(times[0], times[1]) * tiles.length;
      if (est > budgetMs) throw new TooSlow(Math.sqrt(budgetMs / est));
    }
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

/** Thrown by upscaleCanvas when the job would take longer than its budget: `k` = how much to shrink the picture. */
class TooSlow extends Error {
  constructor(public k: number) {
    super('too slow');
  }
}

/* ---------------- jobs (bottom-right card) ---------------- */

interface UpscaleJob {
  clipId: string;
  /** phone "Mejorar": shown over the picture (AiLoader), not in the background card */
  quiet?: boolean;
  factor: 2 | 4;
  progress: number;
  label: string;
  ctrl: AbortController;
}
const jobs = new Map<string, UpscaleJob>();
const listeners = new Set<() => void>();
const emit = () => {
  listeners.forEach((f) => f());
  syncTasks('upscale', 'Mejorando calidad', [...jobs.values()].filter((j) => !j.quiet).map((j) => ({ id: j.clipId, progress: j.progress, cancel: () => cancelUpscale(j.clipId) })));
};
export const onUpscaleJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const upscaleJob = (clipId: string) => jobs.get(clipId);
export const cancelUpscale = (clipId: string) => jobs.get(clipId)?.ctrl.abort();

const find = (id: string) => useEditor.getState().clips.find((c) => c.id === id) as MediaClip | undefined;

/**
 * Photo clip: enlarges its picture ×2 / ×4 in the background, stores the result in the project (`generated`) and
 * switches the clip to it (one undo step). Keeps transparency (PNG) when the photo has it, JPEG 0.95 otherwise.
 */
/** Long side of the copy the quick "Mejorar" works on: the model makes it ×4, so big photos cost far fewer tiles. */
const QUICK_INPUT = 1280;

export async function upscalePhotoClip(clipId: string, factor: 2 | 4, quick = false) {
  const st0 = useEditor.getState();
  const clip = find(clipId);
  const media = clip && st0.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || jobs.has(clipId)) return;
  if (media.kind !== 'image' || media.animated) {
    st0.setStatus('Solo se pueden mejorar fotos');
    return;
  }
  const job: UpscaleJob = { clipId, factor, quiet: quick, progress: 0, label: 'Preparando el modelo de IA…', ctrl: new AbortController() };
  jobs.set(clipId, job);
  emit();
  try {
    const src0 = await sourceFrame(clip, media, st0.time);
    const shrink = (c: HTMLCanvasElement, long: number) => {
      if (Math.max(c.width, c.height) <= long) return c;
      const k = long / Math.max(c.width, c.height);
      const small = newCanvas(Math.round(c.width * k), Math.round(c.height * k));
      const g = small.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(c, 0, 0, small.width, small.height);
      return small;
    };
    // quick (phones, "Mejorar"): a copy ≤ QUICK_INPUT px enlarged ×4, and at most ~25 s of work on this device
    // (phones: never a bigger input than the result the editor keeps, EDIT_SIDE / EDIT_PIXELS: the rest is wasted work)
    const fit = Math.min(editSide(), Math.max(src0.width, src0.height) * Math.min(1, Math.sqrt(editPixels() / (src0.width * src0.height))));
    let long = quick ? Math.min(QUICK_INPUT, fit) : fit;
    let src = shrink(src0, long);
    let out: HTMLCanvasElement | null = null;
    for (let tries = 0; !out; tries++) {
      try {
        out = await upscaleCanvas(src, factor, {
          signal: job.ctrl.signal,
          budgetMs: quick && tries < 3 ? 25000 : undefined,
          ...(quick ? { tile: 400, pad: 12 } : {}),
          onProgress: (p, label) => {
            // one number for the whole job: the model's download first, then the tiles
            job.progress = /^(Descargando|Preparando)/.test(label) ? p * 0.25 : 0.25 + p * 0.75;
            job.label = label;
            emit();
          },
        });
      } catch (e) {
        if (!(e instanceof TooSlow)) throw e;
        long = Math.max(384, Math.round(long * Math.max(0.35, e.k * 0.95)));
        src = shrink(src0, long);
      }
    }
    if (job.ctrl.signal.aborted) return;
    job.label = 'Guardando…';
    emit();
    const png = hasAlpha(src);
    if (src !== src0) src.width = src.height = 0;
    src0.width = src0.height = 0;
    if (!find(clipId)) return;
    // on screen at once, the file written in a worker, the big canvas freed after it (no second full-size copy)
    await replacePicture(clipId, media, out, `mejorada ×${factor}`, 'Calidad mejorada', png, {}, true);
  } catch (e) {
    if (!job.ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo mejorar la calidad');
  } finally {
    jobs.delete(clipId);
    emit();
  }
}

/**
 * Phones' «Mejorar» (≈ 1 s, no AI model): the AI upscaler costs ~2 TFLOP per megapixel, minutes on a phone CPU, so
 * here the photo is sharpened and enlarged with AMD FSR (EASU + RCAS on WebGL2, the same as "Nitidez al ampliar"),
 * ×2 when it is small, then given a little local contrast (clarity) and a gentle levels stretch. Same result handling
 * as the AI version: a new picture inside the project, `orig` keeps the original (Original / Comparar), one undo step.
 */
export async function quickEnhanceClip(clipId: string) {
  const st0 = useEditor.getState();
  const clip = find(clipId);
  const media = clip && st0.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || jobs.has(clipId)) return;
  if (media.kind !== 'image' || media.animated) return st0.setStatus('Solo se pueden mejorar fotos');
  const job: UpscaleJob = { clipId, factor: 2, quiet: true, progress: 0.05, label: '', ctrl: new AbortController() };
  jobs.set(clipId, job);
  emit();
  const step = async (p: number) => {
    job.progress = p;
    emit();
    await sleep(0);
  };
  try {
    let src = await sourceFrame(clip, media, st0.time);
    // a JPEG has no transparency: don't scan the photo for it
    const png = !/\.jpe?g$/i.test(media.name) && hasAlpha(src);
    const w = src.width;
    const h = src.height;
    const long = Math.max(w, h);
    // small photos get twice the pixels (up to 3000 px); big ones keep their size and only gain detail, but on phones
    // never more than the editor can move fluidly (EDIT_SIDE / EDIT_PIXELS: a 28 MP photo comes out at 4096 px, sharper)
    const cap = Math.min(editSide() / long, Math.sqrt(editPixels() / (w * h)));
    const k = Math.min(long < 1500 ? Math.min(2, 3000 / long) : 1, cap);
    const ow = Math.round(w * k);
    const oh = Math.round(h * k);
    if (k < 1) {
      // made smaller first with high-quality smoothing (FSR only enlarges), then FSR sharpens it 1:1
      const small = newCanvas(ow, oh);
      const g = small.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, ow, oh);
      src.width = src.height = 0;
      src = small;
    }
    await step(0.2);
    const { upscalePass } = await import('./upscale');
    // (no willReadFrequently: that keeps the whole picture in the processor's memory and reads it back from the GPU)
    const out = newCanvas(ow, oh);
    const octx = out.getContext('2d')!;
    const sharp = upscalePass.run(src, 0, 0, src.width, src.height, ow, oh);
    if (sharp) octx.drawImage(sharp, 0, 0);
    else {
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(src, 0, 0, ow, oh);
    }
    // the photo-size buffers go at once (they stayed for good and the editor lagged, then ran out of memory)
    upscalePass.release();
    src.width = src.height = 0;
    await step(0.5);
    // clarity: the picture minus a soft copy of itself, a little; then a gentle levels stretch
    const soft = newCanvas(Math.max(8, Math.round(ow / 6)), Math.max(8, Math.round(oh / 6)));
    const sctx = soft.getContext('2d')!;
    sctx.filter = 'blur(2px)';
    sctx.drawImage(out, 0, 0, soft.width, soft.height);
    // levels from a quarter-size copy (the full picture is never read back: 9 MP took ~1 s of frozen screen on the S22)
    const probe = newCanvas(Math.max(8, Math.round(ow / 4)), Math.max(8, Math.round(oh / 4)));
    const pctx = probe.getContext('2d', { willReadFrequently: true })!;
    pctx.drawImage(out, 0, 0, probe.width, probe.height);
    const pd = pctx.getImageData(0, 0, probe.width, probe.height).data;
    probe.width = probe.height = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < pd.length; i += 4) hist[(pd[i] * 77 + pd[i + 1] * 150 + pd[i + 2] * 29) >> 8]++;
    let n = 0;
    const total = pd.length / 4;
    let lo = 0;
    let hi = 255;
    for (let v = 0; v < 256; v++) if ((n += hist[v]) > total * 0.004) { lo = v; break; }
    n = 0;
    for (let v = 255; v >= 0; v--) if ((n += hist[v]) > total * 0.004) { hi = v; break; }
    // stretch at most half way (no harsh clipping on photos that are already fine)
    lo = Math.min(lo, 40) * 0.5;
    hi = 255 - (255 - Math.max(hi, 215)) * 0.5;
    const span = 255 / Math.max(1, hi - lo);
    await step(0.7);
    const gpu = localStorage.getItem('orion.enhanceGpu') === '0' ? null : clarityGpu(out, soft, lo, span);
    if (gpu) {
      octx.clearRect(0, 0, ow, oh);
      octx.drawImage(gpu, 0, 0);
      clarityRelease();
    } else {
      // (no WebGL2: on the processor, in bands so the whole picture is never copied twice at once)
      const rctx = out.getContext('2d', { willReadFrequently: true }) ?? octx;
      const big = newCanvas(ow, Math.min(oh, 256));
      const bctx = big.getContext('2d', { willReadFrequently: true })!;
      bctx.imageSmoothingQuality = 'high';
      for (let y = 0; y < oh; y += 256) {
        const bh = Math.min(256, oh - y);
        bctx.clearRect(0, 0, ow, 256);
        bctx.drawImage(soft, 0, (y / oh) * soft.height, soft.width, (bh / oh) * soft.height, 0, 0, ow, bh);
        const img = rctx.getImageData(0, y, ow, bh);
        const d = img.data;
        const b = bctx.getImageData(0, 0, ow, bh).data;
        for (let i = 0; i < d.length; i += 4) {
          for (let c = 0; c < 3; c++) {
            const v = d[i + c];
            d[i + c] = (v + (v - b[i + c]) * 0.35 - lo) * span;
          }
        }
        rctx.putImageData(img, 0, y);
      }
      big.width = big.height = 0;
    }
    soft.width = soft.height = 0;
    await step(0.85);
    if (job.ctrl.signal.aborted) return;
    const cur = find(clipId);
    if (!cur) return;
    // on screen at once (its screen-size copy), the full-size file written in a worker, the canvas freed after it
    await replacePicture(clipId, media, out, 'mejorada', 'Calidad mejorada', png, {}, true);
  } catch (e) {
    useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo mejorar la calidad');
  } finally {
    jobs.delete(clipId);
    emit();
  }
}

// no tool open and nothing running: the model's memory back
onToolRelease(() => {
  if (waiting.size || jobs.size) return;
  worker?.terminate();
  worker = null;
});
