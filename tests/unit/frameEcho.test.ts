import { describe, expect, it } from 'vitest';
import { echoPlan, nearestFrame, MAX_SPAN } from '../../src/lib/frameEcho';

describe('frameEcho', () => {
  it('backwards: picture now, echoes in the past', () => {
    const p = echoPlan({ intensity: 100, mix: 100, dir: 'back', times: 2 });
    expect(p.base).toBe(0);
    expect(p.echoes.map((e) => e.at)).toEqual([MAX_SPAN / 2, MAX_SPAN]);
    expect(p.echoes[0].w).toBeGreaterThan(p.echoes[1].w);
  });
  it('forwards: picture late, echoes newer than it', () => {
    const p = echoPlan({ intensity: 50, mix: 60, dir: 'fwd', times: 1 });
    expect(p.base).toBeCloseTo(MAX_SPAN / 2);
    expect(p.echoes[0].at).toBeCloseTo(0);
  });
  it('both sides: echoes around the picture', () => {
    const p = echoPlan({ intensity: 100, mix: 60, dir: 'both', times: 3 });
    expect(p.echoes).toHaveLength(6);
    for (const e of p.echoes) expect(e.at).toBeGreaterThanOrEqual(-1e-9);
  });
  it('nothing to blend at 0', () => {
    expect(echoPlan({ intensity: 0, mix: 60 }).echoes).toEqual([]);
    expect(echoPlan({ intensity: 60, mix: 0 }).echoes).toEqual([]);
  });
  it('nearest frame within tolerance', () => {
    expect(nearestFrame([0, 0.033, 0.066], 0.04, 0.02)).toBe(1);
    expect(nearestFrame([0, 0.033], 0.2, 0.02)).toBe(-1);
  });
});
