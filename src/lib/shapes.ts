import type { ShapeCap, ShapeKind, ShapeStyle, TextStyle } from '../types';

/**
 * "Formas" (Stickers panel): editable vector shapes, like the vector shapes of desktop video editors. A shape is a
 * text clip with `style.shape` set, so it moves, scales, turns, fades, animates, takes keyframes and follows objects
 * exactly like a text (lib/textDraw.ts draws it). Everything is drawn by code: sharp at any size, preview = export.
 */
export interface ShapeDef {
  kind: ShapeKind;
  name: string;
  shape: ShapeStyle;
}
const base = (kind: ShapeKind, w: number, h: number, extra: Partial<ShapeStyle> = {}): ShapeStyle => ({ kind, w, h, fill: false, stroke: true, weight: 0.008, dash: 'solid', ...extra });

export const SHAPES: ShapeDef[] = [
  { kind: 'rect', name: 'Cuadrado', shape: base('rect', 0.3, 0.3) },
  { kind: 'ellipse', name: 'Círculo', shape: base('ellipse', 0.3, 0.3) },
  { kind: 'triangle', name: 'Triángulo', shape: base('triangle', 0.32, 0.28) },
  { kind: 'parallelogram', name: 'Paralelogramo', shape: base('parallelogram', 0.38, 0.24, { slant: 0.3 }) },
  { kind: 'trapezoid', name: 'Trapecio', shape: base('trapezoid', 0.36, 0.26, { slant: 0.3 }) },
  { kind: 'line', name: 'Línea', shape: base('line', 0.4, 0, { capStart: 'none', capEnd: 'none' }) },
  { kind: 'arrow', name: 'Flecha', shape: base('arrow', 0.4, 0, { capStart: 'none', capEnd: 'arrow' }) },
  { kind: 'star', name: 'Estrella', shape: base('star', 0.32, 0.32) },
  { kind: 'pentagon', name: 'Pentágono', shape: base('pentagon', 0.3, 0.3) },
  { kind: 'hexagon', name: 'Hexágono', shape: base('hexagon', 0.32, 0.3) },
  { kind: 'heart', name: 'Corazón', shape: base('heart', 0.3, 0.28) },
];
export const shapeName = (kind: ShapeKind) => SHAPES.find((s) => s.kind === kind)?.name ?? 'Forma';
export const isLineKind = (k: ShapeKind) => k === 'line' || k === 'arrow';

/** What a new shape clip starts with: white outline on a transparent inside, in the middle of the frame. */
export function newShapeStyle(kind: ShapeKind): Partial<TextStyle> {
  const def = SHAPES.find((s) => s.kind === kind) ?? SHAPES[0];
  return { shape: { ...def.shape }, color: '#ffffff', strokeColor: '#ffffff', strokeWidth: 0, background: '', shadow: false, effect: undefined, bubble: undefined, x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };
}

export const CAPS: [ShapeCap, string][] = [
  ['none', 'Ninguno'],
  ['arrow', 'Flecha'],
  ['triangle', 'Triángulo'],
  ['dot', 'Punto'],
  ['round', 'Redonda'],
  ['square', 'Cuadrada'],
];

type P = [number, number];
/** a polygon with rounded corners (radius in px) */
function roundPoly(path: Path2D, pts: P[], r: number) {
  if (r <= 0.01) {
    pts.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    path.closePath();
    return;
  }
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const d1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const rr = Math.min(r, d1 / 2, d2 / 2);
    const a: P = [p1[0] + ((p0[0] - p1[0]) * rr) / d1, p1[1] + ((p0[1] - p1[1]) * rr) / d1];
    const b: P = [p1[0] + ((p2[0] - p1[0]) * rr) / d2, p1[1] + ((p2[1] - p1[1]) * rr) / d2];
    if (i === 0) path.moveTo(a[0], a[1]);
    else path.lineTo(a[0], a[1]);
    path.quadraticCurveTo(p1[0], p1[1], b[0], b[1]);
  }
  path.closePath();
}
const regular = (n: number, rx: number, ry: number, start = -Math.PI / 2): P[] => Array.from({ length: n }, (_, i) => [Math.cos(start + (i / n) * Math.PI * 2) * rx, Math.sin(start + (i / n) * Math.PI * 2) * ry]);

/** The outline of a closed shape, centred on 0,0, in px (w, h = its size in px). */
export function shapePath(sh: ShapeStyle, w: number, h: number): Path2D {
  const p = new Path2D();
  const hw = w / 2;
  const hh = h / 2;
  const r = (sh.radius ?? 0) * Math.min(w, h) * 0.5;
  const slant = Math.max(0, Math.min(0.9, sh.slant ?? 0.3));
  switch (sh.kind) {
    case 'ellipse':
      p.ellipse(0, 0, Math.max(0.5, hw), Math.max(0.5, hh), 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      roundPoly(p, [[0, -hh], [hw, hh], [-hw, hh]], r);
      break;
    case 'parallelogram':
      roundPoly(p, [[-hw + w * slant * 0.5, -hh], [hw, -hh], [hw - w * slant * 0.5, hh], [-hw, hh]], r);
      break;
    case 'trapezoid':
      roundPoly(p, [[-hw + w * slant * 0.5, -hh], [hw - w * slant * 0.5, -hh], [hw, hh], [-hw, hh]], r);
      break;
    case 'star': {
      const pts: P[] = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
        const k = i % 2 ? 0.42 : 1;
        pts.push([Math.cos(a) * hw * k, Math.sin(a) * hh * k + hh * 0.08]);
      }
      roundPoly(p, pts, r);
      break;
    }
    case 'pentagon':
      roundPoly(p, regular(5, hw, hh).map(([x, y]) => [x, y + hh * 0.1] as P), r);
      break;
    case 'hexagon':
      roundPoly(p, regular(6, hw, hh, 0), r);
      break;
    case 'heart':
      p.moveTo(0, hh);
      p.bezierCurveTo(-hw * 1.15, hh * 0.15, -hw * 0.95, -hh * 1.05, 0, -hh * 0.45);
      p.bezierCurveTo(hw * 0.95, -hh * 1.05, hw * 1.15, hh * 0.15, 0, hh);
      p.closePath();
      break;
    default:
      if (r > 0.01) p.roundRect(-hw, -hh, w, h, r);
      else p.rect(-hw, -hh, w, h);
  }
  return p;
}

/** How far a line end's decoration reaches back along the line (so the line stops under an arrow head). */
export const capBack = (cap: ShapeCap | undefined, weight: number) => (cap === 'arrow' ? 0 : cap === 'triangle' ? weight * 2.6 : 0);

/** Draws a line end at (x, y) pointing in direction `dir` (radians). */
export function drawCap(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, cap: ShapeCap | undefined, x: number, y: number, dir: number, weight: number) {
  if (!cap || cap === 'none' || cap === 'round' || cap === 'square') return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(dir);
  const s = Math.max(weight, 1.5);
  ctx.beginPath();
  if (cap === 'arrow') {
    ctx.moveTo(-s * 3.2, -s * 2.4);
    ctx.lineTo(0, 0);
    ctx.lineTo(-s * 3.2, s * 2.4);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  } else if (cap === 'triangle') {
    ctx.moveTo(s * 0.4, 0);
    ctx.lineTo(-s * 2.6, -s * 1.8);
    ctx.lineTo(-s * 2.6, s * 1.8);
    ctx.closePath();
    ctx.fill();
  } else if (cap === 'dot') {
    ctx.arc(0, 0, s * 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
