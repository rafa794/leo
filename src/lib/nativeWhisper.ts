/**
 * Subtitles in the Android app: whisper.cpp in NativeWhisperPlugin.java (GPU through Vulkan with large-v3-turbo,
 * CPU with small when the GPU can't). `ai/captions.ts` tries this first and falls back to the web worker
 * (transformers.js) when it throws. See docs/agents/effects-ai.md «Subtítulos en Android».
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { CaptionProgress } from '../ai/captions';

type Chunk = { text: string; timestamp: [number, number | null] };
interface NativeWhisperApi {
  info(): Promise<{ available: boolean; gpu: string; useGpu: boolean; model: string; ready: boolean }>;
  begin(o: { samples: number }): Promise<void>;
  put(o: { offset: number; data: string }): Promise<void>;
  run(o: { language: string }): Promise<{ chunks: Chunk[]; gpu: boolean; model: string }>;
  warm(): Promise<void>;
  cancel(): Promise<void>;
  close(): Promise<void>;
  addListener(e: 'whisper', f: (p: { stage: CaptionProgress['stage']; progress: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'whisperPiece', f: (p: { chunks: Chunk[] }) => void): Promise<PluginListenerHandle>;
}

const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<NativeWhisperApi>('NativeWhisper') : null;
let broken = false;

/** true in the Android app while the native engine works (the captions panel then shows no model choice) */
export function hasNativeWhisper() {
  return !!Native && !broken;
}

export async function nativeWhisperInfo() {
  if (!Native) return null;
  return Native.info().catch(() => null);
}

function b64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Subtítulos sheet opened: load the model and run it once on a second of silence (GPU shaders get built), so
 * «Generar» starts at once. Only when the model is already on the phone (never starts a download).
 */
export function warmNativeWhisper() {
  if (Native && !broken) void Native.warm().catch(() => {});
}

/** `onPiece`: the captions so far, each time a piece of the audio (~28 s, cut at a pause) is done */
export async function nativeTranscribe(audio: Float32Array, language: string, onProgress: (p: CaptionProgress) => void, onPiece?: (chunks: Chunk[]) => void) {
  if (!Native || broken) throw new Error('no native whisper');
  const info = await Native.info();
  if (!info.available) {
    broken = true;
    throw new Error('no native whisper');
  }
  const sub = await Native.addListener('whisper', (p) => onProgress({ stage: p.stage, progress: p.progress, engine: info.useGpu ? 'native-gpu' : 'native-cpu' }));
  const so: Chunk[] = [];
  const pieces = await Native.addListener('whisperPiece', (p) => {
    so.push(...p.chunks);
    onPiece?.(so.slice());
  });
  try {
    await Native.begin({ samples: audio.length });
    // 16-bit samples, 1 M at a time (2 MB per bridge call)
    const STEP = 1 << 20;
    for (let at = 0; at < audio.length; at += STEP) {
      const part = audio.subarray(at, at + STEP);
      const s16 = new Int16Array(part.length);
      for (let i = 0; i < part.length; i++) s16[i] = Math.max(-32768, Math.min(32767, Math.round(part[i] * 32767)));
      await Native.put({ offset: at, data: b64(new Uint8Array(s16.buffer)) });
    }
    try {
      return (await Native.run({ language })).chunks;
    } catch (e) {
      // the GPU failed: the plugin switched to the CPU (small model) for good; try once more there
      if (String(e).includes('gpu failed')) return (await Native.run({ language })).chunks;
      throw e;
    }
  } finally {
    void sub.remove();
    void pieces.remove();
  }
}

export function cancelNativeWhisper() {
  void Native?.cancel().catch(() => {});
}

/** frees the model memory once all the windows of a project are done */
export function closeNativeWhisper() {
  void Native?.close().catch(() => {});
}

/** after the native engine worked: the old web model (transformers.js cache) is no longer needed on this phone */
export async function dropWebWhisperCache() {
  try {
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      for (const r of await c.keys()) if (/whisper/i.test(r.url)) await c.delete(r);
    }
  } catch {
    /* no Cache Storage */
  }
}
