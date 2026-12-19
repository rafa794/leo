/**
 * Finds people and common objects in a picture (Google MediaPipe Object Detector with EfficientDet-Lite0, Apache 2.0:
 * 80 kinds of things — person, sports ball, car, dog…). Runs on the device (CPU, WebAssembly; a few tens of ms per
 * small frame), downloaded once (~7 MB). "Seguimiento" uses it to keep its box on the person you chose even when
 * they turn around or something passes in front (lib/tracker.ts).
 */
import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';

export const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite';

export interface Detection {
  /** what it is ("person", "sports ball"…) */
  cat: string;
  score: number;
  /** box in the picture's pixels: centre + size */
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** MediaPipe on the GPU (8 s to answer: some devices never do), else the CPU. Never requires a GPU. */
async function gpuOrCpu<T>(make: (d: 'GPU' | 'CPU') => Promise<T>): Promise<T> {
  try {
    return await Promise.race([make('GPU'), new Promise<never>((_, no) => setTimeout(() => no(new Error('gpu')), 8000))]);
  } catch {
    return make('CPU');
  }
}

let loading: Promise<ObjectDetector> | null = null;
export function ensureDetector(): Promise<ObjectDetector> {
  loading ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe-wasm`);
    // the GPU when there is one, the CPU otherwise (or if the GPU never answers)
    return gpuOrCpu((delegate) =>
      ObjectDetector.createFromOptions(fileset, { baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'IMAGE', scoreThreshold: 0.3, maxResults: 12 }),
    );
  })().catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

export function detect(d: ObjectDetector, image: HTMLCanvasElement): Detection[] {
  return d.detect(image).detections.flatMap((x) => {
    const b = x.boundingBox;
    const c = x.categories[0];
    if (!b || !c) return [];
    return [{ cat: c.categoryName, score: c.score, cx: b.originX + b.width / 2, cy: b.originY + b.height / 2, w: b.width, h: b.height }];
  });
}

function iou(a: { cx: number; cy: number; w: number; h: number }, b: { cx: number; cy: number; w: number; h: number }) {
  const x0 = Math.max(a.cx - a.w / 2, b.cx - b.w / 2);
  const x1 = Math.min(a.cx + a.w / 2, b.cx + b.w / 2);
  const y0 = Math.max(a.cy - a.h / 2, b.cy - b.h / 2);
  const y1 = Math.min(a.cy + a.h / 2, b.cy + b.h / 2);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return inter / Math.max(1e-6, a.w * a.h + b.w * b.h - inter);
}

/**
 * Keeps a tracked path (boxes: n × [cx, cy, w, h, conf]) on the detected thing chosen at `anchor`: where a matching
 * detection exists, the path is moved onto it; in between, the corrections are blended. Returns null when nothing
 * known was under the box at the start (then the plain tracker result stays).
 */
export function fuse(boxes: Float32Array, dets: (Detection[] | undefined)[], anchor: number, followScale: boolean): Float32Array | null {
  const n = boxes.length / 5;
  const box = (i: number) => ({ cx: boxes[i * 5], cy: boxes[i * 5 + 1], w: boxes[i * 5 + 2], h: boxes[i * 5 + 3] });
  // the thing under the box when it was drawn (nearest frame with detections)
  let start = -1;
  for (let k = 0; k < n && start < 0; k++) for (const i of [anchor - k, anchor + k]) if (i >= 0 && i < n && dets[i]?.length && start < 0) start = i;
  if (start < 0) return null;
  const pick0 = dets[start]!.map((d) => ({ d, s: iou(d, box(start)) + (Math.hypot(d.cx - box(start).cx, d.cy - box(start).cy) < box(start).w / 2 ? 0.2 : 0) })).sort((a, b) => b.s - a.s)[0];
  if (!pick0 || pick0.s < 0.2) return null;
  const cat = pick0.d.cat;
  // follow it frame by frame (forwards and backwards), always the same kind of thing, closest to where it was
  const dx = new Float64Array(n).fill(NaN);
  const dy = new Float64Array(n).fill(NaN);
  const ds = new Float64Array(n).fill(NaN);
  const walk = (dir: 1 | -1) => {
    let prev = pick0.d;
    for (let i = start; i >= 0 && i < n; i += dir) {
      const list = dets[i];
      if (!list) continue;
      const b = box(i);
      let best: Detection | null = null;
      let bestS = 0.15;
      for (const d of list) {
        // the same kind of thing; another kind only when it's clearly the same spot (detectors hesitate on blurry
        // or unusual frames: "person" one frame, nothing or something else the next)
        const s = Math.max(iou(d, b), iou(d, prev) * 0.9) - (d.cat === cat ? 0 : 0.35);
        if (s > bestS) (bestS = s), (best = d);
      }
      if (!best) continue;
      prev = best;
      dx[i] = best.cx - b.cx;
      dy[i] = best.cy - b.cy;
      ds[i] = best.w / pick0.d.w;
    }
  };
  walk(1);
  walk(-1);
  // corrections everywhere: linear between frames that had one, held at the ends, then smoothed
  const fill = (a: Float64Array) => {
    const idx = [...a.keys()].filter((i) => !isNaN(a[i]));
    if (!idx.length) return false;
    for (let i = 0; i < n; i++) {
      if (!isNaN(a[i])) continue;
      const r = idx.find((j) => j > i);
      const l = [...idx].reverse().find((j) => j < i);
      if (l === undefined) a[i] = a[r!];
      else if (r === undefined) a[i] = a[l];
      else a[i] = a[l] + ((a[r] - a[l]) * (i - l)) / (r - l);
    }
    const out = Float64Array.from(a);
    for (let i = 0; i < n; i++) {
      let s = 0;
      let c = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) (s += a[j]), c++;
      out[i] = s / c;
    }
    a.set(out);
    return true;
  };
  if (!fill(dx) || !fill(dy)) return null;
  const hasScale = fill(ds);
  const out = Float32Array.from(boxes);
  for (let i = 0; i < n; i++) {
    out[i * 5] += dx[i];
    out[i * 5 + 1] += dy[i];
    if (followScale && hasScale) {
      out[i * 5 + 2] = boxes[start * 5 + 2] * ds[i];
      out[i * 5 + 3] = boxes[start * 5 + 3] * ds[i];
    }
  }
  return out;
}

/* ---------- faces (MediaPipe Face Detector, BlazeFace short range, Apache 2.0, ~0.2 MB, CPU) ---------- */
export const FACE_URL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite';
let faceLoading: Promise<import('@mediapipe/tasks-vision').FaceDetector> | null = null;
export function ensureFaceDetector() {
  faceLoading ??= (async () => {
    const { FaceDetector } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe-wasm`);
    return gpuOrCpu((delegate) => FaceDetector.createFromOptions(fileset, { baseOptions: { modelAssetPath: FACE_URL, delegate }, runningMode: 'IMAGE', minDetectionConfidence: 0.45 }));
  })().catch((e) => {
    faceLoading = null;
    throw e;
  });
  return faceLoading;
}

/** Faces in a picture, as boxes in its pixels (centre + size). */
export function detectFaceBoxes(d: import('@mediapipe/tasks-vision').FaceDetector, image: HTMLCanvasElement): Detection[] {
  return d.detect(image).detections.flatMap((x) => {
    const b = x.boundingBox;
    if (!b) return [];
    return [{ cat: 'face', score: x.categories[0]?.score ?? 1, cx: b.originX + b.width / 2, cy: b.originY + b.height / 2, w: b.width, h: b.height }];
  });
}
