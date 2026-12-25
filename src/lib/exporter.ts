import { screenOf, settled } from './draftPicture';
import { inAHurry } from './hands';
import { peopleReady } from '../ai/segmenter';
import { prefs } from '../store/prefs';
import { textAssetsReady } from './textDraw';
import { glAssetsReady } from './glTransition';
import { animFrame, animsReady } from './animatedImage';
import { avatarFrame, releaseAvatarSlot } from './avatars';
import {
  EncodedPacketSink,
  AudioBufferSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  StreamTarget,
  type StreamTargetChunk,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
import type { Clip, MediaClip, MediaItem, ProjectSettings, Track } from '../types';
import { openInput } from './media';
import { withTimeout } from './util';
import { renderFrame, type FrameSource } from './render';
import { isFaceFx } from './aiEffects';
import { facesReady } from './faceFx';
import { srcTime } from './keyframes';

/** «Cara» effects: the faces of this exact frame are found before it is drawn (the preview shows the same). */
const faceReady = (c: Clip, f: FrameSource | null | undefined, time: number) =>
  f && 'aiFx' in c && c.aiFx && isFaceFx(c.aiFx.id) ? facesReady(f.image, f.width, f.height, c.type === 'video' ? c.id : '', f.t ?? srcTime(c as never, time)) : undefined;
import { audibleLeaves, mixTimelineAudio } from './audioMix';
import { flattenLeaves } from './timeline';
import { MAIN_TRACK } from '../store/editor';
import { canvasBlob, newCanvas } from './canvas';
import { objectMasksReady } from './objectMask';
import { exportVideoNative, nativeSegments, stageForNative } from './nativeExport';
import { noteEngine } from './engineLog';

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  quality: 'medium' | 'high' | 'very-high';
  /** a fixed video bitrate in bits/s (phone export settings); overrides `quality` for the video */
  bitrate?: number;
  /** file name (with .mp4): the native Android engine then saves straight to DCIM/Leo and returns a SavedVideo */
  saveName?: string;
}

/** A video the native engine already saved (no Blob round trip through the WebView). */
export interface SavedVideo {
  saved: { where: string; uri: string; size: number };
}

export interface ExportJob {
  clips: Clip[];
  tracks: Track[];
  media: MediaItem[];
  settings: ProjectSettings;
}

const AUDIO_WINDOW = 30; // seconds of audio mixed at a time

/** A job that contains only one clip (normal or compound), moved to t = 0. */
export function singleClipJob(job: ExportJob, clipId: string): ExportJob {
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Clip no encontrado');
  const track = job.tracks.find((t) => t.id === clip.trackId);
  const kind = track?.kind ?? 'video';
  const trackId = kind === 'video' ? MAIN_TRACK : 'solo';
  return {
    ...job,
    clips: [{ ...clip, start: 0, trackId } as Clip],
    tracks: [{ id: trackId, kind, muted: false, hidden: false }],
  };
}

/** Length of the video: hidden tracks (and silent audio tracks) don't make it longer. */
export function exportDuration(clips: Clip[], tracks: Track[]) {
  const counts = new Set(tracks.filter((t) => !t.hidden && !(t.kind === 'audio' && t.muted)).map((t) => t.id));
  return clips.reduce((m, c) => (counts.has(c.trackId) ? Math.max(m, c.start + c.duration) : m), 0);
}

/** A job with only the selected clips, keeping their tracks and relative timing, moved to t = 0. */
export function selectionJob(job: ExportJob, ids: string[]): ExportJob {
  const sel = job.clips.filter((c) => ids.includes(c.id));
  if (!sel.length) throw new Error('No hay clips seleccionados');
  const t0 = Math.min(...sel.map((c) => c.start));
  const used = new Set(sel.map((c) => c.trackId));
  return {
    ...job,
    clips: sel.map((c) => ({ ...c, start: c.start - t0 }) as Clip),
    // chosen on purpose: export them even if their track is hidden
    tracks: job.tracks.filter((t) => used.has(t.id)).map((t) => ({ ...t, hidden: false })),
  };
}

/** First H.264 profile this device can encode at this size ("avc1.PPCCLL"), or null. */
async function pickAvcProfile(width: number, height: number, fps: number, hardwareAcceleration: HardwareAcceleration): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  const mbps = (width * height * fps) / 256; // macroblocks per second
  const level = mbps <= 108000 ? '1F' : mbps <= 245760 ? '28' : mbps <= 522240 ? '2A' : mbps <= 983040 ? '33' : '34';
  const bitrate = Math.round(width * height * fps * 0.12);
  for (const profile of ['6400', '4D40', '42E0']) {
    const codec = `avc1.${profile}${level}`;
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate: fps, hardwareAcceleration });
      if (r.supported) return codec;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

const EXPORT_PREFIX = 'orion-export-';

/**
 * Where the video is written while it's made: a file on disk (the app's private storage), so even
 * multi-GB 4K videos don't have to fit in memory. Falls back to memory if that storage isn't available.
 */
async function diskTarget() {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return null;
    const name = `${EXPORT_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`;
    const fh = await root.getFileHandle(name, { create: true });
    const writable = await fh.createWritable();
    return {
      target: new StreamTarget(writable as unknown as WritableStream<StreamTargetChunk>, { chunked: true }),
      file: () => fh.getFile(),
      remove: () => root.removeEntry(name).catch(() => {}),
    };
  } catch {
    return null;
  }
}

/** Deletes old export files from the app's private storage (the videos were already saved for you). */
export async function cleanupExportFiles(olderThanMs = 6 * 3600_000) {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return;
    const now = Date.now();
    for await (const name of (root as unknown as { keys: () => AsyncIterable<string> }).keys()) {
      if (!name.startsWith(EXPORT_PREFIX)) continue;
      const t = Number(name.slice(EXPORT_PREFIX.length).split('-')[0]);
      if (!t || now - t > olderThanMs) await root.removeEntry(name).catch(() => {});
    }
  } catch {
    /* not important */
  }
}

/** Removes one export file (when you close it in the exports list). */
export async function removeExportFile(name: string) {
  if (!name.startsWith(EXPORT_PREFIX)) return;
  try {
    await (await navigator.storage.getDirectory()).removeEntry(name);
  } catch {
    /* already gone */
  }
}

/** Gives the browser a moment to handle clicks and draw (not slowed down in background tabs, unlike setTimeout). */
const yieldToUI = () =>
  new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });

type FramePuller = { next: () => Promise<FrameSource | null>; close: () => void };

/** Frame-accurate decoding using WebCodecs (mediabunny), with a <video> seek fallback. */
async function createPuller(clip: MediaClip, media0: MediaItem, times: number[], cap = 0, draft = false): Promise<FramePuller> {
  const screen = draft ? screenOf(media0) : null; // (a tool's backdrop: what is on screen will do)
  if (screen) return { next: async () => ({ image: screen, width: media0.width, height: media0.height }), close: () => {} };
  const media = await inAHurry(settled(media0));
  if (clip.type === 'image') {
    const img = new Image();
    img.src = media.url;
    // (two 28 MP pictures at once: decode() can give up for lack of memory; a loaded one still draws)
    await img.decode().catch((e) => {
      if (!img.complete || !img.naturalWidth) throw e;
    });
    const src = { image: img, width: img.naturalWidth, height: img.naturalHeight };
    if (media.avatar) {
      // talking avatar: each moment drawn by code (times are the clip's own seconds), one canvas per layer
      const spec = media.avatar;
      const slot = `x:${clip.id}:${Math.random()}`;
      let i = 0;
      return {
        next: async () => ({ image: avatarFrame(spec, times[Math.min(i++, times.length - 1)] ?? 0, slot), width: img.naturalWidth, height: img.naturalHeight }),
        close: () => releaseAvatarSlot(slot),
      };
    }
    if (media.animated) {
      // animated sticker: the frame of each moment (times are the clip's own seconds), decoded before starting
      await animsReady([media.url]);
      let i = 0;
      return {
        next: async () => {
          const f = animFrame(media.url, times[Math.min(i++, times.length - 1)] ?? 0);
          return f ? { image: f, width: img.naturalWidth, height: img.naturalHeight } : src;
        },
        close: () => {},
      };
    }
    return { next: async () => src, close: () => {} };
  }
  try {
    const track = await openInput(media.file).getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('fallback');
    // decode at the export's size, not the camera's: a 4K frame is 33 MB, and the decoder runs ahead of the encoder
    // (on a phone that filled the memory in seconds and Android killed the WebView). Never upscale.
    const dw = track.displayWidth;
    const dh = track.displayHeight;
    const k = cap > 0 && Math.max(dw, dh) > cap ? cap / Math.max(dw, dh) : 1;
    const ow = Math.round(dw * k);
    const oh = Math.round(dh * k);
    // Our own decode loop with a hard limit on what is in flight. mediabunny's streaming sinks (canvases /
    // canvasesAtTimestamps) let the phone's hardware decoder run far ahead of the encoder and keep its frames:
    // ~100 MB/s until Android killed the WebView, right after «Exportar». `getCanvas` per frame was safe but decoded
    // from the key frame every time (~1 frame/s). Here every packet is decoded once, in order, at most a few ahead.
    const config = (await track.getDecoderConfig()) as VideoDecoderConfig | null;
    if (!config || typeof VideoDecoder === 'undefined') throw new Error('fallback');
    const packets = new EncodedPacketSink(track);
    const rot = track.rotation;
    const out = newCanvas(ow, oh);
    const octx = out.getContext('2d')!;
    const ready: VideoFrame[] = []; // decoded, in presentation order, not shown yet
    let failed: unknown = null;
    let wake: (() => void) | null = null;
    const ping = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    const decoder = new VideoDecoder({
      output: (f) => (ready.push(f), ping()),
      error: (e) => ((failed = e), ping()),
    });
    decoder.configure(config);
    const MAX_QUEUE = 4; // packets waiting inside the decoder
    const MAX_READY = 6; // decoded frames kept
    const startKey = (await packets.getKeyPacket(Math.max(0, times[0] ?? 0), { verifyKeyPackets: true })) ?? (await packets.getFirstPacket());
    const gen = startKey ? packets.packets(startKey) : null;
    let noMore = !gen;
    let flushed = false;
    let last: FrameSource | null = null;
    let i = 0;
    // upright frames go straight to the renderer (no extra copy); rotated ones are turned in our canvas
    let held: VideoFrame | null = null;
    const show = (f: VideoFrame) => {
      draw(f);
      f.close();
    };
    const draw = (f: VideoFrame) => {
      octx.save();
      octx.translate(ow / 2, oh / 2);
      octx.rotate((rot * Math.PI) / 180);
      const sideways = rot === 90 || rot === 270;
      const w = sideways ? oh : ow;
      const h = sideways ? ow : oh;
      octx.drawImage(f, -w / 2, -h / 2, w, h);
      octx.restore();
      last = { image: out, width: ow, height: oh };
    };
    const feed = async () => {
      while (!noMore && decoder.decodeQueueSize < MAX_QUEUE && ready.length < MAX_READY) {
        const r = await gen!.next();
        if (r.done) {
          noMore = true;
          break;
        }
        decoder.decode(r.value.toEncodedVideoChunk());
      }
      if (noMore && !flushed) {
        flushed = true;
        await decoder.flush().catch(() => {});
      }
    };
    // until the decoder gives a frame (or 50 ms, in case a device never calls back while it holds its outputs)
    const wait = () => new Promise<void>((r) => ((wake = r), setTimeout(ping, 50)));
    const step = async (): Promise<FrameSource | null> => {
      const t = times[Math.min(i++, times.length - 1)] ?? 0;
      const us = t * 1e6 + 100;
      for (;;) {
        if (failed) throw failed instanceof Error ? failed : new Error(String(failed));
        // frames up to t: the newest one is what's on screen at t
        let shown: VideoFrame | null = null;
        while (ready.length && ready[0].timestamp <= us) {
          shown?.close();
          shown = ready.shift()!;
        }
        if (shown) show(shown);
        // a frame after t is waiting, or nothing more will come: done for this time
        if (ready.length || (noMore && flushed && decoder.decodeQueueSize === 0)) {
          if (!last && ready.length) show(ready[0].clone()); // t before the first frame
          return last;
        }
        await feed();
        if (!ready.length) await wait();
      }
    };
    const close = () => {
      held?.close();
      held = null;
      ready.forEach((f) => f.close());
      ready.length = 0;
      void gen?.return(undefined);
      if (decoder.state !== 'closed') decoder.close();
    };
    // make sure this device's decoder really answers (otherwise use the <video> fallback)
    let first: FrameSource | null | undefined = await withTimeout(step(), 8000).catch(() => {
      close();
      throw new Error('fallback');
    });
    return {
      next: async () => {
        if (first !== undefined) {
          const f = first;
          first = undefined;
          return f;
        }
        return withTimeout(step(), 20000, 'El decodificador de vídeo de este dispositivo no responde');
      },
      close,
    };
  } catch {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = media.url;
    await new Promise((r, j) => {
      v.onloadeddata = r;
      v.onerror = j;
    });
    let i = 0;
    return {
      next: async () => {
        const t = times[i++] ?? times[times.length - 1];
        if (Math.abs(v.currentTime - t) > 0.001) {
          v.currentTime = t;
            await withTimeout(new Promise((r) => (v.onseeked = r)), 20000, 'No se pudo leer el vídeo');
        }
        return { image: v, width: v.videoWidth, height: v.videoHeight };
      },
      close: () => v.removeAttribute('src'),
    };
  }
}

export async function exportVideo(
  job: ExportJob,
  opts: ExportOptions,
  onProgress: (p: number, label: string) => void,
  signal: AbortSignal,
): Promise<Blob | SavedVideo> {
  job = { ...job, media: await inAHurry(Promise.all(job.media.map(settled))) };
  const { clips, tracks, media } = job;
  const { width, height, fps } = opts;
  const duration = exportDuration(clips, tracks);
  if (duration <= 0) throw new Error('No hay nada visible que exportar (¿pistas ocultas?)');
  // Android: the native engine (Media3) when the whole project is something it can do; otherwise (or if it fails) the web one
  const tSeg = performance.now();
  const staged = await stageForNative(job, fps, onProgress).catch((e) => (console.warn('[LeoNative] stage failed', e), job));
  const nativeSegs = nativeSegments(staged, fps, true);
  if (nativeSegs) console.info(`[LeoNative] segments built in ${Math.round(performance.now() - tSeg)} ms`);
  if (nativeSegs) {
    try {
      return await exportVideoNative(nativeSegs, staged, opts, onProgress, signal);
    } catch (e) {
      if (signal.aborted || (e as Error).name === 'AbortError' || localStorage.getItem('orion.nativeOnly') === '1') throw e; // (nativeOnly: tests)
      noteEngine('export', 'web', `native failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const used = new Set(flattenLeaves(clips, tracks).map((l) => l.clip.mediaId));
  const lost = media.filter((m) => m.missing && used.has(m.id));
  if (lost.length) throw new Error(`Faltan ${lost.length} vídeo(s): elige su carpeta en el aviso de arriba antes de exportar (${lost.map((m) => m.name).join(', ')})`);
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const quality = opts.quality === 'medium' ? QUALITY_MEDIUM : opts.quality === 'very-high' ? QUALITY_VERY_HIGH : QUALITY_HIGH;

  // H.264 is what every social network expects. Some phones only encode its simpler profiles,
  // so try High → Main → Baseline before falling back to other codecs.
  // Configuración → "Acelerar la exportación por hardware" (off: the processor only, if this device can)
  let hw: HardwareAcceleration = prefs().hwEncode ? 'no-preference' : 'prefer-software';
  let avcString = await pickAvcProfile(width, height, fps, hw);
  if (!avcString && hw === 'prefer-software') {
    hw = 'no-preference';
    avcString = await pickAvcProfile(width, height, fps, hw);
  }
  const videoCodec = avcString ? 'avc' : await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height, quality });
  if (!videoCodec) throw new Error('Tu navegador no puede codificar vídeo. Usa Google Chrome actualizado.');
  const audioCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000, quality });

  await objectMasksReady(clips); // «Quitar fondo», Animal u objeto
  await textAssetsReady(clips); // texts: their fonts must be loaded before the first frame is drawn
  await glAssetsReady(clips);

  const canvas = newCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false })!;

  // written straight to disk; 'reserve' still puts the index at the start (good for uploading to social networks)
  const disk = await diskTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: disk ? 'reserve' : 'in-memory' }), target: disk?.target ?? new BufferTarget() });
  const videoSource = new CanvasSource(canvas, { codec: videoCodec, ...(opts.bitrate ? { bitrate: opts.bitrate } : { quality }), hardwareAcceleration: hw, ...(avcString && videoCodec === 'avc' ? { fullCodecString: avcString } : {}) });
  output.addVideoTrack(videoSource, { frameRate: fps, maximumPacketCount: totalFrames + 30 });

  const hasAudio = audioCodec && audibleLeaves(job).length > 0;
  const audioSource = hasAudio ? new AudioBufferSource({ codec: audioCodec!, quality }) : null;
  // (AAC ≈ 47 and Opus 50 packets per second)
  if (audioSource) output.addAudioTrack(audioSource, { maximumPacketCount: Math.ceil(duration * 52) + 200 });
  await output.start();

  // ---- one frame puller per visible leaf clip (compound clips are resolved into their leaves)
  const leaves = flattenLeaves(clips, tracks).filter((l) => !l.hidden && l.clip.type !== 'audio');
  const pullers = new Map<string, { p: FramePuller; f0: number; f1: number }>();
  const current = new Map<string, FrameSource | null>();
  for (const l of leaves) {
    const m = media.find((x) => x.id === l.clip.mediaId);
    if (!m) continue;
    // v0–v1: its own time plus transitions at its edges (frames past the footage are clamped = held)
    const f0 = Math.ceil(Math.max(0, l.v0) * fps - 1e-6);
    const f1 = Math.ceil(l.v1 * fps - 1e-6);
    const times: number[] = [];
    for (let f = f0; f < f1; f++) times.push(m.animated || m.avatar ? l.src0 + (f / fps - l.t0) * l.rate : Math.max(0, Math.min(m.duration - 0.001, l.src0 + (f / fps - l.t0) * l.rate)));
    pullers.set(l.key, { p: await createPuller(l.clip, m, times, Math.ceil(Math.max(width, height) * 1.25)), f0, f1 });
  }
  const pool = new Map<string, HTMLCanvasElement>();

  // ---- audio, mixed lazily in windows
  let mixed: AudioBuffer | null = null;
  let mixedFrom = -1;
  const audioChunk = async (sec: number) => {
    if (sec >= duration) return null;
    const w = Math.floor(sec / AUDIO_WINDOW) * AUDIO_WINDOW;
    if (w !== mixedFrom) {
      mixed = await mixTimelineAudio(job, 48000, 2, { from: w, to: Math.min(duration, w + AUDIO_WINDOW) });
      mixedFrom = w;
    }
    const buf = mixed!;
    const sr = buf.sampleRate;
    const s0 = Math.round((sec - w) * sr);
    const len = Math.min(sr, buf.length - s0, Math.round((duration - sec) * sr));
    if (len <= 0) return null;
    const chunk = new AudioBuffer({ length: len, numberOfChannels: buf.numberOfChannels, sampleRate: sr });
    for (let ch = 0; ch < buf.numberOfChannels; ch++) chunk.copyToChannel(buf.getChannelData(ch).subarray(s0, s0 + len), ch);
    return chunk;
  };

  // the audio is mixed and encoded alongside the video (it used to stop the video for ~6 s every 30 s of audio)
  let audioErr: unknown = null;
  const audioTask = audioSource
    ? (async () => {
        for (let sec = 0; sec < duration && !signal.aborted; sec++) {
          const chunk = await audioChunk(sec);
          if (chunk) await audioSource.add(chunk);
        }
      })().catch((e) => {
        audioErr = e;
      })
    : null;
  let lastYield = performance.now();
  try {
    for (let f = 0; f < totalFrames; f++) {
      if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      const t = f / fps;
      for (const [key, { p, f0, f1 }] of pullers) if (f >= f0 && f < f1) current.set(key, await p.next());
      renderFrame(ctx, width, height, {
        time: t,
        tracks,
        clips,
        settings: job.settings,
        getSource: (_c, key) => current.get(key) ?? null,
        pool,
      });
      await videoSource.add(t, 1 / fps);
      if (f % 5 === 0) onProgress(f / totalFrames, `Renderizando ${f}/${totalFrames} fotogramas`);
      // let the editor breathe: exports run in the background while you keep editing
      if (performance.now() - lastYield > 12) {
        await yieldToUI();
        lastYield = performance.now();
      }
    }
    if (audioErr) throw audioErr;
    await audioTask;
    onProgress(1, 'Finalizando archivo…');
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    await disk?.remove();
    throw e;
  } finally {
    pullers.forEach(({ p }) => p.close());
  }
  if (disk) return await disk.file(); // a file on disk: no size limit
  return new Blob([(output.target as BufferTarget).buffer!], { type: 'video/mp4' });
}

interface ImageExportOptions {
  /** the phone's export screen: drawing / encoding started */
  onStage?: (stage: 'draw' | 'encode') => void;
  width: number;
  height: number;
  /** timeline second to capture (the playhead) */
  time: number;
  format: 'png' | 'jpeg';
  /** don't wait for pictures still being written: as they are on screen */
  draft?: boolean;
}

/**
 * Exports ONE frame of the timeline as a picture (photo editing, or a still from a video): the same renderer
 * as the preview and the video export, at the chosen size.
 */
export async function exportImage(job: ExportJob, opts: ImageExportOptions): Promise<Blob> {
  const { clips, tracks, media } = job;
  const { width, height, format } = opts;
  const time = Math.max(0, opts.time);
  const leaves = flattenLeaves(clips, tracks).filter((l) => !l.hidden && l.clip.type !== 'audio' && time >= l.v0 && time < l.v1);
  const lost = media.filter((m) => m.missing && leaves.some((l) => l.clip.mediaId === m.id));
  if (lost.length) throw new Error(`Faltan ${lost.length} vídeo(s): elige su carpeta en el aviso de arriba antes de exportar (${lost.map((m) => m.name).join(', ')})`);
  const current = new Map<string, FrameSource | null>();
  const pullers: FramePuller[] = [];
  const t0 = performance.now(), lap = (n: string) => console.info(`[LeoPhoto] ${n} ${Math.round(performance.now() - t0)} ms`);
  await textAssetsReady(clips);
  await glAssetsReady(clips);
  try {
    for (const l of leaves) {
      const m = media.find((x) => x.id === l.clip.mediaId);
      if (!m) continue;
      const t = Math.max(0, Math.min(m.duration - 0.001, l.src0 + (time - l.t0) * l.rate));
      const p = await createPuller(l.clip, m, [t], 0, opts.draft);
      pullers.push(p);
      const f = await p.next();
      current.set(l.key, f);
      const c = l.clip;
      await faceReady(c, f, time);
      if (f && (c.aiFx || c.removeBg)) await peopleReady(f.image as TexImageSource, f.width, f.height);
    }
    lap('sources ready');
    opts.onStage?.('draw');
    const canvas = newCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: format === 'png' })!;
    renderFrame(ctx, width, height, { time, tracks, clips, settings: job.settings, getSource: (_c, key) => current.get(key) ?? null, pool: new Map() });
    lap(`drawn ${width}x${height}`);
    opts.onStage?.('encode');
    const blob = await canvasBlob(canvas, `image/${format}`, 0.92);
    lap(`encoded ${blob ? Math.round(blob.size / 1024) : 0} KB`);
    if (!blob) throw new Error('No se pudo crear la imagen');
    return blob;
  } finally {
    pullers.forEach((p) => p.close());
  }
}

/**
 * The timeline drawn small, frame by frame, between two moments (the same picture as the preview / export) — for
 * analysis, not for a file: "Seguimiento" follows an object on what you actually see (crops, zooms and keyframes
 * included). `onFrame` gets each frame's canvas (reused: copy what you need) and may stop early by returning false.
 */
export async function renderFrames(
  job: ExportJob,
  opts: { width: number; height: number; fps: number; from: number; to: number },
  onFrame: (canvas: HTMLCanvasElement, time: number, index: number, total: number) => boolean | void | Promise<boolean | void>,
  signal?: AbortSignal,
): Promise<void> {
  const { clips, tracks, media } = job;
  const { width, height, fps, from, to } = opts;
  const f0 = Math.max(0, Math.round(from * fps));
  const f1 = Math.max(f0 + 1, Math.round(to * fps));
  const leaves = flattenLeaves(clips, tracks).filter((l) => !l.hidden && l.clip.type !== 'audio' && l.v1 > from && l.v0 < to);
  const lost = media.filter((m) => m.missing && leaves.some((l) => l.clip.mediaId === m.id));
  if (lost.length) throw new Error(`Faltan ${lost.length} vídeo(s): recupéralos antes (${lost.map((m) => m.name).join(', ')})`);
  const pullers = new Map<string, { p: FramePuller; a: number; b: number }>();
  const current = new Map<string, FrameSource | null>();
  const canvas = newCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
  try {
    for (const l of leaves) {
      const m = media.find((x) => x.id === l.clip.mediaId);
      if (!m) continue;
      const a = Math.max(f0, Math.ceil(Math.max(0, l.v0) * fps - 1e-6));
      const b = Math.min(f1, Math.ceil(l.v1 * fps - 1e-6));
      if (b <= a) continue;
      const times: number[] = [];
      for (let f = a; f < b; f++) times.push(m.animated || m.avatar ? l.src0 + (f / fps - l.t0) * l.rate : Math.max(0, Math.min(m.duration - 0.001, l.src0 + (f / fps - l.t0) * l.rate)));
      pullers.set(l.key, { p: await createPuller(l.clip, m, times), a, b });
    }
    await textAssetsReady(clips);
    await glAssetsReady(clips);
    const pool = new Map<string, HTMLCanvasElement>();
    let lastYield = performance.now();
    for (let f = f0; f < f1; f++) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      for (const [key, { p, a, b }] of pullers) if (f >= a && f < b) current.set(key, await p.next());
      const t = f / fps;
      for (const l of leaves) if (l.v0 <= t && t < l.v1) await faceReady(l.clip, current.get(l.key), t);
      renderFrame(ctx, width, height, { time: t, tracks, clips, settings: job.settings, getSource: (_c, key) => current.get(key) ?? null, pool });
      if ((await onFrame(canvas, t, f - f0, f1 - f0)) === false) break;
      if (performance.now() - lastYield > 12) {
        await yieldToUI();
        lastYield = performance.now();
      }
    }
  } finally {
    pullers.forEach(({ p }) => p.close());
  }
}
