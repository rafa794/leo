import { describe, expect, it } from 'vitest';
import { AI_FX, isFaceFx } from '../../src/lib/aiEffects';
import { faceInfo, lerpFaces, warpItems, warpSource, WARP_IDS } from '../../src/lib/faceFxGeom';
import { FACE_OVAL, LEFT_EYE, LIPS_OUTER, RIGHT_EYE } from '../../src/lib/faceMesh';

/** A fake upright face (normalized): eyes at y 0.4, mouth at 0.6, forehead 0.25, chin 0.75, outline a circle. */
function fakeFace(dx = 0) {
  const p = new Float32Array(478 * 2).fill(0.5);
  const set = (i: number, x: number, y: number) => ((p[i * 2] = x + dx), (p[i * 2 + 1] = y));
  for (const i of RIGHT_EYE) set(i, 0.4, 0.4);
  for (const i of LEFT_EYE) set(i, 0.6, 0.4);
  set(33, 0.37, 0.4), set(133, 0.43, 0.4), set(362, 0.57, 0.4), set(263, 0.63, 0.4);
  for (const i of LIPS_OUTER) set(i, 0.5, 0.6);
  set(61, 0.44, 0.6), set(291, 0.56, 0.6), set(13, 0.5, 0.59), set(14, 0.5, 0.61);
  FACE_OVAL.forEach((i, n) => {
    const a = -Math.PI / 2 + (n / FACE_OVAL.length) * Math.PI * 2;
    set(i, 0.5 + Math.cos(a) * 0.2, 0.5 + Math.sin(a) * 0.25);
  });
  set(10, 0.5, 0.25), set(152, 0.5, 0.75);
  return p;
}

describe('Efectos IA › Cara', () => {
  it('has about 28 face effects with unique ids', () => {
    const face = AI_FX.filter((d) => isFaceFx(d.id));
    expect(face.length).toBeGreaterThanOrEqual(25);
    expect(new Set(AI_FX.map((d) => d.id)).size).toBe(AI_FX.length);
    for (const id of WARP_IDS) expect(isFaceFx(id)).toBe(true);
    expect(isFaceFx('neon')).toBe(false);
  });

  it('reads eyes, mouth, size and tilt from the landmarks', () => {
    const f = faceInfo(fakeFace(), 1000, 1000);
    expect(f.le.x).toBeCloseTo(400, 0);
    expect(f.re.x).toBeCloseTo(600, 0);
    expect(f.angle).toBeCloseTo(0, 5);
    expect(f.size).toBeCloseTo(500, 0);
    expect(f.up.y).toBeCloseTo(-1, 5);
    expect(f.mouth.y).toBeCloseTo(600, 0);
    expect(f.mouthW).toBeCloseTo(120, 0);
    expect(f.eyeR).toBeCloseTo(30, 0);
    expect(f.w).toBeCloseTo(400, 0);
  });

  it('warps: bigger reads from nearer the centre, nothing moves outside, one item per eye', () => {
    const f = faceInfo(fakeFace(), 1000, 1000);
    const big = warpItems('bighead', [f], 1);
    const q = warpSource(big, f.cx + 50, f.cy, 0);
    expect(q.x - f.cx).toBeLessThan(50);
    const tiny = warpSource(warpItems('tinyface', [f], 1), f.cx + 50, f.cy, 0);
    expect(tiny.x - f.cx).toBeGreaterThan(50);
    expect(warpSource(big, 5, 5, 0)).toEqual({ x: 5, y: 5 });
    expect(warpItems('bigeyes', [f, f], 1)).toHaveLength(4);
    expect(warpItems('laser', [f], 1)).toHaveLength(0);
    // stretched: taller (reads nearer in y), a little thinner
    const s = warpSource(warpItems('stretch', [f], 1), f.cx + 40, f.cy + 40, 0);
    expect(s.y - f.cy).toBeLessThan(40);
    expect(s.x - f.cx).toBeGreaterThan(40);
  });

  it('video: faces between two samples are in between', () => {
    const a = fakeFace(0), b = fakeFace(0.1);
    const m = lerpFaces([a], [b], 0.5)[0];
    expect(m[10 * 2]).toBeCloseTo(0.55, 5);
    expect(lerpFaces([a], [b, a], 0.2)).toEqual([a]);
  });
});
