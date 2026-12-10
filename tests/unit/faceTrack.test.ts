import { describe, expect, it } from 'vitest';
import { buildTrack, facesAt, fillGaps, linkFaces, smoothRow, type FaceShape } from '../../src/lib/faceTrack';

const F = (x: number, y = 0.3, r = 0.1): FaceShape => [x, y, r, r * 1.3, 0];

describe('faceTrack', () => {
  it('links each face to its own track even when the detector swaps their order', () => {
    const slots = linkFaces([[F(0.2), F(0.7, 0.3, 0.05)], [F(0.71, 0.3, 0.05), F(0.21)], [F(0.22)]]);
    expect(slots.length).toBe(2);
    expect(slots[0].map((f) => f?.[0])).toEqual([0.2, 0.21, 0.22]);
    expect(slots[1].map((f) => f?.[0] ?? null)).toEqual([0.7, 0.71, null]);
  });

  it('bridges short gaps but not long ones', () => {
    expect(fillGaps([F(0), null, null, F(0.3)])[1]![0]).toBeCloseTo(0.1);
    expect(fillGaps([F(0), null, null, null, null, null, F(0.6)])[3]).toBeNull();
  });

  it('smooths jitter without moving a steady face', () => {
    const steady = smoothRow([F(0.5), F(0.5), F(0.5)]);
    expect(steady[1]![0]).toBeCloseTo(0.5);
    const shaky = smoothRow([F(0.5), F(0.6), F(0.5), F(0.6), F(0.5)]);
    expect(Math.abs(shaky[2]![0] - 0.55)).toBeLessThan(0.03);
  });

  it('interpolates between samples and fades faces at the ends of their track', () => {
    const tr = buildTrack([[F(0.2)], [F(0.3)], []], 1, 0.5, 16 / 9);
    const mid = facesAt(tr, 1.25);
    expect(mid).toHaveLength(1);
    expect(mid[0].w).toBe(1);
    const end = facesAt(tr, 1.75);
    expect(end[0].w).toBeCloseTo(0.5);
    expect(facesAt(tr, 3)).toHaveLength(0);
  });
});
