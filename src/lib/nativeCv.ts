import { Capacitor, registerPlugin } from '@capacitor/core';
import { isMediaClip, type MediaClip, type MediaItem } from '../types';
import { MODEL_URL, type Detection } from '../ai/detector';
import { noteEngine } from './engineLog';
import type { ExportJob } from './exporter';
import { userBusy } from './foreground';
import { animated } from './keyframes';
import { animState } from './render';
import { stabAt } from './stabilize';
import { flattenLeaves } from './timeline';

/**
 * The OpenCV video analyses on Android as native jobs (CvTrack.java + leocv.cpp, block 3 of docs/agents/native-inventory.md):
 * the camera motion of the Estabilizador, and the box followed by Seguimiento / «Seguir cámara». Only numbers cross the bridge.
 * Each function returns null when native can't do it (desktop / web, `orion.nativeVision = '0'`, a scene it can't draw, a
 * failure: noted in the engine log) and the caller runs the OpenCV.js worker as before. Throws 'cancelled' when aborted.
 * The jobs wait while the user plays or drags.
 */
interface NativeCvApi {
  cvStabilize(o: { id: number; uri: string; from: number; to: number; cpu?: boolean }): Promise<{ dt: number; n: number; aspect: number; motion: string; gpu: boolean; ms: number }>;
  cvTrack(o: { id: number; w: number; h: number; n: number; anchor: number; box: number[]; scale: boolean; every: number; url?: string; parts: Part[] }): Promise<{ boxes: string; dets?: Record<string, (string | number)[]>; ms: number }>;
  cvCancel(o: { id: number }): Promise<void>;
  cvHold(o: { id: number; on: boolean }): Promise<void>;
  addListener(ev: 'cvProgress', cb: (e: { id: number; p: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
/** A stretch of one video: its first picture, the source times, where each is drawn, its crop (l, t, r, b) */
interface Part { uri: string; first: number; times: number[]; m: string; crop: number[] }

const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<NativeCvApi>('NativeVision') : null;
const usable = () => !!Native && localStorage.getItem('orion.nativeVision') !== '0';

const toFloats = (s: string) => new Float32Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer);
const fromFloats = (f: Float32Array) => {
  const b = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const uriOf = async (m: MediaItem) => m.sourceUri ?? (await (await import('./nativeExport')).stageMedia(m));

let nextId = 1;
async function job<T>(area: string, run: (id: number) => Promise<T>, onProgress: (p: number) => void, signal: AbortSignal): Promise<T | null> {
  const id = nextId++;
  const sub = await Native!.addListener('cvProgress', (e) => e.id === id && onProgress(e.p));
  let held = false;
  const watch = setInterval(() => {
    if (userBusy() !== held) void Native!.cvHold({ id, on: (held = !held) });
  }, 100);
  const stop = () => void Native!.cvCancel({ id });
  signal.addEventListener('abort', stop);
  try {
    if (signal.aborted) throw new Error('cancelled');
    return await run(id);
  } catch (e) {
    if (signal.aborted) throw new Error('cancelled');
    noteEngine(area, 'web', `native OpenCV failed: ${String(e)}`);
    return null;
  } finally {
    clearInterval(watch);
    signal.removeEventListener('abort', stop);
    void sub.remove();
  }
}

/** The camera motion of a video between two source seconds (the worker's result, NaN = a step that couldn't be measured). */
export async function nativeStabilize(m: MediaItem, from: number, to: number, onProgress: (p: number) => void, signal: AbortSignal) {
  if (!usable()) return null;
  return job('ai:stabilize', async (id) => {
    const uri = await uriOf(m);
    if (!uri) throw new Error('no file for native');
    const r = await Native!.cvStabilize({ id, uri, from, to, cpu: localStorage.getItem('orion.cvCpu') === '1' }); // (`orion.cvCpu`: the processor, for tests)
    if (!r.gpu) noteEngine('ai:stabilize', 'cpu', 'no GPU compute (GLES 3.1), or it failed half way');
    return { t0: from, dt: r.dt, n: r.n, aspect: r.aspect, motion: toFloats(r.motion) };
  }, onProgress, signal);
}

/**
 * Where a clip's shown picture (0…1, 0…1) lands on a w × h canvas at a moment, as a canvas matrix [a, b, c, d, e, f]. The
 * same steps as drawMedia in render.ts: keep them alike.
 */
export function placeOf(clip0: MediaClip, mw: number, mh: number, time: number, W: number, H: number): number[] {
  const clip = animated(clip0, time);
  const tr = clip.transform;
  const an = animState(clip, time);
  const cr = clip.crop;
  const sw = cr ? Math.max(2, mw * (1 - cr.l - cr.r)) : mw;
  const sh = cr ? Math.max(2, mh * (1 - cr.t - cr.b)) : mh;
  const fit = Math.min(W / sw, H / sh) * tr.scale * an.scale;
  const w = sw * fit;
  const h = sh * fit;
  let m = [1, 0, 0, 1, W / 2 + (tr.x + an.dx) * W, H / 2 + (tr.y + an.dy) * H];
  const mul = (a: number, b: number, c: number, d: number, e: number, f: number) =>
    (m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]]);
  const turn = (r: number) => mul(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0);
  turn(((tr.rotation + an.rot) * Math.PI) / 180);
  mul((clip.flipX ? -1 : 1) * an.sx, 0, 0, (clip.flipY ? -1 : 1) * an.sy, 0, 0);
  const sb = stabAt(clip, clip.trimStart + (time - clip.start) * clip.speed);
  if (sb) {
    mul(1, 0, 0, 1, sb.u * w, sb.v * h);
    turn(sb.a);
    mul(sb.k, 0, 0, sb.k, 0, 0);
  }
  mul(mw * fit, 0, 0, mh * fit, -w / 2 - (cr ? cr.l * mw * fit : 0), -h / 2 - (cr ? cr.t * mh * fit : 0));
  return m;
}

/** What renderFrames would draw, as stretches of plain videos; a string = why it can't be told that way. */
export function sceneParts(o: ExportJob, w: number, h: number, fps: number, from: number, to: number): string | { n: number; parts: (Omit<Part, 'uri' | 'm'> & { media: MediaItem; m: Float32Array })[] } {
  if (o.settings.frame) return 'a frame round the picture';
  const f0 = Math.max(0, Math.round(from * fps));
  const f1 = Math.max(f0 + 1, Math.round(to * fps));
  const all = flattenLeaves(o.clips, o.tracks).filter((l) => !l.hidden && l.clip.type !== 'audio' && l.t1 > f0 / fps && l.t0 < f1 / fps);
  const parts: (Omit<Part, 'uri' | 'm'> & { media: MediaItem; m: Float32Array })[] = [];
  let at = f0;
  for (const l of all.sort((a, b) => a.t0 - b.t0)) {
    const c = l.clip;
    const media = o.media.find((m) => m.id === c.mediaId);
    if (!isMediaClip(c) || c.type !== 'video' || !media || media.missing || !media.width || !media.height) return 'not only videos';
    if (l.key !== c.id) return 'a compound clip';
    if (l.rate < 0) return 'a video backwards';
    if (c.aiFx || c.mask || c.removeBg || (c.blend && c.blend !== 'source-over')) return 'a cut-out, effect or blended clip';
    const a = Math.max(f0, Math.ceil(l.t0 * fps - 1e-6));
    const b = Math.min(f1, Math.ceil(l.t1 * fps - 1e-6));
    if (b <= a) continue;
    if (a !== at) return a < at ? 'several videos at once' : 'a gap';
    at = b;
    const times: number[] = [];
    const m = new Float32Array((b - a) * 6);
    for (let f = a; f < b; f++) {
      const t = f / fps;
      times.push(Math.max(0, Math.min(media.duration - 0.001, l.src0 + (t - l.t0) * l.rate)));
      m.set(placeOf(c, media.width, media.height, t, w, h), (f - a) * 6);
    }
    parts.push({ media, first: a - f0, times, m, crop: c.crop ? [c.crop.l, c.crop.t, c.crop.r, c.crop.b] : [0, 0, 0, 0] });
  }
  return at === f1 ? { n: f1 - f0, parts } : 'a gap';
}

/**
 * The box (cx, cy, w, h in pixels of w × h, at second `at`) followed through what `o` shows from `from` to `to`: the picture
 * times, n × [cx, cy, w, h, confidence] and, with `every`, the people and things seen in every `every`th picture.
 */
export async function nativeTrack(
  o: ExportJob,
  q: { w: number; h: number; fps: number; from: number; to: number; at: number; box: number[]; scale: boolean; every?: number },
  onProgress: (p: number) => void,
  signal: AbortSignal,
): Promise<{ times: number[]; anchor: number; boxes: Float32Array; dets: (Detection[] | undefined)[] | null } | null> {
  if (!usable()) return null;
  const sc = sceneParts(o, q.w, q.h, q.fps, q.from, q.to);
  if (typeof sc === 'string') {
    noteEngine('ai:track', 'web', sc);
    return null;
  }
  const { n } = sc;
  const f0 = Math.max(0, Math.round(q.from * q.fps));
  const anchor = Math.max(0, Math.min(n - 1, Math.round((q.at - q.from) * q.fps)));
  return job('ai:track', async (id) => {
    const parts: Part[] = [];
    for (const { media, m, ...p } of sc.parts) {
      const uri = await uriOf(media);
      if (!uri) throw new Error('no file for native');
      parts.push({ ...p, uri, m: fromFloats(m) });
    }
    const r = await Native!.cvTrack({ id, w: q.w, h: q.h, n, anchor, box: q.box, scale: q.scale, every: q.every ?? 1, url: q.every ? MODEL_URL : undefined, parts });
    let dets: (Detection[] | undefined)[] | null = null;
    if (r.dets) {
      dets = [];
      for (const [k, d] of Object.entries(r.dets)) {
        const list: Detection[] = [];
        for (let i = 0; i + 5 < d.length; i += 6) list.push({ cat: String(d[i]), score: +d[i + 1], cx: +d[i + 2], cy: +d[i + 3], w: +d[i + 4], h: +d[i + 5] });
        dets[+k] = list;
      }
    }
    return { times: Array.from({ length: n }, (_, i) => (f0 + i) / q.fps), anchor, boxes: toFloats(r.boxes), dets };
  }, onProgress, signal);
}
