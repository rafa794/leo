import { describe, expect, it } from 'vitest';
import { detectBeatsFromSamples } from '../../src/lib/beatsMath';
import { findSilences, invertRanges, keepPieces } from '../../src/lib/cuts';
import type { MediaClip } from '../../src/types';

describe('Ritmo', () => {
  it('finds the beats of a click track at 120 BPM', () => {
    const sr = 8000;
    const s = new Float32Array(sr * 8);
    for (let b = 0.25; b < 8; b += 0.5) for (let i = 0; i < 400; i++) s[Math.round(b * sr) + i] = Math.sin(i * 0.6) * (1 - i / 400);
    const r = detectBeatsFromSamples(s, sr);
    expect(Math.abs(r.bpm - 120)).toBeLessThanOrEqual(3);
    expect(r.beats.some((t) => Math.abs(t - 2.25) < 0.03)).toBe(true);
  });
});

describe('Quitar silencios', () => {
  it('finds the quiet stretch between two sounds', () => {
    const sr = 8000;
    const s = new Float32Array(sr * 3);
    for (let i = 0; i < sr; i++) s[i] = Math.sin(i * 0.3) * 0.5;
    for (let i = 2 * sr; i < 3 * sr; i++) s[i] = Math.sin(i * 0.3) * 0.5;
    const q = findSilences(s, sr, { sensitivity: 0.5, minPause: 0.4, pad: 0.1 });
    expect(q.length).toBe(1);
    expect(q[0][0]).toBeCloseTo(1.1, 1);
    expect(q[0][1]).toBeCloseTo(1.9, 1);
  });
  it('keeps the pieces back to back with the right source time', () => {
    const clip = { id: 'a', type: 'video', mediaId: 'm', trackId: 'main', start: 10, duration: 6, trimStart: 2, speed: 2, fadeIn: 1, fadeOut: 1 } as unknown as MediaClip;
    const keep = invertRanges([[12, 13]], 10, 16);
    const p = keepPieces(clip, keep);
    expect(p.length).toBe(2);
    expect(p[0]).toMatchObject({ start: 10, duration: 2, trimStart: 2, fadeOut: 0 });
    expect(p[1]).toMatchObject({ start: 12, duration: 3, trimStart: 8, fadeIn: 0, fadeOut: 1 });
  });
});
