/**
 * Faces of a video clip over time, for «Iluminación» (lib/relight.ts). Pure maths, no DOM.
 *
 * The analysis finds the faces of a few frames per second; each face is reduced to the shape the light needs: an
 * ellipse (centre, half axes) and its tilt. Values are in units of the frame WIDTH (x / W, y / W, radii / W), so they
 * fit any output size. Faces are linked from one sample to the next (nearest centre) into up to MAX_SLOTS tracks,
 * small gaps (a blink of the detector) are bridged, and each track is smoothed so the light never shakes.
 */
export const MAX_SLOTS = 4;
/** One face of one sample: centre x, y, half width, half height, tilt (radians, 0 = upright). */
export type FaceShape = [number, number, number, number, number];
/** The analysed track: sample k is at source time t0 + k·dt; slots[s][k] = face s at sample k, null = not there. */
export interface FaceTrack {
  t0: number;
  dt: number;
  /** frame width / height of the source */
  aspect: number;
  slots: (FaceShape | null)[][];
}
/** A face at one moment, with how much it is there (0…1: it fades in / out at the ends of its track). */
export interface FaceAt {
  x: number;
  y: number;
  rx: number;
  ry: number;
  angle: number;
  w: number;
}

/** Links the faces found in each sample into tracks (nearest centre within a face size), biggest first. */
export function linkFaces(samples: FaceShape[][]): (FaceShape | null)[][] {
  const n = samples.length;
  const slots: (FaceShape | null)[][] = [];
  const last: { f: FaceShape; k: number }[] = [];
  for (let k = 0; k < n; k++) {
    const faces = [...samples[k]].sort((a, b) => b[2] * b[3] - a[2] * a[3]);
    const used = new Set<number>();
    for (const f of faces) {
      let best = -1, bd = Infinity;
      last.forEach((l, s) => {
        if (used.has(s) || k - l.k > 8) return;
        const d = Math.hypot(f[0] - l.f[0], f[1] - l.f[1]) / Math.max(l.f[2], l.f[3], 1e-4);
        if (d < 1.5 && d < bd) (bd = d), (best = s);
      });
      if (best < 0) {
        // a new face: a free slot, or one whose face is long gone
        best = last.length < MAX_SLOTS ? last.length : last.findIndex((l, s) => !used.has(s) && k - l.k > 8);
        if (best < 0) continue;
        if (best === last.length) slots.push(new Array(n).fill(null));
      }
      used.add(best);
      last[best] = { f, k };
      slots[best][k] = f;
    }
  }
  return slots;
}

/** Bridges gaps of up to `maxGap` samples by straight interpolation. */
export function fillGaps(row: (FaceShape | null)[], maxGap = 4): (FaceShape | null)[] {
  const out = row.slice();
  let prev = -1;
  for (let k = 0; k < row.length; k++) {
    if (!row[k]) continue;
    if (prev >= 0 && k - prev > 1 && k - prev - 1 <= maxGap) {
      const a = row[prev]!, b = row[k]!;
      for (let j = prev + 1; j < k; j++) {
        const t = (j - prev) / (k - prev);
        out[j] = a.map((v, i) => (i === 4 ? lerpAngle(v, b[4], t) : v + (b[i] - v) * t)) as FaceShape;
      }
    }
    prev = k;
  }
  return out;
}

const lerpAngle = (a: number, b: number, t: number) => {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
};

/** Centred moving average (±radius samples) inside each continuous run of a track. */
export function smoothRow(row: (FaceShape | null)[], radius = 2): (FaceShape | null)[] {
  return row.map((f, k) => {
    if (!f) return null;
    const acc = [0, 0, 0, 0, 0, 0, 0];
    let wsum = 0;
    for (let j = k - radius; j <= k + radius; j++) {
      const g = row[j];
      if (!g) continue;
      const w = radius + 1 - Math.abs(j - k);
      for (let i = 0; i < 4; i++) acc[i] += g[i] * w;
      acc[4] += Math.cos(g[4]) * w;
      acc[5] += Math.sin(g[4]) * w;
      wsum += w;
    }
    return [acc[0] / wsum, acc[1] / wsum, acc[2] / wsum, acc[3] / wsum, Math.atan2(acc[5], acc[4])] as FaceShape;
  });
}

/** Builds the track from the raw samples (linked, gaps bridged, smoothed, values rounded for the project file). */
export function buildTrack(samples: FaceShape[][], t0: number, dt: number, aspect: number): FaceTrack {
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  const slots = linkFaces(samples).map((row) => smoothRow(fillGaps(row)).map((f) => (f ? (f.map(r) as FaceShape) : null)));
  return { t0, dt, aspect, slots };
}

/** The faces at source time `t` (interpolated between samples; a face fades over one sample where its track starts / ends). */
export function facesAt(track: FaceTrack, t: number): FaceAt[] {
  const n = track.slots[0]?.length ?? 0;
  if (!n) return [];
  const p = Math.max(0, Math.min(n - 1, (t - track.t0) / track.dt));
  const k = Math.floor(p), u = p - k;
  const out: FaceAt[] = [];
  for (const row of track.slots) {
    const a = row[k], b = row[Math.min(n - 1, k + 1)];
    if (!a && !b) continue;
    const A = a ?? b!, B = b ?? a!;
    const w = (a ? 1 - u : 0) + (b ? u : 0);
    out.push({
      x: A[0] + (B[0] - A[0]) * u,
      y: A[1] + (B[1] - A[1]) * u,
      rx: A[2] + (B[2] - A[2]) * u,
      ry: A[3] + (B[3] - A[3]) * u,
      angle: lerpAngle(A[4], B[4], u),
      w,
    });
  }
  return out;
}
