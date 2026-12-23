import { describe, expect, it } from 'vitest';
import { contrastMap, isCoherent, lassoColours, regionPick, tapRegion, thresholdPick } from '../../src/lib/lassoPick';

const W = 120, H = 100;
const box = { x0: 0, y0: 0, x1: W, y1: H };
const inLoop = (i: number) => {
  const x = i % W, y = Math.floor(i / W);
  return ((x - 60) / 55) ** 2 + ((y - 50) / 45) ** 2 <= 1;
};
/** skin with a little noise, and whatever `paint` draws on top */
function picture(paint: (x: number, y: number) => number[] | null) {
  const px = new Uint8ClampedArray(W * H * 4);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 16;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c = paint(x, y) ?? [205, 165, 145];
      const j = (y * W + x) * 4;
      px[j] = c[0] + rnd();
      px[j + 1] = c[1] + rnd();
      px[j + 2] = c[2] + rnd();
      px[j + 3] = 255;
    }
  return px;
}
const skinBg = [[205, 165, 145], [200, 160, 140], [210, 170, 150]];
const count = (m: Uint8Array) => m.reduce((s, v) => s + v, 0);

describe('Lazo picking', () => {
  it('a pen stroke is one clean shape: the strict pick takes exactly it', () => {
    const px = picture((x, y) => (Math.abs(y - (30 + x * 0.3)) < 2 && x > 25 && x < 95 ? [90, 200, 140] : null));
    const map = contrastMap(px, W, H, inLoop, skinBg, box);
    const m = thresholdPick(map, 48);
    expect(isCoherent(m, W, box)).toBe(true);
    expect(count(m)).toBeGreaterThan(150);
    expect(count(m)).toBeLessThan(400);
  });
  it('an eye (pale white, dark iris, speckled lashes) comes out whole from the region pick, not as loose dots', () => {
    const eye = (x: number, y: number) => ((x - 60) / 30) ** 2 + ((y - 50) / 13) ** 2 <= 1;
    const px = picture((x, y) => {
      if (!eye(x, y)) return null;
      if ((x - 60) ** 2 + (y - 50) ** 2 < 100) return (x * 7 + y * 3) % 5 ? [70, 50, 40] : [150, 120, 100]; // iris, uneven
      return (x + y) % 3 ? [225, 205, 195] : [120, 90, 80]; // greyish white with lashes / shadow specks
    });
    const map = contrastMap(px, W, H, inLoop, skinBg, box);
    // strict at a raised distance: only bits of the iris, scattered
    const strict = thresholdPick(map, 95);
    expect(count(strict)).toBeLessThan(250);
    const r = regionPick(map, W, box, inLoop);
    let hit = 0, total = 0, out = 0;
    for (let i = 0; i < W * H; i++) {
      const x = i % W, y = Math.floor(i / W);
      if (eye(x, y)) (total++, (hit += r[i]));
      else if (r[i]) out++;
    }
    expect(hit / total).toBeGreaterThan(0.8); // most of the eye
    expect(out).toBeLessThan(total * 0.4); // and not the whole loop
  });

  it('a tap on a pen stroke picks the stroke, a tap on plain skin picks nothing small', () => {
    const px = picture((x, y) => (Math.abs(y - 50) <= 2 && x > 30 && x < 90 ? [30, 40, 160] : null));
    const m = tapRegion(px, W, H, 60, 50, 0.03 * W * H * 4, 2)!;
    expect(m).not.toBeNull();
    expect(m[50 * W + 40]).toBe(1);
    expect(m[30 * W + 60]).toBe(0);
    expect(tapRegion(px, W, H, 60, 20, 0.03 * W * H, 2)).toBeNull();
  });
  it('lassoColours takes a stroke inside the loop and gives up on a plain loop', () => {
    const px = picture((x, y) => (Math.abs(y - 50) <= 2 && x > 30 && x < 90 ? [30, 40, 160] : null));
    const loop = new Uint8Array(W * H).map((_, i) => (inLoop(i) ? 1 : 0));
    const m = lassoColours(px, W, H, loop, skinBg, 1)!;
    expect(m[50 * W + 60]).toBe(1);
    expect(count(m)).toBeLessThan(count(loop) * 0.2);
    expect(lassoColours(picture(() => null), W, H, loop, skinBg, 1)).toBeNull();
  });
});
