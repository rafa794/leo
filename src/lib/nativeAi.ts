import { Capacitor, registerPlugin } from '@capacitor/core';
import type { MediaItem } from '../types';
import { beginTask, endTask } from './busy';
import { noteEngine } from './engineLog';
import { userBusy } from './foreground';
import type { ObjectArgs, On } from './objectTrack';

/**
 * Native AI on Android (docs/agents/native-engine.md, phase 1a). The AI workers (Quitar fondo, Borrar, Ampliar,
 * Expandir…) build their ONNX sessions in `ai/ortSession.ts`; in the Android app that file first asks for a native
 * session through a MessagePort it posts to the page (`{ __nai: port }`). This file, on the page, catches that message
 * on every Worker and serves it with the `NativeAi` plugin (ONNX Runtime Android on NNAPI / XNNPACK). Any failure →
 * the worker keeps the WebAssembly session, as on computers and the web.
 */

/** `q: 'u8'` = float32 values sent as one byte each (n / 255; docs/agents/native-engine.md, "Bridge") */
type Feed = { name: string; type: string; dims: number[]; data: string; q?: string; mean?: number[]; std?: number[] };
interface NativeAiApi {
  has(o: { key: string }): Promise<{ ok: boolean }>;
  hasGpu(o: { files: string[] }): Promise<{ ok: boolean }>;
  loadCutout(): Promise<{ ok: boolean }>;
  cutoutStill(o: { jpeg: string; drag?: string }): Promise<{ w: number; h: number; alpha: string; ms: number }>;
  trackObject(o: { uri: string; url: string; cpu?: boolean } & ObjectArgs): Promise<{ data: string; gpu: boolean }>;
  cancelObject(): Promise<void>;
  holdObject(o: { on: boolean }): Promise<void>;
  objectFile(o: { id: string; data?: string }): Promise<{ ok: boolean }>;
  translate(o: { steps: { model: string; vocab: string }[]; url: string; lines: string[] }): Promise<{ lines: string[]; ms: number }>;
  stopTranslate(): Promise<void>;
  addListener(ev: 'wordsProgress', cb: (e: { p: number; fetching: boolean }) => void): Promise<{ remove: () => Promise<void> }>;
  hasVoice(o: { key: string }): Promise<{ ok: boolean }>;
  speak(o: VoiceArgs & { cpu: boolean; half: boolean }): Promise<{ path: string; samples: number[]; gpu: boolean; ms: number; openMs: number; frontMs: number; soundMs: number }>;
  stopSpeak(): Promise<void>;
  addListener(ev: 'voiceProgress', cb: (e: { p: number; fetching: boolean }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(ev: 'gpuFetch', cb: (e: { name: string; p: number }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(ev: 'objectMasks', cb: (e: { key: string; rev: number; data: string }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(ev: 'objectProgress', cb: (e: { p: number }) => void): Promise<{ remove: () => Promise<void> }>;
  warmErase(o: { url: string }): Promise<{ gpu: boolean }>;
  eraseVideo(o: EraseArgs & { uri: string; url: string; cpu?: boolean; cvCpu?: boolean }): Promise<{ path: string; ms: number; modelMs: number; filled: number; reused: number; side: number; real: boolean; gpu: boolean }>;
  cancelErase(): Promise<void>;
  holdErase(o: { on: boolean }): Promise<void>;
  freeErase(): Promise<void>;
  addListener(ev: 'eraseProgress', cb: (e: { p: number }) => void): Promise<{ remove: () => Promise<void> }>;
  fetchGpu(o: { files: string[]; url: string }): Promise<void>;
  put(o: { key: string; data: string; first: boolean; last: boolean }): Promise<void>;
  open(o: { key: string; ep: string; gpu?: GpuModel; url?: string }): Promise<{ sid: number; ep: string; ms: number; inputs: string[]; outputs: string[]; device?: string }>;
  run(o: { sid: number; feeds: Feed[]; u8Out?: boolean }): Promise<{ outputs: Feed[]; ms: number }>;
  close(o: { sid: number }): Promise<void>;
  smooth(o: { uri: string; a: number; b: number; factor: number; box: number; url: string }): Promise<{ path: string; ms: number; openMs: number; modelMs: number; real: number; invented: number }>;
  cancelSmooth(): Promise<void>;
  warmSmooth(o: { portrait: boolean; url: string }): Promise<void>;
  removeFile(o: { path: string }): Promise<void>;
  addListener(ev: 'smoothProgress', cb: (e: { progress: number }) => void): Promise<{ remove: () => Promise<void> }>;
  expandFill(o: { sid: number; w: number; h: number; x: number; y: number; bw: number; bh: number; data: string }): Promise<{ data: string; ms: number; modelMs: number; runs: number }>;
  cancelExpand(): Promise<void>;
  addListener(ev: 'expandProgress', cb: (e: { p: number }) => void): Promise<{ remove: () => Promise<void> }>;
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
interface GpuModel { ep: 'gpu' | 'gpu32'; size: number; model: string; url: string; input: string[]; output: string; pre?: string; post?: string; coreIn?: string; coreOut?: string }
const GPU_URL = 'https://github.com/rafa794/leo/releases/download/ai-gpu-1/';
/** by id (what workers pass to createSessionLazy); `size` = the ONNX file size, to find it from a model key */
const GPU_MODELS: Record<string, Omit<GpuModel, 'url'>> = {
  // the full fp32 MODNet (the CPU / web one is the int8 copy: on the S22 test picture it only kept the head, the GPU
  // the whole figure); fp16 = fp32 (mean diff 0.04) and faster
  modnet: { ep: 'gpu', size: 6632188, model: 'modnet', input: ['input'], output: 'output' },
  isnet: { ep: 'gpu', size: 178648008, model: 'isnet', input: ['input_image'], output: 'output_image' },
  upscale: { ep: 'gpu', size: 4866420, model: 'upscale', input: ['input'], output: 'output' },
  // MI-GAN: its crop / mask / paste steps use ops ncnn lacks, so they run as two small ONNX models on the CPU
  migan: {
    ep: 'gpu', size: 28078952, model: 'migan_core', input: ['image', 'mask'], output: 'result', pre: 'migan_pre.onnx', post: 'migan_post.onnx',
    coreIn: '/Concat_23_output_0', coreOut: '/model/synthesis/b512/Add_1_output_0',
  },
  // RIFE (Cámara lenta fluida): ncnn can't make its warp grids for any size, so two fixed-size models (the worker pads
  // the picture to 640×384 / 384×640); size -1 = only by id (the ONNX itself, any size, stays on the CPU). Time step
  // as a [1,1,1,1] input (the ONNX's scalar is sent as is: the plugin makes missing dims 1). S22: fp32 is faster than
  // fp16 (0.36 vs 0.5 s a frame, cpu 0.75 s) and gives the CPU picture (fp16 moves a few edge pixels)
  rife_l: { ep: 'gpu32', size: -1, model: 'rife_l', input: ['input', 'timestep'], output: 'output' },
  rife_p: { ep: 'gpu32', size: -1, model: 'rife_p', input: ['input', 'timestep'], output: 'output' },
  // LaMa on 512 × 512 («Avanzado» and Expandir on photos): the model of «Borrar en vídeo», with our own FFT layers
  // (cpp/leofft.h). Only by id. Its picture goes out 0…1 (the ONNX: 0…255)
  lama: { ep: 'gpu', size: -1, model: 'lama_fft', input: ['image', 'mask'], output: 'output' },
};
/** key = "gpu:<id>" (GPU only, no ONNX sent: createSessionLazy) or "<onnx size>-<hash>" */
const gpuModel = (key: string) =>
  key.startsWith('gpu:') ? GPU_MODELS[key.slice(4)] : Object.values(GPU_MODELS).find((g) => String(g.size) === key.split('-')[0]);
const gpuFor = (key: string) => {
  const g = gpuModel(key);
  return g && { ...g, url: GPU_URL };
};
const epFor = (name: string, key = '') => localStorage.getItem('orion.aiEp') || gpuModel(key)?.ep || EP[name] || DEFAULT_EP;

/** Android: the GPU version of `id` is already on the phone (so its ONNX file isn't needed to start) */
const gpuFiles = (g: Omit<GpuModel, 'url'>) => [`${g.model}.ncnn.param`, `${g.model}.ncnn.bin`, ...(g.pre ? [g.pre, g.post!] : [])];
const gpuUsable = (id: string) => !!Native && !!GPU_MODELS[id] && epFor('', `gpu:${id}`).startsWith('gpu');

export async function gpuModelReady(id: string) {
  if (!gpuUsable(id)) return false;
  return (await Native!.hasGpu({ files: gpuFiles(GPU_MODELS[id]) }).catch(() => ({ ok: false }))).ok;
}

/** Android with a usable GPU: download the GPU model of `id` now (instead of the ONNX file); its size in MB or null */
export const gpuModelMb = (id: string) => (gpuUsable(id) ? GPU_MB[id] ?? null : null);
const GPU_MB: Record<string, number> = { modnet: 13, isnet: 88, upscale: 2, migan: 16, rife_l: 13, rife_p: 13, lama: 97 };
export async function fetchGpuModel(id: string, progress?: (p: number) => void) {
  if (!gpuUsable(id)) return false;
  const files = gpuFiles(GPU_MODELS[id]);
  const sub = progress && (await Native!.addListener('gpuFetch', (e) => void (files.includes(e.name) && progress(e.p))));
  try {
    await Native!.fetchGpu({ files, url: GPU_URL });
  } finally {
    void sub?.remove();
  }
  return gpuModelReady(id);
}

/**
 * Android: «Quitar fondo» on video clips runs natively (RemoveBgPass.java: RVM on the GPU, export and preview) once its
 * model is on the phone (7.5 MB, release ai-gpu-1, downloaded here the first time). false → web path (also desktop).
 * `orion.nativeCutout = '0'` turns it off for tests.
 */
let cutoutReady: Promise<boolean> | null = null;
let cutoutHere = false;
/** the native model of «Quitar fondo» is loaded (a project with it or with an «Efecto IA» on a video was opened) */
export const cutoutLoaded = () => cutoutHere;
/** RVM's matte of one picture (base64 jpeg): `alpha` = w × h bytes, base64 (lib/pausedMatte.ts). `drag` = the clip's id
 * while dragging: smaller and one run only, going on from the picture before. */
export const cutoutStill = (jpeg: string, drag?: string) => Native!.cutoutStill({ jpeg, drag });
export function videoCutoutReady(): Promise<boolean> {
  if (!Native || localStorage.getItem('orion.nativeCutout') === '0') return Promise.resolve(false);
  // (loaded once for the app; a failure is tried again the next time)
  return (cutoutReady ??= loadVideoCutout(Native).then((ok) => {
    if (!ok) cutoutReady = null;
    cutoutHere = ok;
    return ok;
  }));
}

async function loadVideoCutout(native: NativeAiApi): Promise<boolean> {
  const files = ['rvm.ncnn.param', 'rvm.ncnn.bin'];
  const has = () => native.hasGpu({ files }).then((r) => r.ok, () => false);
  const here = await has();
  return new Promise<boolean>((done) => {
    const finish = (ok: boolean) => {
      clearTimeout(card);
      endTask('cutout-model');
      done(ok);
    };
    // a card only when it takes a while (the download, or the first load on this phone: ~5 s, later ~0.4 s); cancelled
    // → the web path this time, what was started still ends for the next one
    const card = setTimeout(
      () => beginTask('cutout-model', here ? 'Preparando Quitar fondo' : 'Descargando Quitar fondo (solo la primera vez)', () => finish(false), true),
      here ? 1200 : 0,
    );
    void (async () => {
      if (!here) await native.fetchGpu({ files, url: GPU_URL });
      return (await has()) && (await native.loadCutout()).ok;
    })()
      .catch((e) => (console.warn('[LeoNative] Quitar fondo not ready', e), false))
      .then(finish);
  });
}

const unB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const objectFile = (o: { id: string; data?: string }) => (Native ? Native.objectFile(o) : Promise.resolve({ ok: true }));
/**
 * Android: «Quitar fondo», Animal u objeto as one native job (ObjectTrack.java: decode, EfficientTAM on the GPU; the 13
 * etam_* files, 48 MB, come from the release the first time). → the mask file; the job waits while the user plays.
 * `orion.objectCpu = '1'` = the processor, for tests.
 */
export const nativeObject = Native && (async (m: MediaItem, o: ObjectArgs, on: On): Promise<Uint8Array> => {
  const uri = m.sourceUri ?? (await (await import('./nativeExport')).stageMedia(m));
  if (!uri) throw new Error('no file for native');
  const subs = [
    await Native.addListener('objectProgress', (e) => on.progress(e.p)),
    await Native.addListener('objectMasks', (e) => void (e.key === o.key && on.masks(e.rev, unB64(e.data)))),
  ];
  let held = false;
  const watch = setInterval(() => {
    if (userBusy() !== held) void Native.holdObject({ on: (held = !held) });
  }, 100);
  const stop = () => void Native.cancelObject();
  on.signal.addEventListener('abort', stop);
  try {
    const r = await Native.trackObject({ uri, ...o, url: GPU_URL, cpu: localStorage.getItem('orion.objectCpu') === '1' });
    if (!r.gpu) noteEngine('ai:object', 'cpu', 'EfficientTAM not on the GPU');
    return unB64(r.data);
  } finally {
    clearInterval(watch);
    if (held) void Native.holdObject({ on: false });
    on.signal.removeEventListener('abort', stop);
    subs.forEach((s) => void s.remove());
  }
});

/**
 * Android: «Cámara lenta fluida» as one native job (decode, RIFE on the GPU, detail pass, encode: SmoothSlow.java,
 * docs/agents/native-engine.md "Cámara lenta fluida, all native"). null = not possible here (no Android, no file the
 * app can read, no GPU): the caller runs the web path. Throws AbortError when cancelled; other errors → web path too.
 * `localStorage['orion.smoothNative'] = '0'` turns it off (to compare with the web path).
 */
/** Android: start loading the smooth-motion models now (the Velocidad sheet is open), so the job starts at full speed. */
export function warmSmoothNative(portrait: boolean) {
  if (Native && localStorage.getItem('orion.smoothNative') !== '0') void Native.warmSmooth({ portrait, url: GPU_URL }).catch(() => {});
}

export async function smoothNative(uri: string | undefined, a: number, b: number, factor: number, box: number, onProgress: (p: number) => void, signal: AbortSignal): Promise<File | null> {
  if (!Native || !uri || localStorage.getItem('orion.smoothNative') === '0') return null;
  const sub = await Native.addListener('smoothProgress', (e) => onProgress(e.progress));
  const abort = () => void Native.cancelSmooth();
  signal.addEventListener('abort', abort);
  try {
    const r = await Native.smooth({ uri, a, b, factor, box, url: GPU_URL });
    console.info(`Leo: cámara lenta nativa, ${r.real} fotogramas reales + ${r.invented} inventados en ${Math.round(r.ms)} ms (${r.invented ? Math.round(r.ms / r.invented) : 0} ms por fotograma inventado, modelo ${r.invented ? Math.round(r.modelMs / r.invented) : 0} ms; abrir ${Math.round(r.openMs)} ms)`);
    try {
      const blob = await (await fetch(Capacitor.convertFileSrc(`file://${r.path}`))).blob();
      return new File([blob], 'smooth.mp4', { type: 'video/mp4' });
    } finally {
      void Native.removeFile({ path: r.path });
    }
  } catch (e) {
    if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
    console.warn('Leo: cámara lenta nativa no disponible, se usa la web:', e);
    return null;
  } finally {
    signal.removeEventListener('abort', abort);
    void sub.remove();
  }
}

/** Where LaMa looks (x, y, w, h, the model's side) and its masks (zlib, base64): `erasePlan` in objectRemoval.ts */
export interface ErasePlan { crop: number[]; small: string; soft: string; ring: string }
export interface EraseArgs { w: number; h: number; a: number; b: number; box: number[]; same: number; steady: ErasePlan; moving: ErasePlan; real?: ErasePlan }
const eraseOff = () => !Native || localStorage.getItem('orion.eraseNative') === '0';

/** Android: «Borrar en vídeo» can be one native job here. Loads its model now (→ true once it's on the GPU). */
export const warmEraseNative = () => (eraseOff() ? Promise.resolve(false) : Native!.warmErase({ url: GPU_URL }).then((r) => r.gpu, () => false));
export const freeEraseNative = () => void (Native && Native.freeErase().catch(() => {}));

/**
 * Android: «Borrar en vídeo» as one native job (decode, LaMa on the GPU, encode: EraseVideo.java). null = not possible (noted in
 * the engine log): the caller runs the web path. Throws AbortError when cancelled. The job waits while the user plays.
 * `orion.eraseNative = '0'` turns it off, `orion.eraseReal = '0'` = no real background, `orion.eraseCpu = '1'` = the processor, both for tests.
 */
export async function nativeErase(m: MediaItem, o: EraseArgs, onProgress: (p: number) => void, signal: AbortSignal) {
  if (eraseOff()) return null;
  const N = Native!;
  const sub = await N.addListener('eraseProgress', (e) => onProgress(e.p));
  let held = false;
  const watch = setInterval(() => {
    if (userBusy() !== held) void N.holdErase({ on: (held = !held) });
  }, 100);
  const stop = () => void N.cancelErase();
  signal.addEventListener('abort', stop);
  try {
    if (signal.aborted) throw new Error('cancelled');
    let t0 = performance.now();
    const uri = m.sourceUri ?? (await (await import('./nativeExport')).stageMedia(m));
    if (!uri) throw new Error('no file for native');
    nativeTimes.stage = Math.round(performance.now() - t0);
    t0 = performance.now();
    const r = await N.eraseVideo({ uri, url: GPU_URL, cpu: localStorage.getItem('orion.eraseCpu') === '1', cvCpu: localStorage.getItem('orion.cvCpu') === '1', ...o, real: localStorage.getItem('orion.eraseReal') === '0' ? undefined : o.real });
    nativeTimes.job = Math.round(performance.now() - t0);
    if (!r.gpu) noteEngine('ai:erase', 'cpu', 'LaMa not on the GPU');
    try {
      t0 = performance.now();
      const blob = await (await fetch(Capacitor.convertFileSrc(`file://${r.path}`))).blob();
      nativeTimes.read = Math.round(performance.now() - t0);
      return { ...r, blob };
    } finally {
      void N.removeFile({ path: r.path });
    }
  } catch (e) {
    if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
    noteEngine('ai:erase', 'web', `native job failed: ${String(e)}`);
    return null;
  } finally {
    clearInterval(watch);
    signal.removeEventListener('abort', stop);
    void sub.remove();
  }
}

/** where the time of the last native erase went, ms (measuring scripts) */
export const nativeTimes: Record<string, number> = {};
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

/** Android: stop the native translation and drop its model from memory */
export const stopTranslateNative = () => void Native?.stopTranslate().catch(() => {});
/**
 * Android: «Traducir vídeo» natively (cpp/words.h, Firefox Translations models, ~24 MB per step, downloaded once).
 * null = not possible (noted): the caller runs the web way. Cancelled = stopTranslateNative (also null; the caller knows).
 * `orion.wordsNative = '0'` turns it off, for tests.
 */
export async function translateNative(steps: { model: string; vocab: string }[], url: string, lines: string[], on: (p: number, fetching: boolean) => void): Promise<string[] | null> {
  if (!Native || localStorage.getItem('orion.wordsNative') === '0') return null;
  const sub = await Native.addListener('wordsProgress', (e) => on(e.p, e.fetching));
  try {
    const r = await Native.translate({ steps, url, lines });
    nativeAiLog.push({ name: 'traducir', ep: 'cpu', op: 'run', ms: r.ms, total: r.ms });
    return r.lines;
  } catch (e) {
    if (!String(e).includes('cancelled')) noteEngine('ai:translate', 'web', `native failed: ${String(e)}`);
    return null;
  } finally {
    void sub.remove();
  }
}

/** «Texto a voz» (Voice.java): lines already as phoneme numbers; slot = the seconds a line has (0 = any), most = how much faster it may go */
export interface VoiceArgs { key: string; url: string; lines: { pieces: number[][]; slot: number }[]; scales: number[]; speaker: number; speed: number; most: number; rate: number }
export const voiceNative = () => !!Native && localStorage.getItem('orion.voiceNative') !== '0';
export const voiceHereNative = async (key: string) => voiceNative() && (await Native!.hasVoice({ key }).catch(() => ({ ok: false }))).ok;
export const stopSpeakNative = () => void Native?.stopSpeak().catch(() => {});
/** Android: every line's sound, its heavy half on the GPU. Throws when it can't or when stopped (stopSpeakNative). `orion.voiceCpu = '1'`: processor, for tests. */
export async function speakNative(o: VoiceArgs, on: (p: number, fetching: boolean) => void): Promise<Float32Array[]> {
  const N = Native!;
  const sub = await N.addListener('voiceProgress', (e) => on(e.p, e.fetching));
  try {
    const t = performance.now();
    const r = await N.speak({ ...o, cpu: localStorage.getItem('orion.voiceCpu') === '1', half: localStorage.getItem('orion.voiceHalf') === '1' });
    try {
      const all = new Int16Array(await (await fetch(Capacitor.convertFileSrc(`file://${r.path}`))).arrayBuffer());
      const ep = r.gpu ? 'gpu' : 'cpu';
      nativeAiLog.push({ name: 'voz', ep, op: 'open', ms: r.openMs, total: 0 }, { name: 'voz', ep, op: 'front', ms: r.frontMs, total: 0 }, { name: 'voz', ep, op: 'sound', ms: r.soundMs, total: 0 }, { name: 'voz', ep, op: 'run', ms: r.ms, total: performance.now() - t });
      let at = 0;
      return r.samples.map((n) => Float32Array.from(all.subarray(at, (at += n)), (v) => v / 32768));
    } finally {
      void N.removeFile({ path: r.path });
    }
  } finally {
    void sub.remove();
  }
}

type Req =
  | { rid: number; op: 'open'; name: string; key: string; url?: string }
  | { rid: number; op: 'put'; key: string; bytes: Uint8Array; first: boolean; last: boolean }
  | { rid: number; op: 'run'; sid: number; name: string; ep: string; feeds: { name: string; type: string; dims: number[]; bytes: Uint8Array; q?: string; mean?: number[]; std?: number[] }[]; u8Out?: boolean }
  | { rid: number; op: 'close'; sid: number };

/** The native models a worker has open: closed when it is terminated (nobody else can tell the native side). */
type Owned = { sids: Set<number>; dead: boolean };

/** GPU-only models a worker has open, by id ('lama'…): the page can run whole jobs on them in one call */
const gpuSids = new Map<string, number>();
const forgetSid = (sid: number) => {
  for (const [k, v] of gpuSids) if (v === sid) gpuSids.delete(k);
};

/**
 * Android: «Ampliar con IA»'s fill (every 512 px window) in ONE native call on the LaMa GPU session the eraser worker
 * has open (open it first: objectRemoval.ts warmupEraser('high')), instead of a bridge trip per window. `rgba` = the
 * w × h working copy, the photo inside `box`; returns it filled, or null (no GPU session / failed: the web way).
 */
export async function expandFillNative(rgba: Uint8ClampedArray, w: number, h: number, box: { x: number; y: number; w: number; h: number }, signal: AbortSignal, progress: (p: number) => void): Promise<Uint8Array | null> {
  const sid = gpuSids.get('lama');
  if (!Native || sid === undefined || localStorage.getItem('orion.expandNative') === '0') return null;
  const N = Native;
  const sub = await N.addListener('expandProgress', (e) => progress(e.p));
  const stop = () => void N.cancelExpand().catch(() => {});
  signal.addEventListener('abort', stop);
  try {
    const t = performance.now();
    const r = await N.expandFill({ sid, w, h, x: box.x, y: box.y, bw: box.w, bh: box.h, data: await toB64(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength)) });
    const out = await fromB64(r.data);
    nativeAiLog.push({ name: 'ampliar', ep: 'gpu', op: 'run', ms: r.modelMs, total: performance.now() - t });
    return out.length === w * h * 4 ? out : null;
  } catch (e) {
    if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
    noteEngine('ai:expand', 'web', `native failed: ${String(e)}`);
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    void sub.remove();
  }
}

async function serve(port: MessagePort, m: Req, own: Owned) {
  const N = Native!;
  /** downloads done by the native side, told to the worker as they go */
  const telling = async <T,>(parts: Record<string, [number, number]>, run: () => Promise<T>) => {
    const sub = await N.addListener('gpuFetch', (e) => {
      const r = parts[e.name];
      if (r) port.postMessage({ rid: m.rid, fetched: r[0] + (r[1] - r[0]) * e.p });
    });
    try {
      return await run();
    } finally {
      void sub.remove();
    }
  };
  try {
    if (m.op === 'open') {
      if (epFor(m.name, m.key) === 'web') return port.postMessage({ rid: m.rid, error: 'web' });
      const gpuOnly = m.key.startsWith('gpu:');
      if (gpuOnly && !(epFor(m.name, m.key).startsWith('gpu') && gpuFor(m.key))) return port.postMessage({ rid: m.rid, error: 'no gpu' });
      if (!gpuOnly && !m.url && !(await N.has({ key: m.key })).ok) return port.postMessage({ rid: m.rid, need: true });
      const t = performance.now();
      const ep = epFor(m.name, m.key);
      const r = await telling({ [m.key]: [0, 1] }, () => N.open({ key: m.key, ep, gpu: ep.startsWith('gpu') ? gpuFor(m.key) : undefined, url: m.url }));
      // the worker went away while its model was opening
      if (own.dead) return void N.close({ sid: r.sid }).catch(() => {});
      // GPU only: a CPU answer means the GPU failed, and there is no ONNX file on that side
      if (gpuOnly && !r.ep.startsWith('gpu')) {
        void N.close({ sid: r.sid }).catch(() => {});
        return port.postMessage({ rid: m.rid, error: 'no gpu' });
      }
      own.sids.add(r.sid);
      if (m.key.startsWith('gpu:')) gpuSids.set(m.key.slice(4), r.sid);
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
      const feeds = await Promise.all(m.feeds.map(async (f) => ({ name: f.name, type: f.type, dims: f.dims, q: f.q, mean: f.mean, std: f.std, data: await toB64(f.bytes) })));
      const r = await N.run({ sid: m.sid, feeds, u8Out: m.u8Out });
      const outs = await Promise.all(r.outputs.map(async (o) => ({ name: o.name, type: o.type, dims: o.dims, q: o.q, bytes: await fromB64(o.data) })));
      nativeAiLog.push({ name: m.name, ep: m.ep, op: 'run', ms: r.ms, total: performance.now() - t });
      if (nativeAiLog.length > 200) nativeAiLog.splice(0, 100);
      return port.postMessage({ rid: m.rid, outputs: outs }, outs.map((o) => o.bytes.buffer as ArrayBuffer));
    }
    if (m.op === 'close') {
      own.sids.delete(m.sid);
      forgetSid(m.sid);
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
    private own: Owned = { sids: new Set(), dead: false };
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts);
      // registered before the caller's onmessage, so it runs first and hides the handshake from it
      this.addEventListener('message', (e: MessageEvent) => {
        const port = (e.data as { __nai?: MessagePort } | null)?.__nai;
        if (!(port instanceof MessagePort)) return;
        e.stopImmediatePropagation();
        port.onmessage = (ev: MessageEvent<Req>) => void serve(port, ev.data, this.own);
      });
    }
    /** A terminated worker can't close its models: they stayed in the GPU's memory (S22: ~0.5 GB per «Borrar», Dec 2026). */
    terminate() {
      super.terminate();
      this.own.dead = true;
      for (const sid of this.own.sids) {
        forgetSid(sid);
        void Native!.close({ sid }).catch(() => {});
      }
      this.own.sids.clear();
    }
  }
  window.Worker = LeoWorker;
  (window as { __orionAiBench?: unknown }).__orionAiBench = (only?: string[]) => import('./aiBench').then((m) => m.runAiBench(only));
  (window as { __orionSmoothBench?: unknown }).__orionSmoothBench = (o: { path: string; a: number; b: number; factor: number; web?: boolean }) =>
    import('./smoothSlow').then((m) => m.runSmoothBench(o));
  (window as { __orionWhisperBench?: unknown }).__orionWhisperBench = (b64: string, model?: string, lang?: string) =>
    import('./whisperBench').then((m) => m.runWhisperBench(b64, model, lang));
}
