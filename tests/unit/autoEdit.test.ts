import { describe, expect, it } from 'vitest';
import { cutTimes, planMontage } from '../../src/lib/autoEditMath';

describe('Montaje automático', () => {
  const beats = Array.from({ length: 60 }, (_, i) => 0.5 + i * 0.5); // 120 BPM

  it('cuts on the beats, from 0 to the end, never shorter than 0.4 s', () => {
    const cuts = cutTimes(beats, 20, 2);
    expect(cuts[0]).toBe(0);
    expect(cuts.at(-1)).toBe(20);
    for (let i = 1; i < cuts.length - 1; i++) expect(beats).toContain(cuts[i]);
    for (let i = 1; i < cuts.length; i++) expect(cuts[i] - cuts[i - 1]).toBeGreaterThanOrEqual(0.4);
  });

  it('falls back to a 120 BPM grid without beats', () => {
    expect(cutTimes([], 6, 1).length).toBeGreaterThan(8);
  });

  it('fills every slot back to back, spreading each video over its length', () => {
    const cuts = cutTimes(beats, 20, 2);
    const shots = planMontage([{ kind: 'video', duration: 8 }, { kind: 'image', duration: 5 }, { kind: 'video', duration: 1.2 }], cuts);
    expect(shots.length).toBe(cuts.length - 1);
    shots.forEach((s, i) => expect(s.start).toBeCloseTo(cuts[i]));
    const firstVideo = shots.filter((s) => s.item === 0);
    expect(firstVideo.at(-1)!.from).toBeGreaterThan(firstVideo[0].from);
    for (const s of shots) if (s.item === 0) expect(s.from + s.duration).toBeLessThanOrEqual(8 + 1e-9);
    // the 1.2 s video never gets a slot longer than itself
    for (const s of shots) if (s.item === 2) expect(s.duration).toBeLessThanOrEqual(1.2);
  });
});
