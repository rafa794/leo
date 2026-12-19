import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { srcTime } from './keyframes';
import { beginTask, endTask, updateTask } from './busy';
import { followCamera, pickSubject, thinKeys, type Subject } from './reframeMath';
import type { Clip, KeyTracks, MediaClip } from '../types';
import { nativeTrack } from './nativeCv';
import type { Box } from './tracker';

/**
 * «Seguimiento de cámara»: the camera follows a subject (a face, a person, or a box drawn by hand) by writing the
 * clip's scale + position keyframes, so it stays framed. Like CapCut's camera tracking, all on the device:
 * - Cara: MediaPipe Face Detector (BlazeFace, CPU) a few times a second.
 * - Cuerpo: the object detector of «Seguimiento» (people), a few times a second.
 * - Recuadro: the OpenCV point tracker of «Seguimiento» (in its worker) from a box drawn on a frame.
 * The path is smoothed (reframeMath.followCamera) and thinned into normal keyframes you can edit afterwards.
 * Background job (card with progress + cancel).
 */

export type FollowMode = 'face' | 'body' | 'box';
export type FollowOptions = { mode: FollowMode; zoom: number; smooth: number; keepSize: boolean; box?: Box; boxAt?: number };

export const useFollowJobs = create<{ jobs: Record<string, number> }>(() => ({ jobs: {} }));
const setJob = (id: string, p: number | null) =>
  useFollowJobs.setState((s) => {
    const jobs = { ...s.jobs };
    if (p === null) delete jobs[id];
    else jobs[id] = p;
    return { jobs };
  });

const running = new Map<string, AbortController>();
export const cancelFollow = (clipId: string) => running.get(clipId)?.abort();

/** The clip alone, untransformed, at its own picture size (what the detectors look at). */
export function soloJob(c: MediaClip) {
  const st = useEditor.getState();
  const md = st.media.find((m) => m.id === c.mediaId);
  const mw = md?.width || 16;
  const mh = md?.height || 9;
  return {
    mw,
    mh,
    job: {
      clips: [{ ...c, start: 0, trackId: 'main', transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: undefined, crop: undefined } as Clip],
      tracks: [{ id: 'main', kind: 'video' as const, muted: false, hidden: false }],
      media: st.media,
      settings: { ...st.settings, width: mw, height: mh, frame: undefined, frameShape: undefined, bgStyle: 'color' as const },
    },
  };
}

/** One frame of the clip alone (seconds from its start), `w` pixels wide: for drawing the box. */
export async function clipFrame(c: MediaClip, t: number, w = 480): Promise<HTMLCanvasElement | null> {
  const { renderFrames } = await import('./exporter');
  const { mw, mh, job } = soloJob(c);
  const h = Math.max(16, Math.round((w * mh) / mw / 2) * 2);
  let out: HTMLCanvasElement | null = null;
  const at = Math.max(0, Math.min(c.duration - 0.05, t));
  await renderFrames(job, { width: w, height: h, fps: 30, from: at, to: at + 0.02 }, (canvas) => {
    if (out) return;
    out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    out.getContext('2d')!.drawImage(canvas, 0, 0);
  });
  return out;
}

let worker: Worker | null = null;
let nextId = 1;

export async function followSubject(clipId: string, o: FollowOptions): Promise<void> {
  const st = useEditor.getState();
  const c = st.clips.find((x) => x.id === clipId) as MediaClip | undefined;
  if (!c || (c.type !== 'video' && c.type !== 'image') || running.has(clipId)) return;
  if (o.mode === 'box' && !o.box) throw new Error('Dibuja primero un recuadro sobre lo que quieres seguir');
  const { renderFrames } = await import('./exporter');
  const { mw, mh, job } = soloJob(c);
  const abort = new AbortController();
  running.set(clipId, abort);
  const taskId = `follow-${clipId}`;
  beginTask(taskId, 'Seguimiento de cámara', () => cancelFollow(clipId), false, true);
  setJob(clipId, 0);
  const prog = (p: number) => {
    setJob(clipId, p);
    updateTask(taskId, { progress: p });
  };
  try {
    const long = c.duration > 20;
    const box = o.mode === 'box';
    const fps = c.type === 'image' ? 1 : box ? (long ? 10 : 15) : long ? 4 : 6;
    const w = o.mode === 'face' ? 480 : 320;
    const h = Math.max(16, Math.round((w * mh) / mw / 2) * 2);
    // (the web detector only when the native job can't run: loading it costs seconds)
    let det: unknown = null;
    const { detect, detectFaceBoxes } = await import('../ai/detector');
    const times: number[] = [];
    const pts: Subject[] = [];
    const frames: ArrayBuffer[] = [];
    let prev: Subject = null;
    // Android, a gallery video, Cara / Cuerpo: one native job (decode + detector on the GPU, only boxes come back;
    // lib/nativeVision.ts); same frames as renderFrames below (frame f at f / fps of the clip, its source time)
    const md = st.media.find((m) => m.id === c.mediaId);
    let nativeDone = false;
    if (!box && c.type === 'video' && md?.sourceUri) {
      const n = Math.max(1, Math.round(c.duration * fps));
      const clipT = Array.from({ length: n }, (_, f) => f / fps);
      const srcT = clipT.map((t) => Math.max(0, Math.min(md.duration - 0.001, c.trimStart + t * c.speed)));
      const { nativeDetections } = await import('./nativeVision');
      const { MODEL_URL, FACE_URL } = await import('../ai/detector');
      const dets = await nativeDetections(
        { uri: md.sourceUri, srcTimes: srcT, width: w, height: h, kind: o.mode === 'face' ? 'faces' : 'objects', modelUrl: o.mode === 'face' ? FACE_URL : MODEL_URL },
        (p) => prog(0.95 * p),
        abort.signal,
      );
      if (dets) {
        for (let i = 0; i < n; i++) {
          times.push(clipT[i]);
          const ds = o.mode === 'face' ? dets[i] : dets[i].filter((d) => d.cat === 'person');
          const found = ds.map((d) => ({ x: d.cx / w, y: (o.mode === 'body' ? d.cy - d.h * 0.2 : d.cy) / h, size: d.h / h, score: d.score }));
          const p = pickSubject(found, prev);
          if (p) prev = p;
          pts.push(p);
        }
        nativeDone = true;
      }
    }
    // Recuadro, Android: one native job too (lib/nativeCv.ts)
    const b = o.box!;
    const start = box ? [b.x * w, b.y * h, b.w * w, b.h * h] : [];
    const tracked = box && c.type === 'video' ? await nativeTrack(job, { w, h, fps, from: 0, to: c.duration, at: o.boxAt ?? 0, box: start, scale: o.keepSize }, (p) => prog(0.95 * p), abort.signal) : null;
    if (tracked) times.push(...tracked.times);
    if (!nativeDone && !box) det = o.mode === 'face' ? await import('../ai/detector').then((m) => m.ensureFaceDetector()) : await import('../ai/detector').then((m) => m.ensureDetector());
    if (!nativeDone && !tracked) await renderFrames(
      job,
      { width: w, height: h, fps, from: 0, to: c.type === 'image' ? 0.5 : c.duration },
      (canvas, t, i, total) => {
        times.push(t);
        if (box) {
          const px = canvas.getContext('2d')!.getImageData(0, 0, w, h).data;
          const g = new Uint8Array(w * h);
          for (let k = 0, j = 0; k < g.length; k++, j += 4) g[k] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
          frames.push(g.buffer);
        } else {
          let found: { x: number; y: number; size: number; score: number }[] = [];
          try {
            const ds = o.mode === 'face' ? detectFaceBoxes(det as never, canvas) : detect(det as never, canvas).filter((d) => d.cat === 'person');
            found = ds.map((d) => ({ x: d.cx / w, y: (o.mode === 'body' ? d.cy - d.h * 0.2 : d.cy) / h, size: d.h / h, score: d.score }));
          } catch {
            /* this frame without */
          }
          const p = pickSubject(found, prev);
          if (p) prev = p;
          pts.push(p);
        }
        prog((box ? 0.5 : 0.95) * ((i + 1) / total));
      },
      abort.signal,
    );
    if (abort.signal.aborted || !times.length) return;
    if (box) {
      const anchor = Math.max(0, Math.min(times.length - 1, Math.round((o.boxAt ?? 0) * fps)));
      const id = nextId++;
      if (!tracked) worker ??= new Worker(new URL('../ai/stabilize.worker.ts', import.meta.url), { type: 'module' });
      const boxes = tracked?.boxes ?? await new Promise<Float32Array>((resolve, reject) => {
        const onMsg = (e: MessageEvent) => {
          const m = e.data;
          if (m.id !== id) return;
          if (m.type === 'progress') return prog(0.5 + m.p * 0.45);
          worker!.removeEventListener('message', onMsg);
          if (m.type === 'done') resolve(m.boxes);
          else reject(new Error(m.error));
        };
        worker!.addEventListener('message', onMsg);
        abort.signal.addEventListener('abort', () => {
          worker?.postMessage({ type: 'cancel', id });
          reject(new DOMException('Cancelado', 'AbortError'));
        });
        worker!.postMessage({ type: 'track', id, frames, w, h, anchor, box: start, scale: o.keepSize }, frames);
      });
      for (let i = 0; i < times.length; i++) pts.push(boxes[i * 5 + 4] > 0 || i === anchor ? { x: boxes[i * 5] / w, y: boxes[i * 5 + 1] / h, size: Math.max(0.02, boxes[i * 5 + 3] / h) } : null);
    }
    if (!pts.some(Boolean)) throw new Error(o.mode === 'face' ? 'No se ha encontrado ninguna cara' : 'No se ha encontrado a nadie');
    const { width: W, height: H } = useEditor.getState().settings;
    const path = followCamera(pts, { mw, mh, W, H, zoom: o.zoom, smooth: o.smooth, keepSize: o.keepSize });
    const cur = useEditor.getState().clips.find((x) => x.id === clipId) as MediaClip | undefined;
    if (!cur) return;
    const keyT = times.map((t) => srcTime(cur, cur.start + t + 1e-4));
    const kx = thinKeys(keyT, path.x, 0.006, 1);
    const ky = thinKeys(keyT, path.y, 0.006, 1);
    const ks = thinKeys(keyT, path.s, 0.01, 1.5);
    const kfs: KeyTracks = { ...(cur.keyframes ?? {}) };
    delete kfs['transform.x'];
    delete kfs['transform.y'];
    delete kfs['transform.scale'];
    if (kx.length > 1) kfs['transform.x'] = kx;
    if (ky.length > 1) kfs['transform.y'] = ky;
    if (ks.length > 1 && o.keepSize) kfs['transform.scale'] = ks;
    useEditor.getState().updateClip(clipId, {
      transform: { ...cur.transform, x: kx[0]?.v ?? 0, y: ky[0]?.v ?? 0, scale: ks[0]?.v ?? path.s[0] },
      keyframes: Object.keys(kfs).length ? kfs : undefined,
    });
    useEditor.getState().setStatus('Seguimiento de cámara listo: la cámara sigue al sujeto');
  } catch (e) {
    if ((e as DOMException)?.name === 'AbortError' || abort.signal.aborted) return;
    throw e;
  } finally {
    running.delete(clipId);
    setJob(clipId, null);
    endTask(taskId);
  }
}

/** Back to the clip as it was framed by default: no camera keyframes, fitted, centred. */
export function clearFollow(clipId: string) {
  const st = useEditor.getState();
  const c = st.clips.find((x) => x.id === clipId) as MediaClip | undefined;
  if (!c) return;
  const kfs = { ...(c.keyframes ?? {}) };
  delete kfs['transform.x'];
  delete kfs['transform.y'];
  delete kfs['transform.scale'];
  st.updateClip(clipId, { transform: { ...c.transform, x: 0, y: 0, scale: 1 }, keyframes: Object.keys(kfs).length ? kfs : undefined });
}
