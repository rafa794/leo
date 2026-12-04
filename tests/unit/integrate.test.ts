import { describe, expect, it } from 'vitest';
import { pushPull, similarity } from '../../src/lib/integrateMath';

describe('Integrar', () => {
  it('finds the move / turn / size that lines points up', () => {
    const p = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
    const a = Math.PI / 6;
    const q = p.map((v) => ({ x: 5 + 2 * (v.x * Math.cos(a) - v.y * Math.sin(a)), y: -3 + 2 * (v.x * Math.sin(a) + v.y * Math.cos(a)) }));
    const r = similarity(p, q);
    expect(r.s).toBeCloseTo(2, 5);
    expect(r.ang).toBeCloseTo(a, 5);
    expect(r.c.x).toBeCloseTo(5, 5);
    expect(r.c.y).toBeCloseTo(-3, 5);
  });
  it('fills unknown pixels smoothly from the known ones', () => {
    const W = 16;
    const H = 16;
    const val = new Float32Array(W * H * 3);
    const w = new Float32Array(W * H);
    // known: left column = 0, right column = 100
    for (let y = 0; y < H; y++) {
      w[y * W] = 1;
      w[y * W + W - 1] = 1;
      for (let c = 0; c < 3; c++) val[(y * W + W - 1) * 3 + c] = 100;
    }
    const f = pushPull(val, w, W, H);
    const mid = f[(8 * W + 8) * 3];
    expect(mid).toBeGreaterThan(20);
    expect(mid).toBeLessThan(80);
    expect(f[(8 * W) * 3]).toBe(0);
    expect(f[(8 * W + W - 1) * 3]).toBe(100);
  });
});
