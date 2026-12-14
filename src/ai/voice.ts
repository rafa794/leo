import { useSyncExternalStore } from 'react';
import type { AudioFx, MediaItem } from '../types';
import { decodeAudioRange } from '../lib/media';
import { applyVoiceChanger, isVoiceChanger } from '../lib/voiceChanger';
import { loadFx, saveFx } from './voiceCache';
import { beginTask, endTask, updateTask } from '../lib/busy';

const SR = 48000;
const PREROLL = 1; // seconds of audio fed before the range so the model is "warmed up"
const MAX_FX_SECONDS = 30 * 60;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (c: Float32Array[]) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./voice.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      if (typeof e.data.progress === 'number') return p.progress?.(e.data.progress);
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.channels);
    };
  }
  return worker;
}

async function resample(buf: AudioBuffer, sr: number) {
  if (buf.sampleRate === sr) return buf;
  const ctx = new OfflineAudioContext(buf.numberOfChannels, Math.ceil(buf.duration * sr), sr);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}

/** Applies a voice effect to an AudioBuffer (returns a new 48 kHz buffer). */
type AiFx = 'isolate' | 'remove-voice' | 'enhance' | 'enhance-pro';
export const isEnhance = (fx: AudioFx | undefined) => fx === 'enhance' || fx === 'enhance-pro';

/** Stops every running voice job (the worker is restarted on the next one). */
function stopWorker() {
  worker?.terminate();
  worker = null;
  for (const [id, p] of pending) {
    pending.delete(id);
    p.reject(new Error('cancelled'));
  }
  for (const [k, e] of cache) if (e.status === 'processing') cache.delete(k);
  listeners.forEach((l) => l());
}

async function applyVoiceFx(buf: AudioBuffer, fx: AiFx, onProgress?: (p: number) => void): Promise<AudioBuffer> {
  const b = await resample(buf, SR);
  const channels = Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i).slice());
  const id = nextId++;
  const result = await new Promise<Float32Array[]>((resolve, reject) => {
    pending.set(id, { resolve, reject, progress: onProgress });
    getWorker().postMessage({ id, channels, mode: fx, base: new URL(import.meta.env.BASE_URL, location.href).href }, channels.map((c) => c.buffer));
  });
  const out = new AudioBuffer({ length: b.length, numberOfChannels: b.numberOfChannels, sampleRate: SR });
  result.forEach((c, i) => out.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  return out;
}

/**
 * Decodes [from, to) of a media file, applying a voice effect if requested.
 * «Mejorar voz» measures the whole file (loudness, noise floor), so the export takes the same processed range as the
 * preview and cuts the window out of it: both sound the same.
 */
export async function decodeWithFx(media: MediaItem, from: number, to: number, fx: AudioFx, onProgress?: (p: number) => void): Promise<AudioBuffer | null> {
  if (isEnhance(fx)) {
    const e = getPreviewFx(media, from, to, fx as 'enhance');
    const full = await e?.done?.catch(() => null);
    if (!e || !full) return decodeAudioRange(media.file, from, to, onProgress);
    onProgress?.(1);
    const a = Math.max(0, Math.round((from - e.from) * SR));
    const len = Math.max(1, Math.min(full.length - a, Math.round((to - from) * SR)));
    const out = new AudioBuffer({ length: len, numberOfChannels: full.numberOfChannels, sampleRate: SR });
    for (let c = 0; c < full.numberOfChannels; c++) out.copyToChannel(full.getChannelData(c).subarray(a, a + len), c);
    return out;
  }
  return decodeRaw(media, from, to, fx, onProgress);
}

async function decodeRaw(media: MediaItem, from: number, to: number, fx: AudioFx, onProgress?: (p: number) => void): Promise<AudioBuffer | null> {
  if (fx === 'none') return decodeAudioRange(media.file, from, to, onProgress);
  // voice changers: plain Web Audio, fast, no warm-up needed
  if (isVoiceChanger(fx)) {
    const raw = await decodeAudioRange(media.file, from, to, (p) => onProgress?.(p * 0.6));
    if (!raw) return null;
    const out = await applyVoiceChanger(raw, fx);
    onProgress?.(1);
    return out;
  }
  const pre = Math.min(PREROLL, from);
  // progress: reading the audio ≈ first quarter, the AI the rest
  const raw = await decodeAudioRange(media.file, from - pre, to, (p) => onProgress?.(p * 0.25));
  if (!raw) return null;
  onProgress?.(0.28);
  const processed = await applyVoiceFx(raw, fx as AiFx, (p) => onProgress?.(0.3 + p * 0.7));
  const skip = Math.round(pre * SR);
  const len = Math.max(1, processed.length - skip);
  const out = new AudioBuffer({ length: len, numberOfChannels: processed.numberOfChannels, sampleRate: SR });
  for (let c = 0; c < processed.numberOfChannels; c++) out.copyToChannel(processed.getChannelData(c).subarray(skip), c);
  return out;
}

/* ---------- cache for the real-time preview ---------- */

type Entry = { status: 'processing' | 'ready' | 'error'; buffer?: AudioBuffer; from: number; to: number; progress: number; done?: Promise<AudioBuffer | null> };
const cache = new Map<string, Entry>();
/** jobs the user just cancelled: not restarted while the clip's effect is being switched off */
const cancelled = new Set<string>();
const listeners = new Set<() => void>();
export const onFxReady = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/**
 * Returns the processed audio for a source range if it's ready; otherwise starts processing it
 * in the background and returns undefined (the preview plays the original meanwhile).
 */
export function getPreviewFx(media: MediaItem, from: number, to: number, fx: Exclude<AudioFx, 'none'>): Entry | undefined {
  // reuse any processed range that already covers this one (so trimming doesn't reprocess)
  const prefix = `${media.id}|${fx}|`;
  if (cancelled.has(prefix)) return undefined;
  for (const [k, e] of cache) if (k.startsWith(prefix) && e.status !== 'error' && e.from <= from + 0.01 && e.to >= to - 0.01) return e;
  // process the whole file when it's short, otherwise whole minutes around the range
  const a = media.duration <= MAX_FX_SECONDS ? 0 : Math.max(0, Math.floor(from / 60) * 60);
  const b = media.duration <= MAX_FX_SECONDS ? media.duration : Math.min(media.duration, Math.ceil(to / 60) * 60);
  const key = `${prefix}${a.toFixed(2)}|${b.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (b - a > MAX_FX_SECONDS) {
    const e: Entry = { status: 'error', from: a, to: b, progress: 0 };
    cache.set(key, e);
    return e;
  }
  const entry: Entry = { status: 'processing', from: a, to: b, progress: 0 };
  cache.set(key, entry);
  listeners.forEach((l) => l());
  // «Mejorar voz»: a background job with progress + cancel (cancelling also turns the effect off on its clips)
  const job = isEnhance(fx) ? `enhance:${key}` : null;
  if (job)
    beginTask(job, fx === 'enhance-pro' ? 'Mejorando la voz (Potente)' : 'Mejorando la voz', () => {
      stopWorker();
      endTask(job);
      cancelled.add(prefix);
      setTimeout(() => cancelled.delete(prefix), 3000);
      void import('../store/editor').then(({ useEditor }) => {
        const s = useEditor.getState();
        const ids = s.clips.filter((c) => c.type !== 'text' && 'mediaId' in c && c.mediaId === media.id && c.audioFx === fx).map((c) => c.id);
        if (ids.length) s.setAudioFx(ids, 'none');
      });
    });
  // the result is kept on disk: reopening the project (or exporting right after) doesn't process it all again
  const disk = isEnhance(fx) ? `${media.id}-${(media.file as Blob | undefined)?.size ?? 0}-${fx}-${a.toFixed(2)}-${b.toFixed(2)}` : null;
  const process = () => decodeRaw(media, a, b, fx, (p) => {
    // tell the UI every whole percent
    if (Math.floor(p * 100) > Math.floor(entry.progress * 100)) {
      entry.progress = p;
      if (job) updateTask(job, { progress: p });
      listeners.forEach((l) => l());
    }
  });
  entry.done = (disk ? loadFx(disk, SR) : Promise.resolve(null))
    .then(async (saved) => {
      if (saved) return saved;
      const made = await process();
      if (made && disk) void saveFx(disk, made);
      return made;
    })
    .then((buffer) => {
      entry.status = buffer ? 'ready' : 'error';
      entry.buffer = buffer ?? undefined;
      entry.progress = 1;
      return buffer;
    })
    .catch(() => ((entry.status = 'error'), null))
    .finally(() => {
      if (job) endTask(job);
      listeners.forEach((l) => l());
    });
  return entry;
}

/**
 * State of a voice effect for one video / audio file, for the progress bars:
 * null = not started yet, otherwise 'processing' (with 0..1 progress), 'ready' or 'error'.
 */
function fxStatus(mediaId: string, fx: AudioFx): { status: Entry['status']; progress: number } | null {
  if (fx === 'none') return null;
  const prefix = `${mediaId}|${fx}|`;
  const list = [...cache].filter(([k]) => k.startsWith(prefix)).map(([, e]) => e);
  if (!list.length) return null;
  const busy = list.filter((e) => e.status === 'processing');
  if (busy.length) return { status: 'processing', progress: busy.reduce((a, e) => a + e.progress, 0) / busy.length };
  return list.some((e) => e.status === 'ready') ? { status: 'ready', progress: 1 } : { status: 'error', progress: 0 };
}

let version = 0;
onFxReady(() => version++);
/** Re-renders a component whenever a voice effect advances or finishes. */
export function useFxStatus(mediaId: string | undefined, fx: AudioFx | undefined) {
  useSyncExternalStore(onFxReady, () => version);
  return mediaId && fx ? fxStatus(mediaId, fx) : null;
}
