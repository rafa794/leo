/**
 * AI background removal ("recorte automático de persona") using Google MediaPipe's
 * free selfie_multiclass model. Runs 100% locally in the browser (GPU when available).
 */
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { AI_CACHE, fetchModel } from '../lib/modelCache';
import { nativePhotoMasks, nativePhotos, warmPhotoMasks, type ByteMask } from '../lib/nativeVision';
import { onToolRelease } from '../lib/toolMemory';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite';

let segmenter: ImageSegmenter | null = null;
let loading: Promise<ImageSegmenter> | null = null;
let failed = false;
let lastTs = 0;
const listeners = new Set<() => void>();
/** download progress of the model, 0…1 (shown under the toggle) */
let progress = 0;

/** whether the model is already on this device (then the gallery shows no download cloud) */
export async function segmenterDownloaded(): Promise<boolean> {
  if (segmenter) return true;
  try {
    const cache = await caches.open(AI_CACHE);
    return !!(await cache.match(MODEL_URL));
  } catch {
    return false;
  }
}
/** share of the last frame covered by people (0…1), -1 before the first one: "Efectos IA" says when nobody is found */
let lastPerson = -1;
export const lastPersonCoverage = () => lastPerson;

// Android, photos: the same model run natively, off the page (loading it in the page froze the first «Efectos IA» 1.4 s on a
// Galaxy S22). Videos keep the one in the page (or lib/nativeVideo's own).
let photoState: 'idle' | 'loading' | 'ready' = 'idle';
let preparing: Promise<boolean> | null = null;
/** the `preparing` under way is a warm-up (never downloads): its «no» means «not on the phone yet», not «native failed» */
let warmOnly = false;
/** how long the native model took to load (ms) and the last photo's people (scripts: window.__orionPeople) */
export const peopleTimes = { load: 0, warm: false, find: 0 };
(globalThis as { __orionPeople?: typeof peopleTimes }).__orionPeople = peopleTimes;
function loadPhotos(here: boolean): Promise<boolean> {
  warmOnly = here;
  return (async () => {
    const t = performance.now();
    photoState = 'loading';
    progress = 0;
    listeners.forEach((l) => l());
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ok = !!(await nativePhotoMasks(c, 'maps', MODEL_URL, 0.5, 0.5, here ? undefined : (q) => ((progress = q), listeners.forEach((l) => l())), here));
    if (ok) Object.assign(peopleTimes, { load: Math.round(performance.now() - t), warm: here });
    photoState = ok ? 'ready' : 'idle';
    if (!ok) (preparing = null), (warmOnly = false); // (native gave up: `nativePhotos` says no from now on; or not downloaded)
    listeners.forEach((l) => l());
    return ok;
  })();
}
function preparePhotos(): Promise<boolean> {
  // a warm-up under way: if it couldn't (the model isn't on the phone), the real thing (with its download) after it
  if (preparing && warmOnly) return preparing.then((ok) => ok || preparePhotos());
  return (preparing ??= loadPhotos(false));
}
/**
 * Android photos: the people model loaded natively while «Efectos IA» opens — never a download — so the first effect
 * tapped doesn't wait for it (loading it was most of a ~10 s first effect on a Galaxy S22, Dec 2026).
 */
export function warmPeople() {
  if (preparing || photoState !== 'idle' || !nativePhotos('maps')) return;
  preparing = loadPhotos(true);
}
// the photo tools closed: native let go of its models (nativeVision.ts), so the next use loads it again (and says so)
onToolRelease(() => {
  if (photoState === 'ready') (preparing = null), (photoState = 'idle'), (warmOnly = false);
});
/** Gets ready to find the people of a picture (`photo`) or a video: the model is downloaded and loaded. */
export const ensurePeople = (photo: boolean): Promise<unknown> =>
  photo && nativePhotos('maps') ? preparePhotos().then((ok) => (ok ? undefined : ensureSegmenter())) : ensureSegmenter();

export const segmenterState = () => (segmenter || photoState === 'ready' ? 'ready' : photoState === 'loading' ? 'loading' : failed ? 'error' : loading ? 'loading' : 'idle');
export const segmenterProgress = () => progress;
export const onSegmenterChange = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function ensureSegmenter(): Promise<ImageSegmenter> {
  if (segmenter) return Promise.resolve(segmenter);
  if (loading) return loading;
  failed = false;
  progress = 0;
  // the model is downloaded once (with progress) and kept on the device: works offline afterwards
  const bytes = fetchModel(MODEL_URL, (l, t) => {
    progress = t ? l / t : 0;
    listeners.forEach((f) => f());
  });
  const create = async (delegate: 'GPU' | 'CPU') => {
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe-wasm`);
    return ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: await bytes, delegate },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
  };
  // some Android WebViews never answer when asked for the GPU: give up on it after a while and use the CPU
  const gpu = Promise.race([create('GPU'), bytes.then(() => new Promise<never>((_, no) => setTimeout(() => no(new Error('gpu timeout')), 8000)))]);
  loading = gpu
    .catch(async (e) => {
      await bytes; // a failed download is a real error, not a GPU problem
      void e;
      return create('CPU');
    })
    .then(async (s) => {
      // warm-up (the first inference compiles GPU shaders) AND a sanity check: some GPUs (emulators, odd Android
      // WebViews) answer without an error but with empty masks. A plain black square is all background: if the
      // answer says otherwise, the GPU result can't be trusted and the CPU is used instead.
      if (!sane(s)) {
        try {
          s.close();
        } catch {
          /* ignore */
        }
        s = await create('CPU');
        sane(s);
      }
      segmenter = s;
      listeners.forEach((l) => l());
      return s;
    })
    .catch((e) => {
      failed = true;
      loading = null;
      listeners.forEach((l) => l());
      throw e;
    });
  listeners.forEach((l) => l());
  return loading;
}

/** one test run on a black square: true when the background confidence comes back as expected */
function sane(s: ImageSegmenter): boolean {
  const warm = document.createElement('canvas');
  warm.width = warm.height = 64;
  warm.getContext('2d')!.fillRect(0, 0, 64, 64);
  try {
    const r = s.segmentForVideo(warm, (lastTs = Math.max(lastTs + 1, Math.round(performance.now()))));
    const bg = r.confidenceMasks?.[0]?.getAsFloat32Array();
    let sum = 0;
    if (bg) for (let i = 0; i < bg.length; i++) sum += bg[i];
    r.close();
    const mean = bg && bg.length ? sum / bg.length : NaN;
    return Number.isFinite(mean) && mean > 0.5;
  } catch {
    return false;
  }
}

const maskCanvas = document.createElement('canvas');
const maskCtx = maskCanvas.getContext('2d')!;
const outCanvas = document.createElement('canvas');
const outCtx = outCanvas.getContext('2d')!;
// the model looks at 256 px: it gets a ≤ SEG_MAX px copy, never the full picture (a 28 MP photo sent to MediaPipe on
// every redraw took the phone's page past 2 GB and Android killed it — «Efectos IA» closed Leo)
const SEG_MAX = 512;
const segCanvas = document.createElement('canvas');
const segCtx = segCanvas.getContext('2d')!;
// a still picture (photo) is segmented once: same image object → same mask
let stillSrc: object | null = null;
let maskData: ImageData | null = null;

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** A matte made natively; `pic` = the picture it belongs to when that isn't the one asked for (dragging: a moment before). */
export interface NativeCut {
  pic: HTMLCanvasElement | null;
  mask: HTMLCanvasElement;
}
/** Set by the player while it draws a paused or dragged frame (Android): the native model's matte of clip `key`'s
 * picture (lib/pausedMatte.ts). null = native can't (the page's own one is used); 'last' = not here yet, the cut-out
 * drawn before stays; 'wait' = not here yet and nothing of this drawing will be seen. */
type CutHook = (source: TexImageSource, width: number, height: number, key: string) => NativeCut | null | 'wait' | 'last';
let nativeCut: CutHook | null = null;
export const setNativeCut = (f: CutHook | null) => {
  nativeCut = f;
};
/** the clip `outCanvas` holds, and the picture its last cut-out was made from (null = the one given to cutout) */
let outKey = '';
let outPic: HTMLCanvasElement | null = null;
export const cutoutPicture = () => outPic;

/**
 * Returns a canvas with the person(s) kept and the background transparent.
 * If the model isn't loaded yet, starts loading and returns null (caller draws the original).
 * The returned canvas is reused: draw it before calling again. `key` = the video clip ('' for pictures).
 */
export function cutout(source: TexImageSource, width: number, height: number, key = ''): HTMLCanvasElement | null {
  if (!width || !height) return null;
  outPic = null;
  const native = key && nativeCut?.(source, width, height, key);
  if (native === 'wait') return null;
  if (native === 'last' && outKey === key) {
    if (outCanvas.width !== width || outCanvas.height !== height) {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      c.getContext('2d')!.drawImage(outCanvas, 0, 0, width, height);
      outCanvas.width = width;
      outCanvas.height = height;
      outCtx.drawImage(c, 0, 0);
    }
    return outCanvas;
  }
  if (native && native !== 'last') {
    outPic = native.pic;
    return keep(native.pic ?? source, native.mask, width, height, key);
  }
  const still = isStill(source);
  const found = still && photoMasks.get(source as object);
  if (found) {
    lastPerson = found.person;
    // a big photo shown smaller: drawn from a copy at the size it is shown, made off the page's thread (the first draw of
    // a 28 MP picture stopped the page ~0.3 s when Efectos IA opened, Galaxy S22, Dec 2026); the original meanwhile
    const small = shownCopy(source, width, height);
    if (!small) return null;
    return keep(small, found.mask, width, height, key);
  }
  if (still && nativePhotos('maps')) {
    void findInPhoto(source, width, height).then(() => listeners.forEach((l) => l())); // (drawn again when it is there)
    return null;
  }
  if (!segmenter && !failed) ensureSegmenter().catch(() => {});
  if (!segmenter) return null;
  if (!(still && source === stillSrc)) {
    stillSrc = null;
    const k = Math.min(1, SEG_MAX / Math.max(width, height));
    const sw = Math.max(1, Math.round(width * k));
    const sh = Math.max(1, Math.round(height * k));
    if (segCanvas.width !== sw || segCanvas.height !== sh) {
      segCanvas.width = sw;
      segCanvas.height = sh;
    }
    segCtx.drawImage(source as CanvasImageSource, 0, 0, sw, sh);
    lastTs = Math.max(lastTs + 1, Math.round(performance.now()));
    let result;
    try {
      result = segmenter.segmentForVideo(segCanvas, lastTs);
    } catch {
      return null;
    }
    const bg = result.confidenceMasks?.[0];
    if (!bg) {
      result.close();
      return null;
    }
    const mw = bg.width;
    const mh = bg.height;
    const conf = bg.getAsFloat32Array();
    if (maskCanvas.width !== mw || maskCanvas.height !== mh || !maskData) {
      maskCanvas.width = mw;
      maskCanvas.height = mh;
      maskData = maskCtx.createImageData(mw, mh);
    }
    const d = maskData.data;
    let sum = 0;
    for (let i = 0; i < conf.length; i++) {
      const a = smooth(0.25, 0.75, 1 - conf[i]);
      sum += a;
      d[i * 4] = 255;
      d[i * 4 + 1] = 255;
      d[i * 4 + 2] = 255;
      d[i * 4 + 3] = a * 255;
    }
    result.close();
    lastPerson = sum / conf.length;
    maskCtx.putImageData(maskData, 0, 0);
    if (still) stillSrc = source;
  }
  return keep(source, maskCanvas, width, height, key);
}

const isStill = (s: TexImageSource) => (typeof ImageBitmap !== 'undefined' && s instanceof ImageBitmap) || s instanceof HTMLImageElement;
/** a still picture at the size it is drawn, scaled off the page's thread; null while it is being made (listeners told) */
const shown = new WeakMap<object, Map<string, { c: ImageBitmap | null }>>();
function shownCopy(source: TexImageSource, width: number, height: number): TexImageSource | null {
  const sw = 'naturalWidth' in source ? source.naturalWidth : (source as ImageBitmap).width;
  const sh = 'naturalHeight' in source ? source.naturalHeight : (source as ImageBitmap).height;
  if (sw * sh <= width * height * 1.5 || typeof createImageBitmap === 'undefined') return source;
  // one copy per size asked (the view and the effect tiles draw it at different sizes)
  let all = shown.get(source as object);
  if (!all) shown.set(source as object, (all = new Map()));
  const k = `${width}x${height}`, hit = all.get(k);
  if (hit) return hit.c;
  if (all.size >= 4) {
    for (const v of all.values()) v.c?.close();
    all.clear();
  }
  const e = { c: null as ImageBitmap | null };
  all.set(k, e);
  createImageBitmap(source as ImageBitmapSource, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' }).then(
    (b) => {
      if (all.get(k) !== e) return b.close();
      e.c = b;
      listeners.forEach((l) => l());
    },
    () => all.delete(k),
  );
  return null;
}
/** the people of each photo, found natively */
const photoMasks = new WeakMap<object, { mask: HTMLCanvasElement; person: number }>();
const finding = new WeakMap<object, Promise<void>>();
function findInPhoto(source: TexImageSource, width: number, height: number): Promise<void> {
  const had = finding.get(source as object);
  if (had) return had;
  const job = (async () => {
    const k = Math.min(1, SEG_MAX / Math.max(width, height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(width * k));
    c.height = Math.max(1, Math.round(height * k));
    c.getContext('2d')!.drawImage(source as CanvasImageSource, 0, 0, c.width, c.height);
    const ready = await preparePhotos(), t = performance.now();
    const bg = ready ? (await nativePhotoMasks(c, 'maps', MODEL_URL))?.[0] : null;
    peopleTimes.find = Math.round(performance.now() - t);
    if (!bg) return; // (the page's model does it on the next draw)
    const mask = document.createElement('canvas');
    mask.width = bg.w;
    mask.height = bg.h;
    const g = mask.getContext('2d')!, id = g.createImageData(bg.w, bg.h);
    let sum = 0;
    for (let i = 0; i < bg.data.length; i++) {
      const a = smooth(0.25, 0.75, 1 - bg.data[i] / 255);
      sum += a;
      id.data.set([255, 255, 255, a * 255], i * 4);
    }
    g.putImageData(id, 0, 0);
    photoMasks.set(source as object, { mask, person: sum / bg.data.length });
  })();
  finding.set(source as object, job);
  void job.finally(() => photoMasks.has(source as object) || finding.delete(source as object));
  return job;
}
/** Before a picture is exported (it is drawn once): its people found, or the model at hand. */
export async function peopleReady(source: TexImageSource, width: number, height: number) {
  if (isStill(source) && nativePhotos('maps')) {
    await findInPhoto(source, width, height);
    if (photoMasks.has(source as object)) return;
  }
  await ensureSegmenter().catch(() => {});
}

/** The same with a mask made elsewhere (lib/objectMask.ts). */
export function cutWith(source: TexImageSource, mask: HTMLCanvasElement, width: number, height: number, key: string) {
  outPic = null;
  return keep(source, mask, width, height, key);
}

/** the picture where the mask is, w × h */
/** the person map of a photo if it is found already (the Efectos IA tiles with her own photo) */
export const photoPersonMask = (source: object) => photoMasks.get(source)?.mask ?? null;

function keep(source: TexImageSource, mask: HTMLCanvasElement, width: number, height: number, key: string) {
  outKey = key;
  if (outCanvas.width !== width || outCanvas.height !== height) {
    outCanvas.width = width;
    outCanvas.height = height;
  }
  outCtx.globalCompositeOperation = 'source-over';
  outCtx.clearRect(0, 0, width, height);
  outCtx.drawImage(source as CanvasImageSource, 0, 0, width, height);
  outCtx.globalCompositeOperation = 'destination-in';
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(mask, 0, 0, width, height);
  outCtx.globalCompositeOperation = 'source-over';
  return outCanvas;
}

/** While Retrato opens (Android, model already downloaded): the first Luz slider doesn't wait for the maps. */
export const warmPortraitMasks = () => void warmPhotoMasks('maps', MODEL_URL);

/** Hair and person maps of one picture in a single pass (Luz: "Contraluz" lifts only the person, "Brillo del pelo"). */
export async function portraitMasks(source: HTMLCanvasElement): Promise<{ hair: Mask; person: Mask } | null> {
  // Android: the same model run natively (lib/nativeVision.ts)
  const n = await nativePhotoMasks(source, 'maps', MODEL_URL);
  if (n) {
    const part = (m: ByteMask, invert: boolean): Mask => ({ data: Float32Array.from(m.data, (v) => (invert ? 255 - v : v) / 255), w: m.w, h: m.h });
    return { hair: part(n[1], false), person: part(n[0], true) };
  }
  const s = await ensureSegmenter().catch(() => null);
  if (!s) return null;
  lastTs = Math.max(lastTs + 1, Math.round(performance.now()));
  try {
    const r = s.segmentForVideo(source, lastTs);
    const bg = r.confidenceMasks?.[0];
    const hair = r.confidenceMasks?.[1];
    let out: { hair: Mask; person: Mask } | null = null;
    if (bg && hair) {
      const b = bg.getAsFloat32Array();
      const person = new Float32Array(b.length);
      for (let i = 0; i < b.length; i++) person[i] = 1 - b[i];
      out = { hair: { data: new Float32Array(hair.getAsFloat32Array()), w: hair.width, h: hair.height }, person: { data: person, w: bg.width, h: bg.height } };
    }
    r.close();
    return out;
  } catch {
    return null;
  }
}
type Mask = { data: Float32Array; w: number; h: number };
