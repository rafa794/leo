// Timing tests for the CPU paths of Retrato / Maquillaje, so `npm test` catches gross speed regressions.
// Budgets are generous (many times what a laptop takes) so a slow CI machine still passes; the real phone numbers
// are measured with `npm run perf` (docs/agents/performance.md).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FACE_OVAL, LEFT_BROW, LEFT_EYE, LIPS_INNER, LIPS_OUTER, NOSE_BASE, RIGHT_BROW, RIGHT_EYE, scaleFace, type Face } from '../../src/lib/faceMesh';
import { makeupFacePixels } from '../../src/lib/makeup';
import { bakeRetouch, bakeRetouchAsync, buildMasks, renderRetouch, renderRetouchAsync, retouchDebug, retouchPixels, type RetouchParams } from '../../src/lib/faceRetouch';

/** A synthetic 478-point face in a 400 × 500 picture (same as faceRetouch.test.ts). */
function fakeFace(): Face {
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
  RIGHT_BROW.forEach((id, k) => set(id, k < 5 ? 135 + k * 12.5 : 185 - (k - 5) * 12.5, k < 5 ? 190 : 200));
  LEFT_BROW.forEach((id, k) => set(id, k < 5 ? 265 - k * 12.5 : 215 + (k - 5) * 12.5, k < 5 ? 190 : 200));
  const nose: [number, number][] = [[175, 280], [185, 290], [195, 292], [200, 293], [205, 292], [215, 290], [225, 280], [200, 270]];
  NOSE_BASE.forEach((id, k) => set(id, ...nose[k]));
  set(168, 200, 215);
  set(4, 200, 265);
  set(468, 160, 220);
  set(473, 240, 220);
  return { points: p, width: 400, height: 500, box: { x: 100, y: 110, w: 200, h: 280 } };
}

// a phone-preview-sized photo (about what Retrato redraws while a slider moves)
const W = 720, H = 900;
const face = scaleFace(fakeFace(), W, H);

/** Skin-coloured face with noise (pores / blemishes) on a grey background. */
function picture() {
  const d = new Uint8ClampedArray(W * H * 4);
  let s = 11;
  const cx = W / 2, cy = H / 2, rx = W / 4, ry = (H * 140) / 500;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = ((s >> 8) & 63) - 32;
      const inFace = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1;
      const q = (y * W + x) * 4;
      d[q] = (inFace ? 200 : 90) + n;
      d[q + 1] = (inFace ? 150 : 90) + n;
      d[q + 2] = (inFace ? 130 : 90) + n;
      d[q + 3] = 255;
    }
  return d;
}

/** Median time of `runs` calls (after one warm-up call). */
function time(f: () => void, runs = 5) {
  f();
  const t: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    f();
    t.push(performance.now() - t0);
  }
  return t.sort((a, b) => a - b)[Math.floor(runs / 2)];
}

// ---- a minimal in-memory 2D canvas (Node has none): real pixels for the pixel calls, no-ops for vector drawing
class FakeImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  // (data, w, h) or, like the real one, (w, h)
  constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
    if (typeof a === 'number') [this.data, this.width, this.height] = [new Uint8ClampedArray(a * b * 4), a, b];
    else [this.data, this.width, this.height] = [a, b, c!];
  }
}
class FakeCanvas {
  private w = 300;
  private h = 150;
  data = new Uint8ClampedArray(300 * 150 * 4);
  get width() { return this.w; }
  set width(v: number) { this.w = v; this.data = new Uint8ClampedArray(this.w * this.h * 4); }
  get height() { return this.h; }
  set height(v: number) { this.h = v; this.data = new Uint8ClampedArray(this.w * this.h * 4); }
  getContext(type: string) {
    if (type !== '2d') return null; // no WebGL in Node: the code takes its CPU path
    const c = this;
    const ctx = {
      canvas: c,
      getImageData(x: number, y: number, w: number, h: number) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let r = 0; r < h; r++) out.set(c.data.subarray(((y + r) * c.w + x) * 4, ((y + r) * c.w + x + w) * 4), r * w * 4);
        return new FakeImageData(out, w, h);
      },
      putImageData(id: FakeImageData, x: number, y: number) {
        // clipped to the canvas
        const x0 = Math.max(0, x), x1 = Math.min(c.w, x + id.width);
        if (x1 <= x0) return;
        for (let r = Math.max(0, -y); r < id.height && y + r < c.h; r++)
          c.data.set(id.data.subarray((r * id.width + x0 - x) * 4, (r * id.width + x1 - x) * 4), ((y + r) * c.w + x0) * 4);
      },
      createImageData(w: number, h: number) {
        return new FakeImageData(new Uint8ClampedArray(w * h * 4), w, h);
      },
      drawImage(src: FakeCanvas, dx = 0, dy = 0, ...more: number[]) {
        if (!(src instanceof FakeCanvas)) return;
        if (more.length === 6) {
          // (src, sx, sy, sw, sh, dx, dy, dw, dh): 1:1 crops only (scaled copies are small layers, skipped)
          const [sw, sh, x, y, dw, dh] = [more[0], more[1], more[2], more[3], more[4], more[5]];
          if (sw !== dw || sh !== dh) return;
          const part = (src.getContext('2d') as unknown as { getImageData: (...a: number[]) => FakeImageData }).getImageData(dx, dy, sw, sh);
          ctx.putImageData(part, Math.round(x), Math.round(y));
          return;
        }
        if (more.length) return; // scaled copies: small layers, skipped
        if (src.w === c.w && src.h === c.h && !dx && !dy) c.data.set(src.data);
        else ctx.putImageData(new FakeImageData(src.data, src.w, src.h), Math.round(dx), Math.round(dy));
      },
      clearRect() {
        c.data.fill(0);
      },
    };
    // paths, gradients, styles… don't change pixels here (the vector parts are cheap next to the pixel passes)
    const noop: unknown = new Proxy(() => noop, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : noop), apply: () => noop });
    return new Proxy(ctx, { get: (t, k) => (k in t ? t[k as keyof typeof t] : noop), set: () => true });
  }
}
function canvasOf(d: Uint8ClampedArray) {
  const c = new FakeCanvas();
  c.width = W;
  c.height = H;
  c.data.set(d);
  return c as unknown as HTMLCanvasElement;
}

const g = globalThis as Record<string, unknown>;
const saved = { document: g.document, ImageData: g.ImageData };
beforeAll(() => {
  g.document = { createElement: () => new FakeCanvas() };
  g.ImageData = FakeImageData;
  retouchDebug.forceCPU = true;
});
afterAll(() => {
  g.document = saved.document;
  g.ImageData = saved.ImageData;
  retouchDebug.forceCPU = false;
});

// Retrato's skin settings and a full makeup (every pixel product)
/** full-size canvases touched by the whole-photo save (CPU path; measured Dec 2026 after the memory fix) */
const FULL_BUDGET = 6; // was 8: + a whole-photo paint layer and eraser layer
const SKIN: RetouchParams = { smooth: 0.6, wrinkles: 0.4, brighten: 0.3, darkCircles: 0.5 };
const MAKEUP: RetouchParams = {
  foundation: 0.5, concealer: 0.5, contour: 0.4, highlight: 0.4, blush: 0.6, shadow: 0.5, liner: 0.6, lashes: 0.5,
  lips: 1, lipsColor: '#c25563', lipLiner: 0.5, lenses: 0.5, shimmer: 0.4, browMakeup: 0.5,
};

describe('speed of the CPU retouch / makeup paths (generous budgets)', () => {
  it('retouchPixels: skin pass on a preview-size photo', () => {
    const src = picture();
    const masks = buildMasks([face])!;
    const ms = time(() => retouchPixels(src, W, H, masks, SKIN));
    expect(ms).toBeLessThan(4000); // ~430 ms on an M-series Mac
  });

  it('makeupFacePixels: every pixel product on one face', () => {
    const src = picture();
    const ms = time(() => makeupFacePixels({ d: new Uint8ClampedArray(src), x: 0, y: 0, w: W, h: H }, face, MAKEUP));
    expect(ms).toBeLessThan(1500); // ~110 ms on an M-series Mac
  });

  it('renderRetouch: skin + makeup on a synthetic face (CPU path)', () => {
    const src = canvasOf(picture());
    const out = canvasOf(new Uint8ClampedArray(W * H * 4));
    let n = 0;
    // a different smoothing each call, so the colour cache can't skip the skin pass
    const ms = time(() => void renderRetouch(src, [face], { ...SKIN, ...MAKEUP, smooth: 0.5 + (n++ % 5) / 10 }, out));
    expect(ms).toBeLessThan(6000); // ~640 ms on an M-series Mac
    // it really drew: the lips (upper lip, not the open mouth) are redder than the photo there
    const d = (out as unknown as FakeCanvas).data, s = (src as unknown as FakeCanvas).data;
    const q = (Math.round(H * (309 / 500)) * W + W / 2) * 4;
    expect(d[q] - d[q + 1]).toBeGreaterThan(s[q] - s[q + 1]);
  });

  it('renderRetouchAsync (preview frame after a tap): same pixels as renderRetouch, in slices, can be dropped', async () => {
    const p: RetouchParams = { ...SKIN, ...MAKEUP, smooth: 0.73, browMakeup: 0.8 };
    const sync = renderRetouch(canvasOf(picture()), [face], p, canvasOf(new Uint8ClampedArray(W * H * 4))) as unknown as FakeCanvas;
    let pauses = 0, on = true;
    const tick = () => {
      pauses++;
      if (on) setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
    const soft = (await renderRetouchAsync(() => true, canvasOf(picture()), [face], { ...p, smooth: 0.74 }, canvasOf(new Uint8ClampedArray(W * H * 4)))) as unknown as FakeCanvas;
    const again = (await renderRetouchAsync(() => true, canvasOf(picture()), [face], p, canvasOf(new Uint8ClampedArray(W * H * 4)))) as unknown as FakeCanvas;
    on = false;
    let diff = 0;
    for (let i = 0; i < sync.data.length; i++) diff += Math.abs(again.data[i] - sync.data[i]);
    expect(diff).toBe(0);
    expect(soft).not.toBeNull();
    expect(pauses).toBeGreaterThan(2);
    expect(await renderRetouchAsync(() => false, canvasOf(picture()), [face], { ...p, smooth: 0.75 })).toBeNull();
  });

  it('bakeRetouch: only the face area is redone, same picture as the whole-photo pass (no seam)', async () => {
    // a big photo with a small face in it: the save crops round the face (a 28 MP portrait crashed phones)
    const BW = 1200, BH = 1500, ox = 400, oy = 500;
    const f0 = fakeFace();
    const points = f0.points.map((v, i) => v + (i % 2 ? oy : ox));
    const big: Face = { points, width: BW, height: BH, box: { ...f0.box, x: f0.box.x + ox, y: f0.box.y + oy } };
    const pic = new Uint8ClampedArray(BW * BH * 4);
    let s = 7;
    for (let i = 0; i < pic.length; i += 4) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = ((s >> 8) & 63) - 32, x = (i / 4) % BW, y = Math.floor(i / 4 / BW);
      const skin = ((x - 600) / 100) ** 2 + ((y - 750) / 140) ** 2 < 1;
      pic.set([(skin ? 200 : 90) + n, (skin ? 150 : 90) + n, (skin ? 130 : 90) + n, 255], i);
    }
    const make = () => {
      const c = new FakeCanvas();
      c.width = BW;
      c.height = BH;
      c.data.set(pic);
      return c as unknown as HTMLCanvasElement;
    };
    // skin + makeup + a shape change (the field must be still at the crop's edges, or it falls back to the whole photo)
    const p: RetouchParams = { ...SKIN, ...MAKEUP, slimFace: 0.3, eyes: 0.4 };
    const whole = renderRetouch(make(), [big], p, undefined, null, 0, true) as unknown as FakeCanvas;
    const t0 = performance.now();
    const baked = bakeRetouch(make(), [big], p) as unknown as FakeCanvas;
    const ms = performance.now() - t0;
    // the same save with pauses (the crop round the face is ≤ BIG_PASS: its makeup ran in one go before, 1.4 s frozen)
    const later = (await bakeRetouchAsync(make(), [big], p)) as unknown as FakeCanvas;
    let same = 0;
    for (let i = 0; i < later.data.length; i++) same += Math.abs(later.data[i] - baked.data[i]);
    expect(same).toBe(0);
    let diff = 0, n = 0, far = 0;
    for (let i = 0; i < pic.length; i += 4) {
      const x = (i / 4) % BW, y = Math.floor(i / 4 / BW);
      const dd = Math.abs(baked.data[i] - whole.data[i]) + Math.abs(baked.data[i + 1] - whole.data[i + 1]) + Math.abs(baked.data[i + 2] - whole.data[i + 2]);
      diff += dd;
      n++;
      // away from the face the photo is untouched
      if ((x < 250 || x > 950 || y < 300 || y > 1200) && dd) far++;
    }
    expect(far).toBe(0);
    expect(diff / n).toBeLessThan(0.5); // the same picture (the warp grid starts at the crop: sub-pixel differences)
    expect(ms).toBeLessThan(6000);
  });

  it('bakeRetouch: a face filling the photo + Maquillar a mano + goma: same picture, few full-size buffers', () => {
    // the save that made Android kill Leo (S22, Dec 2026): the face fills the photo, so the whole photo is done;
    // the painted strokes / eraser used whole-photo layers and copies, now only their box
    const face = fakeFace();
    const pic = new Uint8ClampedArray(W * H * 4);
    let s = 11;
    for (let i = 0; i < pic.length; i += 4) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = ((s >> 8) & 63) - 32;
      pic.set([190 + n, 140 + n, 120 + n, 255], i);
    }
    const p: RetouchParams = {
      ...SKIN, ...MAKEUP, paint: 1,
      paintStrokes: [
        { c: '#c25563', r: 0.02, o: 0.6, pts: [0.4, 0.6, 0.5, 0.62, 0.6, 0.6] },
        { c: '#000', r: 0.03, o: 1, e: true, pts: [0.45, 0.6, 0.55, 0.6] },
      ],
    } as RetouchParams;
    const whole = renderRetouch(canvasOf(pic), [face], p, undefined, null, 0, true) as unknown as FakeCanvas;
    // count the full-size pixel buffers made while saving (canvases and ImageData)
    let full = 0;
    const proto = FakeCanvas.prototype as unknown as { getContext: (t: string) => unknown };
    const getCtx = proto.getContext;
    proto.getContext = function (this: FakeCanvas, t: string) {
      if (this.width * this.height >= W * H) full++;
      return getCtx.call(this, t);
    };
    const baked = bakeRetouch(canvasOf(pic), [face], p) as unknown as FakeCanvas;
    proto.getContext = getCtx;
    let diff = 0;
    for (let i = 0; i < pic.length; i++) diff += Math.abs(baked.data[i] - whole.data[i]);
    expect(diff).toBe(0);
    // before: + a whole-photo paint layer, a whole-photo eraser layer and a whole-photo «before» copy
    expect(full).toBeLessThanOrEqual(FULL_BUDGET);
  });
  it('renderRetouch (save of a big photo): colour + makeup on a smaller copy, its change added at full size', () => {
    const src = canvasOf(picture());
    const p: RetouchParams = { ...SKIN, ...MAKEUP };
    const full = renderRetouch(src, [face], p, undefined, null, 0, true) as unknown as FakeCanvas;
    const fullD = new Uint8ClampedArray(full.data);
    retouchDebug.bigPass = (W * H) / 3; // force the lean path
    try {
      const lean = renderRetouch(canvasOf(picture()), [face], p, undefined, null, 0, true) as unknown as FakeCanvas;
      let diff = 0, far = 0;
      const s = (src as unknown as FakeCanvas).data;
      for (let i = 0; i < fullD.length; i += 4) {
        diff += Math.abs(lean.data[i] - fullD[i]) + Math.abs(lean.data[i + 1] - fullD[i + 1]) + Math.abs(lean.data[i + 2] - fullD[i + 2]);
        const x = (i / 4) % W, y = Math.floor(i / 4 / W);
        // far from the face the photo is untouched (same pixels as the source)
        if ((x < 40 || x > W - 40 || y < 40 || y > H - 40) && (lean.data[i] !== s[i] || lean.data[i + 1] !== s[i + 1])) far++;
      }
      expect(far).toBe(0);
      // the fake canvas can't draw scaled copies (the small copy stays blank), so only check the face did change;
      // the look itself is checked on the phone
      expect(diff).toBeGreaterThan(0);
    } finally {
      retouchDebug.bigPass = 8_000_000;
    }
  });

  it('bakeRetouchAsync (big photo, every product): same pixels as the one-go save, and it pauses', async () => {
    const p: RetouchParams = { ...SKIN, ...MAKEUP };
    retouchDebug.bigPass = (W * H) / 3; // force the lean path
    try {
      const sync = bakeRetouch(canvasOf(picture()), [face], p) as unknown as FakeCanvas;
      let pauses = 0, on = true;
      const tick = () => {
        pauses++;
        if (on) setTimeout(tick, 0);
      };
      setTimeout(tick, 0);
      const done = (await bakeRetouchAsync(canvasOf(picture()), [face], p)) as unknown as FakeCanvas;
      on = false;
      let diff = 0;
      for (let i = 0; i < sync.data.length; i++) diff += Math.abs(done.data[i] - sync.data[i]);
      expect(diff).toBe(0);
      expect(pauses).toBeGreaterThan(2); // the makeup on the small copy yields too (one 4.8 s freeze on a Galaxy S22)
    } finally {
      retouchDebug.bigPass = 8_000_000;
    }
  });
});
