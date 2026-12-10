import { describe, expect, it } from 'vitest';
import { applyMatch, matchStats, matchTransfer } from '../../src/lib/colorMatch';

/** a picture of random colours around a base tint */
function pic(base: [number, number, number], spread: number, seed = 1) {
  const px = new Uint8ClampedArray(64 * 64 * 4);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  for (let i = 0; i < px.length; i += 4) {
    const k = rnd() * spread;
    px[i] = (base[0] + k + rnd() * 10) | 0;
    px[i + 1] = (base[1] + k + rnd() * 10) | 0;
    px[i + 2] = (base[2] + k + rnd() * 10) | 0;
    px[i + 3] = 255;
  }
  return px;
}

describe('colour match', () => {
  it('moves a dark blue night picture towards a warm sunset one', () => {
    const night = pic([40, 50, 90], 25);
    const sunset = pic([200, 120, 70], 40, 7);
    const m = matchTransfer(matchStats([night]), matchStats([sunset]));
    const out = new Uint8ClampedArray(night.length);
    for (let i = 0; i < night.length; i += 4) {
      const [r, g, b] = applyMatch(m, night[i] / 255, night[i + 1] / 255, night[i + 2] / 255);
      out.set([r * 255, g * 255, b * 255, 255], i);
    }
    const ref = matchStats([sunset]),
      got = matchStats([out]),
      before = matchStats([night]);
    const avg = (s: typeof ref, ch: number) => (s.mean[ch] * s.w[0] + s.mean[3 + ch] * s.w[1] + s.mean[6 + ch] * s.w[2]) / (s.w[0] + s.w[1] + s.w[2]);
    for (const ch of [0, 1, 2]) expect(Math.abs(avg(got, ch) - avg(ref, ch))).toBeLessThan(Math.abs(avg(before, ch) - avg(ref, ch)) * 0.35);
  });

  it('is the identity at 0 % and for a picture matched to itself', () => {
    const p = pic([120, 110, 100], 50);
    const self = matchTransfer(matchStats([p]), matchStats([p]));
    expect(applyMatch(self, 0.3, 0.5, 0.7).map((v) => +v.toFixed(4))).toEqual([0.3, 0.5, 0.7]);
    const other = matchTransfer(matchStats([p]), matchStats([pic([30, 30, 200], 20)]), 0);
    expect(applyMatch(other, 0.3, 0.5, 0.7)).toEqual([0.3, 0.5, 0.7]);
  });
});
