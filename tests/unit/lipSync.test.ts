import { describe, expect, it } from 'vitest';
import { analyzeLipSync, decodeMouth, encodeMouth, mouthAt, retime, Viseme, LIP_FPS } from '../../src/lib/lipSync';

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
  it('keeps the mouth closed in silence and opens it with sound', () => {
    const t = analyzeLipSync(cat(new Float32Array(SR / 2), tone(0.5, [[220, 0.3], [700, 0.3], [1200, 0.2]]), new Float32Array(SR / 2)), SR);
    expect(t.length).toBeCloseTo(1.5 * LIP_FPS, -1);
    expect(middle(t, 0, 0.5).every((b) => b === 0)).toBe(true);
    const talk = middle(t, 0.5, 1);
    expect(talk.every((b) => (b & 31) > 10)).toBe(true);
    expect(middle(t, 1.1, 1.5).every((b) => b === 0)).toBe(true);
  });

  it('louder = more open', () => {
    const t = analyzeLipSync(cat(tone(0.5, [[300, 0.02], [900, 0.02]]), tone(0.5, [[300, 0.4], [900, 0.4]])), SR);
    const avg = (p: Uint8Array) => p.reduce((s, b) => s + (b & 31), 0) / p.length;
    expect(avg(middle(t, 0.5, 1))).toBeGreaterThan(avg(middle(t, 0, 0.5)));
  });

  it('tells round, spread and hissing sounds apart', () => {
    const t = analyzeLipSync(
      cat(tone(0.6, [[250, 0.5], [500, 0.3]]), new Float32Array(SR / 5), tone(0.6, [[300, 0.1], [2000, 0.5]]), new Float32Array(SR / 5), noise(0.6, 0.6)),
      SR,
    );
    expect([Viseme.O, Viseme.U]).toContain(most(middle(t, 0, 0.6)));
    expect(most(middle(t, 0.8, 1.4))).toBe(Viseme.E);
    expect(most(middle(t, 1.6, 2.2))).toBe(Viseme.S);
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
