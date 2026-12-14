import { AudioBufferSink, AudioBufferSource, BufferTarget, CanvasSink, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec } from 'mediabunny';
import { useEditor } from '../store/editor';
import type { Clip, Key, KeyTracks, MediaClip, MediaItem } from '../types';
import { beginTask, endTask, updateTask } from './busy';
import { importFile, loadThumbnails, loadWaveform, openInput } from './media';
import { mb } from './modelCache';
import type { InterpReply, InterpRequest } from '../ai/interp.worker';
import { newCanvas } from './canvas';
import { fetchGpuModel, gpuModelMb, gpuModelReady, smoothNative } from './nativeAi';

/**
 * "Cámara lenta fluida" (like CapCut's "Flujo óptico"): when a video clip is slowed down, its frames are shown several
 * times each and the movement stutters. This invents the frames in between with AI (RIFE, src/ai/interp.worker.ts) on
 * the CPU, as a background job: it makes a NEW file of the part of the video the clip uses, as long as that part but
 * with N× the frames (30 fps at speed 0.25 → 120 fps), sound included, and switches the clip to it (trimStart 0,
 * same speed). The source time axis doesn't change, so the clip plays exactly as before, only with real frames for
 * every moment. Undoable, and "Quitar" goes back to the original video (`clip.smoothFrom`).
 */

/** RIFE v4 (MIT), ONNX with the time step as an input. Pinned to a commit: the cached copy is keyed by the URL. */
export const RIFE_URL = 'https://huggingface.co/walterlow/RIFE_fp32_timestep/resolve/ee09066f9822f8b28b8477a1b4cc30f19d607590/RIFE_fp32_timestep.onnx';
/** Longest side of the picture the model works on (see the speed table in interp.worker.ts). */
const INFER_SIDE = 640;
/** No frames are invented across gaps longer than this (seconds): it's not one movement any more. */
const MAX_GAP = 0.5;

/* ---------------- pure helpers (unit-tested) ---------------- */

/** How many frames each original frame becomes: enough to show a new picture at the original rate, at most 8×. */
export const smoothFactor = (speed: number) => (speed >= 1 ? 1 : Math.min(8, Math.ceil(1 / Math.max(speed, 0.01) - 1e-6)));

/** Times (and length) of the frames invented between a frame at `t0` and the next one at `t1`. */
export function inbetweens(t0: number, t1: number, factor: number) {
  const step = (t1 - t0) / factor;
  return Array.from({ length: Math.max(0, factor - 1) }, (_, i) => ({ t: t0 + (i + 1) * step, phase: (i + 1) / factor, duration: step }));
}

/** Keyframes (source time) moved to a file whose second 0 is second `a` of the old one. */
export function shiftKeys(kf: KeyTracks | undefined, a: number): KeyTracks | undefined {
  if (!kf || !a) return kf;
  const out: KeyTracks = {};
  for (const [p, keys] of Object.entries(kf)) if (keys?.length) out[p] = keys.map((k): Key => ({ ...k, t: k.t - a }));
  return out;
}

/**
 * The ORIGINAL video and the part of it the clip uses (seconds `a`…`b`). A clip that was already smoothed is redone
 * from the original (never from invented frames).
 */
export function smoothSource(clip: MediaClip, mediaDuration = Infinity) {
  const mediaId = clip.smoothFrom?.mediaId ?? clip.mediaId;
  const a = (clip.smoothFrom?.trimStart ?? 0) + clip.trimStart;
  return { mediaId, a, b: Math.min(mediaDuration, a + clip.duration * clip.speed) };
}

/** Video clip slowed down that doesn't have (enough) invented frames yet. */
export const canSmooth = (clip: Clip | undefined, fast = !!(clip as MediaClip | undefined)?.smoothFrom?.fast): clip is MediaClip =>
  !!clip &&
  (clip.type === 'video' || smoothableCompound(clip)) &&
  'speed' in clip &&
  clip.speed < 0.99 &&
  (!clip.smoothFrom || !!clip.smoothFrom.fast !== fast || modeFactor(clip.speed, fast) > clip.smoothFrom.factor);

/** «Mayor velocidad» invents at most one frame between two real ones (the rest are held): ~2–4× quicker at 0.25×. */
export const modeFactor = (speed: number, fast: boolean) => (fast ? Math.min(2, smoothFactor(speed)) : smoothFactor(speed));

/** A compound video clip (not a «Curva de velocidad» one): it is first flattened to a video (`flattenCompound`). */
export const smoothableCompound = (clip: Clip | undefined): clip is MediaClip =>
  !!clip && clip.type === 'compound' && (clip as MediaClip).compound?.kind === 'video' && !(clip as MediaClip).speedCurve;

/**
 * Workers that run the model at the same time. Pages that are cross-origin isolated get WebAssembly threads (one
 * worker, up to 4 threads); otherwise each worker has one thread, so a few workers share the frames out. Each one
 * needs ~400 MB, so only computers with plenty of memory get more than one.
 */
export function interpWorkers(cores: number, memoryGB: number, isolated: boolean) {
  if (isolated) return { workers: 1, threads: Math.max(1, Math.min(4, cores)) };
  return { workers: memoryGB >= 8 ? Math.max(1, Math.min(3, Math.floor(cores / 4))) : 1, threads: 1 };
}

/* ---------------- jobs (bottom-right card) ---------------- */

interface SmoothJob {
  clipId: string;
  progress: number;
  label: string;
  ctrl: AbortController;
  fast: boolean;
}
const jobs = new Map<string, SmoothJob>();
const listeners = new Set<() => void>();
const taskId = (clipId: string) => `smooth:${clipId}`;
function emit(job?: SmoothJob) {
  if (job && jobs.has(job.clipId)) updateTask(taskId(job.clipId), { label: job.label, progress: job.progress });
  listeners.forEach((f) => f());
}
export const onSmoothJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const smoothJob = (clipId: string) => jobs.get(clipId);
export const cancelSmooth = (clipId: string) => jobs.get(clipId)?.ctrl.abort();

const find = (id: string) => useEditor.getState().clips.find((c) => c.id === id) as MediaClip | undefined;
const aborted = () => new DOMException('Cancelado', 'AbortError');

/** One job at a time (each one already uses the cores it can, and the model's memory). */
let queue: Promise<unknown> = Promise.resolve();

/** Invents the in-between frames of a slowed-down video clip and switches the clip to the result. */
export function smoothSlowMotion(clipId: string, fast = false): Promise<void> {
  const clip = find(clipId);
  if (!canSmooth(clip, fast) || jobs.has(clipId)) return Promise.resolve();
  const st0 = useEditor.getState();
  if (clip.type === 'compound') {
    const job: SmoothJob = { clipId, progress: 0, label: 'En espera…', ctrl: new AbortController(), fast };
    jobs.set(clipId, job);
    beginTask(taskId(clipId), job.label, () => cancelSmooth(clipId));
    emit(job);
    const run = queue.then(async () => {
      let flat: MediaItem;
      try {
        flat = await flattenCompound(clip, job);
      } catch (e) {
        if (!job.ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo preparar el clip combinado');
        jobs.delete(clipId);
        endTask(taskId(clipId));
        emit();
        return;
      }
      // the compound's content seconds are the flat video's seconds: same trimStart / speed / keyframes
      await doSmooth(clipId, { ...clip, type: 'video', mediaId: flat.id, compound: undefined }, flat, job, clip);
    });
    queue = run.catch(() => {});
    return run;
  }
  const src = smoothSource(clip);
  const media = st0.media.find((m) => m.id === src.mediaId);
  if (!media || media.kind !== 'video' || media.missing) {
    st0.setStatus('Falta el vídeo original de este clip');
    return Promise.resolve();
  }
  const job: SmoothJob = { clipId, progress: 0, label: 'En espera…', ctrl: new AbortController(), fast };
  jobs.set(clipId, job);
  beginTask(taskId(clipId), job.label, () => cancelSmooth(clipId));
  emit(job);
  const run = queue.then(() => doSmooth(clipId, clip, media, job));
  queue = run.catch(() => {});
  return run;
}

/**
 * Compound clip → one video of its whole content (pictures, texts, effects and sound inside it), made with the
 * normal exporter at the project size and the fastest frame rate of the videos inside. Added to Medios (generated).
 */
async function flattenCompound(clip: MediaClip, job: SmoothJob): Promise<MediaItem> {
  const st = useEditor.getState();
  const content = clip.compound!;
  const { sourceFps, nearestFps } = await import('./fps');
  const src = await sourceFps(content.clips, st.media).catch(() => null);
  const fps = src ? nearestFps(src) : st.settings.fps || 30;
  job.label = 'Preparando el clip combinado…';
  emit(job);
  const { exportVideo } = await import('./exporter');
  const out = await exportVideo(
    { clips: content.clips, tracks: content.tracks, media: st.media, settings: st.settings },
    { width: st.settings.width, height: st.settings.height, fps, quality: 'very-high' },
    (p) => {
      job.progress = 0.15 * p;
      emit(job);
    },
    job.ctrl.signal,
  );
  if (!(out instanceof Blob)) throw new Error('No se pudo preparar el clip combinado');
  const item = await importFile(new File([out], 'Combinado.mp4', { type: 'video/mp4' }));
  item.generated = true;
  useEditor.getState().addMedia(item);
  return item;
}

async function doSmooth(clipId: string, clip: MediaClip, media: MediaItem, job: SmoothJob, compound?: MediaClip) {
  try {
    if (job.ctrl.signal.aborted) throw aborted();
    const { a, b } = smoothSource(clip, media.duration);
    const factor = modeFactor(clip.speed, job.fast);
    const file = await makeSmooth(media, a, b, factor, job);
    const item = await importFile(file);
    item.generated = true;
    const st = useEditor.getState();
    st.addMedia(item);
    loadWaveform(item).then((w) => w && useEditor.getState().updateMedia(item.id, { waveform: w }));
    loadThumbnails(item).then((t) => t?.length && useEditor.getState().updateMedia(item.id, { thumbnails: t }));
    const cur = find(clipId);
    if (!cur) return;
    if (compound) {
      // the compound clip is replaced by the smooth video; it is kept whole for «Quitar»
      if (cur.type !== 'compound' || Math.abs(cur.trimStart - clip.trimStart) > 1e-3 || Math.abs(cur.duration * cur.speed - clip.duration * clip.speed) > 1e-3) {
        st.setStatus('El clip cambió mientras se hacía la cámara lenta fluida. Vuelve a intentarlo.');
        return;
      }
      const { a: a0 } = smoothSource(clip, media.duration);
      st.checkpoint();
      st.updateClip(
        cur.id,
        {
          type: 'video',
          mediaId: item.id,
          compound: undefined,
          trimStart: 0,
          keyframes: shiftKeys(cur.keyframes, a0),
          smoothFrom: { mediaId: media.id, trimStart: a0, factor, fast: job.fast || undefined },
          compoundFrom: cur,
          stab: undefined,
          reversedFrom: undefined,
        } as Partial<MediaClip>,
        false,
      );
      st.setStatus('Cámara lenta fluida lista');
      return;
    }
    const now = smoothSource(cur, media.duration);
    // the clip was trimmed / moved to another part of the video meanwhile: the new file doesn't cover it
    if (now.mediaId !== media.id || now.a < a - 1e-3 || now.b > b + 1e-3) {
      st.setStatus('El clip cambió mientras se hacía la cámara lenta fluida. Vuelve a intentarlo.');
      return;
    }
    st.checkpoint();
    st.updateClip(
      cur.id,
      {
        mediaId: item.id,
        trimStart: now.a - a,
        keyframes: shiftKeys(cur.keyframes, cur.trimStart - (now.a - a)),
        smoothFrom: { mediaId: media.id, trimStart: a, factor, fast: job.fast || undefined },
        stab: undefined, // the camera motion has to be measured again on the new frames
        reversedFrom: undefined,
      },
      false,
    );
    st.setStatus('Cámara lenta fluida lista');
  } catch (e) {
    if (!job.ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo hacer la cámara lenta fluida');
  } finally {
    jobs.delete(clipId);
    endTask(taskId(clipId));
    emit();
  }
}

/** Back to the original video (the invented frames are dropped). Undoable. */
export function removeSmooth(clipId: string) {
  const st = useEditor.getState();
  const cur = find(clipId);
  const sf = cur?.smoothFrom;
  if (!cur || !sf) return;
  if (cur.compoundFrom) {
    // a smoothed compound clip: back to the compound itself (where it is now, as long as it is now)
    const o = cur.compoundFrom;
    st.checkpoint();
    st.updateClip(
      cur.id,
      { ...o, id: cur.id, start: cur.start, trackId: cur.trackId, duration: cur.duration, speed: cur.speed, smoothFrom: undefined, compoundFrom: undefined, stab: undefined } as Partial<MediaClip>,
      false,
    );
    st.setStatus('Cámara lenta fluida quitada');
    return;
  }
  if (!st.media.some((m) => m.id === sf.mediaId)) return st.setStatus('Falta el vídeo original de este clip');
  st.checkpoint();
  st.updateClip(cur.id, { mediaId: sf.mediaId, trimStart: sf.trimStart + cur.trimStart, keyframes: shiftKeys(cur.keyframes, -sf.trimStart), smoothFrom: undefined, stab: undefined }, false);
  st.setStatus('Cámara lenta fluida quitada');
}

/* ---------------- the model (a few workers) ---------------- */

interface Slot {
  w: Worker;
  busy: number;
}
type InterpResult = { frames?: ImageBitmap[]; cut?: boolean };

function makePool(job: SmoothJob, portrait: boolean) {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const { workers, threads } = interpWorkers(nav.hardwareConcurrency || 2, nav.deviceMemory ?? 4, self.crossOriginIsolated);
  let seq = 0;
  const waiting = new Map<number, { resolve: (r: InterpResult) => void; reject: (e: Error) => void; slot: Slot }>();
  const slots: Slot[] = [];
  const fail = (e: Error) => {
    waiting.forEach((w) => w.reject(e));
    waiting.clear();
  };
  const spawn = () => {
    const slot: Slot = { w: new Worker(new URL('../ai/interp.worker.ts', import.meta.url), { type: 'module' }), busy: 0 };
    slot.w.onmessage = (e: MessageEvent<InterpReply>) => {
      const m = e.data;
      if ('progress' in m) {
        const [loaded, total] = m.progress;
        if (loaded < total) {
          job.label = `Descargando modelo… ${mb(loaded)} / ${mb(total)}`;
          job.progress = total ? (loaded / total) * 0.05 : 0;
          emit(job);
        }
        return;
      }
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      w.slot.busy--;
      if (m.ok) w.resolve({ frames: m.frames, cut: m.cut });
      else w.reject(new Error(m.error || 'No se pudo hacer la cámara lenta fluida'));
    };
    slot.w.onerror = (e) => fail(new Error(e.message || 'No se pudo cargar el modelo de IA'));
    slots.push(slot);
    return slot;
  };
  const call = (slot: Slot, msg: { warmup: true; portrait: boolean } | { a: ImageBitmap; b: ImageBitmap; ts: number[]; maxSide: number }, transfer: Transferable[] = []) => {
    const id = ++seq;
    slot.busy++;
    return new Promise<InterpResult>((resolve, reject) => {
      waiting.set(id, { resolve, reject, slot });
      slot.w.postMessage({ ...msg, id, url: RIFE_URL, threads } satisfies InterpRequest, transfer);
    });
  };
  const abort = () => fail(aborted());
  job.ctrl.signal.addEventListener('abort', abort);
  return {
    size: workers,
    /** downloads the model once (first worker), then loads it in the others from the cache */
    async start() {
      // Android with a GPU: fetch its model for this orientation (13 MB) here, so the ONNX (21.6 MB) isn't needed
      const gpuId = portrait ? 'rife_p' : 'rife_l';
      if (gpuModelMb(gpuId) && !(await gpuModelReady(gpuId))) {
        job.label = `Descargando modelo… (${gpuModelMb(gpuId)} MB)`;
        emit(job);
        await fetchGpuModel(gpuId).catch(() => false);
      }
      job.label = 'Cargando el modelo…';
      emit(job);
      await call(spawn(), { warmup: true, portrait });
      await Promise.all(Array.from({ length: workers - 1 }, () => call(spawn(), { warmup: true, portrait })));
    },
    run(a: ImageBitmap, b: ImageBitmap, ts: number[]) {
      const slot = slots.reduce((x, y) => (y.busy < x.busy ? y : x));
      return call(slot, { a, b, ts, maxSide: INFER_SIDE }, [a, b]);
    },
    close() {
      job.ctrl.signal.removeEventListener('abort', abort);
      slots.forEach((s) => s.w.terminate());
      fail(aborted());
    },
  };
}

/* ---------------- the new file ---------------- */

interface Pending {
  canvas: CanvasImageSource & { width: number; height: number };
  t: number;
  dur: number;
  next?: number;
  nextCanvas?: CanvasImageSource;
  inter?: Promise<InterpResult>;
}

/**
 * Long side of the native model's box (Android GPU): Mayor velocidad / Mejor calidad. The 640 box cost 0.46 s an
 * invented frame on the S22; see docs/agents/native-engine.md for the numbers behind these.
 */
const NATIVE_BOX_FAST = 320;
const NATIVE_BOX = 448;

async function makeSmooth(media: MediaItem, a: number, b: number, factor: number, job: SmoothJob): Promise<File> {
  // Android: the whole job in native code (no frames over the bridge); any failure → the web path below
  const name = `${media.name.replace(/\.[^.]+$/, '')} (cámara lenta fluida).mp4`;
  // videos Leo made itself (flattened compound, an earlier smooth / reversed clip) are copied once to a file first
  const uri = media.sourceUri ?? (gpuModelMb('rife_l') && !media.missing ? await import('./nativeExport').then((m) => m.stageMedia(media)).catch(() => undefined) : undefined);
  if (uri) {
    job.label = 'Cámara lenta fluida…';
    emit(job);
    const f = await smoothNative(uri, a, b, factor, job.fast ? NATIVE_BOX_FAST : NATIVE_BOX, (p) => {
      job.progress = 0.02 + 0.96 * p;
      emit(job);
    }, job.ctrl.signal);
    if (f) return new File([f], name, { type: 'video/mp4' });
    job.progress = 0;
  }
  const input = openInput(media.file);
  const vtrack = await input.getPrimaryVideoTrack();
  if (!vtrack) throw new Error('El archivo no tiene vídeo');
  const atrack = media.hasAudio ? await input.getPrimaryAudioTrack() : null;
  const W = vtrack.displayWidth;
  const H = vtrack.displayHeight;
  const stats = await vtrack.computePacketStats(120).catch(() => null);
  const fps = Math.min(120, Math.max(1, Math.round(stats?.averagePacketRate ?? 30)));
  const quality = QUALITY_HIGH;
  const vcodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, quality });
  if (!vcodec) throw new Error('Este equipo no puede codificar vídeo de este tamaño');
  const acodec = atrack ? await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000, quality }) : null;

  const pool = makePool(job, H > W);
  try {
    await pool.start();
    if (job.ctrl.signal.aborted) throw aborted();

    const canvas = newCanvas(W, H);
    const ctx = canvas.getContext('2d', { alpha: false })!;
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const vsrc = new CanvasSource(canvas, { codec: vcodec, quality });
    // no `frameRate`: mediabunny would snap every timestamp to it, and phone footage (variable rate) would then get
    // two frames at the same moment. The real timestamps are kept instead.
    output.addVideoTrack(vsrc);
    const asrc = acodec ? new AudioBufferSource({ codec: acodec, quality }) : null;
    if (asrc) output.addAudioTrack(asrc);
    await output.start();

    const span = b - a;
    const phases = inbetweens(0, 1, factor).map((f) => f.phase);
    let lastT = -1;
    const put = async (img: CanvasImageSource, t: number, d: number) => {
      if (t <= lastT) return; // never two frames at the same moment
      ctx.drawImage(img, 0, 0, W, H);
      await vsrc.add(t, Math.max(d, 1e-4));
      lastT = t;
    };
    const write = async (p: Pending) => {
      const gap = (p.next ?? p.t + p.dur) - p.t;
      const r = p.inter ? await p.inter : null;
      if (job.ctrl.signal.aborted) throw aborted();
      if (!r) return put(p.canvas, p.t, gap);
      const frames = inbetweens(p.t, p.next!, factor);
      await put(p.canvas, p.t, gap / factor);
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        // a cut between two shots: repeat the real frames instead of morphing one into the other
        const img = r.cut ? (f.phase < 0.5 ? p.canvas : p.nextCanvas!) : r.frames![i];
        await put(img, f.t, f.duration);
      }
      r.frames?.forEach((f) => f.close());
      job.progress = 0.05 + 0.9 * Math.min(1, p.t / span);
      job.label = 'Cámara lenta fluida…'; // the loader shows the percentage
      emit(job);
    };

    const inFlight: Pending[] = [];
    const maxInFlight = pool.size * 2;
    const sink = new CanvasSink(vtrack, { poolSize: 0 });
    let prev: Pending | null = null;
    job.label = 'Cámara lenta fluida…';
    emit(job);
    for await (const wc of sink.canvases(a, b)) {
      if (job.ctrl.signal.aborted) throw aborted();
      const cur: Pending = { canvas: wc.canvas as Pending['canvas'], t: Math.max(0, wc.timestamp - a), dur: wc.duration };
      if (prev) {
        if (cur.t <= prev.t) continue; // duplicate timestamp
        prev.next = cur.t;
        prev.nextCanvas = cur.canvas;
        if (factor > 1 && cur.t - prev.t <= MAX_GAP) {
          const [ia, ib] = await Promise.all([createImageBitmap(prev.canvas), createImageBitmap(cur.canvas)]);
          prev.inter = pool.run(ia, ib, phases);
          prev.inter.catch(() => {}); // handled when written
        }
        inFlight.push(prev);
      }
      prev = cur;
      while (inFlight.length > maxInFlight) await write(inFlight.shift()!);
    }
    if (prev) {
      prev.dur = Math.max(1 / fps, Math.min(prev.dur || 1 / fps, span - prev.t));
      inFlight.push(prev);
    }
    while (inFlight.length) await write(inFlight.shift()!);

    // sound: the same piece of the original, unchanged (48 kHz stereo, what the encoder wants)
    if (asrc && atrack) {
      job.label = 'Copiando el sonido…';
      emit(job);
      await asrc.add(await audioPiece(atrack, a, b));
    }
    job.label = 'Guardando…';
    job.progress = 0.97;
    emit(job);
    await output.finalize();
    return new File([output.target.buffer!], name, { type: 'video/mp4' });
  } finally {
    pool.close();
  }
}

/** Seconds `a`…`b` of an audio track, exactly, as one 48 kHz stereo buffer. */
async function audioPiece(atrack: ConstructorParameters<typeof AudioBufferSink>[0], a: number, b: number): Promise<AudioBuffer> {
  const chunks: { buffer: AudioBuffer; timestamp: number }[] = [];
  for await (const c of new AudioBufferSink(atrack).buffers(a, b)) chunks.push({ buffer: c.buffer, timestamp: c.timestamp });
  const sr = chunks[0]?.buffer.sampleRate ?? 48000;
  const chs = Math.max(1, chunks[0]?.buffer.numberOfChannels ?? 2);
  const len = Math.max(1, Math.round((b - a) * sr));
  const piece = new AudioBuffer({ length: len, numberOfChannels: chs, sampleRate: sr });
  for (const { buffer, timestamp } of chunks) {
    const at = Math.round((timestamp - a) * sr); // where this chunk goes in the piece (negative: starts before `a`)
    for (let ch = 0; ch < chs; ch++) {
      let data = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1));
      let to = at;
      if (to < 0) {
        data = data.subarray(-to);
        to = 0;
      }
      if (to >= len) continue;
      piece.getChannelData(ch).set(data.subarray(0, len - to), to);
    }
  }
  const off = new OfflineAudioContext(2, Math.max(1, Math.ceil((len * 48000) / sr)), 48000);
  const node = off.createBufferSource();
  node.buffer = piece;
  node.connect(off.destination);
  node.start();
  return off.startRendering();
}

/**
 * Measuring hook (docs/agents/native-engine.md, "Cámara lenta fluida, all native"): `await window.__orionSmoothBench(
 * {path, a, b, factor, web})` in the Android app over CDP. `path` = a video in the app's external files folder
 * (adb push it to /sdcard/Android/data/app.orion.editor/files/). Makes seconds a…b with the native job, and with
 * `web: true` also with the web path, and writes smooth-native.mp4 / smooth-web.mp4 next to it (adb pull, compare).
 */
export async function runSmoothBench(o: { path: string; a: number; b: number; factor: number; web?: boolean }) {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const { Capacitor } = await import('@capacitor/core');
  const { uri } = await Filesystem.getUri({ path: o.path, directory: Directory.External });
  const file = new File([await (await fetch(Capacitor.convertFileSrc(uri))).blob()], o.path, { type: 'video/mp4' });
  const media = { id: 'bench', kind: 'video', name: o.path, file, hasAudio: true, duration: 0 } as unknown as MediaItem;
  const save = async (f: File, name: string) => {
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    await Filesystem.writeFile({ path: name, data: btoa(bin), directory: Directory.External });
  };
  // shown in the app like a real job (card with progress + cancel), so the maintainer sees what's going on
  const job = (): SmoothJob => {
    const j: SmoothJob = { clipId: 'bench', progress: 0, label: 'Prueba: cámara lenta fluida…', ctrl: new AbortController(), fast: false };
    jobs.set('bench', j);
    beginTask(taskId('bench'), j.label, () => cancelSmooth('bench'));
    return j;
  };
  const done = () => (jobs.delete('bench'), endTask(taskId('bench')));
  const out: Record<string, number> = {};
  let t0 = performance.now();
  const nat = await makeSmooth({ ...media, sourceUri: uri }, o.a, o.b, o.factor, job());
  done();
  out.nativeMs = performance.now() - t0;
  await save(nat, 'smooth-native.mp4');
  if (o.web) {
    t0 = performance.now();
    const web = await makeSmooth(media, o.a, o.b, o.factor, job());
    done();
    out.webMs = performance.now() - t0;
    await save(web, 'smooth-web.mp4');
  }
  return out;
}
