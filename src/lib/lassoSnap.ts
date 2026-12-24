/**
 * «Lazo» in Borrar, like Samsung's eraser (his request 23 Dec): on release, the loop drawn by hand shrinks onto the
 * edge of what was found. Both shapes are sampled on the same rays from the object's centre, so point i of the loop
 * slides to point i of the edge (an SVG `<animate>` of the polygon, no script per frame).
 *
 * The picked mask is read once on a small grid (≤ 160 px long side): a few thousand pixels, well under a millisecond.
 */
const RAYS = 120;
const GRID = 160;

type P = { x: number; y: number };
export interface LassoSnap {
  /** the loop and the edge as SVG `points`, picture coordinates, same count and order */
  from: string;
  to: string;
  /** the object's centre and how far its edge reaches (for the burst) */
  cx: number;
  cy: number;
  r: number;
}

/**
 * `src` = the picked mask (alpha > 0 = picked); its part `rect` (source pixels, `sw × sh`) covers the picture box
 * `box` ({x, y, w, h} in picture pixels). Null when nothing usable is inside the loop.
 */
type R = { x: number; y: number; w: number; h: number };
export function lassoSnap(L: P[], src: CanvasImageSource, rect: R, box: R): LassoSnap | null {
  const sw = rect.w, sh = rect.h;
  const k = Math.min(1, GRID / Math.max(sw, sh));
  const gw = Math.max(1, Math.round(sw * k)), gh = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas');
  c.width = gw;
  c.height = gh;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, gw, gh);
  const a = g.getImageData(0, 0, gw, gh).data;
  // grid cell → picture
  const sx = box.w / gw, sy = box.h / gh;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < gw && y < gh && a[(y * gw + x) * 4 + 3] > 96;
  let n = 0, mx = 0, my = 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (on(x, y)) (n++, (mx += x), (my += y));
  if (n < 4) return null;
  const gx = mx / n, gy = my / n; // centre, grid units
  const cx = box.x + (gx + 0.5) * sx, cy = box.y + (gy + 0.5) * sy;
  const maxR = Math.hypot(gw, gh);
  const loop: P[] = [], edge: P[] = [];
  let reach = 0;
  for (let i = 0; i < RAYS; i++) {
    const t = (i / RAYS) * Math.PI * 2, dx = Math.cos(t), dy = Math.sin(t);
    // the edge: the farthest picked cell along the ray (grid steps of half a cell)
    let far = 0;
    for (let s = 0; s < maxR; s += 0.5) if (on(Math.round(gx + dx * s), Math.round(gy + dy * s))) far = s;
    const ex = box.x + (gx + 0.5 + dx * (far + 0.5)) * sx, ey = box.y + (gy + 0.5 + dy * (far + 0.5)) * sy;
    edge.push({ x: ex, y: ey });
    reach = Math.max(reach, Math.hypot(ex - cx, ey - cy));
    // the loop: where the same ray (in picture units) last crosses it
    const px = dx * sx, py = dy * sy; // (the ray's direction in picture units)
    let best = -1;
    for (let j = 0; j < L.length; j++) {
      const p = L[j], q = L[(j + 1) % L.length];
      const ex2 = q.x - p.x, ey2 = q.y - p.y, den = px * ey2 - py * ex2;
      if (Math.abs(den) < 1e-9) continue;
      const u = ((p.x - cx) * ey2 - (p.y - cy) * ex2) / den, v = ((p.x - cx) * py - (p.y - cy) * px) / den;
      if (u > 0 && v >= 0 && v <= 1 && u > best) best = u;
    }
    loop.push(best > 0 ? { x: cx + px * best, y: cy + py * best } : { x: ex, y: ey });
  }
  const pts = (A: P[]) => A.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ');
  return { from: pts(loop), to: pts(edge), cx, cy, r: reach };
}
