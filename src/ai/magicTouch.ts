/**
 * "Selección inteligente": tap an object and get its outline (MediaPipe Interactive Segmenter, "MagicTouch" model,
 * Apache-2.0, ~6 MB downloaded once). Runs on the device.
 */
import { FilesetResolver, InteractiveSegmenterLegacy as InteractiveSegmenter } from '@mediapipe/tasks-vision';
import { fetchModel } from '../lib/modelCache';
import { MAGIC_TOUCH_URL } from '../lib/aiModels';

let seg: Promise<InteractiveSegmenter> | null = null;

export function loadMagicTouch(progress?: (p: number) => void) {
  seg ??= (async () => {
    const bytes = await fetchModel(MAGIC_TOUCH_URL, (l, t) => progress?.(t ? l / t : 0));
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe-wasm`);
    const make = (delegate: 'GPU' | 'CPU') =>
      InteractiveSegmenter.createFromOptions(fileset, { baseOptions: { modelAssetBuffer: bytes, delegate }, outputCategoryMask: false, outputConfidenceMasks: true });
    // some phones never answer when the GPU is asked for: fall back to the CPU
    return Promise.race([make('GPU'), new Promise<never>((_, no) => setTimeout(() => no(new Error('gpu')), 8000))]).catch(() => make('CPU'));
  })().catch((e) => {
    seg = null;
    throw e;
  });
  return seg;
}

/**
 * Mask (picture size, 255 = the object) of what is under the point (x, y in the picture's pixels).
 * The model works on a copy at most 1024 px wide (fast), the mask is scaled back.
 */
export async function selectAt(picture: HTMLCanvasElement, x: number, y: number): Promise<Uint8Array> {
  const s = await loadMagicTouch();
  const W = picture.width;
  const H = picture.height;
  const k = Math.min(1, 1024 / Math.max(W, H));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(W * k));
  small.height = Math.max(1, Math.round(H * k));
  small.getContext('2d')!.drawImage(picture, 0, 0, small.width, small.height);
  const res = s.segment(small, { keypoint: { x: x / W, y: y / H } });
  const conf = res.confidenceMasks?.[0];
  if (!conf) {
    res.close();
    throw new Error('No se encontró nada ahí');
  }
  const mw = conf.width;
  const mh = conf.height;
  const f = conf.getAsFloat32Array();
  const out = new Uint8Array(W * H);
  for (let py = 0; py < H; py++) {
    const sy = Math.min(mh - 1, Math.floor((py * mh) / H)) * mw;
    for (let px = 0; px < W; px++) if (f[sy + Math.min(mw - 1, Math.floor((px * mw) / W))] > 0.5) out[py * W + px] = 255;
  }
  res.close();
  return out;
}
