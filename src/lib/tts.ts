import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { importFiles } from './importFiles';
import { beginTask, endTask, updateTask } from './busy';
import type { TextClip } from '../types';
import { dubSpeed } from '../ai/translateRoute';
import { speakNative, voiceHereNative, voiceNative } from './nativeAi';
import { noteEngine } from './engineLog';

/**
 * "Texto a voz": a bank of free Piper voices (Open Home Foundation / rhasspy, https://huggingface.co/rhasspy/piper-voices).
 * Only voices whose recordings allow any use are listed (CC0, public domain, CC BY / BY-SA, Apache, Unlicense, CMU):
 * no "non-commercial" ones. Each voice is downloaded once (20–80 MB) and then works offline (ai/tts.worker.ts).
 */

export interface Voice {
  id: string;
  name: string;
  /** what it sounds like, in a few words */
  desc: string;
  lang: 'es' | 'en' | 'fr' | 'pt' | 'it' | 'de';
  /** path in rhasspy/piper-voices (without .onnx) */
  model: string;
  speaker?: number;
  gender: 'f' | 'm';
  /** MB to download the first time (several voices can share one download) */
  mb: number;
  license: string;
}

const V = (id: string, name: string, desc: string, lang: Voice['lang'], model: string, gender: 'f' | 'm', mb: number, license: string, speaker?: number): Voice => ({ id, name, desc, lang, model, gender, mb, license, speaker });

export const VOICE_LANGS: { id: Voice['lang']; label: string }[] = [
  { id: 'es', label: 'Español' },
  { id: 'en', label: 'English' },
  { id: 'fr', label: 'Français' },
  { id: 'pt', label: 'Português' },
  { id: 'it', label: 'Italiano' },
  { id: 'de', label: 'Deutsch' },
];

export const VOICES: Voice[] = [
  V('es-sara', 'Sara', 'Mujer · España', 'es', 'es/es_ES/sharvard/medium/es_ES-sharvard-medium', 'f', 77, 'CC BY 3.0', 1),
  V('es-hector', 'Héctor', 'Hombre · España', 'es', 'es/es_ES/sharvard/medium/es_ES-sharvard-medium', 'm', 77, 'CC BY 3.0', 0),
  V('es-david', 'David', 'Hombre · España', 'es', 'es/es_ES/davefx/medium/es_ES-davefx-medium', 'm', 63, 'CC0'),
  V('es-carlos', 'Carlos', 'Hombre · España · ligera', 'es', 'es/es_ES/carlfm/x_low/es_ES-carlfm-x_low', 'm', 28, 'Dominio público'),
  V('es-daniela', 'Daniela', 'Mujer · Argentina', 'es', 'es/es_AR/daniela/high/es_AR-daniela-high', 'f', 114, 'CC BY-SA 4.0'),
  V('es-aldo', 'Aldo', 'Hombre · México', 'es', 'es/es_MX/ald/medium/es_MX-ald-medium', 'm', 63, 'Unlicense'),
  V('es-claudio', 'Claudio', 'Hombre · México', 'es', 'es/es_MX/claude/high/es_MX-claude-high', 'm', 63, 'Apache 2.0'),
  V('en-kristin', 'Kristin', 'Woman · US', 'en', 'en/en_US/kristin/medium/en_US-kristin-medium', 'f', 64, 'Public domain'),
  V('en-slt', 'Sally', 'Woman · US', 'en', 'en/en_US/arctic/medium/en_US-arctic-medium', 'f', 77, 'CMU', 2),
  V('en-clb', 'Clara', 'Woman · US', 'en', 'en/en_US/arctic/medium/en_US-arctic-medium', 'f', 77, 'CMU', 4),
  V('en-alba', 'Alba', 'Woman · Scotland', 'en', 'en/en_GB/alba/medium/en_GB-alba-medium', 'f', 63, 'CC BY 4.0'),
  V('en-cori', 'Cori', 'Woman · UK', 'en', 'en/en_GB/cori/medium/en_GB-cori-medium', 'f', 63, 'CC BY 4.0'),
  V('en-joe', 'Joe', 'Man · US', 'en', 'en/en_US/joe/medium/en_US-joe-medium', 'm', 63, 'CC0'),
  V('en-norman', 'Norman', 'Man · US · deep', 'en', 'en/en_US/norman/medium/en_US-norman-medium', 'm', 64, 'Public domain'),
  V('en-john', 'John', 'Man · US', 'en', 'en/en_US/john/medium/en_US-john-medium', 'm', 64, 'Public domain'),
  V('en-bryce', 'Bryce', 'Man · US', 'en', 'en/en_US/bryce/medium/en_US-bryce-medium', 'm', 64, 'Public domain'),
  V('en-bdl', 'Ben', 'Man · US', 'en', 'en/en_US/arctic/medium/en_US-arctic-medium', 'm', 77, 'CMU', 7),
  V('en-awb', 'Alan', 'Man · Scotland', 'en', 'en/en_US/arctic/medium/en_US-arctic-medium', 'm', 77, 'CMU', 0),
  V('en-jmk', 'James', 'Man · Canada', 'en', 'en/en_US/arctic/medium/en_US-arctic-medium', 'm', 77, 'CMU', 8),
  V('en-ksp', 'Kiran', 'Man · India', 'en', 'en/en_US/arctic/medium/en_US-arctic-medium', 'm', 77, 'CMU', 3),
  V('en-north', 'Ned', 'Man · North of England', 'en', 'en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium', 'm', 63, 'CC BY-SA 4.0'),
  V('fr-siwis', 'Siwis', 'Femme · France', 'fr', 'fr/fr_FR/siwis/medium/fr_FR-siwis-medium', 'f', 63, 'CC BY 4.0'),
  V('fr-jessica', 'Jessica', 'Femme · France', 'fr', 'fr/fr_FR/upmc/medium/fr_FR-upmc-medium', 'f', 77, 'CC BY-SA 4.0', 0),
  V('fr-pierre', 'Pierre', 'Homme · France', 'fr', 'fr/fr_FR/upmc/medium/fr_FR-upmc-medium', 'm', 77, 'CC BY-SA 4.0', 1),
  V('pt-faber', 'Faber', 'Homem · Brasil', 'pt', 'pt/pt_BR/faber/medium/pt_BR-faber-medium', 'm', 63, 'CC0'),
  V('pt-cadu', 'Cadu', 'Homem · Brasil', 'pt', 'pt/pt_BR/cadu/medium/pt_BR-cadu-medium', 'm', 63, 'CC0'),
  V('pt-jeff', 'Jeff', 'Homem · Brasil', 'pt', 'pt/pt_BR/jeff/medium/pt_BR-jeff-medium', 'm', 63, 'CC0'),
  V('pt-tugao', 'Tugão', 'Homem · Portugal', 'pt', 'pt/pt_PT/tugão/medium/pt_PT-tugão-medium', 'm', 63, 'CC0'),
  V('it-paola', 'Paola', 'Donna · Italia', 'it', 'it/it_IT/paola/medium/it_IT-paola-medium', 'f', 63, 'CC0'),
  V('de-thorsten', 'Thorsten', 'Mann · Deutschland', 'de', 'de/de_DE/thorsten/medium/de_DE-thorsten-medium', 'm', 63, 'CC0'),
];

export const voiceById = (id: string) => VOICES.find((v) => v.id === id);
const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
const modelUrl = (v: Voice) => HF + v.model.split('/').map(encodeURIComponent).join('/') + '.onnx';

/** A short sentence to hear a voice. */
const SAMPLE: Record<Voice['lang'], string> = {
  es: 'Hola, así suena mi voz en tus vídeos.',
  en: 'Hi, this is how my voice sounds in your videos.',
  fr: 'Bonjour, voici ma voix dans tes vidéos.',
  pt: 'Olá, é assim que a minha voz soa nos teus vídeos.',
  it: 'Ciao, ecco come suona la mia voce nei tuoi video.',
  de: 'Hallo, so klingt meine Stimme in deinen Videos.',
};

/* ---------- the worker ---------- */

export const useTts = create<{ busy: Record<string, { stage: 'download' | 'speak'; p: number }>; ready: string[] }>(() => ({ busy: {}, ready: [] }));
let worker: Worker | null = null;
let nextId = 1;

/** Has this voice been downloaded already (it works offline)? */
export async function voiceDownloaded(v: Voice) {
  if (await voiceHereNative(v.model)) return true;
  try {
    const c = await caches.open('orion-voices-v1');
    return !!(await c.match(modelUrl(v)));
  } catch {
    return false;
  }
}

type Sound = { pcm: Float32Array; sampleRate: number };
/** Text → sound (mono PCM) with this voice; `key` tracks its progress in useTts. */
export const synthesize = async (text: string, v: Voice, speed: number, key: string): Promise<Sound> =>
  (await speakHere([{ text, slot: 0 }], v, speed, key))?.[0] ?? synthesizeWeb(text, v, speed, key);

/** A dub: each line read by the voice, up to 1.5× faster when it doesn't fit in its `slot` (seconds, 0 = any length). null = stopped. */
export async function synthesizeLines(lines: { text: string; slot: number }[], v: Voice, key: string, on: (p: number) => void, stopped: () => boolean): Promise<Sound[] | null> {
  const here = await speakHere(lines, v, 1, key, on, stopped);
  if (here || stopped()) return stopped() ? null : here;
  const out: Sound[] = [];
  for (const l of lines) {
    if (stopped()) return null;
    on(out.length / lines.length);
    let r = await synthesizeWeb(l.text, v, 1, key);
    const speed = dubSpeed(r.pcm.length / r.sampleRate, l.slot);
    if (speed > 1) r = await synthesizeWeb(l.text, v, speed, key);
    out.push(r);
  }
  return out;
}

/** Android: the phonemes in the worker, the sound natively with its heavy half on the GPU. null = not possible: the web way. */
async function speakHere(lines: { text: string; slot: number }[], v: Voice, speed: number, key: string, on?: (p: number) => void, stopped?: () => boolean): Promise<Sound[] | null> {
  if (!voiceNative()) return null;
  try {
    const n = await ask<{ lines: number[][][]; rate: number; scales: number[] }>({ type: 'numbers', texts: lines.map((l) => l.text), url: modelUrl(v) }, key);
    if (stopped?.()) return null;
    const set = (stage: 'download' | 'speak', p: number) => useTts.setState((st) => ({ busy: { ...st.busy, [key]: { stage, p } } }));
    const r = await speakNative(
      { key: v.model, url: modelUrl(v), lines: n.lines.map((pieces, i) => ({ pieces, slot: lines[i].slot })), scales: n.scales, speaker: v.speaker ?? 0, speed, most: 1.5, rate: n.rate },
      (p, fetching) => (set(fetching ? 'download' : 'speak', p), fetching || on?.(p)),
    );
    useTts.setState((st) => ({ ready: st.ready.includes(v.model) ? st.ready : [...st.ready, v.model] }));
    return r.map((pcm) => ({ pcm, sampleRate: n.rate }));
  } catch (e) {
    if (!stopped?.()) noteEngine('ai:voice', 'web', `native failed: ${String(e)}`);
    return null;
  } finally {
    useTts.setState((st) => {
      const busy = { ...st.busy };
      delete busy[key];
      return { busy };
    });
  }
}

const synthesizeWeb = (text: string, v: Voice, speed: number, key: string): Promise<Sound> =>
  ask<Sound>({ type: 'speak', text, url: modelUrl(v), speaker: v.speaker ?? 0, speed }, key).then((r) => {
    useTts.setState((st) => ({ ready: st.ready.includes(v.model) ? st.ready : [...st.ready, v.model] }));
    return { pcm: r.pcm, sampleRate: r.sampleRate };
  });

/** One question to the worker and its answer. */
function ask<T>(msg: Record<string, unknown>, key: string): Promise<T> {
  worker ??= new Worker(new URL('../ai/tts.worker.ts', import.meta.url), { type: 'module' });
  const id = nextId++;
  const set = (s: { stage: 'download' | 'speak'; p: number } | null) =>
    useTts.setState((st) => {
      const busy = { ...st.busy };
      if (s) busy[key] = s;
      else delete busy[key];
      return { busy };
    });
  set({ stage: 'speak', p: 0 });
  return new Promise((resolve, reject) => {
    const on = (e: MessageEvent) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') return set({ stage: m.stage, p: m.p });
      worker!.removeEventListener('message', on);
      set(null);
      if (m.type === 'done') resolve(m as T);
      else reject(new Error(m.error));
    };
    worker!.addEventListener('message', on);
    worker!.postMessage({ ...msg, id });
  });
}

/** 16-bit WAV of mono samples. */
export function wav(pcm: Float32Array, sampleRate: number): Blob {
  const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o: number, s: string) => [...s].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  str(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/* ---------- hearing a voice ---------- */

const previews = new Map<string, string>();
let playing: HTMLAudioElement | null = null;
export async function previewVoice(v: Voice) {
  playing?.pause();
  let url = previews.get(v.id);
  if (!url) {
    const { pcm, sampleRate } = await synthesize(SAMPLE[v.lang], v, 1, `preview:${v.id}`);
    url = URL.createObjectURL(wav(pcm, sampleRate));
    previews.set(v.id, url);
  }
  playing = new Audio(url);
  await playing.play().catch(() => {});
}

/* ---------- a voice-over: speech without any text on screen ---------- */

/**
 * "Voz en off": reads `text` with this voice and puts the sound on an audio track at the playhead — nothing appears
 * on screen. The sound is stored inside the project.
 */
export async function voiceOver(text: string, v: Voice, speed: number): Promise<string | undefined> {
  const st = useEditor.getState();
  if (!text.trim()) return void st.setStatus('Escribe primero el texto');
  const start = st.time;
  const task = 'tts-voiceover';
  beginTask(task, 'Creando la voz en off', undefined);
  const stop = useTts.subscribe((s) => {
    const b = s.busy.voiceover;
    if (b) updateTask(task, { progress: b.stage === 'download' ? b.p * 0.6 : 0.6 + b.p * 0.4, label: b.stage === 'download' ? 'Descargando la voz' : 'Creando la voz en off' });
  });
  try {
    const { pcm, sampleRate } = await synthesize(text, v, speed, 'voiceover');
    const words = text.trim().split(/\s+/).slice(0, 5).join(' ').replace(/[\\/:*?"<>|]/g, '');
    const file = new File([wav(pcm, sampleRate)], `Voz en off ${v.name} - ${words}.wav`, { type: 'audio/wav', lastModified: Date.now() });
    const [mediaId] = await importFiles([file]);
    if (!mediaId) return;
    useEditor.getState().updateMedia(mediaId, { generated: true });
    useEditor.getState().addMediaClips([mediaId], { start });
    useEditor.getState().setStatus(`Voz en off creada: ${v.name}`);
    return useEditor.getState().selectedIds[0];
  } catch (e) {
    useEditor.getState().setStatus(`No se pudo crear la voz: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    stop();
    endTask(task);
  }
}

/* ---------- the voice of a text, on the timeline ---------- */

/**
 * Reads the text aloud with this voice and puts the sound under it on an audio track (starting with the text). A text
 * voiced before gets its old voice replaced. The sound is stored inside the project (like reversed clips).
 */
export async function voiceText(clipId: string, v: Voice, speed: number) {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as TextClip | undefined;
  if (!clip?.text.trim()) return st.setStatus('Escribe primero el texto');
  const task = `tts-${clipId}`;
  beginTask(task, 'Creando la voz', undefined);
  const stop = useTts.subscribe((s) => {
    const b = s.busy[`text:${clipId}`];
    if (b) updateTask(task, { progress: b.stage === 'download' ? b.p * 0.6 : 0.6 + b.p * 0.4, label: b.stage === 'download' ? 'Descargando la voz' : 'Creando la voz' });
  });
  try {
    const { pcm, sampleRate } = await synthesize(clip.text, v, speed, `text:${clipId}`);
    const words = clip.text.trim().split(/\s+/).slice(0, 5).join(' ').replace(/[\\/:*?"<>|]/g, '');
    const file = new File([wav(pcm, sampleRate)], `Voz ${v.name} - ${words}.wav`, { type: 'audio/wav', lastModified: Date.now() });
    const [mediaId] = await importFiles([file]);
    if (!mediaId) return;
    useEditor.getState().updateMedia(mediaId, { generated: true });
    const s = useEditor.getState();
    const cur = s.clips.find((c) => c.id === clipId) as TextClip | undefined;
    const old = cur?.tts?.clipId;
    s.addMediaClips([mediaId], { start: cur?.start ?? clip.start });
    const added = useEditor.getState().selectedIds[0];
    const after = useEditor.getState();
    // the old voice of this text goes away (one undo step brings both back)
    const clips = after.clips.filter((c) => c.id !== old).map((c) => (c.id === clipId ? ({ ...c, tts: { clipId: added, voice: v.id, speed } } as TextClip) : c));
    useEditor.setState({ clips, selectedIds: [clipId] });
    after.setStatus(`Voz creada: ${v.name}`);
  } catch (e) {
    useEditor.getState().setStatus(`No se pudo crear la voz: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    stop();
    endTask(task);
  }
}
