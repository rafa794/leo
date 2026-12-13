import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Native AI on Android (docs/agents/native-engine.md, phase 1a). The AI workers (Quitar fondo, Borrar, Ampliar,
 * Expandir…) build their ONNX sessions in `ai/ortSession.ts`; in the Android app that file first asks for a native
 * session through a MessagePort it posts to the page (`{ __nai: port }`). This file, on the page, catches that message
 * on every Worker and serves it with the `NativeAi` plugin (ONNX Runtime Android on NNAPI / XNNPACK). Any failure →
 * the worker keeps the WebAssembly session, as on computers and the web.
 */

type Feed = { name: string; type: string; dims: number[]; data: string };
interface NativeAiApi {
  has(o: { key: string }): Promise<{ ok: boolean }>;
  put(o: { key: string; data: string; first: boolean; last: boolean }): Promise<void>;
  open(o: { key: string; ep: string; gpu?: GpuModel }): Promise<{ sid: number; ep: string; ms: number; inputs: string[]; outputs: string[]; device?: string }>;
  run(o: { sid: number; feeds: Feed[] }): Promise<{ outputs: Feed[]; ms: number }>;
  close(o: { sid: number }): Promise<void>;
}

const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<NativeAiApi>('NativeAi') : null;

/**
 * Fastest engine that gives the same result on the S22 (Exynos 2200), per tool (the `name` the worker gives).
 * CPU engines (emulator): cpu fastest; GPU engines per model in GPU_MODELS (S22 numbers in native-engine.md); nnapi not yet
 * checked on a real NPU (S22), so cpu is the default. Override for tests: localStorage `orion.aiEp`.
 */
const EP: Record<string, string> = {};
const DEFAULT_EP = 'cpu';

/**
 * GPU versions (ncnn + Vulkan, any Vulkan GPU) of the ONNX models, found by the ONNX file size (first part of the
 * model key). Converted with pnnx (docs/agents/native-engine.md, "GPU AI"); downloaded once by the plugin from
 * GPU_URL. A model missing here or a phone without Vulkan runs on the native CPU instead.
 */
interface GpuModel { ep: 'gpu' | 'gpu32'; model: string; url: string; input: string[]; output: string; pre?: string; post?: string; coreIn?: string; coreOut?: string }
const GPU_URL = 'https://github.com/rafa794/leo/releases/download/ai-gpu-1/';
const GPU_MODELS: Record<string, Omit<GpuModel, 'url'>> = {
  // S22 13 Dec 2026: fp16 gives a wrong MODNet matte (mean diff 17) → fp32
  '6632188': { ep: 'gpu32', model: 'modnet', input: ['input'], output: 'output' },
  '4866420': { ep: 'gpu', model: 'upscale', input: ['input'], output: 'output' },
  // MI-GAN: its crop / mask / paste steps use ops ncnn lacks, so they run as two small ONNX models on the CPU
  '28078952': {
    ep: 'gpu', model: 'migan_core', input: ['image', 'mask'], output: 'result', pre: 'migan_pre.onnx', post: 'migan_post.onnx',
    coreIn: '/Concat_23_output_0', coreOut: '/model/synthesis/b512/Add_1_output_0',
  },
  // LaMa: its FFT becomes huge Einsums in ncnn → the S22 runs out of memory; ISNet not measured yet → both CPU
};
const gpuFor = (key: string) => {
  const g = GPU_MODELS[key.split('-')[0]];
  return g && { ...g, url: GPU_URL };
};
const epFor = (name: string, key = '') =>
  localStorage.getItem('orion.aiEp') || GPU_MODELS[key.split('-')[0]]?.ep || EP[name] || DEFAULT_EP;

/** last runs, for the measuring script */
export const nativeAiLog: { name: string; ep: string; op: string; ms: number; total: number }[] = [];

export const toB64 = (bytes: Uint8Array) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(new Blob([bytes as BlobPart]));
  });
export const fromB64 = async (s: string) => new Uint8Array(await (await fetch(`data:application/octet-stream;base64,${s}`)).arrayBuffer());

const CHUNK = 4 << 20;

type Req =
  | { rid: number; op: 'open'; name: string; key: string }
  | { rid: number; op: 'put'; key: string; bytes: Uint8Array; first: boolean; last: boolean }
  | { rid: number; op: 'run'; sid: number; name: string; ep: string; feeds: { name: string; type: string; dims: number[]; bytes: Uint8Array }[] }
  | { rid: number; op: 'close'; sid: number };

async function serve(port: MessagePort, m: Req) {
  const N = Native!;
  try {
    if (m.op === 'open') {
      if (epFor(m.name, m.key) === 'web') return port.postMessage({ rid: m.rid, error: 'web' });
      if (!(await N.has({ key: m.key })).ok) return port.postMessage({ rid: m.rid, need: true });
      const t = performance.now();
      const ep = epFor(m.name, m.key);
      const r = await N.open({ key: m.key, ep, gpu: ep.startsWith('gpu') ? gpuFor(m.key) : undefined });
      nativeAiLog.push({ name: m.name, ep: r.ep, op: 'open', ms: r.ms, total: performance.now() - t });
      console.info(`Leo: ${m.name} nativo (${r.ep}${r.device ? ` · ${r.device}` : ''})`);
      return port.postMessage({ rid: m.rid, ...r });
    }
    if (m.op === 'put') {
      for (let o = 0; o < m.bytes.length || o === 0; o += CHUNK) {
        const end = Math.min(m.bytes.length, o + CHUNK);
        await N.put({ key: m.key, data: await toB64(m.bytes.subarray(o, end)), first: m.first && o === 0, last: m.last && end >= m.bytes.length });
        if (end >= m.bytes.length) break;
      }
      return port.postMessage({ rid: m.rid, ok: true });
    }
    if (m.op === 'run') {
      const t = performance.now();
      const feeds = await Promise.all(m.feeds.map(async (f) => ({ name: f.name, type: f.type, dims: f.dims, data: await toB64(f.bytes) })));
      const r = await N.run({ sid: m.sid, feeds });
      const outs = await Promise.all(r.outputs.map(async (o) => ({ name: o.name, type: o.type, dims: o.dims, bytes: await fromB64(o.data) })));
      nativeAiLog.push({ name: m.name, ep: m.ep, op: 'run', ms: r.ms, total: performance.now() - t });
      if (nativeAiLog.length > 200) nativeAiLog.splice(0, 100);
      return port.postMessage({ rid: m.rid, outputs: outs }, outs.map((o) => o.bytes.buffer as ArrayBuffer));
    }
    if (m.op === 'close') {
      await N.close({ sid: m.sid });
      return port.postMessage({ rid: m.rid, ok: true });
    }
  } catch (e) {
    port.postMessage({ rid: m.rid, error: String(e) });
  }
}

/** Call once at start-up (main.tsx): every Worker made afterwards can reach the native engine. */
export function installNativeAi() {
  if (!Native || (window as { __naiInstalled?: boolean }).__naiInstalled) return;
  (window as { __naiInstalled?: boolean }).__naiInstalled = true;
  const Base = window.Worker;
  class LeoWorker extends Base {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts);
      // registered before the caller's onmessage, so it runs first and hides the handshake from it
      this.addEventListener('message', (e: MessageEvent) => {
        const port = (e.data as { __nai?: MessagePort } | null)?.__nai;
        if (!(port instanceof MessagePort)) return;
        e.stopImmediatePropagation();
        port.onmessage = (ev: MessageEvent<Req>) => void serve(port, ev.data);
      });
    }
  }
  window.Worker = LeoWorker;
  (window as { __orionAiBench?: unknown }).__orionAiBench = (only?: string[]) => import('./aiBench').then((m) => m.runAiBench(only));
}
