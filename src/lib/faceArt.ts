/**
 * The full-face makeup studio's engine: what the sponge, the brushes, the brow pencil, the finger and the makeup remover
 * leave on the face, and the brow styles (pomade + hair strokes on her own brows).
 *
 * - Strokes live in FACE SPACE (`faceSpace`): a = −1 … 1 across the face (each half measured on its own, so a turned
 *   face still mirrors right), b = along the midline from between the eyes, in face heights. They follow the face on any
 *   size of the picture, and «Espejo» is just a → −a.
 * - Each tool paints into its product's layer (base, contour, blush, glow, shadow, brow) with its own softness and
 *   opacity, so passes build up like real product; the finger blurs what is under it, the remover takes it away bit by
 *   bit. Then one pixel pass puts every layer on the skin the way the product works: the sponge evens the tone and keeps
 *   the pores (`foundation`), contour is a cool shadow, blush a translucent tint, the highlighter a screen-like glow with
 *   a pearly sheen on the high points, eyeshadow and brows pigment with the skin's relief. Colours are lit like the
 *   photo (`light`).
 * - «Solo en la piel»: a stroke is kept off the eyes, brows, lips, hair (selfie model, when the dialog has it) and the
 *   background (the skin's colour against the cheeks, `skinLike`).
 * CPU / canvas 2D only.
 */
import {
  FACE_OVAL,
  LEFT_BROW,
  LEFT_EYE,
  LIPS_INNER,
  LIPS_OUTER,
  LM,
  RIGHT_BROW,
  RIGHT_EYE,
  SLIM_LEFT,
  SLIM_RIGHT,
  dist,
  faceFrame,
  foreheadOval,
  lerp,
  polyOf,
  pt,
  scalePoly,
  type Face,
  type FaceFrame,
  type Vec,
} from './faceMesh';
import {
  eyeGeo,
  eyePoint,
  foundation,
  grainTile,
  lum,
  pigment,
  rgbOf,
  setLum,
  skinLike,
  tLo,
  tUp,
  type BrowStyle,
  type EyeGeo,
  type FaceStroke,
  type FaceTool,
  type MakeupParams,
} from './makeup';
import { newCanvas, type Pixels } from './canvas';
import { clamp01, smoothstep } from './util';

/** The selfie model's hair map for the picture being drawn (`rect` = the part of the photo this canvas shows, 0…1). */
export interface SkinHint {
  hair: { data: Float32Array; w: number; h: number } | null;
  rect?: { x: number; y: number; w: number; h: number };
}

// ───────────────────────────── face space ─────────────────────────────

interface FaceSpace {
  to: (P: Vec) => [number, number];
  from: (a: number, b: number) => Vec;
  /** face width / height in pixels */
  fw: number;
  fh: number;
}

/** Face space of a face: the midline goes from between the eyes to the chin; each half is measured on its own. */
export function faceSpace(f: Face): FaceSpace {
  const fr = faceFrame(f);
  const o = pt(f, LM.betweenEyes), c = pt(f, LM.chin);
  const L = Math.max(1e-3, dist(o, c));
  const m = { x: (c.x - o.x) / L, y: (c.y - o.y) / L }, n = { x: -m.y, y: m.x };
  const side = (q: Vec) => (q.x - o.x) * n.x + (q.y - o.y) * n.y;
  const s1 = side(pt(f, LM.rightCheekSide)), s2 = side(pt(f, LM.leftCheekSide));
  const hp = Math.max(0.2 * fr.w, Math.max(s1, s2)), hn = Math.max(0.2 * fr.w, -Math.min(s1, s2));
  return {
    to: (P) => {
      const d = side(P);
      return [d >= 0 ? d / hp : d / hn, ((P.x - o.x) * m.x + (P.y - o.y) * m.y) / fr.h];
    },
    from: (a, b) => {
      const d = a >= 0 ? a * hp : a * hn;
      return { x: o.x + m.x * b * fr.h + n.x * d, y: o.y + m.y * b * fr.h + n.y * d };
    },
    fw: fr.w,
    fh: fr.h,
  };
}

// ───────────────────────────── the tools ─────────────────────────────

type Channel = 'base' | 'contour' | 'blush' | 'glow' | 'shadow' | 'brow' | 'paint' | 'gem';
const CHANNEL: Partial<Record<FaceTool, Channel>> = { sponge: 'base', angled: 'contour', blush: 'blush', fan: 'glow', shadow: 'shadow', browPencil: 'brow', browPomade: 'brow', paint: 'paint', splatter: 'paint', gems: 'gem' };
// face paint / pigment over the brows (coloured brows are part of those looks); rhinestones on top of everything
const ORDER: Channel[] = ['base', 'contour', 'blush', 'glow', 'shadow', 'brow', 'paint', 'gem'];
type MaskKind = 'skin' | 'lid' | 'brow';
// art keeps off the eyes and the lips but may go on the lids and brows; gems are never clipped (they go in the hair too)
const MASK: Partial<Record<FaceTool, MaskKind>> = { sponge: 'skin', blush: 'skin', angled: 'skin', fan: 'skin', shadow: 'lid', browPencil: 'brow', browPomade: 'brow', paint: 'lid', splatter: 'lid' };
/** the art tools draw their own shapes (specks, gradient, stones) instead of one soft round stroke */
const ART_TOOLS = new Set<FaceTool>(['splatter', 'paint', 'gems']);

/** How each tool lays product: opacity of one pass, softness (blur × radius), tapered ends, pencil grain. The live
 *  stroke in the studio uses the same numbers. */
export const FACE_TOOL_LOOK: Record<FaceTool, { a: number; blur: number; taper?: boolean; grain?: number }> = {
  sponge: { a: 0.55, blur: 0.5 },
  blush: { a: 0.3, blur: 0.95 },
  angled: { a: 0.5, blur: 0.45 },
  fan: { a: 0.42, blur: 0.75 },
  shadow: { a: 0.5, blur: 0.5 },
  browPomade: { a: 0.5, blur: 0.3, grain: 0.45 },
  browPencil: { a: 0.85, blur: 0.15, taper: true, grain: 1 },
  finger: { a: 0.85, blur: 0.5 },
  remover: { a: 0.5, blur: 0.6 },
  paint: { a: 0.92, blur: 0.08 },
  splatter: { a: 0.9, blur: 0 },
  gems: { a: 1, blur: 0 },
};

/** One stroke ready to draw: points and radii in layer pixels. */
interface Pass {
  tool: FaceTool;
  col: string;
  pts: Vec[];
  r: number[];
  alpha: number;
  skin: boolean;
  /** the face's "down" (contour's crisp edge) */
  down: Vec;
  /** softness factor (brow styles: crisper) */
  soft?: number;
  /** art tools: the stroke's own random numbers (the same specks / stones on every redraw) */
  seed?: number;
}

const num = (x: unknown) => clamp01(Number(x) || 0);

/** A line of varying width: a disc at every point, joined by quads. */
function fillVar(ctx: CanvasRenderingContext2D, pts: Vec[], r: number[], dx = 0, dy = 0) {
  for (let i = 0; i < pts.length; i++) {
    const b = { x: pts[i].x + dx, y: pts[i].y + dy }, rb = r[i];
    ctx.beginPath();
    ctx.arc(b.x, b.y, rb, 0, Math.PI * 2);
    ctx.fill();
    if (!i) continue;
    const a = { x: pts[i - 1].x + dx, y: pts[i - 1].y + dy }, ra = r[i - 1];
    const ex = b.x - a.x, ey = b.y - a.y, d = Math.hypot(ex, ey) || 1, nx = -ey / d, ny = ex / d;
    ctx.beginPath();
    ctx.moveTo(a.x + nx * ra, a.y + ny * ra);
    ctx.lineTo(b.x + nx * rb, b.y + ny * rb);
    ctx.lineTo(b.x - nx * rb, b.y - ny * rb);
    ctx.lineTo(a.x - nx * ra, a.y - ny * ra);
    ctx.fill();
  }
}

/** Both ends thin (pencil hairs). */
function taperBoth(pts: Vec[], r: number[]) {
  let total = 0;
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push((total += dist(pts[i], pts[i - 1])));
  const t = Math.max(1e-3, Math.min(total * 0.35, r.reduce((s, v) => s + v, 0) / r.length * 6));
  return r.map((v, i) => v * (0.25 + 0.75 * Math.sqrt(Math.min(1, at[i] / t, (total - at[i]) / t))));
}

function boxBlur(a: Float32Array, w: number, h: number, rad: number) {
  if (rad < 1) return;
  const line = new Float32Array(Math.max(w, h)), buf = new Float32Array(Math.max(w, h));
  const run = (len: number, get: (k: number) => number, set: (k: number, v: number) => void) => {
    for (let k = 0; k < len; k++) line[k] = get(k);
    for (let it = 0; it < 2; it++) {
      let s = line[0] * (rad + 1);
      for (let k = 1; k <= rad; k++) s += line[Math.min(len - 1, k)];
      const inv = 1 / (2 * rad + 1);
      for (let k = 0; k < len; k++) {
        buf[k] = s * inv;
        s += line[Math.min(len - 1, k + rad + 1)] - line[Math.max(0, k - rad)];
      }
      line.set(buf.subarray(0, len));
    }
    for (let k = 0; k < len; k++) set(k, line[k]);
  };
  for (let j = 0; j < h; j++) run(w, (k) => a[j * w + k], (k, v) => (a[j * w + k] = v));
  for (let i = 0; i < w; i++) run(h, (k) => a[k * w + i], (k, v) => (a[k * w + i] = v));
}

// ───────────────────────────── brows ─────────────────────────────

/** Upper / lower brow edges, inner → outer (MediaPipe face mesh). */
const BROW_EDGES = {
  right: { up: [107, 66, 105, 63, 70], lo: [55, 65, 52, 53, 46] },
  left: { up: [336, 296, 334, 293, 300], lo: [285, 295, 282, 283, 276] },
} as const;

const BROW_STYLE: Record<BrowStyle, { k: number; arch: number; flat: number; tail: number; fill: number; hairs: number; up: number; crisp: number; ombre: number }> = {
  natural: { k: 1, arch: 0, flat: 0, tail: 0, fill: 0.32, hairs: 1, up: 0.25, crisp: 0, ombre: 0 },
  arched: { k: 0.95, arch: 0.55, flat: 0, tail: 0.06, fill: 0.45, hairs: 0.8, up: 0.2, crisp: 0.3, ombre: 0 },
  straight: { k: 1.08, arch: -0.3, flat: 0.8, tail: 0, fill: 0.42, hairs: 0.9, up: 0.2, crisp: 0.2, ombre: 0 },
  thick: { k: 1.45, arch: 0.1, flat: 0, tail: 0.04, fill: 0.45, hairs: 1.4, up: 0.3, crisp: 0, ombre: 0 },
  thin: { k: 0.62, arch: 0.2, flat: 0, tail: 0.03, fill: 0.6, hairs: 0.45, up: 0.1, crisp: 0.5, ombre: 0 },
  laminated: { k: 1.3, arch: 0.05, flat: 0.2, tail: 0, fill: 0.18, hairs: 0.9, up: 1, crisp: 0, ombre: 0 },
  soft: { k: 1.05, arch: 0.1, flat: 0, tail: 0.03, fill: 0.5, hairs: 0.5, up: 0.25, crisp: 0, ombre: 1 },
  defined: { k: 1.05, arch: 0.25, flat: 0, tail: 0.05, fill: 0.5, hairs: 0.35, up: 0.2, crisp: 0.6, ombre: 0 },
};

function resample(pts: Vec[], n: number): Vec[] {
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + dist(pts[i], pts[i - 1]));
  const total = at[at.length - 1] || 1;
  const out: Vec[] = [];
  for (let k = 0; k < n; k++) {
    const t = (k / (n - 1)) * total;
    let i = 1;
    while (i < pts.length - 1 && at[i] < t) i++;
    const f = (t - at[i - 1]) / Math.max(1e-6, at[i] - at[i - 1]);
    out.push(lerp(pts[i - 1], pts[i], Math.max(0, Math.min(1, f))));
  }
  return out;
}

/** The brow's middle line and thickness, inner → outer (picture px). */
export function browLine(f: Face, side: 'right' | 'left', n = 20) {
  const e = BROW_EDGES[side];
  const top = resample(e.up.map((i) => pt(f, i)), n), bot = resample(e.lo.map((i) => pt(f, i)), n);
  const fw = faceFrame(f).w;
  return { c: top.map((p, i) => lerp(p, bot[i], 0.5)), th: top.map((p, i) => Math.max(0.012 * fw, dist(p, bot[i]))) };
}

/** The brow a style asks for, on her brow (picture px): its middle line and half thickness, inner → outer (tail
 *  included), with the style's change at `k` (0 = her own brow, 1 = the full style). */
function shapedBrow(f: Face, fr: FaceFrame, side: 'right' | 'left', S: (typeof BROW_STYLE)[BrowStyle], k: number) {
  const up = { x: -fr.down.x, y: -fr.down.y };
  const n = 20;
  const { c, th } = browLine(f, side, n);
  const mean = th.reduce((s, v) => s + v, 0) / n;
  const c0 = c[0], c1 = c[n - 1];
  const tailDir = { x: (c1.x - c[n - 3].x) / (dist(c1, c[n - 3]) || 1), y: (c1.y - c[n - 3].y) / (dist(c1, c[n - 3]) || 1) };
  const pts: Vec[] = [], r: number[] = [];
  const extra = S.tail > 0 ? 3 : 0;
  const kk = 1 + (S.k - 1) * k;
  for (let i = 0; i < n + extra; i++) {
    const u = i / (n - 1);
    let p: Vec;
    if (i < n) {
      p = lerp(c[i], lerp(c0, c1, u), S.flat * k);
      const bump = Math.exp(-(((u - 0.62) / 0.2) ** 2));
      p = { x: p.x + up.x * S.arch * k * mean * bump, y: p.y + up.y * S.arch * k * mean * bump };
    } else {
      const t = ((i - n + 1) / extra) * S.tail * k * fr.w;
      p = { x: c1.x + tailDir.x * t - up.x * t * 0.25, y: c1.y + tailDir.y * t - up.y * t * 0.25 };
    }
    pts.push(p);
    // past her tail the brow narrows to a point
    r.push(Math.max(0.4, (th[Math.min(n - 1, i)] / 2) * kk * (i < n ? 1 : 1 - (0.7 * (i - n + 1)) / extra)));
  }
  return { pts, r, src: c, srcR: th.map((v) => v / 2), kk };
}

/** a polyline measured along its length: point, unit tangent and normal (pointing `up`) at u = 0…1 (extended past the
 *  ends along the end tangents) */
function arcOf(pts: Vec[], up: Vec) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i], pts[i - 1]));
  const L = cum[cum.length - 1] || 1;
  const at = (u: number) => {
    const t = u * L;
    let i = 1;
    while (i < pts.length - 1 && cum[i] < t) i++;
    const a = pts[i - 1], b = pts[i], l = Math.max(1e-6, cum[i] - cum[i - 1]);
    const f = (t - cum[i - 1]) / l; // < 0 / > 1 past the ends: straight on
    const tx = (b.x - a.x) / l, ty = (b.y - a.y) / l;
    let nx = -ty, ny = tx;
    if (nx * up.x + ny * up.y < 0) (nx = -nx), (ny = -ny);
    return { p: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, tx, ty, nx, ny };
  };
  // a table of 129 samples: per-pixel lookups without walking the polyline (the warp asks twice per pixel)
  const N = 128, lut = Array.from({ length: N + 1 }, (_, k) => at(k / N));
  const fast = (u: number) => {
    if (u < 0 || u > 1) return at(u);
    const x = u * N, i = Math.min(N - 1, Math.floor(x)), t = x - i, a = lut[i], b = lut[i + 1];
    return { p: { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t }, tx: a.tx, ty: a.ty, nx: a.nx + (b.nx - a.nx) * t, ny: a.ny + (b.ny - a.ny) * t };
  };
  return { cum, L, at: fast };
}

/**
 * A brow style's SHAPE made with her own brows: every pixel round the new brow takes the pixel at the same place
 * (along / across) of her brow, so her real hairs move, stretch or thin into the style; what her brow leaves behind
 * gets the skin that was next to it. In place on the canvas, before any makeup is painted on the brows.
 */
function warpBrows(ctx: CanvasRenderingContext2D, f: Face, fr: FaceFrame, S: (typeof BROW_STYLE)[BrowStyle], k: number) {
  for (const m of browMoves(ctx.canvas.width, ctx.canvas.height, f, fr, S, k)) moveBrow(ctx, m);
}
/** One brow's move: its area, and how far each pixel's source is, on a grid of `g` pixels. */
interface BrowMove { X: number; Y: number; BW: number; BH: number; g: number; gw: number; gh: number; DX: Float32Array; DY: Float32Array }
const shapedStyle = (S: (typeof BROW_STYLE)[BrowStyle]) => S.k !== 1 || !!S.arch || !!S.flat || !!S.tail;
function browMoves(W: number, H: number, f: Face, fr: FaceFrame, S: (typeof BROW_STYLE)[BrowStyle], k: number): BrowMove[] {
  const out: BrowMove[] = [];
  if (k <= 0.01 || !shapedStyle(S)) return out;
  const up = { x: -fr.down.x, y: -fr.down.y };
  for (const side of ['right', 'left'] as const) {
    const b = shapedBrow(f, fr, side, S, k);
    const dst = arcOf(b.pts, up), src = arcOf(b.src, up);
    const nD = b.pts.length, nS = b.src.length;
    // her brow's half thickness at u (interpolated: a stepped one made blocks)
    const rS = (u: number) => {
      const x = Math.max(0, Math.min(1, u)) * (nS - 1), i = Math.min(nS - 2, Math.floor(x));
      return b.srcR[i] + (b.srcR[i + 1] - b.srcR[i]) * (x - i);
    };
    const R = Math.max(...b.srcR) * Math.max(1, b.kk);
    let shift = 0;
    for (let i = 0; i <= 10; i++) shift = Math.max(shift, dist(dst.at(i / 10).p, src.at(i / 10).p));
    // the area worked on: both brows, the shift between them and the soft falloff
    const pad = R * 5 + shift * 4 + 8;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of [...b.pts, ...b.src]) (x0 = Math.min(x0, q.x)), (y0 = Math.min(y0, q.y)), (x1 = Math.max(x1, q.x)), (y1 = Math.max(y1, q.y));
    const X = Math.max(0, Math.floor(x0 - pad)), Y = Math.max(0, Math.floor(y0 - pad));
    const BW = Math.min(W, Math.ceil(x1 + pad)) - X, BH = Math.min(H, Math.ceil(y1 + pad)) - Y;
    if (BW < 3 || BH < 3) continue;
    // the eye below is never moved: an ellipse round it (the move fades out before it)
    const eO = pt(f, side === 'right' ? 33 : 263), eI = pt(f, side === 'right' ? 133 : 362);
    const ec = lerp(eO, eI, 0.5), ew = Math.max(1, dist(eO, eI)), eax = (eI.x - eO.x) / ew, eay = (eI.y - eO.y) / ew;
    const edge = Math.max(4, Math.min(BW, BH) * 0.08);
    // a smooth move (like «Licuar»): inside the new brow each pixel comes from the same place on her brow (as far
    // along, as far across ÷ the thickness change); further out the move fades to nothing, so the skin between the
    // brow and the eye / forehead is gently squeezed or stretched — nothing is cut, nothing appears twice
    // the move is smooth: worked out on a coarse grid, then interpolated per pixel (~6× quicker on big photos)
    const g = BW * BH > 90_000 ? 3 : BW * BH > 20_000 ? 2 : 1;
    const gw = Math.ceil((BW - 1) / g) + 1, gh = Math.ceil((BH - 1) / g) + 1;
    const DX = new Float32Array(gw * gh), DY = new Float32Array(gw * gh);
    for (let gj = 0; gj < gh; gj++)
      for (let gi = 0; gi < gw; gi++) {
        const i = Math.min(BW - 1, gi * g), j = Math.min(BH - 1, gj * g);
        const P = { x: X + i + 0.5, y: Y + j + 0.5 };
        let best = Infinity, bu = 0, bd = 0;
        for (let s = 1; s < nD; s++) {
          const a = b.pts[s - 1], c = b.pts[s];
          const vx = c.x - a.x, vy = c.y - a.y, l2 = vx * vx + vy * vy || 1;
          let t = ((P.x - a.x) * vx + (P.y - a.y) * vy) / l2;
          if (s > 1) t = Math.max(0, t);
          if (s < nD - 1) t = Math.min(1, t);
          const qx = a.x + vx * t, qy = a.y + vy * t, dd = (P.x - qx) ** 2 + (P.y - qy) ** 2;
          if (dd < best) {
            best = dd;
            const l = Math.sqrt(l2);
            bu = (dst.cum[s - 1] + t * l) / dst.L;
            const nx = -vy / l, ny = vx / l, sg = nx * up.x + ny * up.y < 0 ? -1 : 1;
            bd = ((P.x - qx) * nx + (P.y - qy) * ny) * sg;
          }
        }
        const uc = Math.max(0, Math.min(1, bu));
        const da = dst.at(uc), sa = src.at(bu);
        const dn = Math.abs((da.p.x - src.at(uc).p.x) * da.nx + (da.p.y - src.at(uc).p.y) * da.ny);
        // (on the eye's side the falloff is shorter: the lid moves as little as possible)
        const r1 = rS(uc) * b.kk * 1.15, r2 = r1 + (bd < 0 ? 1.6 * dn + 0.8 * R : 2.5 * dn + 1.2 * R);
        const along = bu < 0 ? -bu * dst.L : bu > 1 ? (bu - 1) * dst.L : 0;
        const ex = (P.x - ec.x) * eax + (P.y - ec.y) * eay, ey = -(P.x - ec.x) * eay + (P.y - ec.y) * eax;
        const eye = Math.hypot(ex / (0.62 * ew), ey / (0.42 * ew));
        const rim = Math.min(i, j, BW - 1 - i, BH - 1 - j) / edge;
        const f = (1 - smoothstep(r1, r2, Math.abs(bd))) * (1 - smoothstep(R * 0.3, R * 2.5, along)) * smoothstep(1, 1.55, eye) * smoothstep(0, 1, rim);
        if (f <= 0.002) continue;
        const mx = sa.p.x + sa.nx * (bd / b.kk), my = sa.p.y + sa.ny * (bd / b.kk);
        DX[gj * gw + gi] = (mx - P.x) * f;
        DY[gj * gw + gi] = (my - P.y) * f;
      }
    out.push({ X, Y, BW, BH, g, gw, gh, DX, DY });
  }
  return out;
}
function moveBrow(ctx: Pixels, { X, Y, BW, BH, g, gw, gh, DX, DY }: BrowMove) {
  const id = ctx.getImageData(X, Y, BW, BH), d = id.data, o = d.slice();
  {
    for (let j = 0; j < BH; j++) {
      const gy = j / g, j0 = Math.min(gh - 2, Math.floor(gy)), ty = gh > 1 ? gy - j0 : 0;
      for (let i = 0; i < BW; i++) {
        const gx = i / g, i0 = Math.min(gw - 2, Math.floor(gx)), tx = gw > 1 ? gx - i0 : 0;
        const k00 = j0 * gw + i0, k10 = k00 + 1, k01 = k00 + gw, k11 = k01 + 1;
        const dx = (DX[k00] * (1 - tx) + DX[k10] * tx) * (1 - ty) + (DX[k01] * (1 - tx) + DX[k11] * tx) * ty;
        const dy = (DY[k00] * (1 - tx) + DY[k10] * tx) * (1 - ty) + (DY[k01] * (1 - tx) + DY[k11] * tx) * ty;
        if (Math.abs(dx) + Math.abs(dy) < 0.02) continue;
        const sx = i + dx, sy = j + dy;
        const ix = Math.max(0, Math.min(BW - 2, Math.floor(sx))), iy = Math.max(0, Math.min(BH - 2, Math.floor(sy)));
        const fx = Math.max(0, Math.min(1, sx - ix)), fy = Math.max(0, Math.min(1, sy - iy));
        const q = (j * BW + i) * 4, q00 = (iy * BW + ix) * 4, q10 = q00 + 4, q01 = q00 + BW * 4, q11 = q01 + 4;
        for (let ch = 0; ch < 3; ch++) d[q + ch] = (o[q00 + ch] * (1 - fx) + o[q10 + ch] * fx) * (1 - fy) + (o[q01 + ch] * (1 - fx) + o[q11 + ch] * fx) * fy;
      }
    }
    ctx.putImageData(id, X, Y);
  }
}

/** Her brows' own colour: the darker hairs along the middle of both brows (light taken out), a little deeper and
 *  shifted by `toneK` (−1 darker … 1 lighter). */
export function browColourOf(ctx: CanvasRenderingContext2D, f: Face, light: ArrayLike<number> = [1, 1, 1], toneK = 0): string {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const pts: Vec[] = [];
  for (const side of ['right', 'left'] as const) {
    const { c, th } = browLine(f, side, 14);
    c.forEach((q, i) => {
      if (i < 2 || i > 12) return;
      for (const v of [-0.25, 0, 0.25]) pts.push({ x: q.x, y: q.y + v * th[i] });
    });
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) (x0 = Math.min(x0, q.x)), (y0 = Math.min(y0, q.y)), (x1 = Math.max(x1, q.x)), (y1 = Math.max(y1, q.y));
  const X = Math.max(0, Math.floor(x0)), Y = Math.max(0, Math.floor(y0));
  const BW = Math.min(W, Math.ceil(x1) + 1) - X, BH = Math.min(H, Math.ceil(y1) + 1) - Y;
  if (BW < 1 || BH < 1) return '#4a3020';
  const px = ctx.getImageData(X, Y, BW, BH).data;
  const got: number[][] = [];
  for (const q of pts) {
    const i = Math.min(BW - 1, Math.max(0, Math.round(q.x - X))), j = Math.min(BH - 1, Math.max(0, Math.round(q.y - Y)));
    const o = (j * BW + i) * 4;
    got.push([px[o] / 255, px[o + 1] / 255, px[o + 2] / 255]);
  }
  got.sort((a, b) => lum(a) - lum(b));
  const dark = got.slice(0, Math.max(1, Math.round(got.length * 0.35)));
  const m = [0, 1, 2].map((c) => dark.reduce((s, v) => s + v[c], 0) / dark.length / Math.max(0.3, light[c]));
  // a pencil / pomade is a little deeper than the hairs look; keep it out of grey (a touch of warmth stays)
  const l = lum(m);
  const sat = [0, 1, 2].map((c) => l + (m[c] - l) * 1.25);
  return tone(hexOf(sat), toneK > 0 ? toneK * 0.45 : -0.12 + toneK * 0.45);
}

/** A brow style's MAKEUP on her (already reshaped) brows: a soft fill along the brow + fine strokes that fill the gaps
 *  between her hairs. The pixel pass dyes her hairs with it and fills the skin between them (channel `brow`). */
function browPasses(f: Face, fr: FaceFrame, style: BrowStyle, col: string, amt: number, k = Math.min(1, amt / 0.6)): Pass[] {
  const S = BROW_STYLE[style] ?? BROW_STYLE.natural;
  const up = { x: -fr.down.x, y: -fr.down.y };
  const out: Pass[] = [];
  // k: how much of the shape (all there by 60 %)
  for (const side of ['right', 'left'] as const) {
    const { pts, r: r0 } = shapedBrow(f, fr, side, S, k);
    // the fill hugs the brow and fades along the tail
    const r = r0.map((v, i) => v * 0.95 * (1 - 0.45 * smoothstep(0.65, 1.15, i / 19)) * (i < 2 ? 0.85 : 1));
    const soft = 1 - 0.65 * S.crisp;
    if (S.ombre) {
      // soft at the start, deeper towards the tail (an ombré brow)
      const cuts = [0, 6, 11, 16, pts.length];
      for (let s = 0; s < 4; s++) {
        const a0 = Math.max(0, cuts[s] - 1), a1 = cuts[s + 1];
        out.push({ tool: 'browPomade', col, pts: pts.slice(a0, a1), r: r.slice(a0, a1), alpha: S.fill * amt * [0.35, 0.6, 0.85, 1][s], skin: false, down: fr.down, soft });
      }
    } else out.push({ tool: 'browPomade', col, pts, r, alpha: S.fill * amt, skin: false, down: fr.down, soft });
    // gap fillers: short tapered strokes in the hairs' direction (up at the start, outwards along the brow; laminated:
    // all up). Faint: on her hairs they become dye, on the skin they read as pencil strokes
    let seed = side === 'right' ? 7919 : 104729;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const count = Math.round(26 * S.hairs * S.k);
    const at = (u: number) => {
      const x = u * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(x));
      return { p: lerp(pts[i], pts[i + 1], x - i), r: r[i] + (r[i + 1] - r[i]) * (x - i), t: { x: pts[i + 1].x - pts[i].x, y: pts[i + 1].y - pts[i].y } };
    };
    for (let h = 0; h < count; h++) {
      const u = rnd(), v = (rnd() - 0.5) * 1.3;
      const { p, r: rr, t } = at(u);
      const tl = Math.hypot(t.x, t.y) || 1, tx = t.x / tl, ty = t.y / tl;
      const lift = u < 0.18 ? 1.6 : u < 0.62 ? 0.55 * (1 - u) : -0.18;
      let dx = tx + up.x * lift, dy = ty + up.y * lift;
      const lam = { x: up.x + tx * 0.35, y: up.y + ty * 0.35 };
      dx += (lam.x - dx) * S.up;
      dy += (lam.y - dy) * S.up;
      const dl = Math.hypot(dx, dy) || 1;
      dx /= dl;
      dy /= dl;
      const len = rr * 1.6 * (0.6 + 0.5 * rnd()) * (1 + S.up * 0.3);
      const base = { x: p.x + up.x * v * rr, y: p.y + up.y * v * rr };
      const bend = (rnd() - 0.5) * 0.25 * len;
      const hp = [0, 0.35, 0.7, 1].map((q) => ({ x: base.x + dx * len * (q - 0.4) - dy * bend * q * q, y: base.y + dy * len * (q - 0.4) + dx * bend * q * q }));
      const w = Math.max(0.35, 0.0017 * fr.w * (0.8 + 0.4 * rnd()));
      out.push({ tool: 'browPencil', col, pts: hp, r: hp.map(() => w), alpha: 0.3 * amt * (0.6 + 0.4 * rnd()) * (S.ombre ? 0.4 + 0.6 * u : 1), skin: false, down: fr.down, soft });
    }
  }
  return out;
}

// ───────────────────────────── the pass on one face ─────────────────────────────

// ───────────────────────────── art tools: splatter, gems (paint is a gradient fill in the pass loop) ─────────────────────────────

/** a repeatable random number 0…1 for (seed, i, k): specks and stones stay put while a stroke grows and on every redraw */
function rnd(seed: number, i: number, k: number) {
  let h = (Math.imul(seed | 0, 374761393) + Math.imul(i | 0, 668265263) + Math.imul(k | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** points every `step` px along the stroke (by arc length from its start), with the radius there */
function alongStroke(pts: Vec[], r: number[], step: number): { q: Vec; r: number; dx: number; dy: number }[] {
  const out: { q: Vec; r: number; dx: number; dy: number }[] = [];
  if (pts.length === 1) return [{ q: pts[0], r: r[0], dx: 1, dy: 0 }];
  let next = 0, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l <= 0) continue;
    while (next <= acc + l) {
      const t = (next - acc) / l;
      out.push({ q: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, r: r[i - 1] + (r[i] - r[i - 1]) * t, dx: (b.x - a.x) / l, dy: (b.y - a.y) / l });
      next += step;
    }
    acc += l;
  }
  return out;
}
/** splatter (loose specks of pigment, several colours mixed) and gems (rhinestones + tiny sparkles) onto `x` */
function drawArt(x: CanvasRenderingContext2D, s: Pass, rm: number) {
  const cs = s.col.split(',').filter(Boolean);
  const pick = (u: number) => cs[Math.min(cs.length - 1, Math.floor(u * cs.length))] ?? '#ffffff';
  const seed = s.seed ?? 1;
  x.save();
  if (s.tool === 'splatter') {
    // a puff of pigment every half radius: most specks fine, a few bigger flecks, denser near the middle
    alongStroke(s.pts, s.r, Math.max(0.8, rm * 0.5)).forEach(({ q, r }, i) => {
      for (let k = 0; k < 7; k++) {
        const ang = rnd(seed, i, k * 4) * Math.PI * 2, d = r * Math.pow(rnd(seed, i, k * 4 + 1), 0.7);
        const big = rnd(seed, i, k * 4 + 2);
        const sr = Math.max(0.35, r * (0.025 + 0.11 * big * big * big));
        x.globalAlpha = 0.55 + 0.45 * rnd(seed, i, k * 4 + 3);
        x.fillStyle = pick(rnd(seed, i, k * 4 + 100));
        x.beginPath();
        x.ellipse(q.x + Math.cos(ang) * d, q.y + Math.sin(ang) * d, sr, sr * (0.7 + 0.3 * big), ang, 0, Math.PI * 2);
        x.fill();
      }
    });
  } else {
    // rhinestones one beside the other along the stroke, each a little different, with a soft shadow, a facet glint
    // and a white catchlight; tiny sparkles around them
    const stones = alongStroke(s.pts, s.r, Math.max(1.5, rm * 2.3));
    stones.forEach(({ q, r }, i) => {
      const u = rnd(seed, i, 1), rs = Math.max(0.8, r * (0.7 + 0.4 * u));
      const c = cs.length > 1 ? cs[i % cs.length] : cs[0] ?? '#ffffff';
      x.globalAlpha = 0.22;
      x.fillStyle = '#000';
      x.beginPath();
      x.arc(q.x + s.down.x * rs * 0.25, q.y + s.down.y * rs * 0.25, rs * 1.05, 0, Math.PI * 2);
      x.fill();
      x.globalAlpha = 1;
      const g = x.createRadialGradient(q.x - rs * 0.35, q.y - rs * 0.4, rs * 0.05, q.x, q.y, rs);
      g.addColorStop(0, tone(c, 0.75));
      g.addColorStop(0.45, c);
      g.addColorStop(1, tone(c, -0.32));
      x.fillStyle = g;
      x.beginPath();
      x.arc(q.x, q.y, rs, 0, Math.PI * 2);
      x.fill();
      // facets: a lighter diamond in the middle and a fine rim
      x.globalAlpha = 0.5;
      x.fillStyle = tone(c, 0.45);
      x.beginPath();
      x.moveTo(q.x, q.y - rs * 0.5);
      x.lineTo(q.x + rs * 0.5, q.y);
      x.lineTo(q.x, q.y + rs * 0.5);
      x.lineTo(q.x - rs * 0.5, q.y);
      x.fill();
      x.globalAlpha = 0.45;
      x.strokeStyle = tone(c, -0.45);
      x.lineWidth = Math.max(0.3, rs * 0.12);
      x.beginPath();
      x.arc(q.x, q.y, rs * 0.94, 0, Math.PI * 2);
      x.stroke();
      x.globalAlpha = 0.95;
      x.fillStyle = '#ffffff';
      x.beginPath();
      x.arc(q.x - rs * 0.32, q.y - rs * 0.34, Math.max(0.35, rs * 0.2), 0, Math.PI * 2);
      x.fill();
      if (u > 0.55) {
        // a star glint on some stones
        const L = rs * (1.4 + u);
        x.globalAlpha = 0.85;
        x.strokeStyle = '#ffffff';
        x.lineWidth = Math.max(0.3, rs * 0.1);
        x.beginPath();
        x.moveTo(q.x - rs * 0.3 - L, q.y - rs * 0.34);
        x.lineTo(q.x - rs * 0.3 + L, q.y - rs * 0.34);
        x.moveTo(q.x - rs * 0.3, q.y - rs * 0.34 - L);
        x.lineTo(q.x - rs * 0.3, q.y - rs * 0.34 + L);
        x.stroke();
      }
      for (let k = 0; k < 3; k++) {
        const ang = rnd(seed, i, 10 + k) * Math.PI * 2, d = r * (1.3 + 0.9 * rnd(seed, i, 20 + k));
        const sr = Math.max(0.3, r * (0.08 + 0.12 * rnd(seed, i, 30 + k)));
        x.globalAlpha = 0.6 + 0.4 * rnd(seed, i, 40 + k);
        x.fillStyle = rnd(seed, i, 50 + k) > 0.5 ? '#ffffff' : tone(c, 0.55);
        x.beginPath();
        x.arc(q.x + Math.cos(ang) * d, q.y + Math.sin(ang) * d, sr, 0, Math.PI * 2);
        x.fill();
      }
    });
  }
  x.restore();
}

/** The studio's strokes and the brow style on one face, in place on the canvas (picture pixels). */
/** What drawFaceArt can keep between calls on the SAME picture (the live preview of «Maquillar a mano» paints one
 *  stroke over one unchanging picture ~30 times a second): the photo's pixels, its relief / volume / light maps, the
 *  skin masks and the face model's lighting, all for the whole canvas, plus a pool of work canvases (software ones: the
 *  GPU read-backs were most of a frame on a Galaxy S22). Make a new one when the picture changes. */
export interface FaceArtMemo {
  /** the result goes on a picture of this very size: its pixels whole (a smaller live preview melts its edges into the sharp photo) */
  sameSize?: boolean;
  d?: Uint8ClampedArray;
  ll?: Float32Array; lb?: Float32Array; vm?: Float32Array; vb?: Float32Array; low?: Float32Array[];
  lit?: Float32Array; spec?: Float32Array;
  dir?: number[];
  pic?: Uint8ClampedArray;
  masks?: Map<MaskKind, HTMLCanvasElement>;
  pool?: HTMLCanvasElement[];
  /** two scratch canvases for the shrunken soft-edge blur */
  small?: HTMLCanvasElement[];
}
/** Layers up to this many pixels are drawn by the processor (see `mk`). */
const SOFT_LAYER = 250_000;
/** Only where the hand-painted strokes from number `from` on pass (the finger, the remover): `area` = that box, once drawn. */
export interface RubbedPart { from: number; area?: { x: number; y: number; w: number; h: number } }
export function drawFaceArt(ctx: CanvasRenderingContext2D, f: Face, p: MakeupParams, light: [number, number, number], skinMean: ArrayLike<number>, hint: SkinHint | null, memo?: FaceArtMemo, part?: RubbedPart) {
  const g = drawFaceArtSteps(ctx, f, p, light, skinMean, hint, memo, undefined, part);
  while (!g.next().done);
}
/** drawFaceArt in steps: yields after each stroke and every few rows, so a full-size save can pause (1.5 s frozen on a
 * Galaxy S22 with brows + «Maquillar a mano»). Same pixels as the sync form. */
export function* drawFaceArtSteps(ctx: CanvasRenderingContext2D, f: Face, p: MakeupParams, light: [number, number, number], skinMean: ArrayLike<number>, hint: SkinHint | null, memo?: FaceArtMemo, prep?: { stage?: ArtStage }, part?: RubbedPart): Generator<void, void> {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const fs = faceSpace(f), fr = faceFrame(f), fw = fr.w;
  // every pass first in photo pixels: the work area is then only what they cover (+ room for the blurs), not the
  // whole face — the brow styles redrew the whole face's maps on every slider move (1.4 redraws/s on a Galaxy S22)
  const raw: Pass[] = [];
  // brows: the style's shape first (her own hairs moved), then its makeup; «Definir» (Rostro) = the natural style
  const bm = num(p.browMakeup), def = num(p.brows);
  if (bm > 0 || def > 0) {
    const style = bm > 0 ? p.browStyle ?? 'natural' : 'natural';
    if (bm > 0 && !memo) warpBrows(ctx, f, fr, BROW_STYLE[style] ?? BROW_STYLE.natural, Math.min(1, bm / 0.6));
    const auto = !p.browColor || !bm;
    const col = auto ? browColourOf(ctx, f, light, bm > 0 ? Math.max(-1, Math.min(1, Number(p.browTone) || 0)) : 0) : p.browColor!;
    if (bm > 0) for (const s of browPasses(f, fr, style, col, bm)) raw.push(s);
    if (def > 0) for (const s of browPasses(f, fr, 'natural', col, def * 0.8)) raw.push(s);
  }
  const nBrow = raw.length;
  const fa = num(p.faceArt ?? 1);
  // a look's face art first (as if it had been put on before), then what was painted by hand
  const list: [FaceStroke, number][] = [];
  const artAmt = num(p.art), artParts = p.artStyle ? ART_STYLES[p.artStyle] : undefined;
  if (artAmt > 0 && artParts) for (const part of artParts) for (const s of artPartStrokes(f, part)) list.push([s, artAmt]);
  const handFrom = list.length;
  if (fa > 0) for (const s of p.faceArtStrokes ?? []) list.push([s, fa]);
  let newFrom = Infinity;
  for (const [at, [s, fa]] of list.entries()) {
      if (part && at === handFrom + part.from) newFrom = raw.length;
      if (!s?.pts?.length) continue;
      const look = FACE_TOOL_LOOK[s.k] ?? FACE_TOOL_LOOK.sponge;
      for (const mir of s.m ? [1, -1] : [1]) {
        // the mirrored copy leaves out the points near / past the midline: there the stroke already covers both
        // sides, and the copy on top of it doubled the paint along the middle (a line down the face)
        let pts: Vec[] = [], r: number[] = [];
        const flush = () => {
          if (pts.length)
            raw.push({ tool: s.k, col: s.c, pts, r: look.taper ? taperBoth(pts, r) : r, alpha: look.a * clamp01(s.o ?? 1) * fa, skin: !!s.s, down: fr.down, seed: (Math.abs(Math.round((s.pts[0] + 3) * 7919 + (s.pts[1] + 3) * 104729)) % 99991) + (mir < 0 ? 50021 : 0) });
          pts = [];
          r = [];
        };
        for (let i = 0; i + 1 < s.pts.length; i += 2) {
          const w = s.ws?.[i / 2] ?? 1;
          if (mir < 0 && Math.abs(s.pts[i]) < s.w * w * 1.2) {
            flush();
            continue;
          }
          pts.push(fs.from(s.pts[i] * mir, s.pts[i + 1]));
          r.push(((s.w * fw) / 2) * w);
        }
        flush();
      }
    }
  if (!raw.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of raw)
    s.pts.forEach((q, i) => {
      const r = 2.5 * (s.r[i] ?? s.r[0] ?? 0); // the stroke, its soft edge and its blur
      x0 = Math.min(x0, q.x - r);
      y0 = Math.min(y0, q.y - r);
      x1 = Math.max(x1, q.x + r);
      y1 = Math.max(y1, q.y + r);
    });
  const mg = 0.06 * fw; // the relief / low-frequency blurs (0.012 · fw and 0.025 · fw) see past the paint
  // with a memo the work area is the whole (small) canvas: its maps are made once and reused
  const bx = memo ? 0 : Math.max(0, Math.floor(x0 - mg)), by = memo ? 0 : Math.max(0, Math.floor(y0 - mg));
  const bw = memo ? W : Math.min(W, Math.ceil(x1 + mg)) - bx, bh = memo ? H : Math.min(H, Math.ceil(y1 + mg)) - by;
  if (bw < 4 || bh < 4) return;
  // the layers at most ~1400 px (a 4K portrait stays quick); put back at full size with smoothing
  const sc = Math.min(1, 1400 / Math.max(bw, bh));
  const LW = Math.max(2, Math.round(bw * sc)), LH = Math.max(2, Math.round(bh * sc));
  const toL = (q: Vec): Vec => ({ x: (q.x - bx) * sc, y: (q.y - by) * sc });
  const passes: Pass[] = raw.map((s, k) => ({ ...s, pts: s.pts.map(toL), r: s.r.map((v) => Math.max(k < nBrow ? 0.3 : 0.35, v * sc)) }));
  if (!passes.length) return;

  const used: HTMLCanvasElement[] = [];
  const mk = (pooled = true) => {
    if (memo && pooled) {
      const c = memo.pool?.pop();
      if (c && c.width === LW && c.height === LH) {
        c.getContext('2d')!.clearRect(0, 0, LW, LH);
        used.push(c);
        return c;
      }
    }
    const c = newCanvas(LW, LH);
    // a software canvas when it is small (a preview): the read-backs of GPU ones were most of a frame on a Galaxy S22
    if (memo || LW * LH < SOFT_LAYER) c.getContext('2d', { willReadFrequently: true });
    if (memo && pooled) used.push(c);
    return c;
  };
  const layers = new Map<Channel, HTMLCanvasElement>();
  const layer = (ch: Channel) => {
    let c = layers.get(ch);
    if (!c) layers.set(ch, (c = mk()));
    return c;
  };
  const one = mk(), ox = one.getContext('2d')!;
  const two = mk(), tx = two.getContext('2d')!;
  let tmp: HTMLCanvasElement | null = null;

  // the picture under the strokes, small and lightly blurred (the skin-colour test)
  let pic: Uint8ClampedArray | null = memo?.pic ?? null;
  const picture = () => {
    if (pic) return pic;
    if (memo) {
      const c = mk(false), cx = c.getContext('2d')!;
      cx.filter = `blur(${Math.max(0.5, 0.005 * fw * sc)}px)`;
      cx.drawImage(ctx.canvas, bx, by, bw, bh, 0, 0, LW, LH);
      pic = memo.pic = cx.getImageData(0, 0, LW, LH).data;
      c.width = c.height = 0;
      return pic;
    }
    const c = mk(), cx = c.getContext('2d', { willReadFrequently: true })!;
    cx.filter = `blur(${Math.max(0.5, 0.005 * fw * sc)}px)`;
    cx.drawImage(ctx.canvas, bx, by, bw, bh, 0, 0, LW, LH);
    return (pic = cx.getImageData(0, 0, LW, LH).data);
  };
  const masks = memo ? (memo.masks ??= new Map()) : new Map<MaskKind, HTMLCanvasElement>();
  const maskOf = (kind: MaskKind) => {
    let m = masks.get(kind);
    if (m) return m;
    m = mk(false);
    const mx = m.getContext('2d', { willReadFrequently: true })!;
    const poly = (xy: number[]) => {
      mx.beginPath();
      for (let i = 0; i < xy.length; i += 2) {
        const q = toL({ x: xy[i], y: xy[i + 1] });
        if (i) mx.lineTo(q.x, q.y);
        else mx.moveTo(q.x, q.y);
      }
      mx.closePath();
      mx.fill();
    };
    mx.fillStyle = '#fff';
    mx.filter = `blur(${0.02 * fw * sc}px)`;
    poly(scalePoly(foreheadOval(f, 1.7), 1.05));
    mx.globalCompositeOperation = 'destination-out';
    mx.filter = `blur(${(kind === 'skin' ? 0.01 : 0.004) * fw * sc}px)`;
    for (const e of [RIGHT_EYE, LEFT_EYE]) poly(scalePoly(polyOf(f, e), kind === 'skin' ? 1.12 : 1));
    if (kind === 'skin') for (const b of [RIGHT_BROW, LEFT_BROW]) poly(scalePoly(polyOf(f, b), 1.1));
    if (kind !== 'brow') poly(scalePoly(polyOf(f, LIPS_OUTER), 1.06));
    mx.globalCompositeOperation = 'source-over';
    mx.filter = 'none';
    const hair = kind !== 'brow' ? hint?.hair : null;
    if (kind === 'skin' || hair) {
      const id = mx.getImageData(0, 0, LW, LH), md = id.data;
      const px = kind === 'skin' ? picture() : null;
      const rect = hint?.rect ?? { x: 0, y: 0, w: 1, h: 1 };
      const c3 = [0, 0, 0];
      for (let j = 0; j < LH; j++)
        for (let i = 0; i < LW; i++) {
          const q = (j * LW + i) * 4;
          if (!md[q + 3]) continue;
          const P = { x: bx + (i + 0.5) / sc, y: by + (j + 0.5) / sc };
          let k = 1;
          if (px) {
            c3[0] = px[q] / 255;
            c3[1] = px[q + 1] / 255;
            c3[2] = px[q + 2] / 255;
            // inside the middle of the face the landmarks are trusted; near the edges the skin's colour decides
            const [a, b] = fs.to(P);
            // (forehead to the chin, the cheeks well out: shaded or reddish skin around the mouth, the chin and the lower
            // cheeks didn't read as skin by colour and stayed unpainted; the eyes and lips are carved out above)
            // (the outer cheeks too, up to near the jaw line: shaded / warm cheek skin beside the hair failed the colour test and
            // «Solo en la piel» wouldn't paint there)
            const core = (1 - smoothstep(0.8, 0.98, Math.abs(a))) * (1 - smoothstep(0.9, 1.04, b)) * smoothstep(-0.34, -0.22, b);
            k = Math.max(skinLike(c3, skinMean), core);
          }
          if (hair) {
            const u = rect.x + (P.x / W) * rect.w, v = rect.y + (P.y / H) * rect.h;
            const hx = Math.min(hair.w - 1, Math.max(0, Math.floor(u * hair.w))), hy = Math.min(hair.h - 1, Math.max(0, Math.floor(v * hair.h)));
            // only where the model is sure: its soft, low-res edge spilled over the cheek beside the hair
            k *= 1 - smoothstep(0.5, 0.85, hair.data[hy * hair.w + hx]);
          }
          md[q + 3] *= k;
        }
      mx.putImageData(id, 0, 0);
    }
    masks.set(kind, m);
    return m;
  };
  let grainCv: HTMLCanvasElement | null = null;
  /** a pass's own box, its soft edge and blur included */
  const boxOf = (s: Pass, rm: number, blur: number) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    s.pts.forEach((q, i) => {
      x0 = Math.min(x0, q.x - s.r[i]);
      y0 = Math.min(y0, q.y - s.r[i]);
      x1 = Math.max(x1, q.x + s.r[i]);
      y1 = Math.max(y1, q.y + s.r[i]);
    });
    const m = Math.max(blur, rm * 0.9) * 3 + rm * 0.5 + 2;
    const X = Math.max(0, Math.floor(x0 - m)), Y = Math.max(0, Math.floor(y0 - m));
    return { X, Y, BW: Math.min(LW, Math.ceil(x1 + m)) - X, BH: Math.min(LH, Math.ceil(y1 + m)) - Y };
  };
  const sizeOf = (s: Pass) => {
    const look = FACE_TOOL_LOOK[s.tool] ?? FACE_TOOL_LOOK.sponge;
    const rm = s.r.reduce((a, v) => a + v, 0) / Math.max(1, s.r.length);
    return { look, rm, blur: Math.max(0.3, rm * look.blur * (s.soft ?? 1)) };
  };
  if (part && sc === 1) {
    for (const s of passes.slice(newFrom)) {
      const { rm, blur } = sizeOf(s), b = boxOf(s, rm, blur), a = part.area;
      if (b.BW <= 0 || b.BH <= 0) continue;
      const x = Math.min(a?.x ?? b.X, b.X), y = Math.min(a?.y ?? b.Y, b.Y);
      part.area = { x, y, w: Math.max(a ? a.x + a.w : 0, b.X + b.BW) - x, h: Math.max(a ? a.y + a.h : 0, b.Y + b.BH) - y };
    }
    if (!part.area) return;
    ({ x: x0, y: y0 } = part.area);
    x1 = x0 + part.area.w;
    y1 = y0 + part.area.h;
  }
  const area = part?.area;
  /** where each layer has paint (with a memo): the finger only rubs those */
  const inked = new Map<HTMLCanvasElement, { X: number; Y: number; R: number; B: number }>();

  for (const s of passes) {
    const { look, rm, blur } = sizeOf(s);
    // everything below only touches the stroke's own box (a brow style is ~100 tiny hairs: whole-canvas blurs froze it)
    let { X, Y, BW, BH } = boxOf(s, rm, blur);
    if (area && (X >= area.x + area.w || Y >= area.y + area.h || X + BW <= area.x || Y + BH <= area.y)) continue;
    if (area && !ART_TOOLS.has(s.tool)) {
      // only what can reach the box (its blur included)
      const m = Math.ceil(blur * 3 + rm) + 2, R = Math.min(X + BW, area.x + area.w + m), B = Math.min(Y + BH, area.y + area.h + m);
      X = Math.max(X, area.x - m);
      Y = Math.max(Y, area.y - m);
      BW = R - X;
      BH = B - Y;
    }
    if (BW <= 0 || BH <= 0) continue;
    const put = (to: CanvasRenderingContext2D, from: HTMLCanvasElement) => to.drawImage(from, X, Y, BW, BH, X, Y, BW, BH);
    /** `from`'s box blurred onto `to` */
    const blurTo = (to: CanvasRenderingContext2D, from: HTMLCanvasElement, bl: number) => {
      // (what stays on the picture: only the wide blurs, and less small, so it is the final render's)
      const ds = memo ? Math.max(0.15, Math.min(1, (memo.sameSize ? 5 : 2.5) / bl)) : 1;
      if (ds < 0.9) {
        // live preview: a wide soft edge blurred at a fraction of the size, then stretched back (the software blur of
        // the whole stroke box was most of a frame on a Galaxy S22; at this softness the difference doesn't show)
        const sw = Math.max(1, Math.ceil(BW * ds)), sh = Math.max(1, Math.ceil(BH * ds));
        const sm = (memo!.small ??= [0, 1].map(() => {
          const c = document.createElement('canvas');
          c.getContext('2d', { willReadFrequently: true }); // software, like the layers: no GPU round trips
          return c;
        }));
        for (const c of sm) if (c.width < sw || c.height < sh) (c.width = Math.max(c.width, sw)), (c.height = Math.max(c.height, sh));
        const s0 = sm[0].getContext('2d')!, s1 = sm[1].getContext('2d')!;
        s0.clearRect(0, 0, sw, sh);
        s0.drawImage(from, X, Y, BW, BH, 0, 0, sw, sh);
        s1.clearRect(0, 0, sw + 8, sh + 8);
        s1.filter = `blur(${bl * ds}px)`;
        s1.drawImage(sm[0], 0, 0, sw, sh, 0, 0, sw, sh);
        s1.filter = 'none';
        to.imageSmoothingQuality = 'high';
        to.drawImage(sm[1], 0, 0, sw, sh, X, Y, BW, BH);
      } else {
        to.filter = `blur(${bl}px)`;
        put(to, from);
      }
    };
    // the stroke's soft shape on `two` (sharp on `one`, then ONE blur: never a filter per little fill)
    tx.clearRect(X, Y, BW, BH);
    const shape = (dx: number, dy: number, k: number, bl: number, a: number, colour: string | CanvasGradient) => {
      ox.clearRect(X, Y, BW, BH);
      ox.fillStyle = colour;
      fillVar(ox, s.pts, s.r.map((v) => v * k), dx, dy);
      tx.save();
      tx.globalAlpha = a;
      blurTo(tx, one, bl);
      tx.restore();
    };
    const colour = s.tool === 'finger' || s.tool === 'remover' ? '#000' : s.col;
    if (ART_TOOLS.has(s.tool)) {
      if (s.tool === 'paint') {
        // opaque colour; a list of colours = a gradient from the stroke's start to its end (neon rainbow, sunset…)
        const cs = colour.split(',').filter(Boolean);
        let fill: string | CanvasGradient = cs[0] ?? '#000';
        if (cs.length > 1) {
          const a = s.pts[0], b = s.pts[s.pts.length - 1];
          const g = Math.hypot(b.x - a.x, b.y - a.y) > 2 ? ox.createLinearGradient(a.x, a.y, b.x, b.y) : ox.createRadialGradient(a.x, a.y, 0, a.x, a.y, rm * 2);
          cs.forEach((c, i) => g.addColorStop(i / (cs.length - 1), c));
          fill = g;
        }
        shape(0, 0, 1, blur, 1, fill);
      } else if (s.tool === 'splatter') {
        // the specks sharp on `one`, then one light blur (powder has soft edges)
        ox.clearRect(X, Y, BW, BH);
        drawArt(ox, s, rm);
        tx.save();
        tx.filter = `blur(${Math.max(0.3, rm * 0.025)}px)`;
        put(tx, one);
        tx.restore();
      } else drawArt(tx, s, rm);
    } else if (s.tool === 'angled') {
      // an angled brush: one crisp edge (lower) and the rest melting upwards
      shape(s.down.x * rm * 0.25, s.down.y * rm * 0.25, 0.75, Math.max(0.3, rm * 0.2), 1, colour);
      shape(-s.down.x * rm * 0.3, -s.down.y * rm * 0.3, 1.1, Math.max(0.3, rm * 0.9), 0.55, colour);
    } else shape(0, 0, 1, blur, 1, colour);
    if (look.grain) {
      // the grain tiled ONCE on a layer-size canvas, then each stroke copies its own box (same pixels: the pattern
      // starts at 0,0 either way). A pattern fill per brow hair (~100 per style, ×12 style tiles) took 2.4 s on phones
      if (!grainCv) {
        grainCv = mk();
        const gx = grainCv.getContext('2d')!;
        gx.fillStyle = gx.createPattern(grainTile(), 'repeat')!;
        gx.fillRect(0, 0, LW, LH);
      }
      tx.save();
      tx.globalCompositeOperation = 'destination-out';
      tx.globalAlpha = look.grain;
      put(tx, grainCv);
      tx.restore();
    }
    if (s.skin && MASK[s.tool]) {
      tx.save();
      tx.globalCompositeOperation = 'destination-in';
      put(tx, maskOf(MASK[s.tool]!));
      tx.restore();
    }
    if (s.tool === 'remover') {
      for (const c of layers.values()) {
        const cx = c.getContext('2d')!;
        cx.save();
        cx.globalCompositeOperation = 'destination-out';
        cx.globalAlpha = s.alpha;
        put(cx, two);
        cx.restore();
      }
      continue;
    }
    if (s.tool === 'finger') {
      // what is under the finger, blurred, takes the place of what was there
      tmp ??= mk();
      const bx2 = tmp.getContext('2d')!;
      for (const c of layers.values()) {
        const k = inked.get(c);
        if (k && (X >= k.R || Y >= k.B || X + BW <= k.X || Y + BH <= k.Y)) continue;
        if (k) inked.set(c, { X: Math.min(k.X, X), Y: Math.min(k.Y, Y), R: Math.max(k.R, X + BW), B: Math.max(k.B, Y + BH) }); // (it spreads the paint)
        bx2.clearRect(X, Y, BW, BH);
        bx2.save();
        blurTo(bx2, c, Math.max(1, rm * 0.8));
        bx2.restore();
        bx2.save();
        bx2.globalCompositeOperation = 'destination-in';
        put(bx2, two);
        bx2.restore();
        const cx = c.getContext('2d')!;
        cx.save();
        cx.globalAlpha = s.alpha;
        cx.globalCompositeOperation = 'destination-out';
        put(cx, two);
        cx.globalCompositeOperation = 'source-over';
        put(cx, tmp);
        cx.restore();
      }
      continue;
    }
    const lc = layer(CHANNEL[s.tool] ?? 'base'), lx = lc.getContext('2d')!, k = inked.get(lc);
    inked.set(lc, { X: Math.min(k?.X ?? X, X), Y: Math.min(k?.Y ?? Y, Y), R: Math.max(k?.R ?? 0, X + BW), B: Math.max(k?.B ?? 0, Y + BH) });
    lx.save();
    lx.globalAlpha = clamp01(s.alpha);
    put(lx, two);
    lx.restore();
    yield;
  }
  if (!layers.size) return;

  // ── the pixel pass: every layer put on the skin the way its product works
  const n = bw * bh;
  // the pixels worked on: with a memo only the stroke's box (its maps are whole-canvas, read at an offset), else all
  const boxOnly = !!memo?.sameSize && sc === 1 && !!memo.ll && !!memo.low; // (the maps are made: the rest of the picture isn't needed)
  if (memo && !memo.d && !boxOnly) memo.d = ctx.getImageData(0, 0, W, H).data.slice();
  const cut = !!memo && sc === 1; // layer pixels = canvas pixels
  const rx = cut ? Math.max(0, Math.floor(x0) - 4) : 0, ry = cut ? Math.max(0, Math.floor(y0) - 4) : 0;
  const rw = cut ? Math.max(1, Math.min(bw, Math.ceil(x1) + 4) - rx) : bw, rh = cut ? Math.max(1, Math.min(bh, Math.ceil(y1) + 4) - ry) : bh;
  let id: ImageData;
  if (boxOnly) id = ctx.getImageData(rx, ry, rw, rh);
  else if (memo) {
    id = new ImageData(rw, rh);
    for (let j = 0; j < rh; j++) id.data.set(memo.d!.subarray(((ry + j) * bw + rx) * 4, ((ry + j) * bw + rx + rw) * 4), j * rw * 4);
  } else id = ctx.getImageData(bx, by, bw, bh);
  const d = id.data, full = memo?.d ?? d; // `full`: the whole picture, for the maps
  const read = (c: HTMLCanvasElement) => {
    if (memo && c.width === bw && c.height === bh) return c.getContext('2d')!.getImageData(rx, ry, rw, rh).data;
    const t = newCanvas(bw, bh);
    const x = t.getContext('2d', { willReadFrequently: true })!;
    x.imageSmoothingQuality = 'high';
    x.drawImage(c, 0, 0, bw, bh);
    const px = x.getImageData(0, 0, bw, bh).data;
    t.width = t.height = 0; // a dropped canvas keeps its pixels until GC: on phones that piled up per stroke
    return px;
  };
  const got: (readonly [Channel, Uint8ClampedArray])[] = [];
  for (const ch of ORDER)
    if (layers.has(ch)) {
      got.push([ch, read(layers.get(ch)!)] as const);
      yield;
    }
  if (memo) (memo.pool ??= []).push(...used);
  else {
    layers.forEach((c) => (c.width = c.height = 0));
    if (grainCv) grainCv.width = grainCv.height = 0;
  }
  // relief: each pixel's lightness against its surroundings (creases, pores, volume)
  const fresh = !memo?.ll;
  const ll = memo?.ll ?? new Float32Array(n), lb = memo?.lb ?? new Float32Array(n);
  if (fresh) {
    for (let i = 0; i < n; i++) ll[i] = lb[i] = (0.3 * full[i * 4] + 0.59 * full[i * 4 + 1] + 0.11 * full[i * 4 + 2]) / 255;
    boxBlur(lb, bw, bh, Math.max(1, Math.round(0.012 * fw)));
  }
  // volume: the face's big shapes (nose bridge and sides, cheekbones, eye sockets, chin) — the lightness at ~0.04 · fw
  // over the light falling on that area (~0.15 · fw). Products follow it, so they don't lie flat like paper
  const vm = memo?.vm ?? new Float32Array(n), vb = memo?.vb ?? new Float32Array(n);
  if (fresh) {
    for (let i = 0; i < n; i++) vm[i] = vb[i] = ll[i];
    boxBlur(vm, bw, bh, Math.max(1, Math.round(0.04 * fw)));
    yield;
    boxBlur(vb, bw, bh, Math.max(2, Math.round(0.15 * fw)));
    yield;
  }
  // the base needs the skin's low frequencies (it evens them and keeps the pores)
  let low: Float32Array[] | null = memo?.low ?? null;
  if (!low && (layers.has('base') || memo)) {
    low = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) low[c][i] = full[i * 4 + c] / 255;
    for (const a of low) {
      boxBlur(a, bw, bh, Math.max(1, Math.round(0.025 * fw)));
      yield;
    }
  }
  if (memo && fresh) Object.assign(memo, { ll, lb, vm, vb, low });
  yield;
  const skinL = lum(skinMean);
  const model = faceLight(ctx, fs, fw, memo?.dir);
  if (memo) memo.dir ??= model.dir;
  // the face model's light per pixel: kept in the memo
  if (memo && !memo.lit) Object.assign(memo, lightMap(model, bw, bh, bx, by));
  const litM = memo?.lit, specM = memo?.spec;
  const col = [0, 0, 0], C = [0, 0, 0], t3 = [0, 0, 0], lo3 = [0, 0, 0], ls = [1, 0];
  if (prep) {
    // only getting ready (`quickArt`): what each painted pixel needs, nothing drawn
    const at: number[] = [];
    for (let i = 0; i < n; i++) if (got.some(([, L]) => L[i * 4 + 3] > 1)) at.push(i);
    const m = at.length, num1 = () => new Float32Array(m);
    const st: ArtStage = { x: bx, y: by, w: bw, h: bh, at: Uint32Array.from(at), layers: got.map(([ch]) => [ch, new Uint8ClampedArray(m * 4)]), shade: num1(), vol: num1(), around: num1(), lit: num1(), spec: num1(), low: new Float32Array(low ? m * 3 : 0), skinL };
    at.forEach((i, t) => {
      got.forEach(([, L], k) => st.layers[k][1].set(L.subarray(i * 4, i * 4 + 4), t * 4));
      st.vol[t] = Math.max(0.6, Math.min(1.45, vm[i] / Math.max(0.03, vb[i])));
      st.shade[t] = (ll[i] / Math.max(0.03, lb[i])) * Math.pow(st.vol[t], 0.8);
      st.around[t] = vb[i];
      if (low) for (let c = 0; c < 3; c++) st.low[t * 3 + c] = low[c][i];
      model.at(bx + (i % bw) + 0.5, by + Math.floor(i / bw) + 0.5, ls);
      st.lit[t] = ls[0];
      st.spec[t] = ls[1];
    });
    prep.stage = st;
    return;
  }
  const rn = rw * rh;
  for (let t = 0; t < rn; t++) {
    if (t % 65536 === 65535) yield;
    const q = t * 4, i = memo ? (ry + Math.floor(t / rw)) * bw + rx + (t % rw) : t; // q: these pixels, i: the maps
    let cov = 0;
    for (let g = 0; g < got.length; g++) if (got[g][1][q + 3] > cov) cov = got[g][1][q + 3];
    if (cov <= 1) {
      if (memo) d[q + 3] = 0; // live preview: only the painted pixels go over the sharp photo
      continue;
    }
    if (memo) d[q + 3] = memo.sameSize ? 255 : Math.min(255, cov * 4);
    for (let c = 0; c < 3; c++) col[c] = d[q + c] / 255;
    const vol = Math.max(0.6, Math.min(1.45, vm[i] / Math.max(0.03, vb[i])));
    // fine relief (pores, creases) × the big shapes, for the pigments
    const shade = (ll[i] / Math.max(0.03, lb[i])) * Math.pow(vol, 0.8);
    // the face model under this pixel: how the light hits the product here, and its shine
    let lit: number, spec: number;
    if (litM) {
      lit = litM[i];
      spec = specM![i];
    } else {
      model.at(bx + (i % bw) + 0.5, by + Math.floor(i / bw) + 0.5, ls);
      lit = ls[0];
      spec = ls[1];
    }
    for (const [ch, Ld] of got) {
      const a = Ld[q + 3] / 255;
      if (a < 0.004) continue;
      // the base takes the light through its target lightness (below), never twice
      for (let c = 0; c < 3; c++) C[c] = clamp01((Ld[q + c] / 255) * light[c] * (ch === 'glow' || ch === 'base' || ch === 'gem' ? 1 : Math.pow(lit, 0.6)));
      if (ch === 'base') for (let c = 0; c < 3; c++) lo3[c] = low![c][i];
      productPixel(ch, col, C, a, shade, vol, lit, spec, vb[i], lo3, skinL, t3);
    }
    for (let c = 0; c < 3; c++) d[q + c] = clamp01(col[c]) * 255;
  }
  ctx.putImageData(id, bx + rx, by + ry);
}

/** The face model's light on a whole w × h picture: worked out every 4 px (it is smooth; per pixel it was most of the ~0.4 s the
 *  first stroke took to settle on a Galaxy S22) and read between them. */
function lightMap(model: { at(x: number, y: number, out: number[]): void }, w: number, h: number, bx: number, by: number) {
  const S = 4, gw = Math.ceil(w / S) + 2, gh = Math.ceil(h / S) + 2, G = new Float32Array(gw * gh * 2), ls = [1, 0];
  for (let j = 0; j < gh; j++)
    for (let i = 0; i < gw; i++) {
      model.at(bx + i * S + 0.5, by + j * S + 0.5, ls);
      G[(j * gw + i) * 2] = ls[0];
      G[(j * gw + i) * 2 + 1] = ls[1];
    }
  const lit = new Float32Array(w * h), spec = new Float32Array(w * h);
  for (let y = 0, o = 0; y < h; y++) {
    const j = Math.floor(y / S), v = (y % S) / S, r0 = j * gw * 2, r1 = r0 + gw * 2;
    for (let x = 0; x < w; x++, o++) {
      const i = (x >> 2) * 2, u = (x & 3) / S, a = r0 + i, b = r1 + i;
      const c00 = (1 - u) * (1 - v), c10 = u * (1 - v), c01 = (1 - u) * v, c11 = u * v;
      lit[o] = G[a] * c00 + G[a + 2] * c10 + G[b] * c01 + G[b + 2] * c11;
      spec[o] = G[a + 1] * c00 + G[a + 3] * c10 + G[b + 1] * c01 + G[b + 3] * c11;
    }
  }
  return { lit, spec };
}

/** One product on one pixel (`col`, in place). C: its colour in the photo's light; a: how much; the rest: the photo there
 *  (`shade` its fine relief, `vol` its volume, `around` its lightness at large, `low` its smooth colour) and the light on it. */
function productPixel(ch: Channel, col: number[], C: number[], a: number, shade: number, vol: number, lit: number, spec: number, around: number, low: number[], skinL: number, t3: number[]) {
  if (ch === 'base') {
    foundation(col, low, C, skinL, Math.min(1, a * 1.1), around * vol * Math.pow(lit, 0.7));
    for (let c = 0; c < 3; c++) col[c] += (1 - col[c]) * spec * a * 0.06; // a dewy base: a little shine on the high points
  } else if (ch === 'contour') {
    // a cool shadow: the skin a little darker, towards the product's tone (never lighter)
    const l = lum(col);
    const k = Math.max(0.55, Math.min(0.93, 0.55 + 0.4 * (lum(C) / Math.max(0.05, skinL))));
    for (let c = 0; c < 3; c++) t3[c] = col[c] + (C[c] - col[c]) * 0.55;
    setLum(t3, l * k, t3);
    // deeper in the hollows the face already makes, softer on the high points
    const kv = a * (0.8 + 0.4 * (1 - smoothstep(0.85, 1.15, vol)));
    for (let c = 0; c < 3; c++) col[c] += (t3[c] - col[c]) * Math.min(1, kv);
  } else if (ch === 'blush') {
    // translucent: the skin takes the colour, keeping (almost) its lightness
    const l = lum(col);
    for (let c = 0; c < 3; c++) t3[c] = col[c] + (C[c] - col[c]) * 0.75;
    setLum(t3, l * 0.97, t3);
    for (let c = 0; c < 3; c++) col[c] += (t3[c] - col[c]) * Math.min(1, a * 1.15);
  } else if (ch === 'glow') {
    // highlighter: light added like a screen, and a pearly sheen where the face is highest
    const sheen = Math.max(smoothstep(0.98, 1.2, shade) * (0.6 + 0.4 * smoothstep(0.98, 1.12, vol)), spec);
    for (let c = 0; c < 3; c++) {
      col[c] += (1 - col[c]) * C[c] * a * (0.3 + 0.35 * lit + 0.5 * spec); // shimmer: brightest where the light lands
      col[c] += (C[c] - col[c]) * a * 0.3 * sheen;
    }
  } else if (ch === 'shadow') {
    pigment(col, shade, C, Math.min(1, a * 0.95), 0.8);
  } else if (ch === 'paint') {
    // face paint / loose pigment: its own colour (no greying), the skin's relief still shows a little through it
    const k = Math.max(0.75, Math.min(1.25, 1 + (shade - 1) * 0.5)), aa = Math.min(1, a);
    for (let c = 0; c < 3; c++) col[c] += (clamp01(C[c] * k) - col[c]) * aa;
  } else if (ch === 'gem') {
    // rhinestones and sparkles sit on the skin: their own shading, lit like the photo
    for (let c = 0; c < 3; c++) col[c] += (C[c] - col[c]) * a;
  } else {
    browPixel(col, C, a, shade, around, t3);
  }
}

/** Brows: her hairs (darker than the skin round them, whose lightness is `around`) take the colour like a tinted gel, keeping
 *  their own light and texture; the skin between them gets the powder / pencil (with the skin's relief, `shade`). */
function browPixel(col: number[], C: number[], a: number, shade: number, around: number, t3: number[]) {
  const hair = 1 - smoothstep(0.62, 0.9, lum(col) / Math.max(0.05, around));
  pigment(col, shade, C, Math.min(1, a * 0.9) * (1 - hair * 0.6), 0.45);
  if (hair > 0.01) {
    const tl = clamp01(lum(C) * (0.55 + 0.45 * Math.min(1.6, shade)));
    setLum(C, tl, t3);
    for (let c = 0; c < 3; c++) col[c] += (t3[c] - col[c]) * Math.min(1, a * 1.3) * hair;
  }
}

/** How the photo's light falls on the face model: `at(x, y, out)` → [light on a product there, its shine]. */
function faceLight(ctx: CanvasRenderingContext2D, fs: ReturnType<typeof faceSpace>, fw: number, known?: number[]) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  // where the light comes from, in face space: the photo's two cheeks, forehead and chin compared
  const probe = (a: number, b: number) => {
    const q = fs.from(a, b), r = Math.max(2, Math.round(0.06 * fw));
    const x = Math.max(0, Math.min(W - 1, Math.round(q.x - r))), y = Math.max(0, Math.min(H - 1, Math.round(q.y - r)));
    const w = Math.max(1, Math.min(W - x, 2 * r)), h = Math.max(1, Math.min(H - y, 2 * r));
    const px = ctx.getImageData(x, y, w, h).data;
    let t = 0;
    for (let i = 0; i < px.length; i += 4) t += 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2];
    return t / (px.length / 4) / 255 + 1e-3;
  };
  const dir = known ?? [probe(0.55, 0.35), probe(-0.55, 0.35), probe(0, -0.3), probe(0, 0.9)];
  const [cr, cl, fh, ch] = dir;
  const lx = Math.max(-0.75, Math.min(0.75, ((cr - cl) / (cr + cl)) * 4));
  const ly = Math.max(-0.6, Math.min(0.6, ((ch - fh) / (ch + fh)) * 3 - 0.25)); // usually from a little above
  const lz = Math.sqrt(Math.max(0.1, 1 - lx * lx - ly * ly));
  const ln = Math.hypot(lx, ly, lz), Lx = lx / ln, Ly = ly / ln, Lz = lz / ln;
  const hn = Math.hypot(Lx, Ly, Lz + 1), Hx = Lx / hn, Hy = Ly / hn, Hz = (Lz + 1) / hn; // half vector (camera in front)
  const flat = 0.35 + 0.65 * Lz;
  const nrm = [0, 0, 1], q = { x: 0, y: 0 };
  return {
    dir,
    at(x: number, y: number, out: number[]) {
      q.x = x;
      q.y = y;
      const [a, b] = fs.to(q);
      faceNormal(a, b, nrm);
      out[0] = Math.max(0.65, Math.min(1.35, (0.35 + 0.65 * Math.max(0, nrm[0] * Lx + nrm[1] * Ly + nrm[2] * Lz)) / flat));
      out[1] = Math.pow(Math.max(0, nrm[0] * Hx + nrm[1] * Hy + nrm[2] * Hz), 60);
    },
  };
}

// ───────────────────────────── the brows while a slider moves ─────────────────────────────
// A brow style is ~100 tiny hairs, each blurred: 15–25 ms a frame on a Galaxy S22, and «Automático» has a touch of brows, so
// every slider of Retrato paid for it. A slider only changes how strong they are (and, up to 60 %, their shape): the hairs are
// drawn once per style and shape step, and a frame only mixes their pixels. The frame after the finger lifts is drawFaceArt's.

/** The pixels a brow style paints: where, how strongly at full strength, and what the photo is like there. */
interface BrowCover { x: number; y: number; w: number; h: number; at: Uint32Array; fill: Float32Array; hairs: Float32Array; shade: Float32Array; around: Float32Array; lit: Float32Array; moves: BrowMove[] }
const browCovers = new WeakMap<HTMLCanvasElement, Map<string, BrowCover | null>>();
const browColours = new WeakMap<HTMLCanvasElement, Map<string, string>>();
const browDirs = new WeakMap<HTMLCanvasElement, Map<string, number[]>>();
/** shape steps up to 60 % */
const BROW_STEPS = 10;
/** ms between two preparations while the finger moves (30–100 ms each on a phone, so at most ~1/6 of the time): in between, the
 *  nearest shape step already prepared */
const BROW_PAUSE = 150;
let browAt = 0, browCost = 0;
const timedCover = (...a: Parameters<typeof browCover>) => {
  const t = performance.now(), c = browCover(...a);
  browAt = performance.now();
  browCost = browAt - t;
  return c;
};
/** strength the hairs are drawn at to learn their cover */
const BROW_REF = 0.5;

function browCover(still: HTMLCanvasElement, f: Face, fr: FaceFrame, style: BrowStyle, k: number): BrowCover | null {
  const W = still.width, H = still.height, fw = fr.w, ctx = still.getContext('2d', { willReadFrequently: true })!;
  const S = BROW_STYLE[style] ?? BROW_STYLE.natural;
  const passes = browPasses(f, fr, style, '#000000', BROW_REF, k);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of passes)
    s.pts.forEach((q, i) => {
      const r = 2.5 * s.r[i];
      x0 = Math.min(x0, q.x - r), y0 = Math.min(y0, q.y - r), x1 = Math.max(x1, q.x + r), y1 = Math.max(y1, q.y + r);
    });
  const mg = 0.06 * fw; // as drawFaceArt: the relief blurs see past the paint
  const x = Math.max(0, Math.floor(x0 - mg)), y = Math.max(0, Math.floor(y0 - mg));
  const w = Math.min(W, Math.ceil(x1 + mg)) - x, h = Math.min(H, Math.ceil(y1 + mg)) - y;
  if (w < 4 || h < 4) return null;
  const soft = () => {
    const c = newCanvas(w, h);
    return c.getContext('2d', { willReadFrequently: true })!;
  };
  const one = soft(), two = soft(), grain = soft();
  grain.fillStyle = grain.createPattern(grainTile(), 'repeat')!;
  grain.fillRect(0, 0, w, h);
  const cover = (tool: FaceTool) => {
    const out = soft(), look = FACE_TOOL_LOOK[tool]!;
    for (const s of passes) {
      if (s.tool !== tool) continue;
      const pts = s.pts.map((q) => ({ x: q.x - x, y: q.y - y })), r = s.r.map((v) => Math.max(0.3, v));
      const rm = r.reduce((a, v) => a + v, 0) / Math.max(1, r.length), blur = Math.max(0.3, rm * look.blur * (s.soft ?? 1));
      let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
      pts.forEach((q, i) => ((a0 = Math.min(a0, q.x - r[i])), (b0 = Math.min(b0, q.y - r[i])), (a1 = Math.max(a1, q.x + r[i])), (b1 = Math.max(b1, q.y + r[i]))));
      const m = Math.max(blur, rm * 0.9) * 3 + rm * 0.5 + 2, X = Math.max(0, Math.floor(a0 - m)), Y = Math.max(0, Math.floor(b0 - m));
      const BW = Math.min(w, Math.ceil(a1 + m)) - X, BH = Math.min(h, Math.ceil(b1 + m)) - Y;
      if (BW <= 0 || BH <= 0) continue;
      one.clearRect(X, Y, BW, BH);
      two.clearRect(X, Y, BW, BH);
      one.fillStyle = '#000';
      fillVar(one, pts, r, 0, 0);
      two.save();
      two.filter = `blur(${blur}px)`;
      two.drawImage(one.canvas, X, Y, BW, BH, X, Y, BW, BH);
      two.restore();
      two.save();
      two.globalCompositeOperation = 'destination-out';
      two.globalAlpha = look.grain ?? 0;
      two.drawImage(grain.canvas, X, Y, BW, BH, X, Y, BW, BH);
      two.restore();
      out.globalAlpha = clamp01(s.alpha);
      out.drawImage(two.canvas, X, Y, BW, BH, X, Y, BW, BH);
    }
    const d = out.getImageData(0, 0, w, h).data;
    out.canvas.width = 0;
    return d;
  };
  const F = cover('browPomade'), P = cover('browPencil');
  for (const c of [one, two, grain]) c.canvas.width = 0;
  const n = w * h, at: number[] = [];
  for (let i = 0; i < n; i++) if (F[i * 4 + 3] > 1 || P[i * 4 + 3] > 1) at.push(i);
  // the photo's relief and volume there (as drawFaceArt)
  const d = ctx.getImageData(x, y, w, h).data, ll = new Float32Array(n);
  for (let i = 0; i < n; i++) ll[i] = (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) / 255;
  const blurred = (k2: number, min: number) => {
    const a = ll.slice();
    boxBlur(a, w, h, Math.max(min, Math.round(k2 * fw)));
    return a;
  };
  const lb = blurred(0.012, 1), vm = blurred(0.04, 1), vb = blurred(0.15, 2);
  // where the light comes from: the same for every shape step of this photo and face (4 read-backs of the canvas each time)
  let dirs = browDirs.get(still);
  if (!dirs) browDirs.set(still, (dirs = new Map()));
  const dk = `${f.points[0]},${f.points[1]},${f.points[60]}`;
  const model = faceLight(ctx, faceSpace(f), fw, dirs.get(dk)), ls = [1, 0], m = at.length;
  dirs.set(dk, model.dir);
  const c: BrowCover = { x, y, w, h, at: Uint32Array.from(at), fill: new Float32Array(m), hairs: new Float32Array(m), shade: new Float32Array(m), around: new Float32Array(m), lit: new Float32Array(m), moves: browMoves(W, H, f, fr, S, k) };
  at.forEach((i, t) => {
    const vol = Math.max(0.6, Math.min(1.45, vm[i] / Math.max(0.03, vb[i])));
    c.fill[t] = F[i * 4 + 3] / 255 / BROW_REF;
    // many faint hairs over each other: their logarithms add up, so any strength comes from one drawing
    c.hairs[t] = -Math.log(1 - Math.min(0.996, P[i * 4 + 3] / 255)) / BROW_REF;
    c.shade[t] = (ll[i] / Math.max(0.03, lb[i])) * Math.pow(vol, 0.8);
    c.around[t] = vb[i];
    model.at(x + (i % w) + 0.5, y + Math.floor(i / w) + 0.5, ls);
    c.lit[t] = Math.pow(ls[0], 0.6);
  });
  return c;
}

/** Painted products (a look's face art, «Maquillar a mano») ready to be mixed: only the pixels they cover. */
interface ArtStage {
  x: number; y: number; w: number; h: number;
  at: Uint32Array;
  layers: [Channel, Uint8ClampedArray][];
  shade: Float32Array; vol: Float32Array; around: Float32Array; lit: Float32Array; spec: Float32Array;
  /** smooth colour of the skin, 3 per pixel (empty without a base) */
  low: Float32Array;
  skinL: number;
}
const artStages = new WeakMap<HTMLCanvasElement, Map<string, ArtStage | null>>();
const strokeIds = new WeakMap<object, number>();
let strokeSeq = 0;
/** the strength a look's face art is prepared at */
const ART_REF = 0.6;

function mixStage(ctx: Pixels, S: ArtStage, scale: number, light: [number, number, number]) {
  const id = ctx.getImageData(S.x, S.y, S.w, S.h), d = id.data;
  // strokes over each other: 1 − (1 − a)^scale is what many faint ones make at another strength
  const cover = new Float32Array(256);
  for (let i = 0; i < 256; i++) cover[i] = scale === 1 ? i / 255 : 1 - Math.pow(1 - Math.min(0.996, i / 255), scale);
  const col = [0, 0, 0], C = [0, 0, 0], t3 = [0, 0, 0], lo = [0, 0, 0];
  for (let t = 0; t < S.at.length; t++) {
    const q = S.at[t] * 4, j = t * 4, lit = S.lit[t], tint = Math.pow(lit, 0.6);
    for (let c = 0; c < 3; c++) col[c] = d[q + c] / 255;
    for (const [ch, L] of S.layers) {
      const a = cover[L[j + 3]];
      if (a < 0.004) continue;
      const own = ch === 'glow' || ch === 'base' || ch === 'gem' ? 1 : tint;
      for (let c = 0; c < 3; c++) C[c] = clamp01((L[j + c] / 255) * light[c] * own);
      if (ch === 'base') for (let c = 0; c < 3; c++) lo[c] = S.low[t * 3 + c];
      productPixel(ch, col, C, a, S.shade[t], S.vol[t], lit, S.spec[t], S.around[t], lo, S.skinL, t3);
    }
    for (let c = 0; c < 3; c++) d[q + c] = clamp01(col[c]) * 255;
  }
  ctx.putImageData(id, S.x, S.y);
}

/**
 * drawFaceArt for a frame of a moving slider: the brows, a look's face art and the hand-painted strokes, each prepared once on
 * `still` (the photo `ctx` comes from, same size) and only mixed here. false = not possible, drawFaceArt.
 */
export function quickArt(ctx: Pixels, f: Face, p: MakeupParams, light: [number, number, number], skinMean: ArrayLike<number>, hint: SkinHint | null, still: HTMLCanvasElement): boolean {
  if (!quickBrows(ctx, f, p, light, still)) return false;
  let all = artStages.get(still);
  if (!all) artStages.set(still, (all = new Map()));
  const run = (key: string, q: MakeupParams, scale: number) => {
    const k = `${f.points[0]},${f.points[1]},${f.points[60]}|${light}|${!!hint}|${key}`;
    if (!all.has(k)) {
      if (all.size > 5) all.clear();
      const prep: { stage?: ArtStage } = {};
      const g = drawFaceArtSteps(still.getContext('2d', { willReadFrequently: true })!, f, q, light, skinMean, hint, undefined, prep);
      while (!g.next().done);
      all.set(k, prep.stage ?? null);
    }
    const st = all.get(k);
    if (st) mixStage(ctx, st, scale, light);
  };
  const art = num(p.art), hand = num(p.faceArt ?? 1), strokes = p.faceArtStrokes;
  if (art > 0 && p.artStyle) run(`look ${p.artStyle}`, { art: ART_REF, artStyle: p.artStyle, faceArt: 0 }, art / ART_REF);
  if (hand > 0 && strokes?.length) {
    let id = strokeIds.get(strokes);
    if (!id) strokeIds.set(strokes, (id = ++strokeSeq));
    run(`hand ${id} ${strokes.length}`, { faceArt: 1, faceArtStrokes: strokes }, hand);
  }
  return true;
}

/** Channel numbers of the native art shader (RetouchView.java ART). */
const CH_ID: Record<Channel, number> = { base: 0, contour: 1, blush: 2, glow: 3, shadow: 4, paint: 5, gem: 6, brow: 7 };
const denseArts = new WeakMap<ArtStage, { aux1: Float32Array; aux2: Float32Array; layers: { ch: number; px: Uint8Array }[] }>();
export interface ArtLayer { key: object; x: number; y: number; w: number; h: number; skinL: number; scale: number; dense: () => { aux1: Float32Array; aux2: Float32Array; layers: { ch: number; px: Uint8Array }[] } }
/**
 * A look's face art and the hand-painted strokes of a slider frame for the native picture (step 2b): each prepared stage
 * (as quickArt makes them) at its strength, as dense box textures, mixed there with productPixel's maths.
 */
export function artLayers(f: Face, p: MakeupParams, light: [number, number, number], skinMean: ArrayLike<number>, hint: SkinHint | null, still: HTMLCanvasElement): ArtLayer[] {
  let all = artStages.get(still);
  if (!all) artStages.set(still, (all = new Map()));
  const out: ArtLayer[] = [];
  const run = (key: string, q: MakeupParams, scale: number) => {
    const k = `${f.points[0]},${f.points[1]},${f.points[60]}|${light}|${!!hint}|${key}`;
    if (!all.has(k)) {
      if (all.size > 5) all.clear();
      const prep: { stage?: ArtStage } = {};
      const g = drawFaceArtSteps(still.getContext('2d', { willReadFrequently: true })!, f, q, light, skinMean, hint, undefined, prep);
      while (!g.next().done);
      all.set(k, prep.stage ?? null);
    }
    const S = all.get(k);
    if (!S) return;
    out.push({
      key: S, x: S.x, y: S.y, w: S.w, h: S.h, skinL: S.skinL, scale,
      dense: () => {
        let d = denseArts.get(S);
        if (!d) {
          const n = S.w * S.h, aux1 = new Float32Array(n * 4), aux2 = new Float32Array(n * 4);
          const layers = S.layers.map(([ch]) => ({ ch: CH_ID[ch], px: new Uint8Array(n * 4) }));
          for (let t = 0; t < S.at.length; t++) {
            const i = S.at[t];
            (aux1[i * 4] = S.shade[t]), (aux1[i * 4 + 1] = S.vol[t]), (aux1[i * 4 + 2] = S.around[t]), (aux1[i * 4 + 3] = S.lit[t]);
            aux2[i * 4] = S.spec[t];
            if (S.low.length) for (let c = 0; c < 3; c++) aux2[i * 4 + 1 + c] = S.low[t * 3 + c];
            S.layers.forEach(([, L], g) => layers[g].px.set(L.subarray(t * 4, t * 4 + 4), i * 4));
          }
          denseArts.set(S, (d = { aux1, aux2, layers }));
        }
        return d;
      },
    });
  };
  const art = num(p.art), hand = num(p.faceArt ?? 1), strokes = p.faceArtStrokes;
  if (art > 0 && p.artStyle) run(`look ${p.artStyle}`, { art: ART_REF, artStyle: p.artStyle, faceArt: 0 }, art / ART_REF);
  if (hand > 0 && strokes?.length) {
    let id = strokeIds.get(strokes);
    if (!id) strokeIds.set(strokes, (id = ++strokeSeq));
    run(`hand ${id} ${strokes.length}`, { faceArt: 1, faceArtStrokes: strokes }, hand);
  }
  return out;
}

/**
 * While nobody touches: the next shape step of a shaped brow style made ready for the intensity slider (`f` at `still`'s size), the
 * nearest to the strength in use first. True = there are more.
 */
export function prepareBrows(still: HTMLCanvasElement, f: Face, p: MakeupParams): boolean {
  const amt = num(p.browMakeup), style = p.browStyle ?? 'natural';
  if (amt <= 0 || !shapedStyle(BROW_STYLE[style] ?? BROW_STYLE.natural)) return false;
  let covers = browCovers.get(still);
  if (!covers) browCovers.set(still, (covers = new Map()));
  const k = Math.min(1, amt / 0.6) * BROW_STEPS, left: number[] = [];
  for (let i = 1; i <= BROW_STEPS; i++) if (!covers.has(browKey(f, style, i / BROW_STEPS))) left.push(i);
  if (!left.length) return false;
  const i = left.reduce((a, b) => (Math.abs(b - k) < Math.abs(a - k) ? b : a));
  if (covers.size > 3 * BROW_STEPS) covers.clear();
  covers.set(browKey(f, style, i / BROW_STEPS), timedCover(still, f, faceFrame(f), style, i / BROW_STEPS));
  return left.length > 1;
}
const browKey = (f: Face, style: BrowStyle, k: number) => `${f.points[0]},${f.points[1]},${f.points[60]}|${style}|${k}`;

/** Which prepared brow covers this frame uses (the style's shape step, and the touch of «Cejas»), at what strength, in what colour. */
function pickBrows(f: Face, p: MakeupParams, light: [number, number, number], still: HTMLCanvasElement) {
  const fr = faceFrame(f), bm = num(p.browMakeup), def = num(p.brows), id0 = `${f.points[0]},${f.points[1]},${f.points[60]}`;
  let covers = browCovers.get(still), colours = browColours.get(still);
  if (!covers) browCovers.set(still, (covers = new Map()));
  if (!colours) browColours.set(still, (colours = new Map()));
  const toneK = bm > 0 ? Math.max(-1, Math.min(1, Number(p.browTone) || 0)) : 0;
  let hex = bm > 0 ? p.browColor : undefined;
  if (!hex) {
    const ck = `${id0}|${toneK}|${light}`;
    hex = colours.get(ck);
    if (!hex) colours.set(ck, (hex = browColourOf(still.getContext('2d', { willReadFrequently: true })!, f, light, toneK)));
  }
  const C0 = rgbOf(hex, '#4a3020').map((v, c) => v * light[c]);
  const layers: { cv: BrowCover; amt: number }[] = [];
  for (const [style, amt] of [[p.browStyle ?? 'natural', bm], ['natural', def * 0.8]] as [BrowStyle, number][]) {
    if (amt <= 0) continue;
    const k = shapedStyle(BROW_STYLE[style] ?? BROW_STYLE.natural) ? Math.ceil(Math.min(1, amt / 0.6) * BROW_STEPS) / BROW_STEPS : 1;
    const name = (q: number) => browKey(f, style, q);
    let ck = name(k);
    if (!covers.has(ck)) {
      let near = 0;
      if (performance.now() - browAt < Math.max(BROW_PAUSE, browCost * 5)) for (let i = 1; i <= BROW_STEPS; i++) if (covers.has(name(i / BROW_STEPS)) && Math.abs(i / BROW_STEPS - k) < Math.abs(near - k)) near = i / BROW_STEPS;
      if (near) ck = name(near);
      else {
        if (covers.size > 3 * BROW_STEPS) covers.clear();
        covers.set(ck, timedCover(still, f, fr, style, k));
      }
    }
    const cv = covers.get(ck);
    if (cv) layers.push({ cv, amt });
  }
  return { layers, C0 };
}

/** A brow cover as dense textures over its box (for the native picture): fill, hairs, shade, around + lit. Made once per cover. */
const denseBrows = new WeakMap<BrowCover, { cov: Float32Array; lit: Float32Array }>();
function denseBrow(cv: BrowCover) {
  let d = denseBrows.get(cv);
  if (!d) {
    const n = cv.w * cv.h, cov = new Float32Array(n * 4), lit = new Float32Array(n);
    for (let t = 0; t < cv.at.length; t++) {
      const i = cv.at[t];
      (cov[i * 4] = cv.fill[t]), (cov[i * 4 + 1] = cv.hairs[t]), (cov[i * 4 + 2] = cv.shade[t]), (cov[i * 4 + 3] = cv.around[t]), (lit[i] = cv.lit[t]);
    }
    denseBrows.set(cv, (d = { cov, lit }));
  }
  return d;
}
export interface BrowLayer { key: object; x: number; y: number; w: number; h: number; amt: number; C: number[]; dense: () => { cov: Float32Array; lit: Float32Array }; moves: BrowMove[] }
/**
 * The brows of a slider frame for the native picture (nativeRetouch.ts, step 2): the prepared covers, mixed there with
 * browPixel's maths. `f` at `still`'s size. (Shaped styles' hair moves are not drawn natively yet.)
 */
export function browLayers(f: Face, p: MakeupParams, light: [number, number, number], still: HTMLCanvasElement): BrowLayer[] {
  if (num(p.browMakeup) <= 0 && num(p.brows) <= 0) return [];
  const { layers, C0 } = pickBrows(f, p, light, still);
  return layers.map(({ cv, amt }) => ({ key: cv, x: cv.x, y: cv.y, w: cv.w, h: cv.h, amt, C: C0, dense: () => denseBrow(cv), moves: cv.moves }));
}

/** Every brow cover prepared so far for this face (all shape steps), to send to the native picture ahead of a drag. */
export function preparedBrowLayers(f: Face, still: HTMLCanvasElement): BrowLayer[] {
  const covers = browCovers.get(still), id0 = `${f.points[0]},${f.points[1]},${f.points[60]}|`, out: BrowLayer[] = [];
  covers?.forEach((cv, k) => cv && k.startsWith(id0) && out.push({ key: cv, x: cv.x, y: cv.y, w: cv.w, h: cv.h, amt: 0, C: [0, 0, 0], dense: () => denseBrow(cv), moves: cv.moves }));
  return out;
}

/** The brow styles on `ctx`, from their prepared cover. */
function quickBrows(ctx: Pixels, f: Face, p: MakeupParams, light: [number, number, number], still: HTMLCanvasElement): boolean {
  if (still.width !== ctx.canvas.width || still.height !== ctx.canvas.height) return false;
  const { layers, C0 } = pickBrows(f, p, light, still);
  const C = [0, 0, 0], col = [0, 0, 0], t3 = [0, 0, 0];
  for (const { cv, amt } of layers) {
    for (const m of cv.moves) moveBrow(ctx, m);
    const id = ctx.getImageData(cv.x, cv.y, cv.w, cv.h), d = id.data;
    for (let t = 0; t < cv.at.length; t++) {
      const a = 1 - (1 - Math.min(1, cv.fill[t] * amt)) * Math.exp(-cv.hairs[t] * amt);
      if (a < 0.004) continue;
      const q = cv.at[t] * 4;
      for (let c = 0; c < 3; c++) (col[c] = d[q + c] / 255), (C[c] = clamp01(C0[c] * cv.lit[t]));
      browPixel(col, C, a, cv.shade[t], cv.around[t], t3);
      for (let c = 0; c < 3; c++) d[q + c] = clamp01(col[c]) * 255;
    }
    ctx.putImageData(id, cv.x, cv.y);
  }
  return true;
}

// ───────────────────────────── the face's shape (light on the painted products) ─────────────────────────────
// No depth comes with the landmarks, so a smooth average face in face space (a = −1…1 across, b = 0 between the eyes
// … 1 at the chin): a rounded head, the nose ridge rising to its tip, cheekbones, eye sockets, lips and chin. Its
// normals light the products like the photo is lit, so a stroke across the nose bends over it instead of lying flat.
const g2 = (x: number, y: number, sx: number, sy: number) => Math.exp(-(x * x) / (sx * sx) - (y * y) / (sy * sy));
function faceDepth(a: number, b: number) {
  const A = Math.abs(a);
  let z = 0.55 * Math.sqrt(Math.max(0, 1 - 0.85 * a * a)) - 0.12 * Math.max(0, b - 0.75) ** 2; // head, jaw falling away
  const ridge = smoothstep(-0.05, 0.45, b) * (1 - smoothstep(0.45, 0.56, b));
  // nose: narrow bridge, wider tip — only between the eyes and the tip (the narrow ridge used to run the whole
  // midline, forehead to chin, and a side light split the painted face in two along it)
  const onNose = smoothstep(-0.2, 0.0, b) * (1 - smoothstep(0.5, 0.62, b));
  z += (0.06 + 0.16 * ridge) * onNose * g2(a, 0, 0.1 + 0.08 * ridge, 1);
  z += 0.05 * g2(a, b - 0.47, 0.12, 0.05); // the tip's ball
  z += 0.06 * g2(A - 0.55, b - 0.3, 0.18, 0.12); // cheekbones
  z -= 0.07 * g2(A - 0.34, b - 0.02, 0.13, 0.09); // eye sockets
  z += 0.04 * g2(a, b - 0.72, 0.22, 0.06); // lips
  z += 0.05 * g2(a, b - 0.94, 0.18, 0.07); // chin
  z += 0.03 * g2(a, b + 0.35, 0.5, 0.15); // brow bone / forehead
  return z;
}
/** The face's normal at (a, b), in face widths (a unit = half a width, b unit ≈ 0.8 widths), z towards the camera. */
function faceNormal(a: number, b: number, out: number[]) {
  const e = 0.02;
  const dx = ((faceDepth(a + e, b) - faceDepth(a - e, b)) / (2 * e)) * 2; // per face width
  const dy = (faceDepth(a, b + e) - faceDepth(a, b - e)) / (2 * e) / 0.8;
  const l = Math.hypot(dx, dy, 1);
  out[0] = -dx / l;
  out[1] = -dy / l;
  out[2] = 1 / l;
  return out;
}

/** A colour's hex (#rrggbb) from 0…1 rgb. */
export const hexOf = (c: ArrayLike<number>) =>
  '#' + [0, 1, 2].map((k) => Math.round(clamp01(c[k]) * 255).toString(16).padStart(2, '0')).join('');

/** A hex colour `k` lighter (k > 0) or darker (k < 0), 0 … 1. */
export function tone(hex: string, k: number) {
  const c = rgbOf(hex, '#c8a08a');
  return hexOf(c.map((v) => (k > 0 ? v + (1 - v) * k : v * (1 + k))));
}

// ───────────────────────────── where each product goes (guides, tutorial, «Hazlo por mí») ─────────────────────────────

export type Zone = 'base' | 'under' | 'contour' | 'glow' | 'cheeks' | 'lid' | 'crease' | 'liner' | 'wing' | 'brows' | 'lipLine' | 'lips' | 'blend';

/** Where a zone is on this face: polylines in the face's pixels (both sides). */
export function zonePaths(f: Face, z: Zone): Vec[][] {
  const fr = faceFrame(f);
  const P = (i: number) => pt(f, i);
  const D = (k: number): Vec => ({ x: fr.down.x * fr.h * k, y: fr.down.y * fr.h * k });
  const add = (...v: Vec[]) => v.reduce((a, b) => ({ x: a.x + b.x, y: a.y + b.y }), { x: 0, y: 0 });
  const sides = [
    { eyeO: 33, eyeI: 133, eyeB: 145, cheek: LM.rightCheekSide, mouth: LM.mouthRight, wing: LM.rightWing, temple: 54, browO: 70, jaw: SLIM_RIGHT, out: -1 },
    { eyeO: 263, eyeI: 362, eyeB: 374, cheek: LM.leftCheekSide, mouth: LM.mouthLeft, wing: LM.leftWing, temple: 284, browO: 300, jaw: SLIM_LEFT, out: 1 },
  ];
  const R = (k: number, s: number): Vec => ({ x: fr.right.x * fr.w * k * s, y: fr.right.y * fr.w * k * s });
  const eyes: EyeGeo[] = [eyeGeo(f, 'right', fr), eyeGeo(f, 'left', fr)];
  const eyeLine = (g: EyeGeo, u0: number, u1: number, y: (u: number) => number, steps = 10) =>
    Array.from({ length: steps + 1 }, (_, k) => {
      const u = u0 + ((u1 - u0) * k) / steps;
      return eyePoint(g, u, y(u));
    });
  // the side of the face a point is on decides `out` (which way is outwards)
  const outOf = (s: (typeof sides)[number]) => {
    const c = P(s.cheek), m = P(LM.betweenEyes);
    const dx = c.x - m.x, dy = c.y - m.y, l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  };
  switch (z) {
    case 'base': {
      const out: Vec[][] = [
        [lerp(P(70), P(10), 0.45), lerp(P(LM.betweenEyes), P(10), 0.55), lerp(P(300), P(10), 0.45)],
        [P(LM.betweenEyes), lerp(P(LM.betweenEyes), P(LM.noseTip), 0.85)],
        [lerp(P(LM.mouthRight), P(LM.chin), 0.55), lerp(P(17), P(LM.chin), 0.45), lerp(P(LM.mouthLeft), P(LM.chin), 0.55)],
      ];
      for (const s of sides) {
        out.push([add(lerp(P(s.wing), P(s.cheek), 0.15), D(-0.05)), add(lerp(P(s.wing), P(s.cheek), 0.72), D(-0.05))]);
        out.push([lerp(P(s.mouth), P(s.cheek), 0.18), lerp(P(s.mouth), P(s.cheek), 0.68)]);
      }
      return out;
    }
    case 'under':
      return sides.map((s) => {
        const a = add(lerp(P(s.eyeI), P(s.eyeB), 0.35), D(0.02)), b = add(lerp(P(s.eyeO), P(s.eyeB), 0.35), D(0.02));
        const tip = add(lerp(P(s.eyeB), P(s.eyeI), 0.25), D(0.12));
        return [a, b, tip, a];
      });
    case 'contour': {
      const out: Vec[][] = [];
      for (const s of sides) {
        const o = outOf(s);
        const a = add(P(s.cheek), { x: -o.x * 0.03 * fr.w, y: -o.y * 0.03 * fr.w }, D(0.1));
        out.push([a, add(lerp(a, P(s.mouth), 0.42), D(-0.035))]);
        out.push([P(s.temple), add(lerp(P(s.temple), P(s.browO), 0.55), { x: o.x * 0.02 * fr.w, y: o.y * 0.02 * fr.w })]);
        out.push(s.jaw.map((i) => add(P(i), { x: -o.x * 0.025 * fr.w, y: -o.y * 0.025 * fr.w })));
        out.push([lerp(P(LM.betweenEyes), P(s.eyeI), 0.35), add(lerp(P(s.wing), P(LM.noseTip), 0.3), D(-0.03))]);
      }
      return out;
    }
    case 'glow': {
      const out: Vec[][] = [[add(P(LM.betweenEyes), D(0.02)), lerp(P(LM.betweenEyes), P(LM.noseTip), 0.72)], [add(P(0), D(-0.022), R(0.025, -1)), add(P(0), D(-0.022), R(0.025, 1))]];
      for (const [k, s] of sides.entries()) {
        out.push([add(lerp(P(s.cheek), P(s.eyeO), 0.3), D(0.03)), add(lerp(P(s.eyeO), P(s.eyeB), 0.55), D(0.075))]);
        out.push(eyeLine(eyes[k], 0.55, 0.98, () => 0.34, 4));
      }
      return out;
    }
    case 'cheeks':
      return sides.map((s) => {
        const o = outOf(s);
        const eye = lerp(P(s.eyeO), P(s.eyeI), 0.5);
        const c = add(lerp(eye, P(s.mouth), 0.5), { x: o.x * 0.05 * fr.w, y: o.y * 0.05 * fr.w });
        const r = 0.06 * fr.w;
        const ring = Array.from({ length: 13 }, (_, k) => {
          const t = (k / 12) * Math.PI * 2;
          return add(c, { x: Math.cos(t) * r, y: Math.sin(t) * r * 0.8 });
        });
        return [...ring, add(c, { x: o.x * 0.1 * fr.w, y: o.y * 0.1 * fr.w }, D(-0.07))];
      });
    case 'blend':
      return [...zonePaths(f, 'cheeks'), ...zonePaths(f, 'contour').filter((_, i) => i % 4 === 0)];
    case 'lid':
      return eyes.map((g) => eyeLine(g, 0.02, 1, (u) => tUp(u) + 0.07));
    case 'crease':
      return eyes.map((g) => eyeLine(g, 0.15, 1.08, (u) => tUp(u) + 0.24 - 0.06 * u));
    case 'liner':
      return eyes.map((g) => eyeLine(g, 0.08, 1, (u) => tUp(u) + 0.012));
    case 'wing':
      return eyes.map((g) => [eyePoint(g, 0.9, tUp(0.9) + 0.012), eyePoint(g, 1.12, 0.1), eyePoint(g, 1.26, 0.2)]);
    case 'brows':
      return (['right', 'left'] as const).map((side) => browLine(f, side, 8).c);
    case 'lipLine': {
      const o = LIPS_OUTER.map((i) => P(i));
      return [[...o.slice(0, 11)], [...o.slice(10), o[0]]];
    }
    case 'lips': {
      const o = LIPS_OUTER.map((i) => P(i)), inn = LIPS_INNER.map((i) => P(i));
      const upper = o.slice(1, 10).map((q, k) => lerp(q, inn[k + 1], 0.45));
      const lower = [...o.slice(11), o[0]].slice(0, 9).map((q, k) => lerp(q, inn[11 + k] ?? inn[0], 0.45));
      return [upper, lower];
    }
  }
}

/** upper lid (lash line), inner → outer corner */
const UPPER_LID = { right: [133, 173, 157, 158, 159, 160, 161, 246, 33], left: [362, 398, 384, 385, 386, 387, 388, 466, 263] } as const;
/** The lid's whole area: from the lash line up to just under the brow, inner → outer, then back along the brow. */
export function lidArea(f: Face, side: 'right' | 'left'): Vec[] {
  const lid = UPPER_LID[side].map((i) => pt(f, i));
  const brow = resample(BROW_EDGES[side].lo.map((i) => pt(f, i)), lid.length);
  // right up to the brow's underside (Rafa 26 Dec: the whole skin under the brow), a touch into its lower hairs
  const top = brow.map((q, k) => lerp(q, lid[k], -0.04));
  return [...lid, ...top.reverse()];
}
/** The middle of the lid's area, inner → outer (where the demo brush goes). */
export function lidMiddle(f: Face, side: 'right' | 'left'): Vec[] {
  const lid = UPPER_LID[side].map((i) => pt(f, i));
  const brow = resample(BROW_EDGES[side].lo.map((i) => pt(f, i)), lid.length);
  return lid.map((q, k) => lerp(q, brow[k], 0.45)).slice(1, -1);
}

/** Zones drawn as a line of a fixed width (face widths), not as an area: never the brush's size (Rafa 26 Dec). */
export const ZONE_LINE_W: Partial<Record<Zone, number>> = { contour: 0.05, glow: 0.04, liner: 0.014, wing: 0.014, lipLine: 0.012, blend: 0.06 };

/**
 * Where a zone is on this face as AREAS (closed polygons, picture px; holes by even-odd), for the studio's guides: the
 * whole lid, the whole brows, the lips, the face without eyes and mouth. Null for the zones that are lines
 * (`ZONE_LINE_W`, drawn from `zonePaths`).
 */
export function zoneAreas(f: Face, z: Zone): Vec[][] | null {
  const fr = faceFrame(f);
  const P = (i: number) => pt(f, i);
  const grow = (poly: Vec[], k: number) => {
    const c = poly.reduce((a, q) => ({ x: a.x + q.x / poly.length, y: a.y + q.y / poly.length }), { x: 0, y: 0 });
    return poly.map((q) => lerp(c, q, k));
  };
  switch (z) {
    case 'lid':
    case 'crease':
      // everything between the lashes and the underside of the brow, the eye left out (Rafa 26 Dec)
      return (['right', 'left'] as const).map((side) => lidArea(f, side));
    case 'brows':
      return (['right', 'left'] as const).map((side) => grow([...BROW_EDGES[side].up.map((i) => P(i)), ...[...BROW_EDGES[side].lo].reverse().map((i) => P(i))], 1.12));
    case 'lips':
      return [LIPS_OUTER.map((i) => P(i))];
    case 'base':
    case 'cheeks':
    case 'under': {
      if (z !== 'base') return zonePaths(f, z).map((q) => (z === 'cheeks' ? q.slice(0, -1) : q));
      // the face, the eyes and the mouth left out
      return [FACE_OVAL.map((i) => P(i)), grow(RIGHT_EYE.map((i) => P(i)), 1.35), grow(LEFT_EYE.map((i) => P(i)), 1.35), grow(LIPS_OUTER.map((i) => P(i)), 1.08)];
    }
    default:
      return null;
  }
}

// ───────────────────────────── face art in looks (paint, splatter, gems) ─────────────────────────────

type ArtTool = 'paint' | 'splatter' | 'gems';
/** One piece of a look's face art: a tool, its colour(s) and where it goes on HER face (polylines in the face's
 *  pixels, both sides). The same strokes are drawn by the look and painted by the tutorial's «Hazlo por mí». */
interface ArtPart {
  tool: ArtTool;
  c: string;
  /** brush width in face widths */
  w: number;
  o: number;
  /** thin at both ends, full in the middle (a painted band / wing) */
  taper?: boolean;
  /** not kept to the skin (pigment over the lip line, stones in the hair) */
  free?: boolean;
  /** the tutorial's zone guide and its coach text */
  zone: Zone;
  title: string;
  text: string;
  paths: (f: Face) => Vec[][];
}
const eyesOf = (f: Face) => {
  const fr = faceFrame(f);
  return [eyeGeo(f, 'right', fr), eyeGeo(f, 'left', fr)];
};
/** along each eye (u: 0 inner corner … 1 outer corner, beyond = past it; y: eye widths up from the eye's centre line) */
const eyeArt = (u0: number, u1: number, y: (u: number) => number, steps = 14) => (f: Face) =>
  eyesOf(f).map((g) => Array.from({ length: steps + 1 }, (_, k) => {
    const u = u0 + ((u1 - u0) * k) / steps;
    return eyePoint(g, u, y(u));
  }));
/** points round each eye: [u, y] or [u, y, 1] = y above the upper lid there (worked out when drawn: makeup.ts may not
 *  be loaded yet when this module is) */
const eyeDots = (pts: ([number, number] | [number, number, 1])[]) => (f: Face) => eyesOf(f).map((g) => pts.map(([u, y, lid]) => eyePoint(g, u, lid ? tUp(u) + y : y)));
/** single spots round each eye (each its own stroke: one stone / one puff each) */
const eyeSpots = (pts: [number, number][]) => (f: Face) => eyesOf(f).flatMap((g) => pts.map(([u, y]) => [eyePoint(g, u, y)]));
/** the hairline (the top of the face's outline, raised past the forehead) */
const hairline = (k: number) => (f: Face) => {
  const fr = faceFrame(f), xy = foreheadOval(f, k);
  const e = lerp(pt(f, LM.rightEyeOuter), pt(f, LM.leftEyeOuter), 0.5);
  const out: Vec[] = [];
  for (let i = 0; i < xy.length; i += 2) {
    const q = { x: xy[i], y: xy[i + 1] };
    if ((q.x - e.x) * fr.down.x + (q.y - e.y) * fr.down.y < -0.12 * fr.h) out.push(q);
  }
  // the outline runs round the face: start the arc where it jumps
  let cut = 0, gap = 0;
  for (let i = 0; i < out.length; i++) {
    const a = out[i], b = out[(i + 1) % out.length], d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > gap) (gap = d), (cut = i + 1);
  }
  return [[...out.slice(cut), ...out.slice(0, cut)]];
};
const zoneArt = (z: Zone, pick?: (i: number) => boolean) => (f: Face) => zonePaths(f, z).filter((_, i) => !pick || pick(i));
const RAINBOW = '#ff2d95,#ff9f1c,#ffe600,#2ee86b,#1fb6ff,#8a5cff';
const NEON = '#ff2d95,#ffe600,#1fb6ff,#2ee86b,#ff9f1c,#ffffff';
const PAINT_TIP = 'Pinta despacio: la pintura cubre del todo.';
const GEM_TIP = 'Un toque por piedra: van saliendo una junto a otra.';

/** The face art looks can carry (`artStyle`), each in application order. */
export const ART_STYLES: Record<string, ArtPart[]> = {
  rainbowWing: [{
    tool: 'paint', c: RAINBOW, w: 0.04, o: 1, taper: true, zone: 'crease', title: 'Arcoíris neón',
    text: 'Pintura en degradado: una banda del lagrimal hacia la sien, por encima del pliegue.', paths: eyeArt(0, 1.32, (u) => tUp(u) + 0.11 + 0.12 * u),
  }],
  graphicWing: [{
    tool: 'paint', c: '#111111', w: 0.009, o: 1, taper: true, zone: 'crease', title: 'Línea flotante',
    text: 'Pintura negra: una línea fina por la cuenca, del centro hacia fuera, que sube hasta el rabillo.', paths: eyeArt(0.18, 1.3, (u) => tUp(u) + 0.27 - 0.03 * u),
  }],
  catWing: [{
    tool: 'paint', c: '#111111', w: 0.013, o: 1, taper: true, zone: 'wing', title: 'Rabillo largo',
    text: 'Pintura negra: alarga el rabillo hacia el final de la ceja, afilado en la punta.', paths: eyeDots([[0.72, 0.015, 1], [0.95, 0.07], [1.15, 0.15], [1.38, 0.26]]),
  }],
  doubleNeon: [
    {
      tool: 'paint', c: '#00e5ff', w: 0.009, o: 1, taper: true, zone: 'wing', title: 'Rabillo turquesa',
      text: 'Pintura turquesa: un rabillo por encima del delineado, de la mitad del ojo hacia la sien.', paths: eyeArt(0.55, 1.32, (u) => tUp(u) + 0.07 + 0.1 * Math.max(0, u - 0.8)),
    },
    {
      tool: 'paint', c: '#ff2bd6', w: 0.008, o: 1, taper: true, zone: 'liner', title: 'Rabillo fucsia abajo',
      text: 'Pintura fucsia: sigue las pestañas de abajo desde la mitad y sácala hacia fuera.', paths: eyeArt(0.5, 1.22, (u) => (u <= 1 ? tLo(u) - 0.02 : 0.05 * (u - 1))),
    },
  ],
  innerBlue: [
    {
      tool: 'paint', c: '#1f6bff,#7fd4ff', w: 0.011, o: 1, taper: true, zone: 'liner', title: 'Lagrimal gráfico',
      text: 'Pintura azul: un pico en el lagrimal, apuntando hacia la nariz.', paths: eyeDots([[0.3, 0.02, 1], [0.08, 0.035], [-0.04, 0], [-0.22, -0.03]]),
    },
    {
      tool: 'gems', c: '#ffffff', w: 0.013, o: 1, zone: 'liner', title: 'Cristal',
      text: 'Un cristal en la punta del lagrimal.', paths: eyeDots([[-0.26, -0.035]]),
    },
  ],
  neonUnder: [{
    tool: 'paint', c: '#ff2bd6,#8a5cff,#00e5ff', w: 0.012, o: 1, taper: true, zone: 'liner', title: 'Neón inferior',
    text: 'Pintura en degradado bajo las pestañas de abajo, del lagrimal hacia fuera.', paths: eyeArt(0.04, 1.18, (u) => (u <= 1 ? tLo(u) - 0.035 : -0.035 + 0.12 * (u - 1))),
  }],
  sunsetPaint: [
    {
      tool: 'paint', c: '#ffb000,#ff5e3a,#d6246e,#7a2cbf', w: 0.04, o: 0.85, taper: true, zone: 'lid', title: 'Pintura atardecer',
      text: 'Pintura en degradado: dos pasadas por el párpado, pegada a las pestañas y por encima, del lagrimal (amarillo) hacia fuera (morado).',
      paths: (f) => [
        ...eyeArt(0, 1.18, (u) => tUp(u) + 0.06 + 0.25 * Math.max(0, u - 0.9))(f),
        ...eyeArt(0.05, 1.22, (u) => tUp(u) + 0.15 + 0.3 * Math.max(0, u - 0.85))(f),
      ],
    },
    {
      tool: 'gems', c: '#ffd27a,#fff1c2', w: 0.016, o: 1, zone: 'liner', title: 'Cristales dorados',
      text: 'Cristales dorados bajo las pestañas de abajo, en la mitad de fuera.', paths: eyeArt(0.55, 1.1, (u) => tLo(u) - 0.045, 4),
    },
  ],
  splatterFace: [{
    tool: 'splatter', c: NEON, w: 0.15, o: 0.85, zone: 'base', title: 'Salpicado de colores',
    text: 'Salpicado: pasa por la frente, la nariz, las mejillas y la barbilla soltando motas de colores.', paths: (f) => [...zonePaths(f, 'base'), ...zonePaths(f, 'cheeks')],
  }],
  powderBrows: [
    {
      tool: 'splatter', c: '#ff4fa3,#ffd400,#3ad1ff', w: 0.06, o: 1, zone: 'brows', title: 'Polvo en las cejas',
      text: 'Salpicado: pasa por las cejas dejando polvo de colores, del inicio a la cola.', paths: zoneArt('brows'),
    },
    {
      tool: 'splatter', c: '#ff4fa3,#b04dff,#3ad1ff', w: 0.06, o: 0.9, zone: 'lid', title: 'Polvo en el párpado',
      text: 'Salpicado por todo el párpado, del lagrimal hacia fuera.', paths: eyeArt(0.05, 1.12, (u) => tUp(u) + 0.09),
    },
  ],
  redPigment: [{
    tool: 'splatter', c: '#d1122f,#8f0b22,#ff3b3b', w: 0.06, o: 0.85, free: true, zone: 'lipLine', title: 'Pigmento rojo',
    text: 'Salpicado rojo por el borde de los labios, como pigmento suelto que se escapa.', paths: zoneArt('lipLine'),
  }],
  glitterTears: [
    {
      tool: 'splatter', c: '#ffffff,#d9e6ff,#c7b8ff', w: 0.05, o: 0.55, zone: 'under', title: 'Polvo plateado',
      text: 'Salpicado plateado bajo los ojos, hacia la mejilla.', paths: eyeArt(0.45, 0.62, (u) => -0.18 - (u - 0.45) * 3, 6),
    },
    {
      tool: 'gems', c: '#e8f4ff,#bfe3ff,#ffffff', w: 0.016, o: 1, zone: 'under', title: 'Lágrimas de cristal',
      text: 'Cristales en fila, de debajo del ojo hacia la mejilla, como lágrimas.', paths: eyeArt(0.42, 0.6, (u) => -0.16 - (u - 0.42) * 3.2, 6),
    },
  ],
  hairStars: [
    {
      tool: 'gems', c: '#ffffff,#ffe9a8,#cfe8ff', w: 0.02, o: 1, zone: 'base', title: 'Brillos en el pelo',
      text: 'Cristales por el nacimiento del pelo, de una sien a la otra (quita «Solo en la piel»).', paths: hairline(1.12),
    },
    {
      tool: 'gems', c: '#ffffff', w: 0.013, o: 1, zone: 'glow', title: 'Puntos de luz',
      text: 'Cristales sueltos en lo alto de los pómulos, junto al rabillo.', paths: eyeSpots([[1.05, -0.32], [0.82, -0.42], [1.2, -0.12], [0.98, -0.6]]),
    },
  ],
  copperGems: [{
    tool: 'gems', c: '#ffc98a,#fff3e0', w: 0.017, o: 1, zone: 'liner', title: 'Cristales',
    text: 'Cristales bajo las pestañas de abajo, en la mitad de fuera del ojo.', paths: eyeArt(0.55, 1.12, (u) => tLo(u) - 0.035, 5),
  }],
  innerSparkle: [{
    tool: 'gems', c: '#f4f8ff', w: 0.016, o: 1, zone: 'liner', title: 'Brillo en el lagrimal',
    text: 'Un cristal pequeño en cada lagrimal.', paths: eyeDots([[-0.06, -0.02]]),
  }],
  cutCrease: [{
    tool: 'paint', c: '#5a3424', w: 0.013, o: 0.7, taper: true, zone: 'crease', title: 'Corte de la cuenca',
    text: 'Pintura marrón: marca la cuenca con una línea limpia, del centro hacia fuera; el párpado queda claro debajo.', paths: eyeArt(0.08, 1.15, (u) => tUp(u) + 0.21 - 0.04 * u),
  }],
  freckles: [{
    tool: 'splatter', c: '#b8601e,#9a4a18,#c8783a', w: 0.09, o: 0.6, zone: 'cheeks', title: 'Pecas',
    text: 'Salpicado marrón suave sobre la nariz y las mejillas: pecas.', paths: zoneArt('base', (i) => i === 1 || i === 3 || i === 5),
  }],
};
/** An art part as studio strokes on this face (face space; thin at the ends when tapered). */
export function artPartStrokes(f: Face, part: ArtPart): FaceStroke[] {
  const fs = faceSpace(f), fw = faceFrame(f).w;
  const step = Math.max(1, part.w * fw * 0.25);
  const out: FaceStroke[] = [];
  for (const path of part.paths(f)) {
    if (!path.length) continue;
    const pts: Vec[] = [path[0]];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], q = path[i], n = Math.max(1, Math.ceil(Math.hypot(q.x - a.x, q.y - a.y) / step));
      for (let k = 1; k <= n; k++) pts.push({ x: a.x + ((q.x - a.x) * k) / n, y: a.y + ((q.y - a.y) * k) / n });
    }
    const ws = part.taper ? pts.map((_, i) => Math.round((0.3 + 0.7 * Math.pow(Math.sin((Math.PI * (i + 0.5)) / pts.length), 0.6)) * 100) / 100) : undefined;
    out.push({
      k: part.tool, c: part.c, w: part.w, o: part.o,
      pts: pts.flatMap((q) => fs.to(q).map((v) => Math.round(v * 10000) / 10000)),
      ...(ws ? { ws } : {}),
      ...(part.tool !== 'gems' && !part.free ? { s: 1 as const } : {}),
    });
  }
  return out;
}

// ───────────────────────────── the studio's tools and the tutorials ─────────────────────────────

/** The zone guides' names (small labels on the blueprint). */
export const ZONE_LABEL: Record<Zone, string> = {
  base: 'Base', under: 'Ojeras', contour: 'Contorno', glow: 'Iluminador', cheeks: 'Colorete', lid: 'Párpado', crease: 'Cuenca',
  liner: 'Línea', wing: 'Rabillo', brows: 'Cejas', lipLine: 'Perfilado', lips: 'Labios', blend: 'Difuminar',
};
/** A fine wireframe of her own face for the zone guides (the «blueprint»): outline, eyes, brows, nose, lips, from the
 *  face model's points, in the face's pixels. */
export function faceBlueprint(f: Face): { closed: Vec[][]; open: Vec[][] } {
  const xy = (a: number[]) => Array.from({ length: a.length / 2 }, (_, i) => ({ x: a[i * 2], y: a[i * 2 + 1] }));
  const P = (i: number) => pt(f, i);
  const closed = [xy(foreheadOval(f, 1)), xy(polyOf(f, RIGHT_EYE)), xy(polyOf(f, LEFT_EYE)), xy(polyOf(f, LIPS_OUTER))];
  const open = [
    xy(polyOf(f, RIGHT_BROW)),
    xy(polyOf(f, LEFT_BROW)),
    [P(LM.betweenEyes), lerp(P(LM.betweenEyes), P(LM.noseTip), 0.5), P(LM.noseTip)],
    [P(LM.rightWing), P(LM.noseTip), P(LM.leftWing)],
    [P(10), P(LM.betweenEyes)],
    [P(17), P(LM.chin)],
  ];
  return { closed, open };
}

/** Everything the studio can hold: face tools + the liner / lip products (drawn by the eye / lip engine). */
export type StudioTool = FaceTool | 'liquid' | 'kohl' | 'gelLiner' | 'lipstick' | 'lipBrush' | 'lipLiner' | 'gloss';

/** Default brush size per tool, in face widths. */
export const TOOL_SIZE: Record<StudioTool, number> = {
  sponge: 0.15, blush: 0.12, angled: 0.065, fan: 0.055, shadow: 0.05, browPencil: 0.007, browPomade: 0.022, finger: 0.07, remover: 0.09,
  splatter: 0.09, paint: 0.025, gems: 0.016,
  liquid: 0.006, kohl: 0.01, gelLiner: 0.009, lipstick: 0.032, lipBrush: 0.018, lipLiner: 0.008, gloss: 0.03,
};

/** Where each tool is usually used (the soft zone guide). */
export const TOOL_ZONES: Record<StudioTool, Zone[]> = {
  sponge: ['base'], blush: ['cheeks'], angled: ['contour'], fan: ['glow'], shadow: ['lid', 'crease'], browPencil: ['brows'], browPomade: ['brows'],
  finger: ['blend'], remover: [], splatter: ['base'], paint: ['crease', 'wing'], gems: ['glow'], liquid: ['liner', 'wing'], kohl: ['liner'], gelLiner: ['liner'], lipstick: ['lips'], lipBrush: ['lips'], lipLiner: ['lipLine'], gloss: ['lips'],
};

export interface TutorialStep {
  tool: StudioTool;
  colour: string;
  zones: Zone[];
  title: string;
  /** what to do (the coach's sentence) */
  text: string;
  tip?: string;
  /** how much product «Hazlo por mí» uses */
  o?: number;
  /** a look's face art: [ART_STYLES id, part] (painted as that part's own strokes) */
  art?: [string, number];
  /** the brows: the look's brow style (painted by «Hazlo por mí» as that style) and its tone (colour '' = hers) */
  brow?: BrowStyle;
  browTone?: number;
}

/** A look's recipe turned into steps, in the order makeup is put on (only what can be done by hand). */
export function lookSteps(p: MakeupParams, skinHex: string): TutorialStep[] {
  const v = (k: keyof MakeupParams) => Number(p[k]) || 0;
  const out: TutorialStep[] = [];
  if (v('foundation') > 0)
    out.push({
      tool: 'sponge', colour: p.foundationColor || skinHex, zones: ['base'], title: 'Base', o: Math.min(1, 0.4 + v('foundation') * 0.5),
      text: 'Coge la esponja y da toquecitos por la frente, la nariz, las mejillas y la barbilla, del centro hacia fuera.',
      tip: 'Evita los ojos y los labios. Pasa otra vez donde quieras más cobertura.',
    });
  if (v('concealer') > 0)
    out.push({
      tool: 'sponge', colour: tone(skinHex, 0.14), zones: ['under'], title: 'Corrector', o: 0.6,
      text: 'Con la esponja y un tono más claro, un triángulo pequeño bajo cada ojo.',
      tip: 'Da toquecitos, no arrastres: así se funde con la base.',
    });
  if (v('contour') > 0)
    out.push({
      tool: 'angled', colour: p.contourColor || '#8f7468', zones: ['contour'], title: 'Contorno', o: Math.min(1, 0.4 + v('contour') * 0.4),
      text: 'Brocha angular bajo el pómulo, de la oreja hacia la comisura; luego las sienes, la mandíbula y los lados de la nariz.',
      tip: 'Poco producto: mejor añadir que quitar.',
    });
  if (v('highlight') > 0)
    out.push({
      tool: 'fan', colour: p.highlightColor || '#f7e7ce', zones: ['glow'], title: 'Iluminador', o: Math.min(1, 0.4 + v('highlight') * 0.5),
      text: 'Brocha abanico en lo alto del pómulo, el tabique de la nariz, bajo el arco de la ceja y el arco de cupido.',
      tip: 'Donde daría la luz.',
    });
  if (v('blush') > 0)
    out.push({
      tool: 'blush', colour: p.blushColor || '#e8767c', zones: ['cheeks'], title: 'Colorete', o: Math.min(1, 0.45 + v('blush') * 0.6),
      text: 'Brocha redonda: círculos suaves en la parte alta de las mejillas y luego hacia las sienes.',
      tip: 'Varias pasadas suaves: el color se va sumando.',
    });
  if (v('contour') > 0 || v('blush') > 0)
    out.push({
      tool: 'finger', colour: '#000000', zones: ['blend'], title: 'Difuminar', o: 0.7,
      text: 'Pasa el dedo por los bordes del colorete y del contorno para que se fundan con la piel.',
    });
  if (v('shadow') > 0)
    out.push({
      tool: 'shadow', colour: p.shadowColor || '#8b5e83', zones: p.shadowStyle === 'smoky' || p.shadowStyle === 'gradient' ? ['lid', 'crease'] : ['lid'], title: 'Sombras', o: Math.min(1, 0.4 + v('shadow') * 0.5),
      text: p.shadowStyle === 'smoky' || p.shadowStyle === 'gradient' ? 'Brocha de sombras por todo el párpado y luego por la cuenca, de dentro hacia fuera.' : 'Brocha de sombras por el párpado, del lagrimal hacia fuera.',
      tip: 'Difumina el borde de arriba con la misma brocha.',
    });
  if (v('liner') > 0) {
    const wing = ['cat', 'wing', 'graphic', 'classic', 'thick'].includes(p.linerStyle ?? '');
    out.push({
      tool: 'liquid', colour: p.linerColor || '#141414', zones: wing ? ['liner', 'wing'] : ['liner'], title: 'Delineado', o: 1,
      text: wing ? 'Delineador: sigue la línea de las pestañas de dentro hacia fuera y termina con un rabito hacia la ceja.' : 'Delineador: una línea fina pegada a las pestañas, de dentro hacia fuera.',
      tip: 'Sube el estabilizador si te tiembla el pulso.',
    });
  }
  // the look's face art (paint, splatter, gems): after the eyes, the parts on the lips after the lipstick
  const art = (p.artStyle && v('art') > 0 ? ART_STYLES[p.artStyle] ?? [] : []).map((a, i): TutorialStep => ({
    tool: a.tool, colour: a.c, zones: [a.zone], title: a.title, text: a.text, o: a.o, art: [p.artStyle!, i],
    tip: a.tool === 'gems' ? GEM_TIP : a.tool === 'paint' ? PAINT_TIP : 'Pasa varias veces donde quieras más motas.',
  }));
  const onLips = (s: TutorialStep) => s.zones.includes('lipLine') || s.zones.includes('lips');
  out.push(...art.filter((s) => !onLips(s) && s.tool !== 'gems'));
  const bs = v('browMakeup') > 0 ? p.browStyle ?? 'natural' : undefined;
  out.push({
    tool: bs === 'soft' || bs === 'thick' || bs === 'laminated' ? 'browPomade' : 'browPencil', colour: p.browColor || '', zones: ['brows'], title: 'Cejas', o: 0.8, brow: bs, browTone: p.browTone,
    text: bs === 'laminated' ? 'Pomada de cejas: peina los pelos hacia arriba y rellena los huecos.' : bs === 'defined' || bs === 'arched' ? 'Lápiz de cejas: marca el arco y la cola con trazos cortos, pelo a pelo, y rellena por dentro.' : 'Lápiz de cejas: trazos cortos, pelo a pelo, hacia arriba al principio y hacia fuera en la cola.',
    tip: 'El inicio de la ceja, más suave; la cola, más definida.',
  });
  if (v('lipLiner') > 0)
    out.push({
      tool: 'lipLiner', colour: p.lipLinerColor || tone(p.lipsColor || '#c25563', -0.4), zones: ['lipLine'], title: 'Perfilador', o: 1,
      text: 'Perfila el borde de los labios, del centro hacia las comisuras.',
    });
  if (v('lips') > 0)
    out.push({
      tool: p.lipFinish === 'gloss' ? 'gloss' : 'lipstick', colour: p.lipsColor || '#c25563', zones: ['lips'], title: 'Labios', o: 1,
      text: 'Rellena los labios con la barra, del centro hacia las comisuras.',
      tip: 'Si te sales, pasa el desmaquillante.',
    });
  // pigment round the lips, then the stones last (they go on top of everything)
  out.push(...art.filter(onLips), ...art.filter((s) => !onLips(s) && s.tool === 'gems'));
  return out;
}
