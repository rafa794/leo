/// <reference lib="webworker" />
/**
 * "Mejorar calidad" for photos: Real-ESRGAN general v3 (`realesr-general-x4v3`, xinntao, BSD-3-Clause), the small
 * SRVGGNetCompact network (1.2 M parameters, 4.9 MB) exported to ONNX. It runs on the CPU with onnxruntime-web
 * (WebAssembly), no graphics card needed. The model is downloaded once into Cache Storage (`orion-ai-v1`).
 *
 * One tile at a time (src/lib/aiUpscale.ts cuts the photo into tiles and puts them back together):
 * In:  RGBA pixels (w × h). Out: RGBA pixels (4w × 4h), opaque (alpha is handled by the caller).
 * Model: input `input` float32 [1, 3, H, W] RGB 0..1 (any H / W), output `output` float32 [1, 3, 4H, 4W] (clamped).
 */
import * as ort from 'onnxruntime-web/wasm';
import { createSessionLazy, type OrtSession } from './ortSession';
import { fetchModel } from '../lib/modelCache';

let session: Promise<OrtSession> | null = null;
function load(url: string, id: number) {
  session ??= (async () => {
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    // Android: the GPU version first; the ONNX file is only downloaded when it is needed
    return createSessionLazy('upscale', () => fetchModel(url, (loaded, total) => self.postMessage({ id, loaded, total })), {}, 'mejorar calidad');
  })().catch((e) => {
    session = null;
    throw e;
  });
  return session;
}

type UpscaleRequest =
  | { id: number; url: string; load: true }
  | { id: number; url: string; width: number; height: number; rgba: Uint8ClampedArray };

self.onmessage = async (e: MessageEvent<UpscaleRequest>) => {
  const msg = e.data;
  try {
    const s = await load(msg.url, msg.id);
    if ('load' in msg) return self.postMessage({ id: msg.id, ok: true });
    const { width: w, height: h, rgba } = msg;
    const n = w * h;
    const x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      x[i] = rgba[i * 4] / 255;
      x[n + i] = rgba[i * 4 + 1] / 255;
      x[2 * n + i] = rgba[i * 4 + 2] / 255;
    }
    const out = await s.run({ input: new s.Tensor('float32', x, [1, 3, h, w]) }, { u8Out: true }); // becomes 8-bit pixels anyway
    const y = out.output.data as Float32Array;
    const N = n * 16;
    const px = new Uint8ClampedArray(N * 4);
    for (let i = 0; i < N; i++) {
      // Uint8ClampedArray clamps and rounds by itself
      px[i * 4] = y[i] * 255;
      px[i * 4 + 1] = y[N + i] * 255;
      px[i * 4 + 2] = y[2 * N + i] * 255;
      px[i * 4 + 3] = 255;
    }
    out.output.dispose?.();
    self.postMessage({ id: msg.id, ok: true, rgba: px }, { transfer: [px.buffer] });
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
