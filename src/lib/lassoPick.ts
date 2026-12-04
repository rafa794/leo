/**
 * «Lazo» in Borrar: what to pick inside a loop, from colours alone (pure, unit-tested).
 *
 * The colours ON the loop line are "the surroundings". Each pixel inside gets its distance to the nearest of them
 * (`contrastMap`). Then two readings:
 * - Strict (`thresholdPick`): pixels clearly unlike the surroundings. Perfect for a pen stroke or a sticker — one clean
 *   piece of one colour.
 * - Region (`regionPick`): when the strict pick comes out scattered (an eye = white + iris + lashes, a face, a toy),
 *   the map is smoothed, split with Otsu's threshold, closed, its holes filled and the small crumbs dropped: the whole
 *   thing that differs from the surroundings, as one shape.
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Distance (≈ RGB units, green weighted) from each pixel inside the loop to the nearest surrounding colour; −1 outside. */
export function contrastMap(px: ArrayLike<number>, W: number, H: number, inside: (i: number) => boolean, bg: number[][], b: Box): Float32Array {
  const out = new Float32Array(W * H).fill(-1);
  for (let y = b.y0; y < b.y1; y++)
    for (let x = b.x0; x < b.x1; x++) {
      const i = y * W + x;
      if (!inside(i)) continue;
      const j = i * 4;
      let best = Infinity;
      for (const c of bg) {
        const dr = px[j] - c[0], dg = px[j + 1] - c[1], db = px[j + 2] - c[2];
        const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (d < best) best = d;
      }
      out[i] = Math.sqrt(best / 9);
    }
  return out;
}

/** Pixels whose distance is at least `t`. */
export function thresholdPick(map: Float32Array, t: number): Uint8Array {
  const out = new Uint8Array(map.length);
  for (let i = 0; i < map.length; i++) if (map[i] >= t) out[i] = 1;
  return out;
}

/** Connected pieces (8-neighbours) of a mask inside a box: their sizes, biggest first, and a label per pixel. */
export function pieces(m: Uint8Array, W: number, b: Box): { sizes: number[]; label: Int32Array; order: number[] } {
  const label = new Int32Array(m.length).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let y = b.y0; y < b.y1; y++)
    for (let x = b.x0; x < b.x1; x++) {
      const s = y * W + x;
      if (!m[s] || label[s] >= 0) continue;
      const id = sizes.length;
      let n = 0;
      label[s] = id;
      stack.push(s);
      while (stack.length) {
        const i = stack.pop()!;
        n++;
        const ix = i % W, iy = (i - ix) / W;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = ix + dx, ny = iy + dy;
            if (nx < b.x0 || ny < b.y0 || nx >= b.x1 || ny >= b.y1) continue;
            const k = ny * W + nx;
            if (m[k] && label[k] < 0) {
              label[k] = id;
              stack.push(k);
            }
          }
      }
      sizes.push(n);
    }
  const order = sizes.map((_, i) => i).sort((a, c) => sizes[c] - sizes[a]);
  return { sizes, label, order };
}

/** True when a pick is one clean shape (a stroke, a sticker): its biggest pieces hold most of it. */
export function isCoherent(m: Uint8Array, W: number, b: Box): boolean {
  const { sizes, order } = pieces(m, W, b);
  const total = sizes.reduce((s, v) => s + v, 0);
  if (!total) return false;
  const top = (sizes[order[0]] ?? 0) + (sizes[order[1]] ?? 0) + (sizes[order[2]] ?? 0);
  return top / total >= 0.75 && sizes.length <= Math.max(6, total / 40);
}

/** Separable box blur of a map (values < 0 = outside, left alone and not mixed in). */
function blurMap(map: Float32Array, W: number, b: Box, r: number) {
  const out = new Float32Array(map);
  const pass = (src: Float32Array, dst: Float32Array, horizontal: boolean) => {
    for (let y = b.y0; y < b.y1; y++)
      for (let x = b.x0; x < b.x1; x++) {
        const i = y * W + x;
        if (src[i] < 0) continue;
        let s = 0, n = 0;
        for (let k = -r; k <= r; k++) {
          const xx = horizontal ? x + k : x, yy = horizontal ? y : y + k;
          if (xx < b.x0 || yy < b.y0 || xx >= b.x1 || yy >= b.y1) continue;
          const v = src[yy * W + xx];
          if (v >= 0) (s += v, n++);
        }
        dst[i] = n ? s / n : src[i];
      }
  };
  const tmp = new Float32Array(map);
  pass(map, tmp, true);
  pass(tmp, out, false);
  return out;
}

/** Otsu's threshold over the map's values inside the loop. */
export function otsu(map: Float32Array): number {
  const bins = 64;
  let max = 0;
  for (const v of map) if (v > max) max = v;
  if (max <= 0) return Infinity;
  const h = new Float64Array(bins);
  let n = 0;
  for (const v of map) if (v >= 0) (h[Math.min(bins - 1, Math.floor((v / max) * bins))]++, n++);
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * h[i];
  let sB = 0, wB = 0, best = 0, th = 0;
  for (let i = 0; i < bins; i++) {
    wB += h[i];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sB += i * h[i];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) (best = between, th = i);
  }
  return ((th + 1) / bins) * max;
}

function dilate(m: Uint8Array, W: number, b: Box, r: number) {
  const out = new Uint8Array(m);
  for (let y = b.y0; y < b.y1; y++)
    for (let x = b.x0; x < b.x1; x++) {
      if (!m[y * W + x]) continue;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx >= b.x0 && ny >= b.y0 && nx < b.x1 && ny < b.y1 && dx * dx + dy * dy <= r * r) out[ny * W + nx] = 1;
        }
    }
  return out;
}
function erode(m: Uint8Array, W: number, b: Box, r: number) {
  const inv = new Uint8Array(m.length);
  for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) inv[y * W + x] = m[y * W + x] ? 0 : 1;
  const d = dilate(inv, W, b, r);
  const out = new Uint8Array(m.length);
  for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) out[y * W + x] = d[y * W + x] ? 0 : 1;
  return out;
}

/** Holes inside a shape filled: whatever can't be reached from the box's border without crossing the shape. */
function fillHoles(m: Uint8Array, W: number, b: Box) {
  const seen = new Uint8Array(m.length);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    const i = y * W + x;
    if (!m[i] && !seen[i]) (seen[i] = 1, stack.push(i));
  };
  for (let x = b.x0; x < b.x1; x++) (push(x, b.y0), push(x, b.y1 - 1));
  for (let y = b.y0; y < b.y1; y++) (push(b.x0, y), push(b.x1 - 1, y));
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W, y = (i - x) / W;
    if (x > b.x0) push(x - 1, y);
    if (x < b.x1 - 1) push(x + 1, y);
    if (y > b.y0) push(x, y - 1);
    if (y < b.y1 - 1) push(x, y + 1);
  }
  const out = new Uint8Array(m);
  for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) if (!seen[y * W + x]) out[y * W + x] = 1;
  return out;
}

/**
 * The whole thing that differs from the surroundings, as one shape: smoothed map → Otsu → close → holes filled →
 * pieces smaller than a tenth of the biggest dropped → kept inside the loop.
 */
export function regionPick(map: Float32Array, W: number, b: Box, inside: (i: number) => boolean): Uint8Array {
  const size = Math.max(b.x1 - b.x0, b.y1 - b.y0);
  const sm = blurMap(map, W, b, Math.max(1, Math.round(size * 0.02)));
  const t = otsu(sm);
  let m = new Uint8Array(map.length);
  for (let i = 0; i < sm.length; i++) if (sm[i] >= t) m[i] = 1;
  const r = Math.max(1, Math.round(size * 0.025));
  m = erode(dilate(m, W, b, r), W, b, r);
  m = fillHoles(m, W, b);
  const { sizes, label, order } = pieces(m, W, b);
  const big = sizes[order[0]] ?? 0;
  for (let i = 0; i < m.length; i++) if (m[i] && (sizes[label[i]] < big * 0.1 || !inside(i))) m[i] = 0;
  return m;
}
