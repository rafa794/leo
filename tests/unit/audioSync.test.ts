import { describe, expect, it } from 'vitest';
import { findOffset } from '../../src/lib/audioSyncMath';

/** Fake speech: noise bursts of random length / loudness (seeded), plus background hiss. */
function speech(seconds: number, sr: number, seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const x = new Float32Array(seconds * sr);
  let i = 0;
  while (i < x.length) {
    const len = Math.floor(sr * (0.08 + rnd() * 0.3));
    const gap = Math.floor(sr * (0.05 + rnd() * 0.4));
    const amp = 0.1 + rnd() * 0.6;
    for (let j = 0; j < len && i + j < x.length; j++) x[i + j] = amp * (rnd() * 2 - 1);
    i += len + gap;
  }
  return x;
}

describe('audio auto-sync', () => {
  it('finds the offset between a camera and a microphone to the millisecond', () => {
    const sr = 16000;
    const src = speech(40, sr, 7);
    // camera: starts 2.345 s into the scene, quieter and with its own hiss
    const shift = Math.round(2.345 * sr);
    const cam = new Float32Array(30 * sr);
    let h = 3;
    for (let i = 0; i < cam.length; i++) cam[i] = 0.3 * src[i + shift] + 0.02 * (((h = (h * 69069 + 1) >>> 0) / 2 ** 32) * 2 - 1);
    const mic = src.slice(0, 35 * sr);
    // mic moment u is camera moment u - 2.345
    const { offset, score } = findOffset(cam, sr, mic, sr);
    expect(offset).toBeCloseTo(-2.345, 2);
    expect(score).toBeGreaterThan(0.12);
  });
});
