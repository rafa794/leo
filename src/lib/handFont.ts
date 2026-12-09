import { create } from 'zustand';
import { ALL_CELLS, GUIDE, buildFont, cellToGlyph, traceBitmap, type Glyph } from './handFontCore';
import { delBlob, getBlob, putBlob } from './project';
import { notifyLoaded } from './fonts';
import { saveFile } from './platform';

/**
 * «Fuente con tu letra»: fonts made from the user's handwriting (drawn on screen, or a photo of the paper template).
 * The list lives in localStorage, each font's drawings + built .ttf in IndexedDB («blobs», `handfont:<id>`). Built
 * fonts are registered with the FontFace API under their own family name, so texts, effects, animations and the
 * export use them like any other font. A project opened where the font doesn't exist falls back to sans-serif.
 */

/** a pen stroke inside a cell: flat [x, y, …] in cell-height units (0–1, y down) */
export type Stroke = number[];
export interface HandCell {
  /** drawn versions (1–3); each version is a list of strokes */
  drawn?: Stroke[][];
  /** versions read from a photo (outlines already) */
  photo?: Glyph[];
}
export interface HandData {
  /** pen thickness, fraction of the cell height */
  pen: number;
  cells: Record<string, HandCell>;
}
export interface HandFont {
  id: string;
  name: string;
}

const LIST = 'orion.handFonts';
const read = (): HandFont[] => {
  try {
    return JSON.parse(localStorage.getItem(LIST) ?? '[]');
  } catch {
    return [];
  }
};
export const useHandFonts = create<{ list: HandFont[]; editing: string | null }>(() => ({ list: read(), editing: null }));
const saveList = (list: HandFont[]) => {
  useHandFonts.setState({ list });
  try {
    localStorage.setItem(LIST, JSON.stringify(list));
  } catch {
    /* this session only */
  }
};

export const isHandFont = (family: string) => useHandFonts.getState().list.some((f) => f.name === family);
export const emptyData = (): HandData => ({ pen: 0.06, cells: {} });
export const loadData = async (id: string) => (await getBlob<HandData>(`handfont:${id}`).catch(() => undefined)) ?? emptyData();

const faces = new Map<string, FontFace>();
function register(family: string, buf: ArrayBuffer) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  const old = faces.get(family);
  if (old) document.fonts.delete(old);
  const face = new FontFace(family, buf);
  faces.set(family, face);
  document.fonts.add(face);
  void face.load().then(notifyLoaded, () => {});
}

/** Registers every saved hand font (at start-up). */
export async function registerHandFonts() {
  for (const f of useHandFonts.getState().list) {
    const buf = await getBlob<ArrayBuffer>(`handfont:${f.id}:ttf`).catch(() => undefined);
    if (buf) register(f.name, buf);
  }
}

/** A free family name (never one of ours, never another of the user's fonts). */
export function freeName(want: string, selfId?: string, taken: string[] = []) {
  const base = want.trim() || 'Mi letra';
  const used = new Set([...useHandFonts.getState().list.filter((f) => f.id !== selfId).map((f) => f.name), ...taken]);
  let n = base;
  for (let i = 2; used.has(n); i++) n = `${base} ${i}`;
  return n;
}

/* ---------------- drawn strokes → outlines ---------------- */

const RES = 200;
let scratch: HTMLCanvasElement | null = null;
/** rasterises the strokes of one version and traces them */
export function strokesToGlyph(strokes: Stroke[], pen: number): Glyph {
  scratch ??= document.createElement('canvas');
  scratch.width = scratch.height = RES;
  // wide letters (m, w, @) can go past the square: draw on a canvas 2× as wide
  scratch.width = RES * 2;
  const g = scratch.getContext('2d', { willReadFrequently: true })!;
  g.clearRect(0, 0, scratch.width, RES);
  g.lineCap = g.lineJoin = 'round';
  g.lineWidth = pen * RES;
  g.strokeStyle = g.fillStyle = '#000';
  for (const s of strokes) {
    g.beginPath();
    if (s.length === 2) {
      g.arc(s[0] * RES, s[1] * RES, (pen * RES) / 2, 0, Math.PI * 2);
      g.fill();
      continue;
    }
    g.moveTo(s[0] * RES, s[1] * RES);
    for (let i = 2; i < s.length; i += 2) g.lineTo(s[i] * RES, s[i + 1] * RES);
    g.stroke();
  }
  const d = g.getImageData(0, 0, scratch.width, RES).data;
  const ink = new Uint8Array(scratch.width * RES);
  for (let i = 0; i < ink.length; i++) ink[i] = d[i * 4 + 3] > 110 ? 1 : 0;
  return cellToGlyph(traceBitmap(ink, scratch.width, RES), RES);
}

/** every character → its versions as outlines */
export function glyphsOf(data: HandData): Record<string, Glyph[]> {
  const r: Record<string, Glyph[]> = {};
  for (const [ch, c] of Object.entries(data.cells)) {
    const vs = [...(c.drawn ?? []).filter((v) => v.length).map((v) => strokesToGlyph(v, data.pen)), ...(c.photo ?? [])].filter((g) => g.contours.length);
    if (vs.length) r[ch] = vs.slice(0, 3);
  }
  return r;
}
export const doneCount = (data: HandData, chars: string[]) => chars.filter((ch) => (data.cells[ch]?.drawn ?? []).some((v) => v.length) || (data.cells[ch]?.photo ?? []).length).length;

/** Builds the font and registers it under `name` (to preview while drawing, or for good when saving). */
export function buildAndRegister(name: string, data: HandData): ArrayBuffer {
  const buf = buildFont({ family: name, glyphs: glyphsOf(data) });
  register(name, buf.slice(0));
  return buf;
}

/** Saves (new or edited) font: drawings, .ttf, list. Returns the font. */
export async function saveHandFont(id: string | null, name: string, data: HandData): Promise<HandFont> {
  const fid = id ?? Math.random().toString(36).slice(2, 10);
  const prev = useHandFonts.getState().list.find((f) => f.id === fid);
  const buf = buildAndRegister(name, data);
  await putBlob(`handfont:${fid}`, data);
  await putBlob(`handfont:${fid}:ttf`, buf);
  if (prev && prev.name !== name) {
    const old = faces.get(prev.name);
    if (old) document.fonts.delete(old);
    faces.delete(prev.name);
  }
  const font = { id: fid, name };
  const list = useHandFonts.getState().list;
  saveList(prev ? list.map((f) => (f.id === fid ? font : f)) : [...list, font]);
  return font;
}

export async function deleteHandFont(id: string) {
  const f = useHandFonts.getState().list.find((x) => x.id === id);
  if (!f) return;
  const face = faces.get(f.name);
  if (face) document.fonts.delete(face);
  faces.delete(f.name);
  await delBlob(`handfont:${id}`).catch(() => {});
  await delBlob(`handfont:${id}:ttf`).catch(() => {});
  saveList(useHandFonts.getState().list.filter((x) => x.id !== id));
}

/** «Guardar .ttf»: the font file, for other apps */
export async function exportTtf(f: HandFont) {
  const buf = await getBlob<ArrayBuffer>(`handfont:${f.id}:ttf`);
  if (!buf) return null;
  return saveFile(new Blob([buf], { type: 'font/ttf' }), `${f.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'mi-letra'}.ttf`);
}

/* ---------------- paper template ---------------- */

/** A4 at 150 dpi; four black corner squares; 8 × 11 boxes with the guides and a small grey label each. */
export const SHEET = { w: 1240, h: 1754, mark: 70, markIn: 60, cols: 8, cell: 125, gx: 120, gy: 210 };
const markCentres = () => {
  const { w, h, mark, markIn } = SHEET;
  const a = markIn + mark / 2;
  return [
    [a, a],
    [w - a, a],
    [w - a, h - a],
    [a, h - a],
  ];
};
const cellBox = (i: number) => ({ x: SHEET.gx + (i % SHEET.cols) * SHEET.cell, y: SHEET.gy + Math.floor(i / SHEET.cols) * SHEET.cell, s: SHEET.cell });

export function templateCanvas(): HTMLCanvasElement {
  const { w, h, mark } = SHEET;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#000';
  for (const [x, y] of markCentres()) g.fillRect(x - mark / 2, y - mark / 2, mark, mark);
  g.fillStyle = '#9a9a9a';
  g.font = '600 26px sans-serif';
  g.textAlign = 'center';
  g.fillText('Leo · Fuente con tu letra — escribe cada letra dentro de su caja, con bolígrafo negro', w / 2, 150);
  g.textAlign = 'left';
  ALL_CELLS.forEach((ch, i) => {
    const b = cellBox(i);
    g.strokeStyle = '#d4d4d4';
    g.lineWidth = 2;
    g.strokeRect(b.x, b.y, b.s, b.s);
    g.setLineDash([6, 6]);
    for (const f of [GUIDE.cap, GUIDE.xh, GUIDE.base]) {
      g.beginPath();
      g.moveTo(b.x + 4, b.y + b.s * f);
      g.lineTo(b.x + b.s - 4, b.y + b.s * f);
      g.stroke();
    }
    g.setLineDash([]);
    g.fillStyle = '#c4c4c4';
    g.font = '18px sans-serif';
    g.fillText(ch, b.x + 6, b.y + 22);
  });
  return c;
}
export async function downloadTemplate() {
  const blob = await new Promise<Blob>((r) => templateCanvas().toBlob((b) => r(b!), 'image/png'));
  return saveFile(blob, 'leo-plantilla-letra.png');
}

/* ---------------- photo of the sheet → outlines ---------------- */

/** projective map from 4 source points to 4 destination points: returns (x, y) → [x', y'] */
function homography(src: number[][], dst: number[][]) {
  const A: number[][] = [];
  const B: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    B.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    B.push(v);
  }
  // Gaussian elimination
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [B[c], B[p]] = [B[p], B[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      B[r] -= f * B[c];
    }
  }
  const h = B.map((b, i) => b / A[i][i]);
  return (x: number, y: number) => {
    const d = h[6] * x + h[7] * y + 1;
    return [(h[0] * x + h[1] * y + h[2]) / d, (h[3] * x + h[4] * y + h[5]) / d];
  };
}

function otsu(gray: Uint8Array) {
  const hist = new Array(256).fill(0);
  for (const v of gray) hist[v]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wb += hist[i];
    if (!wb) continue;
    const wf = gray.length - wb;
    if (!wf) break;
    sb += i * hist[i];
    const mb = sb / wb, mf = (sum - sb) / wf;
    const v = wb * wf * (mb - mf) ** 2;
    if (v > best) (best = v), (t = i);
  }
  return t;
}

/** the four black corner squares of the sheet in a grey image (TL, TR, BR, BL), or null */
function findMarks(gray: Uint8Array, w: number, h: number): number[][] | null {
  const t = otsu(gray);
  const seen = new Uint8Array(w * h);
  const cands: { cx: number; cy: number }[] = [];
  const minS = Math.min(w, h) * 0.02, maxS = Math.min(w, h) * 0.15;
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || gray[i] > t) continue;
    let n = 0, sx = 0, sy = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w, y = (j / w) | 0;
      n++;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const k of [j - 1, j + 1, j - w, j + w]) {
        if (k < 0 || k >= w * h || seen[k] || gray[k] > t) continue;
        if ((k === j - 1 && x === 0) || (k === j + 1 && x === w - 1)) continue;
        seen[k] = 1;
        stack.push(k);
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < minS || bh < minS || bw > maxS || bh > maxS) continue;
    if (bw / bh < 0.6 || bw / bh > 1.6 || n / (bw * bh) < 0.7) continue;
    cands.push({ cx: sx / n, cy: sy / n });
  }
  const corners = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  const pick = corners.map(([X, Y]) => cands.reduce<{ cx: number; cy: number } | null>((b, c) => (!b || Math.hypot(c.cx - X, c.cy - Y) < Math.hypot(b.cx - X, b.cy - Y) ? c : b), null));
  if (pick.some((p) => !p) || new Set(pick).size < 4) return null;
  return pick.map((p) => [p!.cx, p!.cy]);
}

/** Reads a photo of the filled-in template: character → outline (only the boxes with something written). */
export async function readSheet(file: Blob): Promise<Record<string, Glyph> | null> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const d = g.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0;
  // the corner squares, found on a smaller copy (faster, and specks of ink don't count)
  const s = Math.min(1, 700 / Math.max(w, h));
  const sw = Math.round(w * s), sh = Math.round(h * s);
  const small = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) small[y * sw + x] = gray[Math.min(h - 1, (y / s) | 0) * w + Math.min(w - 1, (x / s) | 0)];
  const marks = findMarks(small, sw, sh);
  if (!marks) return null;
  const map = homography(
    markCentres(),
    marks.map(([x, y]) => [x / s, y / s]),
  );
  const N = 128;
  const out: Record<string, Glyph> = {};
  const cellGray = new Uint8Array(N * N);
  ALL_CELLS.forEach((ch, i) => {
    const b = cellBox(i);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const [u, v] = map(b.x + ((x + 0.5) / N) * b.s, b.y + ((y + 0.5) / N) * b.s);
        const xi = Math.max(0, Math.min(w - 1, u | 0)), yi = Math.max(0, Math.min(h - 1, v | 0));
        cellGray[y * N + x] = gray[yi * w + xi];
      }
    // paper brightness here (shadows vary across a photo): a high percentile of the box
    const sorted = [...cellGray].sort((a, z) => a - z);
    const paper = sorted[Math.floor(sorted.length * 0.85)];
    const ink = new Uint8Array(N * N);
    const edge = 5; // the box's own grey border
    // the grey label in the top-left corner is lighter than ink; still skip its corner to be safe
    for (let y = edge; y < N - edge; y++)
      for (let x = edge; x < N - edge; x++) {
        if (x < 26 && y < 26) continue;
        ink[y * N + x] = cellGray[y * N + x] < paper * 0.55 ? 1 : 0;
      }
    let count = 0;
    for (const v of ink) count += v;
    if (count < N * N * 0.004) return;
    const loops = traceBitmap(ink, N, N, 10);
    if (loops.length) out[ch] = cellToGlyph(loops, N);
  });
  return out;
}
