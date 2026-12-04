/** The pure maths of «Integrar» (lib/integrate.ts), kept apart so unit tests run without a DOM. */
type Vec = { x: number; y: number };

/** The similarity (scale s, angle a, shift c) that best maps points p onto q (least squares). */
export function similarity(p: Vec[], q: Vec[]) {
  const n = p.length;
  const pm = { x: p.reduce((a, v) => a + v.x, 0) / n, y: p.reduce((a, v) => a + v.y, 0) / n };
  const qm = { x: q.reduce((a, v) => a + v.x, 0) / n, y: q.reduce((a, v) => a + v.y, 0) / n };
  let a = 0;
  let b = 0;
  let pp = 0;
  for (let i = 0; i < n; i++) {
    const px = p[i].x - pm.x;
    const py = p[i].y - pm.y;
    const qx = q[i].x - qm.x;
    const qy = q[i].y - qm.y;
    a += px * qx + py * qy;
    b += px * qy - py * qx;
    pp += px * px + py * py;
  }
  const sc = a / (pp || 1);
  const ss = b / (pp || 1);
  const s = Math.hypot(sc, ss);
  const ang = Math.atan2(ss, sc);
  return { s, ang, c: { x: qm.x - (sc * pm.x - ss * pm.y), y: qm.y - (ss * pm.x + sc * pm.y) } };
}

/**
 * Push-pull hole filling: values known where `w` = 1 (3 channels), the rest filled smoothly from them. Pull: halve the
 * picture averaging only known values; push: from the smallest level back up, unknown pixels take the (bilinear)
 * coarser value. Pure maths: unit-tested.
 */
export function pushPull(val: Float32Array, w: Float32Array, W: number, H: number): Float32Array {
  if (W <= 1 && H <= 1) return val;
  const w2 = Math.max(1, Math.ceil(W / 2));
  const h2 = Math.max(1, Math.ceil(H / 2));
  const cv = new Float32Array(w2 * h2 * 3);
  const cw = new Float32Array(w2 * h2);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const a = w[y * W + x];
      if (!a) continue;
      const o = (y >> 1) * w2 + (x >> 1);
      cw[o] += a;
      for (let c = 0; c < 3; c++) cv[o * 3 + c] += val[(y * W + x) * 3 + c] * a;
    }
  for (let i = 0; i < w2 * h2; i++) {
    if (cw[i] > 0) for (let c = 0; c < 3; c++) cv[i * 3 + c] /= cw[i];
    cw[i] = Math.min(1, cw[i]);
  }
  const coarse = cw.some((v) => v < 1) && (w2 > 1 || h2 > 1) ? pushPull(cv, cw, w2, h2) : cv;
  const out = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const a = w[i];
      // bilinear sample of the coarse level
      const fx = Math.min(w2 - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
      const fy = Math.min(h2 - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(w2 - 1, x0 + 1);
      const y1 = Math.min(h2 - 1, y0 + 1);
      const ax = fx - x0;
      const ay = fy - y0;
      for (let c = 0; c < 3; c++) {
        const v =
          (coarse[(y0 * w2 + x0) * 3 + c] * (1 - ax) + coarse[(y0 * w2 + x1) * 3 + c] * ax) * (1 - ay) +
          (coarse[(y1 * w2 + x0) * 3 + c] * (1 - ax) + coarse[(y1 * w2 + x1) * 3 + c] * ax) * ay;
        out[i * 3 + c] = a * val[i * 3 + c] + (1 - a) * v;
      }
    }
  return out;
}
