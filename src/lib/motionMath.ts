/**
 * «Movimiento IA»: one-tap camera moves for a clip (like CapCut's AI movement), computed on the fly from the clip's
 * local time, so playback costs a few sin() calls and preview / export are identical (render.ts → animState).
 * "Al ritmo de la música" makes the moves hit on the beats (timeline seconds, from «Ritmo» marks).
 */
export type MotionPreset = 'dynamic' | 'zoom' | 'shake' | 'soft';

export interface ClipMotion {
  preset: MotionPreset;
  /** 0..1 */
  intensity: number;
  /** beat times in TIMELINE seconds; when set the moves hit on them */
  beats?: number[];
}

export const MOTION_PRESETS: [MotionPreset, string, string][] = [
  ['dynamic', 'Dinámico', '⚡'],
  ['zoom', 'Zoom', '🔍'],
  ['shake', 'Temblor', '〰'],
  ['soft', 'Suave', '≈'],
];

/** Last beat at or before t (binary search), or -Infinity. */
export function lastBeat(beats: number[], t: number): number {
  let lo = 0;
  let hi = beats.length - 1;
  let best = -Infinity;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= t) {
      best = beats[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** Index of the last beat at or before t (−1 if none): alternates directions beat after beat. */
function beatIndex(beats: number[], t: number) {
  let lo = 0;
  let hi = beats.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= t) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

export interface MotionOffset {
  dx: number;
  dy: number;
  scale: number;
  rot: number;
}

/**
 * Offsets on top of the clip's transform. local = seconds since the clip starts, len = clip length,
 * t = timeline time (for the beats). dx/dy are fractions of the frame, rot in degrees.
 */
export function motionOffset(m: ClipMotion, local: number, len: number, t: number): MotionOffset {
  const k = Math.max(0, Math.min(1, m.intensity));
  const out: MotionOffset = { dx: 0, dy: 0, scale: 1, rot: 0 };
  if (k === 0) return out;
  const u = len > 0 ? Math.max(0, Math.min(1, local / len)) : 0;
  const beats = m.beats?.length ? m.beats : null;
  // a "hit": 1 right on a beat, fading in ~0.3 s; without music, a steady hit every 0.8 s
  const period = 0.8;
  const since = beats ? t - lastBeat(beats, t) : local % period;
  const hit = Number.isFinite(since) ? Math.exp(-Math.max(0, since) * 9) : 0;
  const n = beats ? beatIndex(beats, t) : Math.floor(local / period);
  const sign = n % 2 === 0 ? 1 : -1;
  switch (m.preset) {
    case 'zoom':
      // slow push-in, with a little punch on each beat when following the music
      out.scale = 1 + 0.25 * k * (u * u * (3 - 2 * u)) + (beats ? 0.08 * k * hit : 0);
      break;
    case 'dynamic':
      out.scale = 1 + 0.08 * k + 0.12 * k * hit + 0.05 * k * u;
      out.rot = sign * 3 * k * hit;
      out.dx = sign * 0.015 * k * hit;
      out.dy = 0.01 * k * Math.sin(local * 1.7);
      break;
    case 'shake': {
      // handheld: a few incommensurate sines, stronger on the beats
      const a = 0.006 + 0.02 * (beats ? hit : 0.25);
      out.dx = k * a * (Math.sin(local * 23.1) + 0.6 * Math.sin(local * 37.7 + 1.3));
      out.dy = k * a * (Math.cos(local * 19.3) + 0.6 * Math.sin(local * 41.9 + 0.7));
      out.rot = k * (0.6 + 2 * (beats ? hit : 0.2)) * Math.sin(local * 17.3 + 2.1);
      out.scale = 1 + 0.06 * k; // a little zoom so the edges never show
      break;
    }
    case 'soft': {
      const w = local * Math.PI * 2 * 0.18;
      out.scale = 1 + 0.07 * k + (beats ? 0.03 * k * hit : 0);
      out.dx = 0.02 * k * Math.sin(w);
      out.dy = 0.012 * k * Math.sin(w * 0.7 + 1);
      out.rot = 1.2 * k * Math.sin(w * 0.85 + 0.5);
      break;
    }
  }
  return out;
}
