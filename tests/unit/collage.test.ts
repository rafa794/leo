// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { LAYOUTS, fillCell, layoutsFor } from '../../src/lib/collage';

describe('collage', () => {
  it('has layouts for 1 to 9 photos whose cells cover the canvas', () => {
    for (let n = 1; n <= 9; n++) expect(layoutsFor(n).length).toBeGreaterThan(0);
    for (const l of LAYOUTS) {
      const area = l.cells.reduce((a, c) => a + c.w * c.h, 0);
      expect(area).toBeCloseTo(1, 6);
    }
  });
  it('crops a photo to its cell and places it there', () => {
    // a landscape photo in the left half of a square canvas, no gap
    const { crop, transform } = fillCell({ x: 0, y: 0, w: 0.5, h: 1 }, 1000, 1000, 0, 1600, 900);
    expect(crop.l).toBeCloseTo(crop.r);
    expect(crop.t).toBe(0);
    // kept part is 0.5 : 1 like the cell
    const sw = 1600 * (1 - crop.l - crop.r);
    expect(sw / 900).toBeCloseTo(0.5, 5);
    // centre of the left half
    expect(transform.x).toBeCloseTo(-0.25, 5);
    expect(transform.y).toBeCloseTo(0, 5);
    // drawn size = cell size: fit (contain) × scale × source = 500 px wide
    const fit = Math.min(1000 / sw, 1000 / 900);
    expect(sw * fit * transform.scale).toBeCloseTo(500, 3);
  });
});
