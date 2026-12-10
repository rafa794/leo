import { describe, expect, it } from 'vitest';
import { fillGaps, followCamera, pickSubject } from '../../src/lib/reframeMath';

const O = { mw: 1920, mh: 1080, W: 1920, H: 1080, zoom: 2, smooth: 0 };

describe('Seguimiento de cámara', () => {
  it('holds the last seen place where the subject is lost', () => {
    const f = fillGaps([null, { x: 0.2, y: 0.5, size: 0.3 }, null, { x: 0.6, y: 0.5, size: 0.3 }]);
    expect(f.map((p) => p.x)).toEqual([0.2, 0.2, 0.2, 0.6]);
  });

  it('zooms by the chosen amount and centres the subject without showing edges', () => {
    const r = followCamera([{ x: 0.75, y: 0.5, size: 0.3 }], O);
    expect(r.s[0]).toBeCloseTo(2);
    // at 2× the picture is twice the canvas: moving it left by a quarter of the drawn width puts 0.75 in the middle
    expect(r.x[0]).toBeCloseTo(-0.5);
    expect(r.y[0]).toBeCloseTo(0);
    // a subject at the very edge is clamped (no black border)
    expect(followCamera([{ x: 1, y: 0, size: 0.3 }], O).x[0]).toBeCloseTo(-0.5);
  });

  it('fills a vertical canvas before zooming further', () => {
    const r = followCamera([{ x: 0.5, y: 0.5, size: 0.3 }], { ...O, W: 1080, H: 1920, zoom: 1 });
    expect(r.s[0]).toBeGreaterThan(3); // 16:9 in 9:16 needs ~3.16× to cover
  });

  it('keeps the subject size when asked', () => {
    const r = followCamera([{ x: 0.5, y: 0.5, size: 0.4 }, { x: 0.5, y: 0.5, size: 0.2 }], { ...O, keepSize: true });
    expect(r.s[1]).toBeGreaterThan(r.s[0]);
  });

  it('smoothing glides instead of jumping', () => {
    const pts = Array.from({ length: 20 }, (_, i) => ({ x: i < 10 ? 0.3 : 0.7, y: 0.5, size: 0.3 }));
    const r = followCamera(pts, { ...O, smooth: 1 });
    expect(Math.abs(r.x[10] - r.x[9])).toBeLessThan(0.1);
  });

  it('picks the biggest first, then the nearest; a far jump is someone else', () => {
    const a = { x: 0.2, y: 0.5, size: 0.1 };
    const b = { x: 0.7, y: 0.5, size: 0.4 };
    expect(pickSubject([a, b], null)).toMatchObject({ x: 0.7 });
    expect(pickSubject([a, b], { x: 0.25, y: 0.5, size: 0.1 })).toMatchObject({ x: 0.2 });
    expect(pickSubject([b], { x: 0.1, y: 0.5, size: 0.1 })).toBeNull();
  });
});
