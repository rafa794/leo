import type { Clip } from '../types';
import { uid } from './util';

/**
 * Cutting parts out of a clip (shared by «Quitar silencios» and «Editar por transcripción»). Pure: unit-tested.
 * `keep` = the pieces to keep, in TIMELINE seconds inside the clip. They are laid back to back from the clip's start
 * (on the main track the magnet does that anyway); the source time follows (`trimStart` + elapsed × speed), so
 * keyframes stay on the same moments of the footage. Fades stay on the first / last piece, a transition on the last.
 */
export function keepPieces<C extends Clip>(clip: C, keep: [number, number][]): C[] {
  const s = clip.start;
  const e = clip.start + clip.duration;
  const parts = keep
    .map(([a, b]) => [Math.max(s, a), Math.min(e, b)] as [number, number])
    .filter(([a, b]) => b - a > 0.04)
    .sort((x, y) => x[0] - y[0]);
  if (!parts.length) return [];
  const speed = 'speed' in clip ? ((clip as { speed?: number }).speed ?? 1) : 1;
  let at = s;
  return parts.map(([a, b], i) => {
    const piece = {
      ...clip,
      id: i === 0 ? clip.id : uid(),
      start: at,
      duration: b - a,
      trimStart: (clip.trimStart ?? 0) + (a - s) * speed,
    } as C & { fadeIn?: number; fadeOut?: number; transition?: unknown };
    if (i > 0 && 'fadeIn' in piece) piece.fadeIn = 0;
    if (i < parts.length - 1) {
      if ('fadeOut' in piece) piece.fadeOut = 0;
      if ('transition' in piece) delete piece.transition;
    }
    at += b - a;
    return piece as C;
  });
}

/** The complement of `remove` inside [from, to]: what stays. */
export function invertRanges(remove: [number, number][], from: number, to: number): [number, number][] {
  const r = remove
    .map(([a, b]) => [Math.max(from, a), Math.min(to, b)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  let t = from;
  for (const [a, b] of r) {
    if (a > t) out.push([t, a]);
    t = Math.max(t, b);
  }
  if (to > t) out.push([t, to]);
  return out;
}

/**
 * Quiet stretches of a sound (mono samples): loudness measured in 20 ms windows against the loud parts of the clip
 * (so a soft speaker works too), in the voice band, between the background and the voice. `sensitivity` 0…1 (higher = more counts as silence), `minPause` seconds, `pad`
 * seconds of air left around what stays. Returned in seconds from the start of the samples.
 */
export function findSilences(samples: Float32Array, sampleRate: number, o: { sensitivity: number; minPause: number; pad: number }): [number, number][] {
  const win = Math.max(1, Math.round(sampleRate * 0.02));
  const n = Math.floor(samples.length / win);
  if (!n) return [];
  // only the voice band (≈150 Hz – 4 kHz): rumble, wind and music bass don't hide the pauses between words
  const hp = Math.exp((-2 * Math.PI * 150) / sampleRate);
  const lp = 1 - Math.exp((-2 * Math.PI * 4000) / sampleRate);
  let px = 0;
  let hy = 0;
  let ly = 0;
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i * win; j < (i + 1) * win; j++) {
      const x = samples[j];
      hy = hp * (hy + x - px);
      px = x;
      ly += lp * (hy - ly);
      sum += ly * ly;
    }
    db[i] = 10 * Math.log10(sum / win + 1e-12);
  }
  // «silence» = nobody talking, not digital zero: a level between the clip's background (10th percentile) and its
  // voice (95th), so a pause over room noise, crowd or soft music still counts
  const sorted = Array.from(db).sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)];
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  if (loud < -90) throw new Error('No se oye nada en este clip');
  const gap = Math.max(0, loud - floor);
  if (gap < 6) return []; // the same level all the time: no pauses to tell apart
  const threshold = floor + gap * (0.15 + 0.4 * o.sensitivity);
  const out: [number, number][] = [];
  let startI = -1;
  const flush = (endI: number) => {
    const a = (startI * win) / sampleRate + o.pad;
    const b = (endI * win) / sampleRate - o.pad;
    if (b - a >= Math.max(0.05, o.minPause - 2 * o.pad)) out.push([a, b]);
  };
  for (let i = 0; i < n; i++) {
    const quiet = db[i] < threshold;
    if (quiet && startI < 0) startI = i;
    if (!quiet && startI >= 0) {
      flush(i);
      startI = -1;
    }
  }
  if (startI >= 0) {
    // a quiet end: no pad after the last window
    const a = (startI * win) / sampleRate + o.pad;
    const b = (n * win) / sampleRate;
    if (b - a >= Math.max(0.05, o.minPause - o.pad)) out.push([a, b]);
  }
  // a quiet start
  if (out.length && out[0][0] === o.pad && db[0] < threshold) out[0][0] = 0;
  return out;
}
