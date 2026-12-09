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
