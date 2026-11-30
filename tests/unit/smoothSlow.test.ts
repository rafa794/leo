import { describe, expect, it } from 'vitest';
import { canSmooth, inbetweens, interpWorkers, shiftKeys, smoothFactor, smoothSource } from '../../src/lib/smoothSlow';
import type { MediaClip } from '../../src/types';

const clip = (patch: Partial<MediaClip> = {}) => ({ id: 'c', type: 'video', mediaId: 'm', start: 2, duration: 8, trimStart: 3, speed: 0.25, ...patch }) as MediaClip;

describe('cámara lenta fluida', () => {
  it('makes enough frames for the speed, at most 8×', () => {
    expect(smoothFactor(1)).toBe(1);
    expect(smoothFactor(1.5)).toBe(1);
    expect(smoothFactor(0.5)).toBe(2);
    expect(smoothFactor(0.4)).toBe(3);
    expect(smoothFactor(0.25)).toBe(4);
    expect(smoothFactor(0.3)).toBe(4);
    expect(smoothFactor(0.1)).toBe(8);
    expect(smoothFactor(0.75)).toBe(2);
  });

  it('places the invented frames evenly between two real ones', () => {
    const f = inbetweens(1, 1.04, 4);
    expect(f.map((x) => x.phase)).toEqual([0.25, 0.5, 0.75]);
    expect(f[0].t).toBeCloseTo(1.01);
    expect(f[2].t).toBeCloseTo(1.03);
    f.forEach((x) => expect(x.duration).toBeCloseTo(0.01));
    expect(inbetweens(0, 1, 1)).toEqual([]);
  });

  it('moves keyframes to the new file and back', () => {
    const kf = { 'transform.x': [{ t: 3.5, v: 1 }, { t: 5, v: 2, e: 'in' as const }] };
    const moved = shiftKeys(kf, 3)!;
    expect(moved['transform.x']!.map((k) => k.t)).toEqual([0.5, 2]);
    expect(moved['transform.x']![1].e).toBe('in');
    expect(shiftKeys(moved, -3)).toEqual(kf);
    expect(shiftKeys(undefined, 3)).toBeUndefined();
  });

  it('uses the part of the ORIGINAL video the clip plays', () => {
    expect(smoothSource(clip())).toEqual({ mediaId: 'm', a: 3, b: 5 });
    expect(smoothSource(clip(), 4.5).b).toBe(4.5);
    // already smoothed (new file starts at second 3 of the original), then trimmed 0.5 s more
    const s = clip({ mediaId: 'new', trimStart: 0.5, smoothFrom: { mediaId: 'm', trimStart: 3, factor: 2 } });
    expect(smoothSource(s)).toEqual({ mediaId: 'm', a: 3.5, b: 5.5 });
  });

  it('is offered for slowed-down videos that need more frames', () => {
    expect(canSmooth(clip())).toBe(true);
    expect(canSmooth(clip({ speed: 1 }))).toBe(false);
    expect(canSmooth(clip({ type: 'image' }))).toBe(false);
    expect(canSmooth(clip({ smoothFrom: { mediaId: 'm', trimStart: 0, factor: 4 } }))).toBe(false);
    expect(canSmooth(clip({ speed: 0.125, smoothFrom: { mediaId: 'm', trimStart: 0, factor: 4 } }))).toBe(true);
  });

  it('shares the work out without running out of memory', () => {
    expect(interpWorkers(12, 8, false)).toEqual({ workers: 3, threads: 1 });
    expect(interpWorkers(8, 8, false)).toEqual({ workers: 2, threads: 1 });
    expect(interpWorkers(8, 4, false)).toEqual({ workers: 1, threads: 1 });
    expect(interpWorkers(12, 8, true)).toEqual({ workers: 1, threads: 4 });
  });
});
