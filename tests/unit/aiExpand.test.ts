import { describe, expect, it } from 'vitest';
import { expandLayout, expandTiles, MAX_LONG } from '../../src/lib/aiExpand';

describe('expandLayout', () => {
  it('reaches the ratio with the photo centred', () => {
    const L = expandLayout(1000, 1000, 16 / 9, 0);
    expect(L.H).toBe(1000);
    expect(L.W).toBe(1778);
    expect(L.x).toBe(389);
    expect(L.y).toBe(0);
  });
  it('adds room around for Libre and caps the size', () => {
    expect(expandLayout(400, 300, null, 0.5)).toEqual({ W: 600, H: 450, x: 100, y: 75 });
    const big = expandLayout(6000, 4000, 9 / 16, 1);
    expect(Math.max(big.W, big.H)).toBeLessThanOrEqual(MAX_LONG);
    expect(big.W).toBeGreaterThanOrEqual(6000);
  });
});

describe('expandTiles', () => {
  it('covers every unknown pixel, nearest windows first', () => {
    const W = 1500, H = 900, box = { x: 400, y: 200, w: 700, h: 500 };
    const wins = expandTiles(W, H, box, 512);
    const seen = new Uint8Array(W * H);
    for (const { x, y } of wins) for (let r = 0; r < 512; r++) seen.fill(1, (y + r) * W + x, (y + r) * W + x + 512);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const inBox = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
      if (!inBox && !seen[y * W + x]) throw new Error(`gap at ${x},${y}`);
    }
    const d = (w: { x: number; y: number }) => {
      const cx = w.x + 256, cy = w.y + 256;
      return Math.hypot(Math.max(box.x - cx, 0, cx - box.x - box.w), Math.max(box.y - cy, 0, cy - box.y - box.h));
    };
    for (let i = 1; i < wins.length; i++) expect(d(wins[i])).toBeGreaterThanOrEqual(d(wins[i - 1]));
  });
});
