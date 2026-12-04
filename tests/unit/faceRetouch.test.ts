import { describe, expect, it } from 'vitest';
import {
  FACE_OVAL,
  LEFT_BROW,
  LEFT_EYE,
  LIPS_INNER,
  LIPS_OUTER,
  NOSE_BASE,
  RIGHT_BROW,
  RIGHT_EYE,
  blurRaster,
  drawBlob,
  falloff,
  fillPolygon,
  newRaster,
  sampleRaster,
  scaleFace,
  foreheadOval,
  type Face,
} from '../../src/lib/faceMesh';
import { skinLike, eyeGeo, eyePoint, foundation, lashCurves, lightOf, linerShapes, lipstick, lookParams, MAKEUP_LOOKS, makeupFacePixels, tUp } from '../../src/lib/makeup';
import { buildMasks, faceWarp, geometryField, maskChannel, retouchPixels, sameFace, shadePixel, tiles } from '../../src/lib/faceRetouch';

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

describe('face mesh raster helpers', () => {
  it('fills polygons, cuts holes and blurs without losing mass', () => {
    const r = newRaster(100, 100, 0, 0, 1);
    fillPolygon(r, [10, 10, 60, 10, 60, 60, 10, 60], 255);
    const count = r.data.reduce((a, v) => a + (v ? 1 : 0), 0);
    expect(count).toBeGreaterThan(2400);
    expect(count).toBeLessThan(2600);
    fillPolygon(r, [30, 30, 40, 30, 40, 40, 30, 40], 0, 'min');
    expect(sampleRaster(r, 35, 35)).toBe(0);
    const sum0 = r.data.reduce((a, v) => a + v, 0);
    blurRaster(r, 3);
    const sum1 = r.data.reduce((a, v) => a + v, 0);
    expect(Math.abs(sum1 - sum0) / sum0).toBeLessThan(0.02);
    expect(sampleRaster(r, 35, 35)).toBeGreaterThan(0);
    expect(sampleRaster(r, 9, 35)).toBeGreaterThan(0); // feathered outwards
  });
  it('blobs peak at their centre and fade out', () => {
    const r = newRaster(100, 100, 0, 0, 1);
    drawBlob(r, { x: 50, y: 50 }, { x: 1, y: 0 }, 30, 15);
    expect(sampleRaster(r, 50.5, 50.5)).toBeGreaterThan(0.95);
    expect(sampleRaster(r, 50, 70)).toBe(0);
    expect(sampleRaster(r, 75, 50)).toBeGreaterThan(0);
  });
  it('falloff is a smooth bump', () => {
    expect(falloff(0)).toBe(1);
    expect(falloff(1)).toBe(0);
    expect(falloff(2)).toBe(0);
    expect(falloff(0.5)).toBeCloseTo(0.5625);
  });
});

describe('face retouch masks', () => {
  const f = fakeFace();
  const m = buildMasks([f])!;
  const at = (ch: number, x: number, y: number) => sampleRaster(maskChannel(m, ch), x, y);
  it('skin covers the cheeks but not the eyes, brows, lips or the background', () => {
    expect(at(0, 135, 275)).toBeGreaterThan(0.8);
    expect(at(0, 200, 150)).toBeGreaterThan(0.8); // forehead
    expect(at(0, 160, 220)).toBeLessThan(0.1);
    expect(at(0, 160, 195)).toBeLessThan(0.2);
    expect(at(0, 200, 320)).toBeLessThan(0.1);
    expect(at(0, 20, 20)).toBe(0);
  });
  it('lips, teeth, under-eyes and brows are where they belong', () => {
    expect(at(1, 200, 309)).toBeGreaterThan(0.5); // upper lip
    expect(at(1, 200, 320)).toBeLessThan(0.3); // inside the mouth
    expect(at(2, 200, 320)).toBeGreaterThan(0.5);
    expect(at(2, 200, 345)).toBe(0);
    expect(at(3, 160, 236)).toBeGreaterThan(0.3); // under the right eye
    expect(at(3, 160, 220)).toBeLessThan(0.1);
    expect(at(6, 160, 195)).toBeGreaterThan(0.5); // brow
    expect(at(5, 160, 265)).toBeGreaterThan(0.2); // cheek blush
    expect(at(7, 200, 250)).toBeCloseTo(Math.sqrt(200 / 400), 1); // face size
  });
  it('is cached per detection', () => {
    const faces = [f];
    expect(buildMasks(faces)).toBe(buildMasks(faces));
  });
});

describe('face retouch geometry', () => {
  const f = fakeFace();
  it('bigger eyes read closer to the eye centre (magnify), smaller ones further', () => {
    const big = faceWarp(f, { eyes: 1 }), e = { x: 0, y: 0 };
    big.offset(170, 220, e);
    expect(e.x).toBeLessThan(0);
    expect(Math.abs(e.x)).toBeLessThan(10 * 0.25);
    const small = faceWarp(f, { eyes: -1 });
    small.offset(170, 220, e);
    expect(e.x).toBeGreaterThan(0);
    big.offset(30, 30, e);
    expect(e).toEqual({ x: 0, y: 0 });
  });
  it('slim face pulls both jaw sides inwards, never more than its own step', () => {
    const s = faceWarp(f, { slimFace: 1 }), e = { x: 0, y: 0 };
    // left side of the picture: content moves right, so we read from further left
    s.offset(115, 330, e);
    expect(e.x).toBeLessThan(0);
    expect(Math.abs(e.x)).toBeLessThanOrEqual(0.06 * 200 + 1e-6);
    s.offset(285, 330, e);
    expect(e.x).toBeGreaterThan(0);
  });
  it('chin and smile move along the face axis', () => {
    const e = { x: 0, y: 0 };
    faceWarp(f, { chin: 1 }).offset(200, 395, e);
    expect(e.y).toBeLessThan(0); // longer chin: the chin comes from higher up
    faceWarp(f, { smile: 1 }).offset(165, 318, e);
    expect(e.y).toBeGreaterThan(0); // corners lifted: read from below
  });
  it('a field only exists when something is set, and follows the picture size', () => {
    expect(geometryField([f], {}, 400, 500)).toBeNull();
    const half = geometryField([f], { eyes: 1 }, 200, 250)!;
    const full = geometryField([f], { eyes: 1 }, 400, 500)!;
    expect(half.sample(85, 110).x * 2).toBeCloseTo(full.sample(170, 220).x, 0);
    expect(scaleFace(f, 200, 250).points[468 * 2]).toBe(80);
  });
});

describe('face retouch colour (CPU path)', () => {
  const f = fakeFace();
  const W = 400, H = 500;
  /** Skin-coloured picture with strong noise (blemishes / pores), grey background. */
  const picture = () => {
    const d = new Uint8ClampedArray(W * H * 4);
    let s = 11;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        const n = ((s >> 8) & 63) - 32;
        const inFace = ((x - 200) / 100) ** 2 + ((y - 250) / 140) ** 2 < 1;
        const q = (y * W + x) * 4;
        d[q] = (inFace ? 200 : 90) + n;
        d[q + 1] = (inFace ? 150 : 90) + n;
        d[q + 2] = (inFace ? 130 : 90) + n;
        d[q + 3] = 255;
      }
    return d;
  };
  const std = (d: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number) => {
    let s = 0, s2 = 0, n = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const v = d[(y * W + x) * 4 + 1];
        s += v;
        s2 += v * v;
        n++;
      }
    return Math.sqrt(s2 / n - (s / n) ** 2);
  };
  it('does nothing with all settings at 0', () => {
    const src = picture();
    expect(retouchPixels(src, W, H, buildMasks([f])!, {})).toEqual(src);
  });
  it('smoothing calms the skin and leaves the background alone', () => {
    const src = picture();
    const out = retouchPixels(src, W, H, buildMasks([f])!, { smooth: 1 });
    const before = std(src, 120, 260, 145, 290), after = std(out, 120, 260, 145, 290);
    expect(after).toBeLessThan(before * 0.75);
    expect(after).toBeGreaterThan(before * 0.2); // some texture (pores) is kept
    expect(std(out, 10, 10, 60, 60)).toBeCloseTo(std(src, 10, 10, 60, 60), 5);
    // same size and scale of the masks at half resolution gives similar smoothing (preview ≈ bake)
  });
  it('lip colour tints the lips only', () => {
    const src = picture();
    const out = new Uint8ClampedArray(src);
    makeupFacePixels({ d: out, x: 0, y: 0, w: W, h: H }, f, { lips: 1, lipsColor: '#ff0000' });
    const q = (309 * W + 200) * 4, c = (275 * W + 135) * 4;
    expect(out[q] - out[q + 1]).toBeGreaterThan(src[q] - src[q + 1] + 20);
    expect(out[c]).toBe(src[c]);
  });
  it('whitening lifts bright greyish teeth but not saturated gums', () => {
    const P = {
      smooth: 0, wrinkles: 0, dark: 0, whiten: 1, bright: 0, blush: 0, brows: 0, blushC: [1, 0, 0],
    };
    const teeth = [0.75, 0.7, 0.55], gum = [0.7, 0.25, 0.3];
    const a = [0, 0, 1, 0], b = [0, 0, 0, 0], z = [0, 0, 0];
    const t2 = [...teeth], g2 = [...gum];
    shadePixel(t2, a, b, z, z, P);
    shadePixel(g2, a, b, z, z, P);
    expect(t2[2]).toBeGreaterThan(teeth[2] + 0.1); // less yellow
    expect(Math.abs(g2[0] - gum[0]) + Math.abs(g2[1] - gum[1])).toBeLessThan(0.02);
  });
});

describe('small-face detection tiles', () => {
  it('cover the whole picture with overlapping squares', () => {
    for (const [w, h, div] of [[640, 800, 2], [4000, 3000, 2], [4000, 3000, 4]] as const) {
      const t = tiles(w, h, div);
      const side = Math.min(w, h) / div;
      for (const q of t) {
        expect(q.x).toBeGreaterThanOrEqual(0);
        expect(q.y).toBeGreaterThanOrEqual(0);
        expect(q.x + q.side).toBeLessThanOrEqual(w + 1e-6);
        expect(q.y + q.side).toBeLessThanOrEqual(h + 1e-6);
      }
      // any face up to a quarter of a tile fits whole inside some tile
      for (let y = 0; y + side / 4 <= h; y += 37)
        for (let x = 0; x + side / 4 <= w; x += 41)
          expect(t.some((q) => x >= q.x && y >= q.y && x + side / 4 <= q.x + q.side && y + side / 4 <= q.y + q.side)).toBe(true);
    }
  });
  it('merges two detections of the same face, not two neighbours', () => {
    expect(sameFace({ x: 100, y: 100, w: 50, h: 60 }, { x: 105, y: 98, w: 48, h: 62 })).toBe(true);
    expect(sameFace({ x: 100, y: 100, w: 50, h: 60 }, { x: 170, y: 100, w: 50, h: 60 })).toBe(false);
  });
});

describe('portrait tools 0.1.11', () => {
  it('every new face setting moves part of the face', () => {
    const f = fakeFace();
    const keys = ['head', 'faceSize', 'faceWidth', 'cheekbones', 'temples', 'jaw', 'doubleChin', 'browHeight', 'browTilt', 'browDistance', 'eyeDistance', 'eyeHeight', 'eyeTilt', 'noseSize', 'noseLength', 'noseBridge', 'noseTip', 'lipThick', 'lipWidth', 'lipHeight'] as const;
    for (const k of keys) {
      const w = faceWarp(f, { [k]: 1 });
      expect(w.ops, k).toBeGreaterThan(0);
      expect(w.reach, k).toBeGreaterThan(0);
    }
  });
  it('acne takes the smoothed skin colour on a dark spot only', () => {
    const P = { smooth: 0, wrinkles: 0, dark: 0, whiten: 0, bright: 0, blush: 0, brows: 0, blushC: [0, 0, 0], acne: 1 };
    const spot = [0.45, 0.3, 0.28];
    shadePixel(spot, [1, 0, 0, 0], [0, 0, 0, 0], [0.7, 0.55, 0.5], [0.7, 0.55, 0.5], P);
    expect(spot[0]).toBeGreaterThan(0.6);
    const clean = [0.7, 0.55, 0.5];
    shadePixel(clean, [1, 0, 0, 0], [0, 0, 0, 0], [0.7, 0.55, 0.5], [0.7, 0.55, 0.5], P);
    expect(clean[0]).toBeCloseTo(0.7, 3);
  });
});

describe('makeup kit', () => {
  const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  it('a dark lipstick stays dark on pale lips (carmine, not pink), creases kept', () => {
    const C = [0.6, 0.05, 0.1];
    const out = [0.85, 0.6, 0.6];
    lipstick(out, 1, C, 1, 'satin');
    expect(Math.abs(lum(out) - lum(C))).toBeLessThan(0.06);
    expect(out[0]).toBeGreaterThan(out[1] * 3);
    const crease = [0.6, 0.42, 0.42];
    lipstick(crease, 0.7, C, 1, 'satin');
    expect(lum(crease)).toBeLessThan(lum(out));
  });
  it('gloss shines where the lips catch the light, matte does not', () => {
    const C = [0.7, 0.1, 0.2];
    const g = [0.9, 0.7, 0.7], m = [0.9, 0.7, 0.7];
    lipstick(g, 1.5, C, 1, 'gloss');
    lipstick(m, 1.5, C, 1, 'matte');
    expect(lum(g)).toBeGreaterThan(lum(m) + 0.1);
  });
  it('the light read from the skin tints and dims the products', () => {
    const neutral = lightOf([0.82, 0.62, 0.52], 0.85);
    neutral.forEach((v) => expect(v).toBeCloseTo(1, 1));
    const warmDim = lightOf([0.7, 0.45, 0.3], 0.5);
    expect(warmDim[0]).toBeGreaterThan(warmDim[2]); // warm light
    expect(lum(warmDim)).toBeLessThan(0.8); // dim photo
  });
  it('foundation evens the tone and keeps the pores', () => {
    const low = [0.8, 0.5, 0.45]; // a red blotch's low frequencies
    const pore = [0.75, 0.45, 0.4];
    foundation(pore, low, [0.8, 0.62, 0.52], 0.65, 1);
    expect(pore[1] / pore[0]).toBeGreaterThan(0.45 / 0.75 + 0.05); // less red
    const flat = [0.8, 0.5, 0.45];
    foundation(flat, low, [0.8, 0.62, 0.52], 0.65, 1);
    expect(lum(pore)).toBeLessThan(lum(flat)); // the darker pore stays darker
  });
  it('eye space sits on the real lids: y = 0 on the lid line, up = towards the brow', () => {
    const f = fakeFace();
    const g = eyeGeo(f, 'right');
    const inner = eyePoint(g, 0, 0), outer = eyePoint(g, 1, 0);
    expect(Math.hypot(inner.x - outer.x, inner.y - outer.y)).toBeCloseTo(g.ew, 3);
    const lid = eyePoint(g, 0.5, tUp(0.5)), above = eyePoint(g, 0.5, tUp(0.5) + 0.3);
    expect(above.y).toBeLessThan(lid.y - 0.25 * g.ew); // picture y grows downwards
    const gl = eyeGeo(f, 'left');
    expect(eyePoint(gl, 1, 0).x).toBeGreaterThan(eyePoint(gl, 0, 0).x); // left eye: outer corner on the right
  });
  it('every liner and lash style has a shape; the cat eye reaches past the outer corner', () => {
    for (const st of ['thin', 'classic', 'thick', 'cat', 'wing', 'graphic', 'smudge', 'both', 'lower', 'puppy', 'double'] as const) {
      const sh = linerShapes(st);
      expect(sh.length).toBeGreaterThan(0);
      for (const s of sh) for (const [u, y] of s.shape) expect(Number.isFinite(u) && Number.isFinite(y)).toBe(true);
    }
    const maxU = Math.max(...linerShapes('cat').flatMap((s) => s.shape.map((q) => q[0])));
    expect(maxU).toBeGreaterThan(1.3);
    for (const st of ['natural', 'volume', 'long', 'false', 'doll', 'lower'] as const) expect(lashCurves(st).length).toBeGreaterThan(10);
  });
  it('a look at half strength halves its amounts and clears what it does not use', () => {
    const glam = MAKEUP_LOOKS.find((l) => l.id === 'glam')!;
    const p = lookParams(glam, 0.5);
    expect(p.lips).toBeCloseTo((glam.p.lips ?? 0) / 2);
    expect(p.lipsColor).toBe(glam.p.lipsColor);
    expect(lookParams(MAKEUP_LOOKS[0], 1).lenses).toBeUndefined();
  });
  it('the forehead reaches higher than MediaPipe\'s oval, and only skin colours take foundation there', () => {
    const f = fakeFace();
    const plain = foreheadOval(f, 0), high = foreheadOval(f, 0.9);
    const top = (xy: number[]) => Math.min(...xy.filter((_, i) => i % 2 === 1));
    expect(top(high)).toBeLessThan(top(plain) - 50); // raised towards the hairline
    expect(Math.max(...high.filter((_, i) => i % 2 === 1))).toBeCloseTo(Math.max(...plain.filter((_, i) => i % 2 === 1)), 5); // chin unchanged
    const skin = [0.8, 0.6, 0.5];
    expect(skinLike([0.78, 0.58, 0.49], skin)).toBeGreaterThan(0.9);
    expect(skinLike([0.25, 0.18, 0.12], skin)).toBeLessThan(0.1); // dark hair
    expect(skinLike([0.85, 0.75, 0.45], skin)).toBeLessThan(0.5); // blonde hair: yellower
  });
});
