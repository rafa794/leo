import { mixTimelineAudio } from '../lib/audioMix';
import { MAIN_TRACK, projectDuration, useEditor } from '../store/editor';
import type { MediaClip, TextClip } from '../types';
import { recall, remember, soundPrint } from './heard';
import { cancelNativeWhisper, closeNativeWhisper, dropWebWhisperCache, hasNativeWhisper, nativeTranscribe } from '../lib/nativeWhisper';

export const WHISPER_MODELS = [
  { id: 'auto', label: 'Automático (el mejor para este dispositivo)' },
  { id: 'onnx-community/whisper-base', label: 'Rápido (≈80 MB, falla más con acentos)' },
  { id: 'onnx-community/whisper-small', label: 'Preciso (≈250 MB)' },
  { id: 'onnx-community/whisper-large-v3-turbo', label: 'Máxima calidad (≈800 MB, lento)' },
];

const MODEL_KEY = 'orion.whisperModel';

/** The model last chosen in the captions panel ('auto' until the user picks one). */
export function savedWhisperModel(): string {
  try {
    const m = localStorage.getItem(MODEL_KEY);
    if (m && WHISPER_MODELS.some((x) => x.id === m)) return m;
  } catch {
    /* private mode */
  }
  return 'auto';
}

export function saveWhisperModel(id: string) {
  try {
    localStorage.setItem(MODEL_KEY, id);
  } catch {
    /* private mode */
  }
}

/**
 * «Automático»: the fastest model that still copes with accents on this device. The base model ("Rápido") misses a
 * lot with strong accents (e.g. Andalusian Spanish), so it is only picked for small phones; everything else gets
 * small ("Preciso"), which runs fine on the CPU of any computer. large-v3-turbo stays a choice (big download, slow
 * without a graphics card), never automatic — no feature may require a powerful machine.
 */
export function resolveWhisperModel(id: string): string {
  if (id !== 'auto') return id;
  const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
  return phone && mem < 4 ? 'onnx-community/whisper-base' : 'onnx-community/whisper-small';
}

export const LANGUAGES = [
  { id: 'spanish', label: 'Español' },
  { id: 'english', label: 'Inglés' },
  { id: 'portuguese', label: 'Portugués' },
  { id: 'catalan', label: 'Catalán' },
  { id: 'french', label: 'Francés' },
  { id: 'italian', label: 'Italiano' },
  { id: '', label: 'Detectar automáticamente' },
];

export interface CaptionProgress {
  stage: 'audio' | 'download' | 'load' | 'transcribe';
  progress: number;
  part?: string;
  /** which engine the worker uses (wasm / webgpu / native…), for the measuring hook */
  engine?: string;
  /** seconds of audio in this part (to estimate a smooth percentage) */
  seconds?: number;
}

type Chunk = { text: string; timestamp: [number, number | null] };

/** Splits Whisper segments into short, punchy captions (CapCut style), distributing time by text length. */
export function splitIntoCaptions(chunks: Chunk[], maxWords: number, total: number) {
  const out: { start: number; end: number; text: string }[] = [];
  chunks.forEach((c, i) => {
    const start = c.timestamp[0];
    const end = c.timestamp[1] ?? chunks[i + 1]?.timestamp[0] ?? total;
    const words = c.text.trim().split(/\s+/).filter(Boolean);
    if (!words.length || end <= start) return;
    const groups: string[][] = [];
    for (let w = 0; w < words.length; w += maxWords) groups.push(words.slice(w, w + maxWords));
    const totalChars = words.join(' ').length;
    let t = start;
    for (const g of groups) {
      const text = g.join(' ');
      const d = ((end - start) * (text.length + 1)) / (totalChars + groups.length);
      out.push({ start: t, end: Math.min(end, t + d), text });
      t += d;
    }
  });
  return out;
}

let worker: Worker | null = null;

const WINDOW = 600; // transcribe 10 minutes at a time (keeps memory low on long projects)

let rejectCurrent: ((e: Error) => void) | null = null;
let cancelled = false;
let usedNative = false;

/** Stops a running transcription at once (the worker is thrown away; the model reloads from the cache next time). */
export function cancelTranscribe() {
  cancelled = true;
  cancelNativeWhisper();
  closeNativeWhisper();
  worker?.terminate();
  worker = null;
  rejectCurrent?.(new Error('cancelled'));
  rejectCurrent = null;
}

/**
 * Android app: whisper.cpp in the native plugin (GPU or CPU, its own model choice — `opts.model` is ignored);
 * anything else, or when the native engine fails: the web worker below.
 */
export async function transcribe(audio: Float32Array, opts: { model: string; language: string }, onProgress: (p: CaptionProgress) => void, onPiece?: (chunks: Chunk[]) => void): Promise<Chunk[]> {
  cancelled = false;
  if (hasNativeWhisper()) {
    try {
      const chunks = await nativeTranscribe(audio, opts.language, onProgress, onPiece);
      usedNative = true;
      return chunks;
    } catch (e) {
      if (cancelled) throw new Error('cancelled');
      console.warn('native whisper failed, using the web engine', e);
    }
  }
  return transcribeWeb(audio, opts, onProgress);
}

function transcribeWeb(audio: Float32Array, opts: { model: string; language: string }, onProgress: (p: CaptionProgress) => void) {
  worker ??= new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Chunk[]>((resolve, reject) => {
    rejectCurrent = reject;
    worker!.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') onProgress({ stage: d.stage, progress: d.progress, engine: d.engine });
      if (d.type === 'done') resolve(d.chunks);
      if (d.type === 'error') reject(new Error(d.message));
    };
    worker!.postMessage({ type: 'transcribe', audio, model: resolveWhisperModel(opts.model), language: opts.language || null }, [audio.buffer]);
  });
}

export async function generateCaptions(
  opts: { model: string; language: string; maxWords: number; /** 'main' = only the main track's sound (not music / extra audio) */ source?: 'all' | 'main'; /** sounds not to listen to (media ids) */ skip?: string[] },
  onProgress: (p: CaptionProgress) => void,
  /** Android: the captions so far while it runs (they can go on the timeline before the end) */
  onPartial?: (items: { start: number; end: number; text: string }[]) => void,
) {
  const s = useEditor.getState();
  const heard = s.clips.filter((c) => (opts.source !== 'main' || c.trackId === MAIN_TRACK) && !opts.skip?.includes((c as MediaClip).mediaId));
  const total = projectDuration(heard);
  const key = `${resolveWhisperModel(opts.model)}|${opts.language}`;
  const out: { start: number; end: number; text: string }[] = [];
  for (let from = 0; from < total; from += WINDOW) {
    const to = Math.min(total, from + WINDOW);
    const part = total > WINDOW ? ` (${Math.floor(from / 60)}–${Math.ceil(to / 60)} min)` : '';
    onProgress({ stage: 'audio', progress: (from / total) * 100, part });
    // Whisper expects 16 kHz mono audio
    const mix = await mixTimelineAudio({ clips: heard, tracks: s.tracks, media: s.media }, 16000, 1, { from, to });
    const audio = mix.getChannelData(0).slice();
    const toItems = (chunks: Chunk[]) => splitIntoCaptions(chunks, opts.maxWords, to - from).map((c) => ({ start: c.start + from, end: c.end + from, text: c.text }));
    const print = soundPrint(audio); // (before: the worker takes the sound away)
    const before = recall<Chunk[]>(key, print); // heard already (another language, captions made before)
    const chunks = before ?? await transcribe(
      audio,
      opts,
      (p) => onProgress({ ...p, part, seconds: to - from }),
      onPartial && ((so) => !cancelled && onPartial([...out, ...toItems(so)])),
    );
    if (!before && !cancelled) remember(key, print, chunks);
    out.push(...toItems(chunks));
  }
  if (usedNative) {
    closeNativeWhisper();
    void dropWebWhisperCache();
  }
  return out;
}

/** Builds an .srt file from the caption clips (useful to upload to YouTube). */
export function captionsToSrt(clips: TextClip[]) {
  const fmt = (t: number) => {
    const ms = Math.round(t * 1000);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
  };
  return [...clips]
    .sort((a, b) => a.start - b.start)
    .map((c, i) => `${i + 1}\n${fmt(c.start)} --> ${fmt(c.start + c.duration)}\n${c.text}\n`)
    .join('\n');
}
