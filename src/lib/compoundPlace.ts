import type { MediaClip } from '../types';

export type Place = { x: number; y: number; scale: number; rotation: number; flipX: boolean; flipY: boolean };
/**
 * A leaf's place in its compound's canvas, seen in the canvas the compound is drawn on (drawMedia: translate, rotate,
 * flip, scale about the centre; the compound's canvas is the frame's size, so its "fit" is 1). A flip of the compound
turns the leaf's rotation the other way: F R(a) = R(-a) F.
 */
export function placeIn(c: MediaClip, p: Place, W: number, H: number): Place {
  const t = c.transform;
  const fx = c.flipX ? -1 : 1, fy = c.flipY ? -1 : 1;
  const a = (t.rotation * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const vx = p.x * W * fx * t.scale, vy = p.y * H * fy * t.scale;
  return {
    x: t.x + (co * vx - si * vy) / W, y: t.y + (si * vx + co * vy) / H, scale: t.scale * p.scale,
    rotation: t.rotation + (fx * fy < 0 ? -p.rotation : p.rotation), flipX: p.flipX !== !!c.flipX, flipY: p.flipY !== !!c.flipY,
  };
}
