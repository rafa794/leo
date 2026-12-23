/**
 * «Cambiar color» (photo editor): tap a colour on the photo → the area of that colour around the tap (or, with «En
 * toda la foto», every pixel of that colour) is selected; it then takes the new colour «naturally»: its hue turns to
 * the new one and its colourfulness / brightness move towards it, while light, shadows and texture stay (pink skin,
 * not pink paint). Plain CPU on the preview-size picture (the selection) and on the full picture when it is kept.
 *
 * Colours are compared in YCbCr with half weight on brightness, so a shaded cheek still counts as the same skin.
 */

export type RGB = [number, number, number];

const toY = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const toCb = (r: number, g: number, b: number) => -0.168736 * r - 0.331264 * g + 0.5 * b;
const toCr = (r: number, g: number, b: number) => 0.5 * r - 0.418688 * g - 0.081312 * b;

export function hexRgb(hex: string): RGB {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The average colour of a small square around (x, y): one noisy pixel doesn't decide. */
export function sampleColor(data: Uint8ClampedArray, w: number, h: number, x: number, y: number, r = 2): RGB {
  let R = 0, G = 0, B = 0, n = 0;
  for (let j = Math.max(0, Math.round(y) - r); j <= Math.min(h - 1, Math.round(y) + r); j++)
    for (let i = Math.max(0, Math.round(x) - r); i <= Math.min(w - 1, Math.round(x) + r); i++) {
      const k = (j * w + i) * 4;
      R += data[k];
      G += data[k + 1];
      B += data[k + 2];
      n++;
    }
  return n ? [R / n, G / n, B / n] : [0, 0, 0];
}

/**
 * The pixels like `seed` (0…255 strength each, soft near the limit), and the box they fill. `range` 0…100;
 * `whole` = anywhere in the picture, else only the connected area around (x, y).
 */
export function selectColor(data: Uint8ClampedArray, w: number, h: number, x: number, y: number, seed: RGB, range: number, whole: boolean) {
  const T = 6 + range * 0.9; // distance limit (YCbCr units)
  const T2 = T * T, inner = T * 0.6;
  const sy = toY(...seed), sb = toCb(...seed), sr = toCr(...seed);
  const a = new Uint8ClampedArray(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  const dist2 = (p: number) => {
    const k = p * 4, r = data[k], g = data[k + 1], b = data[k + 2];
    const dy = (toY(r, g, b) - sy) * 0.5, db = toCb(r, g, b) - sb, dr = toCr(r, g, b) - sr;
    return dy * dy + db * db + dr * dr;
  };
  const take = (p: number, d2: number) => {
    const d = Math.sqrt(d2);
    a[p] = d <= inner ? 255 : Math.round(255 * (1 - (d - inner) / (T - inner)));
    const px = p % w, py = (p / w) | 0;
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
  };
  if (whole) {
    for (let p = 0; p < w * h; p++) {
      const d2 = dist2(p);
      if (d2 < T2) take(p, d2);
    }
  } else {
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    let top = 0;
    const start = Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)));
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const p = stack[--top];
      const d2 = dist2(p);
      if (d2 >= T2 && p !== start) continue;
      take(p, Math.min(d2, T2 * 0.99));
      const px = p % w;
      if (px > 0 && !seen[p - 1]) (seen[p - 1] = 1), (stack[top++] = p - 1);
      if (px < w - 1 && !seen[p + 1]) (seen[p + 1] = 1), (stack[top++] = p + 1);
      if (p >= w && !seen[p - w]) (seen[p - w] = 1), (stack[top++] = p - w);
      if (p < w * (h - 1) && !seen[p + w]) (seen[p + w] = 1), (stack[top++] = p + w);
    }
  }
  return { a, box: x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 } };
}

/**
 * The «natural» recolour of one rectangle: out = src where the mask is 0, src turned from `from` to `to` where it is
 * 255; `amount` 0…1 («Intensidad»). Alpha is kept.
 */
export function recolor(src: Uint8ClampedArray, mask: Uint8ClampedArray, from: RGB, to: RGB, amount: number, out: Uint8ClampedArray = src) {
  const fy = toY(...from), fb = toCb(...from), fr = toCr(...from);
  const ty = toY(...to), tb = toCb(...to), tr = toCr(...to);
  const fC = Math.hypot(fb, fr), tC = Math.hypot(tb, tr);
  const grey = fC < 8; // white / grey / black picked: there is no hue to turn, the new one is laid on
  const turn = Math.atan2(tr, tb) - Math.atan2(fr, fb);
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const k = tC < 2 ? 0.12 : grey ? 0 : Math.min(3, tC / fC); // colourfulness ratio
  const ub = tC ? tb / tC : 0, ur = tC ? tr / tC : 0;
  const dY = (ty - fy) * 0.6; // brightness goes most of the way (light pink on a dark shirt gets lighter)
  for (let i = 0; i < src.length; i += 4) {
    const m = (mask[i + 3] / 255) * amount;
    const r = src[i], g = src[i + 1], b = src[i + 2];
    if (m <= 0) {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = src[i + 3];
      continue;
    }
    const y = toY(r, g, b) + dY;
    let cb: number, cr: number;
    if (grey) {
      // a grey thing becomes the new colour, keeping its shading: more colour in the mid-tones
      const c = tC * Math.min(1, 0.35 + Math.min(y, 255 - y) / 110);
      cb = ub * c;
      cr = ur * c;
    } else {
      const b0 = toCb(r, g, b), r0 = toCr(r, g, b);
      cb = (b0 * cos - r0 * sin) * k;
      cr = (b0 * sin + r0 * cos) * k;
      const c = Math.hypot(cb, cr);
      if (c > 120) (cb *= 120 / c), (cr *= 120 / c);
    }
    const R = y + 1.402 * cr, G = y - 0.344136 * cb - 0.714136 * cr, B = y + 1.772 * cb;
    out[i] = r + (R - r) * m;
    out[i + 1] = g + (G - g) * m;
    out[i + 2] = b + (B - b) * m;
    out[i + 3] = src[i + 3];
  }
  return out;
}
