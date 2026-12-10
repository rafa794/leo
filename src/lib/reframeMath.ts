/**
 * Pure maths of «Reencuadre» (no store / DOM), so it can be unit-tested.
 * The renderer fits a clip inside the canvas (scale 1 = fitted), and `transform.x / y` are fractions of the canvas
 * width / height (render.ts).
 */

/** How much to zoom a `mw×mh` picture so it fills a `W×H` canvas, and how far it may move each way without a gap. */
export function coverFit(mw: number, mh: number, W: number, H: number) {
  const fit = Math.min(W / mw, H / mh);
  const fitW = mw * fit;
  const fitH = mh * fit;
  const cover = Math.max(W / fitW, H / fitH);
  const drawnW = fitW * cover;
  const drawnH = fitH * cover;
  return { cover, drawnW, drawnH, roomX: Math.max(0, (drawnW - W) / 2 / W), roomY: Math.max(0, (drawnH - H) / 2 / H) };
}

/** A gliding camera: exponential smoothing both ways, twice (no shake, no lag). */
export function smoothPath(xs: number[], k = 0.75): number[] {
  const sm = xs.slice();
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < sm.length; i++) sm[i] = sm[i - 1] * k + sm[i] * (1 - k);
    for (let i = sm.length - 2; i >= 0; i--) sm[i] = sm[i + 1] * k + sm[i] * (1 - k);
  }
  return sm;
}

/** A focus point `u` (0…1 across the source) → the offset that puts it in the middle, clamped so no edge shows. */
export const focusToOffset = (u: number, drawn: number, size: number, room: number) => Math.max(-room, Math.min(room, (0.5 - u) * (drawn / size)));

/** Keeps only the keyframes that matter: a change bigger than `eps`, at least one every `gap` s, and the last one. */
export function thinKeys(ts: number[], vs: number[], eps = 0.012, gap = 1.5): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  let lastV = Infinity;
  let lastT = -Infinity;
  vs.forEach((v, i) => {
    if (Math.abs(v - lastV) > eps || ts[i] - lastT > gap || i === vs.length - 1) {
      out.push({ t: ts[i], v });
      lastV = v;
      lastT = ts[i];
    }
  });
  return out;
}

/** Where the subject is in one analysed frame (fractions of the source picture: centre + height), or null if unseen. */
export type Subject = { x: number; y: number; size: number } | null;

/** Fills frames where the subject wasn't seen with the nearest one seen (held, never jumps to the middle). */
export function fillGaps(pts: Subject[]): { x: number; y: number; size: number }[] {
  const firstSeen = pts.find((p) => p) ?? { x: 0.5, y: 0.5, size: 0.3 };
  let last = firstSeen;
  return pts.map((p) => (last = p ?? last));
}

/**
 * «Seguimiento de cámara»: from the subject's path, the clip's scale and position for every analysed frame, so the
 * subject stays in the middle of a `W×H` canvas without showing the edges of the picture.
 * `zoom` ≥ 1 is how much closer than "just filling the canvas"; `smooth` 0…1 how gently the camera glides;
 * `keepSize` zooms in / out as the subject gets smaller / bigger (its size stays about the same on screen).
 */
export function followCamera(pts: Subject[], o: { mw: number; mh: number; W: number; H: number; zoom: number; smooth: number; keepSize?: boolean }) {
  const filled = fillGaps(pts);
  const k = 0.5 + 0.45 * Math.max(0, Math.min(1, o.smooth));
  const xs = smoothPath(filled.map((p) => p.x), k);
  const ys = smoothPath(filled.map((p) => p.y), k);
  const sizes = smoothPath(filled.map((p) => Math.max(0.02, p.size)), Math.max(k, 0.85));
  const fit = Math.min(o.W / o.mw, o.H / o.mh);
  const fitW = o.mw * fit;
  const fitH = o.mh * fit;
  const { cover } = coverFit(o.mw, o.mh, o.W, o.H);
  const base = cover * Math.max(1, o.zoom);
  const ref = sizes.slice().sort((a, b) => a - b)[Math.floor(sizes.length / 2)] ?? 0.3;
  const s = sizes.map((z) => (o.keepSize ? Math.max(cover, Math.min(base * 2.5, base * Math.max(0.6, Math.min(2.5, ref / z)))) : base));
  const x = xs.map((u, i) => {
    const dw = fitW * s[i];
    return focusToOffset(u, dw, o.W, Math.max(0, (dw - o.W) / 2 / o.W));
  });
  const y = ys.map((v, i) => {
    const dh = fitH * s[i];
    return focusToOffset(v, dh, o.H, Math.max(0, (dh - o.H) / 2 / o.H));
  });
  return { x, y, s };
}

/**
 * Which of the found boxes (fractions: centre + height) is our subject: with nothing before, the biggest;
 * afterwards the one nearest to where it was (a jump bigger than `maxJump` is someone else → not seen).
 */
export function pickSubject(found: { x: number; y: number; size: number; score?: number }[], prev: Subject, maxJump = 0.25): Subject {
  if (!found.length) return null;
  if (!prev) return found.reduce((a, b) => (b.size * (b.score ?? 1) > a.size * (a.score ?? 1) ? b : a));
  let best: Subject = null;
  let bestD = Infinity;
  for (const f of found) {
    const d = Math.hypot(f.x - prev.x, f.y - prev.y) + Math.abs(Math.log(f.size / prev.size)) * 0.1;
    if (d < bestD) {
      bestD = d;
      best = { x: f.x, y: f.y, size: f.size };
    }
  }
  return bestD <= maxJump ? best : null;
}
