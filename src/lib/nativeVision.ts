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
  release(): Promise<void>;
  addListener(ev: 'visionProgress', cb: (e: { name: string; loaded: number; total: number }) => void): Promise<{ remove: () => Promise<void> }>;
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

/** Lets go of the native models (photo tools closed). */
export const releaseNativeVision = () => (Native ? Native.release().catch(() => {}) : Promise.resolve());

