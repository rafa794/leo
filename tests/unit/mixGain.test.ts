import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { envelopeGain, wireEnvelope, wireGain, type WireEnvelope } from '../../src/lib/timeline';

/** Shared with the Java test (MixGainTest.java): both must give these gains. Regenerate with UPDATE_VECTORS=1. */
const FILE = 'tests/vectors/mixGain.json';
type Env = Parameters<typeof envelopeGain>[0];
const ramp = (pts: [number, number][]) => (t: number) => {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++)
    if (t <= pts[i][0]) return pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * (t - pts[i - 1][0])) / (pts[i][0] - pts[i - 1][0]);
  return pts[pts.length - 1][1];
};
const cases: { envs: Env[]; t0: number; t1: number }[] = [
  { envs: [{ start: 0, end: 10, volume: 1, fadeIn: 0, fadeOut: 0 }], t0: 0, t1: 10 },
  { envs: [{ start: 2, end: 8, volume: 2, fadeIn: 1.5, fadeOut: 0.5 }], t0: 2, t1: 8 },
  { envs: [{ start: 0, end: 6, volume: 1, fadeIn: 0, fadeOut: 0, vol: ramp([[0, 0], [2, 2], [4, 0.5], [6, 0.5]]) }], t0: 0, t1: 6 },
  {
    envs: [
      { start: 0, end: 20, volume: 0.5, fadeIn: 2, fadeOut: 2 },
      { start: 3, end: 9, volume: 1.4, fadeIn: 0.3, fadeOut: 1, vol: ramp([[3, 1], [5, 2], [9, 0]]) },
    ],
    t0: 3,
    t1: 9,
  },
];

function build() {
  return cases.map(({ envs, t0, t1 }) => {
    const wire = envs.map((e) => wireEnvelope(e, t0, t1));
    const t = Array.from({ length: 97 }, (_, k) => t0 + ((t1 - t0) * k) / 96 + (k % 3) * 0.0071).filter((x) => x <= t1);
    return { envelopes: wire, t, g: t.map((x) => envs.reduce((g, e) => g * envelopeGain(e, x), 1)) };
  });
}

describe('native mix gains', () => {
  if (process.env.UPDATE_VECTORS || !existsSync(FILE)) writeFileSync(FILE, JSON.stringify(build(), null, 1));
  const vec = JSON.parse(readFileSync(FILE, 'utf8')) as { envelopes: WireEnvelope[]; t: number[]; g: number[] }[];
  it('wire envelopes give the same gain as the JS envelopes', () => {
    for (const c of vec)
      c.t.forEach((x, i) => expect(c.envelopes.reduce((g, e) => g * wireGain(e, x), 1)).toBeCloseTo(c.g[i], 6));
  });
});
