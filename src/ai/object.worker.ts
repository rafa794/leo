/// <reference lib="webworker" />
/** «Quitar fondo», Animal u objeto on computers: EfficientTAM (etamTrack.ts) on the graphics card, or the processor. */
import * as ort from 'onnxruntime-web/wasm';
import { fetchModel } from '../lib/modelCache';
import { ETAM_PARTS, EtamTrack, type EtamMem, type EtamSessions } from './etamTrack';
import { createSession } from './ortSession';

/** egordm/efficienttam-ti-512 (Apache-2.0), 77 MB */
const URL_ = 'https://huggingface.co/egordm/efficienttam-ti-512/resolve/ef8a773fc653fc46a2e87dd182cac0f8ef980cc1/fp32/';
const BYTES: Record<(typeof ETAM_PARTS)[number], number> = { image_encoder: 25099699, prompt_encoder: 57375, memory_attention: 27183097, mask_decoder: 18692770, memory_encoder: 5582372 };

export type ObjectRequest =
  | { id: number; open: true; threads: number }
  | { id: number; rewind: true }
  /** at = its place (remembered); a, b = between two remembered ones */
  | { id: number; rgba: Uint8ClampedArray; at: number; point: [number, number] | null; part?: boolean }
  | { id: number; rgba: Uint8ClampedArray; a: number; b: number };
export type ObjectReply = { id: number; progress: number } | { id: number; ok: true; mask?: Int8Array; gpu?: boolean } | { id: number; error: string };

let track: EtamTrack | null = null;
let first: EtamMem | null = null;
const mems = new Map<number, { v: Float32Array | Float16Array; p: Float32Array }>();
// (half the memory where the browser has it: 256 KB a picture otherwise)
const F16 = (globalThis as { Float16Array?: Float16ArrayConstructor }).Float16Array;

async function open(id: number, threads: number) {
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, threads) : 1;
  const all = Object.values(BYTES).reduce((a, b) => a + b, 0);
  let before = 0;
  const s = {} as EtamSessions;
  for (const p of ETAM_PARTS) {
    const b = await fetchModel(`${URL_}${p}.onnx`, (n) => self.postMessage({ id, progress: Math.min(1, (before + n) / all) } satisfies ObjectReply));
    before += BYTES[p];
    s[p] = await createSession(b, {}, `objeto ${p}`, p === 'prompt_encoder');
  }
  const npy = await fetchModel(`${URL_}maskmem_tpos_enc.npy`);
  track = new EtamTrack(s, new Float32Array(npy.slice(npy.length - 7 * 64 * 4).buffer));
  return s.image_encoder.gpu;
}

self.onmessage = async (e: MessageEvent<ObjectRequest>) => {
  const q = e.data;
  try {
    if ('open' in q) return self.postMessage({ id: q.id, ok: true, gpu: await open(q.id, q.threads) } satisfies ObjectReply);
    if (!track) throw new Error('sin modelo');
    if ('rewind' in q) {
      track.rewind();
      return self.postMessage({ id: q.id, ok: true } satisfies ObjectReply);
    }
    let mask: Float32Array;
    if ('at' in q) {
      const r = await track.step(q.rgba, q.point, q.part);
      if (q.point) (first = r.mem), mems.clear();
      mems.set(q.at, { v: F16 ? new F16(r.mem.v) : r.mem.v, p: r.mem.p });
      mask = r.mask;
    } else {
      const [a, b] = [q.a, q.b].map((i) => ({ v: new Float32Array(mems.get(i)!.v), p: mems.get(i)!.p }));
      mask = (await track.between(q.rgba, first!, a, b)).mask;
    }
    const out = new Int8Array(mask.length);
    for (let i = 0; i < mask.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(mask[i] * (127 / 8))));
    self.postMessage({ id: q.id, ok: true, mask: out } satisfies ObjectReply, { transfer: [out.buffer] });
  } catch (err) {
    self.postMessage({ id: q.id, error: err instanceof Error ? err.message : String(err) } satisfies ObjectReply);
  }
};
