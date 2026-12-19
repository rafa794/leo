/**
 * «Traductor de vídeo»: listens to the video (Whisper, same as the automatic captions), translates every line on the
 * device (Opus-MT, translateRoute.ts) and puts the translated captions on the timeline. Optionally a dub: each caption
 * read by a Piper voice (lib/tts.ts) at its own time, all in one sound on an audio track, and the original sound
 * lowered. No voice cloning, no servers. Runs as a background job (lib/busy.ts) with progress and cancel.
 */
import { cancelTranscribe, generateCaptions } from '../ai/captions';
import { FIREFOX_URL, firefoxRoute, translationRoute, TRANSLATE_LANGS, type Lang } from '../ai/translateRoute';
import { useEditor } from '../store/editor';
import { beginTask, endTask, updateTask } from './busy';
import { importFiles } from './importFiles';
import { stopSpeakNative, stopTranslateNative, translateNative } from './nativeAi';
import { synthesizeLines, wav, type Voice } from './tts';
import type { MediaClip, TextStyle, TextClip } from '../types';

let worker: Worker | null = null;
let rejectCurrent: ((e: Error) => void) | null = null;

function runStep(step: { model: string; revision: string; prefix: string }, lines: string[], onProgress: (stage: 'download' | 'translate', p: number) => void) {
  worker ??= new Worker(new URL('../ai/translate.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<string[]>((resolve, reject) => {
    rejectCurrent = reject;
    worker!.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d.stage, d.progress / 100);
      if (d.type === 'done') resolve(d.lines);
      if (d.type === 'error') reject(new Error(d.message));
    };
    worker!.postMessage({ ...step, lines });
  });
}

/** Translates lines from one language to another on the device (through English when there is no direct model). */
export async function translateLines(lines: string[], from: Lang, to: Lang, onProgress: (label: string, p: number) => void, stopped?: () => boolean) {
  const label = (fetching: boolean) => (fetching ? 'Descargando el traductor (solo la primera vez)' : 'Traduciendo');
  if (from !== to) {
    const r = await translateNative(firefoxRoute(from, to), FIREFOX_URL, lines, (p, fetching) => onProgress(label(fetching), fetching ? p * 0.8 : p));
    if (r) return r;
    if (stopped?.()) throw new Error('cancelled');
  }
  const route = translationRoute(from, to);
  let out = lines;
  for (let i = 0; i < route.length; i++) {
    out = await runStep(route[i], out, (stage, p) =>
      onProgress(label(stage === 'download'), (i + (stage === 'download' ? p * 0.3 : 0.3 + p * 0.7)) / route.length),
    );
  }
  return out;
}

export interface TranslateOptions {
  from: Lang;
  to: Lang;
  model: string;
  style?: Partial<TextStyle>;
  animation?: TextClip['animation'];
  /** read the translation aloud with this voice (null = captions only) */
  voice: Voice | null;
  /** original sound volume while dubbed (0–1, 1 = untouched) */
  duck: number;
}

/** The whole job. Resolves false when cancelled. */
export async function translateVideo(o: TranslateOptions): Promise<boolean> {
  const task = 'video-translate';
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    cancelTranscribe();
    stopTranslateNative();
    stopSpeakNative();
    worker?.terminate();
    worker = null;
    rejectCurrent?.(new Error('cancelled'));
  };
  beginTask(task, 'Traduciendo el vídeo', cancel);
  // listen 0–40 %, translate 40–75 % (75–100 % with a dub; 40–100 % without)
  const tEnd = o.voice ? 0.75 : 1;
  const set = (label: string, p: number) => updateTask(task, { label, progress: Math.max(0, Math.min(1, p)) });
  const st = useEditor.getState();
  try {
    if (o.voice) void synthesizeLines([], o.voice, 'translate', () => {}, () => cancelled).catch(() => {}); // the voice gets ready while Whisper listens
    const whisper = TRANSLATE_LANGS.find((l) => l.id === o.from)!.whisper;
    // whole sentences translate much better than 4-word pieces
    // not the dubs made before: the original speaks, not its translation
    const dubs = st.media.filter((m) => m.generated && m.name.startsWith('Doblaje ')).map((m) => m.id);
    const items = await generateCaptions({ model: o.model, language: whisper, maxWords: 14, skip: dubs }, (p) =>
      set(p.stage === 'download' ? 'Descargando Whisper (solo la primera vez)' : 'Escuchando el vídeo', ((p.stage === 'transcribe' ? 0.1 + (p.progress / 100) * 0.9 : (p.progress / 100) * 0.1)) * 0.4),
    );
    if (cancelled) return false;
    if (!items.length) {
      st.setStatus('No se ha detectado voz en el audio.');
      return false;
    }
    const texts = await translateLines(
      items.map((i) => i.text),
      o.from,
      o.to,
      (label, p) => set(label, 0.4 + p * (tEnd - 0.4)),
      () => cancelled,
    );
    stopTranslateNative(); // (its memory back)
    if (cancelled) return false;
    const lines = items.map((it, i) => ({ ...it, text: texts[i] || it.text }));
    useEditor.getState().addCaptions(lines, o.style, o.animation);

    if (o.voice) {
      const dub = (p: number) => set('Doblando la voz', tEnd + p * (1 - tEnd));
      dub(0);
      const said = await synthesizeLines(
        lines.map((l, i) => ({ text: l.text, slot: i + 1 < lines.length ? Math.max(0.01, lines[i + 1].start - l.start) : 0 })),
        o.voice,
        'translate',
        dub,
        () => cancelled,
      );
      if (!said) return false;
      const sr = said[0].sampleRate;
      const parts = said.map((r, i) => ({ at: lines[i].start, pcm: r.pcm }));
      const len = Math.max(...parts.map((p) => Math.round(p.at * sr) + p.pcm.length));
      const out = new Float32Array(len);
      for (const p of parts) {
        const off = Math.round(p.at * sr);
        for (let j = 0; j < p.pcm.length; j++) out[off + j] += p.pcm[j];
      }
      for (let j = 0; j < len; j++) out[j] = Math.max(-1, Math.min(1, out[j]));
      const name = TRANSLATE_LANGS.find((l) => l.id === o.to)!.label;
      const file = new File([wav(out, sr)], `Doblaje ${name} - ${o.voice.name}.wav`, { type: 'audio/wav', lastModified: Date.now() });
      const [mediaId] = await importFiles([file]);
      if (mediaId && !cancelled) {
        const ed = useEditor.getState();
        const before = new Set(ed.clips.map((c) => c.id));
        ed.updateMedia(mediaId, { generated: true });
        ed.addMediaClips([mediaId], { start: 0 });
        // a new dub takes the place of the one before (same undo step); the original was turned down then
        const old = useEditor.getState().clips.filter((c) => dubs.includes((c as MediaClip).mediaId));
        if (old.length)
          useEditor.setState((s2) => {
            const clips = s2.clips.filter((c) => !old.includes(c));
            return { clips, tracks: s2.tracks.filter((t) => !old.some((c) => c.trackId === t.id) || clips.some((c) => c.trackId === t.id)) };
          });
        if (o.duck < 1 && !old.length) {
          const s2 = useEditor.getState();
          for (const c of s2.clips)
            if (before.has(c.id) && (c.type === 'video' || c.type === 'audio') && !s2.media.find((m) => m.id === (c as MediaClip).mediaId)?.generated)
              s2.updateClip(c.id, { volume: (c as MediaClip).volume * o.duck }, false);
        }
      }
    }
    useEditor.getState().setStatus(`Vídeo traducido: ${lines.length} subtítulos${o.voice ? ' y doblaje' : ''}`);
    return true;
  } catch (e) {
    if (cancelled) return false;
    useEditor.getState().setStatus(`No se pudo traducir: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  } finally {
    endTask(task);
  }
}
