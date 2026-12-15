import type { MediaClip, MediaItem } from '../types';

export type Place = { x: number; y: number; scale: number; rotation: number; flipX: boolean; flipY: boolean };
/**
 * A leaf's place in its compound's canvas, seen in the canvas the compound (placed at `c`) is drawn on (drawMedia:
 * translate, rotate, flip, scale about the centre; the compound's canvas is the frame's size, so its "fit" is 1).
 * A flip of the compound turns the leaf's rotation the other way: F R(a) = R(-a) F.
 */
export function placeIn(c: Place, p: Place, W: number, H: number): Place {
  const fx = c.flipX ? -1 : 1, fy = c.flipY ? -1 : 1;
  const a = (c.rotation * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const vx = p.x * W * fx * c.scale, vy = p.y * H * fy * c.scale;
  return {
    x: c.x + (co * vx - si * vy) / W, y: c.y + (si * vx + co * vy) / H, scale: c.scale * p.scale,
    rotation: c.rotation + (fx * fy < 0 ? -p.rotation : p.rotation), flipX: p.flipX !== c.flipX, flipY: p.flipY !== c.flipY,
  };
}

/** The leaf's picture cut to the kept part of its compound: new crop, place and scale (same pixels per source pixel). */
export function cutLeaf(c: MediaClip, m: MediaItem, rect: [number, number, number, number], W: number, H: number) {
  const cr = c.crop ?? { l: 0, t: 0, r: 0, b: 0 };
  const fw = 1 - cr.l - cr.r, fh = 1 - cr.t - cr.b;
  const sw = m.width * fw, sh = m.height * fh;
  const k = Math.min(W / sw, H / sh) * c.transform.scale;
  const w = sw * k, h = sh * k;
  const L = W / 2 + c.transform.x * W - w / 2, T = H / 2 + c.transform.y * H - h / 2;
  const vl = Math.max(L, rect[0]), vr = Math.min(L + w, rect[2]), vt = Math.max(T, rect[1]), vb = Math.min(T + h, rect[3]);
  if (vr - vl < 1 || vb - vt < 1) return null; // nothing of it in the kept part
  // cuts on screen, then in the source (a flipped picture's left edge is its source's right one)
  let cl = (vl - L) / w, cR = (L + w - vr) / w, ct = (vt - T) / h, cb = (T + h - vb) / h;
  if (c.flipX) [cl, cR] = [cR, cl];
  if (c.flipY) [ct, cb] = [cb, ct];
  const crop = { l: cr.l + cl * fw, r: cr.r + cR * fw, t: cr.t + ct * fh, b: cr.b + cb * fh };
  const sw2 = m.width * (1 - crop.l - crop.r), sh2 = m.height * (1 - crop.t - crop.b);
  return { crop, x: ((vl + vr) / 2 - W / 2) / W, y: ((vt + vb) / 2 - H / 2) / H, scale: k / Math.min(W / sw2, H / sh2) };
}
