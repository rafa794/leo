import { create } from 'zustand';
import { getRootTimeline, useEditor } from '../store/editor';
import { renderFrames, type ExportJob } from './exporter';
import { srcTime, valueAt } from './keyframes';
import { beginTask, endTask, updateTask } from './busy';
import type { Clip, Key, KeyClip, KeyTracks, MediaClip, TextClip, TrackInfo } from '../types';
import { detect, ensureDetector, fuse, type Detection } from '../ai/detector';
import { nativeTrack } from './nativeCv';
import { isMediaClip } from '../types';

/**
 * "Seguimiento": a text or a sticker follows an object of the video.
 *
 * 1. You draw a box around the object on the viewer (at the playhead).
 * 2. The picture you see (everything below the text / sticker) is drawn small, frame by frame, over the clip's time
 *    (exporter.renderFrames) — so crops, zooms and keyframes of the video are already in it.
 * 3. A worker follows the object (ai/tracking.ts, OpenCV median flow, in the OpenCV worker) forwards and backwards from that frame.
 * 4. The path becomes position keyframes (and size ones, if asked), thinned out so the timeline doesn't fill with
 *    diamonds. They are normal keyframes: you can move or change them afterwards.
 * Runs in the background (bottom-right card, can be cancelled); an export started meanwhile waits for it.
 */

export type Box = { x: number; y: number; w: number; h: number };

/** The box being drawn on the viewer (canvas fractions, centre + size), while "Seguimiento" is open. */
export const useTrackBox = create<{ clipId: string | null; box: Box | null; scale: boolean; ai: boolean }>(() => ({ clipId: null, box: null, scale: false, ai: true }));
export const useTrackJobs = create<{ jobs: Record<string, number> }>(() => ({ jobs: {} }));

const setJob = (id: string, p: number | null) =>
  useTrackJobs.setState((s) => {
    const jobs = { ...s.jobs };
    if (p === null) delete jobs[id];
    else jobs[id] = p;
    return { jobs };
  });

/** Where a clip that can follow is drawn, as canvas fractions. */
function posOf(c: KeyClip, t: number) {
  if (c.type === 'text') return { x: valueAt(c, 'style.x', t), y: valueAt(c, 'style.y', t), s: valueAt(c, 'style.scale', t) };
  return { x: valueAt(c, 'transform.x', t) + 0.5, y: valueAt(c, 'transform.y', t) + 0.5, s: valueAt(c, 'transform.scale', t) };
}
const paths = (c: KeyClip) => (c.type === 'text' ? { x: 'style.x', y: 'style.y', s: 'style.scale' } : { x: 'transform.x', y: 'transform.y', s: 'transform.scale' });

/** Can this clip follow something? Texts, and pictures / stickers that sit above the main video. */
export const canTrack = (c: Clip | undefined): c is KeyClip => !!c && (c.type === 'text' || (isMediaClip(c) && c.type === 'image' && c.trackId !== 'main'));

/** Keeps the points needed so the path stays within `tol` (Ramer–Douglas–Peucker), plus one every `maxGap` s. */
function simplify(t: number[], x: number[], y: number[], tol: number, maxGap: number): number[] {
  const keep = new Set<number>([0, t.length - 1]);
  const rdp = (a: number, b: number) => {
    let best = -1;
    let dist = tol;
    for (let i = a + 1; i < b; i++) {
      const u = (t[i] - t[a]) / (t[b] - t[a] || 1);
      const d = Math.hypot(x[i] - (x[a] + (x[b] - x[a]) * u), y[i] - (y[a] + (y[b] - y[a]) * u));
      if (d > dist) {
        dist = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep.add(best);
      rdp(a, best);
      rdp(best, b);
    }
  };
  rdp(0, t.length - 1);
  const out = [...keep].sort((a, b) => a - b);
  // no long stretches without a key (a slow drift would otherwise be cut across)
  const full: number[] = [];
  for (let k = 0; k < out.length; k++) {
    if (k) for (let g = t[out[k - 1]] + maxGap; g < t[out[k]] - maxGap / 2; g += maxGap) full.push(t.findIndex((v) => v >= g));
    full.push(out[k]);
  }
  return [...new Set(full)].filter((i) => i >= 0).sort((a, b) => a - b);
}

let worker: Worker | null = null;
let nextId = 1;
const running = new Map<string, { id: number; abort: AbortController }>();

export function cancelTracking(clipId: string) {
  const r = running.get(clipId);
  if (!r) return;
  r.abort.abort();
  worker?.postMessage({ type: 'cancel', id: r.id });
}

/** The page's way (computers, web): frames drawn by renderFrames, followed by the OpenCV worker. Same result as nativeTrack. */
async function webTrack(job: ExportJob, q: { w: number; h: number; fps: number; from: number; to: number; at: number; box: number[]; scale: boolean; every?: number }, onProgress: (p: number) => void, id: number, signal: AbortSignal) {
  const { w, h } = q;
  // AI: people / objects found in the frames keep the box on the one you chose (it may not be available offline)
  const detector = q.every ? await ensureDetector().catch(() => null) : null;
  const dets: (Detection[] | undefined)[] = [];
  // 1. the frames, small and grey
  const frames: ArrayBuffer[] = [];
  const times: number[] = [];
  await renderFrames(
    job,
    { width: w, height: h, fps: q.fps, from: q.from, to: q.to },
    (canvas, t, i, total) => {
      const px = canvas.getContext('2d')!.getImageData(0, 0, w, h).data;
      const g = new Uint8Array(w * h);
      for (let k = 0, j = 0; k < g.length; k++, j += 4) g[k] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
      frames.push(g.buffer);
      times.push(t);
      if (detector && i % q.every! === 0) {
        try {
          dets[i] = detect(detector, canvas);
        } catch {
          /* this frame without */
        }
      }
      onProgress((0.5 * (i + 1)) / total);
    },
    signal,
  );
  if (!frames.length) return null;
  const anchor = Math.max(0, Math.min(frames.length - 1, Math.round((q.at - q.from) * q.fps)));
  // 2. follow it
  worker ??= new Worker(new URL('../ai/stabilize.worker.ts', import.meta.url), { type: 'module' }); // the OpenCV worker
  const boxes = await new Promise<Float32Array>((resolve, reject) => {
    const onMsg = (e: MessageEvent) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') return onProgress(0.5 + m.p * 0.5);
      worker!.removeEventListener('message', onMsg);
      if (m.type === 'done') resolve(m.boxes);
      else reject(new Error(m.error));
    };
    worker!.addEventListener('message', onMsg);
    signal.addEventListener('abort', () => reject(new DOMException('Cancelado', 'AbortError')));
    worker!.postMessage({ type: 'track', id, frames, w, h, anchor, box: q.box, scale: q.scale }, frames);
  });
  return { times, anchor, boxes, dets: detector ? dets : null };
}

/** Follow the object in `box` (canvas fractions, at timeline second `at`) with clip `clipId`. */
export async function trackObject(clipId: string, box: Box, at: number, followScale: boolean, useAI = true): Promise<void> {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId);
  if (!canTrack(clip) || running.has(clipId)) return;
  const root = getRootTimeline();
  const { width: PW, height: PH, fps: pfps } = st.settings;
  // what's under it: the timeline without texts and without this clip (other stickers could hide the object)
  const job: ExportJob = {
    clips: root.clips.filter((c) => c.type !== 'text' && c.id !== clipId && !(isMediaClip(c) && c.type === 'image' && c.trackId !== 'main' && c.start < clip.start + clip.duration && c.start + c.duration > clip.start)),
    tracks: root.tracks,
    media: st.media,
    settings: st.settings,
  };
  const from = clip.start;
  const to = clip.start + clip.duration;
  const long = to - from > 20;
  const fps = Math.min(long ? 15 : 30, pfps || 30);
  const w = long ? 256 : 320;
  const h = Math.max(16, Math.round((w * PH) / PW / 2) * 2);
  const abort = new AbortController();
  const id = nextId++;
  running.set(clipId, { id, abort });
  const taskId = `track-${clipId}`;
  beginTask(taskId, 'Siguiendo un objeto', () => cancelTracking(clipId), false, true);
  setJob(clipId, 0);
  try {
    const every = long ? 2 : 3; // detection on every few frames (in between, the corrections are blended)
    const show = (p: number) => {
      setJob(clipId, p);
      updateTask(taskId, { progress: p });
    };
    const start = [box.x * w, box.y * h, box.w * w, box.h * h];
    // Android: one native job (lib/nativeCv.ts); null → here
    const nat = await nativeTrack(job, { w, h, fps, from, to, at, box: start, scale: followScale, every: useAI ? every : undefined }, show, abort.signal);
    const r = nat ?? (await webTrack(job, { w, h, fps, from, to, at, box: start, scale: followScale, every: useAI ? every : undefined }, show, id, abort.signal));
    if (!r) return;
    const { times, anchor, dets } = r;
    let boxes = r.boxes;
    // the AI keeps it on the person / thing you chose (the point tracker alone drifts when they turn around)
    const fused = dets ? fuse(boxes, dets, anchor, followScale) : null;
    if (fused) boxes = fused;
    // 3. the path → keyframes (keeping where the clip sits relative to the object when the box was drawn)
    const cur = useEditor.getState().clips.find((c) => c.id === clipId);
    if (!canTrack(cur)) return;
    const p0 = posOf(cur, at);
    const off = { x: p0.x - box.x, y: p0.y - box.y };
    const n = times.length;
    const xs: number[] = [];
    const ys: number[] = [];
    const ss: number[] = [];
    const bw0 = boxes[anchor * 5 + 2] || 1;
    for (let i = 0; i < n; i++) {
      const k = followScale ? boxes[i * 5 + 2] / bw0 : 1;
      xs.push(boxes[i * 5] / w + off.x * k);
      ys.push(boxes[i * 5 + 1] / h + off.y * k);
      ss.push(p0.s * k);
    }
    const keep = simplify(times, xs, ys, 0.0025, 0.5);
    const P = paths(cur);
    const tx = (v: number) => (cur.type === 'text' ? v : v - 0.5);
    const mk = (vals: number[], f: (v: number) => number = (v) => v): Key[] => keep.map((i) => ({ t: srcTime(cur, times[i] + 1e-4), v: f(vals[i]) }));
    const kfs: KeyTracks = { ...(cur.keyframes ?? {}), [P.x]: mk(xs, tx), [P.y]: mk(ys, tx) };
    if (followScale) kfs[P.s] = mk(ss);
    else delete kfs[P.s];
    const info: TrackInfo = { at, box, scale: followScale };
    useEditor.getState().updateClip(clipId, { keyframes: kfs, track: info } as Partial<TextClip | MediaClip>);
    useEditor.getState().setStatus('Seguimiento listo: ahora va pegado al objeto');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if ((e as DOMException)?.name !== 'AbortError' && msg !== 'cancelled') useEditor.getState().setStatus(`No se pudo seguir el objeto: ${msg}`);
  } finally {
    running.delete(clipId);
    setJob(clipId, null);
    endTask(taskId);
  }
}

/** Stop following: the position / size keyframes made by the tracker go, the clip stays where it is now. */
export function clearTracking(clipId: string) {
  const st = useEditor.getState();
  const c = st.clips.find((x) => x.id === clipId);
  if (!canTrack(c)) return;
  const P = paths(c);
  const p = posOf(c, Math.min(c.start + c.duration - 1e-3, Math.max(c.start, st.time)));
  const kfs = { ...(c.keyframes ?? {}) };
  delete kfs[P.x];
  delete kfs[P.y];
  if (c.track?.scale) delete kfs[P.s];
  if (c.type === 'text') st.updateClip(clipId, { keyframes: Object.keys(kfs).length ? kfs : undefined, track: undefined, style: { ...c.style, x: p.x, y: p.y } });
  else st.updateClip(clipId, { keyframes: Object.keys(kfs).length ? kfs : undefined, track: undefined, transform: { ...c.transform, x: p.x - 0.5, y: p.y - 0.5 } } as Partial<MediaClip>);
}
