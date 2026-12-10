import type { ColorMatch } from '../types';

/**
 * «Igualar color»: makes a clip look like a reference clip by matching colour statistics (Reinhard-style transfer),
 * per tonal zone (shadows / mid-tones / highlights). Works in a linear luma–chroma space (Y, B−Y, R−Y), a cheap
 * stand-in for Lab that the shader in `gl.ts` can apply exactly (same formulas → preview = export).
 * The result is stored on the clip (`adjust.match`) as a scale and an offset per zone and channel, plus «Intensidad».
 */

const WR = 0.2126,
  WG = 0.7152,
  WB = 0.0722;

/** Zone weights for a luma value — must match `zoneW()` in the shader. */
export function zoneWeights(y: number): [number, number, number] {
  const ss = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const sh = 1 - ss(0.05, 0.5, y);
  const hi = ss(0.5, 0.95, y);
  return [sh, Math.max(0, 1 - sh - hi), hi];
}

/** Weighted mean / std per zone (3) and channel (Y, Cb, Cr). */
export interface MatchStats {
  w: number[]; // total weight per zone
  mean: number[]; // 9 = zone * 3 + channel
  std: number[];
}

/** Statistics of one or more pictures (RGBA bytes; pass small copies). */
export function matchStats(pics: Uint8ClampedArray[]): MatchStats {
  const w = [0, 0, 0],
    s1 = new Array(9).fill(0),
    s2 = new Array(9).fill(0);
  for (const px of pics)
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) continue;
      const r = px[i] / 255,
        g = px[i + 1] / 255,
        b = px[i + 2] / 255;
      const y = WR * r + WG * g + WB * b;
      const v = [y, b - y, r - y];
      const zw = zoneWeights(y);
      for (let z = 0; z < 3; z++) {
        if (!zw[z]) continue;
        w[z] += zw[z];
        for (let ch = 0; ch < 3; ch++) {
          s1[z * 3 + ch] += zw[z] * v[ch];
          s2[z * 3 + ch] += zw[z] * v[ch] * v[ch];
        }
      }
    }
  const mean = s1.map((v, i) => (w[Math.floor(i / 3)] ? v / w[Math.floor(i / 3)] : 0));
  const std = s2.map((v, i) => {
    const W = w[Math.floor(i / 3)];
    return W ? Math.sqrt(Math.max(0, v / W - mean[i] * mean[i])) : 0;
  });
  return { w, mean, std };
}

/** Transfer from `target` stats to `ref` stats: out = in * s + d, per zone and channel. Gentle limits avoid noise blow-ups. */
export function matchTransfer(target: MatchStats, ref: MatchStats, amount = 100): ColorMatch {
  const s: number[] = [],
    d: number[] = [];
  const tw = target.w.reduce((a, b) => a + b, 0) || 1,
    rw = ref.w.reduce((a, b) => a + b, 0) || 1;
  for (let z = 0; z < 3; z++) {
    // a zone almost empty in either picture: copy the nearest populated zone's shift instead of inventing one
    const ok = target.w[z] / tw > 0.02 && ref.w[z] / rw > 0.02;
    for (let ch = 0; ch < 3; ch++) {
      const i = z * 3 + ch;
      if (!ok) {
        s.push(1);
        d.push(0);
        continue;
      }
      const lim = ch === 0 ? [0.5, 2] : [0.3, 3];
      const k = target.std[i] > 1e-4 ? Math.min(lim[1], Math.max(lim[0], ref.std[i] / target.std[i])) : 1;
      s.push(k);
      d.push(ref.mean[i] - target.mean[i] * k);
    }
  }
  // fill empty zones from a neighbour (mid first)
  const empty = (z: number) => s.slice(z * 3, z * 3 + 3).every((v) => v === 1) && d.slice(z * 3, z * 3 + 3).every((v) => v === 0);
  for (const [z, from] of [[0, 1], [2, 1], [1, 0], [1, 2], [0, 2], [2, 0]] as const)
    if (empty(z) && !empty(from)) for (let ch = 0; ch < 3; ch++) (s[z * 3 + ch] = s[from * 3 + ch]), (d[z * 3 + ch] = d[from * 3 + ch]);
  return { amount, s, d };
}

/** Applies a match to one RGB colour (0…1) — the CPU twin of the shader, used by the unit test. */
export function applyMatch(m: ColorMatch, r: number, g: number, b: number): [number, number, number] {
  const y = WR * r + WG * g + WB * b;
  const v = [y, b - y, r - y];
  const zw = zoneWeights(y);
  const o = [0, 0, 0];
  for (let z = 0; z < 3; z++) for (let ch = 0; ch < 3; ch++) o[ch] += zw[z] * (v[ch] * m.s[z * 3 + ch] + m.d[z * 3 + ch]);
  const [Y, Cb, Cr] = o;
  const R = Cr + Y,
    B = Cb + Y,
    G = (Y - WR * R - WB * B) / WG;
  const k = m.amount / 100;
  return [r + (R - r) * k, g + (G - g) * k, b + (B - b) * k];
}

/** Grabs `n` evenly spread frames of a clip's source range as small RGBA buffers. */
export async function sampleClip(
  load: (t: number) => Promise<HTMLCanvasElement>,
  trimStart: number,
  srcLen: number,
  n = 5,
): Promise<Uint8ClampedArray[]> {
  const out: Uint8ClampedArray[] = [];
  for (let i = 0; i < n; i++) {
    const c = await load(trimStart + (srcLen * (i + 0.5)) / n);
    out.push(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data);
  }
  return out;
}
