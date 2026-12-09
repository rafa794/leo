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

describe('Quitar silencios · niveles', () => {
  it('Suave keeps short pauses, Agresivo cuts them', async () => {
    const { silencePreset } = await import('../../src/lib/silencePresets');
    const sr = 8000;
    const s = new Float32Array(sr * 4);
    // sound · 0.5 s pause · sound · 1.5 s pause · sound
    const on = (a: number, b: number) => { for (let i = a * sr; i < b * sr; i++) s[i] = Math.sin(i * 0.3) * 0.5; };
    on(0, 0.8); on(1.3, 2); on(3.5, 4);
    const n = (lvl: 'suave' | 'normal' | 'agresivo') => findSilences(s, sr, silencePreset(lvl)).length;
    expect(n('suave')).toBe(1);
    expect(n('agresivo')).toBe(2);
  });
});

describe('Reencuadre', () => {
  it('16:9 → 9:16 zooms to fill and moves sideways only, never showing an edge', async () => {
    const { coverFit, focusToOffset } = await import('../../src/lib/reframeMath');
    const f = coverFit(1920, 1080, 1080, 1920);
    expect(f.cover).toBeCloseTo(1920 / 1080 / (1080 / 1920), 3);
    expect(f.roomY).toBe(0);
    expect(f.roomX).toBeGreaterThan(1);
    expect(focusToOffset(0.5, f.drawnW, 1080, f.roomX)).toBeCloseTo(0);
    expect(focusToOffset(0, f.drawnW, 1080, f.roomX)).toBeCloseTo(f.roomX);
  });
  it('9:16 → 16:9 moves up / down', async () => {
    const { coverFit } = await import('../../src/lib/reframeMath');
    const f = coverFit(1080, 1920, 1920, 1080);
    expect(f.roomX).toBe(0);
    expect(f.roomY).toBeGreaterThan(1);
  });
  it('smooths a jump and keeps few keyframes', async () => {
    const { smoothPath, thinKeys } = await import('../../src/lib/reframeMath');
    const xs = [0.2, 0.2, 0.2, 0.8, 0.8, 0.8];
    const sm = smoothPath(xs);
    expect(sm[3]).toBeLessThan(0.8);
    expect(sm[2]).toBeGreaterThan(0.2);
    const k = thinKeys([0, 0.25, 0.5, 0.75, 1, 1.25], [0, 0, 0, 0, 0, 0]);
    expect(k.length).toBe(2);
  });
});

describe('Quitar silencios · con ruido de fondo', () => {
  it('finds the pause between words over constant background noise', () => {
    const sr = 16000;
    const s = new Float32Array(sr * 3);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
    for (let i = 0; i < s.length; i++) s[i] = rnd() * 0.05; // crowd / room noise, always there
    for (let i = 0; i < sr; i++) s[i] += Math.sin(i * 0.2) * 0.5;
    for (let i = 2 * sr; i < 3 * sr; i++) s[i] += Math.sin(i * 0.2) * 0.5;
    const q = findSilences(s, sr, { sensitivity: 0.5, minPause: 0.4, pad: 0.1 });
    expect(q.length).toBe(1);
    expect(q[0][0]).toBeCloseTo(1.1, 1);
  });
});
