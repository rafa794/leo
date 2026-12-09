import { describe, expect, it } from 'vitest';
import { FACE_OVAL, LEFT_BROW, LEFT_EYE, LIPS_INNER, LIPS_OUTER, NOSE_BASE, RIGHT_BROW, RIGHT_EYE, type Face } from '../../src/lib/faceMesh';
import { MAKEUP_LOOKS } from '../../src/lib/makeup';
import { browLine, faceSpace, lookSteps, tone, zonePaths } from '../../src/lib/faceArt';

/** A synthetic 478-point face in a 400 × 500 picture: oval, eyes, brows, lips and nose where a real face has them. */
function fakeFace(): Face {
  const W = 400, H = 500;
  const p = new Float32Array(478 * 2).fill(0);
  const set = (i: number, x: number, y: number) => {
    p[i * 2] = x;
    p[i * 2 + 1] = y;
  };
  for (let i = 0; i < 478; i++) set(i, 200, 250);
  FACE_OVAL.forEach((idx, k) => {
    const a = -Math.PI / 2 + (k / FACE_OVAL.length) * Math.PI * 2;
    set(idx, 200 + 100 * Math.cos(a), 250 + 140 * Math.sin(a));
  });
  // loops: first half over the top (left → right on the picture), second half back underneath
  const loop = (idx: number[], cx: number, cy: number, rx: number, ry: number) => {
    const n = idx.length, top = Math.floor(n / 2) + 1;
    idx.forEach((id, k) => {
      const a = k < top ? Math.PI + (k / (top - 1)) * Math.PI : ((k - top + 1) / (n - top + 1)) * Math.PI;
      set(id, cx + rx * Math.cos(a), cy + ry * Math.sin(a));
    });
  };
  loop(RIGHT_EYE, 160, 220, 18, 8);
  loop(LEFT_EYE, 240, 220, 18, 8);
  loop(LIPS_OUTER, 200, 320, 35, 15);
  loop(LIPS_INNER, 200, 320, 25, 5);
  // brows: upper edge outer → inner, then lower edge inner → outer
  RIGHT_BROW.forEach((id, k) => set(id, k < 5 ? 135 + k * 12.5 : 185 - (k - 5) * 12.5, k < 5 ? 190 : 200));
  LEFT_BROW.forEach((id, k) => set(id, k < 5 ? 265 - k * 12.5 : 215 + (k - 5) * 12.5, k < 5 ? 190 : 200));
  const nose: [number, number][] = [[175, 280], [185, 290], [195, 292], [200, 293], [205, 292], [215, 290], [225, 280], [200, 270]];
  NOSE_BASE.forEach((id, k) => set(id, ...nose[k]));
  set(168, 200, 215);
  set(4, 200, 265);
  set(468, 160, 220);
  set(473, 240, 220);
  return { points: p, width: W, height: H, box: { x: 100, y: 110, w: 200, h: 280 } };
}

describe('full-face studio (faceArt)', () => {
  const f = fakeFace();
  it('face space goes there and back, and the mirror lands on the other cheek', () => {
    const fs = faceSpace(f);
    for (const P of [{ x: 150, y: 260 }, { x: 230, y: 200 }, { x: 200, y: 330 }]) {
      const [a, b] = fs.to(P);
      const Q = fs.from(a, b);
      expect(Math.hypot(Q.x - P.x, Q.y - P.y)).toBeLessThan(1e-3);
    }
    // a symmetric face: the mirror of the right cheek is the left one
    const [a, b] = fs.to({ x: 150, y: 260 });
    const M = fs.from(-a, b);
    expect(M.x).toBeCloseTo(250, 0);
    expect(M.y).toBeCloseTo(260, 0);
  });
  it('the brow line runs inner → outer on both sides', () => {
    const r = browLine(f, 'right', 8), l = browLine(f, 'left', 8);
    expect(r.c[0].x).toBeGreaterThan(r.c[7].x); // the right brow (picture left) goes outwards = to the left
    expect(l.c[0].x).toBeLessThan(l.c[7].x);
    expect(r.th.every((t) => t > 0)).toBe(true);
  });
  it('every zone has paths on the face', () => {
    for (const z of ['base', 'under', 'contour', 'glow', 'cheeks', 'lid', 'crease', 'liner', 'wing', 'brows', 'lipLine', 'lips', 'blend'] as const) {
      const ps = zonePaths(f, z);
      expect(ps.length).toBeGreaterThan(0);
      for (const path of ps) for (const q of path) expect(Number.isFinite(q.x) && Number.isFinite(q.y)).toBe(true);
    }
  });
  it('a look becomes steps in the order makeup is put on', () => {
    for (const l of MAKEUP_LOOKS) {
      const steps = lookSteps(l.p, '#d9b49a');
      expect(steps.length).toBeGreaterThan(1);
      const order = steps.map((s) => s.title);
      if (order.includes('Base') && order.includes('Labios')) expect(order.indexOf('Base')).toBeLessThan(order.indexOf('Labios'));
    }
    expect(tone('#808080', 0.5)).toBe('#c0c0c0');
  });
});
