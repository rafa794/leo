/// <reference lib="webworker" />
/**
 * "Cámara lenta fluida": AI frame interpolation with RIFE v4 (hzwer/Practical-RIFE, MIT; ONNX export
 * FuryTMP/RIFE_fp32 with its time step exposed as an input by walterlow/RIFE_fp32_timestep, MIT, 21.6 MB).
 * Runs on the CPU with onnxruntime-web (WebAssembly), no graphics card needed; in the Android app on the GPU (ncnn +
 * Vulkan, two fixed-size models, see GPU_BOX) when the phone has one, else on the native CPU engine.
 *
 * Model: input  `input`    float32 [1, 6, H, W] planar RGB 0..1 (frame A = channels 0-2, frame B = 3-5)
 *               `timestep` float32 scalar, 0 < t < 1 (where between A and B)
 *        output `output`   float32 [1, 3, H, W] planar RGB 0..1. Any H, W (the graph pads to 32 and crops back).
 *
 * Speed (measured in Node, Apple M2 Pro, one WebAssembly thread — what a page that isn't cross-origin isolated gets):
 * 320×180 0.22 s, 480×270 0.56 s, 640×360 0.83 s, 960×540 1.84 s per invented frame (4 threads: 0.07 / 0.25 / 0.57 s).
 * About 400 MB of memory per worker at 640×360. So the model works on a picture at most `maxSide` px wide (640 by
 * default) and its result is enlarged back; the fine detail of the two real frames is put back on top wherever the
 * picture doesn't move (static background stays sharp; moving parts are a little softer, which motion hides anyway).
 *
 * In:  two full-size frames (ImageBitmap, closed here) + the time steps wanted.
 * Out: one ImageBitmap per time step, or `cut: true` when the two frames are different shots (inventing frames across
 *      a cut makes a smeared morph: the caller repeats the real frames instead).
 */
import * as ort from 'onnxruntime-web/wasm';
import { createSession, createSessionLazy, type OrtSession } from './ortSession';
import { fetchModel } from '../lib/modelCache';

const NAME = 'cámara lenta fluida';
/**
 * Android GPU (ncnn + Vulkan, docs/agents/native-engine.md "GPU AI"): ncnn can't build RIFE's warp grids for any
 * size, so there are two fixed-size models; the picture is fitted into the box and padded with black on the right /
 * bottom (what the ONNX does itself to reach a multiple of 32), and the result cropped back.
 */
const GPU_BOX = { rife_l: [640, 384], rife_p: [384, 640] } as const;
type GpuId = keyof typeof GPU_BOX;

let runs = 0;
let bytes: Promise<Uint8Array> | null = null;
let cpu: Promise<OrtSession> | null = null;
const gpu: Partial<Record<GpuId, Promise<OrtSession>>> = {};
let noGpu = false;

type Progress = (loaded: number, total: number) => void;
const getBytes = (url: string, onProgress: Progress) =>
  (bytes ??= fetchModel(url, onProgress).catch((e) => {
    bytes = null;
    throw e;
  }));

/** The session for a picture of this orientation: the GPU model + its box, or the ONNX (any size, no box). */
async function load(url: string, threads: number, portrait: boolean, onProgress: Progress): Promise<{ s: OrtSession; box?: readonly [number, number] }> {
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, threads) : 1;
  if (!noGpu) {
    const id: GpuId = portrait ? 'rife_p' : 'rife_l';
    // the ONNX file is only downloaded when there's no GPU path (createSessionLazy)
    const p = (gpu[id] ??= createSessionLazy(id, () => getBytes(url, onProgress), {}, NAME));
    const s = await p.catch((e) => {
      delete gpu[id];
      throw e;
    });
    if (s.ep?.startsWith('gpu')) return { s, box: GPU_BOX[id] };
    noGpu = true; // not Android, no Vulkan, or the GPU is marked broken: that session is the plain ONNX one
    cpu ??= p;
  }
  cpu ??= getBytes(url, onProgress)
    .then((b) => createSession(b, {}, NAME))
    .catch((e) => {
      cpu = null;
      throw e;
    });
  return { s: await cpu };
}

export type InterpRequest =
  | { id: number; url: string; threads: number; warmup: true; portrait: boolean }
  | { id: number; url: string; threads: number; a: ImageBitmap; b: ImageBitmap; ts: number[]; maxSide: number };

export type InterpReply =
  | { id: number; progress: [number, number] }
  | { id: number; ok: true; frames?: ImageBitmap[]; cut?: boolean }
  | { id: number; ok: false; error: string };

const post = (m: InterpReply, transfer: Transferable[] = []) => self.postMessage(m, { transfer });

function ctx2d(c: OffscreenCanvas) {
  return c.getContext('2d', { willReadFrequently: true })!;
}

/** Pixels of a picture drawn at w × h. */
function pixels(src: CanvasImageSource, w: number, h: number) {
  const c = new OffscreenCanvas(w, h);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

/** A small picture (RGBA) enlarged to W × H with smooth interpolation. */
function enlarge(rgba: Uint8ClampedArray, w: number, h: number, W: number, H: number) {
  const s = new OffscreenCanvas(w, h);
  ctx2d(s).putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return pixels(s, W, H);
}

self.onmessage = async (e: MessageEvent<InterpRequest>) => {
  const msg = e.data;
  try {
    const portrait = 'warmup' in msg ? msg.portrait : msg.a.height > msg.a.width;
    const { s, box } = await load(msg.url, msg.threads, portrait, (loaded, total) => post({ id: msg.id, progress: [loaded, total] }));
    if ('warmup' in msg) return post({ id: msg.id, ok: true });
    const { a, b, ts, maxSide } = msg;
    const W = a.width;
    const H = a.height;
    const k = box ? Math.min(1, box[0] / W, box[1] / H) : Math.min(1, maxSide / Math.max(W, H));
    const w = Math.max(2, Math.round(W * k));
    const h = Math.max(2, Math.round(H * k));
    const n = w * h;
    const pa = pixels(a, w, h);
    const pb = pixels(b, w, h);

    // different shots? (mean difference of the small pictures)
    let diff = 0;
    for (let i = 0; i < n * 4; i += 4) diff += Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]);
    if (diff / (n * 3 * 255) > 0.22) {
      a.close();
      b.close();
      return post({ id: msg.id, ok: true, cut: true });
    }

    // model input: the picture at w × h, in the top-left corner of the GPU box (black around it) when there's one
    const [mw, mh] = box ?? [w, h];
    const mn = mw * mh;
    const input = new Float32Array(6 * mn);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const j = y * mw + x;
        input[j] = pa[i * 4] / 255;
        input[mn + j] = pa[i * 4 + 1] / 255;
        input[2 * mn + j] = pa[i * 4 + 2] / 255;
        input[3 * mn + j] = pb[i * 4] / 255;
        input[4 * mn + j] = pb[i * 4 + 1] / 255;
        input[5 * mn + j] = pb[i * 4 + 2] / 255;
      }
    const tensor = new s.Tensor('float32', input, [1, 6, mh, mw]);

    // full-size detail of the real frames (only when the model ran on a smaller picture)
    const small = k < 1;
    let A: Uint8ClampedArray | null = null;
    let B: Uint8ClampedArray | null = null;
    let upA: Uint8ClampedArray | null = null;
    let upB: Uint8ClampedArray | null = null;
    let still: Uint8ClampedArray | null = null;
    if (small) {
      A = pixels(a, W, H);
      B = pixels(b, W, H);
      upA = enlarge(pa, w, h, W, H);
      upB = enlarge(pb, w, h, W, H);
      // how still each spot is: 255 = doesn't move (keep its detail), 0 = moves (no detail: it would ghost)
      const m = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        const d = Math.max(Math.abs(pa[i * 4] - pb[i * 4]), Math.abs(pa[i * 4 + 1] - pb[i * 4 + 1]), Math.abs(pa[i * 4 + 2] - pb[i * 4 + 2]));
        const v = Math.max(0, Math.min(255, 255 - (d - 6) * 16)); // ≤ 6 levels: still; ≥ 22: moving
        m[i * 4] = m[i * 4 + 1] = m[i * 4 + 2] = v;
        m[i * 4 + 3] = 255;
      }
      still = enlarge(m, w, h, W, H);
    }
    a.close();
    b.close();

    const frames: ImageBitmap[] = [];
    for (const t of ts) {
      const t0 = performance.now();
      const out = await s.run({ input: tensor, timestep: new s.Tensor('float32', new Float32Array([t]), []) }, { u8Out: true });
      if (runs++ < 3) console.info(`Leo: cámara lenta, 1 fotograma ${w}×${h} en ${Math.round(performance.now() - t0)} ms (${s.ep ?? (s.gpu ? 'gráfica' : 'procesador')})`);
      const o = out.output.data as Float32Array;
      out.output.dispose?.();
      const lo = new Uint8ClampedArray(n * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const j = y * mw + x;
          lo[i * 4] = o[j] * 255; // (a Uint8ClampedArray rounds to the nearest by itself)
          lo[i * 4 + 1] = o[mn + j] * 255;
          lo[i * 4 + 2] = o[2 * mn + j] * 255;
          lo[i * 4 + 3] = 255;
        }
      const c = new OffscreenCanvas(W, H);
      if (!small) {
        ctx2d(c).putImageData(new ImageData(lo, W, H), 0, 0);
      } else {
        const px = enlarge(lo, w, h, W, H);
        const ta = 1 - t;
        for (let i = 0; i < W * H * 4; i += 4) {
          const s8 = still![i] / 255;
          if (s8 <= 0) continue;
          px[i] += s8 * (ta * (A![i] - upA![i]) + t * (B![i] - upB![i]));
          px[i + 1] += s8 * (ta * (A![i + 1] - upA![i + 1]) + t * (B![i + 1] - upB![i + 1]));
          px[i + 2] += s8 * (ta * (A![i + 2] - upA![i + 2]) + t * (B![i + 2] - upB![i + 2]));
        }
        ctx2d(c).putImageData(new ImageData(px, W, H), 0, 0);
      }
      frames.push(c.transferToImageBitmap());
    }
    post({ id: msg.id, ok: true, frames }, frames);
  } catch (err) {
    if ('a' in msg) {
      msg.a.close();
      msg.b.close();
    }
    post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
