import { create } from 'zustand';
import type { AudioResult } from './library';
import { fetchLibraryFile } from './platform';
import { computeWaveform } from './media';
import { OPENVERSE_API, openverseId } from './music';
import { useEditor } from '../store/editor';

/**
 * Listening to a library sound before adding it (Música and Efectos de sonido): one player for every list, so two
 * panels never play at once, and one state the rows draw from — which track, whether it is still loading (the play
 * button shows it: some hosts take seconds to answer), playing or paused.
 */
export type PreviewState = 'loading' | 'playing' | 'paused';
export const usePreview = create<{ id: string | null; state: PreviewState }>(() => ({ id: null, state: 'paused' }));

let audio: HTMLAudioElement | null = null;
let current: AudioResult | null = null;
const set = (s: Partial<{ id: string | null; state: PreviewState }>) => usePreview.setState(s);

function player() {
  if (audio) return audio;
  const a = new Audio();
  a.preload = 'auto';
  a.addEventListener('waiting', () => set({ state: 'loading' }));
  a.addEventListener('playing', () => set({ state: 'playing' }));
  a.addEventListener('pause', () => usePreview.getState().state !== 'loading' && set({ state: 'paused' }));
  a.addEventListener('ended', () => {
    a.currentTime = 0;
    set({ state: 'paused' });
  });
  a.addEventListener('error', () => {
    if (!current) return;
    set({ id: null, state: 'paused' });
    current = null;
    useEditor.getState().setStatus('No se pudo reproducir esta canción');
  });
  return (audio = a);
}

/** Plays `item` from `at` seconds (from where it was when it's the same one); stops whatever played before. */
export function previewPlay(item: AudioResult, at?: number) {
  const a = player();
  if (current?.id !== item.id) {
    current = item;
    a.src = item.url;
  }
  if (at !== undefined && Number.isFinite(at)) a.currentTime = Math.max(0, at);
  set({ id: item.id, state: 'loading' });
  a.play().catch((e) => {
    // a newer play / pause interrupted this one: not an error
    if ((e as DOMException)?.name !== 'AbortError') set({ state: 'paused' });
  });
}

export function previewPause() {
  audio?.pause();
  set({ state: 'paused' });
}

/** The play / pause button of a row. */
export function previewToggle(item: AudioResult) {
  const s = usePreview.getState();
  if (s.id === item.id && s.state !== 'paused') previewPause();
  else previewPlay(item);
}

/** Stops and forgets (a panel closing). */
export function previewStop() {
  audio?.pause();
  current = null;
  set({ id: null, state: 'paused' });
}

/** Where the preview of `id` is now (seconds), read every frame by the waveform. */
export const previewTime = (id: string) => (current?.id === id && audio ? audio.currentTime : 0);
/** Its length once the file says it (0 before). */
export const previewDuration = (id: string) => (current?.id === id && audio && Number.isFinite(audio.duration) ? audio.duration : 0);

/**
 * The waveform of a library sound for the selected row: the file is downloaded once (Android keeps it in its cache,
 * the browser the last few in memory — so «Añadir» afterwards doesn't download it again) and measured with the same
 * code as the timeline's waveforms, about 10 peaks a second.
 */
const peaks = new Map<string, number[]>();
const pending = new Map<string, Promise<number[] | undefined>>();
/** who wants the download % of each url (a row can re-mount while it downloads) */
const watchers = new Map<string, Set<(p: number) => void>>();
export function previewPeaks(item: AudioResult, onProgress?: (p: number) => void): { done: Promise<number[] | undefined>; off: () => void } {
  const ws = watchers.get(item.url) ?? new Set();
  watchers.set(item.url, ws);
  if (onProgress) ws.add(onProgress);
  const off = () => onProgress && ws.delete(onProgress);
  const hit = peaks.get(item.url);
  if (hit) return { done: Promise.resolve(hit), off };
  let p = pending.get(item.url);
  if (!p) {
    p = (async () => {
      // Openverse has the waveform ready: no need to download the whole song just to draw it
      const ov = openverseId(item.id);
      if (ov) {
        try {
          const r = await fetch(`${OPENVERSE_API}${ov}/waveform/`);
          const pts: number[] | undefined = r.ok ? (await r.json()).points : undefined;
          if (pts?.length) {
            peaks.set(item.url, pts);
            return pts;
          }
        } catch {
          /* fall back to measuring the file */
        }
      }
      const blob = await fetchLibraryFile(item.url, (x) => ws.forEach((f) => f(x)));
      const file = new File([blob], 'preview', { type: blob.type });
      const dur = item.duration || (await durationOf(blob));
      if (!dur) return undefined;
      const w = await computeWaveform(file, dur, Math.min(6000, Math.max(200, Math.round(dur * 10))));
      if (w) peaks.set(item.url, w);
      return w;
    })().finally(() => pending.delete(item.url));
    pending.set(item.url, p);
  }
  return { done: p, off };
}

function durationOf(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    const done = (d: number) => (URL.revokeObjectURL(url), resolve(d));
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    a.src = url;
  });
}

