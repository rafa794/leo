/// <reference lib="webworker" />
/**
 * "Borrar objetos" (object removal), two models, both on the CPU with onnxruntime-web (WebAssembly), no graphics card:
 *
 * - "Alta calidad": LaMa (Samsung AI, Apache-2.0, big-lama exported to ONNX by Carve, 512×512 fixed). Rebuilds the
 *   surroundings (walls, floors, grass, patterns) believably. ~200 MB downloaded once into Cache Storage
 *   (`lib/modelCache.ts`); a few seconds per picture on a laptop, longer on phones. Photos only.
 * - "Rápido": MI-GAN 512 Places2 (Picsart AI Research, MIT), converted with the authors' own pipeline script (it
 *   resizes and blends by itself). Ships with the app (public/models/migan, two pieces: Cloudflare takes ≤ 25 MiB
 *   files). A few hundred ms: used for videos (every frame) and as the quick option.
 *
 * In:  RGBA pixels + a mask (255 = erase, 0 = keep), same size (LaMa: always 512×512, resized by the caller).
 * Out: RGBA pixels with the masked area filled in.
 */
import * as ort from 'onnxruntime-web/wasm';
import { fetchModel } from '../lib/modelCache';
import { LAMA_URL } from '../lib/aiModels';
const MIGAN_PARTS = ['migan-512.onnx.partaa', 'migan-512.onnx.partab'];

type InpaintModel = 'lama' | 'migan';

const sessions: Partial<Record<InpaintModel, Promise<ort.InferenceSession>>> = {};

/** A WebGPU session when the device has a GPU adapter; null otherwise (never required: the CPU path stays). The
 *  WebGPU build of ONNX Runtime is loaded only here, on demand, and its ~28 MB wasm is not on the website (25 MiB
 *  limit), so the web version simply falls back to the CPU. */
/** each session needs tensors from its own ONNX Runtime build */
const tensorOf = new WeakMap<ort.InferenceSession, typeof ort.Tensor>();
const T = (s: ort.InferenceSession) => tensorOf.get(s) ?? ort.Tensor;

async function gpuSession(bytes: Uint8Array): Promise<ort.InferenceSession | null> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    if (!gpu || !(await gpu.requestAdapter())) return null;
    const ortGpu = await import('onnxruntime-web/webgpu');
    ortGpu.env.wasm.numThreads = ort.env.wasm.numThreads;
    const s = await ortGpu.InferenceSession.create(bytes, { executionProviders: ['webgpu', 'wasm'], graphOptimizationLevel: 'all' });
    tensorOf.set(s as unknown as ort.InferenceSession, ortGpu.Tensor as unknown as typeof ort.Tensor);
    console.info('Leo: borrar objetos en la gráfica (WebGPU)');
    return s as unknown as ort.InferenceSession;
  } catch (e) {
    console.info('Leo: WebGPU no disponible para borrar objetos, se usa el procesador', e);
    return null;
  }
}

function load(model: InpaintModel, base: string, progress: (p: number) => void) {
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  sessions[model] ??= (async () => {
    let bytes: Uint8Array;
    if (model === 'lama') bytes = await fetchModel(LAMA_URL, (l, t) => progress(t ? l / t : 0));
    else {
      const parts = await Promise.all(
        MIGAN_PARTS.map(async (p) => {
          const r = await fetch(`${base}models/migan/${p}`);
          if (!r.ok) throw new Error('No se encontró el modelo para borrar objetos');
          return new Uint8Array(await r.arrayBuffer());
        }),
      );
      bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let off = 0;
      for (const p of parts) {
        bytes.set(p, off);
        off += p.length;
      }
    }
    // computers with a usable GPU (WebGPU): run on it, much faster on video; anything else (or any failure) → CPU
    const gpu = await gpuSession(bytes);
    if (gpu) return gpu;
    return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  })().catch((e) => {
    delete sessions[model];
    throw e;
  });
  return sessions[model]!;
}

interface InpaintRequest {
  id: number;
  base: string;
  model: InpaintModel;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** 255 = erase */
  mask: Uint8Array;
}

type Msg = InpaintRequest | { id: number; base: string; model: InpaintModel; warmup: true };

self.onmessage = async (e: MessageEvent<Msg>) => {
  const msg = e.data;
  const model = msg.model ?? 'migan';
  try {
    const s = await load(model, msg.base, (p) => self.postMessage({ id: msg.id, progress: p }));
    if ('warmup' in msg) return self.postMessage({ id: msg.id, ok: true });
    const { width: w, height: h, rgba, mask } = msg;
    const n = w * h;
    const px = new Uint8ClampedArray(rgba);
    if (model === 'lama') {
      // image (1,3,512,512) float 0…1, mask (1,1,512,512) float 1 = hole → output (1,3,512,512) float 0…255
      const img = new Float32Array(3 * n);
      const hole = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        img[i] = rgba[i * 4] / 255;
        img[n + i] = rgba[i * 4 + 1] / 255;
        img[2 * n + i] = rgba[i * 4 + 2] / 255;
        hole[i] = mask[i] ? 1 : 0;
      }
      const out = await s.run({ image: new (T(s))('float32', img, [1, 3, h, w]), mask: new (T(s))('float32', hole, [1, 1, h, w]) });
      const res = out.output.data as Float32Array;
      for (let i = 0; i < n; i++) {
        px[i * 4] = res[i];
        px[i * 4 + 1] = res[n + i];
        px[i * 4 + 2] = res[2 * n + i];
      }
    } else {
      // image (1,3,H,W) uint8, mask (1,1,H,W) uint8 with 255 = keep, 0 = hole
      const img = new Uint8Array(3 * n);
      const keep = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        img[i] = rgba[i * 4];
        img[n + i] = rgba[i * 4 + 1];
        img[2 * n + i] = rgba[i * 4 + 2];
        keep[i] = mask[i] ? 0 : 255;
      }
      const out = await s.run({ image: new (T(s))('uint8', img, [1, 3, h, w]), mask: new (T(s))('uint8', keep, [1, 1, h, w]) });
      const res = out.result.data as Uint8Array;
      for (let i = 0; i < n; i++) {
        px[i * 4] = res[i];
        px[i * 4 + 1] = res[n + i];
        px[i * 4 + 2] = res[2 * n + i];
      }
    }
    self.postMessage({ id: msg.id, ok: true, rgba: px }, { transfer: [px.buffer] });
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
