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
function otsu(map: Float32Array): number {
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

/** A pick grown by `r` px (square): the soft, anti-aliased edge of a stroke goes too. */
export function grow(m: Uint8Array, W: number, H: number, r: number): Uint8Array {
  if (r < 1) return m;
  const out = new Uint8Array(m);
  for (let y = r; y < H - r; y++)
    for (let x = r; x < W - r; x++) {
      if (!m[y * W + x]) continue;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out[(y + dy) * W + x + dx] = 1;
    }
  return out;
}

/**
 * «Tocar objeto», first tap: the small thing under the finger (a pen stroke, a sticker, a spot) — a flood fill from the
 * tapped colour (and, if that runs away, from a few points `r` px around it), kept only when it is a closed area of at
 * most `maxArea` px that doesn't reach the picture's edge. `px` is the window around the tap (RGBA, W×H).
 */
export function tapRegion(px: ArrayLike<number>, W: number, H: number, tx: number, ty: number, maxArea: number, r: number): Uint8Array | null {
  const fill = (sx: number, sy: number): Uint8Array | null => {
    const s0 = (sy * W + sx) * 4;
    const sr = px[s0], sg = px[s0 + 1], sb = px[s0 + 2];
    const T = 22 * 22 * 9; // tight: a pen stroke stops where the colour changes, even against darker lashes or hair
    const out = new Uint8Array(W * H);
    const stack = [sy * W + sx];
    out[sy * W + sx] = 1;
    let area = 0;
    while (stack.length) {
      const i = stack.pop()!;
      if (++area > maxArea) return null;
      const x = i % W, y = (i - x) / W;
      if (x <= 0 || y <= 0 || x >= W - 1 || y >= H - 1) return null; // reached the window's edge: not a small thing
      for (const n of [i - 1, i + 1, i - W, i + W]) {
        if (out[n]) continue;
        const j = n * 4, dr = px[j] - sr, dg = px[j + 1] - sg, db = px[j + 2] - sb;
        if (2 * dr * dr + 4 * dg * dg + 3 * db * db < T) {
          out[n] = 1;
          stack.push(n);
        }
      }
    }
    return area >= 6 ? out : null;
  };
  const cx = Math.round(tx), cy = Math.round(ty);
  const seeds: [number, number][] = [[cx, cy]];
  for (let k = 0; k < 8; k++) seeds.push([Math.round(tx + Math.cos((k * Math.PI) / 4) * r), Math.round(ty + Math.sin((k * Math.PI) / 4) * r)]);
  let best: Uint8Array | null = null, bestArea = Infinity;
  for (const [x, y] of seeds) {
    if (x <= 0 || y <= 0 || x >= W - 1 || y >= H - 1) continue;
    const m = fill(x, y);
    if (!m) continue;
    let a = 0;
    for (let i = 0; i < m.length; i++) a += m[i];
    if (a < bestArea) (best = m, bestArea = a);
    if (x === cx && y === cy) break; // what's right under the finger wins
  }
  return best;
}

/**
 * «Lazo» from colours alone: `loop` = the loop's pixels (1 inside, drawn a little wider), `ring` = colours ON the loop
 * line (the surroundings). First what clearly isn't the surroundings, if it is one clean shape (busy surroundings like
 * hair raise the distance step by step, a pale stroke on a pale wall lowers it); else the whole region that differs
 * (an eye: white, iris, lashes). null = nothing sensible stands out (the AI is asked next).
 */
export function lassoColours(px: ArrayLike<number>, W: number, H: number, loop: Uint8Array, ring: number[][], growBy: number): Uint8Array | null {
  let loopArea = 0;
  for (let i = 0; i < loop.length; i++) loopArea += loop[i];
  const box = { x0: 0, y0: 0, x1: W, y1: H };
  const inside = (i: number) => loop[i] > 0;
  const map = contrastMap(px, W, H, inside, ring, box);
  const count = (m: Uint8Array) => {
    let c = 0;
    for (let i = 0; i < m.length; i++) c += m[i];
    return c;
  };
  for (const t of [48, 60, 75, 95, 36, 28]) {
    const m = thresholdPick(map, t);
    const c = count(m);
    if (c >= loopArea * 0.003 && c <= loopArea * 0.6 && isCoherent(m, W, box)) return grow(m, W, H, growBy);
  }
  const m = regionPick(map, W, box, inside);
  const c = count(m);
  return c >= loopArea * 0.02 && c <= loopArea * 0.92 ? m : null;
}
