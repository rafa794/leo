/**
 * «Efectos IA › Cara»: the pure geometry (no DOM, unit-tested in Node). A face found by the face landmarker (478
 * points, normalized 0…1, interleaved x, y) is reduced to what the effects need: eyes, mouth, top of the head, size,
 * tilt and the outline. The warps («Cabeza grande», «Ojos grandes»…) become a short list of GPU warp items.
 */
import { FACE_OVAL, LEFT_EYE, LIPS_OUTER, RIGHT_EYE } from './faceMesh';

export interface P {
  x: number;
  y: number;
}
/** One face in pixels of the picture it is drawn on. */
export interface FaceInfo {
  cx: number;
  cy: number;
  /** box of the outline */
  w: number;
  h: number;
  /** tilt (radians, 0 = upright) */
  angle: number;
  /** top of the forehead → chin */
  size: number;
  top: P;
  chin: P;
  /** unit vector pointing up the face */
  up: P;
  /** the eye on the LEFT of the picture, the one on the right */
  le: P;
  re: P;
  eyeR: number;
  mouth: P;
  mouthW: number;
  mouthOpen: number;
  oval: P[];
}

/** Normalized landmarks (x0, y0, x1, y1…) → a face in pixels of a w × h picture. */
export function faceInfo(pts: ArrayLike<number>, w: number, h: number): FaceInfo {
  const p = (i: number): P => ({ x: pts[i * 2] * w, y: pts[i * 2 + 1] * h });
  const avg = (idx: readonly number[]): P => {
    let x = 0, y = 0;
    for (const i of idx) (x += pts[i * 2]), (y += pts[i * 2 + 1]);
    return { x: (x / idx.length) * w, y: (y / idx.length) * h };
  };
  const d = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
  let le = avg(RIGHT_EYE), re = avg(LEFT_EYE); // (subject's right eye = left of the picture)
  if (le.x > re.x) [le, re] = [re, le];
  const top = p(10), chin = p(152);
  const size = Math.max(1, d(top, chin));
  const oval = FACE_OVAL.map(p);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sx = 0, sy = 0;
  for (const q of oval) {
    x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y);
    (sx += q.x), (sy += q.y);
  }
  return {
    cx: sx / oval.length,
    cy: sy / oval.length,
    w: x1 - x0,
    h: y1 - y0,
    angle: Math.atan2(re.y - le.y, re.x - le.x),
    size,
    top,
    chin,
    up: { x: (top.x - chin.x) / size, y: (top.y - chin.y) / size },
    le,
    re,
    eyeR: Math.max(1, (d(p(33), p(133)) + d(p(362), p(263))) / 4),
    mouth: avg(LIPS_OUTER),
    mouthW: d(p(61), p(291)),
    mouthOpen: d(p(13), p(14)),
    oval,
  };
}

/**
 * One warp: inside the ellipse (cx, cy, rx, ry) the picture is scaled by (1 + sx·w, 1 + sy·w) around its centre,
 * w = (1 − r²)² (1 in the middle, 0 at the edge, so nothing tears); `wave` sways it sideways. Positive = bigger.
 */
export type WarpItem = [cx: number, cy: number, rx: number, ry: number, sx: number, sy: number, wave: number];
export const WARP_IDS = ['bighead', 'bigmouth', 'bigeyes', 'tinyface', 'stretch', 'squash', 'wavy'];
/** at most this many warp items reach the shader (5 faces × 2 eyes) */
export const MAX_WARPS = 10;

/** The warp items of effect `id` at intensity k (0…1) for these faces ([] = not a warp). */
export function warpItems(id: string, faces: readonly FaceInfo[], k: number): WarpItem[] {
  const out: WarpItem[] = [];
  for (const f of faces) {
    const R = Math.max(f.w, f.h);
    const c = { x: f.cx + f.up.x * f.size * 0.08, y: f.cy + f.up.y * f.size * 0.08 };
    if (id === 'bighead') out.push([c.x, c.y, R * 1.05, R * 1.15, 0.55 * k, 0.55 * k, 0]);
    else if (id === 'tinyface') out.push([c.x, c.y, R * 1.0, R * 1.1, -0.5 * k, -0.5 * k, 0]);
    else if (id === 'stretch') out.push([f.cx, f.cy, R * 0.9, R * 1.2, -0.15 * k, 0.6 * k, 0]);
    else if (id === 'squash') out.push([f.cx, f.cy, R * 1.0, R * 1.0, 0.4 * k, -0.4 * k, 0]);
    else if (id === 'wavy') out.push([f.cx, f.cy, R * 0.95, R * 1.05, 0, 0, k]);
    else if (id === 'bigmouth') out.push([f.mouth.x, f.mouth.y, f.mouthW * 1.1, f.mouthW * 0.9, 0.75 * k, 0.75 * k, 0]);
    else if (id === 'bigeyes') for (const e of [f.le, f.re]) out.push([e.x, e.y, f.eyeR * 3.2, f.eyeR * 3.2, 0.7 * k, 0.7 * k, 0]);
  }
  return out.slice(0, MAX_WARPS);
}

/** Where pixel (x, y) takes its colour from (the shader's maths, here for tests and the canvas fallback). */
export function warpSource(items: readonly WarpItem[], x: number, y: number, t: number): P {
  let qx = x, qy = y;
  for (const [cx, cy, rx, ry, sx, sy, wave] of items) {
    const dx = (x - cx) / rx, dy = (y - cy) / ry, r2 = dx * dx + dy * dy;
    if (r2 >= 1) continue;
    const w = (1 - r2) * (1 - r2);
    // a bigger face = each pixel reads from closer to the centre
    qx -= ((x - cx) * sx * w) / (1 + sx * w);
    qy -= ((y - cy) * sy * w) / (1 + sy * w);
    qx += wave * w * rx * 0.12 * Math.sin((y / ry) * 12 + t * 5);
  }
  return { x: qx, y: qy };
}

/** Faces between two samples of a video (same faces, same order): linear in between; otherwise the nearer one. */
export function lerpFaces(a: Float32Array[], b: Float32Array[], u: number): Float32Array[] {
  if (a.length !== b.length) return u < 0.5 ? a : b;
  return a.map((fa, i) => {
    const fb = b[i];
    if (fb.length !== fa.length) return u < 0.5 ? fa : fb;
    const o = new Float32Array(fa.length);
    for (let j = 0; j < fa.length; j++) o[j] = fa[j] + (fb[j] - fa[j]) * u;
    return o;
  });
}
