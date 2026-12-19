/**
 * «Iluminación» of video clips (like CapCut's Relight: Facial / Ambiente / Creativo), with the maths of the photo
 * Retrato «Luz de cara»:
 * 1. analyzeRelight(): a background job (busy card with progress + cancel) decodes ~6 frames per second of the clip at
 *    a small size and finds the faces with the on-device MediaPipe landmarker; lib/faceTrack.ts links and smooths them.
 *    It waits while the user plays / scrubs (whenFree), so phones may analyse slowly but playback stays smooth.
 * 2. relightFrame() (lib/render.ts, preview AND export): the faces at that moment are interpolated from the track and
 *    the light drawn in one small WebGL pass (lib/relightGL.ts). No GPU power needed: one texture, one draw.
 */
import { CanvasSink } from 'mediabunny';
import { useEditor } from '../store/editor';
import type { MediaClip, Relight, RelightPreset } from '../types';
import { syncTasks } from './busy';
import { whenFree } from './foreground';
import { faceFrame, faceFromNormalized } from './faceMesh';
import { buildTrack, facesAt, type FaceShape } from './faceTrack';
import { openInput } from './media';
import { relightGL, type LightRig } from './relightGL';

export const RELIGHT_DEFAULT: Relight = { on: true, preset: 'facial', strength: 70, angle: -35 };
export const RELIGHT_PRESETS: { id: RelightPreset; label: string; hint: string; angle: number }[] = [
  { id: 'facial', label: 'Facial', hint: 'Luz de estudio suave en la cara, el resto un poco más oscuro', angle: -35 },
  { id: 'ambiente', label: 'Ambiente', hint: 'Luz cálida de atardecer en la cara y un tono cálido en toda la escena', angle: -60 },
  { id: 'creativo', label: 'Creativo', hint: 'Dos luces de color (rosa y azul) a los lados, como un neón', angle: -80 },
];

/** Analysis: frames per second looked at, and their width (the detector works on small crops anyway). */
const SAMPLE_FPS = 6;
const WIDTH = 480;

/** A light direction (unit vector in the face's axes: right, down, towards us) from the angle round the face. */
const dir = (deg: number, side: number, front: number): [number, number, number] => {
  const a = (deg * Math.PI) / 180;
  const v = [Math.sin(a) * side, -Math.cos(a) * side, front];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const mul = (c: [number, number, number], k: number): [number, number, number] => [c[0] * k, c[1] * k, c[2] * k];

/** The lights of a preset at a strength (0…1). */
export function relightRig(r: Relight): LightRig {
  const s = Math.max(0, Math.min(1, r.strength / 100));
  const none: [number, number, number] = [0, 0, 0];
  switch (r.preset) {
    case 'ambiente':
      return { l1: dir(r.angle, 0.6, 0.8), c1: mul([1, 0.8, 0.58], 0.45 * s), l2: dir(r.angle + 180, 0.7, 0.5), c2: mul([0.55, 0.7, 1], 0.12 * s), spec: 0.08 * s, dark: 0.06 * s, tint: [1, 0.84, 0.66], tintAmt: 0.28 * s };
    case 'creativo':
      return { l1: dir(r.angle, 0.9, 0.45), c1: mul([1, 0.3, 0.75], 0.75 * s), l2: dir(r.angle + 180, 0.9, 0.45), c2: mul([0.25, 0.8, 1], 0.7 * s), spec: 0.15 * s, dark: 0.35 * s, tint: [0.7, 0.62, 1], tintAmt: 0.18 * s };
    default:
      return { l1: dir(r.angle, 0.55, 0.85), c1: mul([1, 0.97, 0.92], 0.6 * s), l2: none, c2: none, spec: 0.25 * s, dark: 0.2 * s, tint: [1, 1, 1], tintAmt: 0 };
  }
}

/**
 * The clip's picture with the light, at about the size it is shown (never above the source), or null (no light).
 * `srcT` = source time of the frame.
 */
export function relightFrame(clip: MediaClip, img: CanvasImageSource, sw: number, sh: number, shownScale: number, srcT: number): HTMLCanvasElement | null {
  const r = clip.relight;
  if (!r?.on || !r.data || r.strength <= 0) return null;
  const k = Math.min(1, shownScale * 1.25);
  const w = Math.max(2, Math.round(sw * k)), h = Math.max(2, Math.round(sh * k));
  return relightGL(img as TexImageSource, w, h, facesAt(r.data, srcT), relightRig(r));
}

/* ---------------- analysis jobs ---------------- */

interface Job {
  clipId: string;
  progress: number;
  cancelled: boolean;
  error?: string;
}
const jobs = new Map<string, Job>();
const listeners = new Set<() => void>();
const emit = () => {
  listeners.forEach((f) => f());
  syncTasks('relight', 'Buscando caras para la iluminación', [...jobs.values()].filter((j) => !j.error).map((j) => ({ id: j.clipId, progress: j.progress, cancel: () => cancelRelight(j.clipId) })), true);
};
export const onRelightJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const relightJob = (clipId: string) => jobs.get(clipId);

export function cancelRelight(clipId: string) {
  const j = jobs.get(clipId);
  if (!j) return;
  j.cancelled = true;
  jobs.delete(clipId);
  emit();
}

/** Finds the faces of a clip's visible part (plus a little margin) and stores the smoothed track on it. */
export async function analyzeRelight(clipId: string) {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && st.media.find((m) => m.id === clip.mediaId);
  if (!clip || clip.type !== 'video' || !media || media.missing || jobs.has(clipId)) return;
  const from = Math.max(0, clip.trimStart - 0.5);
  const to = Math.min(media.duration, clip.trimStart + clip.duration * clip.speed + 0.5);
  const job: Job = { clipId, progress: 0, cancelled: false };
  jobs.set(clipId, job);
  emit();
  try {
    const W = WIDTH;
    const dt = 1 / SAMPLE_FPS;
    const n = Math.max(2, Math.floor((to - from) / dt) + 1);
    const times = Array.from({ length: n }, (_, k) => Math.min(to, from + k * dt));
    // the same ellipse as the photo «Luz de cara» (portraitLight.ts), in units of the frame width
    const shapesOf = (lms: { x: number; y: number }[][], H: number): FaceShape[] =>
      lms.map((l) => {
        const fr = faceFrame(faceFromNormalized(l as Parameters<typeof faceFromNormalized>[0], W, H));
        return [fr.center.x / W, (fr.center.y + fr.down.y * fr.h * 0.05) / W, (fr.w * 0.56) / W, (fr.h * 0.62) / W, Math.atan2(-fr.down.x, fr.down.y)];
      });
    let samples: FaceShape[][] | null = null;
    let H = 0;
    // Android: one native job (decode + face mesh on the GPU, only the points come back: lib/nativeVision.ts)
    if (media.sourceUri && media.width && media.height) {
      H = Math.max(2, Math.round((W * media.height) / media.width));
      const { nativeFaceTrack } = await import('./nativeVision');
      const { FACE_MODEL_URL } = await import('./faceRetouch');
      const t0 = performance.now();
      const got = await nativeFaceTrack(
        { uri: media.sourceUri, from, to, fps: SAMPLE_FPS, width: W, height: H, modelUrl: FACE_MODEL_URL },
        (p) => ((job.progress = p), emit()),
        () => job.cancelled,
      ).catch((e) => (String(e).includes('cancelled') ? 'cancelled' : null));
      if (got === 'cancelled') return;
      if (got) {
        console.info(`[relight] native analysis: ${got.length} frames in ${Math.round(performance.now() - t0)} ms`);
        samples = got.map((faces) => shapesOf(faces, H));
      }
    }
    if (!samples) {
      const [{ detectLandmarks }, track] = await Promise.all([import('./faceRetouch'), openInput(media.file).getPrimaryVideoTrack()]);
      if (!track) throw new Error('El archivo no tiene vídeo');
      H = Math.max(2, Math.round((W * track.displayHeight) / track.displayWidth));
      const sink = new CanvasSink(track, { width: W, height: H, fit: 'fill', poolSize: 1 });
      samples = [];
      let k = 0;
      for await (const frame of sink.canvasesAtTimestamps(times)) {
        if (job.cancelled) break;
        await whenFree();
        samples.push(frame ? shapesOf(await detectLandmarks(frame.canvas as HTMLCanvasElement), H) : []);
        job.progress = ++k / n;
        if (k % 3 === 0) emit();
      }
    }
    if (job.cancelled) return;
    const data = buildTrack(samples, from, dt, W / H);
    const s = useEditor.getState();
    // every piece of the same video covered by this analysis gets it (e.g. the halves of a cut)
    for (const c of s.clips) {
      if (c.type !== 'video' || c.mediaId !== clip.mediaId) continue;
      if (c.id !== clipId && !c.relight) continue;
      if (c.trimStart < from - 1e-3 || c.trimStart + c.duration * c.speed > to + 1e-3) continue;
      s.updateClip(c.id, { relight: { ...(c.relight ?? RELIGHT_DEFAULT), data } }, false);
    }
    if (!data.slots.length) job.error = 'No se ha encontrado ninguna cara en este clip';
    else jobs.delete(clipId);
  } catch (e) {
    job.error = e instanceof Error ? e.message : String(e);
  } finally {
    emit();
  }
}

/** Is the visible part of the clip inside the analysed range? */
export function relightCovers(c: MediaClip) {
  const d = c.relight?.data;
  if (!d) return false;
  const n = d.slots[0]?.length ?? 0;
  return c.trimStart >= d.t0 - 1e-3 && c.trimStart + c.duration * c.speed <= d.t0 + Math.max(0, n - 1) * d.dt + 0.3;
}
