import { describe, expect, it } from 'vitest';
import { MAX_PIXELS, MAX_SIDE, tileGrid, upscaleSize } from '../../src/lib/aiUpscale';

describe('mejorar calidad: tiles and sizes', () => {
  it('covers the whole picture once, with context inside the picture', () => {
    for (const [w, h] of [[4000, 3000], [257, 100], [64, 64], [1, 1], [1080, 1920]]) {
      const tiles = tileGrid(w, h, 256, 16);
      const hits = new Uint8Array(w * h);
      for (const t of tiles) {
        expect(t.w).toBeLessThanOrEqual(256);
        expect(t.h).toBeLessThanOrEqual(256);
        expect(t.px).toBeGreaterThanOrEqual(0);
        expect(t.py).toBeGreaterThanOrEqual(0);
        expect(t.px + t.pw).toBeLessThanOrEqual(w);
        expect(t.py + t.ph).toBeLessThanOrEqual(h);
        // context: up to 16 px on each side, wherever the picture has it
        expect(t.x - t.px).toBe(Math.min(16, t.x));
        expect(t.px + t.pw - (t.x + t.w)).toBe(Math.min(16, w - t.x - t.w));
        for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) hits[y * w + x]++;
      }
      expect(hits.every((v) => v === 1)).toBe(true);
    }
  });
  it('splits evenly (no thin last row / column)', () => {
    const tiles = tileGrid(257, 100, 256, 16);
    expect(tiles.map((t) => t.w)).toEqual([129, 128]);
    expect(tileGrid(4000, 3000).length).toBe(16 * 12);
  });
  it('enlarges by the factor when it fits', () => {
    expect(upscaleSize(1000, 750, 4)).toEqual({ scale: 4, width: 4000, height: 3000, capped: false });
    expect(upscaleSize(1920, 1080, 2)).toEqual({ scale: 2, width: 3840, height: 2160, capped: false });
  });
  it('lowers the factor to stay within the size limits', () => {
    // 12 MP ×2 would be 48 MP
    const a = upscaleSize(4000, 3000, 2);
    expect(a.capped).toBe(true);
    expect(a.width * a.height).toBeLessThanOrEqual(MAX_PIXELS * 1.001);
    expect(a.scale).toBeGreaterThan(1.8);
    // long side
    const b = upscaleSize(3000, 500, 4);
    expect(b.width).toBe(MAX_SIDE);
    expect(b.capped).toBe(true);
    // a lower limit (phones)
    expect(upscaleSize(4000, 3000, 4, MAX_SIDE, 16e6).width * upscaleSize(4000, 3000, 4, MAX_SIDE, 16e6).height).toBeLessThanOrEqual(16e6 * 1.001);
    // never smaller than the photo
    expect(upscaleSize(10000, 8000, 2)).toMatchObject({ scale: 1, width: 10000, height: 8000 });
  });
});
