import { describe, expect, it } from 'vitest';
import { applyLevels, curveFn, toneActive, toneTable, DEFAULT_LEVELS } from '../../src/lib/tone';
import { adjustPixel, applyLocal, NO_LOCAL } from '../../src/lib/localAdjust';
import { FRAMES } from '../../src/lib/frames';
import { TEXTURES } from '../../src/lib/textures';
import { defaultAdjust } from '../../src/store/editor';

describe('levels and curves', () => {
  it('neutral settings change nothing', () => {
    expect(toneActive(defaultAdjust())).toBe(false);
    expect(toneTable(defaultAdjust())).toBeNull();
    for (const v of [0, 0.3, 1]) expect(applyLevels(v, DEFAULT_LEVELS)).toBeCloseTo(v);
    const f = curveFn();
    for (const v of [0, 0.25, 0.8, 1]) expect(f(v)).toBeCloseTo(v);
  });
  it('levels stretch the input range and gamma lifts the mid-tones', () => {
    const l = { inB: 0.2, inW: 0.8, gamma: 1, outB: 0, outW: 1 };
    expect(applyLevels(0.2, l)).toBeCloseTo(0);
    expect(applyLevels(0.8, l)).toBeCloseTo(1);
    expect(applyLevels(0.5, { ...DEFAULT_LEVELS, gamma: 2 })).toBeGreaterThan(0.6);
  });
  it('the curve goes through its points and never overshoots', () => {
    const pts = [0, 0, 0.25, 0.15, 0.75, 0.86, 1, 1];
    const f = curveFn(pts);
    expect(f(0.25)).toBeCloseTo(0.15);
    expect(f(0.75)).toBeCloseTo(0.86);
    let prev = -1;
    for (let x = 0; x <= 1; x += 0.01) {
      const y = f(x);
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9); // monotone
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
      prev = y;
    }
    const t = toneTable({ ...defaultAdjust(), curves: { m: pts } })!;
    expect(t.length).toBe(1024);
    expect(t[64 * 4]).toBeLessThan(64); // darker shadows
  });
});

describe('adjustment brush', () => {
  it('only changes where the mask is painted', () => {
    const src = new Uint8ClampedArray([100, 100, 100, 255, 100, 100, 100, 255]);
    const mask = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]);
    const out = applyLocal(src, mask, { ...NO_LOCAL, exposure: 60 });
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[4]).toBeGreaterThan(150);
    expect(adjustPixel(10, 20, 30, NO_LOCAL)).toEqual([10, 20, 30]);
  });
});

describe('frames and textures catalogues', () => {
  it('have unique ids', () => {
    expect(new Set(FRAMES.map((f) => f.id)).size).toBe(FRAMES.length);
    expect(new Set(TEXTURES.map((t) => t.id)).size).toBe(TEXTURES.length);
  });
});
