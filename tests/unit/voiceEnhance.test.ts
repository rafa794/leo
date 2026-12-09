import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { down3, enhanceChain, ENHANCE_SR, limit, loudness, up3 } from '../../src/lib/voiceEnhance';

const SR = ENHANCE_SR;
/** A "voice": a 180 Hz buzz with harmonics, on for 0.6 s / off 0.4 s, plus a little hiss and a 50 Hz hum. */
function fakeVoice(seconds: number, level = 0.05) {
  const x = new Float32Array(seconds * SR);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < x.length; i++) {
    const t = i / SR;
    const on = t % 1 < 0.6 ? 1 : 0;
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * 180 * h * t) / h;
    x[i] = on * level * v + 0.003 * rnd() + 0.02 * Math.sin(2 * Math.PI * 50 * t);
  }
  return x;
}
const rms = (x: Float32Array, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
};
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('Mejorar voz · DSP chain', () => {
  it('measures loudness like BS.1770 (1 kHz sine)', () => {
    const x = new Float32Array(SR * 3);
    for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * i) / SR);
    // a 1 kHz sine of amplitude 0.1 (−20 dBFS peak, −23 dBFS RMS) reads ≈ −23 LUFS on one channel
    expect(loudness([x])).toBeCloseTo(-23, 0);
  });

  it('brings a quiet voice to about −14 LUFS, never over −1 dBFS', () => {
    const out = enhanceChain([fakeVoice(6, 0.02)]);
    expect(loudness(out)).toBeGreaterThan(-15.5);
    expect(loudness(out)).toBeLessThan(-12.5);
    expect(peak(out[0])).toBeLessThanOrEqual(10 ** (-1 / 20) + 1e-4);
  });

  it('removes the hum and lowers the gaps between words', () => {
    const x = fakeVoice(6);
    const out = enhanceChain([x.slice()])[0];
    // gap vs speech ratio (second 3: 3.0–3.6 speech, 3.7–3.95 gap)
    const ratio = (y: Float32Array) => rms(y, 3.7 * SR, 3.95 * SR) / rms(y, 3.05 * SR, 3.55 * SR);
    expect(ratio(out)).toBeLessThan(ratio(x) * 0.5);
  });

  it('keeps length and channel count, and handles silence and empty input', () => {
    const out = enhanceChain([fakeVoice(2), fakeVoice(2)]);
    expect(out).toHaveLength(2);
    expect(out[0]).toHaveLength(2 * SR);
    const silent = enhanceChain([new Float32Array(SR)]);
    expect(peak(silent[0])).toBe(0);
    expect(enhanceChain([new Float32Array(0)])[0]).toHaveLength(0);
  });

  it('limiter holds the ceiling on a clipped signal', () => {
    const x = new Float32Array(SR).map((_, i) => 1.5 * Math.sin((2 * Math.PI * 440 * i) / SR));
    expect(peak(limit([x])[0])).toBeLessThanOrEqual(10 ** (-1 / 20) + 1e-4);
  });

  it('48 ↔ 16 kHz keeps a 1 kHz tone', () => {
    const x = new Float32Array(SR).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / SR));
    const y = up3(down3(x), x.length);
    expect(rms(y, 4800, 43200)).toBeCloseTo(rms(x, 4800, 43200), 2);
  });
});

const MODEL = 'public/models/gtcrn/gtcrn_simple.onnx';
describe.skipIf(!existsSync(MODEL))('Mejorar voz · Potente (GTCRN)', () => {
  it('runs the model and reduces steady noise', async () => {
    const ort = await import('onnxruntime-node');
    const { gtcrnEnhance } = await import('../../src/ai/gtcrn');
    const s = await ort.InferenceSession.create(MODEL);
    const sr = 16000;
    const x = new Float32Array(sr * 3);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < x.length; i++) {
      const t = i / sr;
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 160 * h * t) / h;
      x[i] = (t % 1 < 0.6 ? 0.1 * v : 0) + 0.03 * rnd();
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const y = await gtcrnEnhance(ort as any, s as any, x);
    expect(y).toHaveLength(x.length);
    expect(y.every(Number.isFinite)).toBe(true);
    // noise-only part (0.7–0.95 s of each second) gets quieter
    expect(rms(y, 1.7 * sr, 1.95 * sr)).toBeLessThan(rms(x, 1.7 * sr, 1.95 * sr) * 0.5);
  }, 60_000);
});
