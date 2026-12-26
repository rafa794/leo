/**
 * "Retoque" for the photo editor (like Hypic): Piel, Rostro and Maquillaje, automatic from the face landmarks.
 *
 * 1. detectFaces(): MediaPipe Face Landmarker (478 points per face, Apache-2.0), model downloaded once into Cache Storage
 *    (`modelCache.ts`), IMAGE mode, up to 5 faces. GPU delegate first (6 s timeout: it hangs on some Android
 *    WebViews), CPU otherwise.
 * 2. renderRetouch(): everything is relative to each face's size, so a preview copy and the full photo look the same.
 *    - Masks (skin = face oval minus eyes / brows / lips / nostrils, lips, teeth, under-eyes, wrinkle zones, cheeks,
 *      brows) are rasterized once per detection from the landmark polygons, feathered, and cached.
 *    - Colour pass (WebGL2, CPU fallback with the same maths): skin smoothing = frequency separation — the low
 *      frequencies are replaced by a joint-bilateral blur computed on a small copy where the face is ~320 px wide
 *      (edges of eyes, nostrils, glasses stay sharp; spots and blotches fade), and part of the fine detail (pores) is
 *      added back, so the skin doesn't look plastic. Then dark circles, skin brightness, teeth, lips, blush, brows.
 *    - Geometry ("Rostro"): smooth local warps driven by the landmarks (bigger eyes, slimmer face…), written into a
 *      displacement field and drawn by the same warp as "Remodelar" (`liquify.ts`). It runs AFTER the colour pass,
 *      so the masks always sit on the original features.
 */
import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { fetchModel, hasModel, type Progress } from './modelCache';
import { dropWarpGL, Liquify, releaseWarpGL, sourceSize, warpPixels } from './liquify';
import { applyMakeupSteps, runSteps, forgetMakeupMemos, hasMakeup, type MakeupParams } from './makeup';
import { dropMakeupGL, releaseMakeupGL } from './makeupGL';
import type { SkinHint } from './faceArt';
import {
  FACE_OVAL,
  LEFT_BROW,
  LEFT_EYE,
  LEFT_LOWER_LID,
  LIPS_INNER,
  LIPS_OUTER,
  LM,
  NOSE_BASE,
  RIGHT_BROW,
  RIGHT_EYE,
  RIGHT_LOWER_LID,
  SLIM_LEFT,
  SLIM_RIGHT,
  SLIM_WEIGHTS,
  blurRaster,
  centroid,
  dist,
  drawBlob,
  drawCapsule,
  faceFrame,
  faceFromNormalized,
  falloff,
  fillPolygon,
  foreheadOval,
  lerp,
  newRaster,
  polyOf,
  pt,
  scaleFace,
  scalePoly,
  type Face,
  type FaceFrame,
  type Raster,
  type Vec,
} from './faceMesh';
import { freeHands } from './hands';
import { bitmapOffPage } from './bitmapOff';
import { captureLight, lightChangeGL, type LightInputs } from './portraitLightGL';
import { onToolRelease } from './toolMemory';
import type { ChangeLayer } from './nativePhotoSave';
import { copyCanvas, newCanvas, canvasOf, knownPixels, stillPixels } from './canvas';
import { clamp01, smoothstep } from './util';

export type { Face } from './faceMesh';
export { scaleFace } from './faceMesh';

// ───────────────────────────── detection ─────────────────────────────

/** Pinned (versioned) model path: the cached copy is keyed by this URL. */
export const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
export const isFaceModelCached = async () => (await import('./nativeVision')).nativeFacesHere() || hasModel(FACE_MODEL_URL);

let landmarker: Promise<{ lm: FaceLandmarker; gpu: boolean }> | null = null;

const timeout = <T>(p: Promise<T>, ms: number, onLate: (v: T) => void) =>
  new Promise<T>((res, rej) => {
    let done = false;
    const t = setTimeout(() => {
      done = true;
      rej(new Error('timeout'));
    }, ms);
    p.then(
      (v) => (done ? onLate(v) : (clearTimeout(t), res(v))),
      (e) => (done ? undefined : (clearTimeout(t), rej(e))),
    );
  });

async function createLandmarker(onProgress?: Progress, forceCPU = false) {
  const [{ FilesetResolver, FaceLandmarker }, model] = await Promise.all([
    import('@mediapipe/tasks-vision'),
    fetchModel(FACE_MODEL_URL, onProgress),
  ]);
  const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe-wasm`);
  const make = (delegate: 'GPU' | 'CPU') =>
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate },
      runningMode: 'IMAGE',
      numFaces: 5,
      minFaceDetectionConfidence: 0.4,
      minFacePresenceConfidence: 0.4,
    });
  if (!forceCPU) {
    try {
      return { lm: await timeout(make('GPU'), 6000, (late) => late.close()), gpu: true };
    } catch {
      /* GPU delegate missing or hung: CPU */
    }
  }
  try {
    return { lm: await make('CPU'), gpu: false };
  } catch (e) {
    console.warn('face landmarker', e);
    throw new Error('No se pudo cargar el detector de caras');
  }
}

/** Downloads (once) and starts the face detector. onProgress gets the model download bytes. */
function loadFaceDetector(onProgress?: Progress) {
  if (!landmarker) {
    landmarker = createLandmarker(onProgress);
    landmarker.catch(() => (landmarker = null));
  }
  return landmarker;
}

type Img = HTMLCanvasElement | HTMLImageElement | ImageBitmap;

/** Draws part of a picture (sx, sy, sw × sh) into a new canvas of dw × dh. */
function crop(img: Img, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number) {
  const c = newCanvas(Math.max(1, Math.round(dw)), Math.max(1, Math.round(dh)));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

/** Runs the landmarker; if the GPU delegate loaded but can't run here, goes on with the CPU from then on. */
async function runDetect(input: HTMLCanvasElement | HTMLImageElement | ImageBitmap, onProgress?: Progress) {
  // Android: MediaPipe Tasks for Android on the phone's GPU, same model and options (lib/nativeVision.ts); null → web
  const { nativeFaceLandmarks } = await import('./nativeVision');
  const native = await nativeFaceLandmarks(input, FACE_MODEL_URL, onProgress);
  if (native) return native;
  const det = await loadFaceDetector(onProgress);
  try {
    return det.lm.detect(input).faceLandmarks;
  } catch (e) {
    if (!det.gpu) throw e;
    det.lm.close();
    landmarker = createLandmarker(undefined, true);
    return (await landmarker).lm.detect(input).faceLandmarks;
  }
}

/** The raw landmarks (normalized 0…1) of the faces in a small picture, no tiling: for per-frame video analysis. */
export const detectLandmarks = (img: HTMLCanvasElement | ImageBitmap, onProgress?: Progress) =>
  runDetect(img, onProgress).then((l) => l.filter((f) => f.length >= 468));

/** Two detections of the same face (tiles overlap): their centres are closer than half the bigger one. */
export const sameFace = (a: Face['box'], b: Face['box']) =>
  Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2) < 0.5 * Math.max(a.w, b.w);

/** Overlapping square tiles (1/div of the short side, 50 % overlap) covering a w × h picture. */
export function tiles(w: number, h: number, div = 2) {
  const side = Math.min(w, h) / div, step = side / 2;
  const pos = (len: number) => {
    const out: number[] = [];
    for (let p = 0; p + side < len - 1; p += step) out.push(p);
    out.push(len - side);
    return out;
  };
  return pos(h).flatMap((y) => pos(w).map((x) => ({ x, y, side })));
}

/**
 * Finds up to 5 faces. Landmarks come back in pixels of `img` (its natural size), biggest face first.
 * Faces too small for the detector on the whole picture (full-body shots, groups) are looked for again in
 * overlapping tiles. Returns [] when there is no face. Throws (Spanish message) when the model can't be downloaded
 * or started.
 */
export async function detectFaces(img: Img, onProgress?: Progress): Promise<Face[]> {
  const [w, h] = sourceSize(img);
  // the detector works on small crops anyway: big photos are shrunk first (faster, same landmarks)
  const k = 2048 / Math.max(w, h);
  const input = k < 1 ? crop(img, 0, 0, w, h, w * k, h * k) : img;
  let faces = (await runDetect(input, onProgress)).filter((l) => l.length >= 468).map((l) => faceFromNormalized(l, w, h));
  // second try, tile by tile (halves, then quarters of the short side): for each face, keep the tile where it sits
  // furthest from the tile's edges
  for (const div of [2, 4]) {
    if (faces.length || Math.min(w, h) / div < 192) break;
    const found: { f: Face; margin: number }[] = [];
    for (const t of tiles(w, h, div)) {
      const lms = await runDetect(crop(img, t.x, t.y, t.side, t.side, 768, 768));
      for (const l of lms) {
        if (l.length < 468) continue;
        const f = faceFromNormalized(
          l.map((p) => ({ x: (t.x + p.x * t.side) / w, y: (t.y + p.y * t.side) / h })),
          w,
          h,
        );
        const b = f.box;
        const margin = Math.min(b.x - t.x, b.y - t.y, t.x + t.side - b.x - b.w, t.y + t.side - b.y - b.h) / Math.max(1, b.w);
        const dup = found.findIndex((o) => sameFace(o.f.box, b));
        if (dup < 0) found.push({ f, margin });
        else if (margin > found[dup].margin) found[dup] = { f, margin };
      }
    }
    faces = found.map((o) => o.f).slice(0, 5);
  }
  return faces.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
}

/**
 * The same face found again on a square crop around it at `side` px (the landmarker needs the whole face, so the crop is
 * the box × 1.8): sharper points for a zoomed-in studio. Falls back to `f` when the crop finds nothing near it.
 */
export async function refineFace(img: Img, f: Face, side = 1024): Promise<Face> {
  const [w, h] = sourceSize(img);
  const b = f.box, s = Math.min(Math.max(b.w, b.h) * 1.8, Math.max(w, h));
  const x = b.x + b.w / 2 - s / 2, y = b.y + b.h / 2 - s / 2;
  const lms = (await runDetect(crop(img, x, y, s, s, side, side))).filter((l) => l.length >= 468);
  const all = lms.map((l) => faceFromNormalized(l.map((p) => ({ x: (x + p.x * s) / w, y: (y + p.y * s) / h })), w, h));
  return all.find((o) => sameFace(o.box, b)) ?? f;
}

/**
 * The faces of a w × h photo from its file, off the page (MediaPipe native on Android, `nativeFaceLandmarksOf`): for work
 * nobody waits for. Null = not here, or none found (the caller runs `detectFaces`, which also tries tiles).
 */
export async function detectFacesOffPage(file: Blob, w: number, h: number): Promise<Face[] | null> {
  const { nativeFaceLandmarksOf } = await import('./nativeVision');
  const lms = await nativeFaceLandmarksOf(file, FACE_MODEL_URL);
  const faces = lms?.filter((l) => l.length >= 468).map((l) => faceFromNormalized(l, w, h));
  return faces?.length ? faces.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h) : null;
}

// ───────────────────────────── parameters ─────────────────────────────

export interface RetouchParams extends MakeupParams {
  // Piel (0…1, brighten −1…1)
  /** Skin smoothing that keeps pores and edges. */
  smooth?: number;
  /** Extra smoothing under the eyes and on the nose-to-mouth folds. */
  wrinkles?: number;
  /** Lightens and warms the under-eye area. */
  darkCircles?: number;
  /** Teeth whitening (only bright, low-saturation pixels inside the mouth). */
  whiten?: number;
  /** Skin brightness (−1 darker … 1 brighter). */
  brighten?: number;
  // Rostro (−1…1, 0 = unchanged)
  /** + slimmer cheeks / jaw, − wider. */
  slimFace?: number;
  /** + longer chin, − shorter. */
  chin?: number;
  /** + higher forehead, − lower. */
  forehead?: number;
  /** + bigger eyes, − smaller. */
  eyes?: number;
  /** + wider nose, − narrower. */
  nose?: number;
  /** + bigger mouth, − smaller. */
  mouth?: number;
  /** + mouth corners up (smile), − down. */
  smile?: number;
  // Maquillaje (0…1; lips, liner, lashes… are in MakeupParams, drawn by makeup.ts)
  blush?: number;
  blushColor?: string;
  /** Darkens / defines the eyebrows. */
  brows?: number;
  // 0.1.11, like phone portrait editors (all optional; −1…1 geometry, 0…1 colour / light)
  /** Removes small dark / red spots on the skin (0…1). */
  acne?: number;
  /** + lifts and tightens the area under the chin. */
  doubleChin?: number;
  head?: number;
  faceSize?: number;
  faceWidth?: number;
  cheekbones?: number;
  temples?: number;
  jaw?: number;
  browHeight?: number;
  browTilt?: number;
  browDistance?: number;
  eyeDistance?: number;
  eyeHeight?: number;
  eyeTilt?: number;
  noseSize?: number;
  noseLength?: number;
  noseBridge?: number;
  noseTip?: number;
  lipThick?: number;
  lipWidth?: number;
  lipHeight?: number;
  // "Luz IA" (0…1), applied after the retouch by applyLight()
  flash?: number;
  backlight?: number;
  hairGlow?: number;
}

/** "Retrato IA": a natural one-tap beautify. */
export const RETOUCH_PRESET_AUTO: RetouchParams = {
  smooth: 0.55,
  wrinkles: 0.35,
  darkCircles: 0.35,
  whiten: 0.3,
  brighten: 0.12,
  slimFace: 0.15,
  eyes: 0.12,
  nose: -0.1,
  lips: 0.15,
  lipsColor: '#c25563',
  blush: 0.12,
  blushColor: '#e8767c',
  brows: 0.1,
};

const DEFAULT_BLUSH_COLOR = '#e8767c';

const GEOMETRY = ['slimFace', 'chin', 'forehead', 'eyes', 'nose', 'mouth', 'smile', 'doubleChin', 'head', 'faceSize', 'faceWidth', 'cheekbones', 'temples', 'jaw', 'browHeight', 'browTilt', 'browDistance', 'eyeDistance', 'eyeHeight', 'eyeTilt', 'noseSize', 'noseLength', 'noseBridge', 'noseTip', 'lipThick', 'lipWidth', 'lipHeight'] as const;
const COLOUR = ['smooth', 'wrinkles', 'darkCircles', 'whiten', 'brighten', 'blush', 'brows', 'acne'] as const;
const v = (p: RetouchParams, k: keyof RetouchParams, lo = 0) => Math.max(lo, Math.min(1, Number(p[k]) || 0));
export const hasGeometry = (p: RetouchParams) => GEOMETRY.some((k) => v(p, k, -1) !== 0);
const hasColour = (p: RetouchParams) => COLOUR.some((k) => v(p, k, -1) !== 0);

function hexToRgb(hex: string | undefined, fallback: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '') ?? /^#?([0-9a-f]{6})$/i.exec(fallback)!;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ───────────────────────────── masks ─────────────────────────────

/**
 * Feathered masks for all faces, in the faces' own picture pixels (so any render size can use them).
 * a = skin, lips, teeth, under-eyes; b = wrinkle zones, blush, brows, face size (√(face width / picture width)).
 */
interface FaceMasks {
  x0: number;
  y0: number;
  s: number;
  w: number;
  h: number;
  a: Uint8Array;
  b: Uint8Array;
  /** picture size the coordinates refer to */
  picW: number;
  picH: number;
  /** widest face / picture width */
  maxFace: number;
}

const maskCache = new WeakMap<readonly Face[], FaceMasks>();

/** Polygon of the band under an eye: from just under the lower lid down to the top of the cheek. */
function underEyeBand(f: Face, lid: readonly number[], fr: FaceFrame, top: number, bottom: number): number[] {
  const pts = lid.map((i) => pt(f, i));
  const ew = dist(pts[0], pts[pts.length - 1]);
  const c = lerp(pts[0], pts[pts.length - 1], 0.5);
  const off = (p: Vec, k: number, spread: number) => ({
    x: c.x + (p.x - c.x) * spread + fr.down.x * k * ew,
    y: c.y + (p.y - c.y) * spread + fr.down.y * k * ew,
  });
  const upper = pts.map((p) => off(p, top, 1));
  const lower = pts.map((p) => off(p, bottom, 1.1)).reverse();
  return [...upper, ...lower].flatMap((p) => [p.x, p.y]);
}

/** Cheek centre for blush: under the eye, a bit more than halfway down to the mouth corner, slightly outwards. */
function cheekCenter(f: Face, fr: FaceFrame, side: 'right' | 'left'): Vec {
  const e = pt(f, side === 'right' ? LM.rightEyeBottom : LM.leftEyeBottom);
  const m = pt(f, side === 'right' ? LM.mouthRight : LM.mouthLeft);
  const along = ((m.x - e.x) * fr.down.x + (m.y - e.y) * fr.down.y) * 0.5;
  const out = (side === 'right' ? -1 : 1) * 0.03 * fr.w;
  return { x: e.x + fr.down.x * along + fr.right.x * out, y: e.y + fr.down.y * along + fr.right.y * out };
}

export function buildMasks(faces: readonly Face[]): FaceMasks | null {
  const g = buildMasksSteps(faces);
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
  }
}
/** buildMasks in steps (a save: the shapes, then each feather, ~10 ms each on the S22; ~90 ms in one go) */
function* buildMasksSteps(faces: readonly Face[]): Generator<void, FaceMasks | null> {
  if (!faces.length) return null;
  const cached = maskCache.get(faces);
  if (cached) return cached;
  const picW = faces[0].width, picH = faces[0].height;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, minW = Infinity, maxW = 0;
  const frames = faces.map(faceFrame);
  faces.forEach((f, i) => {
    const m = 0.35 * frames[i].w;
    x0 = Math.min(x0, f.box.x - m);
    y0 = Math.min(y0, f.box.y - m);
    x1 = Math.max(x1, f.box.x + f.box.w + m);
    y1 = Math.max(y1, f.box.y + f.box.h + m);
    minW = Math.min(minW, frames[i].w);
    maxW = Math.max(maxW, frames[i].w);
  });
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(picW, Math.ceil(x1));
  y1 = Math.min(picH, Math.ceil(y1));
  // the smallest face gets ~240 mask px across, within a 1200 px mask
  const s = Math.min(4, 240 / minW, 1200 / Math.max(1, x1 - x0), 1200 / Math.max(1, y1 - y0));
  const mw = Math.max(1, Math.ceil((x1 - x0) * s)), mh = Math.max(1, Math.ceil((y1 - y0) * s));
  const R = () => newRaster(mw, mh, x0, y0, s);
  const skin = R(), lips = R(), teeth = R(), under = R(), wrk = R(), blush = R(), brows = R(), size = R();
  // 1) positive shapes for every face, 2) holes, 3) feather (blur radius relative to the biggest face)
  faces.forEach((f, i) => {
    const fr = frames[i];
    fillPolygon(skin, scalePoly(polyOf(f, FACE_OVAL), 0.95), 255);
    fillPolygon(skin, scalePoly(foreheadOval(f, 0.35), 0.95), 200); // more of a high forehead (the bilateral keeps the hairline)
    fillPolygon(size, scalePoly(polyOf(f, FACE_OVAL), 1.45), Math.round(Math.sqrt(fr.w / picW) * 255));
    fillPolygon(lips, polyOf(f, LIPS_OUTER), 255);
    fillPolygon(teeth, scalePoly(polyOf(f, LIPS_INNER), 1.02), 255);
    for (const lid of [RIGHT_LOWER_LID, LEFT_LOWER_LID]) {
      fillPolygon(under, underEyeBand(f, lid, fr, 0.2, 0.62), 255);
      fillPolygon(wrk, underEyeBand(f, lid, fr, 0.18, 0.75), 255);
    }
    // nose-to-mouth folds, a little outside the line from the nose wing to the mouth corner
    for (const side of [-1, 1] as const) {
      const wing = pt(f, side < 0 ? LM.rightWing : LM.leftWing), mouth = pt(f, side < 0 ? LM.mouthRight : LM.mouthLeft);
      const o = (k: number) => ({ x: fr.right.x * side * k * fr.w, y: fr.right.y * side * k * fr.w });
      const a = { x: wing.x + o(0.035).x, y: wing.y + o(0.035).y };
      const b = { x: mouth.x + o(0.045).x + fr.down.x * 0.04 * fr.w, y: mouth.y + o(0.045).y + fr.down.y * 0.04 * fr.w };
      drawCapsule(wrk, a, b, 0.03 * fr.w);
    }
    for (const side of ['right', 'left'] as const) drawBlob(blush, cheekCenter(f, fr, side), fr.right, 0.13 * fr.w, 0.085 * fr.w);
    fillPolygon(brows, scalePoly(polyOf(f, RIGHT_BROW), 1.15), 255);
    fillPolygon(brows, scalePoly(polyOf(f, LEFT_BROW), 1.15), 255);
  });
  faces.forEach((f) => {
    for (const eye of [RIGHT_EYE, LEFT_EYE]) {
      fillPolygon(skin, scalePoly(polyOf(f, eye), 1.4), 0, 'min');
      fillPolygon(under, scalePoly(polyOf(f, eye), 1.15), 0, 'min');
      fillPolygon(wrk, scalePoly(polyOf(f, eye), 1.15), 0, 'min');
    }
    for (const brow of [RIGHT_BROW, LEFT_BROW]) fillPolygon(skin, scalePoly(polyOf(f, brow), 1.25), 0, 'min');
    fillPolygon(skin, scalePoly(polyOf(f, LIPS_OUTER), 1.12), 0, 'min');
    fillPolygon(wrk, scalePoly(polyOf(f, LIPS_OUTER), 1.08), 0, 'min');
    fillPolygon(lips, scalePoly(polyOf(f, LIPS_INNER), 1.04), 0, 'min');
    fillPolygon(skin, scalePoly(polyOf(f, NOSE_BASE), 1.1), 110, 'mul');
  });
  const fw = maxW * s; // biggest face, mask pixels
  const feathers: [Raster, number][] = [[skin, 0.022 * fw], [lips, Math.max(1, 0.008 * fw)], [teeth, Math.max(1, 0.005 * fw)], [under, 0.03 * fw], [wrk, 0.022 * fw], [blush, 0.02 * fw], [brows, Math.max(1, 0.01 * fw)]];
  for (const [r, rad] of feathers) {
    yield;
    blurRaster(r, rad);
  }
  yield;
  const n = mw * mh, a = new Uint8Array(n * 4), b = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    a[i * 4] = skin.data[i];
    a[i * 4 + 1] = lips.data[i];
    a[i * 4 + 2] = teeth.data[i];
    a[i * 4 + 3] = under.data[i];
    b[i * 4] = wrk.data[i];
    b[i * 4 + 1] = blush.data[i];
    b[i * 4 + 2] = brows.data[i];
    b[i * 4 + 3] = size.data[i];
  }
  const out: FaceMasks = { x0, y0, s, w: mw, h: mh, a, b, picW, picH, maxFace: maxW / picW };
  maskCache.set(faces, out);
  return out;
}

/** One channel of the masks as a Raster (tests / debugging). ch: 0…3 of a, 4…7 of b. */
export function maskChannel(m: FaceMasks, ch: number): Raster {
  const src = ch < 4 ? m.a : m.b, c = ch % 4;
  const r = newRaster(m.w, m.h, m.x0, m.y0, m.s);
  for (let i = 0; i < r.data.length; i++) r.data[i] = src[i * 4 + c];
  return r;
}

// ───────────────────────────── geometry ("Rostro") ─────────────────────────────

interface WarpOp {
  c: Vec;
  /** ellipse radii along the face's right / down axes */
  rx: number;
  ry: number;
  /** 'move': the content moves by t; 'scale': the content grows by k around c (k < 0 shrinks) */
  kind: 'move' | 'scale';
  t?: Vec;
  k?: number;
  /** scale only along the face's right axis (nose) */
  lateral?: boolean;
  /** scale only along the face's down axis (lip thickness) */
  vertical?: boolean;
  /** moves in the same group are blended (partition of unity) so overlapping anchors never add up */
  group?: number;
}

/**
 * The landmark warps of one face as a backward offset e(p) (the picture is read at p + e(p)), plus the box it can
 * touch. Pure (no DOM): unit-tested.
 */
export function faceWarp(f: Face, p: RetouchParams) {
  const fr = faceFrame(f);
  const W = fr.w, H = fr.h, D = fr.down, Rt = fr.right;
  const ops: WarpOp[] = [];
  const add = (a: Vec, b: Vec, k: number) => ({ x: a.x + b.x * k, y: a.y + b.y * k });
  const slim = v(p, 'slimFace', -1);
  if (slim) {
    SLIM_RIGHT.forEach((i, n) => ops.push({ kind: 'move', c: pt(f, i), rx: 0.3 * W, ry: 0.3 * W, t: { x: Rt.x * 0.06 * W * slim * SLIM_WEIGHTS[n], y: Rt.y * 0.06 * W * slim * SLIM_WEIGHTS[n] }, group: 1 }));
    SLIM_LEFT.forEach((i, n) => ops.push({ kind: 'move', c: pt(f, i), rx: 0.3 * W, ry: 0.3 * W, t: { x: -Rt.x * 0.06 * W * slim * SLIM_WEIGHTS[n], y: -Rt.y * 0.06 * W * slim * SLIM_WEIGHTS[n] }, group: 2 }));
  }
  const chin = v(p, 'chin', -1);
  if (chin) ops.push({ kind: 'move', c: add(pt(f, LM.chin), D, 0.05 * W), rx: 0.45 * W, ry: 0.3 * W, t: { x: D.x * 0.08 * H * chin, y: D.y * 0.08 * H * chin } });
  const fh = v(p, 'forehead', -1);
  // the hairline only: the area sits ABOVE the top of the mesh and is short, so the eyebrows (≈ 0.35 W lower) stay put
  if (fh) ops.push({ kind: 'move', c: add(pt(f, LM.foreheadTop), D, -0.06 * W), rx: 0.6 * W, ry: 0.22 * W, t: { x: -D.x * 0.08 * H * fh, y: -D.y * 0.08 * H * fh } });
  const eyes = v(p, 'eyes', -1);
  if (eyes) {
    const hasIris = f.points.length >= 478 * 2;
    for (const [eye, outer, inner, iris] of [
      [RIGHT_EYE, LM.rightEyeOuter, LM.rightEyeInner, LM.rightIris],
      [LEFT_EYE, LM.leftEyeOuter, LM.leftEyeInner, LM.leftIris],
    ] as const) {
      const ew = dist(pt(f, outer), pt(f, inner));
      const c = hasIris ? lerp(pt(f, iris), centroid(f, eye), 0.5) : centroid(f, eye);
      ops.push({ kind: 'scale', c, rx: 1.05 * ew, ry: 1.05 * ew, k: 0.2 * eyes });
    }
  }
  const nose = v(p, 'nose', -1);
  if (nose) {
    const a = pt(f, LM.rightWing), b = pt(f, LM.leftWing), nw = dist(a, b);
    ops.push({ kind: 'scale', c: lerp(lerp(a, b, 0.5), pt(f, LM.noseTip), 0.3), rx: 0.85 * nw, ry: 1.3 * nw, k: 0.25 * nose, lateral: true });
  }
  const mouthCorners = [pt(f, LM.mouthRight), pt(f, LM.mouthLeft)];
  const mw = dist(mouthCorners[0], mouthCorners[1]);
  const mouth = v(p, 'mouth', -1);
  if (mouth) ops.push({ kind: 'scale', c: centroid(f, LIPS_OUTER), rx: 0.75 * mw, ry: 0.6 * mw, k: 0.18 * mouth });
  const smile = v(p, 'smile', -1);
  if (smile)
    mouthCorners.forEach((c, n) => {
      const out = n === 0 ? -1 : 1;
      ops.push({ kind: 'move', c, rx: 0.4 * mw, ry: 0.4 * mw, t: { x: (-D.x * 0.1 + Rt.x * out * 0.03) * mw * smile, y: (-D.y * 0.1 + Rt.y * out * 0.03) * mw * smile } });
    });
  // ---- 0.1.11 ----
  const mv = (c: Vec, rx: number, ry: number, tx: number, ty: number) => ops.push({ kind: 'move', c, rx, ry, t: { x: Rt.x * tx + D.x * ty, y: Rt.y * tx + D.y * ty } });
  const sc = (c: Vec, rx: number, ry: number, k: number, axis?: 'lateral' | 'vertical') => ops.push({ kind: 'scale', c, rx, ry, k, lateral: axis === 'lateral', vertical: axis === 'vertical' });
  const mid = lerp(pt(f, LM.betweenEyes), pt(f, LM.noseTip), 0.4);
  const head = v(p, 'head', -1);
  if (head) sc(lerp(mid, pt(f, LM.foreheadTop), 0.25), 0.95 * W, 1.15 * H, 0.14 * head);
  const fs = v(p, 'faceSize', -1);
  if (fs) sc(mid, 0.72 * W, 0.85 * H, 0.12 * fs);
  const fw = v(p, 'faceWidth', -1);
  if (fw) sc(mid, 0.75 * W, 0.7 * H, 0.14 * fw, 'lateral');
  // paired points: the subject's right side moves along +right to go inwards (like slimFace)
  const pair = (r: number, l: number, amt: number, rad: number, dy = 0) => {
    if (!amt) return;
    mv(pt(f, r), rad * W, rad * W, 0.05 * W * amt, dy * amt);
    mv(pt(f, l), rad * W, rad * W, -0.05 * W * amt, dy * amt);
  };
  // cheekbones: the outline at its widest (points 234 / 454, the zygomatic arch), a tall soft area kept away from the
  // eyes — 116 / 345 sat right under the eyes and closed the eye area instead
  const cbk = v(p, 'cheekbones', -1);
  if (cbk)
    for (const [i, side] of [[LM.rightCheekSide, 1], [LM.leftCheekSide, -1]] as const) {
      const c = add(pt(f, i), Rt, side * 0.025 * W);
      mv(add(c, D, 0.02 * H), 0.15 * W, 0.2 * H, side * 0.055 * W * cbk, 0);
    }
  pair(21, 251, v(p, 'temples', -1), 0.2);
  pair(172, 397, v(p, 'jaw', -1), 0.24);
  const dc = v(p, 'doubleChin', -1);
  if (dc) mv(add(pt(f, LM.chin), D, 0.14 * W), 0.42 * W, 0.2 * W, 0, -0.06 * H * dc);
  const BROW_R = [70, 63, 105, 66, 107], BROW_L = [300, 293, 334, 296, 336];
  const bw = dist(pt(f, 70), pt(f, 107)) || 0.25 * W;
  const bh = v(p, 'browHeight', -1);
  const bt = v(p, 'browTilt', -1);
  const bd = v(p, 'browDistance', -1);
  for (const [ids, side] of [[BROW_R, 1], [BROW_L, -1]] as const) {
    const c = centroid(f, ids);
    if (bh) mv(c, 0.8 * bw, 0.55 * bw, 0, -0.12 * bw * bh);
    if (bd) mv(c, 0.8 * bw, 0.6 * bw, -side * 0.1 * bw * bd, 0);
    if (bt) mv(pt(f, ids[0]), 0.45 * bw, 0.4 * bw, 0, -0.1 * bw * bt);
  }
  const ed = v(p, 'eyeDistance', -1);
  const eh = v(p, 'eyeHeight', -1);
  const et = v(p, 'eyeTilt', -1);
  for (const [eye, outer, inner, side] of [[RIGHT_EYE, LM.rightEyeOuter, LM.rightEyeInner, 1], [LEFT_EYE, LM.leftEyeOuter, LM.leftEyeInner, -1]] as const) {
    const ew = dist(pt(f, outer), pt(f, inner));
    const c = centroid(f, eye);
    if (ed) mv(c, 1.1 * ew, 0.9 * ew, -side * 0.1 * ew * ed, 0);
    if (eh) mv(c, 1.1 * ew, 0.9 * ew, 0, -0.1 * ew * eh);
    if (et) mv(pt(f, outer), 0.6 * ew, 0.5 * ew, 0, -0.08 * ew * et);
  }
  {
    const a = pt(f, LM.rightWing), b = pt(f, LM.leftWing), nw = dist(a, b);
    const nc = lerp(lerp(a, b, 0.5), pt(f, LM.noseTip), 0.3);
    const ns = v(p, 'noseSize', -1);
    if (ns) sc(nc, 0.9 * nw, 1.4 * nw, 0.18 * ns);
    const nl = v(p, 'noseLength', -1);
    if (nl) mv(pt(f, LM.noseTip), 0.7 * nw, 0.6 * nw, 0, 0.12 * nw * nl);
    const nb = v(p, 'noseBridge', -1);
    if (nb) sc(pt(f, 6), 0.45 * nw, 1.1 * nw, 0.3 * nb, 'lateral');
    const nt = v(p, 'noseTip', -1);
    if (nt) sc(pt(f, LM.noseTip), 0.45 * nw, 0.45 * nw, 0.25 * nt);
  }
  {
    const mc = centroid(f, LIPS_OUTER);
    const lt = v(p, 'lipThick', -1);
    if (lt) sc(mc, 0.75 * mw, 0.55 * mw, 0.25 * lt, 'vertical');
    const lw = v(p, 'lipWidth', -1);
    if (lw) sc(mc, 0.8 * mw, 0.5 * mw, 0.18 * lw, 'lateral');
    const lh = v(p, 'lipHeight', -1);
    if (lh) mv(mc, 0.8 * mw, 0.55 * mw, 0, -0.1 * mw * lh);
  }
  // the box every op can reach
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, reach = 0;
  for (const o of ops) {
    const r = Math.max(o.rx, o.ry);
    x0 = Math.min(x0, o.c.x - r);
    y0 = Math.min(y0, o.c.y - r);
    x1 = Math.max(x1, o.c.x + r);
    y1 = Math.max(y1, o.c.y + r);
    reach = Math.max(reach, o.t ? Math.hypot(o.t.x, o.t.y) : Math.abs(o.k ?? 0) * r);
  }
  const groups = new Map<number, { x: number; y: number; w: number }>();
  const offset = (x: number, y: number, e: { x: number; y: number }) => {
    e.x = e.y = 0;
    groups.clear();
    for (const o of ops) {
      const dx = x - o.c.x, dy = y - o.c.y;
      const u = (dx * Rt.x + dy * Rt.y) / o.rx, w2 = (dx * D.x + dy * D.y) / o.ry;
      const w = falloff(Math.sqrt(u * u + w2 * w2));
      if (w <= 0) continue;
      if (o.kind === 'move') {
        if (o.group) {
          const g = groups.get(o.group) ?? { x: 0, y: 0, w: 0 };
          g.x += o.t!.x * w;
          g.y += o.t!.y * w;
          g.w += w;
          groups.set(o.group, g);
        } else {
          e.x -= o.t!.x * w;
          e.y -= o.t!.y * w;
        }
      } else if (o.lateral) {
        const along = dx * Rt.x + dy * Rt.y;
        e.x -= Rt.x * along * o.k! * w;
        e.y -= Rt.y * along * o.k! * w;
      } else if (o.vertical) {
        const along = dx * D.x + dy * D.y;
        e.x -= D.x * along * o.k! * w;
        e.y -= D.y * along * o.k! * w;
      } else {
        e.x -= dx * o.k! * w;
        e.y -= dy * o.k! * w;
      }
    }
    for (const g of groups.values()) {
      const n = Math.max(1, g.w);
      e.x -= g.x / n;
      e.y -= g.y / n;
    }
  };
  return { ops: ops.length, box: { x0, y0, x1, y1 }, reach, offset };
}

/** The displacement field of all faces' "Rostro" settings, for a picture of w × h (faces in those pixels). */
export function geometryField(faces: readonly Face[], p: RetouchParams, w: number, h: number, quick = false): Liquify | null {
  if (!hasGeometry(p)) return null;
  // `quick` (a moving slider): the moves are smooth, a grid of ~130 steps is enough to see them
  const liq = new Liquify(w, h, Math.max(2, Math.ceil(Math.max(w, h) / (quick ? 130 : 400))));
  for (const f of faces) {
    const fw = faceWarp(scaleFace(f, w, h), p);
    if (!fw.ops) continue;
    liq.compose(fw.box.x0, fw.box.y0, fw.box.x1, fw.box.y1, fw.offset, fw.reach * 1.5);
  }
  return liq;
}

// ───────────────────────────── colour maths (shared by the CPU path; mirrored in GLSL) ─────────────────────────────

const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;
function setLum(c: number[], l: number, o: number[]) {
  const d = l - lum(c[0], c[1], c[2]);
  let r = c[0] + d, g = c[1] + d, b = c[2] + d;
  const L = lum(r, g, b), n = Math.min(r, g, b), x = Math.max(r, g, b);
  if (n < 0) {
    const k = L / Math.max(1e-6, L - n);
    r = L + (r - L) * k;
    g = L + (g - L) * k;
    b = L + (b - L) * k;
  }
  if (x > 1) {
    const k = (1 - L) / Math.max(1e-6, x - L);
    r = L + (r - L) * k;
    g = L + (g - L) * k;
    b = L + (b - L) * k;
  }
  o[0] = r;
  o[1] = g;
  o[2] = b;
}

interface Shade {
  smooth: number;
  wrinkles: number;
  dark: number;
  whiten: number;
  bright: number;
  blush: number;
  brows: number;
  blushC: number[];
  acne: number;
}
const shadeParams = (p: RetouchParams): Shade => ({
  smooth: v(p, 'smooth'),
  wrinkles: v(p, 'wrinkles'),
  dark: v(p, 'darkCircles'),
  whiten: v(p, 'whiten'),
  bright: v(p, 'brighten', -1),
  blush: v(p, 'blush'),
  brows: 0, // «Definir» is drawn by the brow engine with the makeup (faceArt.ts: tints her hairs, fills the gaps)
  blushC: hexToRgb(p.blushColor, DEFAULT_BLUSH_COLOR),
  acne: v(p, 'acne'),
});

/**
 * One pixel of the colour pass. col: 0…1 rgb (changed in place). a, b: the masks (0…1). base: the bilateral-smoothed
 * low frequencies, low: the plain low frequencies at the same scale (col − low = pores and fine detail).
 */
export function shadePixel(col: number[], a: number[], b: number[], base: number[], low: number[], P: Shade) {
  // granos: a spot darker / redder than the skin around it takes the smoothed skin's colour
  const ac = P.acne * a[0];
  if (ac > 0) {
    const d = lum(low[0], low[1], low[2]) - lum(col[0], col[1], col[2]);
    const red = col[0] - (col[1] + col[2]) / 2 - (low[0] - (low[1] + low[2]) / 2);
    const w = ac * smoothstep(0.01, 0.06, d + red * 0.6);
    for (let c = 0; c < 3; c++) col[c] += (base[c] - col[c]) * w;
  }
  const sm = clamp01(P.smooth * a[0] * 0.9 + P.wrinkles * b[0] + 0.4 * P.dark * a[3]);
  if (sm > 0) {
    const keep = 0.5 - 0.3 * clamp01(P.wrinkles * b[0] * 1.5);
    for (let c = 0; c < 3; c++) col[c] += (clamp01(base[c] + (col[c] - low[c]) * keep) - col[c]) * sm;
  }
  const dk = P.dark * a[3];
  if (dk > 0) {
    const l = lum(col[0], col[1], col[2]);
    for (let c = 0; c < 3; c++) col[c] += (1 - col[c]) * 0.3 * dk * (1 - l);
    col[0] += 0.02 * dk;
    col[1] += 0.005 * dk;
    col[2] -= 0.02 * dk;
  }
  const br = P.bright * a[0];
  if (br !== 0) {
    const g = Math.pow(2, -0.5 * br);
    for (let c = 0; c < 3; c++) col[c] = Math.pow(clamp01(col[c]), g);
  }
  const th = P.whiten * a[2];
  if (th > 0) {
    const l = lum(col[0], col[1], col[2]);
    const mx = Math.max(col[0], col[1], col[2]), mn = Math.min(col[0], col[1], col[2]);
    const sat = mx > 0 ? (mx - mn) / mx : 0;
    const w = th * smoothstep(0.22, 0.42, l) * (1 - smoothstep(0.3, 0.55, sat));
    for (let c = 0; c < 3; c++) {
      col[c] += (l - col[c]) * 0.75 * w;
      col[c] += (1 - col[c]) * 0.3 * w;
    }
  }
  const t = [0, 0, 0];
  const bl = P.blush * b[1] * Math.min(1, a[0] * 2);
  if (bl > 0) {
    const l = lum(col[0], col[1], col[2]);
    // Stronger towards the top: low values stay soft, the maximum is a bold, clearly visible flush.
    const m = [0, 1, 2].map((c) => col[c] + (P.blushC[c] - col[c]) * (0.7 + 0.3 * bl));
    setLum(m, l * (0.98 - 0.1 * bl), t);
    const k = Math.min(1, bl * (0.55 + 0.6 * bl));
    for (let c = 0; c < 3; c++) col[c] += (t[c] - col[c]) * k;
  }
  const bw = P.brows * b[2];
  if (bw > 0) {
    const l = lum(col[0], col[1], col[2]);
    const k = 1 - 0.35 * bw * (1 - 0.6 * l);
    for (let c = 0; c < 3; c++) col[c] *= k;
  }
  for (let c = 0; c < 3; c++) col[c] = clamp01(col[c]);
}

/** Width of the smoothing copy relative to the output: the widest face becomes ~320 px (never upscaled). */
const smallScaleFor = (maxFace: number, outW: number) => Math.min(1, 320 / Math.max(1, maxFace * outW));

// ───────────────────────────── CPU path ─────────────────────────────

/** Mip pyramid of an RGBA image (each level = 2×2 box average of the previous), for the CPU path. */
function pyramid(src: Uint8ClampedArray, w: number, h: number, levels: number) {
  const out = [{ d: src as ArrayLike<number> & { [i: number]: number }, w, h }];
  for (let k = 1; k <= levels; k++) {
    const p = out[k - 1];
    const nw = Math.max(1, p.w >> 1), nh = Math.max(1, p.h >> 1);
    const d = new Uint8ClampedArray(nw * nh * 4);
    for (let j = 0; j < nh; j++)
      for (let i = 0; i < nw; i++) {
        const x0 = Math.min(p.w - 1, i * 2), x1 = Math.min(p.w - 1, i * 2 + 1);
        const y0 = Math.min(p.h - 1, j * 2), y1 = Math.min(p.h - 1, j * 2 + 1);
        for (let c = 0; c < 4; c++)
          d[(j * nw + i) * 4 + c] =
            (p.d[(y0 * p.w + x0) * 4 + c] + p.d[(y0 * p.w + x1) * 4 + c] + p.d[(y1 * p.w + x0) * 4 + c] + p.d[(y1 * p.w + x1) * 4 + c]) / 4;
      }
    out.push({ d, w: nw, h: nh });
  }
  return out;
}
type Pyr = ReturnType<typeof pyramid>;

/** Bilinear read of a pyramid level at uv (0…1), trilinear between levels; rgb 0…1 into o. */
function sampleLod(pyr: Pyr, u: number, vv: number, lod: number, o: number[]) {
  lod = Math.max(0, Math.min(pyr.length - 1, lod));
  const l0 = Math.floor(lod), l1 = Math.min(pyr.length - 1, l0 + 1), f = lod - l0;
  const one = (lv: Pyr[number], k: number) => {
    const x = Math.min(lv.w - 1, Math.max(0, u * lv.w - 0.5)), y = Math.min(lv.h - 1, Math.max(0, vv * lv.h - 0.5));
    const i = Math.floor(x), j = Math.floor(y), i1 = Math.min(lv.w - 1, i + 1), j1 = Math.min(lv.h - 1, j + 1);
    const tx = x - i, ty = y - j;
    for (let c = 0; c < 3; c++) {
      const val =
        (lv.d[(j * lv.w + i) * 4 + c] * (1 - tx) + lv.d[(j * lv.w + i1) * 4 + c] * tx) * (1 - ty) +
        (lv.d[(j1 * lv.w + i) * 4 + c] * (1 - tx) + lv.d[(j1 * lv.w + i1) * 4 + c] * tx) * ty;
      o[c] = k === 0 ? val / 255 : o[c] + (val / 255 - o[c]) * f;
    }
  };
  one(pyr[l0], 0);
  if (f > 0 && l1 !== l0) one(pyr[l1], 1);
}

function sampleMask(m: FaceMasks, data: Uint8Array, px: number, py: number, o: number[]) {
  const fx = (px - m.x0) * m.s - 0.5, fy = (py - m.y0) * m.s - 0.5;
  if (fx < -0.5 || fy < -0.5 || fx > m.w - 0.5 || fy > m.h - 0.5) {
    o[0] = o[1] = o[2] = o[3] = 0;
    return;
  }
  const x = Math.min(m.w - 1, Math.max(0, fx)), y = Math.min(m.h - 1, Math.max(0, fy));
  const i = Math.floor(x), j = Math.floor(y), i1 = Math.min(m.w - 1, i + 1), j1 = Math.min(m.h - 1, j + 1);
  const tx = x - i, ty = y - j;
  for (let c = 0; c < 4; c++)
    o[c] =
      ((data[(j * m.w + i) * 4 + c] * (1 - tx) + data[(j * m.w + i1) * 4 + c] * tx) * (1 - ty) +
        (data[(j1 * m.w + i) * 4 + c] * (1 - tx) + data[(j1 * m.w + i1) * 4 + c] * tx) * ty) /
      255;
}

/** Ring taps of the joint-bilateral blur: 3 rings × 8 directions (alternate rings turned by 22.5°). */
const RINGS = [1, 2, 3].flatMap((k) =>
  Array.from({ length: 8 }, (_, i) => {
    const a = ((i + (k % 2) * 0.5) * Math.PI) / 4;
    return { r: k / 3, x: Math.cos(a), y: Math.sin(a), ws: Math.exp(-(k / 3) * (k / 3)) };
  }),
);

/**
 * The colour pass on the CPU (the same maths as the shaders): RGBA in, RGBA out (straight alpha), w × h,
 * with the masks / faces in a picW × picH picture. Pure: unit-tested.
 */
export function retouchPixels(src: Uint8ClampedArray, w: number, h: number, masks: FaceMasks, p: RetouchParams): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src);
  const P = shadeParams(p);
  if (!hasColour(p)) return out;
  const ss = smallScaleFor(masks.maxFace, w);
  const L = Math.log2(1 / ss);
  const pyr = pyramid(src, w, h, Math.ceil(L + 2.5));
  const kx = masks.picW / w, ky = masks.picH / h; // picture px per output px
  // output rectangle the masks cover
  const rx0 = Math.max(0, Math.floor(masks.x0 / kx)), ry0 = Math.max(0, Math.floor(masks.y0 / ky));
  const rx1 = Math.min(w, Math.ceil((masks.x0 + masks.w / masks.s) / kx)), ry1 = Math.min(h, Math.ceil((masks.y0 + masks.h / masks.s) / ky));
  // 1) bilateral on the small copy (only where the skin masks are)
  const sw = Math.max(1, Math.ceil(w * ss)), sh = Math.max(1, Math.ceil(h * ss));
  const base = new Float32Array(sw * sh * 3);
  const ma = [0, 0, 0, 0], mb = [0, 0, 0, 0], c0 = [0, 0, 0], g0 = [0, 0, 0], c = [0, 0, 0];
  const needBase = P.smooth > 0 || P.wrinkles > 0 || P.dark > 0 || P.acne > 0;
  if (needBase) {
    const sx0 = Math.floor(rx0 * ss), sy0 = Math.floor(ry0 * ss), sx1 = Math.min(sw, Math.ceil(rx1 * ss)), sy1 = Math.min(sh, Math.ceil(ry1 * ss));
    for (let j = sy0; j < sy1; j++)
      for (let i = sx0; i < sx1; i++) {
        const u = (i + 0.5) / sw, vv = (j + 0.5) / sh;
        sampleMask(masks, masks.a, u * masks.picW, vv * masks.picH, ma);
        sampleMask(masks, masks.b, u * masks.picW, vv * masks.picH, mb);
        sampleLod(pyr, u, vv, L, c0);
        const k = (j * sw + i) * 3;
        if (ma[0] + mb[0] + ma[3] < 0.004) {
          base[k] = c0[0];
          base[k + 1] = c0[1];
          base[k + 2] = c0[2];
          continue;
        }
        const R = Math.max(1, 0.035 * mb[3] * mb[3] * sw);
        sampleLod(pyr, u, vv, L + 1.5, g0);
        const sig = 0.05 + 0.07 * clamp01(mb[0] * P.wrinkles);
        const inv = 1 / (2 * sig * sig);
        let wsum = 0.05, ar = g0[0] * 0.05, ag = g0[1] * 0.05, ab = g0[2] * 0.05;
        const add = (col: number[], ws: number) => {
          const dr = col[0] - g0[0], dg = col[1] - g0[1], db = col[2] - g0[2];
          const wgt = ws * Math.exp(-(dr * dr + dg * dg + db * db) * inv);
          wsum += wgt;
          ar += col[0] * wgt;
          ag += col[1] * wgt;
          ab += col[2] * wgt;
        };
        add(c0, 1);
        for (const t of RINGS) {
          const r = t.r * R;
          sampleLod(pyr, u + (t.x * r) / sw, vv + (t.y * r) / sh, L + Math.max(0, Math.log2((r * 0.785) / 1.5)), c);
          add(c, t.ws);
        }
        base[k] = ar / wsum;
        base[k + 1] = ag / wsum;
        base[k + 2] = ab / wsum;
      }
  }
  // 2) full resolution
  const col = [0, 0, 0], bs = [0, 0, 0], low = [0, 0, 0];
  for (let j = ry0; j < ry1; j++)
    for (let i = rx0; i < rx1; i++) {
      const px = (i + 0.5) * kx, py = (j + 0.5) * ky;
      sampleMask(masks, masks.a, px, py, ma);
      sampleMask(masks, masks.b, px, py, mb);
      if (ma[0] + ma[1] + ma[2] + ma[3] + mb[0] + mb[1] + mb[2] < 0.002) continue;
      const q = (j * w + i) * 4;
      col[0] = src[q] / 255;
      col[1] = src[q + 1] / 255;
      col[2] = src[q + 2] / 255;
      if (needBase) {
        // bilinear read of the small base
        const x = Math.min(sw - 1, Math.max(0, ((i + 0.5) / w) * sw - 0.5)), y = Math.min(sh - 1, Math.max(0, ((j + 0.5) / h) * sh - 0.5));
        const i0 = Math.floor(x), j0 = Math.floor(y), i1 = Math.min(sw - 1, i0 + 1), j1 = Math.min(sh - 1, j0 + 1);
        const tx = x - i0, ty = y - j0;
        for (let ch = 0; ch < 3; ch++)
          bs[ch] =
            (base[(j0 * sw + i0) * 3 + ch] * (1 - tx) + base[(j0 * sw + i1) * 3 + ch] * tx) * (1 - ty) +
            (base[(j1 * sw + i0) * 3 + ch] * (1 - tx) + base[(j1 * sw + i1) * 3 + ch] * tx) * ty;
        sampleLod(pyr, (i + 0.5) / w, (j + 0.5) / h, L + 1, low);
      }
      shadePixel(col, ma, mb, bs, low, P);
      out[q] = col[0] * 255; // Uint8ClampedArray rounds
      out[q + 1] = col[1] * 255;
      out[q + 2] = col[2] * 255;
    }
  return out;
}

// ───────────────────────────── WebGL2 path ─────────────────────────────

const VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const COMMON = `#version 300 es
precision highp float;
uniform sampler2D src;   // premultiplied, mipmapped
uniform sampler2D mA;
uniform sampler2D mB;
uniform vec2 pic;        // picture size the masks refer to
uniform vec3 mReg;       // masks: x0, y0, scale
uniform vec2 mSize;
uniform vec2 outS;       // size of what this pass draws
uniform float L;         // mip level of the smoothing copy
uniform vec4 p1;         // smooth, wrinkles, darkCircles, whiten
uniform vec4 p2;         // brighten, (unused), blush, brows
out vec4 o;
vec3 unpm(vec4 c) { return c.a > 0.0 ? c.rgb / c.a : vec3(0.0); }
void masks(vec2 uv, out vec4 a, out vec4 b) {
  vec2 m = (uv * pic - mReg.xy) * mReg.z / mSize;
  if (m.x < 0.0 || m.y < 0.0 || m.x > 1.0 || m.y > 1.0) { a = vec4(0.0); b = vec4(0.0); return; }
  a = texture(mA, m);
  b = texture(mB, m);
}
vec2 uvHere() { return vec2(gl_FragCoord.x, outS.y - gl_FragCoord.y) / outS; }
`;

const BILATERAL = `${COMMON}
void main() {
  vec2 uv = uvHere();
  vec4 a, b; masks(uv, a, b);
  vec3 c0 = unpm(textureLod(src, uv, L));
  if (a.r + b.r + a.a < 0.004) { o = vec4(c0, 1.0); return; }
  float R = max(1.0, 0.035 * b.a * b.a * outS.x);
  vec3 g0 = unpm(textureLod(src, uv, L + 1.5));
  float sig = 0.05 + 0.07 * clamp(b.r * p1.y, 0.0, 1.0);
  float inv = 1.0 / (2.0 * sig * sig);
  float ws = 0.05; vec3 acc = g0 * 0.05;
  vec3 d = c0 - g0; float w = exp(-dot(d, d) * inv); ws += w; acc += c0 * w;
  for (int k = 1; k <= 3; k++) {
    float rk = float(k) / 3.0;
    float r = rk * R;
    float lod = L + max(0.0, log2(r * 0.785 / 1.5));
    float sp = exp(-rk * rk);
    for (int i = 0; i < 8; i++) {
      float ang = (float(i) + float(k % 2) * 0.5) * 0.78539816;
      vec3 c = unpm(textureLod(src, uv + vec2(cos(ang), sin(ang)) * r / outS, lod));
      d = c - g0; w = sp * exp(-dot(d, d) * inv); ws += w; acc += c * w;
    }
  }
  o = vec4(acc / ws, 1.0);
}`;

const FINAL = `${COMMON}
uniform sampler2D base;
uniform vec4 p3;
uniform vec3 blushC;
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 setLum(vec3 c, float l) {
  c += l - lum(c);
  float L2 = lum(c), n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = L2 + (c - L2) * L2 / max(1e-6, L2 - n);
  if (x > 1.0) c = L2 + (c - L2) * (1.0 - L2) / max(1e-6, x - L2);
  return c;
}
void main() {
  vec2 uv = uvHere();
  vec4 c = textureLod(src, uv, 0.0);
  vec4 a, b; masks(uv, a, b);
  if (a.r + a.g + a.b + a.a + b.r + b.g + b.b < 0.002) { o = c; return; }
  vec3 col = unpm(c);
  float sm = clamp(p1.x * a.r * 0.9 + p1.y * b.r + 0.4 * p1.z * a.a, 0.0, 1.0);
  float ac = p3.x * a.r;
  if (ac > 0.0) {
    vec3 bs = texture(base, vec2(uv.x, 1.0 - uv.y)).rgb;
    vec3 low = unpm(textureLod(src, uv, L + 1.0));
    float d = lum(low) - lum(col);
    float red = col.r - (col.g + col.b) * 0.5 - (low.r - (low.g + low.b) * 0.5);
    col = mix(col, bs, ac * smoothstep(0.01, 0.06, d + red * 0.6));
  }
  if (sm > 0.0) {
    vec3 bs = texture(base, vec2(uv.x, 1.0 - uv.y)).rgb; // drawn bottom-up by the first pass
    vec3 low = unpm(textureLod(src, uv, L + 1.0));
    float keep = 0.5 - 0.3 * clamp(p1.y * b.r * 1.5, 0.0, 1.0);
    col = mix(col, clamp(bs + (col - low) * keep, 0.0, 1.0), sm);
  }
  float dk = p1.z * a.a;
  if (dk > 0.0) {
    float l = lum(col);
    col += (1.0 - col) * 0.3 * dk * (1.0 - l);
    col += vec3(0.02, 0.005, -0.02) * dk;
  }
  float br = p2.x * a.r;
  if (br != 0.0) col = pow(clamp(col, 0.0, 1.0), vec3(exp2(-0.5 * br)));
  float th = p1.w * a.b;
  if (th > 0.0) {
    float l = lum(col);
    float mx = max(col.r, max(col.g, col.b)), mn = min(col.r, min(col.g, col.b));
    float sat = mx > 0.0 ? (mx - mn) / mx : 0.0;
    float w = th * smoothstep(0.22, 0.42, l) * (1.0 - smoothstep(0.3, 0.55, sat));
    col += (vec3(l) - col) * 0.75 * w;
    col += (1.0 - col) * 0.3 * w;
  }
  float bl = p2.z * b.g * min(1.0, a.r * 2.0);
  if (bl > 0.0) {
    float l = lum(col);
    col += (setLum(mix(col, blushC, 0.7 + 0.3 * bl), l * (0.98 - 0.1 * bl)) - col) * min(1.0, bl * (0.55 + 0.6 * bl));
  }
  float bw = p2.w * b.b;
  if (bw > 0.0) col *= 1.0 - 0.35 * bw * (1.0 - 0.6 * lum(col));
  o = vec4(clamp(col, 0.0, 1.0) * c.a, c.a);
}`;

interface RetouchGL {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  bil: WebGLProgram;
  fin: WebGLProgram;
  src: WebGLTexture;
  mA: WebGLTexture;
  mB: WebGLTexture;
  small: WebGLTexture;
  fbo: WebGLFramebuffer;
  smallSize: [number, number];
  masks: FaceMasks | null;
}
let RG: RetouchGL | null | undefined;

function setupGL(): RetouchGL | null {
  if (RG !== undefined) return RG;
  try {
    const canvas = document.createElement('canvas');
    // no preserveDrawingBuffer: the result is read with readPixels right after drawing (a 2nd full-size buffer less)
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: false, antialias: false });
    if (!gl) return (RG = null);
    const sh = (type: number, code: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const vs = sh(gl.VERTEX_SHADER, VS);
    const prog = (fs: string) => {
      const p = gl.createProgram()!;
      gl.attachShader(p, vs);
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(p, 0, 'p');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
      return p;
    };
    const bil = prog(BILATERAL), fin = prog(FINAL);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const tex = (min: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const src = tex(gl.LINEAR_MIPMAP_LINEAR), mA = tex(gl.LINEAR), mB = tex(gl.LINEAR), small = tex(gl.LINEAR);
    const fbo = gl.createFramebuffer()!;
    canvas.addEventListener('webglcontextlost', () => (RG = undefined));
    return (RG = { canvas, gl, bil, fin, src, mA, mB, small, fbo, smallSize: [0, 0], masks: null });
  } catch (e) {
    console.warn('face retouch: WebGL2 not available', e);
    return (RG = null);
  }
}

/** `shown`: nothing will read the result's pixels (no makeup after it): it stays on the GPU, drawn into `shown` (or a new canvas). */
function colourGL(src: HTMLCanvasElement, masks: FaceMasks, p: RetouchParams, shown?: HTMLCanvasElement | true): HTMLCanvasElement | null;
/** `later`: the pass is asked for and its result is picked up when the GPU has it (a read-back on the spot stops the page ~35 ms on phones). */
function colourGL(src: HTMLCanvasElement, masks: FaceMasks, p: RetouchParams, shown: 'later'): ColourJob | null;
function colourGL(src: HTMLCanvasElement, masks: FaceMasks, p: RetouchParams, shown?: HTMLCanvasElement | true | 'later'): HTMLCanvasElement | ColourJob | null {
  const g = setupGL();
  if (!g) return null;
  const { gl, canvas } = g;
  const w = src.width, h = src.height;
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (Math.max(w, h, masks.w, masks.h) > max) return null;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) return null;
  const P = shadeParams(p);
  const ss = smallScaleFor(masks.maxFace, w);
  const L = Math.log2(1 / ss);
  const sw = Math.max(1, Math.ceil(w * ss)), sh = Math.max(1, Math.ceil(h * ss));
  if (g.masks !== masks) {
    gl.activeTexture(gl.TEXTURE1);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const [t, d] of [
      [g.mA, masks.a],
      [g.mB, masks.b],
    ] as const) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, masks.w, masks.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    g.masks = masks;
  }
  // source, with mipmaps (they are the low-frequency copies)
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.src);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, g.mA);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, g.mB);
  const uniforms = (prog: WebGLProgram, ow: number, oh: number) => {
    gl.useProgram(prog);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    gl.uniform1i(u('src'), 0);
    gl.uniform1i(u('mA'), 1);
    gl.uniform1i(u('mB'), 2);
    gl.uniform1i(u('base'), 3);
    gl.uniform2f(u('pic'), masks.picW, masks.picH);
    gl.uniform3f(u('mReg'), masks.x0, masks.y0, masks.s);
    gl.uniform2f(u('mSize'), masks.w, masks.h);
    gl.uniform2f(u('outS'), ow, oh);
    gl.uniform1f(u('L'), L);
    gl.uniform4f(u('p1'), P.smooth, P.wrinkles, P.dark, P.whiten);
    gl.uniform4f(u('p2'), P.bright, 0, P.blush, P.brows);
    gl.uniform4f(u('p3'), P.acne, 0, 0, 0);
    gl.uniform3f(u('blushC'), P.blushC[0], P.blushC[1], P.blushC[2]);
  };
  // 1) joint-bilateral smoothing on the small copy
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, g.small);
  if (g.smallSize[0] !== sw || g.smallSize[1] !== sh) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    g.smallSize = [sw, sh];
  }
  gl.bindTexture(gl.TEXTURE_2D, null); // not bound while it is the render target
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.small, 0);
  uniforms(g.bil, sw, sh);
  gl.viewport(0, 0, sw, sh);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  // 2) full resolution
  gl.bindTexture(gl.TEXTURE_2D, g.small);
  uniforms(g.fin, w, h);
  gl.viewport(0, 0, w, h);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (gl.isContextLost()) return null; // (no getError: it stalls the GPU pipeline)
  if (shown && shown !== 'later') {
    const o = shown === true ? document.createElement('canvas') : shown;
    if (o.width !== w) o.width = w;
    if (o.height !== h) o.height = h;
    const ox = o.getContext('2d')!;
    ox.globalCompositeOperation = 'copy';
    ox.drawImage(canvas, 0, 0);
    return o;
  }
  // read the result straight out (one readPixels) into a CPU canvas: drawing the WebGL canvas into a 2D one and
  // reading that back cost ~200 ms per frame on Android phones
  // only the masks' region changes: read that back, the rest is the photo as it was
  const kx = w / masks.picW, ky = h / masks.picH;
  const rx = Math.max(0, Math.floor(masks.x0 * kx) - 2), ry = Math.max(0, Math.floor(masks.y0 * ky) - 2);
  const rw = Math.min(w, Math.ceil((masks.x0 + masks.w / masks.s) * kx) + 2) - rx, rh = Math.min(h, Math.ceil((masks.y0 + masks.h / masks.s) * ky) + 2) - ry;
  if (shown === 'later') {
    if (rw <= 0 || rh <= 0) return null;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, rw * rh * 4, gl.STREAM_READ);
    gl.readPixels(rx, h - ry - rh, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) return null;
    return {
      take() {
        if (gl.isContextLost()) return 'lost';
        const st = gl.clientWaitSync(sync, 0, 0);
        if (st === gl.TIMEOUT_EXPIRED) return null;
        const px = new Uint8Array(rw * rh * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(sync);
        gl.deleteBuffer(buf);
        const all = stillPixels(src).slice(), row = rw * 4;
        unpremultiply(px);
        for (let j = 0; j < rh; j++) all.set(px.subarray((rh - 1 - j) * row, (rh - j) * row), ((ry + j) * w + rx) * 4);
        return canvasOf(all, w, h, true);
      },
      *steps() {
        // the GPU works meanwhile: its fence is looked at between real pauses (runStepsAsync), the page never waits on it
        while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) {
          if (gl.isContextLost()) return null;
          gpuWait = true;
          yield;
        }
        if (gl.isContextLost()) return null;
        const px = new Uint8Array(rw * rh * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(sync);
        gl.deleteBuffer(buf);
        yield;
        const out = newCanvas(w, h), octx = out.getContext('2d', { willReadFrequently: true })!, row = rw * 4;
        octx.drawImage(src, 0, 0);
        // the face region in bands (rows bottom-up in the buffer), a step each
        const band = Math.max(1, Math.floor(300_000 / rw));
        for (let y0 = 0; y0 < rh; y0 += band) {
          yield;
          const bh = Math.min(band, rh - y0), img = octx.createImageData(rw, bh), d = img.data;
          for (let j = 0; j < bh; j++) d.set(px.subarray((rh - 1 - y0 - j) * row, (rh - y0 - j) * row), j * row);
          unpremultiply(d);
          octx.putImageData(img, rx, ry + y0);
        }
        return out;
      },
    };
  }
  const out = newCanvas(w, h);
  const octx = out.getContext('2d', { willReadFrequently: true })!;
  octx.drawImage(src, 0, 0);
  if (rw <= 0 || rh <= 0) return out;
  // in bands of rows: reading the whole face region at once held two more full-size copies (bytes + ImageData) when
  // the face fills the photo (Galaxy S22 killed Leo while saving, Dec 2026); the pixels are the same
  const band = Math.max(1, Math.min(rh, Math.floor(8_000_000 / (rw * 4))));
  const px = new Uint8Array(rw * band * 4);
  for (let y0 = 0; y0 < rh; y0 += band) {
    const bh = Math.min(band, rh - y0);
    const part = bh === band ? px : px.subarray(0, rw * bh * 4);
    gl.readPixels(rx, h - ry - y0 - bh, rw, bh, gl.RGBA, gl.UNSIGNED_BYTE, part);
    putRows(octx, part, rw, bh, rx, ry + y0);
  }
  return out;
}

/** GL pixels (rows bottom-up, premultiplied) onto a canvas. */
function putRows(ctx: CanvasRenderingContext2D, px: Uint8Array, w: number, h: number, x: number, y: number) {
  const img = ctx.createImageData(w, h), d = img.data, row = w * 4;
  for (let j = 0; j < h; j++) d.set(px.subarray((h - 1 - j) * row, (h - j) * row), j * row);
  unpremultiply(d);
  ctx.putImageData(img, x, y);
}
function unpremultiply(d: Uint8Array | Uint8ClampedArray) {
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i];
    if (a === 255) continue;
    if (a) for (let c = 1; c <= 3; c++) d[i - c] = Math.min(255, (d[i - c] * 255) / a);
  }
}

/** A colour pass on its way: `take()` = its canvas, null while the GPU works, 'lost' if it won't come. */
interface ColourJob {
  take(): HTMLCanvasElement | null | 'lost';
  /** the same in steps (a save: no block over a few tens of ms); null = the GPU context went */
  steps(): Generator<void, HTMLCanvasElement | null>;
}
/** set by a step that waits for the GPU: runStepsAsync pauses at once instead of asking again in a busy loop */
let gpuWait = false;

function colourCPU(src: HTMLCanvasElement, masks: FaceMasks, p: RetouchParams): HTMLCanvasElement {
  const w = src.width, h = src.height;
  // pixels already known (look tiles' crop): no canvas round trip, and the result's pixels stay known for the makeup
  // (a getImageData here was ~50 ms a tile on a Galaxy S22 while Maquillaje opened, 22 Dec)
  const known = knownPixels(src);
  if (known) return canvasOf(retouchPixels(known, w, h, masks, p) as Uint8ClampedArray<ArrayBuffer>, w, h, true);
  const c = newCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  img.data.set(retouchPixels(img.data, w, h, masks, p));
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Forces the CPU path (tests / comparisons). */
export const retouchDebug = { forceCPU: false, /** see BIG_PASS (tests lower it) */ bigPass: 8_000_000 };

/**
 * Draws `src` with the retouch into `out` (created if missing; resized to src's size) and returns it.
 * `faces` may come from any size of the same picture (they are scaled). Fast enough to re-run while a slider moves
 * on a preview-size canvas; the same call on the full photo gives the final result.
 */
const colourCache = new WeakMap<HTMLCanvasElement, { masks: FaceMasks; key: string; w: number; h: number; out: HTMLCanvasElement; at: number; shown: boolean; job?: { run: ColourJob; key: string } | null }>();
/**
 * `lagMs` (slider drags only): the skin / colour pass may be up to that old — the makeup still follows every frame and
 * the smoothing catches up in steps (a look's intensity slider reran the GPU pass every frame, ~30 ms on phones).
 * The frame drawn when the finger lifts must not pass it, so it is exact.
 *
 * `once` (the full-size bake when Retrato closes): nothing is cached, and each step frees its canvases, GPU textures
 * and makeup maps as soon as the next step has what it needs, so only one step's full-size buffers live at a time.
 * Freeing only at the end let Leo climb from ~320 MB to ~1.1 GB while saving a 12 MP photo and Android killed it
 * (Galaxy S22, Dec 2026).
 */
export function renderRetouch(src: HTMLCanvasElement, faces: Face[], p: RetouchParams, out?: HTMLCanvasElement, hint?: SkinHint | null, lagMs = 0, once = false, noWarp = false): HTMLCanvasElement {
  return runSteps(renderRetouchSteps(src, faces, p, out, hint, lagMs, once, noWarp));
}
/**
 * renderRetouch in short slices (≤ ~12 ms each, one per frame gap): the full-quality preview frame after a tap (a style,
 * a colour) took ~350 ms in one go on a Galaxy S22. Resolves null if `alive()` turns false (a newer frame is wanted).
 * Same pixels as renderRetouch.
 */
export async function renderRetouchAsync(alive: () => boolean, ...args: Parameters<typeof renderRetouch>): Promise<HTMLCanvasElement | null> {
  const g = renderRetouchSteps(...args);
  let t = performance.now();
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
    if (performance.now() - t > 12) {
      await new Promise((res) => setTimeout(res, 0));
      if (!alive()) return null;
      t = performance.now();
    }
  }
}
/** The shape field, kept while the shape settings stay the same (any other slider redid it on every frame). */
const fieldCache = new WeakMap<HTMLCanvasElement, { key: string; faces: Face[]; field: Liquify | null }>();
function fieldFor(src: HTMLCanvasElement, faces: Face[], p: RetouchParams, w: number, h: number, quick: boolean) {
  const key = `${quick}|${w}x${h}|${GEOMETRY.map((k) => p[k] ?? 0)}`;
  const hit = fieldCache.get(src);
  if (hit?.key === key && hit.faces === faces) return hit.field;
  const field = geometryField(faces, p, w, h, quick);
  fieldCache.set(src, { key, faces, field });
  return field;
}
type Extra = { run: (c: HTMLCanvasElement) => HTMLCanvasElement; used: boolean };
/** The skin / colour pass's two shaders, for the native picture (RetouchView.java runs them as they are). */
export const RETOUCH_SHADERS = { bil: () => BILATERAL, fin: () => FINAL };
/**
 * A slider frame of the native picture (nativeRetouch.ts, step 1b): what the skin / colour pass needs to run natively
 * on `src` — its masks (an object that only changes with the faces) and this frame's uniforms. null = a shape change
 * comes after it (not native yet).
 */
export function retouchNative(src: HTMLCanvasElement, faces: Face[], p: RetouchParams) {
  const w = src.width, h = src.height;
  // a shape change: the same full grid as the exact frame (not the quick one), drawn natively after the makeup
  const fd = faces.length ? fieldFor(src, faces, p, w, h, false) : null;
  const warp = fd && !fd.isIdentity() ? fd : null;
  const masks = faces.length ? buildMasks(faces) : null;
  if (!masks) return null;
  const P = shadeParams(hasColour(p) ? p : { ...p, ...Object.fromEntries(COLOUR.map((k) => [k, 0])) });
  const ss = smallScaleFor(masks.maxFace, w);
  return {
    masks,
    warp,
    sw: Math.max(1, Math.ceil(w * ss)),
    sh: Math.max(1, Math.ceil(h * ss)),
    uni: {
      pic: [masks.picW, masks.picH], mReg: [masks.x0, masks.y0, masks.s], mSize: [masks.w, masks.h], L: [Math.log2(1 / ss)],
      p1: [P.smooth, P.wrinkles, P.dark, P.whiten], p2: [P.bright, 0, P.blush, P.brows], p3: [P.acne, 0, 0, 0], blushC: [...P.blushC],
    },
  };
}
/** renderRetouch in steps: yields after the colour pass and inside the makeup (a save can pause); same pixels */
function* renderRetouchSteps(src: HTMLCanvasElement, faces: Face[], p: RetouchParams, out?: HTMLCanvasElement, hint?: SkinHint | null, lagMs = 0, once = false, noWarp = false, extra?: Extra): Generator<void, HTMLCanvasElement> {
  const w = src.width, h = src.height;
  let pic: HTMLCanvasElement = src;
  // a big full-size save: colour + makeup at ≤ BIG_PASS pixels, only their change added back at full size
  const lean = once && !noWarp && faces.length > 0 && w * h > retouchDebug.bigPass && (hasColour(p) || hasMakeup(p));
  if (lean) pic = yield* smallChangeSteps(src, retouchDebug.bigPass, leanRun(faces, p, hint ?? null, extra), false);
  /** `once`: a used-up intermediate canvas loses its pixels at once (not at the next garbage collection) */
  const drop = (c: HTMLCanvasElement) => {
    if (once && c !== src && c !== out) c.width = c.height = 0;
  };
  const masks = !lean && faces.length && hasColour(p) ? (once ? yield* buildMasksSteps(faces) : buildMasks(faces)) : null;
  if (masks) {
    // the skin / colour pass only depends on the photo, the face and the colour settings: moving a makeup or shape
    // slider reuses it instead of running the GPU pass (and its slow readback on phones) on every frame
    const key = JSON.stringify(shadeParams(p)) + (retouchDebug.forceCPU ? 'cpu' : '');
    const hit = colourCache.get(src);
    // only to be looked at (no makeup reads its pixels): it never leaves the GPU. The read-back was most of a frame on phones
    const shown = !once && !hasMakeup(p) && !retouchDebug.forceCPU;
    const same = hit && hit.masks === masks && hit.w === w && hit.h === h && hit.shown === shown;
    if (lagMs > 0 && same && !shown) {
      // the finger is moving: the newest finished pass, and another one asked for with the values of now
      const got = hit.job?.run.take();
      if (hit.job && got) {
        if (got !== 'lost') (hit.out = got), (hit.key = hit.job.key), (hit.at = performance.now());
        hit.job = null;
      }
      if (!hit.job && hit.key !== key) {
        const run = colourGL(src, masks, p, 'later');
        if (run) hit.job = { run, key };
      }
      // (no GPU for it: in steps, as before)
      if (hit.key !== key && !hit.job && performance.now() - hit.at >= lagMs) {
        hit.out = colourCPU(src, masks, p);
        hit.key = key;
        hit.at = performance.now();
      }
      pic = hit.out;
    } else if (!once && same && (hit.key === key || performance.now() - hit.at < lagMs)) pic = hit.out;
    else {
      // small pictures (style / look tiles) on the CPU: same maths, and no GPU round trip, which costs more than the
      // whole pass at that size on phones
      let res: HTMLCanvasElement | null = null;
      if (once && !retouchDebug.forceCPU && w * h > 160_000) {
        // a save: the masks were steps, the GPU set-up (its shaders), pass and read-back are steps too (one block of
        // ~0.2 s on the S22)
        yield;
        setupGL();
        yield;
        const job = colourGL(src, masks, p, 'later');
        if (job) res = yield* job.steps();
      }
      res ??= (!retouchDebug.forceCPU && w * h > 160_000 && colourGL(src, masks, p, shown ? (same ? hit.out : true) : undefined)) || colourCPU(src, masks, p);
      pic = res; // a fresh CPU canvas (never mutated: the makeup works on a copy)
      if (once) {
        colourCache.delete(src);
        releaseColourGL(); // the photo's full-size texture + drawing buffer
      } else colourCache.set(src, { masks, key, w, h, out: pic, at: performance.now(), shown });
    }
  }
  yield;
  // the makeup kit (lips, eyes, foundation…) on a 2D copy, before the shape changes so it moves with the features
  if (!lean && faces.length && hasMakeup(p)) {
    // once: no `pixSrc` (its memos are two more face-size copies, useless for a one-off save)
    const made = yield* applyMakeupSteps((lagMs > 0 || !once) && knownPixels(pic) ? canvasOf(knownPixels(pic)!, w, h) : copyCanvas(pic, true), faces, p, hint, src, once ? undefined : pic, lagMs > 0);
    drop(pic);
    pic = made;
    if (once) {
      releaseMakeupGL();
      forgetMakeupMemos();
    }
  }
  if (noWarp) return pic === src ? copyCanvas(src, true) : pic;
  // the output is only allocated now: one full-size buffer less during the steps above
  const o = out ?? document.createElement('canvas');
  if (o.width !== w) o.width = w;
  if (o.height !== h) o.height = h;
  const ctx = o.getContext('2d')!;
  const field = faces.length ? (once ? geometryField(faces, p, w, h) : fieldFor(src, faces, p, w, h, lagMs > 0)) : null;
  if (field && !field.isIdentity()) {
    if (retouchDebug.forceCPU) {
      // warp on the CPU too
      const sc = pic === src ? copyCanvas(src, true) : pic;
      const sctx = sc.getContext('2d', { willReadFrequently: true })!;
      const sd = sctx.getImageData(0, 0, w, h);
      drop(sc);
      const od = ctx.createImageData(w, h);
      warpPixels(sd.data, w, h, od.data, w, h, field);
      ctx.putImageData(od, 0, 0);
      return o;
    }
    yield;
    field.render(pic, o, 1);
    drop(pic);
    if (once) releaseWarpGL();
    return o;
  }
  // a moving slider: the caller draws it on the screen, one copy less (~10 ms on phones)
  if (lagMs > 0 && pic !== src) return pic;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(pic, 0, 0);
  drop(pic);
  return o;
}

/**
 * Retrato's save at full size with as little memory as possible: only the faces' area (with room round it) goes
 * through the passes and is pasted onto a copy of the photo. Skin, makeup and the shape changes only touch that
 * area; the crop is used only if the shape field is still at its edges (no seam), else the whole photo is done.
 * A 28 MP portrait (113 MB per full-size copy) made Android kill the WebView while saving (Galaxy S22, Dec 2026).
 * `hintFor(rect)`: the skin hint for that part of the photo (fractions; undefined = all of it).
 */
/**
 * `extra`: a smooth whole-picture pass (Luz) that may be folded into the small-copy pass of a big photo; `extra.used`
 * tells the caller it was (else the caller runs it itself).
 */
type HintFor = (rect?: { x: number; y: number; w: number; h: number }) => SkinHint | null;
export function bakeRetouch(full: HTMLCanvasElement, faces: Face[], p: RetouchParams, hintFor: HintFor = () => null, extra?: Extra): HTMLCanvasElement {
  return runSteps(bakeRetouchSteps(full, faces, p, hintFor, extra));
}
/**
 * The part of the photo the retouch touches: the faces with `room` round them, and the hand-painted strokes, which can be
 * anywhere (the whole photo at full size took ~1.5 GB and Android killed Leo while saving, Galaxy S22, Dec 2026).
 */
function retouchArea(fs: Face[], p: RetouchParams, W: number, H: number, room: number): [number, number, number, number] {
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const { box: b } of fs) {
    const m = room * Math.max(b.w, b.h);
    x0 = Math.min(x0, b.x - m);
    y0 = Math.min(y0, b.y - m);
    x1 = Math.max(x1, b.x + b.w + m);
    y1 = Math.max(y1, b.y + b.h + m);
  }
  for (const st of p.paintStrokes ?? []) {
    const r = st.r * W * 2 + 4; // the stroke's radius and its blur
    for (let i = 0; i + 1 < st.pts.length; i += 2) {
      x0 = Math.min(x0, st.pts[i] * W - r);
      y0 = Math.min(y0, st.pts[i + 1] * H - r);
      x1 = Math.max(x1, st.pts[i] * W + r);
      y1 = Math.max(y1, st.pts[i + 1] * H + r);
    }
  }
  return [Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0)), Math.min(W, Math.ceil(x1)), Math.min(H, Math.ceil(y1))];
}
/** Faces / painted strokes in the coordinates of a crop. */
const cropFaces = (fs: Face[], x0: number, y0: number, cw: number, ch: number): Face[] =>
  fs.map((f) => {
    const points = new Float32Array(f.points.length);
    for (let i = 0; i < points.length; i++) points[i] = f.points[i] - (i % 2 ? y0 : x0);
    return { points, width: cw, height: ch, box: { ...f.box, x: f.box.x - x0, y: f.box.y - y0 } };
  });
const cropStrokes = (p: RetouchParams, x0: number, y0: number, cw: number, ch: number, W: number, H: number): RetouchParams =>
  p.paintStrokes?.length
    ? { ...p, paintStrokes: p.paintStrokes.map((st) => ({ ...st, r: (st.r * W) / cw, pts: st.pts.map((v, i) => (i % 2 ? (v * H - y0) / ch : (v * W - x0) / cw)) })) }
    : p;

function* bakeRetouchSteps(full: HTMLCanvasElement, faces: Face[], p: RetouchParams, hintFor: HintFor = () => null, extra?: Extra): Generator<void, HTMLCanvasElement> {
  const W = full.width, H = full.height;
  // the output only when it is needed (renderRetouch makes its own as late as it can)
  const whole = () => renderRetouchSteps(full, faces, p, undefined, hintFor(), 0, true, false, extra);
  if (!faces.length) return yield* whole();
  const fs = faces.map((f) => scaleFace(f, W, H));
  for (const room of [0.5, 1]) {
    const [x0, y0, x1, y1] = retouchArea(fs, p, W, H, room);
    const cw = x1 - x0, ch = y1 - y0;
    if (cw * ch > W * H * 0.7) break; // most of the photo anyway
    const cf = cropFaces(fs, x0, y0, cw, ch);
    const field = geometryField(cf, p, cw, ch);
    if (field && !field.isIdentity() && !stillAtEdges(field, [x0 > 0, y0 > 0, x1 < W, y1 < H])) continue;
    const crop = newCanvas(cw, ch);
    crop.getContext('2d', { willReadFrequently: true })!.drawImage(full, x0, y0, cw, ch, 0, 0, cw, ch);
    const cp = cropStrokes(p, x0, y0, cw, ch, W, H);
    const res = yield* renderRetouchSteps(crop, cf, cp, undefined, hintFor({ x: x0 / W, y: y0 / H, w: cw / W, h: ch / H }), 0, true);
    yield;
    crop.width = crop.height = 0;
    const out = newCanvas(W, H);
    const ctx = out.getContext('2d')!;
    ctx.drawImage(full, 0, 0);
    ctx.drawImage(res, x0, y0);
    res.width = res.height = 0;
    return out;
  }
  return yield* whole();
}

/** True when the shape field moves nothing (< 0.5 px) on the given edges [left, top, right, bottom]. */
function stillAtEdges(f: Liquify, sides: [boolean, boolean, boolean, boolean]) {
  const { d, gw, gh } = f;
  for (let j = 0; j < gh; j++)
    for (let i = 0; i < gw; i++) {
      const edge = (sides[0] && i === 0) || (sides[1] && j === 0) || (sides[2] && i === gw - 1) || (sides[3] && j === gh - 1);
      if (edge && Math.hypot(d[(j * gw + i) * 2], d[(j * gw + i) * 2 + 1]) > 0.5) return false;
    }
  return true;
}

/** The colour pass's GPU memory back to 1 × 1 (after a full-size pass: the photo's texture with its mipmaps). */
function releaseColourGL() {
  const g = RG;
  if (!g) return;
  const { gl } = g;
  for (const t of [g.src, g.small]) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  g.smallSize = [1, 1];
  g.canvas.width = g.canvas.height = 1;
}

// a closed tool: the preview's GPU textures and makeup maps (rebuilt on next use)
// (the contexts are lost whole: shrinking their textures first waited for the GPU, releaseWarpGL ~80 ms on the S22 right
// after Remodelar closed)
onToolRelease(() => {
  forgetMakeupMemos();
  // the GPU contexts themselves (their drawing buffers live in the app's GPU memory, which Android killed first)
  // one context per task: losing two at once while the GPU still draws the closing picture held the page ~80 ms (S22)
  dropRetouchGL();
  setTimeout(() => {
    dropMakeupGL();
    setTimeout(dropWarpGL, 0);
  }, 0);
});

function dropRetouchGL() {
  const g = RG;
  RG = undefined;
  if (g) (g.gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
}

/*
 * BIG_PASS (`retouchDebug.bigPass`): most pixels the colour + makeup passes work on in a full-size save. Their maps
 * (a dozen float maps of the face's area, masks, layers) cost ~100 bytes a pixel: a 12 MP selfie went past 1.5 GB and
 * Android killed Leo (Galaxy S22, Dec 2026).
 */

/**
 * Colour + makeup of a big photo: done on a copy of ≤ BIG_PASS pixels, then only what they CHANGED is scaled up
 * (bilinear) and added to the full-size photo, band by band. The photo's own detail stays full size (the change is
 * smooth: makeup colour, skin evening); the shape changes are done afterwards at full size, as usual.
 */
const leanRun = (faces: Face[], p: RetouchParams, hint: SkinHint | null, extra?: Extra) => function* (small: HTMLCanvasElement): Generator<void, HTMLCanvasElement> {
  const done = yield* renderRetouchSteps(small, faces.map((f) => scaleFace(f, small.width, small.height)), p, undefined, hint, 0, true, true);
  // one more smooth pass (Luz) done on the same small copy, so its change rides along for free
  if (!extra) return done;
  extra.used = true;
  return extra.run(done);
};

/**
 * bakeRetouch without long freezes: the same steps (bakeRetouchSteps), paused every ~40 ms so the editor stays usable
 * while a save runs in the background (3.9 s, then 1.4 s frozen on a Galaxy S22). Same pixels as bakeRetouch.
 */
export async function bakeRetouchAsync(...args: Parameters<typeof bakeRetouch>): Promise<HTMLCanvasElement> {
  return runStepsAsync(bakeRetouchSteps(...args));
}

/** A pause (a macrotask, the user's gestures first) once ~30 ms of work have gone by since the last one. */
function breather() {
  let t = performance.now();
  return async () => {
    if (performance.now() - t < 30) return;
    await new Promise((res) => setTimeout(res, 0));
    await freeHands();
    t = performance.now();
  };
}
/** rows per band when reading a canvas of width w (~300k pixels: a few ms each on a Galaxy S22) */
const bandOf = (w: number) => Math.max(1, Math.floor(300_000 / w));
/** A canvas' pixels read in bands with pauses (one getImageData of a 3.9 MP copy held the page 50–140 ms on the S22). */
async function pixelsAsync(c: HTMLCanvasElement, pause: () => Promise<void>): Promise<Uint8ClampedArray> {
  const { width: w, height: h } = c, ctx = c.getContext('2d', { willReadFrequently: true })!, band = bandOf(w);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += band) {
    out.set(ctx.getImageData(0, y, w, Math.min(band, h - y)).data, y * w * 4);
    await pause();
  }
  return out;
}
/** What `run` changed on a small copy (signed RGB): `before` = the copy's pixels; read and worked out band by band. */
async function changeOf(before: Uint8ClampedArray, done: HTMLCanvasElement, pause: () => Promise<void>) {
  const { width: w, height: h } = done, ctx = done.getContext('2d', { willReadFrequently: true })!, band = bandOf(w);
  const data = new Int16Array(w * h * 3);
  for (let y = 0; y < h; y += band) {
    const after = ctx.getImageData(0, y, w, Math.min(band, h - y)).data;
    for (let k = 0, i = y * w * 4, j = y * w * 3; k < after.length; k += 4, i += 4, j += 3) {
      data[j] = after[k] - before[i];
      data[j + 1] = after[k + 1] - before[i + 1];
      data[j + 2] = after[k + 2] - before[i + 2];
    }
    await pause();
  }
  return data;
}

/**
 * The save with the full-size work done natively (lib/nativePhotoSave.ts): what the retouch changes, as small layers, and the
 * shape field. Colour + makeup on a copy (≤ BIG_PASS pixels) of the faces' area, or of the whole photo when they fill it: the
 * same passes and sizes as bakeRetouch. `light` (Luz): a second layer, over the whole photo. The photo itself is read
 * straight from its file at the size needed, never at full size.
 */
export async function retouchLayers(file: Blob, W: number, H: number, faces: Face[], p: RetouchParams, hintFor: HintFor, light: ((c: HTMLCanvasElement) => HTMLCanvasElement) | null): Promise<{ layers: ChangeLayer[]; field: Liquify | null }> {
  const copy = async (x: number, y: number, w: number, h: number, max: number) => {
    const k = Math.min(1, Math.sqrt(max / (w * h)));
    const c = newCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    const bmp = await bitmapOffPage(file, { resizeWidth: c.width, resizeHeight: c.height, resizeQuality: 'high' }, [x, y, w, h]);
    c.getContext('2d', { willReadFrequently: true })!.drawImage(bmp, 0, 0);
    bmp.close();
    return c;
  };
  // (in bands, with pauses: the page stays free while the closed tool's file is made, no block over ~50 ms)
  const pause = breather();
  const pixels = (c: HTMLCanvasElement) => pixelsAsync(c, pause);
  const layers: ChangeLayer[] = [];
  const fs = faces.map((f) => scaleFace(f, W, H));
  let made: { c: HTMLCanvasElement; rect: ChangeLayer['rect'] } | null = null;
  if (fs.length && (hasColour(p) || hasMakeup(p))) {
    let [x0, y0, x1, y1] = retouchArea(fs, p, W, H, 0.5);
    if ((x1 - x0) * (y1 - y0) > W * H * 0.7) [x0, y0, x1, y1] = [0, 0, W, H];
    const cw = x1 - x0, ch = y1 - y0;
    const small = await copy(x0, y0, cw, ch, retouchDebug.bigPass);
    const before = await pixels(small);
    const g = renderRetouchSteps(small, cropFaces(fs, x0, y0, cw, ch).map((f) => scaleFace(f, small.width, small.height)), cropStrokes(p, x0, y0, cw, ch, W, H), undefined, hintFor({ x: x0 / W, y: y0 / H, w: cw / W, h: ch / H }), 0, true, true);
    const done = await runStepsAsync(g);
    const w = done.width, h = done.height;
    layers.push({ data: await changeOf(before, done, pause), w, h, rect: [x0, y0, cw, ch] });
    if (done !== small) small.width = small.height = 0;
    if (light) made = { c: done, rect: [x0, y0, cw, ch] };
    else done.width = done.height = 0;
  }
  if (light) {
    const small = await copy(0, 0, W, H, 3_900_000);
    if (made) {
      const k = small.width / W, q = small.height / H, r = made.rect;
      small.getContext('2d')!.drawImage(made.c, r[0] * k, r[1] * q, r[2] * k, r[3] * q);
      made.c.width = made.c.height = 0;
    }
    const before = await pixels(small);
    // Luz's inputs taken without drawing, then its change worked out on the GPU and read back in bands
    let L: LightInputs | null = null, done: HTMLCanvasElement | null = null;
    captureLight((x) => (L = x), () => void (done = light(small))); // (not taken: `light` did it on the CPU, in `small`)
    const quick = L ? await lightChangeGL(before, small.width, small.height, L, pause) : null;
    if (!quick && L) done = light(small);
    const w = small.width, h = small.height;
    layers.push({ data: quick ?? (await changeOf(before, done ?? small, pause)), w, h, rect: [0, 0, W, H] });
    if (done) (done as HTMLCanvasElement).width = (done as HTMLCanvasElement).height = 0;
    small.width = small.height = 0;
  }
  const field = fs.length ? geometryField(fs, p, W, H) : null;
  return { layers, field: field && !field.isIdentity() ? field : null };
}

async function runStepsAsync<T>(g: Generator<void, T>): Promise<T> {
  let t = performance.now();
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
    if (gpuWait) {
      gpuWait = false;
      await new Promise((res) => setTimeout(res, 4));
      t = performance.now();
    } else if (performance.now() - t > 40) {
      await new Promise((res) => setTimeout(res, 0));
      await freeHands();
      t = performance.now();
    }
  }
}

/**
 * A whole-picture pass done on a copy of at most `maxPx` pixels, its change (signed) added back to the full picture,
 * upscaled, band by band: for smooth changes (colour, light) the full-size pass cost seconds and hundreds of MB on
 * phones. `run` may change the small canvas in place or return another one. `inPlace`: write into `src` itself.
 */
export function addSmallChange(src: HTMLCanvasElement, maxPx: number, run: SmallRun, inPlace = false): HTMLCanvasElement {
  const g = smallChangeSteps(src, maxPx, run, inPlace);
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
  }
}
/** addSmallChange with a pause (a macrotask) every ~40 ms of work */
export async function addSmallChangeAsync(src: HTMLCanvasElement, maxPx: number, run: SmallRun, inPlace = false): Promise<HTMLCanvasElement> {
  const g = smallChangeSteps(src, maxPx, run, inPlace);
  let t = performance.now();
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
    if (performance.now() - t > 40) {
      await new Promise((res) => setTimeout(res, 0));
      await freeHands();
      t = performance.now();
    }
  }
}
/** a small-copy pass: plain, or in steps (a generator: the async form pauses inside it) */
type SmallRun = (small: HTMLCanvasElement) => HTMLCanvasElement | Generator<void, HTMLCanvasElement>;
function* smallChangeSteps(src: HTMLCanvasElement, maxPx: number, run: SmallRun, inPlace: boolean): Generator<void, HTMLCanvasElement> {
  const W = src.width, H = src.height;
  const k = Math.sqrt(maxPx / (W * H));
  const sw = Math.max(1, Math.round(W * k)), sh = Math.max(1, Math.round(H * k));
  const small = newCanvas(sw, sh);
  const sx = small.getContext('2d', { willReadFrequently: true })!;
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(src, 0, 0, sw, sh);
  let before: Uint8ClampedArray | null = sx.getImageData(0, 0, sw, sh).data;
  yield;
  const r = run(small);
  const done = typeof (r as Generator).next === 'function' ? yield* (r as Generator<void, HTMLCanvasElement>) : (r as HTMLCanvasElement);
  yield;
  let after: Uint8ClampedArray | null = done.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, sw, sh).data;
  if (done !== small) done.width = done.height = 0;
  small.width = small.height = 0;
  // the change, signed, 3 channels
  const delta = new Int16Array(sw * sh * 3);
  for (let i = 0, j = 0; i < before.length; i += 4, j += 3) {
    delta[j] = after[i] - before[i];
    delta[j + 1] = after[i + 1] - before[i + 1];
    delta[j + 2] = after[i + 2] - before[i + 2];
  }
  before = after = null; // ~64 MB on a big photo, not needed while the full-size copy is made
  let out = src;
  if (!inPlace) {
    out = document.createElement('canvas');
    out.width = W;
    out.height = H;
  }
  const octx = out.getContext('2d', { willReadFrequently: true })!;
  const sctx = src.getContext('2d', { willReadFrequently: true })!;
  // the columns' sample positions once (the per-pixel maths was most of the time on a 28 MP photo)
  const XA = new Int32Array(W), XB = new Int32Array(W), TX = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * (sw / W) - 0.5));
    XA[x] = Math.floor(fx) * 3;
    XB[x] = Math.min(sw - 1, Math.floor(fx) + 1) * 3;
    TX[x] = fx - Math.floor(fx);
  }
  // one row of the change, upscaled across: reused while the small row stays the same
  const rowA = new Float32Array(W * 3), rowB = new Float32Array(W * 3);
  const fillRow = (row: Float32Array, sy: number) => {
    const base = sy * sw * 3;
    for (let x = 0, j = 0; x < W; x++, j += 3) {
      const a = base + XA[x], b = base + XB[x], t = TX[x];
      row[j] = delta[a] + (delta[b] - delta[a]) * t;
      row[j + 1] = delta[a + 1] + (delta[b + 1] - delta[a + 1]) * t;
      row[j + 2] = delta[a + 2] + (delta[b + 2] - delta[a + 2]) * t;
    }
  };
  let haveA = -1, haveB = -1;
  const BAND = 64;
  for (let y0 = 0; y0 < H; y0 += BAND) {
    yield;
    const bh = Math.min(BAND, H - y0);
    const id = sctx.getImageData(0, y0, W, bh), d = id.data;
    for (let y = 0; y < bh; y++) {
      const fy = Math.min(sh - 1, Math.max(0, (y0 + y + 0.5) * (sh / H) - 0.5));
      const ya = Math.floor(fy), yb = Math.min(sh - 1, ya + 1), ty = fy - ya;
      if (haveA !== ya) {
        if (haveB === ya) rowA.set(rowB);
        else fillRow(rowA, ya);
        haveA = ya;
      }
      if (haveB !== yb) (fillRow(rowB, yb), (haveB = yb));
      for (let x = 0, j = 0, q = y * W * 4; x < W; x++, j += 3, q += 4) {
        d[q] += rowA[j] + (rowB[j] - rowA[j]) * ty; // Uint8ClampedArray clamps and rounds
        d[q + 1] += rowA[j + 1] + (rowB[j + 1] - rowA[j + 1]) * ty;
        d[q + 2] += rowA[j + 2] + (rowB[j + 2] - rowA[j + 2]) * ty;
      }
    }
    octx.putImageData(id, 0, y0);
  }
  return out;
}
