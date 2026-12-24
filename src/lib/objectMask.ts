/**
 * «Quitar fondo», Animal u objeto: the masks of a tapped object (made once per clip, lib/objectTrack.ts), by SOURCE
 * time, so trimming, splitting and speed keep working. One store for everybody: the page draws with them here; the native
 * preview and export read the same file (ObjectTrack.java `Masks`: same look-up, same edge — keep the two alike).
 * Kept in IndexedDB with the project (`<project>:mask:<key>`); ~1.2 KB a picture.
 */
import { cutWith } from '../ai/segmenter';
import type { Clip, MediaClip } from '../types';
import { isFaceFx } from './aiEffects';
import { currentProject, getBlob, putBlob, saveNow } from './project';

const L = 128;
export interface ObjectMasks {
  /** 0 = only the tapped picture, 1 = every 2nd one, 2 = all */
  rev: number;
  dt: number;
  from: number;
  to: number;
  t: Float64Array;
  m: Int8Array;
}
type Saved = { rev: number; data: Uint8Array };

/** this clip cuts out a tapped object (not the person) */
export const isObjectCut = (c: Clip): boolean => c.type === 'video' && !!c.removeBg && !!c.cutObject && !c.cutObject.off;
/** «Quitar fondo» or an «Efecto IA» of this clip needs the person model */
export const needsPerson = (c: Clip) => c.type !== 'text' && 'removeBg' in c && !!(c.removeBg || (c.aiFx && !isFaceFx(c.aiFx.id))) && !isObjectCut(c);

const store = new Map<string, ObjectMasks | 'loading' | 'none'>();
const listeners = new Set<() => void>();
export const onObjectMasks = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
const changed = () => listeners.forEach((f) => f());
const dbKey = (project: string, key: string) => `${project}:mask:${key}`;

const pipe = async (b: Uint8Array, s: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(s as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer());

/** The file (see ObjectTrack.java): gzip of "LMK1", n, dt, from, to, times, masks. */
export function packMasks(o: ObjectMasks) {
  const n = o.t.length;
  const b = new Uint8Array(32 + n * (8 + L * L));
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x314b4d4c, true);
  v.setInt32(4, n, true);
  [o.dt, o.from, o.to, ...o.t].forEach((x, i) => v.setFloat64(8 + i * 8, x, true));
  b.set(new Uint8Array(o.m.buffer, o.m.byteOffset, n * L * L), 32 + n * 8);
  return pipe(b, new CompressionStream('gzip'));
}
async function unpack({ rev, data }: Saved): Promise<ObjectMasks> {
  const b = await pipe(data, new DecompressionStream('gzip'));
  const v = new DataView(b.buffer);
  const n = v.getInt32(4, true);
  const at = (i: number) => v.getFloat64(8 + i * 8, true);
  return { rev, dt: at(0), from: at(1), to: at(2), t: Float64Array.from({ length: n }, (_, i) => at(3 + i)), m: new Int8Array(b.buffer, 32 + n * 8, n * L * L) };
}

/** New masks of `key`: used at once, and saved with the project (not the tapped picture's alone). */
export async function putMasks(key: string, rev: number, data: Uint8Array) {
  const o = await unpack({ rev, data });
  if (rev === 0) {
    let n = 0;
    for (const v of o.m) if (v > 0) n++;
    if (n < 8) return false; // nothing where it was tapped
  }
  store.set(key, o);
  if (rev > 0) {
    if (!currentProject()) await saveNow();
    const p = currentProject();
    if (p) await putBlob(dbKey(p.id, key), { rev, data } satisfies Saved);
  }
  changed();
  return true;
}
/** The tapped picture's mask of a job that didn't end. */
export function dropPreviewMask(key: string) {
  const m = store.get(key);
  if (typeof m === 'object' && m.rev === 0) store.delete(key);
  changed();
}

const saved = (key: string) => {
  const p = currentProject();
  return p ? getBlob<Saved>(dbKey(p.id, key)).catch(() => undefined) : Promise.resolve(undefined);
};

/** The masks of a clip if they are in memory; else they are read and onObjectMasks tells. */
export function masksOf(c: MediaClip): ObjectMasks | null {
  const o = c.cutObject;
  if (!o?.key || o.media !== c.mediaId) return null;
  const m = store.get(o.key);
  if (typeof m === 'object') return m;
  if (!m) void loadMasks(o.key);
  return null;
}
export const masksLoading = (c: MediaClip) => !!c.cutObject?.key && store.get(c.cutObject.key) === 'loading';

const loads = new Map<string, Promise<ObjectMasks | null>>();
function loadMasks(key: string): Promise<ObjectMasks | null> {
  const have = store.get(key);
  if (typeof have === 'object') return Promise.resolve(have);
  let p = loads.get(key);
  if (!p) {
    store.set(key, 'loading');
    p = saved(key)
      .then((s) => (s ? unpack(s) : null))
      .catch(() => null)
      .then((m) => {
        // (a job may have put newer ones meanwhile)
        const now = store.get(key);
        if (typeof now === 'object') return now;
        store.set(key, m ?? 'none');
        loads.delete(key);
        changed();
        return m;
      });
    loads.set(key, p);
  }
  return p;
}

const objectClips = (cs: Clip[]): MediaClip[] => cs.flatMap((c) => (c.type === 'text' ? [] : [...(isObjectCut(c) ? [c as MediaClip] : []), ...('compound' in c && c.compound ? objectClips(c.compound.clips) : [])]));

/** Before an export on the page: every mask in memory. */
export const objectMasksReady = (clips: Clip[]) => Promise.all(objectClips(clips).map((c) => (c.cutObject?.key ? loadMasks(c.cutObject.key) : null)));

/** Android: key → the mask file's name on the phone, for the native preview and export */
const onPhone = new Map<string, string>();
export const nativeMask = (c: MediaClip) => (isObjectCut(c) && c.cutObject!.media === c.mediaId && onPhone.get(c.cutObject!.key)) || undefined;
export async function stageMasks(clips: Clip[], file: (o: { id: string; data?: string }) => Promise<{ ok: boolean }>) {
  for (const key of new Set(objectClips(clips).map((c) => c.cutObject!.key).filter(Boolean))) {
    const s = await saved(key);
    if (!s) {
      onPhone.delete(key);
      continue;
    }
    const id = `${key}.${s.rev}`;
    if (!(await file({ id })).ok) {
      let bin = '';
      for (let i = 0; i < s.data.length; i += 0x8000) bin += String.fromCharCode(...s.data.subarray(i, i + 0x8000));
      await file({ id, data: btoa(bin) });
    }
    onPhone.set(key, id);
  }
}

/** Is the clip's visible part inside the followed range? */
export function masksCover(c: MediaClip, m: ObjectMasks) {
  return c.trimStart >= m.from - 0.1 && c.trimStart + c.duration * c.speed <= m.to + 0.1;
}

// ---- drawing ----
const pic = document.createElement('canvas');
const pctx = pic.getContext('2d')!;
let shown = '';
let image: ImageData | null = null;
const line = new Float32Array(L);

/** The object's alpha at source time s on `pic`, w × h. false = no mask for that moment (only the tapped picture yet). */
function alphaAt(key: string, o: ObjectMasks, s: number, w: number, h: number) {
  const { t, m, dt } = o;
  let i = 0;
  for (let a = 0, b = t.length - 1; a <= b; ) {
    const c = (a + b) >> 1;
    if (t[c] <= s + 0.002) (i = c), (a = c + 1);
    else b = c - 1;
  }
  if (o.rev === 0 && Math.abs(s - t[0]) > dt) return false;
  let f = 0;
  if (i + 1 < t.length) {
    const gap = t[i + 1] - t[i];
    if (gap > 1.5 * dt) f = Math.max(0, Math.min(1, (Math.floor((s - t[i]) / dt + 0.1) * dt) / gap));
  }
  const id = `${key}.${o.rev}:${i}:${f}:${w}x${h}`;
  if (id === shown) return true;
  shown = id;
  if (!image || image.width !== w || image.height !== h) {
    pic.width = w;
    pic.height = h;
    image = pctx.createImageData(w, h);
  }
  const d = image.data;
  const a = i * L * L;
  const b = f > 0 ? a + L * L : a;
  const x0 = new Uint8Array(w);
  const xf = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const q = Math.max(0, Math.min(L - 1.001, ((x + 0.5) / w) * L - 0.5));
    x0[x] = q;
    xf[x] = q - x0[x];
  }
  for (let y = 0, p = 3; y < h; y++) {
    const q = Math.max(0, Math.min(L - 1.001, ((y + 0.5) / h) * L - 0.5));
    const y0 = Math.floor(q) * L;
    const yf = q - Math.floor(q);
    for (let x = 0; x < L; x++) {
      let u = m[a + y0 + x] * (1 - yf) + m[a + y0 + L + x] * yf;
      if (f > 0) u = u * (1 - f) + (m[b + y0 + x] * (1 - yf) + m[b + y0 + L + x] * yf) * f;
      line[x] = u * (8 / 127);
    }
    for (let x = 0; x < w; x++, p += 4) {
      const v = Math.max(0, Math.min(1, (line[x0[x]] * (1 - xf[x]) + line[x0[x] + 1] * xf[x]) / 2 + 0.5));
      d[p] = v * v * (3 - 2 * v) * 255;
    }
  }
  pctx.putImageData(image, 0, 0);
  return true;
}

/**
 * The real time of the picture a <video> shows: playing it isn't quite the timeline's, and paused at a frame's edge the
 * S22 shows the neighbour (the mask was one picture off).
 */
const videoTime = new WeakMap<HTMLVideoElement, number>();
function pictureTime(v: HTMLVideoElement, s: number) {
  if (!videoTime.has(v)) {
    videoTime.set(v, NaN);
    if ('requestVideoFrameCallback' in v) {
      const next: VideoFrameRequestCallback = (_now, m) => {
        videoTime.set(v, m.mediaTime);
        if (v.paused) changed(); // (it was drawn before we knew)
        v.requestVideoFrameCallback(next);
      };
      v.requestVideoFrameCallback(next);
    }
  }
  const t = videoTime.get(v)!;
  return Math.abs(t - v.currentTime) < 0.1 ? t : v.paused ? s : v.currentTime;
}

/** render.ts: the clip's picture (its frame of source time s) with only the object, or null (no masks yet: the whole picture). */
export function objectCut(c: MediaClip, source: CanvasImageSource, width: number, height: number, s: number): HTMLCanvasElement | null {
  const o = masksOf(c);
  if (!o || !o.t.length || !width || !height) return null;
  const k = Math.min(1, 512 / Math.max(width, height));
  const at = source instanceof HTMLVideoElement ? pictureTime(source, s) : s;
  if (!alphaAt(c.cutObject!.key, o, at, Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)))) return null;
  return cutWith(source as TexImageSource, pic, width, height, c.id);
}
