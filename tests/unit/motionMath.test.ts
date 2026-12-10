import { describe, expect, it } from 'vitest';
import { lastBeat, motionOffset } from '../../src/lib/motionMath';

describe('motionMath', () => {
  it('finds the last beat', () => {
    expect(lastBeat([1, 2, 3], 2.5)).toBe(2);
    expect(lastBeat([1, 2, 3], 0.5)).toBe(-Infinity);
    expect(lastBeat([1, 2, 3], 3)).toBe(3);
  });
  it('does nothing at intensity 0', () => {
    expect(motionOffset({ preset: 'shake', intensity: 0 }, 1, 5, 1)).toEqual({ dx: 0, dy: 0, scale: 1, rot: 0 });
  });
  it('zoom pushes in over the clip', () => {
    const a = motionOffset({ preset: 'zoom', intensity: 1 }, 0, 4, 0).scale;
    const b = motionOffset({ preset: 'zoom', intensity: 1 }, 4, 4, 4).scale;
    expect(a).toBeCloseTo(1);
    expect(b).toBeCloseTo(1.25);
  });
  it('dynamic hits hardest right on a beat', () => {
    const m = { preset: 'dynamic' as const, intensity: 1, beats: [2] };
    const on = motionOffset(m, 2, 5, 2).scale;
    const after = motionOffset(m, 2.5, 5, 2.5).scale;
    expect(on).toBeGreaterThan(after);
  });
  it('is deterministic (same frame in preview and export)', () => {
    const m = { preset: 'shake' as const, intensity: 0.7 };
    expect(motionOffset(m, 1.234, 5, 3)).toEqual(motionOffset(m, 1.234, 5, 3));
  });
});
