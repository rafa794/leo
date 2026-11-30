import { describe, expect, it } from 'vitest';
import { Liquify, warpPixels } from '../../src/lib/liquify';

const noise = (w: number, h: number) => {
  const d = new Uint8ClampedArray(w * h * 4);
  let s = 7;
  for (let i = 0; i < d.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    d[i] = i % 4 === 3 ? 255 : s & 255;
  }
  return d;
};

describe('remodelar (liquify) field', () => {
  it('starts as the identity and renders the picture unchanged', () => {
    const L = new Liquify(64, 48);
    expect(L.isIdentity()).toBe(true);
    const src = noise(64, 48), out = new Uint8ClampedArray(src.length);
    warpPixels(src, 64, 48, out, 64, 48, L);
    expect(Array.from(out)).toEqual(Array.from(src));
  });

  it('push drags the picture in the stroke direction', () => {
    const L = new Liquify(200, 200);
    L.stroke('push', 110, 100, 100, 100, 30, 1);
    // what was at (100, 100) now shows at (110, 100): the output there reads ~10 px to the left
    const d = L.sample(110, 100);
    expect(d.x).toBeLessThan(-7);
    expect(d.x).toBeGreaterThan(-11);
    expect(Math.abs(d.y)).toBeLessThan(0.5);
    // outside the brush nothing moves
    expect(L.sample(10, 10)).toEqual({ x: 0, y: 0 });
    expect(L.sample(110, 160).x).toBe(0);
  });

  it('a long push follows the finger (composed in small steps)', () => {
    const L = new Liquify(400, 200);
    L.stroke('push', 160, 100, 100, 100, 40, 1);
    expect(L.sample(160, 100).x).toBeLessThan(-45);
    // the content keeps its order (no fold): read positions grow along the row
    let last = -Infinity;
    for (let x = 60; x <= 220; x += 2) {
      const r = x + L.sample(x, 100).x;
      expect(r).toBeGreaterThanOrEqual(last - 1e-3);
      last = r;
    }
  });

  it('pinch reads further out, bloat closer in, twirl sideways', () => {
    const P = new Liquify(200, 200);
    P.stroke('pinch', 100, 100, 100, 100, 50, 1);
    expect(P.sample(120, 100).x).toBeGreaterThan(0);
    const B = new Liquify(200, 200);
    B.stroke('bloat', 100, 100, 100, 100, 50, 1);
    expect(B.sample(120, 100).x).toBeLessThan(0);
    const T = new Liquify(200, 200);
    T.stroke('twirlR', 100, 100, 100, 100, 50, 1);
    const t = T.sample(120, 100);
    expect(Math.abs(t.y)).toBeGreaterThan(Math.abs(t.x));
    const T2 = new Liquify(200, 200);
    T2.stroke('twirlL', 100, 100, 100, 100, 50, 1);
    expect(Math.sign(T2.sample(120, 100).y)).toBe(-Math.sign(t.y));
  });

  it('restore brings the field back to zero', () => {
    const L = new Liquify(200, 200);
    L.stroke('push', 120, 100, 100, 100, 30, 1);
    L.stroke('bloat', 80, 80, 80, 80, 30, 1);
    expect(L.isIdentity()).toBe(false);
    for (let i = 0; i < 60; i++) {
      L.stroke('restore', 110, 100, 110, 100, 80, 1);
      L.stroke('restore', 80, 80, 80, 80, 80, 1);
    }
    expect(L.isIdentity(0.05)).toBe(true);
  });

  it('snapshots undo, clones are independent', () => {
    const L = new Liquify(100, 100);
    const snap = L.snapshot();
    L.stroke('push', 60, 50, 50, 50, 20, 1);
    const c = L.clone();
    L.restore(snap);
    expect(L.isIdentity()).toBe(true);
    expect(c.isIdentity()).toBe(false);
    const v = L.version;
    L.reset();
    expect(L.version).toBeGreaterThan(v);
  });

  it('renders a pushed bar moved, at any output scale', () => {
    // a white vertical bar at x = 40…44 on black, pushed right by 10 px
    const w = 100, h = 60;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 40; x < 45; x++) src.set([255, 255, 255, 255], (y * w + x) * 4);
    for (let i = 3; i < src.length; i += 4) src[i] = 255;
    const L = new Liquify(w, h);
    L.stroke('push', 52, 30, 42, 30, 25, 1);
    const out = new Uint8ClampedArray(src.length);
    warpPixels(src, w, h, out, w, h, L);
    const row = (img: Uint8ClampedArray, ww: number, y: number) => {
      let sx = 0, n = 0;
      for (let x = 0; x < ww; x++) {
        const v = img[(y * ww + x) * 4];
        sx += x * v;
        n += v;
      }
      return sx / n;
    };
    expect(row(out, w, 30)).toBeGreaterThan(50);
    expect(row(out, w, 2)).toBeCloseTo(42, 0); // far from the brush: unchanged
    // half-size output of the same field
    const half = new Uint8ClampedArray((w / 2) * (h / 2) * 4);
    warpPixels(src, w, h, half, w / 2, h / 2, L);
    expect(row(half, w / 2, 15) * 2).toBeGreaterThan(48);
  });
});
