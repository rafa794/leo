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
