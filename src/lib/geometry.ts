import type { Geo } from '../types';
import { newCanvas } from './canvas';
import { shrinkPerspectiveGL, warpPerspectiveGL } from './perspectiveGL';

/**
 * "Recortar y enderezar" for photos: flips, quarter turns, straighten (any angle), perspective (keystone) and a crop
 * rectangle — baked into a new picture (one undo step, the original kept in `clip.cropFrom`).
 *
 * Spaces:
 * - source: the file's pixels (sw × sh)
 * - oriented: after the flips and the quarter turns (bw × bh); the perspective warp keeps this size
 * - view: the oriented picture turned by `angle` around its centre. The crop rectangle is upright in this space and
 *   its centre is measured from the picture's centre, in oriented pixels.
 * The rectangle must stay inside the turned picture, so the result never has empty corners.
 */

export type Pt = { x: number; y: number };
export type Rect = Geo['rect'];

export const orientedSize = (sw: number, sh: number, rot90: number) => (rot90 % 2 ? { w: sh, h: sw } : { w: sw, h: sh });

/** No change at all: the whole picture. */
export function identityGeo(sw: number, sh: number): Geo {
  return { rot90: 0, flipX: false, flipY: false, angle: 0, pv: 0, ph: 0, rect: { cx: 0, cy: 0, w: sw, h: sh } };
}

export const isIdentity = (g: Geo, sw: number, sh: number) =>
  !g.rot90 && !g.flipX && !g.flipY && !g.angle && !g.pv && !g.ph && Math.abs(g.rect.cx) < 0.5 && Math.abs(g.rect.cy) < 0.5 && Math.abs(g.rect.w - sw) < 1 && Math.abs(g.rect.h - sh) < 1;

const rot = (p: Pt, deg: number): Pt => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};

const rectCorners = (r: Rect): Pt[] => [
  { x: r.cx - r.w / 2, y: r.cy - r.h / 2 },
  { x: r.cx + r.w / 2, y: r.cy - r.h / 2 },
  { x: r.cx + r.w / 2, y: r.cy + r.h / 2 },
  { x: r.cx - r.w / 2, y: r.cy + r.h / 2 },
];

/** Is the (upright, view-space) rectangle inside the picture turned by `angle`? */
export function fits(r: Rect, angle: number, bw: number, bh: number, eps = 0.01) {
  if (r.w < 1 || r.h < 1) return false;
  return rectCorners(r).every((p) => {
    const q = rot(p, -angle);
    return Math.abs(q.x) <= bw / 2 + eps && Math.abs(q.y) <= bh / 2 + eps;
  });
}

/** The biggest centred rectangle with this shape (w / h; null = the picture's own) inside the turned picture. */
export function maxRect(aspect: number | null, angle: number, bw: number, bh: number): Rect {
  const a = aspect ?? bw / bh;
  const t = (Math.abs(angle) * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  // a centred w × h fits when w·c + h·s ≤ bw and w·s + h·c ≤ bh (with w = a·h)
  const h = Math.min(bw / (a * c + s), bh / (a * s + c));
  return { cx: 0, cy: 0, w: a * h, h };
}

/**
 * The rectangle as close to `want` as the turned picture allows, coming from `from` (which fits): the furthest
 * point on the way from one to the other that still fits. Used while dragging handles.
 */
export function towards(from: Rect, want: Rect, angle: number, bw: number, bh: number): Rect {
  if (fits(want, angle, bw, bh)) return want;
  if (!fits(from, angle, bw, bh)) return fitInside(want, angle, bw, bh);
  let lo = 0;
  let hi = 1;
  const mix = (k: number): Rect => ({
    cx: from.cx + (want.cx - from.cx) * k,
    cy: from.cy + (want.cy - from.cy) * k,
    w: from.w + (want.w - from.w) * k,
    h: from.h + (want.h - from.h) * k,
  });
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (fits(mix(m), angle, bw, bh)) lo = m;
    else hi = m;
  }
  return mix(lo);
}

/**
 * Makes a rectangle fit (after a turn, a new angle or a new shape): first slid towards the centre, then shrunk
 * around its own centre if it still doesn't fit. Keeps its shape.
 */
export function fitInside(r: Rect, angle: number, bw: number, bh: number): Rect {
  if (fits(r, angle, bw, bh)) return r;
  const big = maxRect(r.w / r.h, angle, bw, bh);
  // never bigger than the biggest of this shape
  let cur: Rect = r.w > big.w ? { cx: r.cx, cy: r.cy, w: big.w, h: big.h } : { ...r };
  // slide towards the centre until it fits (the centred one always does at this size)
  let lo = 0;
  let hi = 1;
  const at = (k: number): Rect => ({ ...cur, cx: cur.cx * (1 - k), cy: cur.cy * (1 - k) });
  if (fits(at(1), angle, bw, bh)) {
    for (let i = 0; i < 24; i++) {
      const m = (lo + hi) / 2;
      if (fits(at(m), angle, bw, bh)) hi = m;
      else lo = m;
    }
    return at(hi);
  }
  // still too big at the centre: shrink
  lo = 0;
  hi = 1;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (fits({ cx: 0, cy: 0, w: cur.w * m, h: cur.h * m }, angle, bw, bh)) lo = m;
    else hi = m;
  }
  cur = { cx: 0, cy: 0, w: cur.w * lo, h: cur.h * lo };
  return cur;
}

/* ---------- perspective ---------- */

/** 3×3 homography (row-major, h[8] = 1) taking the four `from` points to the four `to` points. */
function homography(from: Pt[], to: Pt[]): number[] {
  // solve A·h = b for the 8 unknowns
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: u, y: v } = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    const d = A[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / (A[i][i] || 1e-12)), 1];
}

export const applyH = (h: number[], p: Pt): Pt => {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  return { x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w };
};

const KEYSTONE = 0.3;
/**
 * Perspective as a map from the result to the picture, in −1…1 coordinates: the result's corners come from a quad
 * INSIDE the picture (one edge pulled in), so the warped picture always fills its frame — no empty corners.
 * pv > 0 stretches the top (fixes buildings leaning back), ph > 0 the left side.
 */
export function perspectiveH(pv: number, ph: number): number[] | null {
  if (!pv && !ph) return null;
  const v = KEYSTONE * Math.abs(pv);
  const hh = KEYSTONE * Math.abs(ph);
  // result corners TL, TR, BR, BL ← these source points
  const src: Pt[] = [
    { x: -1, y: -1 },
    { x: 1, y: -1 },
    { x: 1, y: 1 },
    { x: -1, y: 1 },
  ];
  if (pv > 0) (src[0].x += v), (src[1].x -= v);
  else if (pv < 0) (src[3].x += v), (src[2].x -= v);
  if (ph > 0) (src[0].y += hh), (src[3].y -= hh);
  else if (ph < 0) (src[1].y += hh), (src[2].y -= hh);
  return homography(
    [
      { x: -1, y: -1 },
      { x: 1, y: -1 },
      { x: 1, y: 1 },
      { x: -1, y: 1 },
    ],
    src,
  );
}

/* ---------- mapping points (layers above the photo follow it) ---------- */

/** A point of the source picture → the same point in the cropped result (perspective left out). */
export function sourceToResult(g: Geo, sw: number, sh: number, p: Pt): Pt {
  // source → oriented (centred)
  let x = p.x - sw / 2;
  let y = p.y - sh / 2;
  if (g.flipX) x = -x;
  if (g.flipY) y = -y;
  for (let i = 0; i < ((g.rot90 % 4) + 4) % 4; i++) [x, y] = [-y, x]; // clockwise
  // oriented → view → result
  const v = rot({ x, y }, g.angle);
  return { x: v.x - (g.rect.cx - g.rect.w / 2), y: v.y - (g.rect.cy - g.rect.h / 2) };
}

/** The inverse of sourceToResult. */
export function resultToSource(g: Geo, sw: number, sh: number, p: Pt): Pt {
  const v = { x: p.x + g.rect.cx - g.rect.w / 2, y: p.y + g.rect.cy - g.rect.h / 2 };
  let { x, y } = rot(v, -g.angle);
  for (let i = 0; i < ((g.rot90 % 4) + 4) % 4; i++) [x, y] = [y, -x]; // counter-clockwise
  if (g.flipY) y = -y;
  if (g.flipX) x = -x;
  return { x: x + sw / 2, y: y + sh / 2 };
}

/* ---------- drawing (browser only) ---------- */

type Drawable = CanvasImageSource & { width: number; height: number };

/** The picture flipped and turned by quarters, at `scale` (1 = its own pixels). */
export function orientedCanvas(img: CanvasImageSource, sw: number, sh: number, g: Pick<Geo, 'rot90' | 'flipX' | 'flipY'>, scale = 1): HTMLCanvasElement {
  const o = orientedSize(sw, sh, g.rot90);
  const c = newCanvas(Math.max(1, Math.round(o.w * scale)), Math.max(1, Math.round(o.h * scale)));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(((g.rot90 % 4) * Math.PI) / 2);
  ctx.scale(g.flipX ? -1 : 1, g.flipY ? -1 : 1);
  ctx.drawImage(img, (-sw * scale) / 2, (-sh * scale) / 2, sw * scale, sh * scale);
  return c;
}

/** Perspective warp on the CPU (bilinear), same size. Returns the input when there is no perspective. */
export function warpCanvas(src: HTMLCanvasElement, pv: number, ph: number): HTMLCanvasElement {
  const H = perspectiveH(pv, ph);
  if (!H) return src;
  const w = src.width;
  const h = src.height;
  const out = newCanvas(w, h);
  // the GPU first (the same map, ~0.8 s → a few ms a step on phones); the CPU loop when there is no WebGL2
  if (warpPerspectiveGL(src, H, out)) {
    if (w * h > 4_000_000) shrinkPerspectiveGL(); // a full-size bake: its GPU copy goes now
    return out;
  }
  const sd = src.getContext('2d')!.getImageData(0, 0, w, h).data;
  const octx = out.getContext('2d')!;
  const img = octx.createImageData(w, h);
  const od = img.data;
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h * 2 - 1;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / w * 2 - 1;
      const den = H[6] * nx + H[7] * ny + H[8];
      const sx = ((H[0] * nx + H[1] * ny + H[2]) / den + 1) * 0.5 * w - 0.5;
      const sy = ((H[3] * nx + H[4] * ny + H[5]) / den + 1) * 0.5 * h - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(h - 1, Math.floor(sy)));
      const x1 = Math.min(w - 1, x0 + 1);
      const y1 = Math.min(h - 1, y0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));
      const i00 = (y0 * w + x0) * 4;
      const i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4;
      const i11 = (y1 * w + x1) * 4;
      const o = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) {
        const top = sd[i00 + k] + (sd[i10 + k] - sd[i00 + k]) * fx;
        const bot = sd[i01 + k] + (sd[i11 + k] - sd[i01 + k]) * fx;
        od[o + k] = top + (bot - top) * fy;
      }
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/** Bakes the geometry into a new picture at the source's own resolution (×scale). */
export function bakeGeometry(img: Drawable | CanvasImageSource, sw: number, sh: number, g: Geo, scale = 1): HTMLCanvasElement {
  const o = orientedSize(sw, sh, g.rot90);
  const oriented = warpCanvas(orientedCanvas(img, sw, sh, g, scale), g.pv, g.ph);
  const out = newCanvas(Math.max(1, Math.round(g.rect.w * scale)), Math.max(1, Math.round(g.rect.h * scale)));
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(out.width / 2 - g.rect.cx * scale, out.height / 2 - g.rect.cy * scale);
  ctx.rotate((g.angle * Math.PI) / 180);
  ctx.drawImage(oriented, (-o.w * scale) / 2, (-o.h * scale) / 2, o.w * scale, o.h * scale);
  return out;
}
