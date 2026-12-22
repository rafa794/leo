import * as ort from 'onnxruntime-web/wasm';
import { hasGpu } from './gpu';

/**
 * ONNX models on the GPU when there is one, the CPU otherwise (Leo's promise: a GPU helps, it's never required).
 *
 * - With a WebGPU adapter, the WebGPU build of ONNX Runtime is loaded on demand and the session uses
 *   ['webgpu', 'wasm'] (ops the GPU can't run stay on the CPU).
 * - The website leaves out that build's ~28 MB wasm (Cloudflare's 25 MiB limit): on the web it comes from the jsDelivr
 *   CDN (same exact version), so the web version — iPhone Safari with WebGPU included — uses the GPU too.
 * - If that build can't load, the session can't be
 *   made, or a run fails on the GPU, it falls back to the plain CPU session and stays there.
 * - Each ONNX Runtime build has its own Tensor class: make inputs with `s.Tensor` (a run converts foreign tensors).
 */
export interface OrtSession {
  /**
   * `opts.u8Out`: the caller only needs the float outputs to 1/255 (they become 8-bit pixels): the Android native
   * engine then sends them back as bytes (4× less over the bridge); other engines ignore it.
   */
  run(feeds: Record<string, ort.Tensor>, opts?: RunOpts): Promise<ort.InferenceSession.OnnxValueMapType>;
  readonly Tensor: typeof ort.Tensor;
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  /** true while running on the GPU */
  readonly gpu: boolean;
  /** Android native engine it opened on (`cpu`, `gpu`, `gpu32`…); unset for the web engines */
  readonly ep?: string;
}

type Opts = ort.InferenceSession.SessionOptions;
/**
 * u8Out: outputs back as bytes (0…1 values). norm: a float32 picture feed made as (byte / 255 − mean[c]) / std[c]
 * (planar channels) goes to the native side as its bytes + mean / std, 4× less to carry (ISNet: 16.8 → 4.2 MB).
 */
export interface RunOpts { u8Out?: boolean; norm?: Record<string, { mean: number[]; std: number[] }> }

/** the bytes of a normalised planar picture (see RunOpts.norm), or null when it isn't one */
function asU8Norm(t: ort.Tensor, mean: number[], std: number[]) {
  if (t.type !== 'float32' || t.dims.length < 3) return null;
  const d = t.data as Float32Array;
  const C = t.dims[t.dims.length - 3];
  if (C !== mean.length || C !== std.length) return null;
  const plane = d.length / C;
  const u = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i++) {
    const c = (i / plane) | 0;
    const q = Math.round((d[i] * std[c] + mean[c]) * 255);
    if (!(q >= 0 && q <= 255) || Math.abs((q / 255 - mean[c]) / std[c] - d[i]) > 1e-4) return null;
    u[i] = q;
  }
  return u;
}

const cpu = (bytes: Uint8Array, opts: Opts) => ort.InferenceSession.create(bytes, { graphOptimizationLevel: 'all', ...opts, executionProviders: ['wasm'] });

/** the published website (not the desktop app's app://, Android's https://localhost or the dev server) */
const onWebsite = () => self.location.protocol === 'https:' && self.location.hostname !== 'localhost';

async function gpuSession(bytes: Uint8Array, opts: Opts) {
  if (!(await hasGpu())) return null;
  try {
    const g = await import('onnxruntime-web/webgpu');
    // the GPU does the work: one CPU thread for the few ops left on it (threaded wasm + WebGPU in a worker can stall)
    g.env.wasm.numThreads = 1;
    if (onWebsite()) g.env.wasm.wasmPaths = { wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${import.meta.env.VITE_ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.wasm` };
    // the CPU memory arena doesn't apply to the GPU and some options trip it: keep only the graph level
    const s = await g.InferenceSession.create(bytes, { graphOptimizationLevel: opts.graphOptimizationLevel ?? 'all', executionProviders: ['webgpu', 'wasm'] });
    return { s: s as unknown as ort.InferenceSession, T: g.Tensor as unknown as typeof ort.Tensor };
  } catch (e) {
    console.info('Leo: la gráfica no pudo cargar este modelo, se usa el procesador', String(e).slice(0, 120));
    return null;
  }
}

/** `name` only labels the console note ("Leo: <name> en la gráfica"). `cpuOnly` skips the GPU try. */
export async function createSession(bytes: Uint8Array, opts: Opts = {}, name = 'IA', cpuOnly = false): Promise<OrtSession> {
  if (!cpuOnly) {
    const n = await nativeSession(bytes, name).catch((e) => (console.info(`Leo: ${name} nativo no disponible`, String(e).slice(0, 120)), null));
    if (n) {
      // a native run that fails (an op NNAPI can't take…) goes on in WebAssembly for good
      let c: Promise<OrtSession> | null = null;
      return {
        ...n,
        run: (feeds, o) =>
          c
            ? c.then((x) => x.run(feeds))
            : n.run(feeds, o).catch((e) => {
                console.info(`Leo: ${name} falló en el motor nativo, se sigue en el procesador`, String(e).slice(0, 120));
                c ??= createSession(bytes, opts, name, true);
                return c.then((x) => x.run(feeds));
              }),
      };
    }
  }
  let g = cpuOnly ? null : await gpuSession(bytes, opts);
  let c: ort.InferenceSession | null = g ? null : await cpu(bytes, opts);
  console.info(`Leo: ${name} en ${g ? 'la gráfica (WebGPU)' : 'el procesador'}`);
  const toCpu = (feeds: Record<string, ort.Tensor>) => {
    const out: Record<string, ort.Tensor> = {};
    for (const [k, t] of Object.entries(feeds)) out[k] = t instanceof ort.Tensor ? t : new ort.Tensor(t.type as 'float32', t.data as Float32Array, t.dims as number[]);
    return out;
  };
  const toGpu = (feeds: Record<string, ort.Tensor>, T: typeof ort.Tensor) => {
    const out: Record<string, ort.Tensor> = {};
    for (const [k, t] of Object.entries(feeds)) out[k] = t instanceof T ? t : new T(t.type as 'float32', t.data as Float32Array, t.dims as number[]);
    return out;
  };
  // one run at a time: two overlapping runs on one WebGPU session deadlock (seen with the slow-motion pool, Dec 2026)
  let queue: Promise<unknown> = Promise.resolve();
  const self: OrtSession = {
    get Tensor() {
      return g ? g.T : ort.Tensor;
    },
    get inputNames() {
      return (g ? g.s : c!).inputNames;
    },
    get outputNames() {
      return (g ? g.s : c!).outputNames;
    },
    get gpu() {
      return !!g;
    },
    run(feeds) {
      const r = queue.then(() => runNow(feeds));
      queue = r.catch(() => undefined);
      return r;
    },
  };
  async function runNow(feeds: Record<string, ort.Tensor>): Promise<ort.InferenceSession.OnnxValueMapType> {
      if (g) {
        try {
          const out = await g.s.run(toGpu(feeds, g.T));
          // bring results back as plain CPU tensors (callers read .data)
          const res: Record<string, ort.Tensor> = {};
          for (const [k, t] of Object.entries(out)) res[k] = new ort.Tensor(t.type as 'float32', (await t.getData()) as Float32Array, t.dims as number[]);
          return res;
        } catch (e) {
          console.info(`Leo: ${name} falló en la gráfica, se sigue en el procesador`, String(e).slice(0, 120));
          void g.s.release?.();
          g = null;
        }
      }
      c ??= await cpu(bytes, opts);
      return c.run(toCpu(feeds));
  }
  return self;
}

// ---- Android app: native ONNX Runtime (NNAPI / XNNPACK) through the page (src/lib/nativeAi.ts) ----

const inAndroidApp = () => typeof WorkerGlobalScope !== 'undefined' && /Android/.test(navigator.userAgent) && self.location.origin === 'https://localhost';

let port: MessagePort | null = null;
let rid = 0;
const pending = new Map<number, (v: Record<string, unknown>) => void>();
const onTheWay = new Map<number, (v: { fetched?: number }) => void>();
function ask(msg: Record<string, unknown>, transfer: Transferable[] = [], timeout = 0, going?: (v: { fetched?: number }) => void): Promise<Record<string, unknown>> {
  if (!port) {
    const ch = new MessageChannel();
    port = ch.port1;
    port.onmessage = (e) => {
      if (e.data.fetched !== undefined) return onTheWay.get(e.data.rid)?.(e.data);
      onTheWay.delete(e.data.rid);
      const r = pending.get(e.data.rid);
      pending.delete(e.data.rid);
      r?.(e.data);
    };
    (self as unknown as Worker).postMessage({ __nai: ch.port2 }, [ch.port2]);
  }
  const id = ++rid;
  if (going) onTheWay.set(id, going);
  return new Promise((resolve, reject) => {
    pending.set(id, (v) => (v.error ? reject(new Error(String(v.error))) : resolve(v)));
    if (timeout) setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error('sin respuesta'))), timeout);
    port!.postMessage({ ...msg, rid: id }, transfer);
  });
}

/** size + FNV-1a of the first and last 256 KB: names the model file kept on the phone */
function modelKey(b: Uint8Array) {
  let h = 0x811c9dc5;
  const mix = (from: number, to: number) => {
    for (let i = from; i < to; i++) h = Math.imul(h ^ b[i], 0x01000193);
  };
  mix(0, Math.min(b.length, 1 << 18));
  mix(Math.max(0, b.length - (1 << 18)), b.length);
  return `${b.length}-${(h >>> 0).toString(16)}`;
}

/**
 * A float32 feed whose every value is n / 255 (a picture) as one byte per value, else null: the native side turns it
 * back into the same floats (docs/agents/native-engine.md, "Bridge").
 */
function asU8(t: ort.Tensor) {
  if (t.type !== 'float32') return null;
  const d = t.data as Float32Array;
  const u = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i++) {
    const v = d[i];
    const q = Math.round(v * 255);
    if (!(q >= 0 && q <= 255) || Math.fround(q / 255) !== v) return null;
    u[i] = q;
  }
  return u;
}
function rawBytes(t: ort.Tensor) {
  const d = t.data as unknown as ArrayBufferView;
  return new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
}
function typed(type: string, b: Uint8Array) {
  const buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  switch (type) {
    case 'float16': return new Uint16Array(buf);
    case 'uint8': case 'bool': return new Uint8Array(buf);
    case 'int8': return new Int8Array(buf);
    case 'int32': return new Int32Array(buf);
    case 'int64': return new BigInt64Array(buf);
    default: return new Float32Array(buf);
  }
}

/**
 * Android: try the GPU version of model `gpuId` first (src/lib/nativeAi.ts GPU_MODELS) WITHOUT downloading the ONNX
 * file; `getBytes` (the ONNX download) only runs when there is no GPU path or the GPU fails.
 */
export async function createSessionLazy(gpuId: string, getBytes: () => Promise<Uint8Array>, opts: Opts = {}, name = 'IA'): Promise<OrtSession> {
  const g = inAndroidApp()
    ? // the page answers "no gpu" at once when there's no GPU path; loading a GPU model compiles its shaders (seconds
      // on a phone, a minute on the emulator's software Vulkan), so wait for it
      await ask({ op: 'open', name, key: `gpu:${gpuId}` }, [], 90000)
        .then((o) => (o.error || o.need ? null : wrapNative(o, name)))
        .catch(() => null)
    : null;
  if (!g) return createSession(await getBytes(), opts, name);
  let c: Promise<OrtSession> | null = null;
  return {
    ...g,
    run: (feeds, o) =>
      c
        ? c.then((x) => x.run(feeds))
        : g.run(feeds, o).catch((e) => {
            console.info(`Leo: ${name} falló en la gráfica, se sigue en el procesador`, String(e).slice(0, 120));
            c ??= getBytes().then((b) => createSession(b, opts, name));
            return c.then((x) => x.run(feeds));
          }),
  };
}

/** Android: a model the native side downloads by itself (`url`) and keeps as `key`. null = not possible: the web way. */
export async function nativeSessionFrom(url: string, key: string, name: string, progress?: (p: number) => void): Promise<OrtSession | null> {
  if (!inAndroidApp()) return null;
  return ask({ op: 'open', name, key, url }, [], 0, (v) => progress?.(v.fetched ?? 0)).then((o) => wrapNative(o, name), () => null);
}

async function nativeSession(bytes: Uint8Array, name: string): Promise<OrtSession | null> {
  if (!inAndroidApp()) return null;
  const key = modelKey(bytes);
  // the page answers at once if the bridge is there (an old page or a missing plugin: give up quickly)
  let o = await ask({ op: 'open', name, key }, [], 8000);
  if (o.need) {
    const PART = 32 << 20;
    for (let i = 0; i < bytes.length; i += PART) {
      const part = bytes.slice(i, i + PART);
      await ask({ op: 'put', key, bytes: part, first: i === 0, last: i + PART >= bytes.length }, [part.buffer]);
    }
    o = await ask({ op: 'open', name, key });
  }
  return wrapNative(o, name);
}

function wrapNative(o: Record<string, unknown>, name: string): OrtSession {
  const sid = o.sid as number;
  const ep = o.ep as string;
  console.info(`Leo: ${name} en el motor nativo (${ep})`);
  let queue: Promise<unknown> = Promise.resolve();
  const run = async (feeds: Record<string, ort.Tensor>, opts?: RunOpts) => {
    const fs = Object.entries(feeds).map(([n, t]) => {
      const nm = opts?.norm?.[n];
      const un = nm ? asU8Norm(t, nm.mean, nm.std) : null;
      if (un && nm) return { name: n, type: t.type, dims: [...t.dims], bytes: un, q: 'u8n', mean: nm.mean, std: nm.std };
      const u = t.dims.length ? asU8(t) : null; // (a scalar isn't worth it)
      return { name: n, type: t.type, dims: [...t.dims], bytes: u ?? rawBytes(t), q: u ? 'u8' : undefined };
    });
    const r = await ask({ op: 'run', sid, name, ep, feeds: fs, u8Out: !!opts?.u8Out }, fs.map((f) => f.bytes.buffer));
    const res: Record<string, ort.Tensor> = {};
    for (const x of r.outputs as { name: string; type: string; dims: number[]; bytes: Uint8Array; q?: string }[]) {
      let data = typed(x.type, x.bytes) as Float32Array;
      if (x.q === 'u8') {
        data = new Float32Array(x.bytes.length);
        for (let i = 0; i < data.length; i++) data[i] = x.bytes[i] / 255;
      }
      res[x.name] = new ort.Tensor(x.type as 'float32', data, x.dims);
    }
    return res as ort.InferenceSession.OnnxValueMapType;
  };
  return {
    Tensor: ort.Tensor,
    inputNames: o.inputs as string[],
    outputNames: o.outputs as string[],
    gpu: ep.startsWith('nnapi') || ep.startsWith('gpu'),
    ep,
    run(feeds, opts) {
      const r = queue.then(() => run(feeds, opts));
      queue = r.catch(() => undefined);
      return r;
    },
  };
}
