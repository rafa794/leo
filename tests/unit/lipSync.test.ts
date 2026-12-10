import { describe, expect, it } from 'vitest';
import { analyzeLipSync, textSyllables, decodeMouth, encodeMouth, mouthAt, retime, Viseme, LIP_FPS } from '../../src/lib/lipSync';

const SR = 48000;
const tone = (secs: number, parts: [number, number][]) => {
  const a = new Float32Array(Math.round(secs * SR));
  for (let i = 0; i < a.length; i++) for (const [hz, amp] of parts) a[i] += amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return a;
};
const noise = (secs: number, amp: number) => {
  let s = 1;
  const a = new Float32Array(Math.round(secs * SR));
  for (let i = 0; i < a.length; i++) {
    s = (s * 16807) % 2147483647;
    const r = s / 2147483647 - 0.5;
    a[i] = amp * (r - (a[i - 1] ?? 0) * 0.0); // white
  }
  // crude high-pass: difference of samples
  for (let i = a.length - 1; i > 0; i--) a[i] = a[i] - a[i - 1];
  return a;
};
const cat = (...xs: Float32Array[]) => {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) out.set(x, (o += x.length) - x.length);
  return out;
};
const middle = (track: Uint8Array, from: number, to: number) => track.slice(Math.round(from * LIP_FPS) + 3, Math.round(to * LIP_FPS) - 3);
const most = (part: Uint8Array) => {
  const c = new Map<number, number>();
  for (const b of part) c.set(b >> 5, (c.get(b >> 5) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1])[0][0];
};

describe('lip-sync analysis', () => {
  // "speech": bursts at 4 syllables per second
  const syllables = (secs: number, parts: [number, number][]) => {
    const a = tone(secs, parts);
    for (let i = 0; i < a.length; i++) a[i] *= Math.sin((Math.PI * 4 * i) / SR) ** 2; // |sin| twice a period = 4 bumps a second
    return a;
  };
  const openOnly = (t: Uint8Array) => Uint8Array.from([...t].filter((b) => (b & 31) > 8));

  it('closed in silence; opens on every syllable and closes between them', () => {
    const t = analyzeLipSync(cat(new Float32Array(SR / 2), syllables(1, [[220, 0.3], [700, 0.3], [1200, 0.2]]), new Float32Array(SR / 2)), SR);
    expect(middle(t, 0, 0.5).every((b) => b === 0)).toBe(true);
    expect(middle(t, 1.6, 2).every((b) => b === 0)).toBe(true);
    // count open → closed cycles: 4 syllables
    let opens = 0;
    for (let f = 1; f < t.length; f++) if ((t[f] & 31) > 8 && (t[f - 1] & 31) <= 8) opens++;
    expect(opens).toBe(4);
  });

  it('louder = more open', () => {
    const t = analyzeLipSync(cat(syllables(1, [[300, 0.03], [900, 0.03]]), syllables(1, [[300, 0.4], [900, 0.4]])), SR);
    const peak = (p: Uint8Array) => Math.max(...[...p].map((b) => b & 31));
    expect(peak(middle(t, 1, 2))).toBeGreaterThan(peak(middle(t, 0, 1)));
  });

  it('tells round, spread and hissing sounds apart', () => {
    const t = analyzeLipSync(cat(syllables(1, [[250, 0.5], [500, 0.3]]), syllables(1, [[300, 0.1], [2000, 0.5]]), noise(1, 0.6).map((x, i) => x * Math.sin((Math.PI * 4 * i) / SR) ** 2)), SR);
    expect([Viseme.O, Viseme.U]).toContain(most(openOnly(middle(t, 0, 1))));
    expect(most(openOnly(middle(t, 1, 2)))).toBe(Viseme.E);
    expect(most(openOnly(middle(t, 2, 3)))).toBe(Viseme.S);
  });

  it('with the text, each syllable gets its vowel and m / b / p close the lips', () => {
    expect(textSyllables('Mamá, hola').map((x) => x.v)).toEqual([Viseme.A, Viseme.A, Viseme.O, Viseme.A]);
    expect(textSyllables('Mamá')[0].closed).toBe(true);
    const t = analyzeLipSync(syllables(1, [[250, 0.4], [800, 0.3]]), SR, LIP_FPS, 'lo que tú')
    const shapes = [...openOnly(t)].map((b) => b >> 5);
    expect(shapes).toContain(Viseme.O);
    expect(shapes).toContain(Viseme.E);
    expect(shapes).toContain(Viseme.U);
  });

  it('round-trips, retimes and blends', () => {
    const tr = Uint8Array.from([0, (1 << 5) | 31, (2 << 5) | 15, 0]);
    expect(decodeMouth(encodeMouth(tr))).toEqual(tr);
    expect(retime(tr, 2)).toEqual(Uint8Array.from([0, (2 << 5) | 15]));
    const m = mouthAt(tr, 1.5 / LIP_FPS);
    expect(m.a).toBe(Viseme.A);
    expect(m.b).toBe(Viseme.E);
    expect(m.open).toBeCloseTo((31 + 15) / 2 / 31, 2);
    expect(mouthAt(tr, 10).open).toBe(0);
  });
});
