import type { Adjustments, Curves, Levels } from '../types';

/**
 * "Niveles" and "Curvas" (photo editor → Editar): both become one 256-entry table per channel that the colour shader
 * reads (lib/gl.ts: three texture reads per pixel, no extra pass). Red / green / blue curves come after the master
 * curve and the levels, like in other editors.
 */

export const DEFAULT_LEVELS: Levels = { inB: 0, inW: 1, gamma: 1, outB: 0, outW: 1 };
export const DEFAULT_CURVE = [0, 0, 1, 1];

export const levelsActive = (l?: Levels) => !!l && (l.inB !== 0 || l.inW !== 1 || l.gamma !== 1 || l.outB !== 0 || l.outW !== 1);
const curveActive = (pts?: number[]) => !!pts && pts.length >= 4 && !(pts.length === 4 && pts[0] === 0 && pts[1] === 0 && pts[2] === 1 && pts[3] === 1);
export const curvesActive = (c?: Curves) => !!c && (curveActive(c.m) || curveActive(c.r) || curveActive(c.g) || curveActive(c.b));
export const toneActive = (a: Adjustments) => levelsActive(a.levels) || curvesActive(a.curves);

/** Levels on one value 0…1. */
export function applyLevels(v: number, l: Levels) {
  const span = Math.max(1e-4, l.inW - l.inB);
  const t = Math.min(1, Math.max(0, (v - l.inB) / span));
  return l.outB + Math.pow(t, 1 / Math.max(0.05, l.gamma)) * (l.outW - l.outB);
}

/**
 * A smooth curve through the points that never overshoots (monotone cubic, Fritsch–Carlson): pulling one point
 * never makes a dip elsewhere. Points: flat [x0, y0, x1, y1…], x increasing.
 */
export function curveFn(pts: number[] = DEFAULT_CURVE): (x: number) => number {
  const n = pts.length >> 1;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    xs.push(pts[i * 2]);
    ys.push(pts[i * 2 + 1]);
  }
  if (n < 2) return (x) => x;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  const m: number[] = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/** RGBA × 256 table (alpha unused) for the shader, or null when nothing changes. */
export function toneTable(a: Adjustments): Uint8Array | null {
  if (!toneActive(a)) return null;
  const l = a.levels ?? DEFAULT_LEVELS;
  const c = a.curves ?? {};
  const fm = curveFn(c.m);
  const fr = curveFn(c.r);
  const fg = curveFn(c.g);
  const fb = curveFn(c.b);
  const out = new Uint8Array(256 * 4);
  const q = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  for (let i = 0; i < 256; i++) {
    const v = fm(applyLevels(i / 255, l));
    out[i * 4] = q(fr(v));
    out[i * 4 + 1] = q(fg(v));
    out[i * 4 + 2] = q(fb(v));
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** A short key for the table (to upload it to the GPU only when it changes). */
export const toneKey = (a: Adjustments) => JSON.stringify([a.levels ?? 0, a.curves ?? 0]);
