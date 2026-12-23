/**
 * MediaPipe Face Landmarker (478-point face mesh, Apache-2.0) index tables and the pure geometry / raster helpers used by
 * the face retouch (`faceRetouch.ts`). Nothing here touches the DOM, so it is unit-tested in Node.
 *
 * "Right" / "left" in the names are the SUBJECT's sides (MediaPipe's convention): the subject's right eye is on the
 * LEFT of the picture. Every polygon is listed in order around its outline.
 */
import { gpuBoxBlur } from './gpuBlur';

/** The face outline, from the top of the forehead (10) clockwise on the picture, through the chin (152). */
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];
export const RIGHT_EYE = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
export const LEFT_EYE = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382];
/** Lower eyelids, outer corner → inner corner. */
export const RIGHT_LOWER_LID = [33, 7, 163, 144, 145, 153, 154, 155, 133];
export const LEFT_LOWER_LID = [263, 249, 390, 373, 374, 380, 381, 382, 362];
export const RIGHT_BROW = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
export const LEFT_BROW = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
export const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
export const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
/** Nose wings, nostrils and tip (kept out of the smoothing a bit: the nostrils' dark edges are not blemishes). */
export const NOSE_BASE = [129, 98, 97, 2, 326, 327, 358, 1];
/** Jaw / cheek points pulled in by "Afinar rostro" (higher → lower), with how much each one moves. */
export const SLIM_RIGHT = [93, 132, 58, 172, 136];
export const SLIM_LEFT = [323, 361, 288, 397, 365];
export const SLIM_WEIGHTS = [0.55, 0.85, 1, 0.9, 0.6];
export const LM = {
  foreheadTop: 10,
  chin: 152,
  betweenEyes: 168,
  noseTip: 1,
  noseTop: 4,
  rightWing: 129,
  leftWing: 358,
  mouthRight: 61,
  mouthLeft: 291,
  rightCheekSide: 234,
  leftCheekSide: 454,
  rightEyeOuter: 33,
  rightEyeInner: 133,
  leftEyeOuter: 263,
  leftEyeInner: 362,
  rightEyeBottom: 145,
  leftEyeBottom: 374,
  rightIris: 468,
  leftIris: 473,
} as const;

export interface Vec {
  x: number;
  y: number;
}

/** One detected face: the 478 landmarks as x0, y0, x1, y1… in pixels of a `width` × `height` picture. */
export interface Face {
  points: Float32Array;
  width: number;
  height: number;
  /** Bounding box of the face outline, same pixels. */
  box: { x: number; y: number; w: number; h: number };
}

export const pt = (f: Face, i: number): Vec => ({ x: f.points[i * 2], y: f.points[i * 2 + 1] });
export const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const centroid = (f: Face, idx: readonly number[]): Vec => {
  let x = 0, y = 0;
  for (const i of idx) {
    x += f.points[i * 2];
    y += f.points[i * 2 + 1];
  }
  return { x: x / idx.length, y: y / idx.length };
};

/** Builds a Face from MediaPipe's normalized landmarks. */
export function faceFromNormalized(lm: readonly { x: number; y: number }[], width: number, height: number): Face {
  const points = new Float32Array(lm.length * 2);
  lm.forEach((p, i) => {
    points[i * 2] = p.x * width;
    points[i * 2 + 1] = p.y * height;
  });
  const f: Face = { points, width, height, box: { x: 0, y: 0, w: 0, h: 0 } };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of FACE_OVAL) {
    const p = pt(f, i);
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  f.box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return f;
}

/** The same face for a picture drawn at another size (preview canvas vs. full photo). */
export function scaleFace(f: Face, width: number, height: number): Face {
  if (f.width === width && f.height === height) return f;
  const sx = width / f.width, sy = height / f.height;
  const points = new Float32Array(f.points.length);
  for (let i = 0; i < points.length; i += 2) {
    points[i] = f.points[i] * sx;
    points[i + 1] = f.points[i + 1] * sy;
  }
  return { points, width, height, box: { x: f.box.x * sx, y: f.box.y * sy, w: f.box.w * sx, h: f.box.h * sy } };
}

/** The face's own axes (it may be tilted): `down` = forehead → chin, `right` = towards the picture's right. */
export interface FaceFrame {
  down: Vec;
  right: Vec;
  /** Face width (cheek to cheek) and height (top of the forehead to chin), pixels. */
  w: number;
  h: number;
  center: Vec;
}

export function faceFrame(f: Face): FaceFrame {
  const top = pt(f, LM.foreheadTop), chin = pt(f, LM.chin);
  const h = Math.max(1e-3, dist(top, chin));
  const down = { x: (chin.x - top.x) / h, y: (chin.y - top.y) / h };
  const a = pt(f, LM.rightCheekSide), b = pt(f, LM.leftCheekSide);
  return { down, right: { x: down.y, y: -down.x }, w: Math.max(1e-3, dist(a, b)), h, center: lerp(a, b, 0.5) };
}

/** Smooth bump: 1 at the centre, 0 at (and beyond) t = 1, flat at both ends. */
export const falloff = (t: number) => (t >= 1 ? 0 : (1 - t * t) * (1 - t * t));

/** Polygon (flat x, y list) scaled around its own centroid. */
export function scalePoly(xy: number[], k: number): number[] {
  let cx = 0, cy = 0;
  const n = xy.length / 2;
  for (let i = 0; i < xy.length; i += 2) {
    cx += xy[i];
    cy += xy[i + 1];
  }
  cx /= n;
  cy /= n;
  return xy.map((v, i) => (i % 2 ? cy + (v - cy) * k : cx + (v - cx) * k));
}

/** A mask raster covering part of the picture: pixel (i, j) has its centre at picture (x0 + (i + .5) / s, y0 + (j + .5) / s). */
export interface Raster {
  data: Uint8Array;
  w: number;
  h: number;
  x0: number;
  y0: number;
  /** mask pixels per picture pixel */
  s: number;
}

export const newRaster = (w: number, h: number, x0: number, y0: number, s: number): Raster => ({
  data: new Uint8Array(w * h),
  w,
  h,
  x0,
  y0,
  s,
});

/**
 * Fills a polygon (picture coordinates, flat x, y list) with scanlines (even-odd rule).
 * mode 'max' raises pixels to `value`, 'min' lowers them to `value` (cuts holes), 'mul' multiplies by value / 255.
 */
export function fillPolygon(r: Raster, xy: number[], value: number, mode: 'max' | 'min' | 'mul' = 'max') {
  const n = xy.length / 2;
  if (n < 3) return;
  const X = new Float64Array(n), Y = new Float64Array(n);
  let yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < n; i++) {
    X[i] = (xy[i * 2] - r.x0) * r.s - 0.5;
    Y[i] = (xy[i * 2 + 1] - r.y0) * r.s - 0.5;
    yMin = Math.min(yMin, Y[i]);
    yMax = Math.max(yMax, Y[i]);
  }
  const j0 = Math.max(0, Math.ceil(yMin)), j1 = Math.min(r.h - 1, Math.floor(yMax));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    xs.length = 0;
    for (let i = 0, k = n - 1; i < n; k = i++) {
      const ya = Y[k], yb = Y[i];
      if ((ya <= j && yb > j) || (yb <= j && ya > j)) xs.push(X[k] + ((j - ya) / (yb - ya)) * (X[i] - X[k]));
    }
    xs.sort((a, b) => a - b);
    const row = j * r.w;
    for (let q = 0; q + 1 < xs.length; q += 2) {
      const a = Math.max(0, Math.ceil(xs[q])), b = Math.min(r.w - 1, Math.floor(xs[q + 1]));
      for (let i = a; i <= b; i++) {
        const o = row + i;
        if (mode === 'max') r.data[o] = Math.max(r.data[o], value);
        else if (mode === 'min') r.data[o] = Math.min(r.data[o], value);
        else r.data[o] = (r.data[o] * value) / 255;
      }
    }
  }
}

/** Soft elliptical blob (Gaussian-like, `falloff`) with axes along `ax` (radius ra) and its perpendicular (radius rb). */
export function drawBlob(r: Raster, c: Vec, ax: Vec, ra: number, rb: number, value = 255) {
  const R = Math.max(ra, rb);
  const i0 = Math.max(0, Math.floor((c.x - R - r.x0) * r.s)), i1 = Math.min(r.w - 1, Math.ceil((c.x + R - r.x0) * r.s));
  const j0 = Math.max(0, Math.floor((c.y - R - r.y0) * r.s)), j1 = Math.min(r.h - 1, Math.ceil((c.y + R - r.y0) * r.s));
  for (let j = j0; j <= j1; j++) {
    const y = r.y0 + (j + 0.5) / r.s - c.y;
    for (let i = i0; i <= i1; i++) {
      const x = r.x0 + (i + 0.5) / r.s - c.x;
      const u = (x * ax.x + y * ax.y) / ra, v = (-x * ax.y + y * ax.x) / rb;
      const w = falloff(Math.sqrt(u * u + v * v));
      if (w > 0) {
        const o = j * r.w + i;
        r.data[o] = Math.max(r.data[o], Math.round(value * w));
      }
    }
  }
}

/** A thick line (capsule) from a to b, `radius` wide, solid (blur it afterwards). */
export function drawCapsule(r: Raster, a: Vec, b: Vec, radius: number, value = 255) {
  const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - radius - r.x0) * r.s));
  const i1 = Math.min(r.w - 1, Math.ceil((Math.max(a.x, b.x) + radius - r.x0) * r.s));
  const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - radius - r.y0) * r.s));
  const j1 = Math.min(r.h - 1, Math.ceil((Math.max(a.y, b.y) + radius - r.y0) * r.s));
  const dx = b.x - a.x, dy = b.y - a.y, L2 = Math.max(1e-9, dx * dx + dy * dy);
  for (let j = j0; j <= j1; j++) {
    const y = r.y0 + (j + 0.5) / r.s;
    for (let i = i0; i <= i1; i++) {
      const x = r.x0 + (i + 0.5) / r.s;
      const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / L2));
      if (Math.hypot(x - a.x - t * dx, y - a.y - t * dy) <= radius) {
        const o = j * r.w + i;
        r.data[o] = Math.max(r.data[o], value);
      }
    }
  }
}

/** Box blur, 3 passes (≈ Gaussian with σ ≈ radius), in place. Radius in mask pixels. */
export function blurRaster(r: Raster, radius: number) {
  const it = blurRasterSteps(r, radius);
  while (!it.next().done);
}
/** blurRaster with a step every 96 rows / columns on the CPU (a face mask: 20–50 ms in one go on a Galaxy S22). */
export function* blurRasterSteps(r: Raster, radius: number): Generator<void, void> {
  const rad = Math.round(radius);
  if (rad < 1) return;
  const { w, h, data } = r;
  if (gpuBoxBlur(data, w, h, rad, 3, true)) return; // (GPU: same result, ~1 s of main thread less on opening)
  const buf = new Float32Array(Math.max(w, h));
  const line = new Float32Array(Math.max(w, h));
  const pass = (len: number, get: (k: number) => number, set: (k: number, v: number) => void) => {
    for (let k = 0; k < len; k++) line[k] = get(k);
    for (let it = 0; it < 3; it++) {
      // running sum with clamped edges
      let s = line[0] * (rad + 1);
      for (let k = 1; k <= rad; k++) s += line[Math.min(len - 1, k)];
      const inv = 1 / (2 * rad + 1);
      for (let k = 0; k < len; k++) {
        buf[k] = s * inv;
        s += line[Math.min(len - 1, k + rad + 1)] - line[Math.max(0, k - rad)];
      }
      line.set(buf.subarray(0, len));
    }
    for (let k = 0; k < len; k++) set(k, line[k]);
  };
  for (let j = 0; j < h; j++) {
    if (j && j % 96 === 0) yield;
    const row = j * w;
    pass(w, (k) => data[row + k], (k, v) => (data[row + k] = Math.round(v)));
  }
  for (let i = 0; i < w; i++) {
    if (i % 96 === 0) yield;
    pass(h, (k) => data[k * w + i], (k, v) => (data[k * w + i] = Math.round(v)));
  }
}

/** Bilinear read of a raster at picture coordinates, 0…1 (0 outside). */
export function sampleRaster(r: Raster, x: number, y: number): number {
  const fx = (x - r.x0) * r.s - 0.5, fy = (y - r.y0) * r.s - 0.5;
  if (fx < -1 || fy < -1 || fx > r.w || fy > r.h) return 0;
  const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
  // (no closure: this runs for every pixel of every mask, an allocation per call was slow on phones)
  const w = r.w, h = r.h, d = r.data;
  const inX0 = i >= 0 && i < w, inX1 = i + 1 >= 0 && i + 1 < w, inY0 = j >= 0 && j < h, inY1 = j + 1 >= 0 && j + 1 < h;
  const a00 = inX0 && inY0 ? d[j * w + i] : 0, a10 = inX1 && inY0 ? d[j * w + i + 1] : 0;
  const a01 = inX0 && inY1 ? d[(j + 1) * w + i] : 0, a11 = inX1 && inY1 ? d[(j + 1) * w + i + 1] : 0;
  return ((a00 * (1 - tx) + a10 * tx) * (1 - ty) + (a01 * (1 - tx) + a11 * tx) * ty) / 255;
}

/**
 * The face outline with the forehead raised towards the hairline: MediaPipe's oval stops around mid-forehead, so every
 * outline point above the eyes moves up by `k` × its height above the eye line (k = 0 → the plain oval).
 */
export function foreheadOval(f: Face, k: number): number[] {
  const fr = faceFrame(f);
  const e = lerp(pt(f, LM.rightEyeOuter), pt(f, LM.leftEyeOuter), 0.5);
  return FACE_OVAL.flatMap((i) => {
    const p = pt(f, i);
    const t = (p.x - e.x) * fr.down.x + (p.y - e.y) * fr.down.y; // < 0 above the eyes
    const m = t < 0 ? -t * k : 0;
    return [p.x - fr.down.x * m, p.y - fr.down.y * m];
  });
}

export const polyOf = (f: Face, idx: readonly number[]) => idx.flatMap((i) => [f.points[i * 2], f.points[i * 2 + 1]]);
