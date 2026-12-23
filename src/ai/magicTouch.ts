/**
 * "Selección inteligente": tap an object and get its outline (MediaPipe Interactive Segmenter, "MagicTouch" model,
 * Apache-2.0, ~6 MB downloaded once). Runs on the device.
 */
import { FilesetResolver, InteractiveSegmenterLegacy as InteractiveSegmenter } from '@mediapipe/tasks-vision';
import { fetchModel } from '../lib/modelCache';
import { MAGIC_TOUCH_URL } from '../lib/aiModels';
import { newCanvas } from '../lib/canvas';
import { nativePhotoMasks, warmPhotoMasks, type ByteMask } from '../lib/nativeVision';

let seg: Promise<InteractiveSegmenter> | null = null;
let onGpu = false;
let cpuOnly = false;
let ready = false;
const NOTHING = 'No se encontró nada ahí. Toca en el centro del objeto.';

function loadWeb(progress?: (p: number) => void) {
  seg ??= (async () => {
    const bytes = await fetchModel(MAGIC_TOUCH_URL, (l, t) => progress?.(t ? l / t : 0));
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe-wasm`);
    const make = (delegate: 'GPU' | 'CPU') =>
      InteractiveSegmenter.createFromOptions(fileset, { baseOptions: { modelAssetBuffer: bytes, delegate }, outputCategoryMask: false, outputConfidenceMasks: true });
    // some phones never answer when the GPU is asked for: fall back to the CPU
    if (cpuOnly) return make('CPU');
    return Promise.race([make('GPU').then((x) => ((onGpu = true), x)), new Promise<never>((_, no) => setTimeout(() => no(new Error('gpu')), 8000))]).catch(() => ((onGpu = false), make('CPU')));
  })().catch((e) => {
    seg = null;
    throw e;
  });
  return seg;
}

/** A small mask at picture size, on / off (smoothly enlarged, so the edge has no steps). null = practically nothing. */
export function fullMask(m: ByteMask, W: number, H: number): Uint8Array | null {
  const out = new Uint8Array(W * H);
  const row = new Float32Array(m.w);
  const x0 = new Int32Array(W), fx = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const v = Math.max(0, Math.min(m.w - 1, ((x + 0.5) * m.w) / W - 0.5));
    x0[x] = Math.min(m.w - 1, Math.floor(v));
    fx[x] = v - x0[x];
  }
  let any = 0;
  for (let y = 0; y < H; y++) {
    const v = Math.max(0, Math.min(m.h - 1, ((y + 0.5) * m.h) / H - 0.5));
    const a = Math.floor(v) * m.w, b = Math.min(m.h - 1, Math.floor(v) + 1) * m.w, f = v - Math.floor(v);
    let top = 0;
    for (let i = 0; i < m.w; i++) {
      const q = (row[i] = m.data[a + i] + (m.data[b + i] - m.data[a + i]) * f);
      if (q > top) top = q;
    }
    if (top <= 127.5) continue;
    for (let x = 0, o = y * W; x < W; x++, o++) {
      const i = x0[x], l = row[i], r = i + 1 < m.w ? row[i + 1] : l;
      if (l + (r - l) * fx[x] > 127.5) (out[o] = 255), any++;
    }
  }
  return any > (W * H) / 5000 ? out : null;
}

/**
 * Mask (picture size, 255 = the object) of what is under the point (x, y in the picture's pixels).
 * The model works on a copy at most 1024 px wide (fast), the mask is scaled back.
 */
export async function selectAt(picture: HTMLCanvasElement, x: number, y: number): Promise<Uint8Array> {
  const m = fullMask(await selectMaskAt(picture, x, y), picture.width, picture.height);
  if (m) return m;
  throw new Error(NOTHING);
}

/**
 * The same as a small mask of the whole picture (0…255, the model's own size): enlarging it to 28 MP in a loop cost
 * the page ~0.6 s per tap (S22) — Borrar draws it enlarged on the GPU instead.
 */
export async function selectMaskAt(picture: HTMLCanvasElement, x: number, y: number): Promise<ByteMask> {
  // Android: the model run natively (lib/nativeVision.ts)
  const n = await nativePhotoMasks(picture, 'tap', MAGIC_TOUCH_URL, x / picture.width, y / picture.height);
  if (n) return n[0];
  let out: ByteMask | null = null;
  let failed = false;
  try {
    out = await selectOnce(picture, x, y);
  } catch (e) {
    console.warn('Leo: MagicTouch', e);
    failed = true;
  }
  if (out) return out;
  // some phones' GPUs give an empty mask, or fail inside MediaPipe ("segmented_masks.size() == …" on Android
  // WebViews): again on the CPU, and the CPU from then on
  if (onGpu || failed) {
    cpuOnly = true;
    onGpu = false;
    seg = null;
    try {
      out = await selectOnce(picture, x, y);
    } catch (e) {
      console.warn('Leo: MagicTouch (CPU)', e);
    }
    if (out) return out;
  }
  throw new Error(NOTHING);
}

/** Tells how the download goes (the first time); selectAt gets everything ready by itself. */
export async function loadMagicTouch(progress?: (p: number) => void): Promise<void> {
  const c = newCanvas(64, 64);
  c.getContext('2d')!.fillRect(0, 0, 64, 64);
  if (!ready && !(await nativePhotoMasks(c, 'tap', MAGIC_TOUCH_URL, 0.5, 0.5, (l, t) => progress?.(t ? l / t : 0)))) await loadWeb(progress);
  ready = true;
}
/** While a tool with «Tocar» opens (Android, model already downloaded): the first tap doesn't wait. */
export const warmMagicTouch = () => void warmPhotoMasks('tap', MAGIC_TOUCH_URL)?.then((r) => r && (ready = true));

async function selectOnce(picture: HTMLCanvasElement, x: number, y: number): Promise<ByteMask | null> {
  const s = await loadWeb();
  const W = picture.width;
  const H = picture.height;
  const k = Math.min(1, 1024 / Math.max(W, H));
  const small = newCanvas(Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k)));
  small.getContext('2d')!.drawImage(picture, 0, 0, small.width, small.height);
  const res = s.segment(small, { keypoint: { x: x / W, y: y / H } });
  const conf = res.confidenceMasks?.[0];
  if (!conf) {
    res.close();
    return null;
  }
  const mw = conf.width;
  const mh = conf.height;
  const f = conf.getAsFloat32Array();
  const data = new Uint8Array(mw * mh);
  let any = 0;
  for (let i = 0; i < data.length; i++) {
    const v = f[i];
    data[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
    if (v > 0.5) any++;
  }
  res.close();
  return any > (mw * mh) / 5000 ? { data, w: mw, h: mh } : null;
}
