import opentype from 'opentype.js';

/**
 * «Fuente con tu letra», the pure part (no DOM, unit-tested): a hand-drawn character is a bitmap (a cell drawn on
 * screen or cut from a photo of the paper template) → traced into closed outlines → a real font file (opentype.js).
 *
 * Every cell has the same guides (fractions of the cell height, top = 0):
 *   CAP  0.10 → top of capitals / ascenders     XH   0.32 → top of small letters
 *   BASE 0.75 → the line letters stand on        bottom 1.0 → descenders (g j p q y)
 * One cell height = EM font units, the baseline sits at y = 0.
 */

export const EM = 1000;
export const GUIDE = { cap: 0.1, xh: 0.32, base: 0.75 };
export const ASC = Math.round(GUIDE.base * EM); // 750
export const DESC = -Math.round((1 - GUIDE.base) * EM); // -250

export const REQUIRED = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'];
export const OPTIONAL = [...'ñÑ¿¡.,:;!?\'"()-@€%&'];
/** drawn once, placed over the base letters to build the accented ones */
export const MARKS = ['´', '¨'];
export const ALL_CELLS = [...REQUIRED, ...OPTIONAL, ...MARKS];
/** accented letter → [base, mark] */
export const ACCENTED: Record<string, [string, string]> = {
  á: ['a', '´'], é: ['e', '´'], í: ['ı', '´'], ó: ['o', '´'], ú: ['u', '´'], ü: ['u', '¨'],
  Á: ['A', '´'], É: ['E', '´'], Í: ['I', '´'], Ó: ['O', '´'], Ú: ['U', '´'], Ü: ['U', '¨'],
};
export const MAX_VARIANTS = 3;

/** one closed outline: flat [x0, y0, x1, y1, …] in font units (y up, baseline 0) */
export type Contour = number[];
export interface Glyph {
  contours: Contour[];
}

/* ---------------- bitmap → outlines ---------------- */

/**
 * Traces the ink of a w×h bitmap (ink[i] = 1) into closed loops along the pixel edges, ink always on the same side,
 * so outer shapes and holes come out with opposite windings (what a font needs). Then simplifies and smooths them.
 */
export function traceBitmap(ink: Uint8Array, w: number, h: number, minArea = 12): number[][] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x] === 1;
  // directed edges keyed by start vertex; vertex id = y * (w + 1) + x
  const W = w + 1;
  const out = new Map<number, number[]>();
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const k = y0 * W + x0;
    const l = out.get(k);
    if (l) l.push(y1 * W + x1);
    else out.set(k, [y1 * W + x1]);
  };
  for (let y = 0; y <= h; y++)
    for (let x = 0; x <= w; x++) {
      // horizontal edge between (x,y-1) above and (x,y) below, from (x,y) to (x+1,y)
      if (x < w) {
        const a = at(x, y - 1), b = at(x, y);
        if (b && !a) add(x + 1, y, x, y); // ink below: go left (ink on the left in screen coords… consistent rule)
        else if (a && !b) add(x, y, x + 1, y);
      }
      if (y < h) {
        const a = at(x - 1, y), b = at(x, y);
        if (b && !a) add(x, y, x, y + 1);
        else if (a && !b) add(x, y + 1, x, y);
      }
    }
  const loops: number[][] = [];
  for (const [start, l] of out) {
    while (l.length) {
      const pts: number[] = [];
      let v = start;
      let next = l.pop()!;
      pts.push(v % W, Math.floor(v / W));
      let guard = 0;
      while (next !== start && guard++ < 1e6) {
        v = next;
        pts.push(v % W, Math.floor(v / W));
        const nl = out.get(v);
        if (!nl || !nl.length) break;
        next = nl.pop()!;
      }
      if (pts.length >= 8 && Math.abs(area(pts)) >= minArea) loops.push(smooth(simplify(pts, 0.9)));
    }
  }
  return loops;
}

/** signed area (shoelace) */
export function area(p: number[]) {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i += 2) {
    const j = (i + 2) % n;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}

/** Ramer–Douglas–Peucker on a closed loop */
function simplify(p: number[], tol: number): number[] {
  const n = p.length / 2;
  if (n < 6) return p;
  const keep = new Uint8Array(n);
  const rdp = (a: number, b: number) => {
    let md = 0, mi = -1;
    const ax = p[a * 2], ay = p[a * 2 + 1], bx = p[(b % n) * 2], by = p[(b % n) * 2 + 1];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((p[i * 2] - ax) * dy - (p[i * 2 + 1] - ay) * dx) / len;
      if (d > md) (md = d), (mi = i);
    }
    if (md > tol && mi > 0) {
      keep[mi] = 1;
      rdp(a, mi);
      rdp(mi, b);
    }
  };
  const half = Math.floor(n / 2);
  keep[0] = keep[half] = 1;
  rdp(0, half);
  rdp(half, n);
  const r: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) r.push(p[i * 2], p[i * 2 + 1]);
  return r.length >= 6 ? r : p;
}

/** one pass of Chaikin corner cutting: pixel staircases become smooth pen lines */
function smooth(p: number[]): number[] {
  const n = p.length / 2;
  if (n < 4) return p;
  const r: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [x0, y0, x1, y1] = [p[i * 2], p[i * 2 + 1], p[j * 2], p[j * 2 + 1]];
    r.push(0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1, 0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1);
  }
  return r;
}

/** Loops traced in a cell bitmap (pixels, y down) → font units (baseline 0, y up). */
export function cellToGlyph(loops: number[][], cellH: number): Glyph {
  const k = EM / cellH;
  const base = GUIDE.base * cellH;
  return {
    contours: loops.map((l) => {
      const r: number[] = [];
      for (let i = 0; i < l.length; i += 2) r.push(Math.round(l[i] * k), Math.round((base - l[i + 1]) * k));
      return r;
    }),
  };
}

/* ---------------- glyph geometry ---------------- */

export function bounds(g: Glyph) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of g.contours)
    for (let i = 0; i < c.length; i += 2) {
      x0 = Math.min(x0, c[i]);
      x1 = Math.max(x1, c[i]);
      y0 = Math.min(y0, c[i + 1]);
      y1 = Math.max(y1, c[i + 1]);
    }
  return { x0, y0, x1, y1 };
}
const move = (g: Glyph, dx: number, dy: number): Glyph => ({ contours: g.contours.map((c) => c.map((v, i) => (i % 2 ? v + dy : v + dx))) });

/** an accented letter: the base + the mark centred over it, just above its top */
export function composeAccent(base: Glyph, mark: Glyph): Glyph {
  const b = bounds(base), m = bounds(mark);
  const gap = 50;
  const dx = (b.x0 + b.x1) / 2 - (m.x0 + m.x1) / 2;
  const dy = b.y1 + gap - m.y0;
  return { contours: [...base.contours, ...move(mark, dx, dy).contours] };
}

/** a dotless i for í: the i without its dot (its highest separate piece), or the i itself if it has one piece */
export function dotless(i: Glyph): Glyph {
  if (i.contours.length < 2) return i;
  const tops = i.contours.map((c) => bounds({ contours: [c] }));
  const hi = tops.reduce((a, t, k) => (t.y0 > tops[a].y0 ? k : a), 0);
  return { contours: i.contours.filter((_, k) => k !== hi) };
}

/* ---------------- font file ---------------- */

export interface FontSource {
  family: string;
  /** character → its drawn versions (1–3) */
  glyphs: Record<string, Glyph[]>;
}

const SIDE = 60;

function toPath(g: Glyph, dx: number) {
  const p = new opentype.Path();
  for (const c of g.contours) {
    if (c.length < 6) continue;
    // the font's outer shapes go clockwise (y up): traced loops come out counter-clockwise in y-up, so reverse all
    const n = c.length / 2;
    p.moveTo(c[(n - 1) * 2] + dx, c[(n - 1) * 2 + 1]);
    for (let i = n - 2; i >= 0; i--) p.lineTo(c[i * 2] + dx, c[i * 2 + 1]);
    p.close();
  }
  return p;
}

function makeGlyph(name: string, unicode: number | undefined, g: Glyph) {
  const empty = !g.contours.length;
  const b = empty ? { x0: 0, x1: 300 } : bounds(g);
  const dx = SIDE - b.x0;
  return new opentype.Glyph({ name, unicode, advanceWidth: Math.round(b.x1 - b.x0 + SIDE * 2), path: empty ? new opentype.Path() : toPath(g, dx) });
}

/** the characters the font will have: what was drawn + the accented letters it can build */
export function withAccents(src: Record<string, Glyph[]>): Record<string, Glyph[]> {
  const all = { ...src };
  for (const [ch, [base, mark]] of Object.entries(ACCENTED)) {
    if (all[ch]?.length) continue;
    const m = src[mark]?.[0];
    const b = base === 'ı' ? (src.i?.[0] ? dotless(src.i[0]) : undefined) : src[base]?.[0];
    if (m && b) all[ch] = [composeAccent(b, m)];
  }
  for (const mk of MARKS) delete all[mk];
  return all;
}

/**
 * Builds the font (TrueType outlines via opentype.js). Characters with 2–3 versions get a ligature for the doubled
 * letter ("ll", "ss", "oo"…) drawn with two different versions, so equal letters side by side don't look copied.
 */
export function buildFont(src: FontSource): ArrayBuffer {
  const chars = withAccents(src.glyphs);
  const glyphs = [new opentype.Glyph({ name: '.notdef', advanceWidth: 500, path: new opentype.Path() })];
  glyphs.push(new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: 320, path: new opentype.Path() }));
  const index = new Map<string, number>();
  for (const [ch, vs] of Object.entries(chars)) {
    if (!vs?.length || ch === ' ') continue;
    index.set(ch, glyphs.length);
    glyphs.push(makeGlyph(`u${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, ch.codePointAt(0), vs[0]));
  }
  const ligs: { sub: number[]; by: number }[] = [];
  for (const [ch, vs] of Object.entries(chars)) {
    if (!vs || vs.length < 2 || !index.has(ch)) continue;
    const a = vs[0], b = vs[1];
    const ba = a.contours.length ? bounds(a) : { x0: 0, x1: 300 };
    const adv = ba.x1 - ba.x0 + SIDE * 2;
    const bb = b.contours.length ? bounds(b) : { x0: 0, x1: 300 };
    const pair: Glyph = { contours: [...move(a, -ba.x0, 0).contours, ...move(b, adv - bb.x0, 0).contours] };
    const g = makeGlyph(`${glyphs[index.get(ch)!].name}_${glyphs[index.get(ch)!].name}`, undefined, pair);
    ligs.push({ sub: [index.get(ch)!, index.get(ch)!], by: glyphs.length });
    glyphs.push(g);
  }
  const font = new opentype.Font({
    familyName: src.family,
    styleName: 'Regular',
    unitsPerEm: EM,
    ascender: ASC + 150,
    descender: DESC - 50,
    glyphs,
  });
  for (const l of ligs) {
    try {
      (font.substitution as unknown as { add: (f: string, s: unknown) => void }).add('liga', l);
    } catch {
      /* an older opentype.js without GSUB writing: the doubled letters just repeat */
    }
  }
  return font.toArrayBuffer();
}

/** reads a built font back (tests, and to check a file before saving) */
export const parseFont = (buf: ArrayBuffer) => opentype.parse(buf);
