import { describe, expect, it } from 'vitest';
import { recolor, selectColor, type RGB } from '../../src/lib/recolor';

// 10×4 picture: two skin-coloured blocks (x 0–3 and 6–9) split by a blue column (x 4–5)
const W = 10, H = 4;
const SKIN: RGB = [224, 172, 140], BLUE: RGB = [30, 60, 200];
function pic() {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c = x === 4 || x === 5 ? BLUE : y === 1 ? SKIN.map((v) => v * 0.85) : SKIN; // a shaded row still counts
      d.set([...c, 255], (y * W + x) * 4);
    }
  return d;
}

describe('Cambiar color', () => {
  it('a tap selects only the connected area of that colour; «En toda la foto» every one', () => {
    const d = pic();
    const near = selectColor(d, W, H, 1, 1, SKIN, 35, false);
    expect(near.box).toEqual({ x0: 0, y0: 0, x1: 4, y1: 4 });
    expect(near.a[1 * W + 1]).toBeGreaterThan(0);
    expect(near.a[1 * W + 8]).toBe(0);
    const all = selectColor(d, W, H, 1, 1, SKIN, 35, true);
    expect(all.a[1 * W + 8]).toBeGreaterThan(0);
    expect(all.a[1 * W + 4]).toBe(0);
  });

  it('turns skin pink naturally: hue to pink, shading kept, unmasked pixels untouched', () => {
    const src = new Uint8ClampedArray([...SKIN, 255, ...SKIN.map((v) => v * 0.7), 255, ...BLUE, 255]);
    const mask = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0]);
    const out = recolor(src, mask, SKIN, [255, 143, 177], 1, new Uint8ClampedArray(12));
    const [r, g, b] = out.slice(0, 3);
    expect(r).toBeGreaterThan(g);
    expect(b).toBeGreaterThan(g); // pink: blue above green (skin has blue below green)
    expect(out[4] + out[5] + out[6]).toBeLessThan(r + g + b); // the shaded pixel stays darker
    expect([...out.slice(8, 12)]).toEqual([...BLUE, 255]);
  });
});
