/// <reference lib="webworker" />
/**
 * "Recorte" (background removal for photos), two free models on the CPU with onnxruntime-web, downloaded once:
 *
 * - "Recorte": MODNet (Apache-2.0, ZHKKKe; Xenova's ONNX export, uint8-quantized, 6.6 MB). Portrait matting: people,
 *   with soft hair edges. Input ≈ 512 px on the short side (multiple of 32), output a 0…1 matte. A second or two.
 * - "Preciso": ISNet general-use (DIS, Apache-2.0, xuebinqin; ONNX 1024 × 1024, 179 MB). Any object (people, products,
 *   pets…), output stretched to 0…1. Tens of seconds on a phone: the caller shows progress and can cancel.
 *   (BiRefNet-lite was tried first: it runs out of WebAssembly memory at 1024 px.)
 *
 * In: RGB(A) pixels already resized to the model's size. Out: the matte (Float32, 0…1) at that size.
 */
import * as ort from 'onnxruntime-web/wasm';
import { createSessionLazy, type OrtSession } from './ortSession';
import { fetchModel } from '../lib/modelCache';
import { CUTOUT_MODELS, type CutoutModel } from '../lib/aiModels';

const sessions: Partial<Record<CutoutModel, Promise<OrtSession>>> = {};

function load(model: CutoutModel, progress: (p: number) => void) {
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  sessions[model] ??= (async () => {
    // big model: no memory arena / pre-planned buffers, or WebAssembly runs out of memory (std::bad_alloc)
    const big = model === 'isnet';
    // Android: the GPU version first; the ONNX file is only downloaded when it is needed
    return createSessionLazy(
      model,
      () => fetchModel(CUTOUT_MODELS[model].url, (l, t) => progress(t ? l / t : 0)),
      { graphOptimizationLevel: big ? 'basic' : 'all', enableCpuMemArena: !big, enableMemPattern: !big },
      'quitar fondo',
    );
  })().catch((e) => {
    delete sessions[model];
    throw e;
  });
  return sessions[model]!;
}

/** float32 → IEEE half (for models whose input is float16) */
function toHalf(f: Float32Array): Uint16Array {
  const out = new Uint16Array(f.length);
  const fb = new Float32Array(1);
  const ib = new Uint32Array(fb.buffer);
  for (let i = 0; i < f.length; i++) {
    fb[0] = f[i];
    const x = ib[0];
    const sign = (x >> 16) & 0x8000;
    let e = ((x >> 23) & 0xff) - 127 + 15;
    const m = x & 0x7fffff;
    if (e <= 0) out[i] = sign;
    else if (e >= 31) out[i] = sign | 0x7c00;
    else out[i] = sign | (e << 10) | (m >> 13);
    void e;
  }
  return out;
}
function fromHalf(h: Uint16Array): Float32Array {
  const out = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    const s = h[i] & 0x8000 ? -1 : 1;
    const e = (h[i] >> 10) & 0x1f;
    const m = h[i] & 0x3ff;
    out[i] = e === 0 ? s * Math.pow(2, -14) * (m / 1024) : e === 31 ? s * Infinity : s * Math.pow(2, e - 15) * (1 + m / 1024);
  }
  return out;
}

interface CutoutRequest {
  id: number;
  model: CutoutModel;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

self.onmessage = async (e: MessageEvent<CutoutRequest>) => {
  const { id, model, width: w, height: h, rgba } = e.data;
  try {
    const s = await load(model, (p) => self.postMessage({ id, progress: p }));
    self.postMessage({ id, progress: 1, running: true });
    const { mean, std } = CUTOUT_MODELS[model];
    const n = w * h;
    const x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++)
      for (let c = 0; c < 3; c++) x[c * n + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
    const name = s.inputNames[0];
    let out: ort.InferenceSession.OnnxValueMapType;
    try {
      out = await s.run({ [name]: new s.Tensor('float32', x, [1, 3, h, w]) }, { norm: { [name]: { mean, std } } });
    } catch (err) {
      // fp16 exports want a float16 input
      if (!/float16|type/i.test(String(err))) throw err;
      out = await s.run({ [name]: new s.Tensor('float16', toHalf(x), [1, 3, h, w]) });
    }
    const cfg = CUTOUT_MODELS[model];
    const t = out[s.outputNames[cfg.first ? 0 : s.outputNames.length - 1]];
    const raw = t.type === 'float16' ? fromHalf(t.data as Uint16Array) : (t.data as Float32Array);
    const matte = new Float32Array(n);
    // ISNet: stretch its output to 0…1 (like rembg does)
    let lo = 0;
    let hi = 1;
    if (cfg.normalize) {
      lo = Infinity;
      hi = -Infinity;
      for (let i = 0; i < n; i++) {
        lo = Math.min(lo, raw[i]);
        hi = Math.max(hi, raw[i]);
      }
      if (hi - lo < 1e-6) hi = lo + 1;
    }
    for (let i = 0; i < n; i++) {
      const r = cfg.logits ? 1 / (1 + Math.exp(-raw[i])) : (raw[i] - lo) / (hi - lo);
      matte[i] = Math.min(1, Math.max(0, r));
    }
    self.postMessage({ id, ok: true, matte }, { transfer: [matte.buffer] });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
