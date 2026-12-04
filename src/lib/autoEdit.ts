import { MAIN_TRACK, useEditor } from '../store/editor';
import type { MediaClip, MediaItem } from '../types';
import { decodeAudioRange, importFile } from './media';
import { importAudio, type AudioResult } from './library';
import { detectBeatsFromSamples } from './beatsMath';
import { cutTimes, planMontage } from './autoEditMath';
import { newProject, saveNow } from './project';
import { importFiles } from './importFiles';
import { player } from './player';
import { asResult, filterMusic, loadMusic, type Track } from './music';

/**
 * «Montaje automático» (an auto-cut, all on the device): your clips + a song → a new video project cut on the beats,
 * every shot filling the chosen shape, photos gently zooming, a few quick transitions on the strong beats, the song
 * fading out. Everything stays editable afterwards (it is a normal project).
 */
export const MONTAGE_FORMATS = [
  { id: '9:16', label: '9:16', w: 1080, h: 1920 },
  { id: '16:9', label: '16:9', w: 1920, h: 1080 },
  { id: '1:1', label: '1:1', w: 1080, h: 1080 },
];
export const MONTAGE_PACES = [
  { id: 1, label: 'Rápido' },
  { id: 2, label: 'Normal' },
  { id: 4, label: 'Tranquilo' },
];
/** Moods offered for the song, each a few tracks of the free catalog (instrumental, long enough). */
export const MONTAGE_MOODS: [string, string][] = [
  ['intenso', 'Enérgica'],
  ['alegre', 'Alegre'],
  ['epico', 'Épica'],
  ['groove', 'Con groove'],
  ['relajado', 'Tranquila'],
];

export async function moodTracks(mood: string, n = 6): Promise<Track[]> {
  const all = await loadMusic();
  const list = filterMusic(all, { q: '', moods: [mood], instruments: [], instrumental: true }).filter((t) => (t.d ?? 0) >= 40);
  return list.slice(0, n);
}

export type MontageMusic = { kind: 'track'; track: Track } | { kind: 'file'; file: File } | { kind: 'none' };
export interface MontageOptions {
  music: MontageMusic;
  format: string;
  pace: number;
  /** seconds, or 0 = as long as the song (max 3 min) */
  length: number;
  originalSound: boolean;
}

/** Builds the montage as a NEW project from the picked files. */
export async function buildMontage(files: File[], o: MontageOptions, onProgress?: (p: number, label: string) => void) {
  const fmt = MONTAGE_FORMATS.find((f) => f.id === o.format) ?? MONTAGE_FORMATS[0];
  onProgress?.(0.02, 'Preparando tus clips');
  // a fresh project first: everything imported below lands in its bin
  player.pause();
  await newProject();
  useEditor.setState({ settings: { ...useEditor.getState().settings, width: fmt.w, height: fmt.h, fps: 30 } });
  // into the bin in the order picked (filmstrips fill in by themselves, never during playback / scrubbing)
  const ids = await importFiles(files, undefined, true);
  const bin = useEditor.getState().media;
  const media = ids.map((id) => bin.find((m) => m.id === id)).filter((m): m is MediaItem => !!m && (m.kind === 'video' || m.kind === 'image'));
  onProgress?.(0.27, 'Preparando tus clips');
  if (!media.length) throw new Error('Elige vídeos o fotos para el montaje');

  // the song (downloaded once from the free library, or yours)
  let song: MediaItem | null = null;
  if (o.music.kind === 'track') {
    onProgress?.(0.3, 'Descargando la música');
    const item: AudioResult = asResult(o.music.track);
    const songMedia = await importAudio(item, (p) => onProgress?.(0.3 + 0.2 * p, 'Descargando la música'));
    song = useEditor.getState().media.find((m) => m.id === songMedia) ?? null;
  } else if (o.music.kind === 'file') {
    song = await importFile(o.music.file);
    useEditor.getState().addMedia(song);
  }

  const footage = media.reduce((s, m) => s + (m.kind === 'image' ? 3 : m.duration), 0);
  let length = o.length || Math.min(180, song ? song.duration : footage);
  length = Math.max(3, Math.min(length, song ? song.duration : length, footage + 0.5 * media.length));

  // the beats of the song
  let beats: number[] = [];
  if (song) {
    onProgress?.(0.55, 'Escuchando el ritmo');
    const buf = await decodeAudioRange(song.file, 0, length + 1).catch(() => null);
    if (buf) {
      const n = buf.length;
      const mono = new Float32Array(n);
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels;
      }
      beats = detectBeatsFromSamples(mono, buf.sampleRate).beats;
    }
  }
  onProgress?.(0.75, 'Montando');
  const cuts = cutTimes(beats, length, o.pace);
  const shots = planMontage(
    media.map((m) => ({ kind: m.kind === 'image' ? 'image' : 'video', duration: m.duration })),
    cuts,
  );

  const W = fmt.w;
  const H = fmt.h;
  shots.forEach((sh, k) => {
    const m = media[sh.item];
    const mw = m.width || 16;
    const mh = m.height || 9;
    const fitW = Math.min(W, (H * mw) / mh);
    const fitH = (fitW * mh) / mw;
    const cover = Math.max(W / fitW, H / fitH);
    const patch: Partial<MediaClip> = {
      duration: sh.duration,
      trimStart: sh.from,
      volume: o.originalSound || !song ? 1 : 0,
      transform: { x: 0, y: 0, scale: cover, rotation: 0 },
    };
    if (m.kind === 'image') {
      // a slow zoom (in on even shots, out on odd ones), so photos are never still
      const a = k % 2 ? cover * 1.12 : cover;
      const b = k % 2 ? cover : cover * 1.12;
      patch.keyframes = { 'transform.scale': [{ t: 0, v: a }, { t: sh.duration, v: b }] };
    }
    // a quick transition on the strong beats (every 4th cut), hard cuts elsewhere
    if (k < shots.length - 1 && k % 4 === 3) patch.transition = { id: k % 8 === 3 ? 'zoom-in' : 'white', duration: 0.3 };
    useEditor.getState().addMediaClips([m.id], { trackId: MAIN_TRACK, start: sh.start, patch });
  });
  const end = shots.length ? shots[shots.length - 1].start + shots[shots.length - 1].duration : length;
  if (song) {
    const songBeats = beats.filter((b) => b < end);
    useEditor.getState().addMediaClips([song.id], {
      start: 0,
      patch: { duration: Math.min(end, song.duration), fadeOut: Math.min(2, end / 4), ...(songBeats.length ? { beats: songBeats } : {}) },
    });
  }
  // last: the first clip sets the project to the footage's own size (autoFormat, a microtask later): override after it
  await new Promise((r) => setTimeout(r, 0));
  useEditor.setState({ settings: { ...useEditor.getState().settings, width: fmt.w, height: fmt.h, fps: 30 }, past: [], future: [], selectedIds: [], time: 0 });
  player.seek(0);
  onProgress?.(1, 'Listo');
  await saveNow();
}
