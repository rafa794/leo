import { describe, expect, it } from 'vitest';
import { applyH, fitInside, fits, identityGeo, maxRect, perspectiveH, resultToSource, sourceToResult, towards } from '../../src/lib/geometry';
import type { Geo } from '../../src/types';

describe('photo crop geometry', () => {
  it('the biggest straightened rectangle fits exactly', () => {
    for (const angle of [0, 5, -12, 30, 45]) {
      const r = maxRect(null, angle, 4000, 3000);
      expect(fits(r, angle, 4000, 3000)).toBe(true);
      expect(fits({ ...r, w: r.w * 1.01, h: r.h * 1.01 }, angle, 4000, 3000)).toBe(false);
      expect(r.w / r.h).toBeCloseTo(4 / 3, 5);
    }
    expect(maxRect(1, 0, 4000, 3000)).toMatchObject({ w: 3000, h: 3000 });
  });

  it('a rectangle that no longer fits slides in, then shrinks, keeping its shape', () => {
    const r = fitInside({ cx: 1800, cy: 0, w: 1000, h: 1000 }, 0, 4000, 3000);
    expect(fits(r, 0, 4000, 3000)).toBe(true);
    expect(r.w).toBeCloseTo(1000);
    expect(r.cx).toBeCloseTo(1500, 0);
    const big = fitInside({ cx: 0, cy: 0, w: 4000, h: 3000 }, 20, 4000, 3000);
    expect(fits(big, 20, 4000, 3000)).toBe(true);
    expect(big.w / big.h).toBeCloseTo(4 / 3, 4);
  });

  it('dragging past the edge stops at the edge', () => {
    const from = { cx: 0, cy: 0, w: 2000, h: 1500 };
    const r = towards(from, { cx: 0, cy: 0, w: 5000, h: 1500 }, 0, 4000, 3000);
    expect(r.w).toBeCloseTo(4000, 0);
  });

  it('maps points through flips, quarter turns, straighten and crop and back', () => {
    const g: Geo = { rot90: 1, flipX: true, flipY: false, angle: 7, pv: 0, ph: 0, rect: { cx: 100, cy: -50, w: 1200, h: 900 } };
    for (const p of [{ x: 10, y: 20 }, { x: 1500, y: 800 }, { x: 999, y: 1 }]) {
      const q = resultToSource(g, 2000, 1500, sourceToResult(g, 2000, 1500, p));
      expect(q.x).toBeCloseTo(p.x, 6);
      expect(q.y).toBeCloseTo(p.y, 6);
    }
    // no change: same point
    const id = identityGeo(2000, 1500);
    expect(sourceToResult(id, 2000, 1500, { x: 30, y: 40 })).toEqual({ x: 30, y: 40 });
    // a quarter turn clockwise: the top-left corner goes to the top-right
    const turn = { ...id, rot90: 1, rect: { cx: 0, cy: 0, w: 1500, h: 2000 } };
    const tl = sourceToResult(turn, 2000, 1500, { x: 0, y: 0 });
    expect(tl.x).toBeCloseTo(1500);
    expect(tl.y).toBeCloseTo(0);
  });

  it('perspective keeps the corners inside the picture (no empty corners)', () => {
    expect(perspectiveH(0, 0)).toBeNull();
    const H = perspectiveH(0.6, -0.4)!;
    for (const p of [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }, { x: 0, y: 0 }]) {
      const q = applyH(H, p);
      expect(Math.abs(q.x)).toBeLessThanOrEqual(1 + 1e-9);
      expect(Math.abs(q.y)).toBeLessThanOrEqual(1 + 1e-9);
    }
    // the top edge comes from a narrower part of the picture (stretched out)
    expect(applyH(H, { x: -1, y: -1 }).x).toBeGreaterThan(-1);
  });
});
