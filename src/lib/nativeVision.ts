import { Capacitor, registerPlugin } from '@capacitor/core';
import type { Progress } from './modelCache';
import { noteEngine } from './engineLog';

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
export async function nativeFaceLandmarks(img: Pic, modelUrl: string, onProgress?: Progress): Promise<Landmark[][] | null> {
  if (!usable('faces')) return null;
  try {
    const r = await withProgress(onProgress, () => Native!.faceLandmarks({ image: jpeg(img), url: modelUrl }));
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

/** Android: gets the native face model ready (its GPU warm-up ~3 s) before an analysis is asked for. */
let warmed = false;
export function warmNativeFaces(modelUrl: string) {
  if (!Native || warmed || localStorage.getItem('orion.nativeVision') === '0') return;
  warmed = true;
  void Native.warmFaces({ url: modelUrl }).catch(() => (warmed = false));
}

/** Lets go of the native models (photo tools closed). */
export const releaseNativeVision = () => (Native ? Native.release().catch(() => {}) : Promise.resolve());
