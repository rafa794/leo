import { describe, expect, it } from 'vitest';
import { stretchChannels } from '../../src/lib/timeStretch';

const SR = 48000;
const tone = (hz: number, secs: number, sr = SR) => Float32Array.from({ length: Math.round(secs * sr) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / sr));
/** frequency from upward zero crossings, away from the ends */
const pitch = (x: Float32Array, sr = SR) => {
  const a = Math.floor(x.length * 0.1);
  const b = Math.floor(x.length * 0.9);
  let n = 0;
  for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n / ((b - a) / sr);
};
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

describe('time stretch (speed without changing the pitch)', () => {
  for (const rate of [0.5, 0.75, 1.47, 2, 3]) {
    it(`${rate}x: lasts 1/${rate} as long and keeps the note`, () => {
      const x = tone(440, 2);
      const [y] = stretchChannels([x], SR, rate);
      expect(y.length).toBe(Math.round(x.length / rate));
      expect(pitch(y)).toBeGreaterThan(440 * 0.98);
      expect(pitch(y)).toBeLessThan(440 * 1.02);
      // same loudness (no dips where grains overlap)
      const mid = y.subarray(Math.floor(y.length * 0.1), Math.floor(y.length * 0.9));
      expect(rms(mid)).toBeGreaterThan(rms(x) * 0.9);
      expect(rms(mid)).toBeLessThan(rms(x) * 1.1);
    });
  }

  it('keeps stereo channels apart and in step', () => {
    const l = tone(300, 1);
    const r = tone(500, 1);
    const [a, b] = stretchChannels([l, r], SR, 1.5);
    expect(a.length).toBe(b.length);
    expect(pitch(a)).toBeCloseTo(300, -1);
    expect(pitch(b)).toBeCloseTo(500, -1);
  });

  it('a minute of stereo is quick', () => {
    const x = tone(220, 60);
    const t0 = performance.now();
    stretchChannels([x, x], SR, 1.47);
    expect(performance.now() - t0).toBeLessThan(4000);
  });
});
