import { describe, expect, it } from 'vitest';
import { PHONE_GPU_MAX_SECONDS, PHONE_MAX_SECONDS, regionChange, REUSE_THRESHOLD, videoEraseAllowed } from '../../src/lib/videoErase';

const px = (n: number, v: number) => new Uint8ClampedArray(n * 4).fill(v);

describe('videoErase', () => {
  it('measures change only inside the region', () => {
    const a = px(9, 100);
    const b = px(9, 100);
    b.set([200, 200, 200, 255], 8 * 4); // last pixel changes a lot
    const all = new Uint8Array(9).fill(1);
    const none = new Uint8Array(9);
    expect(regionChange(a, b, none, 1)).toBe(0);
    expect(regionChange(a, b, all, 1)).toBeCloseTo(100 / 9);
    expect(regionChange(a, a, all, 1)).toBe(0);
  });
  it('a little noise reuses, a real change does not', () => {
    const r = new Uint8Array(100).fill(1);
    expect(regionChange(px(100, 50), px(100, 52), r)).toBeLessThan(REUSE_THRESHOLD);
    expect(regionChange(px(100, 50), px(100, 70), r)).toBeGreaterThan(REUSE_THRESHOLD);
  });
  it('phones: short clips only', () => {
    expect(videoEraseAllowed(60, false)).toBe(true);
    expect(videoEraseAllowed(PHONE_MAX_SECONDS, true)).toBe(true);
    expect(videoEraseAllowed(PHONE_MAX_SECONDS + 1, true)).toBe(false);
    expect(videoEraseAllowed(PHONE_MAX_SECONDS + 1, true, true)).toBe(true); // on the GPU
    expect(videoEraseAllowed(PHONE_GPU_MAX_SECONDS + 1, true, true)).toBe(false);
  });
});
