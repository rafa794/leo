/**
 * "Maquillaje" for the photo editor: a whole makeup kit drawn on the faces found by the landmarker (`faceRetouch.ts`).
 *
 * Every product is placed from the 478 landmarks and painted so it looks like pigment ON the skin, not a sticker:
 * - The product's colour is lit like the photo: tinted by the white balance read from the skin and dimmed by the
 *   face's exposure (a pure red in a warm, dim room is a warm, dim red).
 * - The skin lends its relief: a pixel's lightness against a blurred copy (creases, pores, volume) scales the product's
 *   lightness, and colour fades in deep shadows and highlights, as real light does.
 * - Lips are found by colour as well as by the landmarks (a band around the outline keeps only the pixels redder than
 *   the skin around them), so the colour follows the real lip border.
 * - Eye products live in an "eye space" (`eyePoint`): u = 0 inner corner … 1 outer corner, y = eye widths above the
 *   upper lid (or below the lower one). Liner styles, lashes, eyeshadow and the user's own drawn liner are shapes in that
 *   space, so they fit every eye, both sides, open or half closed.
 * - Liner, lashes and the drawn liner are vector strokes (canvas 2D) at the output resolution; the colour products are a
 *   per-pixel pass on each face's box. Hand-painted strokes (Pincel) are tinted the same way; the eraser restores the
 *   picture as it was before the makeup.
 * Everything is relative to each face's size, so the preview copy and the full photo look the same. CPU only.
 */
import { gpuBoxBlur } from './gpuBlur';
import {
  FACE_OVAL,
  LEFT_BROW,
  LEFT_EYE,
  LIPS_INNER,
  LIPS_OUTER,
  LM,
  NOSE_BASE,
  RIGHT_BROW,
  RIGHT_EYE,
  blurRasterSteps,
  centroid,
  drawBlob,
  drawCapsule,
  faceFrame,
  fillPolygon,
  foreheadOval,
  lerp,
  newRaster,
  polyOf,
  pt,
  sampleRaster,
  scaleFace,
  scalePoly,
  type Face,
  type FaceFrame,
  type Raster,
  type Vec,
} from './faceMesh';
import { drawFaceArtSteps, quickArt, type SkinHint } from './faceArt';
import { makeupGLReady, makeupPixelsGL, makeupPixelsJob, prepMakeupPass, type MakeupJob } from './makeupGL';
import { newCanvas, knownPixels, pixelBoard, stillPixels } from './canvas';
import { clamp01, smoothstep } from './util';

// ───────────────────────────── settings ─────────────────────────────

export type ShadowStyle = 'lid' | 'gradient' | 'smoky' | 'outer' | 'wash';
export type LinerStyle = 'thin' | 'classic' | 'thick' | 'cat' | 'wing' | 'graphic' | 'smudge' | 'both' | 'lower' | 'puppy' | 'double';
export type LashStyle = 'natural' | 'volume' | 'long' | 'false' | 'doll' | 'lower';
export type LipFinish = 'matte' | 'satin' | 'gloss';
export type LipLinerStyle = 'defined' | 'overline' | 'ombre' | 'korean' | 'soft';

/** A stroke painted by hand on the photo: points 0…1 of the picture, radius as a fraction of its width. */
interface PaintStroke {
  c: string;
  r: number;
  o: number;
  pts: number[];
  /** eraser: brings back the picture without makeup */
  e?: boolean;
}
type EyeArtKind = 'liquid' | 'pencil' | 'smoky' | 'gel' | 'glitter' | 'smudge' | 'erase';
/** «Dibujar labios» products (drawn by the same engine as the liner): lipstick, liquid matte, gloss, lip pencil,
 *  tint (soft stain), glitter, smudge, eraser */
export type LipArtKind = 'lipstick' | 'matte' | 'gloss' | 'liner' | 'tint' | 'glitter' | 'smudge' | 'erase';
export type ArtKind = EyeArtKind | LipArtKind;
/** A stroke of the user's own liner, drawn on the template eye: points in eye space (u, y), width in eye widths. */
export interface EyeStroke {
  c: string;
  w: number;
  pts: number[];
  /** liquid liner (crisp, tapered), pencil (grainy), smoky (blurred), gel (thick, glossy), glitter, smudge (blends what is
   *  under it, like a cotton bud) or erase (rubs part of the drawing away) */
  k?: ArtKind;
  /** width factor per point (pressure / speed while drawing; missing = 1) */
  ws?: number[];
  /** only this eye (missing = both, mirrored) */
  side?: 'right' | 'left';
}
/** A stroke drawn on the lips, in mouth space: (along the mouth, across it) in mouth widths from its middle. */
export interface LipStroke {
  c: string;
  w: number;
  pts: number[];
  /** old projects: fill = lipstick brush, line = lip pencil (mouth space, tinted-paint pass). Studio products
   *  (`LipArtKind`) are in MOUTH-GEO space instead: (u, y) of `mouthGeo` (u = along + 0.5, y = −across), drawn by
   *  `drawEyeArt` like the liner. */
  k?: 'fill' | 'line' | LipArtKind;
  ws?: number[];
}
const isLipArt = (s: LipStroke) => !!s.k && s.k !== 'fill' && s.k !== 'line';

/** The full-face studio's face tools (`lib/faceArt.ts`): sponge (base / concealer), round blush brush, angled brush
 *  (contour), fan brush (highlighter), eyeshadow brush, brow pencil (hair by hair), brow pomade (soft fill), finger
 *  (blends what was painted) and makeup remover (takes it away little by little). Art tools: splatter (loose specks of
 *  pigment), paint (opaque colour, a gradient when `c` lists several colours) and gems (rhinestones + sparkles). */
export type FaceTool = 'sponge' | 'blush' | 'angled' | 'fan' | 'shadow' | 'browPencil' | 'browPomade' | 'finger' | 'remover' | 'splatter' | 'paint' | 'gems';
/** A stroke painted in the full-face studio, in FACE SPACE (`faceSpace`): (a, b) pairs, a = −1 … 1 across the face
 *  (its own half widths, so a turned face mirrors right), b = along the midline from between the eyes in face heights. */
export interface FaceStroke {
  k: FaceTool;
  /** a colour; art tools take a list ('#a,#b,#c': paint = gradient along the stroke, splatter / gems = mixed) */
  c: string;
  /** brush width in face widths */
  w: number;
  /** how much product the brush carries (0 … 1) */
  o: number;
  pts: number[];
  /** width factor per point (pressure / speed) */
  ws?: number[];
  /** mirrored on the other half of the face too */
  m?: 1;
  /** only on skin (not on hair, eyes, lips, background) */
  s?: 1;
}
export type BrowStyle = 'natural' | 'arched' | 'straight' | 'thick' | 'thin' | 'laminated' | 'soft' | 'defined';

/** The makeup part of the retouch settings (all optional: 0 / missing = not applied). */
export interface MakeupParams {
  foundation?: number;
  /** '' = the skin's own tone (evens it out) */
  foundationColor?: string;
  concealer?: number;
  contour?: number;
  contourColor?: string;
  highlight?: number;
  highlightColor?: string;
  shadow?: number;
  shadowColor?: string;
  shadowStyle?: ShadowStyle;
  liner?: number;
  linerColor?: string;
  linerStyle?: LinerStyle;
  lashes?: number;
  lashColor?: string;
  lashStyle?: LashStyle;
  lips?: number;
  lipsColor?: string;
  lipFinish?: LipFinish;
  /** −1 … 1: the colour stays a little inside the lip line (−) or goes a little over it (+, a fuller, overlined lip) */
  lipSpread?: number;
  lipLiner?: number;
  /** '' / missing = a deeper shade of the lipstick */
  lipLinerColor?: string;
  lipLinerStyle?: LipLinerStyle;
  /** 0 … 1, how wide the outline / gradient is (0.5 = medium) */
  lipLinerWidth?: number;
  lenses?: number;
  lensColor?: string;
  shimmer?: number;
  shimmerColor?: string;
  /** opacity of the hand-painted strokes */
  paint?: number;
  paintStrokes?: PaintStroke[];
  /** opacity of the drawn liner */
  eyeArt?: number;
  eyeArtStrokes?: EyeStroke[];
  /** opacity of the drawn lips */
  lipArt?: number;
  lipArtStrokes?: LipStroke[];
  /** opacity of the full-face studio's strokes */
  faceArt?: number;
  faceArtStrokes?: FaceStroke[];
  /** brow makeup (pomade + hair strokes shaped by a style, on her own brows) */
  browMakeup?: number;
  browStyle?: BrowStyle;
  /** '' / missing = her own brow colour (measured), made deeper / lighter by `browTone` */
  browColor?: string;
  /** −1 (darker) … 1 (lighter) than her own brows, when no colour is picked */
  browTone?: number;
  /** face art from a look (`ART_STYLES` in faceArt.ts: paint, splatter, gems): its amount and its id */
  art?: number;
  artStyle?: string;
  // blush is drawn by the colour shader in faceRetouch.ts, listed here so looks can set it; brows («Definir») is the
  // natural brow style with her own colour (faceArt.ts)
  blush?: number;
  blushColor?: string;
  brows?: number;
}

const MAKEUP_DEFAULTS = {
  contourColor: '#7d5a4b',
  highlightColor: '#fff0d9',
  shadowColor: '#8b5e83',
  linerColor: '#141414',
  lashColor: '#1a1310', // a brown-black: pure black looks drawn on
  lipsColor: '#c25563',
  lensColor: '#4f86c6',
  shimmerColor: '#fff4d6',
  browColor: '#4a3020',
} as const;

const num = (x: unknown) => Math.max(0, Math.min(1, Number(x) || 0));
const paintOn = (p: MakeupParams) => num(p.paint ?? 1) > 0 && !!p.paintStrokes?.length;
const artOn = (p: MakeupParams) => num(p.eyeArt ?? 1) > 0 && !!p.eyeArtStrokes?.length;
const lipArtOn = (p: MakeupParams) => num(p.lipArt ?? 1) > 0 && !!p.lipArtStrokes?.length;
/** «Maquillar a mano» brush / eraser strokes or «Dibujar labios» pencil / fill strokes: not drawn by the native picture yet */
export const webOnlyPaint = (p: MakeupParams) => !!p.paintStrokes?.length || (lipArtOn(p) && p.lipArtStrokes!.some((s) => !isLipArt(s)));
const faceArtOn = (p: MakeupParams) => (num(p.faceArt ?? 1) > 0 && !!p.faceArtStrokes?.length) || num(p.browMakeup) > 0 || num(p.brows) > 0 || (num(p.art) > 0 && !!p.artStyle);
const PIXEL_KEYS = ['foundation', 'concealer', 'contour', 'highlight', 'shadow', 'lips', 'lipLiner', 'lenses', 'shimmer', 'lashes'] as const;
const pixelOn = (p: MakeupParams) => PIXEL_KEYS.some((k) => num(p[k]) > 0);
export const hasMakeup = (p: MakeupParams) => pixelOn(p) || num(p.liner) > 0 || num(p.lashes) > 0 || paintOn(p) || artOn(p) || lipArtOn(p) || faceArtOn(p);

export function rgbOf(hex: string | undefined, fallback: string): [number, number, number] {
  // a product's tones come as «#a,#b»: its first colour (the drawn lips fell back to the liner's dark grey, 26 Dec)
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? '').split(',')[0].trim()) ?? /^#?([0-9a-f]{6})$/i.exec(fallback)!;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ───────────────────────────── colour maths (pure, unit-tested) ─────────────────────────────

export const lum = (c: ArrayLike<number>) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
/** The colour c with lightness l (hue / saturation kept as far as the gamut allows), into o. */
export function setLum(c: ArrayLike<number>, l: number, o: number[]) {
  const d = l - lum(c);
  let r = c[0] + d, g = c[1] + d, b = c[2] + d;
  const L = lum([r, g, b]), n = Math.min(r, g, b), x = Math.max(r, g, b);
  if (n < 0) {
    const k = L / Math.max(1e-6, L - n);
    r = L + (r - L) * k;
    g = L + (g - L) * k;
    b = L + (b - L) * k;
  }
  if (x > 1) {
    const k = (1 - L) / Math.max(1e-6, x - L);
    r = L + (r - L) * k;
    g = L + (g - L) * k;
    b = L + (b - L) * k;
  }
  o[0] = r;
  o[1] = g;
  o[2] = b;
  return o;
}

/** Neutral, well lit skin: the reference for the white balance read from a face. */
const REF_SKIN = [0.82, 0.62, 0.52];

/**
 * The light on a face: per-channel white balance (skin chroma against a neutral skin, ±15 %) times its exposure
 * (bright parts of the face against a well exposed photo). A product's colour times this = how it looks in this photo.
 */
export function lightOf(skinMean: ArrayLike<number>, brightLum: number): [number, number, number] {
  const ls = Math.max(1e-3, lum(skinMean)), lr = lum(REF_SKIN);
  const exp = Math.pow(Math.max(0.5, Math.min(1, brightLum / 0.82)), 0.8);
  const o: number[] = [];
  for (let c = 0; c < 3; c++) o.push(Math.max(0.85, Math.min(1.15, skinMean[c] / ls / (REF_SKIN[c] / lr))) * exp);
  const m = lum(o) / exp; // keep the brightness the exposure says
  return [o[0] / m, o[1] / m, o[2] / m];
}

const tmp = [0, 0, 0], gray = [0, 0, 0];
/**
 * Pigment on skin: col becomes the (already lit) colour C with the skin's relief — `shade` = the pixel's lightness
 * over its blurred surroundings — scaled by `relief`; colour fades in deep shadow / highlights. `amt` = opacity.
 */
export function pigment(col: number[], shade: number, C: ArrayLike<number>, amt: number, relief = 0.8) {
  if (amt <= 0) return;
  const s = Math.max(0.35, Math.min(1.9, shade));
  const tl = clamp01(lum(C) * (1 + (s - 1) * relief));
  setLum(C, tl, tmp);
  const fade = 0.35 * (1 - smoothstep(0.5, 0.9, s)) + 0.4 * smoothstep(1.2, 1.7, s);
  gray[0] = gray[1] = gray[2] = tl;
  for (let c = 0; c < 3; c++) {
    const t = tmp[c] + (gray[c] - tmp[c]) * fade;
    col[c] += (t - col[c]) * amt;
  }
}

/** Lipstick: pigment with a finish. Matte = soft, no shine; satin = some of the lips' own shine; gloss = wet highlights. */
export function lipstick(col: number[], shade: number, C: ArrayLike<number>, amt: number, finish: LipFinish = 'satin') {
  if (amt <= 0) return;
  const orig = [col[0], col[1], col[2]];
  // very dark shades (black, deep wine) show the lips' relief much less: their light comes from a soft sheen instead
  const dark = 1 - smoothstep(0.04, 0.2, lum(C));
  const s = Math.max(0.35, Math.min(1.9, 1 + (shade - 1) * (1 - 0.7 * dark)));
  pigment(col, s, C, amt * (0.94 + 0.05 * dark), finish === 'matte' ? 0.55 : finish === 'gloss' ? 0.95 : 0.8);
  if (finish === 'satin') {
    const k = 0.4 * smoothstep(1.12, 1.6, s) * amt;
    for (let c = 0; c < 3; c++) col[c] += (orig[c] - col[c]) * k;
  } else if (finish === 'gloss') {
    const k = 0.75 * smoothstep(1.04, 1.4, s) * amt;
    for (let c = 0; c < 3; c++) col[c] += (1 - col[c]) * k;
  } else {
    // matte: the highlights are powdered away
    const l = lum(col), k = 0.5 * smoothstep(1.1, 1.5, s) * amt;
    for (let c = 0; c < 3; c++) col[c] += (l * 0.97 - col[c]) * k * 0.3;
  }
}

/** Foundation: the low frequencies take the product's tone (lightness follows the face's own shading), pores kept.
 *  `shape` (optional): the lightness the face's big shapes give this pixel (nose, cheekbones…, see drawFaceArt): the
 *  coverage evens patches towards it, not towards one flat mean, so the base keeps the face's volume. */
export function foundation(col: number[], low: ArrayLike<number>, F: ArrayLike<number>, skinL: number, amt: number, shape?: number) {
  if (amt <= 0) return;
  // a shade within ~12 % of her skin keeps its lightness (a very fair skin can't be matched exactly by a swatch: its
  // de-lit red is past 255, and the clipped swatch made the base 6 % darker and greener than her own tone)
  const ratio0 = lum(F) / Math.max(0.05, skinL) - 1;
  const k = 1 + Math.sign(ratio0) * Math.max(0, Math.abs(ratio0) - 0.12) * 0.75;
  // coverage evens lighter / darker patches (lids, redness, shine) towards the skin's mean (or its volume), keeping
  // part of the shading
  const ref = shape ?? skinL;
  const tl = clamp01((ref + (lum(low) - ref) * (shape == null ? 0.4 : 0.3)) * k);
  setLum(F, tl, tmp);
  // texture (pores) scaled with the product's lightness, and shine kept small: foundation mattifies
  const ratio = Math.min(1.2, tl / Math.max(0.05, lum(low)));
  for (let c = 0; c < 3; c++) {
    const det = Math.max(-0.07, Math.min(0.05, (col[c] - low[c]) * 0.8 * ratio));
    col[c] += (tmp[c] + det - col[c]) * amt * 0.9;
  }
}

/** 0…1: how much a (blurred) colour looks like this face's skin — same tint, similar lightness. */
export function skinLike(c: ArrayLike<number>, skin: ArrayLike<number>) {
  const lc = Math.max(0.02, lum(c)), ls = Math.max(0.02, lum(skin));
  let d = 0;
  for (let k = 0; k < 3; k++) d += Math.abs(c[k] / lc - skin[k] / ls);
  const r = lc / ls;
  // shine on skin is whiter and brighter than the skin: the brighter the pixel, the more tint difference is allowed
  const t = smoothstep(1.15, 1.9, r);
  return (1 - smoothstep(0.15 + 0.3 * t, 0.36 + 0.48 * t, d)) * smoothstep(0.45, 0.65, r) * (1 - smoothstep(2.6, 3.4, r));
}

// ───────────────────────────── eye space ─────────────────────────────

const R_UP = [133, 173, 157, 158, 159, 160, 161, 246, 33]; // inner → outer
const R_LO = [133, 155, 154, 153, 145, 144, 163, 7, 33];
const L_UP = [362, 398, 384, 385, 386, 387, 388, 466, 263];
const L_LO = [362, 382, 381, 380, 374, 373, 390, 249, 263];
const R_BROW_LO = [55, 65, 52, 53, 46]; // inner → outer
const L_BROW_LO = [285, 295, 282, 283, 276];

/** One eye: its lids and brow sampled inner → outer, its axes and width. */
export interface EyeGeo {
  up: Vec[];
  lo: Vec[];
  brow: Vec[];
  I: Vec;
  O: Vec;
  /** unit vector inner → outer corner, and face-up */
  ax: Vec;
  upDir: Vec;
  /** eye width (corner to corner), px */
  ew: number;
  side?: 'right' | 'left';
}

function resample(pts: Vec[], n: number): Vec[] {
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const L = acc[acc.length - 1] || 1;
  const out: Vec[] = [];
  for (let k = 0; k < n; k++) {
    const d = (k / (n - 1)) * L;
    let i = 1;
    while (i < acc.length - 1 && acc[i] < d) i++;
    const t = (d - acc[i - 1]) / Math.max(1e-9, acc[i] - acc[i - 1]);
    out.push(lerp(pts[i - 1], pts[i], Math.max(0, Math.min(1, t))));
  }
  return out;
}

export function eyeGeo(f: Face, side: 'right' | 'left', fr = faceFrame(f)): EyeGeo {
  const P = (idx: number[]) => idx.map((i) => pt(f, i));
  const upRaw = P(side === 'right' ? R_UP : L_UP), loRaw = P(side === 'right' ? R_LO : L_LO);
  // MediaPipe's outer corner (33 / 263) sits a little inside the real outer canthus, so a cat-eye wing started
  // before the eye ended. Extend both lids to a refined corner: continue the lids' last segments outwards.
  const n = upRaw.length - 1, C = upRaw[n];
  const dU = { x: C.x - upRaw[n - 1].x, y: C.y - upRaw[n - 1].y }, dL = { x: C.x - loRaw[n - 1].x, y: C.y - loRaw[n - 1].y };
  const lU = Math.hypot(dU.x, dU.y) || 1, lL = Math.hypot(dL.x, dL.y) || 1;
  const dir = { x: dU.x / lU + dL.x / lL, y: dU.y / lU + dL.y / lL };
  const ld = Math.hypot(dir.x, dir.y) || 1;
  const w0 = Math.hypot(C.x - upRaw[0].x, C.y - upRaw[0].y);
  const C2 = { x: C.x + (dir.x / ld) * 0.07 * w0, y: C.y + (dir.y / ld) * 0.07 * w0 };
  const up = resample([...upRaw, C2], 25);
  const lo = resample([...loRaw, C2], 25);
  const brow = resample(P(side === 'right' ? R_BROW_LO : L_BROW_LO), 25);
  const I = up[0], O = up[up.length - 1];
  const ew = Math.max(1e-3, Math.hypot(O.x - I.x, O.y - I.y));
  return { up, lo, brow, I, O, ax: { x: (O.x - I.x) / ew, y: (O.y - I.y) / ew }, upDir: { x: -fr.down.x, y: -fr.down.y }, ew, side };
}

/** Template lids (eye widths): the shape the template eye is drawn with, and what eye space is measured from. */
export const tUp = (u: number) => 0.17 * Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, u))), 0.8);
export const tLo = (u: number) => -0.1 * Math.sin(Math.PI * Math.max(0, Math.min(1, u)));

function along(curve: Vec[], g: EyeGeo, u: number): Vec {
  if (u <= 0) return { x: g.I.x + g.ax.x * u * g.ew, y: g.I.y + g.ax.y * u * g.ew };
  if (u >= 1) return { x: g.O.x + g.ax.x * (u - 1) * g.ew, y: g.O.y + g.ax.y * (u - 1) * g.ew };
  const f = u * (curve.length - 1), i = Math.min(curve.length - 2, Math.floor(f));
  return lerp(curve[i], curve[i + 1], f - i);
}

/**
 * A point of eye space on the real eye: above the template's upper lid it hangs from the real upper lid (y − tUp eye
 * widths up), below the lower lid from the real lower lid, in between it is spread across the open eye.
 */
export function eyePoint(g: EyeGeo, u: number, y: number): Vec {
  const U = along(g.up, g, u), Lw = along(g.lo, g, u);
  const tu = tUp(u), tl = tLo(u);
  if (y >= tu) return { x: U.x + g.upDir.x * (y - tu) * g.ew, y: U.y + g.upDir.y * (y - tu) * g.ew };
  if (y <= tl) return { x: Lw.x + g.upDir.x * (y - tl) * g.ew, y: Lw.y + g.upDir.y * (y - tl) * g.ew };
  return lerp(Lw, U, (y - tl) / Math.max(1e-6, tu - tl));
}

/** The inverse of `eyePoint`: where a picture point is in eye space (u along the eye, y from the lids). */
export function eyeSpace(g: EyeGeo, P: Vec): [number, number] {
  const u = ((P.x - g.I.x) * g.ax.x + (P.y - g.I.y) * g.ax.y) / g.ew;
  const U = along(g.up, g, u), Lw = along(g.lo, g, u);
  const hu = ((P.x - U.x) * g.upDir.x + (P.y - U.y) * g.upDir.y) / g.ew; // above the upper lid
  const hl = ((P.x - Lw.x) * g.upDir.x + (P.y - Lw.y) * g.upDir.y) / g.ew; // above the lower lid
  const tu = tUp(u), tl = tLo(u);
  if (hu >= 0) return [u, tu + hu];
  if (hl <= 0) return [u, tl + hl];
  const open = Math.max(1e-6, hl - hu);
  return [u, tl + (tu - tl) * (hl / open)];
}

/** The mouth's frame: its middle, the corner-to-corner axis and the mouth width (for the drawn lips). */
function mouthFrame(f: Face) {
  const a = pt(f, LM.mouthRight), b = pt(f, LM.mouthLeft);
  const mw = Math.max(1e-3, Math.hypot(b.x - a.x, b.y - a.y));
  const ax = { x: (b.x - a.x) / mw, y: (b.y - a.y) / mw };
  const c = centroid(f, LIPS_OUTER);
  return {
    c,
    ax,
    mw,
    to: (P: Vec): [number, number] => [((P.x - c.x) * ax.x + (P.y - c.y) * ax.y) / mw, (-(P.x - c.x) * ax.y + (P.y - c.y) * ax.x) / mw],
    from: (a2: number, b2: number): Vec => ({ x: c.x + (ax.x * a2 - ax.y * b2) * mw, y: c.y + (ax.y * a2 + ax.x * b2) * mw }),
  };
}

/** Eye widths between the upper lid and the brow at u (the room for eyeshadow). */
function browGap(g: EyeGeo, u: number) {
  const U = along(g.up, g, Math.max(0, Math.min(1, u)));
  const B = along(g.brow, g, Math.max(0, Math.min(1, u)));
  return Math.max(0.15, ((B.x - U.x) * g.upDir.x + (B.y - U.y) * g.upDir.y) / g.ew);
}

/** A band in eye space between two curves (u0 … u1), as [u, y] points around its outline. */
function band(u0: number, u1: number, top: (u: number) => number, bottom: (u: number) => number, n = 24): number[][] {
  const T: number[][] = [], B: number[][] = [];
  for (let k = 0; k <= n; k++) {
    const u = u0 + ((u1 - u0) * k) / n;
    T.push([u, top(u)]);
    B.push([u, bottom(u)]);
  }
  return [...T, ...B.reverse()];
}

/** Liner styles as shapes in eye space: each { shape, soft } (soft = blurred, for the smoky one). */
export function linerShapes(style: LinerStyle): { shape: number[][]; soft?: boolean }[] {
  const lash = (u: number) => tUp(u) - 0.012; // the lash line, a hair into the eye
  const upper = (w0: number, w1: number, u1 = 1) => band(0.02, u1, (u) => tUp(u) + w0 + (w1 - w0) * u, lash);
  const wing = (w: number, tipU: number, tipY: number) => {
    // from the lid's last part to a tip out and up from the outer corner
    const out: number[][] = [];
    for (let k = 0; k <= 16; k++) {
      const u = 0.7 + (0.3 * k) / 16;
      out.push([u, tUp(u) + w * (0.6 + 0.4 * (k / 16))]);
    }
    out.push([tipU, tipY]);
    out.push([1, -0.012]);
    for (let k = 16; k >= 0; k--) {
      const u = 0.7 + (0.3 * k) / 16;
      out.push([u, lash(u)]);
    }
    return out;
  };
  const lower = (w: number, u0 = 0.25) => band(u0, 1.02, (u) => tLo(u) + 0.008, (u) => tLo(u) - w * smoothstep(u0, 0.75, u));
  switch (style) {
    case 'thin':
      return [{ shape: upper(0.006, 0.02) }];
    case 'classic':
      return [{ shape: upper(0.012, 0.04) }];
    case 'thick':
      return [{ shape: upper(0.03, 0.075) }];
    case 'cat':
      return [{ shape: upper(0.015, 0.055) }, { shape: wing(0.055, 1.36, 0.24) }];
    case 'wing':
      return [{ shape: upper(0.01, 0.035) }, { shape: wing(0.035, 1.18, 0.1) }];
    case 'graphic':
      return [
        { shape: upper(0.01, 0.04) },
        { shape: wing(0.04, 1.3, 0.2) },
        // a floating line along the crease that meets the wing
        { shape: band(0.35, 1.28, (u) => tUp(u) * 0.6 + 0.2 + (u - 0.35) * 0.02 + 0.014, (u) => tUp(u) * 0.6 + 0.2 + (u - 0.35) * 0.02) },
      ];
    case 'smudge':
      return [{ shape: upper(0.04, 0.09), soft: true }, { shape: lower(0.05, 0.1), soft: true }];
    case 'both':
      return [{ shape: upper(0.012, 0.04) }, { shape: lower(0.022) }];
    case 'lower':
      return [{ shape: lower(0.03, 0.05) }];
    case 'puppy':
      // the wing follows the lower lid down and out
      return [
        { shape: upper(0.012, 0.045) },
        {
          shape: [
            [0.9, tUp(0.9) + 0.045], [1, 0.04], [1.22, -0.14], [0.97, -0.03], [0.82, tLo(0.82) - 0.014], [0.8, tLo(0.8) - 0.004], [0.96, -0.012], [0.98, tUp(0.98) - 0.01],
          ],
        },
      ];
    case 'double':
      return [{ shape: upper(0.01, 0.035) }, { shape: band(0.15, 1.12, (u) => tUp(u) + 0.075 + 0.012, (u) => tUp(u) + 0.075) }];
  }
}

/** Lashes as curves in eye space: [base, control, tip] (u, y) and a base width (eye widths). */
export function lashCurves(style: LashStyle): { p: number[][]; w: number; a?: number }[] {
  // Real lashes, seen from the front: fine hairs (≈ 0.005 eye widths) leaving the lash line, foreshortened because
  // they point at the camera, curling up at the tip; short at the inner corner, longest past the middle (towards the
  // outer corner for long / false ones, in the middle for doll); never a comb: length / angle / spacing vary and a few
  // tips meet in soft clumps. Lower lashes: few, short, much finer and fainter, pointing down and a little outwards.
  const out: { p: number[][]; w: number; a?: number }[] = [];
  const S = {
    natural: { n: 46, len: 0.11, w: 0.0048, peak: 0.66, lower: 0 },
    volume: { n: 72, len: 0.125, w: 0.0062, peak: 0.66, lower: 0 },
    long: { n: 56, len: 0.165, w: 0.005, peak: 0.74, lower: 0 },
    false: { n: 84, len: 0.18, w: 0.0058, peak: 0.8, lower: 0.35 },
    doll: { n: 66, len: 0.155, w: 0.0055, peak: 0.5, lower: 0.8 },
    lower: { n: 46, len: 0.11, w: 0.0048, peak: 0.66, lower: 1 },
  }[style];
  let seed = 12345; // the same lashes on every redraw
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const norm = (lid: (u: number) => number, u: number, sign: number) => {
    const sl = (lid(Math.min(0.99, u + 0.01)) - lid(Math.max(0.01, u - 0.01))) / 0.02;
    const l = Math.hypot(sl, 1);
    return [(-sl / l) * sign, (1 / l) * sign]; // out of the lid (up for the upper one, down for the lower)
  };
  for (let k = 0; k < S.n; k++) {
    const u = 0.05 + (0.93 * (k + 0.2 + rnd() * 0.6)) / S.n;
    const prof = 0.3 + 0.7 * Math.exp(-((u - S.peak) ** 2) / (style === 'doll' ? 0.09 : 0.11));
    const len = S.len * prof * (0.86 + rnd() * 0.28);
    const [nx, ny] = norm(tUp, u, 1);
    // the inner corner's hairs lean a little to the nose, the rest more and more to the outer corner
    const lean = (u < 0.15 ? -0.25 + u : (u - 0.15) * 0.75) + (rnd() - 0.5) * 0.12;
    const dx = nx * Math.cos(lean) + ny * Math.sin(lean), dy = ny * Math.cos(lean) - nx * Math.sin(lean);
    const b = [u, tUp(u) - 0.006]; // rooted just inside the lash line
    const ctl = [b[0] + dx * len * 0.45, b[1] + dy * len * 0.4];
    // the curl: the tip turns up (and a little further out)
    const tip = [b[0] + dx * len * 0.85 + len * 0.08 * Math.sign(lean || 1), b[1] + dy * len * 0.55 + len * 0.42];
    out.push({ p: [b, ctl, tip], w: S.w * (0.75 + rnd() * 0.5), a: 0.85 + rnd() * 0.15 });
  }
  // soft clumps (mascara): 2–3 neighbours' tips drift a little together
  for (let k = 0; k < out.length; ) {
    const size = 2 + Math.floor(rnd() * 2);
    const grp = out.slice(k, k + size);
    const mx = grp.reduce((t, l) => t + l.p[2][0], 0) / grp.length, my = grp.reduce((t, l) => t + l.p[2][1], 0) / grp.length;
    for (const l of grp) l.p[2] = [l.p[2][0] + (mx - l.p[2][0]) * 0.25, l.p[2][1] + (my - l.p[2][1]) * 0.25];
    k += size;
  }
  const nl = Math.round(S.n * 0.4 * S.lower);
  for (let k = 0; k < nl; k++) {
    const u = 0.28 + (0.66 * (k + 0.2 + rnd() * 0.6)) / Math.max(1, nl);
    const len = 0.045 * (0.6 + 0.7 * u) * (0.8 + rnd() * 0.4) * (style === 'doll' ? 1.35 : 1);
    const [nx, ny] = norm(tLo, u, -1);
    const lean = (u - 0.3) * 0.6 + (rnd() - 0.5) * 0.15;
    const dx = nx * Math.cos(lean) - ny * Math.sin(lean), dy = ny * Math.cos(lean) + nx * Math.sin(lean);
    const b = [u, tLo(u) + 0.004];
    out.push({ p: [b, [b[0] + dx * len * 0.5, b[1] + dy * len * 0.5], [b[0] + dx * len, b[1] + dy * len - len * 0.12]], w: S.w * 0.55, a: 0.55 });
  }
  return out;
}

/** Eyeshadow levels for a style: nested bands (u0, u1, height function, strength), darker first. */
export function shadowBands(style: ShadowStyle, g: EyeGeo): { pts: number[][]; v: number }[] {
  const cap = (u: number, h: number) => Math.min(h, 0.82 * browGap(g, u));
  const bump = (u: number) => Math.pow(Math.max(0, Math.sin(Math.PI * Math.max(0, Math.min(1, (u + 0.08) / 1.22)))), 0.6);
  const levels = (u0: number, u1: number, H: (u: number) => number, n: number, v0: number, v1: number) =>
    Array.from({ length: n }, (_, i) => {
      const k = (i + 1) / n;
      return {
        pts: band(u0, u1, (u) => tUp(u) + cap(u, H(u) * k), (u) => tUp(u) - 0.02),
        v: v0 + (v1 - v0) * (i / Math.max(1, n - 1)),
      };
    }).reverse();
  switch (style) {
    case 'lid':
      return levels(-0.05, 1.12, (u) => 0.3 * bump(u), 3, 1, 0.55);
    case 'gradient':
      return levels(-0.05, 1.15, (u) => 0.5 * bump(u), 6, 1, 0.25);
    case 'smoky':
      return [
        ...levels(-0.05, 1.25, (u) => 0.46 * bump(u) + 0.06 * Math.max(0, u - 0.6), 5, 1, 0.35),
        { pts: band(0.15, 1.15, (u) => tLo(u) + 0.01, (u) => tLo(u) - 0.09 * smoothstep(0.15, 0.7, u)), v: 0.8 },
      ];
    case 'outer':
      return levels(0.45, 1.25, (u) => 0.42 * smoothstep(0.4, 0.95, u) * bump(u * 0.9 + 0.1), 4, 1, 0.4);
    case 'wash':
      return levels(-0.08, 1.15, (u) => 0.55 * bump(u), 4, 0.6, 0.2);
  }
}

// ───────────────────────────── masks ─────────────────────────────

interface FaceMakeup {
  rect: { x: number; y: number; w: number; h: number };
  fr: FaceFrame;
  eyes: EyeGeo[];
  skin: Raster | null;
  /** the face's inner part (no hair there but maybe bangs): blown-out shine in it is skin too */
  core: Raster | null;
  under: Raster | null;
  contour: Raster | null;
  high: Raster | null;
  shadow: Raster | null;
  lips: Raster | null;
  lipLine: Raster | null;
  lens: Raster | null;
  /** where the real lashes are (just above the upper lid, and under the lower one for some styles): mascara */
  lashBand: Raster | null;
}

const toXY = (g: EyeGeo, pts: number[][]) => pts.flatMap(([u, y]) => {
  const p = eyePoint(g, u, y);
  return [p.x, p.y];
});

function maskRaster(rect: FaceMakeup['rect'], fw: number) {
  const s = Math.min(1, 420 / Math.max(1, fw));
  return newRaster(Math.max(1, Math.ceil(rect.w * s)), Math.max(1, Math.ceil(rect.h * s)), rect.x, rect.y, s);
}

/** Lips by landmarks + colour: the band around the outline keeps the pixels redder than the skin around the mouth. */
/** A polygon scaled around its centroid along an axis (k1) and across it (k2). */
function scaleAxes(xy: number[], ax: Vec, k1: number, k2: number): number[] {
  let cx = 0, cy = 0;
  const n = xy.length / 2;
  for (let i = 0; i < xy.length; i += 2) (cx += xy[i], cy += xy[i + 1]);
  cx /= n;
  cy /= n;
  const out: number[] = [];
  for (let i = 0; i < xy.length; i += 2) {
    const dx = xy[i] - cx, dy = xy[i + 1] - cy;
    const a = dx * ax.x + dy * ax.y, b = -dx * ax.y + dy * ax.x;
    out.push(cx + ax.x * a * k1 - ax.y * b * k2, cy + ax.y * a * k1 + ax.x * b * k2);
  }
  return out;
}

function* lipsMaskSteps(f: Face, r: Raster, fw: number, img: Img, spread = 0): Generator<void, void> {
  // along the mouth (corner to corner) and across it
  const c0 = pt(f, LM.mouthRight), c1 = pt(f, LM.mouthLeft);
  const cl = Math.max(1e-3, Math.hypot(c1.x - c0.x, c1.y - c0.y));
  const ax = { x: (c1.x - c0.x) / cl, y: (c1.y - c0.y) / cl };
  // «Borde»: the whole outline a little smaller / bigger (more in height than in width)
  const outer = scaleAxes(polyOf(f, LIPS_OUTER), ax, 1 + 0.05 * spread, 1 + 0.24 * spread);
  // the open mouth's hole: narrower than the inner line so it never eats the corners (they stayed unpainted)
  const inner = scaleAxes(polyOf(f, LIPS_INNER), ax, 0.86, 1);
  const core = newRaster(r.w, r.h, r.x0, r.y0, r.s);
  // the whole lip inside its line is lip (shine included: it isn't red, and was left unpainted); colour only decides
  // the outermost rim
  fillPolygon(core, scaleAxes(outer, ax, 0.97, 0.9), 255);
  fillPolygon(core, scalePoly(inner, 1.12), 0, 'min');
  const bandR = newRaster(r.w, r.h, r.x0, r.y0, r.s);
  fillPolygon(bandR, scalePoly(outer, 1.07), 255); // a narrow band: the colour may only widen the outline a little
  fillPolygon(bandR, scalePoly(inner, 1.04), 0, 'min');
  const ring = newRaster(r.w, r.h, r.x0, r.y0, r.s);
  fillPolygon(ring, scalePoly(outer, 1.45), 255);
  fillPolygon(ring, scalePoly(outer, 1.2), 0, 'min');
  const red = (i: number) => {
    const x = Math.round(r.x0 + ((i % r.w) + 0.5) / r.s - img.x), y = Math.round(r.y0 + (Math.floor(i / r.w) + 0.5) / r.s - img.y);
    if (x < 0 || y < 0 || x >= img.w || y >= img.h) return 0;
    const q = (y * img.w + x) * 4, R = img.d[q], G = img.d[q + 1];
    return (R - G) / Math.max(12, R);
  };
  let sl = 0, nl = 0, ss = 0, ns = 0;
  for (let i = 0; i < r.data.length; i++) {
    if (core.data[i] > 200) (sl += red(i), nl++);
    else if (ring.data[i] > 200) (ss += red(i), ns++);
  }
  const qL = nl ? sl / nl : 0, qS = ns ? ss / ns : 0, d = qL - qS;
  if (d < 0.06) {
    // lips about the skin's colour (or dim light): the outline alone, a hair inside it in height so it never spills
    // over (the corners keep their full length)
    fillPolygon(r, scaleAxes(outer, ax, 1, 0.95), 255);
  } else {
    for (let i = 0; i < r.data.length; i++) {
      let v = core.data[i];
      if (bandR.data[i] && v < 255) v = Math.max(v, Math.round(255 * smoothstep(qS + 0.45 * d, qS + 0.8 * d, red(i))));
      r.data[i] = v;
    }
  }
  fillPolygon(r, scalePoly(inner, 1.04), 0, 'min');
  yield;
  yield* blurRasterSteps(r, Math.max(1, 0.004 * fw * r.s));
  // the soft edge falls inwards: anything past the outline fades out fast
  const lim = newRaster(r.w, r.h, r.x0, r.y0, r.s);
  fillPolygon(lim, scaleAxes(outer, ax, 1.04, 1.03), 255);
  yield* blurRasterSteps(lim, Math.max(1, 0.003 * fw * r.s));
  for (let i = 0; i < r.data.length; i++) r.data[i] = Math.round((r.data[i] * lim.data[i]) / 255);
}

/**
 * The lip liner's area for a style: «Perfilado» = a defined line on the lip's edge, «Por fuera» = the line drawn a
 * little over the natural edge (fuller lips), «Degradado» (ombré) = dark at the edge fading towards the middle,
 * «Coreano» = the colour in the middle fading out towards the edge, «Difuminado» = a soft, smudged outline.
 */
function* lipLinerMaskSteps(f: Face, r: Raster, fw: number, style: LipLinerStyle, width: number, spread: number): Generator<void, Raster> {
  const c0 = pt(f, LM.mouthRight), c1 = pt(f, LM.mouthLeft);
  const cl = Math.max(1e-3, Math.hypot(c1.x - c0.x, c1.y - c0.y));
  const ax = { x: (c1.x - c0.x) / cl, y: (c1.y - c0.y) / cl };
  const outer = scaleAxes(polyOf(f, LIPS_OUTER), ax, 1 + 0.05 * spread, 1 + 0.24 * spread);
  const hole = scaleAxes(polyOf(f, LIPS_INNER), ax, 0.86, 1.05);
  const w = 0.04 + 0.12 * width; // fraction of the lips' size
  const ring = (k0: number, k1: number, v: number) => {
    const t = newRaster(r.w, r.h, r.x0, r.y0, r.s);
    fillPolygon(t, scaleAxes(outer, ax, 1 + (k0 - 1) * 0.3, k0), 255);
    fillPolygon(t, scaleAxes(outer, ax, 1 + (k1 - 1) * 0.3, k1), 0, 'min');
    for (let i = 0; i < r.data.length; i++) r.data[i] = Math.max(r.data[i], Math.round((t.data[i] * v) / 255));
  };
  let blur = 0.004;
  switch (style) {
    case 'defined':
      ring(1.02, 1 - w, 255);
      break;
    case 'overline':
      ring(1.06 + w * 0.4, 1 - w * 0.6, 255);
      break;
    case 'soft':
      ring(1.04, 1 - w * 1.4, 220);
      blur = 0.014;
      break;
    case 'ombre':
      // nested rings, strong at the edge, fading to nothing towards the middle
      for (let k = 0; k < 6; k++) ring(1.02, 1 - (w * 2.4 * (k + 1)) / 6, Math.round(255 * (1 - k / 6)));
      blur = 0.01;
      break;
    case 'korean': {
      // the inner part of the lips: strongest at the mouth line, nothing at the outer edge
      for (let k = 0; k < 6; k++) {
        const t = newRaster(r.w, r.h, r.x0, r.y0, r.s);
        fillPolygon(t, scaleAxes(outer, ax, 1 - k * 0.03, 1 - (0.25 + w) * (k / 6)), 255);
        for (let i = 0; i < r.data.length; i++) r.data[i] = Math.max(r.data[i], Math.round((t.data[i] * (40 + k * 36)) / 255));
      }
      blur = 0.012;
      break;
    }
  }
  fillPolygon(r, hole, 0, 'min');
  yield* blurRasterSteps(r, Math.max(1, blur * fw * r.s));
  return r;
}

interface Img {
  d: Uint8ClampedArray;
  x: number;
  y: number;
  w: number;
  h: number;
}

const maskMemo = new Map<string, Raster>();
function* buildFaceSteps(f: Face, p: MakeupParams, img: Img, W: number, H: number, pixKey = 0): Generator<void, FaceMakeup> {
  const fr = faceFrame(f);
  const fw = fr.w;
  const m = 0.3 * fw;
  const x = Math.max(0, Math.floor(f.box.x - m)), y = Math.max(0, Math.floor(f.box.y - m));
  const rect = { x, y, w: Math.min(W, Math.ceil(f.box.x + f.box.w + m)) - x, h: Math.min(H, Math.ceil(f.box.y + f.box.h + m)) - y };
  const eyes = [eyeGeo(f, 'right', fr), eyeGeo(f, 'left', fr)];
  const R = () => maskRaster(rect, fw);
  // the geometric masks only depend on the face and a few settings: cached, so dragging a slider doesn't rebuild and
  // re-blur them on every frame (the lips mask also reads the colours, so it is not cached)
  const fkey = `${rect.x},${rect.y},${rect.w},${rect.h},${f.points[2].toFixed(1)},${f.points[3].toFixed(1)},${f.points[600].toFixed(1)},${f.points[601].toFixed(1)}`;
  const memo = (name: string, make: () => Raster) => {
    const k = `${fkey}|${name}`;
    let r = maskMemo.get(k);
    if (r) {
      // most recently used last: the masks of the look in use outlive the others (clearing all at 16 rebuilt every mask
      // and its resampled grids on each look tapped, ~0.1 s a look on a Galaxy S22)
      maskMemo.delete(k);
      maskMemo.set(k, r);
    } else {
      // was 48 and cleared whole: too much memory on phones / rebuilt everything
      while (maskMemo.size >= 24) maskMemo.delete(maskMemo.keys().next().value!);
      maskMemo.set(k, (r = make()));
      // a stable name for the native picture's map cache (nativeRetouch.ts mapId): same mask, same texture there
      (r as Raster & { mapKey?: string }).mapKey = k;
    }
    return r;
  };
  // memo with a mask made in steps (its blur: 20–50 ms in one go, S22)
  const memoS = function* (name: string, make: () => Generator<void, Raster>): Generator<void, Raster> {
    const hit = maskMemo.get(`${fkey}|${name}`);
    if (hit) return memo(name, () => hit);
    const r = yield* make();
    return memo(name, () => r);
  };
  const up = (k: number) => ({ x: -fr.down.x * k * fr.h, y: -fr.down.y * k * fr.h });
  const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
  const out: FaceMakeup = { rect, fr, eyes, skin: null, core: null, under: null, contour: null, high: null, shadow: null, lips: null, lipLine: null, lens: null, lashBand: null };
  const holes = (r: Raster) => {
    for (const e of [RIGHT_EYE, LEFT_EYE]) fillPolygon(r, scalePoly(polyOf(f, e), 1.08), 0, 'min');
  };
  if (num(p.foundation) > 0) {
    out.skin = yield* memoS('skin', function* () {
      const r = R();
      // a generous outline (the whole forehead up to ~hairline, a bit past the jaw): the skin's COLOUR decides the real
      // edge in the pixel pass, so it stops at the hair and the background instead of at a drawn line
      fillPolygon(r, scalePoly(foreheadOval(f, 1.7), 1.05), 255);
      // foundation goes up to the lash line (the eye itself stays out); brows and lips drop out by colour
      for (const e of [RIGHT_EYE, LEFT_EYE]) fillPolygon(r, scalePoly(polyOf(f, e), 1.06), 0, 'min');
      fillPolygon(r, scalePoly(polyOf(f, LIPS_OUTER), 1.08), 0, 'min');
      fillPolygon(r, scalePoly(polyOf(f, NOSE_BASE), 1.05), 120, 'mul');
      yield* blurRasterSteps(r, 0.035 * fw * r.s); // soft at the jaw (the neck is skin too); hairline / ears come from the colour
      return r;
    });
    out.core = memo('core', () => {
      const core = R();
      fillPolygon(core, scalePoly(foreheadOval(f, 0.6), 0.92), 255);
      return core;
    });
  }
  yield; // (one mask at a time: every product's masks in one go held the page ~320 ms, S22)
  if (num(p.concealer) > 0) {
    out.under = yield* memoS('under', function* () {
      const r = R();
      for (const g of eyes) fillPolygon(r, toXY(g, band(-0.02, 1.02, (u) => tLo(u) - 0.035, (u) => tLo(u) - 0.42 * Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, u * 0.9 + 0.05))), 0.7) - 0.04)), 255);
      holes(r);
      yield* blurRasterSteps(r, 0.03 * fw * r.s);
      return r;
    });
  }
  yield;
  if (num(p.contour) > 0) {
    out.contour = yield* memoS('contour', function* () {
      const r = R();
      for (const side of [-1, 1] as const) {
        const cheek = pt(f, side < 0 ? LM.rightCheekSide : LM.leftCheekSide);
        const mouth = pt(f, side < 0 ? LM.mouthRight : LM.mouthLeft);
        const inward = { x: fr.right.x * -side * 0.03 * fw, y: fr.right.y * -side * 0.03 * fw };
        const a = add(add(cheek, inward), { x: fr.down.x * 0.1 * fr.h, y: fr.down.y * 0.1 * fr.h });
        const b = add(lerp(a, mouth, 0.42), up(0.035));
        drawCapsule(r, a, b, 0.04 * fw, 210);
        // temples / forehead sides
        const temple = pt(f, side < 0 ? 54 : 284);
        drawBlob(r, add(temple, { x: fr.right.x * side * 0.02 * fw, y: fr.right.y * side * 0.02 * fw }), fr.down, 0.13 * fw, 0.09 * fw, 170);
        // nose sides
        const inner = pt(f, side < 0 ? LM.rightEyeInner : LM.leftEyeInner), wing = pt(f, side < 0 ? LM.rightWing : LM.leftWing);
        drawCapsule(r, lerp(pt(f, LM.betweenEyes), inner, 0.4), add(lerp(pt(f, LM.betweenEyes), wing, 0.85), up(0.02)), 0.014 * fw, 140);
      }
      // under the jaw line
      const jaw = [58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288].map((i) => pt(f, i));
      for (let i = 1; i < jaw.length; i++) drawCapsule(r, jaw[i - 1], jaw[i], 0.035 * fw, 150);
      const oval = R();
      fillPolygon(oval, scalePoly(polyOf(f, FACE_OVAL), 1.04), 255);
      for (let i = 0; i < r.data.length; i++) r.data[i] = Math.min(r.data[i], oval.data[i]);
      holes(r);
      yield* blurRasterSteps(r, 0.032 * fw * r.s);
      return r;
    });
  }
  yield;
  if (num(p.highlight) > 0 || (num(p.shimmer) > 0 && !num(p.shadow))) {
    out.high = yield* memoS('high', function* () {
      const r = R();
      for (const side of [-1, 1] as const) {
        const eb = pt(f, side < 0 ? LM.rightEyeBottom : LM.leftEyeBottom), cs = pt(f, side < 0 ? LM.rightCheekSide : LM.leftCheekSide);
        const c = add(lerp(eb, cs, 0.38), { x: fr.down.x * 0.055 * fr.h, y: fr.down.y * 0.055 * fr.h });
        drawBlob(r, c, { x: (cs.x - eb.x) / Math.hypot(cs.x - eb.x, cs.y - eb.y), y: (cs.y - eb.y) / Math.hypot(cs.x - eb.x, cs.y - eb.y) }, 0.14 * fw, 0.05 * fw, 230);
        const g = eyes[side < 0 ? 0 : 1];
        drawBlob(r, eyePoint(g, -0.06, 0.02), g.ax, 0.035 * fw, 0.025 * fw, 200); // inner corner
      }
      drawCapsule(r, pt(f, LM.betweenEyes), pt(f, LM.noseTop), 0.012 * fw, 200); // bridge
      drawBlob(r, add(pt(f, 0), up(0.018)), fr.right, 0.035 * fw, 0.012 * fw, 190); // cupid's bow
      drawBlob(r, add(pt(f, LM.chin), up(0.05)), fr.right, 0.05 * fw, 0.03 * fw, 150);
      holes(r);
      yield* blurRasterSteps(r, 0.02 * fw * r.s);
      return r;
    });
  }
  yield;
  if (num(p.shadow) > 0 || num(p.shimmer) > 0) {
    const style = num(p.shadow) > 0 ? (p.shadowStyle ?? 'lid') : 'lid';
    out.shadow = yield* memoS(`shadow:${style}`, function* () {
      const r = R();
      for (const g of eyes) for (const b of shadowBands(style, g)) fillPolygon(r, toXY(g, b.pts), Math.round(255 * b.v));
      for (const e of [RIGHT_EYE, LEFT_EYE]) fillPolygon(r, scalePoly(polyOf(f, e), 1.02), 0, 'min');
      for (const b of [RIGHT_BROW, LEFT_BROW]) fillPolygon(r, scalePoly(polyOf(f, b), 1.1), 0, 'min');
      yield* blurRasterSteps(r, 0.014 * fw * r.s);
      return r;
    });
  }
  yield;
  if (num(p.lips) > 0 || num(p.lipLiner) > 0) {
    const spread = Math.max(-1, Math.min(1, Number(p.lipSpread) || 0));
    // found by colour: cached per picture (pixKey) too
    out.lips = yield* memoS(`lips:${spread}:${pixKey}`, function* () {
      const r = R();
      yield* lipsMaskSteps(f, r, fw, img, spread);
      return r;
    });
    yield;
    if (num(p.lipLiner) > 0) {
      const st = p.lipLinerStyle ?? 'defined', wd = num(p.lipLinerWidth ?? 0.5);
      out.lipLine = yield* memoS(`lipline:${st}:${wd}:${spread}`, () => lipLinerMaskSteps(f, R(), fw, st, wd, spread));
    }
  }
  yield;
  if (num(p.lashes) > 0) {
    const lower = p.lashStyle === 'doll' || p.lashStyle === 'lower' || p.lashStyle === 'false';
    out.lashBand = yield* memoS(`lash:${lower}`, function* () {
      const r = R();
      for (const g of eyes) {
        fillPolygon(r, toXY(g, band(0.02, 1.05, (u) => tUp(u) + 0.03 + 0.12 * Math.sin(Math.PI * Math.min(1, u * 0.85 + 0.1)), (u) => tUp(u) - 0.018)), 255);
        if (lower) fillPolygon(r, toXY(g, band(0.2, 1.02, (u) => tLo(u) + 0.012, (u) => tLo(u) - 0.05)), 180);
      }
      yield* blurRasterSteps(r, Math.max(1, 0.004 * fw * r.s));
      return r;
    });
  }
  yield;
  if (num(p.lenses) > 0 && f.points.length >= 478 * 2) out.lens = yield* memoS('lens', function* () {
    const r = R();
    for (const [c0, ring, eye] of [[468, [469, 470, 471, 472], RIGHT_EYE], [473, [474, 475, 476, 477], LEFT_EYE]] as const) {
      const c = pt(f, c0);
      const rad = ring.reduce((s, i) => s + Math.hypot(pt(f, i).x - c.x, pt(f, i).y - c.y), 0) / 4;
      if (rad < 1) continue;
      const e = newRaster(r.w, r.h, r.x0, r.y0, r.s);
      fillPolygon(e, polyOf(f, eye), 255);
      const i0 = Math.max(0, Math.floor((c.x - rad - r.x0) * r.s)), i1 = Math.min(r.w - 1, Math.ceil((c.x + rad - r.x0) * r.s));
      const j0 = Math.max(0, Math.floor((c.y - rad - r.y0) * r.s)), j1 = Math.min(r.h - 1, Math.ceil((c.y + rad - r.y0) * r.s));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const d = Math.hypot(r.x0 + (i + 0.5) / r.s - c.x, r.y0 + (j + 0.5) / r.s - c.y) / rad;
          const v = (1 - smoothstep(0.85, 1.02, d)) * smoothstep(0.3, 0.42, d);
          const o = j * r.w + i;
          r.data[o] = Math.max(r.data[o], Math.round(v * e.data[o]));
        }
    }
    yield* blurRasterSteps(r, Math.max(1, 0.002 * fw * r.s));
    return r;
  });
  return out;
}

// ───────────────────────────── low frequencies ─────────────────────────────

/** Separable box blur (2 iterations) of one float channel, in place. */
function boxBlur(a: Float32Array, w: number, h: number, rad: number) {
  if (rad < 1) return;
  if (gpuBoxBlur(a, w, h, rad, 2, false)) return;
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

/** Most values in each of the makeup's maps (a bigger region gets one every few pixels). */
const MAP_PIXELS = 1_300_000;

/** RGBA pixels reduced k times, each the mean of its block. */
function shrink(d: Uint8ClampedArray, w: number, h: number, k: number, mw: number, mh: number) {
  const o = new Uint8ClampedArray(mw * mh * 4);
  for (let j = 0; j < mh; j++) {
    const y1 = Math.min(h, (j + 1) * k);
    for (let i = 0; i < mw; i++) {
      const x1 = Math.min(w, (i + 1) * k);
      let r = 0, g = 0, b = 0, c = 0;
      for (let y = j * k; y < y1; y++)
        for (let x = i * k, q = (y * w + x) * 4; x < x1; x++, q += 4) (r += d[q]), (g += d[q + 1]), (b += d[q + 2]), c++;
      const q = (j * mw + i) * 4;
      o[q] = r / c;
      o[q + 1] = g / c;
      o[q + 2] = b / c;
      o[q + 3] = 255;
    }
  }
  return o;
}

const rasterBoxes = new WeakMap<Raster, [number, number, number, number]>();
/** The box (region pixels: x0, y0, x1, y1) of what a mask covers. */
function rasterBox(r: Raster, img: { x: number; y: number }, w: number, h: number): [number, number, number, number] {
  let b = rasterBoxes.get(r);
  if (!b) {
    let i0 = r.w, j0 = r.h, i1 = -1, j1 = -1;
    for (let j = 0, q = 0; j < r.h; j++)
      for (let i = 0; i < r.w; i++, q++)
        if (r.data[q]) {
          if (i < i0) i0 = i;
          if (i > i1) i1 = i;
          if (j < j0) j0 = j;
          if (j > j1) j1 = j;
        }
    rasterBoxes.set(r, (b = [i0, j0, i1, j1]));
  }
  const [i0, j0, i1, j1] = b;
  const X = (i: number) => Math.max(0, Math.min(w, Math.round(r.x0 + i / r.s - img.x))), Y = (j: number) => Math.max(0, Math.min(h, Math.round(r.y0 + j / r.s - img.y)));
  return i1 < 0 ? [0, 0, 0, 0] : [X(i0 - 1), Y(j0 - 1), X(i1 + 2), Y(j1 + 2)];
}

/** The darkest lightness within `r` pixels, for the pixels of a box (see `minL`). */
function darkestRound(d: Uint8ClampedArray, w: number, h: number, [x0, y0, x1, y1]: [number, number, number, number], r: number) {
  const bw = x1 - x0, bh = y1 - y0;
  if (bw < 1 || bh < 1) return null;
  const ya = Math.max(0, y0 - r), yb = Math.min(h, y1 + r), tmp = new Float32Array(bw * (yb - ya)), a = new Float32Array(bw * bh);
  const line = new Float32Array(w);
  for (let y = ya; y < yb; y++) {
    const xa = Math.max(0, x0 - r), xb = Math.min(w, x1 + r);
    for (let x = xa, q = (y * w + xa) * 4; x < xb; x++, q += 4) line[x] = (0.3 * d[q] + 0.59 * d[q + 1] + 0.11 * d[q + 2]) / 255;
    for (let i = 0; i < bw; i++) {
      let m = 1;
      for (let x = Math.max(0, x0 + i - r), e = Math.min(w - 1, x0 + i + r); x <= e; x++) if (line[x] < m) m = line[x];
      tmp[(y - ya) * bw + i] = m;
    }
  }
  for (let j = 0; j < bh; j++)
    for (let y = Math.max(0, y0 + j - r) - ya, e = Math.min(h - 1, y0 + j + r) - ya; y <= e; y++)
      for (let i = 0, o = j * bw, q = y * bw; i < bw; i++, o++, q++) if (a[o] === 0 || tmp[q] < a[o] - 1) a[o] = tmp[q] + 1; // (+1: 0 = not set yet)
  for (let i = 0; i < a.length; i++) a[i] -= 1;
  return { a, x0, y0, w: bw, h: bh };
}

const hash = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

// ───────────────────────────── the pixel pass ─────────────────────────────

/**
 * makeupPixelsGL for a frame of a moving slider: puts the newest finished result (a frame or two old) and asks for this one; the
 * wait for the GPU on the spot was ~13 ms a frame on a Galaxy S22. The first frame waits.
 */
let laterPass: { key: string; done: Uint8Array | null; rect: number[]; job: MakeupJob | null } | null = null;
function pixelsLater(inp: Parameters<typeof makeupPixelsGL>[0]): boolean {
  const key = `${inp.imgX},${inp.imgY},${inp.w},${inp.h}`;
  if (laterPass?.key !== key) laterPass = { key, done: null, rect: [], job: null };
  const L = laterPass, got = L.job?.take();
  if (got) {
    if (got !== 'lost') (L.done = got.px), (L.rect = got.rect);
    L.job = null;
  }
  if (!L.done) {
    const ok = makeupPixelsGL(inp);
    if (ok) {
      const [x0, y0, x1, y1] = inp.rect, rw = x1 - x0;
      L.done = new Uint8Array(rw * (y1 - y0) * 4);
      L.rect = [...inp.rect];
      for (let y = y0; y < y1; y++) L.done.set(inp.d.subarray((y * inp.w + x0) * 4, (y * inp.w + x1) * 4), (y - y0) * rw * 4);
    }
    return ok;
  }
  if (!L.job) L.job = makeupPixelsJob(inp);
  // (another product came or went: its area isn't in the old result)
  if (L.rect.some((v, i) => v !== inp.rect[i])) return (L.done = null), (L.job = null), makeupPixelsGL(inp);
  const [x0, y0, x1, y1] = L.rect, rw = x1 - x0;
  for (let y = y0; y < y1; y++) inp.d.set(L.done.subarray((y - y0) * rw * 4, (y - y0 + 1) * rw * 4), (y * inp.w + x0) * 4);
  return true;
}
/**
 * makeupPixelsGL in steps: the maps interleaved ahead, then the pass, and its pixels taken once the GPU is done (a fence)
 * instead of waiting on the spot: the first pass of a photo held the page ~130 ms in one go (S22).
 */
function* gpuPassSteps(inp: Parameters<typeof makeupPixelsGL>[0]): Generator<void, boolean> {
  // run in one go (runSteps: a tap in Maquillaje, a save): a fence only changes between the browser's tasks, so asking
  // again in the same task never ends (it froze Maquillaje on a look's tap, 23 Dec): the read that waits, as before
  if (syncRuns > 0) return makeupPixelsGL(inp);
  yield* prepMakeupPass(inp);
  const job = makeupPixelsJob(inp);
  if (!job) return makeupPixelsGL(inp);
  const t0 = performance.now();
  let got = job.take();
  while (got === null) {
    // (never for ever: a runner that doesn't really pause, or a GPU that doesn't answer)
    if (performance.now() - t0 > 300) {
      job.drop();
      return makeupPixelsGL(inp);
    }
    yield;
    got = job.take();
  }
  if (got === 'lost') return makeupPixelsGL(inp);
  const [x0, y0, x1, y1] = got.rect, rw = x1 - x0;
  for (let j = 0; j < y1 - y0; j++) inp.d.set(got.px.subarray(j * rw * 4, (j + 1) * rw * 4), ((y0 + j) * inp.w + x0) * 4);
  return true;
}
/** Colour products on one face, in place on `img` (RGBA of the face's box). Pure: unit-tested. */
type PixelMemo = { lr?: Float32Array; lg?: Float32Array; lb?: Float32Array; skinMean?: number[]; light?: [number, number, number]; skinMap?: Float32Array; minL?: Float32Array };
const pixelMemo = new Map<string, PixelMemo>();
/** Tests / comparisons: the CPU makeup pass; every map at one value per pixel. */
export const makeupDebug = { forceCPU: false, fullMaps: false };
const upMemo = new WeakMap<Raster, Map<string, Float32Array>>();
/** Drops the cached masks and photo maps (after a full-size pass they can weigh hundreds of MB). */
export function forgetMakeupMemos() {
  maskMemo.clear();
  pixelMemo.clear();
  pixPassMemo = null;
  laterPass = null;
}
/**
 * `ref`: the same region of the photo BEFORE the skin / colour pass. The maps that only describe the photo (low
 * frequencies, the cheeks' colour, where the skin / lips / real lashes are) are read from it, so they stay the same
 * while a look's slider changes the smoothing and are computed once (smoothing hardly moves those low frequencies).
 */
export function makeupFacePixels(img: Img, face: Face, p: MakeupParams, light?: [number, number, number], ref?: Uint8ClampedArray) {
  return runSteps(makeupFacePixelsSteps(img, face, p, light, ref));
}
/** Drives a step generator to its end in one go (the sync form of the `*Steps` passes). */
export function runSteps<T>(g: Generator<void, T>): T {
  syncRuns++;
  try {
    for (;;) {
      const n = g.next();
      if (n.done) return n.value;
    }
  } finally {
    syncRuns--;
  }
}
/** steps being run in one go (runSteps): a step can't wait for the GPU between pauses there (see gpuPassSteps) */
let syncRuns = 0;
/**
 * makeupFacePixels in steps: it yields between its maps and every few rows of the pixel loop, so a full-size save can
 * pause (one 4.8 s freeze on a Galaxy S22 with every product on, Dec 2026). Same pixels as the sync form.
 */
function* makeupFacePixelsSteps(img: Img, face: Face, p: MakeupParams, light?: [number, number, number], ref?: Uint8ClampedArray, fullMaps = false, quick = false): Generator<void, { fm: FaceMakeup; light: [number, number, number]; skin: number[] }> {
  const s0 = ref && ref.length === img.d.length ? ref : img.d;
  let fp = 0;
  for (let i = 0; i < s0.length; i += 4 * 61) fp = (Math.imul(fp, 31) + s0[i] * 7 + s0[i + 1] * 3 + s0[i + 2]) | 0;
  const fm = yield* buildFaceSteps(face, p, { ...img, d: s0 }, img.x + img.w, img.y + img.h, fp);
  yield;
  const { w, h, d } = img;
  const fw = fm.fr.w;
  // a save-size region: the maps (blurred colours, masks: drawn ≤ 420 px across a face, `maskRaster`) at a step of `mk`
  // pixels; the GPU pass reads them smoothly in between. At one value per pixel they took seconds and ~50 bytes a pixel
  const mk = !fullMaps && !makeupDebug.fullMaps && !makeupDebug.forceCPU && w * h > MAP_PIXELS && makeupGLReady(Math.max(w, h)) ? Math.ceil(Math.sqrt(w * h / MAP_PIXELS)) : 1;
  const mw = Math.ceil(w / mk), mh = Math.ceil(h / mk);
  const n = mw * mh;
  /** the photo (0…255) at the maps' size: each value the mean of its pixels */
  const sm = mk > 1 ? shrink(s0, w, h, mk, mw, mh) : s0;
  // Everything derived only from the pixels (low frequencies, the cheeks' colour, the skin map, the mascara map) is
  // cached by a fingerprint of the region: dragging a makeup slider repaints with it instead of recomputing it.
  const ck = `${img.x},${img.y},${w},${h},${mk},${fp},${face.points[2].toFixed(1)},${face.points[601].toFixed(1)}`;
  let pc = pixelMemo.get(ck);
  if (!pc) {
    if (pixelMemo.size > 2) pixelMemo.clear(); // each entry is several face-size float maps: 7 of them piled up on phones
    pixelMemo.set(ck, (pc = {} as PixelMemo));
  }
  const memo = pc;
  // low frequencies (rgb), blurred at ~2.5 % of the face width
  if (!memo.lr) {
    const lr = new Float32Array(n), lg = new Float32Array(n), lb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      lr[i] = sm[i * 4] / 255;
      lg[i] = sm[i * 4 + 1] / 255;
      lb[i] = sm[i * 4 + 2] / 255;
    }
    const rad = Math.max(1, Math.round((0.025 * fw) / mk));
    yield;
    boxBlur(lr, mw, mh, rad);
    yield;
    boxBlur(lg, mw, mh, rad);
    yield;
    boxBlur(lb, mw, mh, rad);
    memo.lr = lr;
    memo.lg = lg;
    memo.lb = lb;
  }
  yield;
  const { lr, lg, lb } = memo as Required<PixelMemo>;
  // the light on this face: skin colour on the cheeks, exposure from its bright parts
  let L = light;
  let skinMean = [0.75, 0.58, 0.5];
  if (memo.skinMean) (skinMean = memo.skinMean), (L ??= memo.light);
  else {
    const r = newRaster(64, 64, img.x, img.y, 64 / Math.max(w, h));
    for (const side of ['right', 'left'] as const) {
      const g = fm.eyes[side === 'right' ? 0 : 1];
      fillPolygon(r, toXY(g, band(0.1, 0.9, (u) => tLo(u) - 0.35, (u) => tLo(u) - 0.8)), 255);
    }
    let sr = 0, sg = 0, sb = 0, k = 0;
    const lums: number[] = [];
    for (let j = 0; j < r.h; j++)
      for (let i = 0; i < r.w; i++) {
        if (r.data[j * r.w + i] < 128) continue;
        const x = Math.floor((i + 0.5) / r.s), y = Math.floor((j + 0.5) / r.s);
        if (x >= w || y >= h) continue;
        const q = y * w + x, ql = Math.floor(y / mk) * mw + Math.floor(x / mk);
        sr += lr[ql];
        sg += lg[ql];
        sb += lb[ql];
        k++;
        lums.push(0.3 * s0[q * 4] / 255 + 0.59 * s0[q * 4 + 1] / 255 + 0.11 * s0[q * 4 + 2] / 255);
      }
    let auto: [number, number, number] | undefined;
    if (k > 4) {
      skinMean = [sr / k, sg / k, sb / k];
      lums.sort((a, b) => a - b);
      auto = lightOf(skinMean, lums[Math.floor(lums.length * 0.95)] * 1.12);
      L ??= auto;
    }
    memo.skinMean = skinMean;
    memo.light = auto;
  }
  L ??= [1, 1, 1];
  // foundation: where this face's skin really is — each pixel (lightly blurred) against the cheeks' colour, the
  // answer smoothed so the edge is soft; hair, brows, background and lips fall out by themselves
  yield;
  let skinMap: Float32Array | null = memo.skinMap ?? null;
  if (!skinMap && num(p.foundation) > 0 && fm.skin) {
    const sr = new Float32Array(n), sg = new Float32Array(n), sb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sr[i] = sm[i * 4] / 255;
      sg[i] = sm[i * 4 + 1] / 255;
      sb[i] = sm[i * 4 + 2] / 255;
    }
    const r1 = Math.max(1, Math.round((0.005 * fw) / mk));
    yield;
    boxBlur(sr, mw, mh, r1);
    yield;
    boxBlur(sg, mw, mh, r1);
    yield;
    boxBlur(sb, mw, mh, r1);
    yield;
    skinMap = new Float32Array(n);
    const c3 = [0, 0, 0];
    for (let j = 0; j < mh; j++) {
      if (j && j % 64 === 0) yield;
      const Y = img.y + (j + 0.5) * mk;
      for (let i = 0; i < mw; i++) {
        const q = j * mw + i, X = img.x + (i + 0.5) * mk;
        if (sampleRaster(fm.skin, X, Y) <= 0) continue;
        c3[0] = sr[q];
        c3[1] = sg[q];
        c3[2] = sb[q];
        let like = skinLike(c3, skinMean);
        // blown-out shine (bright, almost colourless) inside the face is skin, whatever its tint
        if (like < 1 && fm.core) {
          const l3 = lum(c3), mx = Math.max(c3[0], c3[1], c3[2]), mn = Math.min(c3[0], c3[1], c3[2]);
          if (l3 > lum(skinMean) * 1.2 && (mx - mn) / Math.max(0.01, mx) < 0.32) like = Math.max(like, sampleRaster(fm.core, X, Y));
        }
        skinMap[q] = like;
      }
    }
    yield;
    boxBlur(skinMap, mw, mh, Math.max(1, Math.round((0.012 * fw) / mk)));
    memo.skinMap = skinMap;
  }
  const lit = (hex: string | undefined, fb: string) => rgbOf(hex, fb).map((v, c) => clamp01(v * L![c]));
  const P = {
    fd: num(p.foundation), cc: num(p.concealer), ct: num(p.contour), hl: num(p.highlight), sh: num(p.shadow), lp: num(p.lips),
    ll: num(p.lipLiner), ln: num(p.lenses), sm: num(p.shimmer),
  };
  const F = p.foundationColor ? lit(p.foundationColor, '#d9b49a') : skinMean;
  const CT = rgbOf(p.contourColor, MAKEUP_DEFAULTS.contourColor);
  const ctRatio = CT.map((v, c) => Math.min(1.1, v / REF_SKIN[c]));
  const HL = rgbOf(p.highlightColor, MAKEUP_DEFAULTS.highlightColor);
  const SH = lit(p.shadowColor, MAKEUP_DEFAULTS.shadowColor);
  const darkSh = p.shadowStyle === 'smoky' ? SH.map((v) => v * 0.55) : SH;
  const LP = lit(p.lipsColor, MAKEUP_DEFAULTS.lipsColor);
  // the liner: its own colour, else a deeper shade of the lipstick (the lipstick itself for the Korean gradient)
  const LL = p.lipLinerColor ? lit(p.lipLinerColor, '#7a3b4a') : p.lipLinerStyle === 'korean' ? LP : LP.map((v) => v * 0.6);
  const LN = lit(p.lensColor, MAKEUP_DEFAULTS.lensColor);
  const LA = lit(p.lashColor, MAKEUP_DEFAULTS.lashColor);
  const la = num(p.lashes);
  // mascara: the darkest value in a tiny neighbourhood (thicker lashes), only where the real lashes can be
  yield;
  let minL: Float32Array | null = mk === 1 && la > 0 && fm.lashBand ? (memo.minL ?? null) : null;
  // (reduced maps: full detail all the same, but only round the eyes)
  const lash = mk > 1 && la > 0 && fm.lashBand ? darkestRound(s0, w, h, rasterBox(fm.lashBand, img, w, h), Math.max(1, Math.round(Math.max(...fm.eyes.map((g) => g.ew)) * 0.012))) : null;
  if (mk === 1 && !minL && la > 0 && fm.lashBand) {
    const ew = Math.max(...fm.eyes.map((g) => g.ew));
    const r = Math.max(1, Math.round(ew * 0.012));
    const L0 = new Float32Array(n);
    for (let i = 0; i < n; i++) L0[i] = (0.3 * s0[i * 4] + 0.59 * s0[i * 4 + 1] + 0.11 * s0[i * 4 + 2]) / 255;
    const tmpL = new Float32Array(n);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let m = 1;
        for (let k = -r; k <= r; k++) m = Math.min(m, L0[j * w + Math.min(w - 1, Math.max(0, i + k))]);
        tmpL[j * w + i] = m;
      }
    minL = new Float32Array(n);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let m = 1;
        for (let k = -r; k <= r; k++) m = Math.min(m, tmpL[Math.min(h - 1, Math.max(0, j + k)) * w + i]);
        minL[j * w + i] = m;
      }
    memo.minL = minL;
  }
  yield;
  const SM = rgbOf(p.shimmerColor, MAKEUP_DEFAULTS.shimmerColor);
  const skinL = lum(skinMean);
  // glitter grid: big / dense enough to read on a phone (0.007 fw, 7 % cells was invisible on the S22, 26 dic 2026)
  const cell = Math.max(4, 0.011 * fw);
  const col = [0, 0, 0], low = [0, 0, 0];
  // each mask resampled to this region's pixels once (masks are cached objects): plain array reads in the loop
  const rk = `${img.x},${img.y},${w},${h},${mk}`;
  const grid = (r: Raster | null) => {
    if (!r) return null;
    let byKey = upMemo.get(r);
    if (!byKey) upMemo.set(r, (byKey = new Map()));
    let a = byKey.get(rk);
    if (!a) {
      a = new Float32Array(n);
      for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) a[j * mw + i] = sampleRaster(r, img.x + (i + 0.5) * mk, img.y + (j + 0.5) * mk);
      const mkey = (r as Raster & { mapKey?: string }).mapKey;
      if (mkey) (a as Float32Array & { mapKey?: string }).mapKey = `${mkey}|${rk}`;
      byKey.set(rk, a);
    }
    return a;
  };
  // one map per step (each is a face-size resample: ~0.1 s on a phone at save size)
  const gs: (Float32Array | null)[] = [];
  for (const [on, r] of [[P.fd, fm.skin], [P.cc, fm.under], [P.ct, fm.contour], [1, fm.high], [1, fm.shadow], [1, fm.lips], [P.ll, fm.lipLine], [P.ln, fm.lens], [minL || lash ? 1 : 0, fm.lashBand]] as const) {
    gs.push(on ? grid(r) : null);
    yield;
  }
  const [gSkin, gUnder, gCt, gHl, gSh, gLp, gLl, gLn, gLa] = gs;
  yield;
  // only where some product is (lipstick alone: the mouth, not the whole face to the GPU and back)
  let rx0 = w, ry0 = h, rx1 = 0, ry1 = 0;
  for (const [amt, r] of [[P.fd, fm.skin], [P.cc, fm.under], [P.ct, fm.contour], [P.hl + P.sm, fm.high], [P.sh + P.sm, fm.shadow], [P.lp + P.sm, fm.lips], [P.ll, fm.lipLine], [P.ln, fm.lens], [la, fm.lashBand]] as const) {
    if (!r || amt <= 0) continue;
    const b = rasterBox(r, img, w, h);
    (rx0 = Math.min(rx0, b[0])), (ry0 = Math.min(ry0, b[1])), (rx1 = Math.max(rx1, b[2])), (ry1 = Math.max(ry1, b[3]));
  }
  if (rx1 <= rx0 || ry1 <= ry0) rx0 = ry0 = rx1 = ry1 = 0;
  // the same loop as a WebGL2 shader (makeupGL.ts) for big regions; small ones (tiles) and no-GPU stay on the CPU.
  // With a map value per pixel, huge ones too: the shader needs every map interleaved into RGBA32F (16 bytes per pixel,
  // ×4 textures + their JS copies), ~1 GB for a 14.7 MP region and Android killed Leo (Galaxy S22, Dec 2026).
  const inp = {
      d, w, h, mk, mw, mh, lash, imgX: img.x, imgY: img.y, rect: [rx0, ry0, rx1, ry1] as [number, number, number, number], lr, lg, lb, skinMap, minL,
      g: [gSkin, gUnder, gCt, gHl, gSh, gLp, gLl, gLn, gLa],
      amt: [P.fd, P.cc, P.ct, P.hl, P.sh, P.lp, P.ll, P.ln, P.sm, la],
      skinL, finish: (p.lipFinish === 'matte' ? 1 : p.lipFinish === 'gloss' ? 2 : 0) as 0 | 1 | 2, cell, hash,
      col: { F, skinMean, ctR: ctRatio, HL, L, SH: darkSh, LP, LL, LN, LA, SM },
    };
  // (the native picture takes any size: a small region — Automático's light lips / blush — went to the CPU loop on every
  // frame, ~290 ms on the S22, and the whole frame fell back to the web)
  const gpuOk = !makeupDebug.forceCPU && (collectPass ? rx1 > rx0 && ry1 > ry0 : (rx1 - rx0) * (ry1 - ry0) > 40_000) && (mk > 1 || w * h <= 4_000_000);
  let onGPU = false;
  if (gpuOk) {
    // native picture (nativeRetouch.ts): only the pass's inputs are wanted, native draws it
    if (collectPass) (collectPass(inp), (onGPU = true));
    else if (quick) onGPU = pixelsLater(inp);
    else onGPU = yield* gpuPassSteps(inp);
  }
  // (the GPU went away in between: again with a value per pixel, for the loop)
  if (!onGPU && mk > 1) return yield* makeupFacePixelsSteps(img, face, p, light, ref, true);
  if (!onGPU)
  for (let j = ry0; j < ry1; j++) {
    if (j > ry0 && (j - ry0) % 16 === 0) yield;
    for (let i = rx0; i < rx1; i++) {
      const X = img.x + i + 0.5, Y = img.y + j + 0.5;
      const q = j * w + i;
      let mSkin = gSkin ? gSkin[q] : 0;
      const mUnder = gUnder ? gUnder[q] : 0;
      const mCt = gCt ? gCt[q] : 0, mHl = gHl ? gHl[q] : 0;
      const mSh = gSh ? gSh[q] : 0, mLp = gLp ? gLp[q] : 0, mLl = gLl ? gLl[q] : 0, mLn = gLn ? gLn[q] : 0;
      const mLa = gLa ? gLa[q] : 0;
      if (mSkin + mUnder + mCt + mHl + mSh + mLp + mLl + mLn + mLa < 0.003) continue;
      col[0] = d[q * 4] / 255;
      col[1] = d[q * 4 + 1] / 255;
      col[2] = d[q * 4 + 2] / 255;
      low[0] = lr[q];
      low[1] = lg[q];
      low[2] = lb[q];
      const shade = lum(col) / Math.max(0.03, lum(low));
      if (mSkin > 0 && skinMap) mSkin *= Math.min(1, skinMap[q] * 1.15);
      if (mSkin > 0) foundation(col, low, F, skinL, P.fd * mSkin);
      if (mUnder > 0) {
        // corrector: lifts the under-eye to the skin's lightness, towards its tone
        const a = P.cc * mUnder;
        const target = Math.max(lum(low), skinL * 1.04);
        setLum(skinMean, clamp01(target * Math.max(0.8, Math.min(1.25, shade))), tmp);
        for (let c = 0; c < 3; c++) col[c] += (tmp[c] - col[c]) * a * 0.7;
      }
      if (mCt > 0) {
        // stronger towards the top: low values stay soft, the maximum is a deep, clearly sculpted shade
        const a = Math.min(1.25, P.ct * (0.55 + 0.7 * P.ct)) * mCt;
        for (let c = 0; c < 3; c++) col[c] *= 1 + (ctRatio[c] - 1) * a;
      }
      if (mHl > 0 && P.hl > 0) {
        const a = P.hl * mHl * 0.38 * smoothstep(0.6, 1.1, shade);
        for (let c = 0; c < 3; c++) col[c] += (HL[c] * L[c] - col[c]) * a * Math.max(0, 1 - col[c] * 0.6);
      }
      if (mSh > 0 && P.sh > 0) pigment(col, shade, darkSh, P.sh * mSh * 0.82, 0.65);
      if (mLp > 0 && P.lp > 0) lipstick(col, shade, LP, P.lp * mLp, p.lipFinish ?? 'satin');
      if (mLl > 0) pigment(col, shade, LL, P.ll * mLl * 0.85, 0.6);
      if (mLa > 0 && minL) {
        // mascara on the lashes that are really there: pixels near something clearly darker than the skin around
        // take the lash colour at that darker value — lashes get darker and fuller, the skin between stays
        const ll = Math.max(0.05, lum(low)), mn = minL[q];
        const dark = smoothstep(0.08, 0.3, (ll - mn) / ll);
        if (dark > 0) {
          setLum(LA, Math.min(lum(col), mn * 0.55 + lum(LA) * 0.3), tmp);
          const a = la * mLa * dark * 0.85;
          for (let c = 0; c < 3; c++) col[c] += (tmp[c] - col[c]) * a;
        }
      }
      if (mLn > 0) {
        // coloured lenses: the iris's own pattern and the catch light stay
        const a = P.ln * mLn * (1 - smoothstep(0.65, 0.85, lum(col)));
        setLum(LN, clamp01(lum(col) * 1.25 + 0.04), tmp);
        for (let c = 0; c < 3; c++) col[c] += (tmp[c] - col[c]) * a * 0.85;
      }
      if (P.sm > 0) {
        // glitter on the lids / highlight / gloss: sparkles on a grid the size of the face
        const m = Math.max(mSh, mHl * 0.8, p.lipFinish === 'gloss' ? mLp * 0.5 : 0);
        if (m > 0) {
          const cx = Math.floor(X / cell), cy = Math.floor(Y / cell);
          const hv = hash(cx, cy);
          if (hv < 0.16) {
            const ox = (hash(cx + 7, cy) - 0.5) * 0.5 + 0.5, oy = (hash(cx, cy + 7) - 0.5) * 0.5 + 0.5;
            const dd = Math.hypot(X / cell - cx - ox, Y / cell - cy - oy);
            const k = Math.max(0, 1 - dd * 1.8) * P.sm * m * (0.9 + hv * 2);
            for (let c = 0; c < 3; c++) col[c] += (SM[c] - col[c]) * Math.min(1, k);
          }
          for (let c = 0; c < 3; c++) col[c] += (SM[c] - col[c]) * 0.16 * P.sm * m * (0.5 + 0.5 * smoothstep(0.6, 1.2, shade));
        }
      }
      d[q * 4] = clamp01(col[0]) * 255;
      d[q * 4 + 1] = clamp01(col[1]) * 255;
      d[q * 4 + 2] = clamp01(col[2]) * 255;
    }
  }
  return { fm, light: L!, skin: skinMean };
}

// ───────────────────────────── vector parts (liner, lashes, drawn liner) ─────────────────────────────

type Ctx = CanvasRenderingContext2D;

export function fillShape(ctx: Ctx, g: EyeGeo, shape: number[][]) {
  ctx.beginPath();
  shape.forEach(([u, y], i) => {
    const p = eyePoint(g, u, y);
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  });
  ctx.closePath();
  ctx.fill();
}

const css = (c: ArrayLike<number>) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

/** `under`: what is on `ctx` already, known by the caller — `true` when nothing round the eyes is see-through, or its pixels
 *  (RGBA, ctx's size), or a box (x0, y0, x1, y1) known to be opaque (true when the lash layer, inside the canvas, is in it).
 *  Then the lashes don't read back a canvas just drawn on to keep its transparency (5–20 ms on a phone). */
export function drawEyeVectors(ctx: Ctx, g: EyeGeo, p: MakeupParams, L: [number, number, number] = [1, 1, 1], under?: true | Uint8ClampedArray | [number, number, number, number]) {
  const lit = (hex: string | undefined, fb: string) => rgbOf(hex, fb).map((v, c) => clamp01(v * L[c]));
  const liner = num(p.liner);
  if (liner > 0) {
    ctx.fillStyle = css(lit(p.linerColor, MAKEUP_DEFAULTS.linerColor));
    // never inside the eye: clip to everything but the open eye
    const eyeClip = () => {
      ctx.beginPath();
      ctx.rect(-1e5, -1e5, 2e5, 2e5);
      [...g.up, ...[...g.lo].reverse()].forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
      ctx.clip('evenodd');
    };
    for (const s of linerShapes(p.linerStyle ?? 'classic')) {
      ctx.save();
      eyeClip();
      ctx.globalAlpha = liner * (s.soft ? 0.55 : 0.92);
      ctx.filter = `blur(${Math.max(0.5, g.ew * (s.soft ? 0.035 : 0.004))}px)`;
      fillShape(ctx, g, s.shape);
      ctx.restore();
    }
  }
  const lashes = num(p.lashes);
  if (lashes > 0) {
    // Every hair is multiplied onto a small WHITE layer round the eye, and that layer is multiplied onto the photo
    // once, with one blur: the same maths as multiplying each hair onto the photo (white × hair = hair), but one
    // blurred draw instead of hundreds — per-stroke filters cost seconds per frame on phones.
    const { x0, y0, lw, lh, blurPx, colour, key } = lashSpec(g, p, L);
    const hairs = (layer: HTMLCanvasElement, s: number) => drawLashHairs(layer, g, p, x0, y0, colour, s);
    // the blurred layer at full strength is made once; any strength is its power (faint hairs over each other multiply: their
    // logarithms add up), so no blur filter runs per frame (~7 ms on a phone). Every frame, the exact one and the save too:
    // what a moving slider shows (natively as well) is then the very picture that is kept (his wish, 21 Dec 2026)
    const quick = quickLashes(key, lw, lh, lashes, blurPx, (c) => hairs(c, 1));
    let layer = quick;
    if (!layer) hairs((layer = newCanvas(lw, lh)), lashes);
    // a box known to be opaque that holds the layer (where it is inside the canvas): nothing to keep
    if (Array.isArray(under)) {
      const W = ctx.canvas.width, H = ctx.canvas.height, [b0, b1, b2, b3] = under;
      under = Math.max(0, x0) >= b0 && Math.max(0, y0) >= b1 && Math.min(W, x0 + layer.width) <= b2 && Math.min(H, y0 + layer.height) <= b3 ? true : undefined;
    }
    // a see-through photo (Quitar fondo): the white layer would fill the empty background round the eye, so what is there
    // keeps its own transparency
    const keep = under === true ? null : newCanvas(layer.width, layer.height);
    if (keep && under && under !== true) {
      const W = ctx.canvas.width, H = ctx.canvas.height, k = new ImageData(keep.width, keep.height), a = k.data, u = under;
      for (let j = 0; j < keep.height; j++) {
        const Y = y0 + j;
        if (Y < 0 || Y >= H) continue;
        for (let i = 0; i < keep.width; i++) {
          const X = x0 + i;
          if (X >= 0 && X < W) a[(j * keep.width + i) * 4 + 3] = u[(Y * W + X) * 4 + 3];
        }
      }
      keep.getContext('2d')!.putImageData(k, 0, 0);
    } else keep?.getContext('2d', { willReadFrequently: true })!.drawImage(ctx.canvas, -x0, -y0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, layer.width, layer.height);
    ctx.clip();
    ctx.globalCompositeOperation = 'multiply';
    if (!quick) ctx.filter = `blur(${blurPx}px)`;
    ctx.drawImage(layer, x0, y0);
    ctx.filter = 'none';
    if (keep) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(keep, x0, y0);
    }
    ctx.restore();
  }
  const art = num(p.eyeArt ?? 1);
  if (art > 0 && p.eyeArtStrokes?.length) drawEyeArt(ctx, g, p.eyeArtStrokes, art, (c) => css(lit(c, MAKEUP_DEFAULTS.linerColor)));
}

// ───────────────────────────── «Dibujar delineado»: the user's own strokes ─────────────────────────────

/** The lash hairs at strength `s` multiplied onto a white layer whose corner is (x0, y0) of the picture. */
/** The lash layer of an eye: where it lies, its blur, colour and cache key (drawEyeVectors, warmLashesSteps). */
function lashSpec(g: EyeGeo, p: MakeupParams, L: [number, number, number]) {
  const pts = [...g.up, ...g.lo];
  const pad = g.ew * 0.9;
  const x0 = Math.floor(Math.min(...pts.map((q) => q.x)) - pad), y0 = Math.floor(Math.min(...pts.map((q) => q.y)) - pad);
  const x1 = Math.ceil(Math.max(...pts.map((q) => q.x)) + pad), y1 = Math.ceil(Math.max(...pts.map((q) => q.y)) + pad);
  const lw = Math.max(1, x1 - x0), lh = Math.max(1, y1 - y0), blurPx = Math.max(0.35, g.ew * 0.004);
  const colour = css(rgbOf(p.lashColor, MAKEUP_DEFAULTS.lashColor).map((v, c) => clamp01(v * L[c])));
  return { x0, y0, lw, lh, blurPx, colour, key: `${x0},${y0},${lw},${lh},${colour},${p.lashStyle},${g.ew}` };
}
/**
 * The lash layers of a face's two eyes made ahead, a few hairs per step (each batch drawn for real by a 1-pixel read of
 * a software canvas): all the hairs were drawn at once when the layer was first read, ~135–150 ms on a Galaxy S22.
 */
function* warmLashesSteps(f: Face, fr: ReturnType<typeof faceFrame>, p: MakeupParams, L: [number, number, number]): Generator<void, void> {
  if (!(num(p.lashes) > 0)) return;
  for (const side of ['right', 'left'] as const) {
    const g = eyeGeo(f, side, fr), sp = lashSpec(g, p, L);
    if (lashLogs.has(sp.key)) continue;
    const raw = newCanvas(sp.lw, sp.lh);
    raw.getContext('2d', { willReadFrequently: true });
    yield* drawLashHairsSteps(raw, g, p, sp.x0, sp.y0, sp.colour, 1, true);
    keepLashLog(sp.key, lashLogFrom(raw, sp.lw, sp.lh, sp.blurPx));
    yield;
  }
}
function drawLashHairs(layer: HTMLCanvasElement, g: EyeGeo, p: MakeupParams, x0: number, y0: number, colour: string, s = 1) {
  const it = drawLashHairsSteps(layer, g, p, x0, y0, colour, s, false);
  while (!it.next().done);
}
/** `flush`: a step every few hairs, each batch drawn for real (a 1-pixel read) before it */
function* drawLashHairsSteps(layer: HTMLCanvasElement, g: EyeGeo, p: MakeupParams, x0: number, y0: number, colour: string, s: number, flush: boolean): Generator<void, void> {
  const ctx = layer.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, layer.width, layer.height);
  ctx.translate(-x0, -y0);
  ctx.save();
  ctx.strokeStyle = colour;
  ctx.lineCap = 'round';
  // multiplied onto the photo (they darken, the catch lights stay), softened like the photo, natural ones lighter
  // (mascara on the real lashes does most of that look)
  ctx.globalCompositeOperation = 'multiply';
  const base = (p.lashStyle ?? 'natural') === 'natural' ? 0.6 : 0.88;
  let n = 0;
  for (const l of lashCurves(p.lashStyle ?? 'natural')) {
    if (flush && ++n % 16 === 0) {
      ctx.getImageData(0, 0, 1, 1);
      yield;
    }
    const [a, c, t] = l.p.map(([u, y]) => eyePoint(g, u, y));
    // tapered: three segments of the curve, thinner towards the tip
    const at = (k: number) => ({
      x: (1 - k) * (1 - k) * a.x + 2 * (1 - k) * k * c.x + k * k * t.x,
      y: (1 - k) * (1 - k) * a.y + 2 * (1 - k) * k * c.y + k * k * t.y,
    });
    for (let k = 0; k < 3; k++) {
      const p0 = at(k / 3), p1 = at((k + 0.5) / 3), p2 = at((k + 1) / 3);
      ctx.globalAlpha = s * base * (l.a ?? 1) * [1, 0.72, 0.4][k]; // thinner and fainter towards the tip
      ctx.lineWidth = Math.max(0.9 - k * 0.2, l.w * g.ew * (1 - k * 0.32));
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(2 * p1.x - (p0.x + p2.x) / 2, 2 * p1.y - (p0.y + p2.y) / 2, p2.x, p2.y);
      ctx.stroke();
    }
  }
  // mascara also darkens the lash line a little
  ctx.globalAlpha = (g.ew < 90 ? 0.6 : 0.4) * s;
  ctx.fillStyle = ctx.strokeStyle;
  fillShape(ctx, g, band(0.04, 1, (u) => tUp(u) + 0.008, (u) => tUp(u) - 0.008));
  ctx.restore();
}

/** blurred lash layers at full strength, as logarithms (a few: two eyes, maybe two faces) */
const lashLogs = new Map<string, Float32Array>();
const lashOut = new Map<string, { c: HTMLCanvasElement; id: ImageData }>();
/** the lash layer at strength `s` from its blurred full-strength one (made by `draw` once): white × hairs^s */
function quickLashes(key: string, w: number, h: number, s: number, blurPx: number, draw: (c: HTMLCanvasElement) => void): HTMLCanvasElement {
  const lg = lashLog(key, w, h, blurPx, draw);
  let o = lashOut.get(key);
  if (!o) lashOut.set(key, (o = { c: newCanvas(w, h), id: new ImageData(w, h) }));
  const d = o.id.data;
  for (let i = 0, n = w * h; i < n; i++) {
    for (let c = 0; c < 3; c++) d[i * 4 + c] = 255 * Math.exp(lg[i * 3 + c] * s);
    d[i * 4 + 3] = 255;
  }
  o.c.getContext('2d')!.putImageData(o.id, 0, 0);
  return o.c;
}
/** the blurred lash layer at full strength as logarithms (made once per key) */
function lashLog(key: string, w: number, h: number, blurPx: number, draw: (c: HTMLCanvasElement) => void): Float32Array {
  let lg = lashLogs.get(key);
  if (!lg) {
    const raw = newCanvas(w, h);
    draw(raw);
    keepLashLog(key, (lg = lashLogFrom(raw, w, h, blurPx)));
  }
  return lg;
}
function lashLogFrom(raw: HTMLCanvasElement, w: number, h: number, blurPx: number): Float32Array {
  const bl = newCanvas(w, h), b = bl.getContext('2d', { willReadFrequently: true })!;
  b.fillStyle = '#fff';
  b.fillRect(0, 0, w, h);
  b.filter = `blur(${blurPx}px)`;
  b.drawImage(raw, 0, 0);
  const d = b.getImageData(0, 0, w, h).data;
  const lg = new Float32Array(w * h * 3);
  for (let i = 0, n = w * h; i < n; i++) for (let c = 0; c < 3; c++) lg[i * 3 + c] = Math.log(Math.max(1, d[i * 4 + c]) / 255);
  return lg;
}
function keepLashLog(key: string, lg: Float32Array) {
  if (lashLogs.size > 3) lashLogs.clear(), lashOut.clear();
  lashLogs.set(key, lg);
}

/** One eye layer of a slider frame for the native picture (step 2c): liner coverage (one shape per channel) or lash logs. */
export interface EyeLayer { key: string; kind: 0 | 1 | 2 | 3 | 4 | 5; x: number; y: number; w: number; h: number; amt: number; C: number[]; ks: number[]; dense: () => Float32Array }
const linerCov = new Map<string, Float32Array>();
/**
 * The liner and lashes of both eyes for the native picture: what drawEyeVectors draws, prepared once (liner: each shape's
 * blurred coverage, already clipped off the eye; lashes: quickLashes' log layer), mixed there at the frame's strength.
 * `f` at the picture's size. («Dibujar delineado» strokes are not native yet.)
 */
export function eyeLayers(f: Face, p: MakeupParams, L: [number, number, number]): EyeLayer[] {
  const out: EyeLayer[] = [], fr = faceFrame(f);
  const lit = (hex: string | undefined, fb: string) => rgbOf(hex, fb).map((v, c) => clamp01(v * L[c]));
  const liner = num(p.liner), lashes = num(p.lashes);
  for (const side of ['right', 'left'] as const) {
    const g = eyeGeo(f, side, fr), pts = [...g.up, ...g.lo];
    const pad = g.ew * 0.9;
    const x0 = Math.floor(Math.min(...pts.map((q) => q.x)) - pad), y0 = Math.floor(Math.min(...pts.map((q) => q.y)) - pad);
    const x1 = Math.ceil(Math.max(...pts.map((q) => q.x)) + pad), y1 = Math.ceil(Math.max(...pts.map((q) => q.y)) + pad);
    const lw = Math.max(1, x1 - x0), lh = Math.max(1, y1 - y0);
    if (liner > 0) {
      const shapes = linerShapes(p.linerStyle ?? 'classic').slice(0, 4);
      const key = `liner|${x0},${y0},${lw},${lh},${p.linerStyle},${g.ew}`;
      out.push({
        key, kind: 0, x: x0, y: y0, w: lw, h: lh, amt: liner, C: lit(p.linerColor, MAKEUP_DEFAULTS.linerColor), ks: shapes.map((s) => (s.soft ? 0.55 : 0.92)),
        dense: () => {
          let d = linerCov.get(key);
          if (!d) {
            d = new Float32Array(lw * lh * 4);
            shapes.forEach((s, k) => {
              const c = newCanvas(lw, lh), x = c.getContext('2d', { willReadFrequently: true })!;
              x.translate(-x0, -y0);
              x.beginPath();
              x.rect(-1e5, -1e5, 2e5, 2e5);
              [...g.up, ...[...g.lo].reverse()].forEach((q, i) => (i ? x.lineTo(q.x, q.y) : x.moveTo(q.x, q.y)));
              x.closePath();
              x.clip('evenodd');
              x.filter = `blur(${Math.max(0.5, g.ew * (s.soft ? 0.035 : 0.004))}px)`;
              x.fillStyle = '#fff';
              fillShape(x, g, s.shape);
              const a = x.getImageData(0, 0, lw, lh).data;
              for (let i = 0; i < lw * lh; i++) d![i * 4 + k] = a[i * 4 + 3] / 255;
            });
            if (linerCov.size > 7) linerCov.clear();
            linerCov.set(key, d);
          }
          return d;
        },
      });
    }
    if (lashes > 0) {
      const colour = css(lit(p.lashColor, MAKEUP_DEFAULTS.lashColor)), blurPx = Math.max(0.35, g.ew * 0.004);
      const key = `${x0},${y0},${lw},${lh},${colour},${p.lashStyle},${g.ew}`;
      out.push({
        key: `lash|${key}`, kind: 1, x: x0, y: y0, w: lw, h: lh, amt: lashes, C: [0, 0, 0], ks: [],
        dense: () => {
          // the same layer drawEyeVectors makes (hairs at full strength on white), as RGBA logs
          const lg = lashLog(key, lw, lh, blurPx, (c) => drawLashHairs(c, g, p, x0, y0, colour)), d = new Float32Array(lw * lh * 4);
          for (let i = 0; i < lw * lh; i++) for (let c = 0; c < 3; c++) d[i * 4 + c] = lg[i * 3 + c];
          return d;
        },
      });
    }
    // «Dibujar delineado»: the drawn strokes' layer at full strength, laid over at the strength (as drawEyeArt)
    const eart = num(p.eyeArt ?? 1);
    if (eart > 0 && p.eyeArtStrokes?.length) {
      const l = artLayer(`eye|${side}`, g, p.eyeArtStrokes, (c) => css(lit(c, MAKEUP_DEFAULTS.linerColor)), L);
      if (l) out.push({ ...l, amt: eart });
    }
  }
  // «Dibujar labios» strokes drawn with the liner engine (after the eyes, as applyMakeupSteps)
  const lipNew = lipArtOn(p) ? p.lipArtStrokes!.filter(isLipArt) : [];
  if (lipNew.length) {
    const mg = mouthGeo(f);
    const l = artLayer('lips', mg, lipNew as EyeStroke[], (c) => litCss(c, L), L);
    // kind 5: put on as lipstick over the lips' own relief (RetouchView EYE shader), like the web's drawEyeArt
    if (l) out.push({ ...l, kind: 5, ks: [lipLowR(mg), ['satin', 'matte', 'gloss'].indexOf(handLipFinish(lipNew))], amt: num(p.lipArt ?? 1) });
  }
  return out;
}
const artLayerIds = new WeakMap<object, number>();
let artLayerSeq = 0;

/**
 * «Maquillar a mano» brush strokes, «Dibujar labios» pencil / fill strokes and the eraser for the native picture (as the
 * end of applyMakeupSteps): kind 3 = a colour layer laid on with pigment() over the frame's blurred lightness (radius
 * `ks[0]`), at strength `amt` (the brush and the lip strokes: one layer each, so either slider only scales its own);
 * kind 4 = the eraser's mask, the pre-makeup picture back where it rubbed. `faces` at W × H. Made once per strokes.
 */
const paintMemo = new Map<string, Uint8ClampedArray>();
export function paintLayers(faces: readonly Face[], p: MakeupParams, W: number, H: number, L: number[]): EyeLayer[] {
  const out: EyeLayer[] = [], rad = Math.max(1, Math.round(0.006 * W));
  const add = (name: string, strokes: PaintStroke[], erase: boolean, amt: number, src: object) => {
    if (!strokes.length || amt <= 0) return;
    const box = strokesBox(strokes, W, H);
    if (box.w <= 0 || box.h <= 0) return;
    let sid = artLayerIds.get(src);
    if (!sid) artLayerIds.set(src, (sid = ++artLayerSeq));
    const key = `${name}|${sid}|${strokes.length}|${W}x${H}|${box.x},${box.y},${box.w},${box.h}|${faces.map((f) => `${f.points[0]},${f.points[1]}`)}`;
    out.push({
      key, kind: erase ? 4 : 3, x: box.x, y: box.y, w: box.w, h: box.h, amt, C: [L[0], L[1], L[2]], ks: [rad],
      dense: () => {
        let px = paintMemo.get(key);
        if (!px) {
          if (paintMemo.size > 6) paintMemo.clear();
          paintMemo.set(key, (px = paintLayer(W, H, strokes, erase, box)));
        }
        const d = new Float32Array(px.length);
        for (let i = 0; i < px.length; i++) d[i] = px[i] / 255;
        return d;
      },
    });
  };
  const all = p.paintStrokes ?? [];
  // the brush at its own opacities (the «Pintura» strength scales the whole layer)
  add('paint', all.filter((s) => !s.e), false, paintOn(p) ? num(p.paint ?? 1) : 0, all);
  // the drawn lips: from mouth space onto each face, painted like the brush (a pencil line is narrower and denser)
  const lip: PaintStroke[] = [];
  if (lipArtOn(p))
    for (const f of faces) {
      const mf = mouthFrame(f);
      for (const ls of p.lipArtStrokes!) {
        if (isLipArt(ls)) continue;
        const pts: number[] = [];
        for (let i = 0; i < ls.pts.length; i += 2) {
          const q = mf.from(ls.pts[i], ls.pts[i + 1]);
          pts.push(q.x / W, q.y / H);
        }
        lip.push({ c: ls.c, r: (ls.w * mf.mw) / 2 / W, o: ls.k === 'line' ? 0.9 : 0.75, pts });
      }
    }
  add('lips', lip, false, lipArtOn(p) ? num(p.lipArt ?? 1) : 0, p.lipArtStrokes ?? lip);
  add('erase', all.filter((s) => s.e), true, 1, all);
  return out;
}
const artLayerMemo = new Map<string, ReturnType<typeof eyeArtLayer>>();
/** a drawn-strokes layer as an eye layer of kind 2 (straight RGBA as floats), keyed by the strokes and the geometry */
function artLayer(name: string, g: EyeGeo, strokes: EyeStroke[], colour: (hex: string) => string, L: number[]): Omit<EyeLayer, 'amt'> | null {
  let sid = artLayerIds.get(strokes);
  if (!sid) artLayerIds.set(strokes, (sid = ++artLayerSeq));
  const o = eyePoint(g, 0, 0), mk = `${name}|${sid}|${strokes.length}|${g.ew.toFixed(2)}|${o.x.toFixed(1)},${o.y.toFixed(1)}|${L}`;
  // drawn once per strokes / geometry / light (a moving slider only changes the strength)
  if (!artLayerMemo.has(mk)) {
    if (artLayerMemo.size > 8) artLayerMemo.clear();
    artLayerMemo.set(mk, eyeArtLayer(g, strokes, colour));
  }
  const l = artLayerMemo.get(mk);
  if (!l) return null;
  const w = l.layer.width, h = l.layer.height;
  return {
    key: mk, kind: 2, x: Math.round(l.x0), y: Math.round(l.y0), w, h, C: [0, 0, 0], ks: [],
    dense: () => {
      const px = l.layer.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data, d = new Float32Array(w * h * 4);
      for (let i = 0; i < d.length; i++) d[i] = px[i] / 255;
      return d;
    },
  };
}

let grain: HTMLCanvasElement | null = null;
export { grainTile, shade };
/** A small tile of random holes: what makes a pencil line grainy. */
function grainTile() {
  if (grain) return grain;
  grain = document.createElement('canvas');
  grain.width = grain.height = 64;
  const x = grain.getContext('2d')!, d = x.createImageData(64, 64);
  let r = 12345;
  for (let i = 0; i < d.data.length; i += 4) {
    r = (r * 16807) % 2147483647;
    d.data[i + 3] = (r % 1000) / 1000 < 0.35 ? 150 + (r % 100) : 0;
  }
  x.putImageData(d, 0, 0);
  return grain;
}

/** Width factor of point i: what the hand gave (ws; lifting the pen fast already thins the end) × a taper at the start. */
function strokeWidths(pts: Vec[], ws: number[] | undefined, taper: number): number[] {
  const n = pts.length, len = [0];
  for (let i = 1; i < n; i++) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const t = taper; // not tied to the whole length: the live preview doesn't know it
  return pts.map((_, i) => {
    const e = t > 0 ? Math.min(1, len[i] / t) : 1; // the start only: the end is unknown while drawing (live = photo)
    return (ws?.[i] ?? 1) * (0.25 + 0.75 * Math.sqrt(Math.max(0, e)));
  });
}

/** A stroke of varying width as one filled shape (discs at the points + the quads between them). */
function fillVarStroke(ctx: Ctx, pts: Vec[], r: number[]) {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    ctx.moveTo(pts[i].x + r[i], pts[i].y);
    ctx.arc(pts[i].x, pts[i].y, r[i], 0, Math.PI * 2);
  }
  ctx.fill();
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, nx = -dy / d, ny = dx / d;
    ctx.beginPath();
    ctx.moveTo(a.x + nx * r[i - 1], a.y + ny * r[i - 1]);
    ctx.lineTo(b.x + nx * r[i], b.y + ny * r[i]);
    ctx.lineTo(b.x - nx * r[i], b.y - ny * r[i]);
    ctx.lineTo(a.x - nx * r[i - 1], a.y - ny * r[i - 1]);
    ctx.fill();
  }
}

/** Lighter / darker version of a css rgb() colour. */
const shade = (rgb: string, k: number) =>
  rgb.replace(/\d+/g, (v) => String(Math.round(k > 0 ? +v + (255 - +v) * k : +v * (1 + k))));

/** The light the makeup is lit with on this face of this picture (what applyMakeupSteps computes): live strokes use it. */
export function faceLightOn(canvas: HTMLCanvasElement, face: Face): [number, number, number] {
  const W = canvas.width, H = canvas.height;
  const f = scaleFace(face, W, H);
  const m = 0.3 * faceFrame(f).w;
  const x = Math.max(0, Math.floor(f.box.x - m)), y = Math.max(0, Math.floor(f.box.y - m));
  const w = Math.min(W, Math.ceil(f.box.x + f.box.w + m)) - x, h = Math.min(H, Math.ceil(f.box.y + f.box.h + m)) - y;
  if (w < 4 || h < 4) return [1, 1, 1];
  const id = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, w, h);
  return makeupFacePixels({ d: id.data, x, y, w, h }, f, { lips: 0 }, undefined).light;
}
/** A liner colour lit by `L`, as css (what drawEyeVectors paints). */
export const litCss = (hex: string, L: [number, number, number]) => css(rgbOf(hex, MAKEUP_DEFAULTS.linerColor).map((v, c) => clamp01(v * L[c])));

/** Top-left of the layer the drawn liner is painted on (the pencil grain starts there). */
function artLayerOrigin(g: EyeGeo): [number, number] {
  const corners = [eyePoint(g, -0.9, -1.4), eyePoint(g, 1.9, -1.4), eyePoint(g, -0.9, 1.6), eyePoint(g, 1.9, 1.6)];
  return [Math.floor(Math.min(...corners.map((c) => c.x))), Math.floor(Math.min(...corners.map((c) => c.y)))];
}
/** The glitter's random seed: from where the stroke starts (the same sparkles live and on the photo). */
const glitterSeed = (s: EyeStroke) => 9301 + (Math.abs(Math.round(s.pts[0] * 7919 + s.pts[1] * 104729)) % 100000) * 49297;
/** Constants shared by the engine and the live preview of a stroke. */
export const ART_ALPHA: Record<ArtKind, number> = { liquid: 0.95, gel: 1, pencil: 0.75, glitter: 0.45, smoky: 0.5, smudge: 1, erase: 1, lipstick: 0.72, matte: 0.9, gloss: 0.5, liner: 0.85, tint: 0.38 };
export const ART_BLUR: Record<ArtKind, number> = { liquid: 0.0025, gel: 0.0025, pencil: 0.006, glitter: 0.004, smoky: 0.03, smudge: 0, erase: 0, lipstick: 0.006, matte: 0.004, gloss: 0.008, liner: 0.004, tint: 0.03 };
export const ART_WIDTH: Record<ArtKind, number> = { liquid: 1, gel: 1.15, pencil: 1, glitter: 1, smoky: 1.6, smudge: 2.2, erase: 1.4, lipstick: 1, matte: 1, gloss: 1.05, liner: 1, tint: 1.4 };
/** start taper (eye / mouth widths), grainy (pencil), and the wet shine's strength (0 = none) */
const ART_TAPER: Record<ArtKind, number> = { liquid: 0.12, gel: 0.12, pencil: 0.04, liner: 0.04, glitter: 0, smoky: 0, smudge: 0, erase: 0, lipstick: 0, matte: 0, gloss: 0, tint: 0 };
const artGrain = (k: ArtKind) => k === 'pencil' || k === 'liner';
const ART_SHINE: Partial<Record<ArtKind, number>> = { gel: 0.35, gloss: 0.7 };
/** Shine colour: the line's colour lightened (gloss: nearly white). */
const artShineColour = (k: ArtKind, c: string) => shade(c, k === 'gloss' ? 0.8 : 0.55);

/** The mouth as an «eye» for the drawing engine: a straight frame (eyePoint is plain affine on it), u 0…1 corner to
 *  corner, y up in mouth widths. */
export function mouthGeo(f: Face): EyeGeo {
  const mf = mouthFrame(f);
  const ax = mf.ax, upDir = { x: ax.y, y: -ax.x }, ew = mf.mw;
  const I = { x: mf.c.x - ax.x * 0.5 * ew, y: mf.c.y - ax.y * 0.5 * ew };
  const curve = (t: (u: number) => number) =>
    Array.from({ length: 25 }, (_, k) => {
      const u = k / 24;
      return { x: I.x + (ax.x * u + upDir.x * t(u)) * ew, y: I.y + (ax.y * u + upDir.y * t(u)) * ew };
    });
  const up = curve(tUp), lo = curve(tLo);
  return { up, lo, brow: up, I, O: up[24], ax, upDir, ew };
}

/** New hand-drawn eye / lip strokes over an already rendered face, the way `applyMakeup` draws them (they are its last things). */
export function drawNewHandArt(ctx: Ctx, f: Face, p: MakeupParams, eye: EyeStroke[], lip: LipStroke[], light: [number, number, number]) {
  if (eye.length) for (const side of ['right', 'left'] as const) drawEyeArt(ctx, eyeGeo(f, side), eye, num(p.eyeArt ?? 1), (c) => litCss(c, light));
  if (lip.length) drawEyeArt(ctx, mouthGeo(f), lip as EyeStroke[], num(p.lipArt ?? 1), (c) => litCss(c, light), handLipFinish(lip));
}
/** the finish of the lips drawn by hand: the last product used (Mate / Gloss), satin for the rest */
const handLipFinish = (lip: LipStroke[]): LipFinish => {
  const k = [...lip].reverse().find((s) => s.k !== 'erase' && s.k !== 'smudge')?.k;
  return k === 'matte' || k === 'liner' ? 'matte' : k === 'gloss' ? 'gloss' : 'satin';
};
/** how far round a lip pixel its «own light» is averaged (the relief = its lightness / that), px */
const lipLowR = (g: EyeGeo) => Math.max(2, g.ew * 0.05);

/** the lips' own light for lipstick(): lightness box-blurred twice each way (radius r), edges clamped (live GPU pass too) */
export function lipLow(pic: Uint8ClampedArray, w: number, h: number, r: number) {
  // the lips' own light: their lightness box-blurred twice each way (radius r), edges clamped
  const R = Math.max(1, Math.round(r)), n = w * h;
  let a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = (0.3 * pic[i * 4] + 0.59 * pic[i * 4 + 1] + 0.11 * pic[i * 4 + 2]) / 255;
  for (let pass = 0; pass < 4; pass++) {
    const hor = pass % 2 === 0, len = hor ? w : h, lines = hor ? h : w;
    for (let L = 0; L < lines; L++) {
      const at = (k: number) => (hor ? L * w + k : k * w + L);
      let sum = 0;
      for (let k = -R; k <= R; k++) sum += a[at(Math.min(len - 1, Math.max(0, k)))];
      for (let k = 0; k < len; k++) {
        b[at(k)] = sum / (2 * R + 1);
        sum += a[at(Math.min(len - 1, k + R + 1))] - a[at(Math.max(0, k - R))];
      }
    }
    [a, b] = [b, a];
  }
  return a;
}
/** The drawn lips' layer put on as LIPSTICK (Rafa 26 Dec: flat paint looked like paper): the layer gives the colour and
 *  how much, each pixel goes through `lipstick()` with the lips' relief (lightness / its blurred lightness) and finish. */
function lipstickLayer(ctx: Ctx, l: { layer: HTMLCanvasElement; x0: number; y0: number }, art: number, finish: LipFinish, r: number) {
  const x = Math.max(0, Math.round(l.x0)), y = Math.max(0, Math.round(l.y0));
  const w = Math.min(ctx.canvas.width - x, l.layer.width - (x - Math.round(l.x0))), h = Math.min(ctx.canvas.height - y, l.layer.height - (y - Math.round(l.y0)));
  if (w <= 0 || h <= 0) return;
  const lay = l.layer.getContext('2d', { willReadFrequently: true })!.getImageData(x - Math.round(l.x0), y - Math.round(l.y0), w, h).data;
  const img = ctx.getImageData(x, y, w, h), pic = img.data;
  const low = lipLow(pic, w, h, r);
  const col = [0, 0, 0], C = [0, 0, 0];
  for (let i = 0; i < pic.length; i += 4) {
    const a = (art * lay[i + 3]) / 255;
    if (a < 0.004) continue;
    for (let c = 0; c < 3; c++) (col[c] = pic[i + c] / 255), (C[c] = lay[i + c] / 255);
    const shade = lum(col) / Math.max(0.03, low[i >> 2]);
    lipstick(col, shade, C, Math.min(1, a), finish);
    for (let c = 0; c < 3; c++) pic[i + c] = Math.round(clamp01(col[c]) * 255);
  }
  ctx.putImageData(img, x, y);
}

/** Draws the user's liner strokes on a layer round the eye (smudge / erase work on what was drawn before them), then
 *  puts the layer on the picture, never inside the open eye. */
function drawEyeArt(ctx: Ctx, g: EyeGeo, strokes: EyeStroke[], art: number, colour: (hex: string) => string, lips?: LipFinish) {
  const l = eyeArtLayer(g, strokes, colour);
  if (!l) return;
  if (lips) return lipstickLayer(ctx, l, art, lips, lipLowR(g));
  ctx.save();
  // drawn wherever the hand goes (the maintainer's call: no clip — the eye outline cut real lid areas)
  ctx.globalAlpha = art;
  ctx.filter = 'none';
  ctx.drawImage(l.layer, l.x0, l.y0);
  ctx.restore();
}
/** The drawn strokes round one eye (or the mouth) on their own layer at full strength; null = none on this side. */
/** one reused scratch canvas for a stroke before it joins its layer */
let strokeCv: HTMLCanvasElement | null = null;
function stroke2(w: number, h: number) {
  if (!strokeCv || strokeCv.width < w || strokeCv.height < h) strokeCv = newCanvas(Math.max(w, strokeCv?.width ?? 0), Math.max(h, strokeCv?.height ?? 0));
  return strokeCv.getContext('2d', { willReadFrequently: true })!;
}
function eyeArtLayer(g: EyeGeo, strokes: EyeStroke[], colour: (hex: string) => string): { layer: HTMLCanvasElement; x0: number; y0: number } | null {
  const list = strokes.filter((s) => !(s.side && g.side && s.side !== g.side) && s.pts.length >= 2);
  if (!list.length) return null;
  // the layer: a box round the eye in picture pixels (cheap even on a 4K photo)
  const corners = [eyePoint(g, -0.9, -1.4), eyePoint(g, 1.9, -1.4), eyePoint(g, -0.9, 1.6), eyePoint(g, 1.9, 1.6)];
  const [x0, y0] = artLayerOrigin(g);
  const W = Math.max(2, Math.ceil(Math.max(...corners.map((c) => c.x)) - x0)), H = Math.max(2, Math.ceil(Math.max(...corners.map((c) => c.y)) - y0));
  const layer = newCanvas(W, H);
  const lx = layer.getContext('2d')!;
  const one = newCanvas(W, H);
  const ox = one.getContext('2d')!;
  list.forEach((s) => {
    const kind = s.k ?? 'liquid';
    const pts: Vec[] = [];
    for (let i = 0; i < s.pts.length; i += 2) {
      const q = eyePoint(g, s.pts[i], s.pts[i + 1]);
      pts.push({ x: q.x - x0, y: q.y - y0 });
    }
    const base = Math.max(0.35, (s.w * g.ew) / 2) * ART_WIDTH[kind];
    const taper = g.ew * ART_TAPER[kind];
    const r = strokeWidths(pts, s.ws, taper).map((f) => Math.max(0.3, base * f));
    // a shape filled sharp on the scratch canvas, then put on with ONE blur (a blur filter on every one of a long
    // stroke's thousands of little fills froze the page for seconds when the stroke was lifted)
    const soft = (to: CanvasRenderingContext2D, colour: string, q: Vec[], rr: number[], blur: number, op: GlobalCompositeOperation, alpha = 1) => {
      ox.clearRect(0, 0, W, H);
      ox.fillStyle = colour;
      fillVarStroke(ox, q, rr);
      to.save();
      to.globalCompositeOperation = op;
      to.globalAlpha = alpha;
      to.filter = `blur(${blur}px)`;
      to.drawImage(one, 0, 0);
      to.restore();
    };
    if (kind === 'erase') {
      soft(lx, '#000', pts, r, Math.max(0.4, base * 0.25), 'destination-out');
      return;
    }
    if (kind === 'smudge') {
      // what is under the bud, blurred, replaces what was there (soft edges both ways)
      const blurred = newCanvas(W, H);
      const bx = blurred.getContext('2d')!;
      bx.filter = `blur(${Math.max(1, base * 0.7)}px)`;
      bx.drawImage(layer, 0, 0);
      bx.filter = 'none';
      // the bud's soft mask: sharp shape → blurred once (into `mask`)
      const mask = newCanvas(W, H);
      soft(mask.getContext('2d')!, '#000', pts, r, Math.max(0.6, base * 0.4), 'source-over');
      ox.clearRect(0, 0, W, H);
      ox.drawImage(mask, 0, 0);
      bx.globalCompositeOperation = 'destination-in';
      bx.drawImage(one, 0, 0);
      lx.save();
      lx.globalCompositeOperation = 'destination-out';
      lx.drawImage(one, 0, 0);
      lx.globalCompositeOperation = 'source-over';
      lx.drawImage(blurred, 0, 0);
      lx.restore();
      return;
    }
    const c = colour(s.c);
    // the stroke alone at full strength (so the joints of a varying-width line never show), then onto the layer
    ox.clearRect(0, 0, W, H);
    ox.globalCompositeOperation = 'source-over';
    ox.fillStyle = c;
    fillVarStroke(ox, pts, kind === 'glitter' ? r.map((v) => v * 0.9) : r);
    if (artGrain(kind)) {
      ox.globalCompositeOperation = 'destination-out';
      ox.fillStyle = ox.createPattern(grainTile(), 'repeat')!;
      ox.fillRect(0, 0, W, H);
      ox.globalCompositeOperation = 'source-over';
    }
    const blurPx = Math.max(0.3, g.ew * ART_BLUR[kind]);
    if (kind === 'glitter') {
      lx.save();
      lx.globalAlpha = ART_ALPHA[kind];
      lx.filter = `blur(${blurPx}px)`;
      lx.drawImage(one, 0, 0);
      lx.restore();
    } else {
      // a pass over paint already there never makes it darker than the product (Rafa 26 Dec: the 2nd stroke doubled it):
      // the coverage is the larger of the two, and the new colour covers the old as much as it covers
      const sx = stroke2(W, H);
      sx.clearRect(0, 0, W, H);
      sx.save();
      sx.globalAlpha = ART_ALPHA[kind];
      sx.filter = `blur(${blurPx}px)`;
      sx.drawImage(one, 0, 0);
      sx.restore();
      const m = Math.max(...r) + blurPx * 3 + 2;
      const bx0 = Math.max(0, Math.floor(Math.min(...pts.map((q) => q.x)) - m)), by0 = Math.max(0, Math.floor(Math.min(...pts.map((q) => q.y)) - m));
      const bw = Math.min(W, Math.ceil(Math.max(...pts.map((q) => q.x)) + m)) - bx0, bh = Math.min(H, Math.ceil(Math.max(...pts.map((q) => q.y)) + m)) - by0;
      if (bw > 0 && bh > 0) {
        const S = sx.getImageData(bx0, by0, bw, bh).data, Li = lx.getImageData(bx0, by0, bw, bh), D = Li.data;
        for (let i = 0; i < D.length; i += 4) {
          const sa = S[i + 3];
          if (!sa) continue;
          const la = D[i + 3], A = Math.max(la, sa);
          // colour: the new one over the old one (ordinary «over»), alpha: the max
          const fs = sa / 255, fl = (la / 255) * (1 - fs), t = fs + fl || 1;
          for (let c = 0; c < 3; c++) D[i + c] = (S[i + c] * fs + D[i + c] * fl) / t;
          D[i + 3] = A;
        }
        lx.putImageData(Li, bx0, by0);
      }
    }
    if (ART_SHINE[kind]) {
      // a wet line catches the light: a thin, lighter streak along its upper side
      soft(lx, artShineColour(kind, c), pts.map((q) => ({ x: q.x + g.upDir.x * base * 0.35, y: q.y + g.upDir.y * base * 0.35 })), r.map((v) => v * 0.28), Math.max(0.4, base * 0.25), 'source-over', ART_SHINE[kind]);
    }
    if (kind === 'glitter') {
      // sparkles along the line: the same ones every time (seeded by the stroke)
      let seed = glitterSeed(s);
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      lx.save();
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], d = Math.hypot(b.x - a.x, b.y - a.y);
        const n = Math.ceil((d * r[i]) / Math.max(1, base * base * 0.35));
        for (let k = 0; k < n; k++) {
          const t = rnd(), ang = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * r[i];
          const x = a.x + (b.x - a.x) * t + Math.cos(ang) * rr, y = a.y + (b.y - a.y) * t + Math.sin(ang) * rr;
          const big = rnd();
          lx.globalAlpha = 0.5 + 0.5 * rnd();
          lx.fillStyle = big > 0.85 ? '#ffffff' : shade(c, 0.3 + rnd() * 0.5);
          const sz = Math.max(0.5, base * (big > 0.85 ? 0.32 : 0.16));
          lx.fillRect(x - sz / 2, y - sz / 2, sz, sz);
        }
      }
      lx.restore();
    }
  });
  return { layer, x0, y0 };
}

/** Draws the hand-painted strokes into a canvas the size of the picture (colour, or white for the eraser). */
/**
 * The strokes drawn on a layer the size of `box` only (it holds them with their blur, see strokesBox): a whole-photo
 * layer cost a full-size buffer, and Skia's blur another, per save (Galaxy S22 killed Leo, Dec 2026). The integer
 * offset gives the same pixels as drawing on the full picture. Returns the box's pixels; the layer is freed at once.
 */
function paintLayer(W: number, H: number, strokes: PaintStroke[], erase: boolean, box: { x: number; y: number; w: number; h: number }) {
  const c = newCanvas(box.w, box.h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.translate(-box.x, -box.y);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of strokes) {
    if (!!s.e !== erase) continue;
    const r = Math.max(0.5, s.r * W);
    ctx.save();
    ctx.globalAlpha = erase ? 1 : s.o;
    ctx.strokeStyle = ctx.fillStyle = erase ? '#fff' : s.c;
    ctx.lineWidth = r * 2;
    ctx.filter = `blur(${r * 0.45}px)`;
    ctx.beginPath();
    if (s.pts.length <= 2) {
      ctx.arc(s.pts[0] * W, s.pts[1] * H, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      for (let i = 0; i < s.pts.length; i += 2) (i ? ctx.lineTo(s.pts[i] * W, s.pts[i + 1] * H) : ctx.moveTo(s.pts[i] * W, s.pts[i + 1] * H));
      ctx.stroke();
    }
    ctx.restore();
  }
  const d = ctx.getImageData(0, 0, box.w, box.h).data;
  c.width = c.height = 0;
  return d;
}

function strokesBox(strokes: PaintStroke[], W: number, H: number) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) {
    const r = s.r * W * 1.6;
    for (let i = 0; i < s.pts.length; i += 2) {
      x0 = Math.min(x0, s.pts[i] * W - r);
      y0 = Math.min(y0, s.pts[i + 1] * H - r);
      x1 = Math.max(x1, s.pts[i] * W + r);
      y1 = Math.max(y1, s.pts[i + 1] * H + r);
    }
  }
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  return { x: x0, y: y0, w: Math.max(0, Math.min(W, Math.ceil(x1)) - x0), h: Math.max(0, Math.min(H, Math.ceil(y1)) - y0) };
}

/**
 * Applies the makeup to a 2D canvas in place (faces may come from any size of the same picture). Returns the canvas.
 */
// Region pixels of canvases that never change once made (the colour pass's output, the preview photos): on Android
// a getImageData of even a CPU canvas took 2–23 ms per call while a slider moved, so each region is read once.
const regionMemo = new WeakMap<HTMLCanvasElement, Map<string, Uint8ClampedArray>>();
function regionOf(c: HTMLCanvasElement, x: number, y: number, w: number, h: number): Uint8ClampedArray {
  const k = `${c.width},${c.height},${x},${y},${w},${h}`;
  let m = regionMemo.get(c);
  if (!m) regionMemo.set(c, (m = new Map()));
  let d = m.get(k);
  if (!d) {
    if (m.size > 4) m.clear();
    const all = knownPixels(c);
    if (all) {
      d = new Uint8ClampedArray(w * h * 4);
      for (let j = 0; j < h; j++) d.set(all.subarray(((y + j) * c.width + x) * 4, ((y + j) * c.width + x + w) * 4), j * w * 4);
    } else d = c.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, w, h).data;
    m.set(k, d);
  }
  return d;
}

/** the light and skin tone the last makeup render found on its face («Maquillar a mano» paints its live preview with
 *  them, so it matches what the render will show) */
let handLightMemo: { light: [number, number, number]; skin: number[] } | null = null;
export const handLight = () => handLightMemo;
/** works out handLight before any makeup render (the studio's first stroke took the full render without it: ~0.9 s on
 *  a Galaxy S22). Same light / skin as applyMakeupSteps finds on this face, from the same region. */
export function primeHandLight(canvas: HTMLCanvasElement, face: Face) {
  if (handLightMemo) return;
  const W = canvas.width, H = canvas.height, f = scaleFace(face, W, H);
  const m = 0.3 * faceFrame(f).w;
  const x = Math.max(0, Math.floor(f.box.x - m)), y = Math.max(0, Math.floor(f.box.y - m));
  const w = Math.min(W, Math.ceil(f.box.x + f.box.w + m)) - x, h = Math.min(H, Math.ceil(f.box.y + f.box.h + m)) - y;
  if (w < 4 || h < 4) return;
  const id = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, w, h);
  const { light, skin } = makeupFacePixels({ d: id.data, x, y, w, h }, f, { lips: 0 });
  handLightMemo = { light, skin: Array.from(skin as ArrayLike<number>) };
}
let pixPassMemo: { key: string; src: HTMLCanvasElement; d: Uint8ClampedArray; light: [number, number, number]; skin: ReturnType<typeof makeupFacePixels>['skin'] } | null = null;
const HAND_KEYS = new Set(['faceArtStrokes', 'eyeArtStrokes', 'lipArtStrokes', 'paintStrokes', 'faceArt', 'eyeArt', 'lipArt', 'paint']);
/** what the pixel products of one face depend on: everything but the hand-drawn strokes */
function pixKey(p: MakeupParams, f: Face, src: HTMLCanvasElement, x: number, y: number, w: number, h: number) {
  const q: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (!HAND_KEYS.has(k)) q[k] = v;
  return `${src.width}x${src.height}|${x},${y},${w},${h}|${f.points[0]},${f.points[1]},${f.points[60]}|${JSON.stringify(q)}`;
}

/** true when no pixel of the box (in a W-wide RGBA buffer) is see-through */
function opaqueIn(d: Uint8ClampedArray, W: number, x: number, y: number, w: number, h: number): true | false {
  for (let j = y; j < y + h; j++) for (let i = (j * W + x) * 4 + 3, e = i + w * 4; i < e; i += 4) if (d[i] < 255) return false;
  return true;
}

type PassInput = Parameters<typeof makeupPixelsGL>[0];
let collectPass: ((inp: PassInput) => void) | null = null;
/**
 * The pixel makeup pass's inputs per face on `canvas` (a slider frame), without running it: the native picture draws
 * it (nativeRetouch.ts). The region pixels come from `canvas`'s memoised read, so an unchanged picture gives the same
 * arrays (native then only gets new strengths). null = a face it can't take (too small: the CPU loop).
 */
export function makeupInputs(canvas: HTMLCanvasElement, facesIn: readonly Face[], p: MakeupParams, base?: HTMLCanvasElement): { inps: PassInput[]; lights: [number, number, number][]; skins: ArrayLike<number>[] } | null {
  const W = canvas.width, H = canvas.height, out: PassInput[] = [], lights: [number, number, number][] = [], skins: ArrayLike<number>[] = [];
  const on = pixelOn(p);
  collectPass = (inp) => on && out.push(inp);
  try {
    for (const f of facesIn.map((q) => scaleFace(q, W, H))) {
      const m = 0.3 * faceFrame(f).w;
      const x = Math.max(0, Math.floor(f.box.x - m)), y = Math.max(0, Math.floor(f.box.y - m));
      const w = Math.min(W, Math.ceil(f.box.x + f.box.w + m)) - x, h = Math.min(H, Math.ceil(f.box.y + f.box.h + m)) - y;
      if (w < 4 || h < 4) continue;
      const n = out.length;
      const ref = base && base !== canvas && base.width === W && base.height === H ? regionOf(base, x, y, w, h) : undefined;
      // (no pixel products: run for the face's light only, as applyMakeupSteps does)
      const r = runSteps(makeupFacePixelsSteps({ d: regionOf(canvas, x, y, w, h), x, y, w, h }, f, on ? p : { lips: 0 }, undefined, ref, false, true));
      lights.push(r.light);
      skins.push(r.skin);
      if (on && out.length === n) return null;
    }
  } finally {
    collectPass = null;
  }
  return { inps: out, lights, skins };
}

/** The makeup on `canvas`, in steps (yields between its passes, see makeupFacePixelsSteps; `runSteps` runs it in one go).
 *  `quick`: a frame of a moving slider (the brows from their prepared cover).
 *  `pixSrc`: an unchanging canvas with the same pixels as `canvas` (its region is then read once, not per frame). */
export function* applyMakeupSteps(canvas: HTMLCanvasElement, facesIn: readonly Face[], p: MakeupParams, hint?: SkinHint | null, base?: HTMLCanvasElement, pixSrc?: HTMLCanvasElement, quick = false): Generator<void, HTMLCanvasElement> {
  if (!hasMakeup(p)) return canvas;
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const faces = facesIn.map((f) => scaleFace(f, W, H));
  const erasers = p.paintStrokes?.filter((s) => s.e) ?? [];
  // the picture before the makeup, only where the eraser rubbed (the whole photo was one more full-size copy)
  const eBox = erasers.length ? strokesBox(erasers, W, H) : null;
  const before = eBox && eBox.w > 0 && eBox.h > 0 ? ctx.getImageData(eBox.x, eBox.y, eBox.w, eBox.h) : null;
  const lights: [number, number, number][] = [];
  for (const f of faces) {
    const fr = faceFrame(f);
    const m = 0.3 * fr.w;
    const x = Math.max(0, Math.floor(f.box.x - m)), y = Math.max(0, Math.floor(f.box.y - m));
    const w = Math.min(W, Math.ceil(f.box.x + f.box.w + m)) - x, h = Math.min(H, Math.ceil(f.box.y + f.box.h + m)) - y;
    if (w < 4 || h < 4) continue;
    const id = pixSrc && pixSrc.width === W && pixSrc.height === H ? new ImageData(regionOf(pixSrc, x, y, w, h).slice(), w, h) : ctx.getImageData(x, y, w, h);
    const img = { d: id.data, x, y, w, h };
    // the photo before the skin pass (same size): the photo-only maps are read from it (see makeupFacePixels)
    const ref = base && base !== canvas && base.width === W && base.height === H ? regionOf(base, x, y, w, h) : undefined;
    // the pixel products don't depend on what's drawn by hand: a stroke in «Maquillar a mano» reuses them (≈0.4 s on a phone)
    const pk = pixSrc ? pixKey(p, f, pixSrc, x, y, w, h) : '';
    const memo = pk && pixPassMemo?.key === pk && pixPassMemo.src === pixSrc ? pixPassMemo : null;
    let light: [number, number, number], skin: ReturnType<typeof makeupFacePixels>['skin'];
    if (memo) {
      id.data.set(memo.d);
      ({ light, skin } = memo);
    } else {
      ({ light, skin } = yield* makeupFacePixelsSteps(img, f, pixelOn(p) ? p : { lips: 0 }, undefined, ref, false, quick));
      if (pk && !quick) pixPassMemo = { key: pk, src: pixSrc!, d: id.data.slice(), light, skin };
    }
    lights.push(light);
    if (!handLightMemo || handLightMemo.light !== light) handLightMemo = { light, skin: Array.from(skin as ArrayLike<number>) };
    if (quick && faceArtOn(p) && base) {
      // a moving slider: the painted products on the same pixels, then everything to the canvas in one go
      const board = pixelBoard(f === faces[0] && pixSrc ? stillPixels(pixSrc).slice() : ctx.getImageData(0, 0, W, H).data, W, H);
      if (pixelOn(p)) board.putImageData(id, x, y);
      if (quickArt(board, f, p, light, skin, hint ?? null, base)) {
        const all = board.getImageData(0, 0, W, H);
        ctx.putImageData(all, 0, 0);
        const under = opaqueIn(all.data, W, x, y, w, h) || all.data;
        for (const side of ['right', 'left'] as const) drawEyeVectors(ctx, eyeGeo(f, side, fr), p, light, under);
        const lipNew = lipArtOn(p) ? p.lipArtStrokes!.filter(isLipArt) : [];
        if (lipNew.length) drawEyeArt(ctx, mouthGeo(f), lipNew as EyeStroke[], num(p.lipArt ?? 1), (c) => litCss(c, light));
        continue;
      }
    }
    if (pixelOn(p)) ctx.putImageData(id, x, y);
    yield;
    // the full-face studio (sponge, brushes, brow pencil…) and the brow styles: under the liner and the lips
    if (faceArtOn(p)) {
      yield* drawFaceArtSteps(ctx, f, p, light, skin, hint ?? null);
      yield;
    }
    // the face's region is opaque (a photo, not a cut-out): the lashes needn't read the canvas back to keep its transparency
    const opaque: [number, number, number, number] | undefined = opaqueIn(id.data, w, 0, 0, w, h) ? [x, y, x + w, y + h] : undefined;
    yield* warmLashesSteps(f, fr, p, light);
    for (const side of ['right', 'left'] as const) drawEyeVectors(ctx, eyeGeo(f, side, fr), p, light, opaque);
    // «Dibujar labios» products: the liner engine on the mouth
    const lipNew = lipArtOn(p) ? p.lipArtStrokes!.filter(isLipArt) : [];
    if (lipNew.length) drawEyeArt(ctx, mouthGeo(f), lipNew as EyeStroke[], num(p.lipArt ?? 1), (c) => litCss(c, light));
  }
  // hand-painted makeup: tinted like the rest (lit by the first face's light), anywhere on the picture
  const strokes = paintOn(p) ? (p.paintStrokes?.filter((s) => !s.e) ?? []).map((s) => ({ ...s, o: s.o * num(p.paint ?? 1) })) : [];
  // the drawn lips: from mouth space onto each face, painted like the brush (a pencil line is narrower and denser)
  if (lipArtOn(p))
    for (const f of faces) {
      const mf = mouthFrame(f);
      for (const ls of p.lipArtStrokes!) {
        if (isLipArt(ls)) continue;
        const pts: number[] = [];
        for (let i = 0; i < ls.pts.length; i += 2) {
          const q = mf.from(ls.pts[i], ls.pts[i + 1]);
          pts.push(q.x / W, q.y / H);
        }
        strokes.push({ c: ls.c, r: (ls.w * mf.mw) / 2 / W, o: num(p.lipArt ?? 1) * (ls.k === 'line' ? 0.9 : 0.75), pts });
      }
    }
  yield;
  if (strokes.length) {
    const box = strokesBox(strokes, W, H);
    if (box.w > 0 && box.h > 0) {
      const layer = paintLayer(W, H, strokes, false, box);
      const id = ctx.getImageData(box.x, box.y, box.w, box.h);
      const d = id.data, n = box.w * box.h;
      const lr = new Float32Array(n);
      for (let i = 0; i < n; i++) lr[i] = lum([d[i * 4] / 255, d[i * 4 + 1] / 255, d[i * 4 + 2] / 255]);
      boxBlur(lr, box.w, box.h, Math.max(1, Math.round(0.006 * W)));
      const L = lights[0] ?? [1, 1, 1];
      const k = 1; // each stroke carries its own opacity
      const col = [0, 0, 0], C = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        const a = layer[i * 4 + 3] / 255;
        if (a < 0.004) continue;
        for (let c = 0; c < 3; c++) {
          col[c] = d[i * 4 + c] / 255;
          C[c] = clamp01((layer[i * 4 + c] / 255) * L[c]);
        }
        pigment(col, lum(col) / Math.max(0.03, lr[i]), C, a * k, 0.7);
        for (let c = 0; c < 3; c++) d[i * 4 + c] = clamp01(col[c]) * 255;
      }
      ctx.putImageData(id, box.x, box.y);
    }
  }
  // eraser: the picture as it was before the makeup where it was rubbed
  if (before && eBox) {
    const box = eBox;
    {
      const mask = paintLayer(W, H, erasers, true, box);
      const id = ctx.getImageData(box.x, box.y, box.w, box.h);
      const d = id.data;
      for (let j = 0; j < box.h; j++)
        for (let i = 0; i < box.w; i++) {
          const q = (j * box.w + i) * 4, a = mask[q + 3] / 255;
          if (a < 0.004) continue;
          const o = q; // `before` holds the same box
          for (let c = 0; c < 3; c++) d[q + c] += (before.data[o + c] - d[q + c]) * a;
        }
      ctx.putImageData(id, box.x, box.y);
    }
  }
  return canvas;
}

// ───────────────────────────── the template eye (style tiles, «Dibujar delineado») ─────────────────────────────

/** Eye space drawn flat on a W × H canvas: u −0.25 … 1.45 across, the lid line a little under the middle. */
export function templateEye(W: number, H: number): EyeGeo & { toEye: (x: number, y: number) => [number, number] } {
  const k = W / 1.7, cy = H * 0.66;
  const X = (u: number) => (u + 0.25) * k, Y = (y: number) => cy - y * k;
  const n = 25, us = Array.from({ length: n }, (_, i) => i / (n - 1));
  return {
    up: us.map((u) => ({ x: X(u), y: Y(tUp(u)) })),
    lo: us.map((u) => ({ x: X(u), y: Y(tLo(u)) })),
    brow: us.map((u) => ({ x: X(u), y: Y(0.42 + 0.06 * Math.sin(Math.PI * u)) })),
    I: { x: X(0), y: Y(0) },
    O: { x: X(1), y: Y(0) },
    ax: { x: 1, y: 0 },
    upDir: { x: 0, y: -1 },
    ew: k,
    toEye: (x, y) => [x / k - 0.25, (cy - y) / k],
  };
}

/**
 * Paints the template eye (style tiles, «Dibujar delineado», lens swatches): skin with volume, a soft crease, an eyeball
 * with its shadow, an iris with fibres and a catch light, a brow drawn hair by hair and fine natural lashes.
 */
export function drawTemplateEye(ctx: Ctx, g: EyeGeo, W: number, H: number, opts: { iris?: string; lashes?: boolean; eyeOnly?: boolean } = {}) {
  const k = g.ew;
  const path = (pts: Vec[]) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  };
  // eyeOnly: only the eye itself again (over an eyeshadow preview)
  if (!opts.eyeOnly) {
    // skin: warm, lighter in the middle (the brow bone / lid catch the light)
    const sk = ctx.createRadialGradient(W * 0.5, H * 0.45, 0, W * 0.5, H * 0.5, W * 0.7);
    sk.addColorStop(0, '#f4d8c6');
    sk.addColorStop(0.6, '#e9c0a8');
    sk.addColorStop(1, '#d7a68c');
    ctx.fillStyle = sk;
    ctx.fillRect(0, 0, W, H);
    // crease: a soft shadow following the lid, a bit above it
    ctx.save();
  ctx.filter = `blur(${Math.max(1, k * 0.03)}px)`;
  ctx.strokeStyle = 'rgba(150,90,70,0.35)';
  ctx.lineWidth = k * 0.05;
  path(g.up.map((p, i) => ({ x: p.x, y: p.y - k * (0.1 + 0.05 * Math.sin((i / (g.up.length - 1)) * Math.PI)) })));
  ctx.stroke();
  // shadow under the lower lid
  ctx.strokeStyle = 'rgba(150,95,80,0.22)';
  ctx.lineWidth = k * 0.04;
  path(g.lo.map((p) => ({ x: p.x, y: p.y + k * 0.05 })));
  ctx.stroke();
  ctx.restore();
  }
  // eyeball
  ctx.save();
  path([...g.up, ...[...g.lo].reverse()]);
  ctx.closePath();
  const wb = ctx.createRadialGradient(W * 0.5, H * 0.62, 0, W * 0.5, H * 0.62, k * 0.6);
  wb.addColorStop(0, '#fbf8f6');
  wb.addColorStop(0.7, '#ece4e0');
  wb.addColorStop(1, '#cdbdb6');
  ctx.fillStyle = wb;
  ctx.fill();
  ctx.clip();
  // iris: dark limbal ring, coloured middle, lighter near the pupil, fibres, pupil, catch lights
  const c = eyePoint(g, 0.52, 0.03), R = 0.15 * k;
  const iris = opts.iris ?? '#6b4a35';
  const ig = ctx.createRadialGradient(c.x, c.y, R * 0.2, c.x, c.y, R);
  ig.addColorStop(0, iris);
  ig.addColorStop(0.35, iris);
  ig.addColorStop(0.85, iris);
  ig.addColorStop(1, '#1d140f');
  ctx.fillStyle = ig;
  ctx.beginPath();
  ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(c.x, c.y, R * 0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.lineWidth = Math.max(0.5, k * 0.004);
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    ctx.strokeStyle = i % 2 ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.moveTo(c.x + Math.cos(a) * R * 0.35, c.y + Math.sin(a) * R * 0.35);
    ctx.lineTo(c.x + Math.cos(a) * R * 0.92, c.y + Math.sin(a) * R * 0.92);
    ctx.stroke();
  }
  ctx.fillStyle = '#0d0907';
  ctx.beginPath();
  ctx.arc(c.x, c.y, R * 0.36, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath();
  ctx.ellipse(c.x - R * 0.35, c.y - R * 0.38, R * 0.16, R * 0.11, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.beginPath();
  ctx.arc(c.x + R * 0.3, c.y + R * 0.3, R * 0.06, 0, Math.PI * 2);
  ctx.fill();
  // the upper lid's shadow on the eyeball
  const top = ctx.createLinearGradient(0, c.y - R * 1.3, 0, c.y);
  top.addColorStop(0, 'rgba(60,30,20,0.45)');
  top.addColorStop(1, 'rgba(60,30,20,0)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  // lid line and waterline
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(70,35,28,0.75)';
  ctx.lineWidth = Math.max(1, k * 0.012);
  path(g.up);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(190,120,110,0.6)';
  ctx.lineWidth = Math.max(1, k * 0.008);
  path(g.lo);
  ctx.stroke();
  ctx.restore();
  if (opts.eyeOnly) return;
  // brow, hair by hair
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < 90; i++) {
    const u = 0.02 + rnd() * 0.96;
    const p = along(g.brow, g, u);
    const thick = Math.sin(Math.PI * Math.min(1, u * 1.1)) * 0.035 + 0.01;
    const y = p.y + (rnd() - 0.5) * thick * k * 2;
    const len = k * (0.05 + rnd() * 0.04);
    const a = -Math.PI / 2 + (u < 0.25 ? 0.15 : 0.95 + u * 0.4); // inner hairs stand up, the rest lie towards the tail
    ctx.strokeStyle = `rgba(${90 + Math.floor(rnd() * 30)},${60 + Math.floor(rnd() * 20)},${45},${0.45 + rnd() * 0.4})`;
    ctx.lineWidth = Math.max(0.6, k * 0.006);
    ctx.beginPath();
    ctx.moveTo(p.x, y);
    ctx.lineTo(p.x + Math.cos(a) * len, y + Math.sin(a) * len * 0.6);
    ctx.stroke();
  }
  ctx.restore();
  // fine natural lashes (left out when a lash style is being shown)
  if (opts.lashes !== false) drawEyeVectors(ctx, g, { lashes: 0.8, lashStyle: 'natural', lashColor: '#1f1410' });
}

// ───────────────────────────── looks ─────────────────────────────

export type LookCategory = 'day' | 'glam' | 'trend' | 'night' | 'bold' | 'art';
export const LOOK_CATEGORIES: [LookCategory, string][] = [['day', 'Diario'], ['glam', 'Glam'], ['trend', 'Tendencias'], ['night', 'Noche'], ['bold', 'Atrevidos'], ['art', 'Artísticos']];

interface MakeupLook {
  id: string;
  label: string;
  cat: LookCategory;
  /** a colour for the tile until its picture is ready */
  dot: string;
  p: MakeupParams;
}

const BROWN = '#3b2416';
/** Real, well-known makeup styles, each with all its products tuned (amounts are at 100 % of the look's slider). */
export const MAKEUP_LOOKS: MakeupLook[] = [
  // ── Diario
  { id: 'natural', label: 'Natural', cat: 'day', dot: '#d7a08e', p: { foundation: 0.35, concealer: 0.35, blush: 0.2, blushColor: '#e3958a', lips: 0.35, lipsColor: '#c97c78', lipFinish: 'satin', lashes: 0.5, lashStyle: 'natural', shadow: 0.25, shadowColor: '#b08470', shadowStyle: 'wash', highlight: 0.2 } },
  { id: 'bare', label: 'Sin maquillaje', cat: 'day', dot: '#e2b5a5', p: { foundation: 0.3, concealer: 0.4, brows: 0.2, blush: 0.15, blushColor: '#e8a39a', lips: 0.25, lipsColor: '#c98a82', lipFinish: 'satin', lashes: 0.35, lashStyle: 'natural' } },
  { id: 'clean', label: 'Clean girl', cat: 'day', dot: '#e7a597', p: { foundation: 0.35, concealer: 0.35, highlight: 0.45, highlightColor: '#fff3e3', blush: 0.3, blushColor: '#e89a8f', brows: 0.35, lips: 0.4, lipsColor: '#c98478', lipFinish: 'gloss', lashes: 0.45, lashStyle: 'natural' } },
  { id: 'fresh', label: 'Fresco', cat: 'day', dot: '#f4a6a0', p: { foundation: 0.25, concealer: 0.3, highlight: 0.35, blush: 0.3, blushColor: '#f19a9a', lips: 0.45, lipsColor: '#e8949a', lipFinish: 'gloss', lashes: 0.5, lashStyle: 'natural', shadow: 0.2, shadowColor: '#e7a9a0', shadowStyle: 'wash' } },
  { id: 'office', label: 'Oficina', cat: 'day', dot: '#b8746a', p: { foundation: 0.45, concealer: 0.45, contour: 0.25, shadow: 0.35, shadowColor: '#a57a64', shadowStyle: 'lid', liner: 0.5, linerStyle: 'thin', linerColor: BROWN, lashes: 0.55, lashStyle: 'natural', lips: 0.5, lipsColor: '#b8746a', lipFinish: 'satin', blush: 0.2, blushColor: '#d98c80' } },
  { id: 'nude', label: 'Nude', cat: 'day', dot: '#d6a38c', p: { foundation: 0.4, concealer: 0.4, contour: 0.3, highlight: 0.25, shadow: 0.35, shadowColor: '#a57a64', shadowStyle: 'lid', liner: 0.5, linerStyle: 'thin', linerColor: BROWN, lashes: 0.6, lashStyle: 'natural', lips: 0.6, lipsColor: '#c08a77', lipFinish: 'matte', blush: 0.15, blushColor: '#d6a38c' } },
  { id: 'peach', label: 'Melocotón', cat: 'day', dot: '#f0a07a', p: { foundation: 0.35, concealer: 0.3, shadow: 0.4, shadowColor: '#e3a07a', shadowStyle: 'wash', blush: 0.4, blushColor: '#f0a07a', lips: 0.5, lipsColor: '#e08a6a', lipFinish: 'satin', highlight: 0.3, highlightColor: '#ffe3b3', lashes: 0.5, lashStyle: 'natural' } },
  // ── Glam
  { id: 'softglam', label: 'Glam suave', cat: 'glam', dot: '#b5736b', p: { foundation: 0.5, concealer: 0.45, contour: 0.35, highlight: 0.4, shadow: 0.5, shadowColor: '#9a6a55', shadowStyle: 'gradient', liner: 0.6, linerStyle: 'wing', linerColor: BROWN, lashes: 0.7, lashStyle: 'volume', lips: 0.55, lipsColor: '#b5736b', lipFinish: 'satin', blush: 0.3, blushColor: '#d98880' } },
  { id: 'glam', label: 'Glam', cat: 'glam', dot: '#9f1239', p: { foundation: 0.5, concealer: 0.45, contour: 0.45, highlight: 0.5, blush: 0.25, blushColor: '#d9737a', shadow: 0.6, shadowColor: '#7a4a3a', shadowStyle: 'gradient', liner: 0.9, linerStyle: 'cat', lashes: 0.85, lashStyle: 'false', lips: 0.8, lipsColor: '#9f1239', lipFinish: 'satin', lipLiner: 0.4, shimmer: 0.25 } },
  { id: 'hollywood', label: 'Hollywood clásico', cat: 'glam', dot: '#b0122f', p: { foundation: 0.55, concealer: 0.45, highlight: 0.35, blush: 0.25, blushColor: '#d9737a', shadow: 0.25, shadowColor: '#c9a48f', shadowStyle: 'wash', liner: 0.95, linerStyle: 'cat', lashes: 0.8, lashStyle: 'long', lips: 0.9, lipsColor: '#b0122f', lipFinish: 'satin', lipLiner: 0.4 } },
  { id: 'redcarpet', label: 'Alfombra roja', cat: 'glam', dot: '#7a1030', p: { foundation: 0.55, concealer: 0.45, contour: 0.45, highlight: 0.55, highlightColor: '#ffe9c2', blush: 0.25, blushColor: '#d98080', shadow: 0.55, shadowColor: '#7a4a3a', shadowStyle: 'outer', liner: 0.85, linerStyle: 'wing', lashes: 0.9, lashStyle: 'false', lips: 0.75, lipsColor: '#9f1239', lipFinish: 'satin', lipLiner: 0.4, shimmer: 0.2, shimmerColor: '#ffd27a' } },
  { id: 'bridal', label: 'Novia', cat: 'glam', dot: '#eaa0a0', p: { foundation: 0.45, concealer: 0.45, highlight: 0.45, highlightColor: '#fff1e0', shadow: 0.35, shadowColor: '#c9a090', shadowStyle: 'gradient', shimmer: 0.2, liner: 0.45, linerStyle: 'thin', linerColor: BROWN, lashes: 0.7, lashStyle: 'volume', lips: 0.5, lipsColor: '#d08a86', lipFinish: 'satin', blush: 0.3, blushColor: '#eaa0a0' } },
  { id: 'bronze', label: 'Bronceado', cat: 'glam', dot: '#b45309', p: { foundation: 0.45, foundationColor: '#c8956f', contour: 0.55, highlight: 0.45, highlightColor: '#ffd59a', blush: 0.3, blushColor: '#d98060', shadow: 0.55, shadowColor: '#9a5a2a', shadowStyle: 'gradient', liner: 0.6, linerStyle: 'classic', linerColor: BROWN, lashes: 0.7, lashStyle: 'volume', lips: 0.55, lipsColor: '#a8553a', lipFinish: 'satin', shimmer: 0.3, shimmerColor: '#ffd27a' } },
  // ── Tendencias
  { id: 'latte', label: 'Latte', cat: 'trend', dot: '#9a5a45', p: { foundation: 0.4, contour: 0.5, contourColor: '#6e4b3a', highlight: 0.3, highlightColor: '#ffd59a', blush: 0.25, blushColor: '#c07a60', shadow: 0.55, shadowColor: '#8a5a3a', shadowStyle: 'gradient', liner: 0.6, linerStyle: 'smudge', linerColor: BROWN, lashes: 0.6, lashStyle: 'volume', lips: 0.6, lipsColor: '#9a5a45', lipFinish: 'matte', lipLiner: 0.45 } },
  { id: 'douyin', label: 'Douyin', cat: 'trend', dot: '#e0356a', p: { foundation: 0.45, concealer: 0.4, highlight: 0.45, shadow: 0.4, shadowColor: '#e89aa0', shadowStyle: 'lid', shimmer: 0.35, shimmerColor: '#ffd1e8', liner: 0.55, linerStyle: 'puppy', linerColor: '#4a2a22', lashes: 0.75, lashStyle: 'doll', blush: 0.5, blushColor: '#f48aa0', lips: 0.6, lipsColor: '#e0356a', lipFinish: 'gloss' } },
  { id: 'korean', label: 'Coreano', cat: 'trend', dot: '#f9a8d4', p: { foundation: 0.4, concealer: 0.35, highlight: 0.4, blush: 0.35, blushColor: '#f9a8b8', shadow: 0.35, shadowColor: '#e8a0a0', shadowStyle: 'lid', liner: 0.5, linerStyle: 'puppy', linerColor: '#5a3a2a', lashes: 0.6, lashStyle: 'doll', lips: 0.6, lipsColor: '#e11d48', lipFinish: 'gloss', shimmer: 0.2 } },
  { id: 'glass', label: 'Glass skin', cat: 'trend', dot: '#f4c6c0', p: { foundation: 0.3, concealer: 0.3, highlight: 0.6, highlightColor: '#fff8f0', blush: 0.3, blushColor: '#f4a6a8', lips: 0.45, lipsColor: '#e8949a', lipFinish: 'gloss', lashes: 0.4, lashStyle: 'natural', brows: 0.2 } },
  { id: 'y2k', label: 'Y2K', cat: 'trend', dot: '#bfdbfe', p: { foundation: 0.35, shadow: 0.45, shadowColor: '#a8c8f0', shadowStyle: 'wash', shimmer: 0.5, shimmerColor: '#e5e7eb', liner: 0.4, linerStyle: 'thin', lashes: 0.6, lashStyle: 'volume', lips: 0.55, lipsColor: '#f4a6c0', lipFinish: 'gloss', highlight: 0.45, highlightColor: '#f5e1ff', blush: 0.25, blushColor: '#f9a8d4' } },
  { id: 'nineties', label: 'Años 90', cat: 'trend', dot: '#8e5a4a', p: { foundation: 0.45, contour: 0.45, brows: 0.35, shadow: 0.45, shadowColor: '#8a6a55', shadowStyle: 'lid', liner: 0.5, linerStyle: 'smudge', linerColor: BROWN, lashes: 0.55, lashStyle: 'natural', lips: 0.7, lipsColor: '#8e5a4a', lipFinish: 'matte', lipLiner: 0.7 } },
  { id: 'sixties', label: 'Años 60', cat: 'trend', dot: '#e8a3a0', p: { foundation: 0.45, concealer: 0.4, shadow: 0.3, shadowColor: '#c9a48f', shadowStyle: 'wash', liner: 0.95, linerStyle: 'graphic', lashes: 0.95, lashStyle: 'doll', lips: 0.55, lipsColor: '#e8a3a0', lipFinish: 'satin', blush: 0.2, blushColor: '#e8a3a0' } },
  { id: 'egirl', label: 'E-girl', cat: 'trend', dot: '#f472b6', p: { foundation: 0.4, liner: 0.9, linerStyle: 'wing', lashes: 0.7, lashStyle: 'long', blush: 0.55, blushColor: '#f472b6', lips: 0.6, lipsColor: '#c0466b', lipFinish: 'matte', shadow: 0.35, shadowColor: '#e48aa8', shadowStyle: 'outer' } },
  { id: 'sunkissed', label: 'Besada por el sol', cat: 'trend', dot: '#f08a6a', p: { foundation: 0.35, contour: 0.3, highlight: 0.5, highlightColor: '#ffd59a', blush: 0.45, blushColor: '#f08a6a', shadow: 0.35, shadowColor: '#d9946a', shadowStyle: 'wash', shimmer: 0.2, shimmerColor: '#ffd27a', lips: 0.45, lipsColor: '#d07a5a', lipFinish: 'gloss', lashes: 0.5, lashStyle: 'natural' } },
  { id: 'rose', label: 'Rosado', cat: 'trend', dot: '#db2777', p: { foundation: 0.3, highlight: 0.3, blush: 0.35, blushColor: '#f472b6', shadow: 0.45, shadowColor: '#c45b8a', shadowStyle: 'gradient', liner: 0.6, linerStyle: 'thin', lashes: 0.6, lashStyle: 'volume', lips: 0.6, lipsColor: '#db2777', lipFinish: 'satin', shimmer: 0.3, shimmerColor: '#ffd1e8' } },
  { id: 'doll', label: 'Muñeca', cat: 'trend', dot: '#fb7185', p: { foundation: 0.35, concealer: 0.35, highlight: 0.35, blush: 0.45, blushColor: '#fda4af', shadow: 0.35, shadowColor: '#f0a3a8', shadowStyle: 'lid', liner: 0.5, linerStyle: 'both', linerColor: '#4a2a22', lashes: 0.9, lashStyle: 'doll', lips: 0.55, lipsColor: '#fb7185', lipFinish: 'gloss', lenses: 0.35, lensColor: '#8a6a4a' } },
  // ── Noche
  { id: 'smoky', label: 'Ahumado', cat: 'night', dot: '#3f3f46', p: { foundation: 0.4, concealer: 0.4, contour: 0.3, blush: 0.15, shadow: 0.75, shadowColor: '#3f3f46', shadowStyle: 'smoky', liner: 0.8, linerStyle: 'smudge', lashes: 0.8, lashStyle: 'volume', lips: 0.45, lipsColor: '#b98b82', lipFinish: 'matte' } },
  { id: 'brownsmoky', label: 'Ahumado marrón', cat: 'night', dot: '#5a3a2a', p: { foundation: 0.45, concealer: 0.4, contour: 0.35, shadow: 0.7, shadowColor: '#5a3a2a', shadowStyle: 'smoky', liner: 0.75, linerStyle: 'smudge', linerColor: '#2a1a12', lashes: 0.8, lashStyle: 'volume', lips: 0.5, lipsColor: '#a8705f', lipFinish: 'satin', blush: 0.2, blushColor: '#c98070' } },
  { id: 'night', label: 'Noche', cat: 'night', dot: '#5b1a2a', p: { foundation: 0.45, contour: 0.4, highlight: 0.4, blush: 0.2, blushColor: '#c0607a', shadow: 0.65, shadowColor: '#5b2a4a', shadowStyle: 'outer', liner: 0.9, linerStyle: 'wing', lashes: 0.85, lashStyle: 'long', lips: 0.85, lipsColor: '#5b1a2a', lipFinish: 'matte', lipLiner: 0.5 } },
  { id: 'berry', label: 'Berry', cat: 'night', dot: '#6b1a3a', p: { foundation: 0.5, contour: 0.35, blush: 0.25, blushColor: '#c0607a', shadow: 0.45, shadowColor: '#6b2a4a', shadowStyle: 'outer', liner: 0.7, linerStyle: 'classic', lashes: 0.8, lashStyle: 'volume', lips: 0.85, lipsColor: '#6b1a3a', lipFinish: 'satin', lipLiner: 0.5 } },
  { id: 'party', label: 'Fiesta', cat: 'night', dot: '#7c3aed', p: { foundation: 0.4, highlight: 0.5, blush: 0.25, blushColor: '#e879a8', shadow: 0.7, shadowColor: '#6d28d9', shadowStyle: 'outer', liner: 0.8, linerStyle: 'graphic', linerColor: '#1e1b4b', lashes: 0.8, lashStyle: 'long', lips: 0.7, lipsColor: '#b4325a', lipFinish: 'gloss', shimmer: 0.6, shimmerColor: '#e9d5ff', lenses: 0.3, lensColor: '#7c6bc4' } },
  { id: 'retro', label: 'Pin-up', cat: 'night', dot: '#be123c', p: { foundation: 0.55, concealer: 0.4, blush: 0.25, blushColor: '#e8767c', liner: 1, linerStyle: 'cat', lashes: 0.8, lashStyle: 'false', lips: 0.9, lipsColor: '#be123c', lipFinish: 'matte', lipLiner: 0.5, shadow: 0.2, shadowColor: '#c9a48f', shadowStyle: 'wash' } },
  // ── Atrevidos
  { id: 'goth', label: 'Gótico', cat: 'bold', dot: '#1a0d12', p: { foundation: 0.6, foundationColor: '#ecc8b0', concealer: 0.4, contour: 0.45, shadow: 0.8, shadowColor: '#111111', shadowStyle: 'smoky', liner: 1, linerStyle: 'thick', lashes: 0.8, lashStyle: 'long', lips: 0.9, lipsColor: '#1a0d12', lipFinish: 'matte', lipLiner: 0.4 } },
  { id: 'blueliner', label: 'Delineado azul', cat: 'bold', dot: '#2563eb', p: { foundation: 0.4, concealer: 0.4, blush: 0.2, liner: 0.95, linerStyle: 'graphic', linerColor: '#2563eb', lashes: 0.7, lashStyle: 'long', lips: 0.5, lipsColor: '#c98a82', lipFinish: 'satin' } },
  { id: 'sunset', label: 'Atardecer', cat: 'bold', dot: '#ea580c', p: { foundation: 0.4, highlight: 0.4, highlightColor: '#ffd59a', blush: 0.35, blushColor: '#f08a6a', shadow: 0.7, shadowColor: '#ea580c', shadowStyle: 'gradient', shimmer: 0.35, shimmerColor: '#ffd27a', liner: 0.6, linerStyle: 'wing', lashes: 0.75, lashStyle: 'volume', lips: 0.55, lipsColor: '#c2410c', lipFinish: 'satin' } },
  { id: 'festival', label: 'Festival', cat: 'bold', dot: '#db2777', p: { foundation: 0.35, highlight: 0.5, highlightColor: '#f5e1ff', shadow: 0.55, shadowColor: '#7c3aed', shadowStyle: 'outer', shimmer: 0.8, shimmerColor: '#e9d5ff', liner: 0.7, linerStyle: 'graphic', linerColor: '#db2777', lashes: 0.7, lashStyle: 'long', lips: 0.6, lipsColor: '#db2777', lipFinish: 'gloss' } },
  { id: 'emerald', label: 'Esmeralda', cat: 'bold', dot: '#0f766e', p: { foundation: 0.4, concealer: 0.35, shadow: 0.6, shadowColor: '#0f766e', shadowStyle: 'gradient', shimmer: 0.3, shimmerColor: '#d4af37', liner: 0.7, linerStyle: 'wing', lashes: 0.75, lashStyle: 'volume', lips: 0.55, lipsColor: '#b4325a', lipFinish: 'satin', blush: 0.2, blushColor: '#d98880' } },
  // ── Glam II (Dec 2026): stronger brows, contour, highlight and blush; some with face art (ART_STYLES in faceArt.ts)
  { id: 'sculpted', label: 'Glam esculpido', cat: 'glam', dot: '#a8705f', p: { foundation: 0.6, concealer: 0.55, contour: 0.62, contourColor: '#8a5a44', highlight: 0.65, highlightColor: '#ffe9c2', blush: 0.3, blushColor: '#c98070', browMakeup: 0.75, browStyle: 'defined', browTone: -0.4, shadow: 0.55, shadowColor: '#7a4e3a', shadowStyle: 'gradient', liner: 0.8, linerStyle: 'wing', lashes: 0.9, lashStyle: 'false', lips: 0.65, lipsColor: '#b98676', lipFinish: 'gloss', lipLiner: 0.6, lipLinerColor: '#7a4a3a', lipLinerStyle: 'defined' } },
  { id: 'brownglam', label: 'Ahumado marrón glam', cat: 'glam', dot: '#6b4030', p: { foundation: 0.55, concealer: 0.5, contour: 0.6, highlight: 0.55, highlightColor: '#ffd9a0', blush: 0.35, blushColor: '#c47a62', browMakeup: 0.8, browStyle: 'arched', browTone: -0.4, shadow: 0.8, shadowColor: '#5a3424', shadowStyle: 'smoky', shimmer: 0.35, shimmerColor: '#e8b27a', liner: 0.8, linerStyle: 'smudge', linerColor: '#2a1a12', lashes: 0.95, lashStyle: 'false', lips: 0.6, lipsColor: '#a8705f', lipFinish: 'satin', lipLiner: 0.5 } },
  { id: 'nude90', label: 'Nude 90s perfilado', cat: 'trend', dot: '#9a6a58', p: { foundation: 0.5, concealer: 0.45, contour: 0.5, contourColor: '#8a5a44', highlight: 0.25, blush: 0.25, blushColor: '#b87a68', browMakeup: 0.8, browStyle: 'thin', browTone: -0.4, shadow: 0.5, shadowColor: '#7a5a48', shadowStyle: 'lid', liner: 0.6, linerStyle: 'smudge', linerColor: BROWN, lashes: 0.6, lashStyle: 'natural', lips: 0.75, lipsColor: '#a87562', lipFinish: 'satin', lipLiner: 0.9, lipLinerColor: '#5a3226', lipLinerStyle: 'defined' } },
  { id: 'bridalglow', label: 'Novia luminosa', cat: 'glam', dot: '#f0b0a8', p: { foundation: 0.5, concealer: 0.5, contour: 0.3, highlight: 0.75, highlightColor: '#fff4e3', blush: 0.45, blushColor: '#efa09a', browMakeup: 0.65, browStyle: 'soft', shadow: 0.4, shadowColor: '#d0a090', shadowStyle: 'gradient', shimmer: 0.35, shimmerColor: '#fff1d6', liner: 0.45, linerStyle: 'thin', linerColor: BROWN, lashes: 0.8, lashStyle: 'volume', lips: 0.55, lipsColor: '#d68a86', lipFinish: 'gloss', art: 1, artStyle: 'innerSparkle' } },
  { id: 'catglam', label: 'Ojo de gato', cat: 'glam', dot: '#111111', p: { foundation: 0.55, concealer: 0.5, contour: 0.55, highlight: 0.5, blush: 0.25, blushColor: '#d98880', browMakeup: 0.7, browStyle: 'arched', browTone: -0.4, shadow: 0.35, shadowColor: '#8a6a58', shadowStyle: 'outer', liner: 1, linerStyle: 'cat', lashes: 0.95, lashStyle: 'false', lips: 0.6, lipsColor: '#b5736b', lipFinish: 'satin', lipLiner: 0.4, art: 1, artStyle: 'catWing' } },
  { id: 'cutcrease', label: 'Cut-crease', cat: 'glam', dot: '#c9a07a', p: { foundation: 0.55, concealer: 0.5, contour: 0.55, highlight: 0.55, blush: 0.3, blushColor: '#d98c80', browMakeup: 0.7, browStyle: 'defined', browTone: -0.4, shadow: 0.55, shadowColor: '#e8c9a8', shadowStyle: 'lid', shimmer: 0.55, shimmerColor: '#ffe3b3', liner: 0.85, linerStyle: 'wing', lashes: 0.95, lashStyle: 'false', lips: 0.6, lipsColor: '#b88070', lipFinish: 'satin', lipLiner: 0.5, art: 1, artStyle: 'cutCrease' } },
  { id: 'coppergems', label: 'Cobre con cristales', cat: 'glam', dot: '#b4622d', p: { foundation: 0.5, concealer: 0.45, contour: 0.5, highlight: 0.6, highlightColor: '#ffd59a', blush: 0.35, blushColor: '#d0805a', browMakeup: 0.8, browStyle: 'arched', browTone: -0.4, shadow: 0.9, shadowColor: '#a4502a', shadowStyle: 'gradient', shimmer: 0.55, shimmerColor: '#ffc27a', liner: 0.7, linerStyle: 'wing', linerColor: '#2a1a12', lashes: 0.9, lashStyle: 'volume', lips: 0.55, lipsColor: '#a8604a', lipFinish: 'gloss', art: 1, artStyle: 'copperGems' } },
  { id: 'draping', label: 'Draping de colorete', cat: 'trend', dot: '#e46a86', p: { foundation: 0.45, concealer: 0.4, contour: 0.45, contourColor: '#b0606a', highlight: 0.5, blush: 0.7, blushColor: '#e46a86', browMakeup: 0.65, browStyle: 'soft', shadow: 0.35, shadowColor: '#d07a8a', shadowStyle: 'wash', liner: 0.4, linerStyle: 'thin', linerColor: BROWN, lashes: 0.7, lashStyle: 'volume', lips: 0.55, lipsColor: '#d0607a', lipFinish: 'satin' } },
  { id: 'freckles', label: 'Pecas y rubor', cat: 'trend', dot: '#d9846a', p: { foundation: 0.3, concealer: 0.35, highlight: 0.45, highlightColor: '#fff3e3', blush: 0.6, blushColor: '#ef8a7a', browMakeup: 0.65, browStyle: 'soft', shadow: 0.25, shadowColor: '#d9946a', shadowStyle: 'wash', lashes: 0.55, lashStyle: 'natural', lips: 0.5, lipsColor: '#d97a6a', lipFinish: 'gloss', art: 1, artStyle: 'freckles' } },
  { id: 'cloud', label: 'Piel de nube', cat: 'day', dot: '#e8b4aa', p: { foundation: 0.65, concealer: 0.5, contour: 0.25, highlight: 0.15, blush: 0.4, blushColor: '#e8a0a0', browMakeup: 0.6, browStyle: 'soft', shadow: 0.25, shadowColor: '#c9a090', shadowStyle: 'wash', lashes: 0.5, lashStyle: 'natural', lips: 0.5, lipsColor: '#c97a7a', lipFinish: 'matte', lipLiner: 0.45, lipLinerStyle: 'ombre' } },
  { id: 'chrome', label: 'Párpado cromado', cat: 'night', dot: '#c0c6d0', p: { foundation: 0.5, concealer: 0.45, contour: 0.5, highlight: 0.65, highlightColor: '#f0f4ff', blush: 0.2, blushColor: '#c9909a', browMakeup: 0.7, browStyle: 'defined', browTone: -0.4, shadow: 0.7, shadowColor: '#9aa3b2', shadowStyle: 'lid', shimmer: 0.9, shimmerColor: '#e5e7eb', liner: 0.7, linerStyle: 'thin', lashes: 0.85, lashStyle: 'long', lips: 0.5, lipsColor: '#b88a86', lipFinish: 'gloss', art: 1, artStyle: 'innerSparkle' } },
  // ── Artísticos: graphic / editorial looks with paint, splatter and gems
  { id: 'neonrainbow', label: 'Neón arcoíris', cat: 'art', dot: '#ff2d95', p: { foundation: 0.5, concealer: 0.45, contour: 0.45, highlight: 0.5, blush: 0.3, blushColor: '#f472b6', browMakeup: 0.8, browStyle: 'defined', browTone: -0.4, liner: 0.9, linerStyle: 'graphic', lashes: 0.8, lashStyle: 'long', lips: 0.6, lipsColor: '#ff3d8b', lipFinish: 'gloss', art: 1, artStyle: 'rainbowWing' } },
  { id: 'splash', label: 'Salpicado de color', cat: 'art', dot: '#1fb6ff', p: { foundation: 0.45, concealer: 0.4, highlight: 0.4, blush: 0.35, blushColor: '#ff7aa8', browMakeup: 0.65, browStyle: 'soft', browTone: -0.4, shadow: 0.55, shadowColor: '#1fb6ff', shadowStyle: 'lid', liner: 0.6, linerStyle: 'thin', lashes: 0.7, lashStyle: 'long', lips: 0.6, lipsColor: '#ff2d95', lipFinish: 'gloss', art: 1, artStyle: 'splatterFace' } },
  { id: 'colourpowder', label: 'Polvo de color', cat: 'art', dot: '#ff4fa3', p: { foundation: 0.45, concealer: 0.4, highlight: 0.45, blush: 0.45, blushColor: '#ff7ab8', browMakeup: 0.65, browStyle: 'soft', browColor: '#c0428a', shadow: 0.5, shadowColor: '#b04dff', shadowStyle: 'wash', lashes: 0.75, lashStyle: 'long', lips: 0.55, lipsColor: '#e0408a', lipFinish: 'gloss', art: 1, artStyle: 'powderBrows' } },
  { id: 'graphicwing', label: 'Ala gráfica negra', cat: 'art', dot: '#18181b', p: { foundation: 0.55, concealer: 0.5, contour: 0.5, highlight: 0.45, blush: 0.2, blushColor: '#c9909a', browMakeup: 0.85, browStyle: 'defined', browTone: -0.4, liner: 1, linerStyle: 'graphic', lashes: 0.85, lashStyle: 'long', lips: 0.55, lipsColor: '#a8705f', lipFinish: 'matte', lipLiner: 0.5, art: 1, artStyle: 'graphicWing' } },
  { id: 'redpigment', label: 'Rojo con pigmento', cat: 'art', dot: '#d1122f', p: { foundation: 0.55, concealer: 0.5, contour: 0.5, highlight: 0.45, blush: 0.35, blushColor: '#d9606a', browMakeup: 0.85, browStyle: 'thick', browTone: -0.4, shadow: 0.35, shadowColor: '#a4303a', shadowStyle: 'outer', liner: 0.7, linerStyle: 'classic', lashes: 0.8, lashStyle: 'volume', lips: 0.95, lipsColor: '#c8102e', lipFinish: 'matte', lipLiner: 0.6, lipLinerColor: '#8f0b22', art: 1, artStyle: 'redPigment' } },
  { id: 'crystaltears', label: 'Lágrimas de cristal', cat: 'art', dot: '#bfe3ff', p: { foundation: 0.45, concealer: 0.45, highlight: 0.65, highlightColor: '#f0f4ff', blush: 0.35, blushColor: '#e8a0c0', browMakeup: 0.65, browStyle: 'soft', shadow: 0.55, shadowColor: '#9a8ad0', shadowStyle: 'gradient', shimmer: 0.7, shimmerColor: '#e9d5ff', liner: 0.6, linerStyle: 'wing', lashes: 0.8, lashStyle: 'long', lips: 0.55, lipsColor: '#c98aa8', lipFinish: 'gloss', art: 1, artStyle: 'glitterTears' } },
  { id: 'hairstars', label: 'Brillos en el pelo', cat: 'art', dot: '#ffe9a8', p: { foundation: 0.45, concealer: 0.45, contour: 0.35, highlight: 0.6, highlightColor: '#fff3e3', blush: 0.4, blushColor: '#efa09a', browMakeup: 0.7, browStyle: 'soft', shadow: 0.45, shadowColor: '#d0a080', shadowStyle: 'gradient', shimmer: 0.5, shimmerColor: '#ffd27a', liner: 0.5, linerStyle: 'wing', linerColor: BROWN, lashes: 0.75, lashStyle: 'volume', lips: 0.5, lipsColor: '#d08a86', lipFinish: 'gloss', art: 1, artStyle: 'hairStars' } },
  { id: 'doubleneon', label: 'Doble rabillo neón', cat: 'art', dot: '#00e5ff', p: { foundation: 0.5, concealer: 0.45, contour: 0.4, highlight: 0.45, blush: 0.25, blushColor: '#f472b6', browMakeup: 0.8, browStyle: 'straight', browTone: -0.4, liner: 0.9, linerStyle: 'wing', lashes: 0.8, lashStyle: 'long', lips: 0.55, lipsColor: '#d04a9a', lipFinish: 'satin', art: 1, artStyle: 'doubleNeon' } },
  { id: 'bluecorner', label: 'Lagrimal azul', cat: 'art', dot: '#1f6bff', p: { foundation: 0.5, concealer: 0.45, contour: 0.4, highlight: 0.5, blush: 0.25, blushColor: '#e8a0a0', browMakeup: 0.75, browStyle: 'defined', browTone: -0.4, shadow: 0.35, shadowColor: '#7fa6e8', shadowStyle: 'lid', liner: 0.8, linerStyle: 'thin', lashes: 0.8, lashStyle: 'long', lips: 0.5, lipsColor: '#c98a82', lipFinish: 'satin', art: 1, artStyle: 'innerBlue' } },
  { id: 'neonunder', label: 'Neón bajo el ojo', cat: 'art', dot: '#8a5cff', p: { foundation: 0.5, concealer: 0.45, contour: 0.45, highlight: 0.5, blush: 0.3, blushColor: '#e879a8', browMakeup: 0.65, browStyle: 'soft', browTone: -0.4, shadow: 0.35, shadowColor: '#c0a0e8', shadowStyle: 'wash', liner: 0.6, linerStyle: 'thin', lashes: 0.85, lashStyle: 'long', lips: 0.55, lipsColor: '#b4325a', lipFinish: 'gloss', art: 1, artStyle: 'neonUnder' } },
  { id: 'sunsetpaint', label: 'Pintura atardecer', cat: 'art', dot: '#ff5e3a', p: { foundation: 0.5, concealer: 0.45, contour: 0.45, highlight: 0.55, highlightColor: '#ffd59a', blush: 0.45, blushColor: '#f08a6a', browMakeup: 0.7, browStyle: 'defined', browTone: -0.4, liner: 0.7, linerStyle: 'wing', lashes: 0.85, lashStyle: 'long', lips: 0.6, lipsColor: '#c2410c', lipFinish: 'gloss', art: 1, artStyle: 'sunsetPaint' } },
];

/** Ready-made lip styles (colour + texture + liner + edge), shown on her own lips in Labios › Estilos. */
const LIP_STYLES: { id: string; label: string; p: MakeupParams }[] = [
  { id: 'classic-red', label: 'Rojo clásico', p: { lips: 0.9, lipsColor: '#be123c', lipFinish: 'satin', lipLiner: 0.4, lipLinerStyle: 'defined' } },
  { id: 'matte-red', label: 'Rojo mate', p: { lips: 0.9, lipsColor: '#9f1239', lipFinish: 'matte', lipLiner: 0.5, lipLinerStyle: 'defined' } },
  { id: 'everyday-nude', label: 'Nude diario', p: { lips: 0.6, lipsColor: '#c08a77', lipFinish: 'satin' } },
  { id: 'nude-90s', label: 'Nude años 90', p: { lips: 0.7, lipsColor: '#a8705f', lipFinish: 'matte', lipLiner: 0.75, lipLinerStyle: 'defined', lipLinerColor: '#6b2f2a', lipLinerWidth: 0.5 } },
  { id: 'pink-gloss', label: 'Rosa gloss', p: { lips: 0.6, lipsColor: '#f472b6', lipFinish: 'gloss' } },
  { id: 'baby-pink', label: 'Rosa bebé', p: { lips: 0.55, lipsColor: '#f9a8d4', lipFinish: 'satin' } },
  { id: 'korean', label: 'Coreano', p: { lips: 0.35, lipsColor: '#e0356a', lipFinish: 'satin', lipLiner: 0.9, lipLinerStyle: 'korean', lipLinerWidth: 0.6 } },
  { id: 'berry-ombre', label: 'Degradado frambuesa', p: { lips: 0.7, lipsColor: '#b4325a', lipFinish: 'satin', lipLiner: 0.8, lipLinerStyle: 'ombre', lipLinerColor: '#4a1030', lipLinerWidth: 0.55 } },
  { id: 'wine', label: 'Vino mate', p: { lips: 0.9, lipsColor: '#5b1a2a', lipFinish: 'matte', lipLiner: 0.5, lipLinerStyle: 'defined' } },
  { id: 'summer-coral', label: 'Coral verano', p: { lips: 0.6, lipsColor: '#fb7d6b', lipFinish: 'gloss' } },
  { id: 'terracotta', label: 'Terracota', p: { lips: 0.7, lipsColor: '#c2410c', lipFinish: 'matte' } },
  { id: 'chocolate', label: 'Chocolate', p: { lips: 0.8, lipsColor: '#6e3b2a', lipFinish: 'matte', lipLiner: 0.6, lipLinerStyle: 'defined', lipLinerColor: '#3b1a14' } },
  { id: 'fuller', label: 'Labios llenos', p: { lips: 0.6, lipsColor: '#c98478', lipFinish: 'gloss', lipSpread: 0.6, lipLiner: 0.6, lipLinerStyle: 'overline', lipLinerColor: '#8b4a3c' } },
  { id: 'stain', label: 'Tinte de fresa', p: { lips: 0.3, lipsColor: '#e11d48', lipFinish: 'satin', lipLiner: 0.75, lipLinerStyle: 'korean', lipLinerWidth: 0.4 } },
  { id: 'clear-gloss', label: 'Brillo transparente', p: { lips: 0.25, lipsColor: '#e8949a', lipFinish: 'gloss' } },
  // wearable everyday / evening looks
  { id: 'mlbb', label: 'Tus labios, mejor', p: { lips: 0.45, lipsColor: '#c98478', lipFinish: 'satin', lipLiner: 0.35, lipLinerStyle: 'soft', lipLinerColor: '#a8705f' } },
  { id: 'rosy-nude', label: 'Nude rosado', p: { lips: 0.6, lipsColor: '#d6a38c', lipFinish: 'satin', lipLiner: 0.4, lipLinerStyle: 'defined', lipLinerColor: '#b8746a' } },
  { id: 'peach-nude', label: 'Nude melocotón', p: { lips: 0.6, lipsColor: '#e3b5a4', lipFinish: 'gloss' } },
  { id: 'glazed', label: 'Glaseado', p: { lips: 0.45, lipsColor: '#d4a08a', lipFinish: 'gloss', lipLiner: 0.45, lipLinerStyle: 'soft', lipLinerColor: '#9a5a45' } },
  { id: 'latte-liner', label: 'Latte perfilado', p: { lips: 0.55, lipsColor: '#c08a77', lipFinish: 'gloss', lipLiner: 0.7, lipLinerStyle: 'ombre', lipLinerColor: '#6e3b2a', lipLinerWidth: 0.45 } },
  { id: 'cinnamon', label: 'Canela', p: { lips: 0.7, lipsColor: '#b8746a', lipFinish: 'matte', lipLiner: 0.45, lipLinerStyle: 'defined', lipLinerColor: '#8b4a3c' } },
  { id: 'dusty-rose', label: 'Rosa empolvado', p: { lips: 0.65, lipsColor: '#d9737a', lipFinish: 'matte', lipLiner: 0.35, lipLinerStyle: 'soft' } },
  { id: 'mauve', label: 'Malva', p: { lips: 0.65, lipsColor: '#8e4b6b', lipFinish: 'satin', lipLiner: 0.35, lipLinerStyle: 'defined' } },
  { id: 'everyday-pink', label: 'Rosa de diario', p: { lips: 0.55, lipsColor: '#e8949a', lipFinish: 'satin' } },
  { id: 'soft-coral', label: 'Coral suave', p: { lips: 0.5, lipsColor: '#f0705a', lipFinish: 'satin' } },
  { id: 'cherry-gloss', label: 'Cereza gloss', p: { lips: 0.75, lipsColor: '#be123c', lipFinish: 'gloss' } },
  { id: 'brick', label: 'Rojo ladrillo', p: { lips: 0.8, lipsColor: '#a3162b', lipFinish: 'matte', lipLiner: 0.4, lipLinerStyle: 'defined', lipLinerColor: '#5c1a1b' } },
  { id: 'orange-red', label: 'Rojo anaranjado', p: { lips: 0.85, lipsColor: '#dc2626', lipFinish: 'satin', lipLiner: 0.35, lipLinerStyle: 'defined' } },
  { id: 'raspberry', label: 'Frambuesa', p: { lips: 0.75, lipsColor: '#e0356a', lipFinish: 'satin', lipLiner: 0.35, lipLinerStyle: 'defined' } },
  { id: 'berry-stain', label: 'Tinte frambuesa', p: { lips: 0.3, lipsColor: '#9d2a52', lipFinish: 'satin', lipLiner: 0.7, lipLinerStyle: 'korean', lipLinerWidth: 0.45 } },
  { id: 'caramel-gloss', label: 'Caramelo gloss', p: { lips: 0.6, lipsColor: '#a8705f', lipFinish: 'gloss' } },
  { id: 'brownie', label: 'Brownie mate', p: { lips: 0.8, lipsColor: '#5a2e22', lipFinish: 'matte', lipLiner: 0.5, lipLinerStyle: 'defined', lipLinerColor: '#3b1a14' } },
  { id: 'evening-berry', label: 'Frambuesa de noche', p: { lips: 0.85, lipsColor: '#7a2048', lipFinish: 'satin', lipLiner: 0.55, lipLinerStyle: 'defined', lipLinerColor: '#4a1030' } },
  { id: 'red-black-ombre', label: 'Rojo y negro', p: { lips: 0.8, lipsColor: '#be123c', lipFinish: 'satin', lipLiner: 0.8, lipLinerStyle: 'ombre', lipLinerColor: '#111111', lipLinerWidth: 0.6 } },
  { id: 'plum', label: 'Ciruela', p: { lips: 0.8, lipsColor: '#6b21a8', lipFinish: 'satin', lipLiner: 0.4, lipLinerStyle: 'soft' } },
  { id: 'goth', label: 'Gótico', p: { lips: 0.9, lipsColor: '#111111', lipFinish: 'matte', lipLiner: 0.5, lipLinerStyle: 'defined' } },
];
/** What a lip style sets (cleared first, so styles don't mix). */
const LIP_KEYS = ['lips', 'lipsColor', 'lipFinish', 'lipLiner', 'lipLinerStyle', 'lipLinerColor', 'lipLinerWidth', 'lipSpread'] as const;

interface ProductStyle {
  id: string;
  label: string;
  p: MakeupParams;
}
interface ProductStyles {
  /** the product's amount key (the «Intensidad» slider) */
  amount: keyof MakeupParams;
  /** what a style sets (cleared first, so styles don't mix) */
  keys: readonly (keyof MakeupParams)[];
  styles: ProductStyle[];
}
const ps = (id: string, label: string, p: MakeupParams): ProductStyle => ({ id, label, p });

/** Ready-made styles per product («Estilos | Personalizar»), shown on her own face / eye / lips. */
export const PRODUCT_STYLES: Partial<Record<string, ProductStyles>> = {
  lips: { amount: 'lips', keys: LIP_KEYS, styles: LIP_STYLES },
  foundation: {
    amount: 'foundation',
    keys: ['foundation', 'foundationColor'],
    styles: [
      ps('skin-tint', 'Tinte de piel', { foundation: 0.3, foundationColor: '' }),
      ps('natural', 'Natural', { foundation: 0.5, foundationColor: '' }),
      ps('satin', 'Satinada', { foundation: 0.65, foundationColor: '' }),
      ps('full', 'Cobertura total', { foundation: 0.9, foundationColor: '' }),
      ps('porcelain', 'Porcelana', { foundation: 0.6, foundationColor: '#f3d9c8' }),
      ps('light', 'Clara', { foundation: 0.55, foundationColor: '#ecc8b0' }),
      ps('beige', 'Beige', { foundation: 0.55, foundationColor: '#e0b393' }),
      ps('golden', 'Dorada', { foundation: 0.55, foundationColor: '#d4a17e' }),
      ps('tan', 'Bronceada', { foundation: 0.55, foundationColor: '#c48a65' }),
      ps('caramel', 'Caramelo', { foundation: 0.55, foundationColor: '#a8704e' }),
      ps('cocoa', 'Cacao', { foundation: 0.55, foundationColor: '#8a5639' }),
      ps('espresso', 'Café', { foundation: 0.55, foundationColor: '#6b3f28' }),
    ],
  },
  concealer: {
    amount: 'concealer',
    keys: ['concealer'],
    styles: [
      ps('light', 'Ligero', { concealer: 0.3 }),
      ps('natural', 'Natural', { concealer: 0.5 }),
      ps('bright', 'Ojos descansados', { concealer: 0.75 }),
      ps('full', 'Cobertura total', { concealer: 1 }),
    ],
  },
  contour: {
    amount: 'contour',
    keys: ['contour', 'contourColor'],
    styles: [
      ps('soft', 'Suave', { contour: 0.3, contourColor: '#a88b7a' }),
      ps('natural', 'Natural', { contour: 0.45, contourColor: '#8f7468' }),
      ps('sculpted', 'Esculpido', { contour: 0.7, contourColor: '#7d5a4b' }),
      ps('cool', 'Frío', { contour: 0.5, contourColor: '#7a6158' }),
      ps('bronzer', 'Bronceado', { contour: 0.5, contourColor: '#b08a70' }),
      ps('warm', 'Cálido', { contour: 0.5, contourColor: '#8b6a58' }),
      ps('deep', 'Intenso', { contour: 0.6, contourColor: '#5c3d30' }),
      ps('dramatic', 'Dramático', { contour: 0.85, contourColor: '#4a3128' }),
    ],
  },
  highlight: {
    amount: 'highlight',
    keys: ['highlight', 'highlightColor'],
    styles: [
      ps('dewy', 'Piel jugosa', { highlight: 0.35, highlightColor: '#fff8f0' }),
      ps('champagne', 'Champán', { highlight: 0.55, highlightColor: '#f7e7ce' }),
      ps('pearl', 'Perla', { highlight: 0.55, highlightColor: '#fff8f0' }),
      ps('gold', 'Dorado', { highlight: 0.6, highlightColor: '#ffd98a' }),
      ps('rose-gold', 'Oro rosa', { highlight: 0.55, highlightColor: '#f4c2b0' }),
      ps('pink', 'Rosado', { highlight: 0.5, highlightColor: '#ffd1dc' }),
      ps('icy', 'Helado', { highlight: 0.55, highlightColor: '#eaf4ff' }),
      ps('bronze', 'Bronce', { highlight: 0.55, highlightColor: '#e0a96d' }),
      ps('glass', 'Piel de cristal', { highlight: 0.8, highlightColor: '#f0e6ff' }),
      ps('blinding', 'Brillo total', { highlight: 1, highlightColor: '#f7e7ce' }),
    ],
  },
  blush: {
    amount: 'blush',
    keys: ['blush', 'blushColor'],
    styles: [
      ps('flush', 'Rubor natural', { blush: 0.3, blushColor: '#e8767c' }),
      ps('soft-pink', 'Rosa suave', { blush: 0.35, blushColor: '#f19a9a' }),
      ps('peach', 'Melocotón', { blush: 0.4, blushColor: '#fdba74' }),
      ps('coral', 'Coral', { blush: 0.4, blushColor: '#fb923c' }),
      ps('baby', 'Rosa bebé', { blush: 0.4, blushColor: '#f9a8d4' }),
      ps('doll', 'Muñeca', { blush: 0.6, blushColor: '#ff8fab' }),
      ps('berry', 'Frambuesa', { blush: 0.45, blushColor: '#e11d48' }),
      ps('terracotta', 'Terracota', { blush: 0.45, blushColor: '#d97757' }),
      ps('sunkissed', 'Besada por el sol', { blush: 0.4, blushColor: '#b9785f' }),
      ps('lilac', 'Lila', { blush: 0.35, blushColor: '#c084fc' }),
    ],
  },
  shadow: {
    amount: 'shadow',
    keys: ['shadow', 'shadowColor', 'shadowStyle'],
    styles: [
      ps('nude-wash', 'Nude', { shadow: 0.4, shadowColor: '#c9a48f', shadowStyle: 'wash' }),
      ps('soft-brown', 'Marrón suave', { shadow: 0.5, shadowColor: '#a57a64', shadowStyle: 'gradient' }),
      ps('rose', 'Rosado', { shadow: 0.5, shadowColor: '#e7a9a0', shadowStyle: 'lid' }),
      ps('bronze', 'Bronce', { shadow: 0.6, shadowColor: '#9a5a2a', shadowStyle: 'gradient' }),
      ps('gold', 'Dorado', { shadow: 0.55, shadowColor: '#d4af37', shadowStyle: 'lid' }),
      ps('mauve', 'Malva', { shadow: 0.55, shadowColor: '#8b5e83', shadowStyle: 'outer' }),
      ps('smoky-brown', 'Ahumado marrón', { shadow: 0.7, shadowColor: '#7a4a3a', shadowStyle: 'smoky' }),
      ps('smoky-black', 'Ahumado negro', { shadow: 0.8, shadowColor: '#111111', shadowStyle: 'smoky' }),
      ps('plum', 'Ciruela', { shadow: 0.65, shadowColor: '#5b2a4a', shadowStyle: 'outer' }),
      ps('purple', 'Violeta', { shadow: 0.6, shadowColor: '#6d28d9', shadowStyle: 'gradient' }),
      ps('navy', 'Azul noche', { shadow: 0.6, shadowColor: '#1e3a8a', shadowStyle: 'smoky' }),
      ps('emerald', 'Esmeralda', { shadow: 0.6, shadowColor: '#0f766e', shadowStyle: 'gradient' }),
      ps('olive', 'Oliva', { shadow: 0.55, shadowColor: '#4d7c0f', shadowStyle: 'outer' }),
      ps('pink-pop', 'Rosa intenso', { shadow: 0.6, shadowColor: '#c45b8a', shadowStyle: 'lid' }),
    ],
  },
  liner: {
    amount: 'liner',
    keys: ['liner', 'linerColor', 'linerStyle'],
    styles: [
      ps('tightline', 'Discreto', { liner: 0.6, linerColor: '#3b2416', linerStyle: 'thin' }),
      ps('classic', 'Clásico', { liner: 0.85, linerColor: '#141414', linerStyle: 'classic' }),
      ps('soft-brown', 'Marrón suave', { liner: 0.7, linerColor: '#5a3a2a', linerStyle: 'smudge' }),
      ps('kitten', 'Rabillo corto', { liner: 0.85, linerColor: '#141414', linerStyle: 'wing' }),
      ps('cat', 'Ojo de gato', { liner: 1, linerColor: '#141414', linerStyle: 'cat' }),
      ps('bold', 'Grueso', { liner: 1, linerColor: '#141414', linerStyle: 'thick' }),
      ps('puppy', 'Ojos de cachorro', { liner: 0.85, linerColor: '#3b2416', linerStyle: 'puppy' }),
      ps('smoky', 'Ahumado', { liner: 0.9, linerColor: '#141414', linerStyle: 'smudge' }),
      ps('full', 'Ojo completo', { liner: 0.85, linerColor: '#141414', linerStyle: 'both' }),
      ps('double', 'Doble', { liner: 0.9, linerColor: '#141414', linerStyle: 'double' }),
      ps('graphic', 'Gráfico', { liner: 1, linerColor: '#141414', linerStyle: 'graphic' }),
      ps('blue', 'Azul', { liner: 0.9, linerColor: '#2563eb', linerStyle: 'wing' }),
      ps('teal', 'Verde azulado', { liner: 0.9, linerColor: '#0f766e', linerStyle: 'classic' }),
      ps('purple', 'Violeta', { liner: 0.9, linerColor: '#7c3aed', linerStyle: 'cat' }),
      ps('gold', 'Dorado', { liner: 0.85, linerColor: '#d4af37', linerStyle: 'lower' }),
      ps('white', 'Blanco', { liner: 0.8, linerColor: '#ffffff', linerStyle: 'graphic' }),
    ],
  },
  lashes: {
    amount: 'lashes',
    keys: ['lashes', 'lashColor', 'lashStyle'],
    styles: [
      ps('mascara', 'Solo máscara', { lashes: 0.5, lashColor: '#1a1310', lashStyle: 'natural' }),
      ps('natural', 'Naturales', { lashes: 0.75, lashColor: '#121212', lashStyle: 'natural' }),
      ps('volume', 'Volumen', { lashes: 0.85, lashColor: '#121212', lashStyle: 'volume' }),
      ps('long', 'Largas', { lashes: 0.85, lashColor: '#121212', lashStyle: 'long' }),
      ps('false', 'Postizas', { lashes: 1, lashColor: '#121212', lashStyle: 'false' }),
      ps('doll', 'Muñeca', { lashes: 0.9, lashColor: '#121212', lashStyle: 'doll' }),
      ps('lower', 'Abajo también', { lashes: 0.8, lashColor: '#121212', lashStyle: 'lower' }),
      ps('brown', 'Marrones', { lashes: 0.75, lashColor: '#3b2416', lashStyle: 'natural' }),
      ps('blue', 'Azules', { lashes: 0.8, lashColor: '#1e3a8a', lashStyle: 'long' }),
      ps('plum', 'Ciruela', { lashes: 0.8, lashColor: '#4c1d95', lashStyle: 'volume' }),
    ],
  },
  lenses: {
    amount: 'lenses',
    keys: ['lenses', 'lensColor'],
    styles: [
      ps('hazel', 'Avellana', { lenses: 0.45, lensColor: '#8e6b3e' }),
      ps('honey', 'Miel', { lenses: 0.5, lensColor: '#b8860b' }),
      ps('green', 'Verde', { lenses: 0.5, lensColor: '#4d8c57' }),
      ps('blue', 'Azul', { lenses: 0.5, lensColor: '#4f86c6' }),
      ps('grey', 'Gris', { lenses: 0.5, lensColor: '#8a9aa8' }),
      ps('violet', 'Violeta', { lenses: 0.55, lensColor: '#7c6bc4' }),
      ps('aqua', 'Turquesa', { lenses: 0.55, lensColor: '#2aa6a6' }),
      ps('dark', 'Marrón oscuro', { lenses: 0.5, lensColor: '#3b2416' }),
    ],
  },
  shimmer: {
    amount: 'shimmer',
    keys: ['shimmer', 'shimmerColor'],
    styles: [
      ps('subtle', 'Sutil', { shimmer: 0.3, shimmerColor: '#fff4d6' }),
      ps('gold', 'Dorada', { shimmer: 0.6, shimmerColor: '#ffd27a' }),
      ps('silver', 'Plateada', { shimmer: 0.6, shimmerColor: '#e5e7eb' }),
      ps('rose', 'Rosa', { shimmer: 0.6, shimmerColor: '#fbcfe8' }),
      ps('lilac', 'Lila', { shimmer: 0.6, shimmerColor: '#e9d5ff' }),
      ps('party', 'De fiesta', { shimmer: 0.9, shimmerColor: '#ffd27a' }),
    ],
  },
  browMakeup: {
    amount: 'browMakeup',
    keys: ['browMakeup', 'browStyle', 'browColor', 'browTone'],
    styles: [
      ps('natural', 'Natural', { browMakeup: 0.6, browStyle: 'natural' }),
      ps('soft', 'Degradada', { browMakeup: 0.7, browStyle: 'soft' }),
      ps('arched', 'Arqueada', { browMakeup: 0.75, browStyle: 'arched' }),
      ps('straight', 'Recta', { browMakeup: 0.7, browStyle: 'straight' }),
      ps('thick', 'Gruesa', { browMakeup: 0.75, browStyle: 'thick' }),
      ps('thin', 'Fina', { browMakeup: 0.75, browStyle: 'thin' }),
      ps('laminated', 'Laminada', { browMakeup: 0.75, browStyle: 'laminated' }),
      ps('defined', 'Definida', { browMakeup: 0.7, browStyle: 'defined', browTone: -0.5 }),
      ps('blonde', 'Rubia', { browMakeup: 0.65, browStyle: 'natural', browColor: '#b8925a' }),
      ps('light-brown', 'Castaño claro', { browMakeup: 0.65, browStyle: 'natural', browColor: '#8a6240' }),
      ps('black', 'Negra', { browMakeup: 0.7, browStyle: 'defined', browColor: '#1c1714' }),
      ps('grey', 'Gris', { browMakeup: 0.6, browStyle: 'natural', browColor: '#8a8580' }),
    ],
  },
};

/** Whether `st` is the style the product is in now (the amount may differ, unless two styles only differ by it). */
export function productStyleOn(item: string, st: ProductStyle, p: MakeupParams): boolean {
  const ps = PRODUCT_STYLES[item];
  if (!ps || !(Number(p[ps.amount]) > 0)) return false;
  const v = (x: unknown) => (x === '' || x == null ? undefined : x); // '' = no colour picked
  const same = (o: MakeupParams, k: keyof MakeupParams) => v(o[k]) === v(st.p[k]);
  const rest = ps.keys.filter((k) => k !== ps.amount);
  if (!rest.every((k) => same(p, k))) return false;
  const twins = ps.styles.filter((s) => rest.every((k) => v(s.p[k]) === v(st.p[k])));
  return twins.length === 1 || p[ps.amount] === st.p[ps.amount];
}

/** Everything a look can set (cleared when another look is picked). */
export const LOOK_KEYS = [
  'foundation', 'foundationColor', 'concealer', 'contour', 'contourColor', 'highlight', 'highlightColor', 'shadow', 'shadowColor', 'shadowStyle',
  'liner', 'linerColor', 'linerStyle', 'lashes', 'lashColor', 'lashStyle', 'lips', 'lipsColor', 'lipFinish', 'lipLiner', 'lenses', 'lensColor',
  'shimmer', 'shimmerColor', 'blush', 'blushColor', 'brows', 'browMakeup', 'browStyle', 'browColor', 'browTone', 'lipLinerColor', 'lipLinerStyle', 'art', 'artStyle',
] as const;

/** A look at `amt` (0…1): its amounts scaled, its colours / styles as they are; the rest of the kit cleared. */
export function lookParams(look: MakeupLook, amt: number): MakeupParams {
  const o: Record<string, unknown> = {};
  for (const k of LOOK_KEYS) o[k] = undefined;
  for (const [k, v] of Object.entries(look.p)) o[k] = typeof v === 'number' ? v * amt : v;
  return o as MakeupParams;
}

/** The hand-drawn lips' layer for the live GPU pass (lipLiveGL.ts): the same layer, finish and relief radius as on lifting. */
export function handLipLayer(f: Face, lip: LipStroke[], light: [number, number, number]) {
  const g = mouthGeo(f);
  const l = eyeArtLayer(g, lip as EyeStroke[], (c) => litCss(c, light));
  return l && { ...l, finish: handLipFinish(lip), r: lipLowR(g) };
}
