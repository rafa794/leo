import { Capacitor, registerPlugin } from '@capacitor/core';
import type { Progress } from './modelCache';
import { noteEngine } from './engineLog';
import { onToolRelease } from './toolMemory';

/**
 * MediaPipe on the phone (Android): the same models and options as the web package, run by MediaPipe Tasks for
 * Android on the GPU (NativeVisionPlugin.java; block 1 of docs/agents/native-inventory.md). Each function returns
 * null when native can't do it (desktop / web, `orion.nativeVision = '0'`, or a failure: noted in the engine log),
 * and the caller then runs the web package as before.
 */
interface NativeVisionApi {
  faceLandmarks(o: { image: string; url: string }): Promise<{ faces: number[][]; gpu: boolean; ms: number }>;
  faceTrack(o: { uri: string; from: number; to: number; fps: number; width: number; height: number; url: string }): Promise<{ samples: number[][][]; gpu: boolean; ms: number }>;
  cancelFaceTrack(): Promise<void>;
  warmFaces(o: { url: string }): Promise<void>;
  detectTrack(o: { uri: string; times: number[]; width: number; height: number; kind: string; url: string }): Promise<{ dets: (string | number)[][]; ms: number }>;
  photoMasks(o: { image: string; url: string; kind: 'tap' | 'maps'; x?: number; y?: number; here?: boolean }): Promise<{ w: number; h: number; masks: string[]; ms: number }>;
  release(): Promise<void>;
  addListener(ev: 'visionProgress', cb: (e: { name: string; loaded: number; total: number }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(ev: 'faceTrackProgress', cb: (e: { p: number }) => void): Promise<{ remove: () => Promise<void> }>;
}

const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<NativeVisionApi>('NativeVision') : null;
/** after a failure, the web package for the rest of the session (one note, not one per picture) */
const broken = new Set<string>();

// (off by default for now: on the S22 a photo's face mesh is the same but slower natively — 133–151 ms vs the web's
// 63–68 ms, the JPEG over the bridge costs more than the model; `orion.nativeVision = '1'` turns it on. 19 Dec)
const usable = (what: string) => !!Native && localStorage.getItem('orion.nativeVision') === '1' && !broken.has(what);

type Pic = HTMLCanvasElement | HTMLImageElement | ImageBitmap;

/** The picture as base64 JPEG (the bridge carries text; the detectors work on small crops, so JPEG loses nothing). */
function jpeg(img: Pic): string {
  let c: HTMLCanvasElement;
  if (img instanceof HTMLCanvasElement) c = img;
  else {
    c = document.createElement('canvas');
    c.width = 'naturalWidth' in img ? img.naturalWidth : img.width;
    c.height = 'naturalHeight' in img ? img.naturalHeight : img.height;
    c.getContext('2d')!.drawImage(img, 0, 0);
  }
  const url = c.toDataURL('image/jpeg', 0.95);
  return url.slice(url.indexOf(',') + 1);
}

async function withProgress<T>(onProgress: Progress | undefined, run: () => Promise<T>): Promise<T> {
  const sub = onProgress ? await Native!.addListener('visionProgress', (e) => onProgress(e.loaded, e.total)) : null;
  try {
    return await run();
  } finally {
    void sub?.remove();
  }
}

export type Landmark = { x: number; y: number; z: number; visibility: number };

/** FaceLandmarker (IMAGE, 5 faces, 0.4 / 0.4) on `img`: landmarks per face, normalised like the web's faceLandmarks. */
const FACES_HERE = 'orion.nativeFacesHere';
/** The native face model is on this phone already (looking for faces downloads nothing). */
export const nativeFacesHere = () => usable('faces') && localStorage.getItem(FACES_HERE) === '1';
export async function nativeFaceLandmarks(img: Pic, modelUrl: string, onProgress?: Progress): Promise<Landmark[][] | null> {
  if (!usable('faces')) return null;
  return facesNative(jpeg(img), modelUrl, onProgress);
}

/**
 * The faces of a photo FILE for work nobody waits for (Retrato's prefetch), on by default: the JPEG is made in a worker and
 * MediaPipe runs natively, nothing on the page's main thread. The web detector's cold first run there held the page
 * 0.3–0.6 s once, 8 s after an edit (Galaxy S22, 23 Dec); native is slower (133–151 ms vs 63–68 warm) but off the page.
 * Null = not here (desktop / web, `orion.nativeVision = '0'`, a failure).
 */
export async function nativeFaceLandmarksOf(file: Blob, modelUrl: string): Promise<Landmark[][] | null> {
  if (!Native || localStorage.getItem('orion.nativeVision') === '0' || broken.has('faces')) return null;
  const { jpegOffPage } = await import('./bitmapOff');
  const jpg = await jpegOffPage(file, 2048);
  if (!jpg) return null;
  const b64 = await new Promise<string | null>((ok) => {
    const r = new FileReader();
    r.onload = () => {
      const u = String(r.result);
      ok(u.slice(u.indexOf(',') + 1));
    };
    r.onerror = () => ok(null);
    r.readAsDataURL(jpg);
  });
  return b64 ? facesNative(b64, modelUrl) : null;
}

async function facesNative(image: string, modelUrl: string, onProgress?: Progress): Promise<Landmark[][] | null> {
  try {
    const r = await withProgress(onProgress, () => Native!.faceLandmarks({ image, url: modelUrl }));
    localStorage.setItem(FACES_HERE, '1');
    if (!r.gpu) noteEngine('ai:face-landmarker', 'cpu', 'MediaPipe GPU delegate unavailable on this phone');
    return r.faces.map((f) => {
      const out: Landmark[] = [];
      for (let i = 0; i + 2 < f.length; i += 3) out.push({ x: f[i], y: f[i + 1], z: f[i + 2], visibility: 0 });
      return out;
    });
  } catch (e) {
    broken.add('faces');
    noteEngine('ai:face-landmarker', 'web', `native MediaPipe failed: ${String(e)}`);
    return null;
  }
}

/**
 * A video analysis as ONE native job (Iluminación): native decodes the gallery file at `fps` between `from` and `to`
 * (source seconds) at width × height and runs the face mesh, only the points come back: per time, per face, the
 * normalised [x, y, …] of every landmark. On by default (nothing crosses the bridge but numbers; `orion.nativeVision
 * = '0'` turns it off); null → the caller runs the web path. Throws 'cancelled' when `cancelled()` became true.
 */
export async function nativeFaceTrack(
  o: { uri: string; from: number; to: number; fps: number; width: number; height: number; modelUrl: string },
  onProgress: (p: number) => void,
  cancelled: () => boolean,
): Promise<{ x: number; y: number; z: number; visibility: number }[][][] | null> {
  if (!Native || localStorage.getItem('orion.nativeVision') === '0' || broken.has('track') || !o.uri.startsWith('content://')) return null;
  const sub = await Native.addListener('faceTrackProgress', (e) => onProgress(e.p));
  const watch = setInterval(() => cancelled() && void Native!.cancelFaceTrack().catch(() => {}), 300);
  try {
    const r = await Native.faceTrack({ uri: o.uri, from: o.from, to: o.to, fps: o.fps, width: o.width, height: o.height, url: o.modelUrl });
    if (!r.gpu) noteEngine('ai:face-track', 'cpu', 'MediaPipe GPU delegate unavailable on this phone');
    return r.samples.map((faces) =>
      faces.map((f) => {
        const out: { x: number; y: number; z: number; visibility: number }[] = [];
        for (let i = 0; i + 1 < f.length; i += 2) out.push({ x: f[i], y: f[i + 1], z: 0, visibility: 0 });
        return out;
      }),
    );
  } catch (e) {
    if (cancelled() || /cancelled/.test(String(e))) throw new Error('cancelled');
    broken.add('track');
    noteEngine('ai:face-track', 'web', `native face track failed: ${String(e)}`);
    return null;
  } finally {
    clearInterval(watch);
    void sub.remove();
  }
}

/**
 * «Seguir cámara» / «Reencuadre» on Android: ONE native job decodes the gallery file at the clip's times and runs the
 * object or face detector there (same models and options as src/ai/detector.ts); per clip time, the detections in
 * pixels of width × height. null → the web path (no gallery file, `orion.nativeVision = '0'`, a failure).
 * `srcTimes` = source seconds of each wanted frame (increasing).
 */
export async function nativeDetections(
  o: { uri: string; srcTimes: number[]; width: number; height: number; kind: 'objects' | 'faces'; modelUrl: string },
  onProgress: (p: number) => void,
  signal?: AbortSignal,
): Promise<{ cat: string; score: number; cx: number; cy: number; w: number; h: number }[][] | null> {
  if (!Native || localStorage.getItem('orion.nativeVision') === '0' || broken.has('detect') || !o.uri.startsWith('content://') || !o.srcTimes.length) return null;
  for (let i = 1; i < o.srcTimes.length; i++) if (o.srcTimes[i] < o.srcTimes[i - 1]) return null; // (reversed speed: web)
  const sub = await Native.addListener('faceTrackProgress', (e) => onProgress(e.p));
  const stop = () => void Native!.cancelFaceTrack().catch(() => {});
  signal?.addEventListener('abort', stop);
  try {
    const r = await Native.detectTrack({ uri: o.uri, times: o.srcTimes, width: o.width, height: o.height, kind: o.kind, url: o.modelUrl });
    return r.dets.map((d) => {
      const out: { cat: string; score: number; cx: number; cy: number; w: number; h: number }[] = [];
      for (let i = 0; i + 5 < d.length; i += 6) out.push({ cat: String(d[i]), score: +d[i + 1], cx: +d[i + 2], cy: +d[i + 3], w: +d[i + 4], h: +d[i + 5] });
      return out;
    });
  } catch (e) {
    if (signal?.aborted || /cancelled/.test(String(e))) throw new DOMException('Cancelado', 'AbortError');
    broken.add('detect');
    noteEngine(`ai:detect-${o.kind}`, 'web', `native detection failed: ${String(e)}`);
    return null;
  } finally {
    signal?.removeEventListener('abort', stop);
    void sub.remove();
  }
}

/** Android: gets the native face model ready (its GPU warm-up ~3 s) before an analysis is asked for. */
let warmed = false;
export function warmNativeFaces(modelUrl: string) {
  if (!Native || warmed || localStorage.getItem('orion.nativeVision') === '0') return;
  warmed = true;
  void Native.warmFaces({ url: modelUrl }).catch(() => (warmed = false));
}

/**
 * «Efectos IA › Cara» natively (FaceFx.java finds the faces inside the export): the face model downloaded and opened
 * on the phone. false → the page draws those clips (web exporter).
 */
export async function nativeFacesReady(modelUrl: string): Promise<boolean> {
  if (!Native || localStorage.getItem('orion.nativeVision') === '0') return false;
  try {
    await Native.warmFaces({ url: modelUrl });
    return true;
  } catch (e) {
    noteEngine('ai:face-fx', 'web', `native face model failed: ${String(e)}`);
    return false;
  }
}

/** Lets go of the native models (photo tools closed). */
export const releaseNativeVision = () => (Native ? Native.release().catch(() => {}) : Promise.resolve());

/** The models see 512 (MagicTouch) / 256 px (selfie): more than this over the bridge adds nothing. */
const MASK_SIDE = 512;
export interface ByteMask { data: Uint8Array; w: number; h: number }
let masksUsed = false;
const noted = new Set<string>();

/**
 * Photos: the object under a point ("tap", MagicTouch; x, y as fractions) or the background and hair maps ("maps", selfie
 * model), by MediaPipe for Android. Small masks, 0…255. null = the web package does it (computers, web, a failure).
 */
export async function nativePhotoMasks(img: HTMLCanvasElement, kind: 'tap' | 'maps', url: string, x = 0.5, y = 0.5, onProgress?: Progress, here = false): Promise<ByteMask[] | null> {
  const what = `masks-${kind}`;
  if (!Native || localStorage.getItem('orion.nativeVision') === '0' || broken.has(what)) return null;
  try {
    let image = await prepared.get(img)?.catch(() => undefined);
    if (!image) {
      const k = Math.min(1, MASK_SIDE / Math.max(img.width, img.height));
      const small = document.createElement('canvas');
      small.width = Math.max(1, Math.round(img.width * k));
      small.height = Math.max(1, Math.round(img.height * k));
      const g = small.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, small.width, small.height);
      image = jpeg(small);
    }
    masksUsed = true;
    const r = await withProgress(onProgress, () => Native!.photoMasks({ image, url, kind, x, y, here }));
    if (!r.masks) return null; // (only getting ready, and the model isn't on the phone yet)
    if (!noted.has(kind)) noteEngine(`ai:${what}`, 'cpu', 'the model does not work on MediaPipe GPU (NativeVisionPlugin.photoMasks); once per tap / photo');
    noted.add(kind);
    return r.masks.map((m) => ({ data: Uint8Array.from(atob(m), (c) => c.charCodeAt(0)), w: r.w, h: r.h }));
  } catch (e) {
    broken.add(what);
    noteEngine(`ai:${what}`, 'web', `native MediaPipe failed: ${String(e)}`);
    return null;
  }
}

const prepared = new WeakMap<HTMLCanvasElement, Promise<string>>();
/**
 * A picture that won't change any more (Borrar's working picture) gets its small JPEG for the models made now, without
 * blocking: on a 28 MP photo the scale-down + toDataURL inside a tap was a 0.4 s task (S22, 23 Dec).
 */
export function prepPhotoMasks(img: HTMLCanvasElement) {
  if (!Native || prepared.has(img)) return;
  const k = Math.min(1, MASK_SIDE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  // scaled on the GPU into a small GPU canvas, only that one read (a CPU-side resize read all 28 MP back: 0.5 s); a
  // moment later, so the GPU has finished what was just drawn (right after «Eliminar» the read waited 0.3 s for it)
  prepared.set(
    img,
    new Promise<void>((ok) => setTimeout(ok, 700))
      .then(() => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d')!;
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, w, h);
        return new Promise<Blob | null>((ok) => setTimeout(() => c.toBlob(ok, 'image/jpeg', 0.95), 300));
      })
      .then(async (blob) => {
        if (!blob) throw new Error('jpeg');
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(s);
      }),
  );
}



/** Are photos looked at natively? (Android, and it hasn't failed) */
export const nativePhotos = (kind: 'tap' | 'maps') => !!Native && localStorage.getItem('orion.nativeVision') !== '0' && !broken.has(`masks-${kind}`);

/** Gets a photo model ready (loading it is the slow part) while the tool opens, so the first tap doesn't wait. */
export function warmPhotoMasks(kind: 'tap' | 'maps', url: string): Promise<unknown> | undefined {
  if (!Native) return undefined;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  c.getContext('2d')!.fillRect(0, 0, 64, 64);
  return nativePhotoMasks(c, kind, url, 0.5, 0.5, undefined, true);
}
onToolRelease(() => {
  if (masksUsed) void releaseNativeVision();
  masksUsed = warmed = false;
});
