import { describe, expect, it } from 'vitest';
import { cutLeaf, placeIn, type Place } from '../../src/lib/compoundPlace';

// drawMedia's placement as a 2D affine matrix (canvas: translate, rotate, flip, scale about the centre)
type M = [number, number, number, number, number, number]; // a b c d e f: x' = a x + c y + e, y' = b x + d y + f
const mul = (p: M, q: M): M => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3], p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]];
const W = 1920, H = 1080;
const mat = (p: Place): M => {
  const a = (p.rotation * Math.PI) / 180;
  const t: M = [1, 0, 0, 1, W / 2 + p.x * W, H / 2 + p.y * H];
  const r: M = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
  const f: M = [(p.flipX ? -1 : 1) * p.scale, 0, 0, (p.flipY ? -1 : 1) * p.scale, 0, 0];
  const back: M = [1, 0, 0, 1, -W / 2, -H / 2];
  return mul(mul(mul(t, r), f), back);
};

describe('compound place folded into its leaf', () => {
  const cases: [Place, Place][] = [
    [{ x: 0.2, y: -0.1, scale: 0.5, rotation: 30, flipX: false, flipY: false }, { x: 0.1, y: 0.05, scale: 1.2, rotation: -10, flipX: false, flipY: false }],
    [{ x: -0.3, y: 0.2, scale: 0.7, rotation: 90, flipX: true, flipY: false }, { x: 0.05, y: -0.2, scale: 0.8, rotation: 15, flipX: false, flipY: true }],
    [{ x: 0, y: 0, scale: 1.5, rotation: -45, flipX: true, flipY: true }, { x: -0.1, y: 0.1, scale: 0.6, rotation: 70, flipX: true, flipY: false }],
  ];
  it('matches the canvas drawing the leaf into the compound, then the compound into the frame', () => {
    for (const [c, l] of cases) {
      const want = mul(mat(c), mat(l));
      const got = mat(placeIn(c, l, W, H));
      want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 6));
    }
  });
});

describe('leaf cut to its compound crop', () => {
  const m = { width: 1920, height: 1080 } as never;
  const clip = (o: object) => ({ transform: { x: 0, y: 0, scale: 1, rotation: 0 }, ...o }) as never;
  it('keeps the middle half of a full-frame picture, same size on screen', () => {
    const r = cutLeaf(clip({}), m, [480, 0, 1440, 1080], 1920, 1080)!;
    expect(r.crop.l).toBeCloseTo(0.25);
    expect(r.crop.r).toBeCloseTo(0.25);
    expect(r.x).toBeCloseTo(0);
    // 960 x 1080 kept, fitted by height: shown at its own size
    expect(r.scale).toBeCloseTo(1);
  });
  it('cuts the source on the other side when the picture is flipped', () => {
    const r = cutLeaf(clip({ flipX: true }), m, [0, 0, 480, 1080], 1920, 1080)!;
    expect(r.crop.l).toBeCloseTo(0.75);
    expect(r.crop.r).toBeCloseTo(0);
    expect(r.x).toBeCloseTo((240 - 960) / 1920);
  });
  it('drops a picture entirely outside the kept part', () => {
    expect(cutLeaf(clip({ transform: { x: 0.8, y: 0, scale: 0.2, rotation: 0 } }), m, [0, 0, 480, 1080], 1920, 1080)).toBeNull();
  });
});

