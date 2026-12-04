import type { FrameSettings } from '../types';
import type { HitBox } from './render';

/**
 * "Marcos" for photos, all drawn by code (canvas 2D, no images, no network): the picture is drawn smaller inside
 * the frame (covering its inner area), the frame around it. Same in preview and export (lib/render.ts).
 */

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface FrameDef {
  id: string;
  name: string;
  group: 'Básicos' | 'Fotografía' | 'Decorativos' | 'Formas';
  color: string;
  size: number;
}

export const FRAMES: FrameDef[] = [
  { id: 'border', name: 'Borde', group: 'Básicos', color: '#ffffff', size: 30 },
  { id: 'rounded', name: 'Redondeado', group: 'Básicos', color: '#ffffff', size: 30 },
  { id: 'double', name: 'Doble línea', group: 'Básicos', color: '#ffffff', size: 40 },
  { id: 'shadow', name: 'Sombra', group: 'Básicos', color: '#f1f1f1', size: 40 },
  { id: 'polaroid', name: 'Instantánea', group: 'Fotografía', color: '#fbfaf7', size: 35 },
  { id: 'film', name: 'Tira de película', group: 'Fotografía', color: '#111111', size: 40 },
  { id: 'gallery', name: 'Galería', group: 'Fotografía', color: '#3a2a1c', size: 45 },
  { id: 'tilt', name: 'Inclinada', group: 'Fotografía', color: '#e9e4dc', size: 40 },
  { id: 'stamp', name: 'Sello', group: 'Decorativos', color: '#2b4c7e', size: 35 },
  { id: 'neon', name: 'Neón', group: 'Decorativos', color: '#ff3bd4', size: 35 },
  { id: 'deco', name: 'Art déco', group: 'Decorativos', color: '#d4af37', size: 45 },
  { id: 'torn', name: 'Papel rasgado', group: 'Decorativos', color: '#ffffff', size: 35 },
  { id: 'grunge', name: 'Grunge', group: 'Decorativos', color: '#141414', size: 45 },
  { id: 'dots', name: 'Lunares', group: 'Decorativos', color: '#f6a5c0', size: 40 },
  { id: 'circle', name: 'Círculo', group: 'Formas', color: '#ffffff', size: 15 },
  { id: 'arch', name: 'Arco', group: 'Formas', color: '#f3ece2', size: 25 },
  { id: 'heart', name: 'Corazón', group: 'Formas', color: '#ffe3ec', size: 15 },
];
export const frameDef = (id?: string) => FRAMES.find((f) => f.id === id);

/** Where the picture goes inside the frame, and its shape. */
interface Inner {
  x: number;
  y: number;
  w: number;
  h: number;
  /** corner radius */
  r?: number;
  /** turn of the picture, degrees */
  rot?: number;
  /** a shape instead of the rectangle */
  shape?: (ctx: Ctx) => void;
}

/** Repeatable "random" numbers for jagged edges. */
const rnd = (k: number) => {
  const x = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};

function shade(hex: string, k: number) {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k)));
  return `rgb(${ch[0]}, ${ch[1]}, ${ch[2]})`;
}
const isLight = (hex: string) => {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 150;
};

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (r > 0 && 'roundRect' in ctx) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else ctx.rect(x, y, w, h);
}

/** A rectangle with a jagged (torn paper) edge. */
function tornPath(ctx: Ctx, x: number, y: number, w: number, h: number, amp: number) {
  const step = Math.max(4, amp * 0.9);
  ctx.beginPath();
  let k = 1;
  const j = () => (rnd(k++) - 0.5) * amp;
  ctx.moveTo(x + j(), y + j());
  for (let t = step; t < w; t += step) ctx.lineTo(x + t, y + j());
  for (let t = 0; t < h; t += step) ctx.lineTo(x + w + j(), y + t);
  for (let t = w; t > 0; t -= step) ctx.lineTo(x + t, y + h + j());
  for (let t = h; t > 0; t -= step) ctx.lineTo(x + j(), y + t);
  ctx.closePath();
}

function heartPath(ctx: Ctx, cx: number, cy: number, s: number) {
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.42);
  ctx.bezierCurveTo(cx - s * 0.75, cy - s * 0.05, cx - s * 0.48, cy - s * 0.62, cx, cy - s * 0.3);
  ctx.bezierCurveTo(cx + s * 0.48, cy - s * 0.62, cx + s * 0.75, cy - s * 0.05, cx, cy + s * 0.42);
  ctx.closePath();
}

/** Frame width in pixels for a size 0…100. */
const thick = (W: number, H: number, size: number) => Math.min(W, H) * (0.012 + 0.11 * (size / 100));

/** Draws the frame's background (under the picture) and returns where the picture goes. */
export function frameBack(ctx: Ctx, W: number, H: number, f: FrameSettings): Inner {
  const b = thick(W, H, f.size);
  const c = f.color;
  ctx.save();
  let inner: Inner;
  switch (f.id) {
    case 'rounded':
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      inner = { x: b * 0.6, y: b * 0.6, w: W - b * 1.2, h: H - b * 1.2, r: b * 2.2 };
      break;
    case 'shadow': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      inner = { x: b * 1.4, y: b * 1.4, w: W - b * 2.8, h: H - b * 2.8 };
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = b * 0.9;
      ctx.shadowOffsetY = b * 0.3;
      ctx.fillStyle = '#000';
      ctx.fillRect(inner.x, inner.y, inner.w, inner.h);
      break;
    }
    case 'polaroid':
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      inner = { x: b * 0.8, y: b * 0.8, w: W - b * 1.6, h: H - b * 4 };
      break;
    case 'film':
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      inner = { x: b * 0.35, y: b * 1.7, w: W - b * 0.7, h: H - b * 3.4 };
      break;
    case 'gallery': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      const o = b * 0.55;
      ctx.fillStyle = '#f4f1ea';
      ctx.fillRect(o, o, W - o * 2, H - o * 2);
      inner = { x: b * 2.2, y: b * 2.2, w: W - b * 4.4, h: H - b * 4.4 };
      break;
    }
    case 'tilt': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      const pad = b * 1.6;
      const w = W - pad * 2;
      const h = H - pad * 2;
      // the white print, turned a little, with a soft shadow
      ctx.translate(W / 2, H / 2);
      ctx.rotate((-4 * Math.PI) / 180);
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = b;
      ctx.shadowOffsetY = b * 0.35;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-w / 2, -h / 2, w, h);
      const m = b * 0.45;
      inner = { x: (W - w) / 2 + m, y: (H - h) / 2 + m, w: w - m * 2, h: h - m * 2, rot: -4 };
      break;
    }
    case 'stamp': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      // a white stamp with a perforated edge
      const o = b * 0.6;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(o, o, W - o * 2, H - o * 2);
      const rad = b * 0.22;
      const gap = rad * 3;
      ctx.fillStyle = c;
      for (let x = o; x <= W - o + 0.1; x += (W - o * 2) / Math.max(1, Math.round((W - o * 2) / gap))) {
        ctx.beginPath();
        ctx.arc(x, o, rad, 0, Math.PI * 2);
        ctx.arc(x, H - o, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let y = o; y <= H - o + 0.1; y += (H - o * 2) / Math.max(1, Math.round((H - o * 2) / gap))) {
        ctx.beginPath();
        ctx.arc(o, y, rad, 0, Math.PI * 2);
        ctx.arc(W - o, y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      inner = { x: b * 1.25, y: b * 1.25, w: W - b * 2.5, h: H - b * 2.5 };
      break;
    }
    case 'neon':
      ctx.fillStyle = '#0b0b14';
      ctx.fillRect(0, 0, W, H);
      inner = { x: b * 1.2, y: b * 1.2, w: W - b * 2.4, h: H - b * 2.4, r: b * 0.6 };
      break;
    case 'deco':
      ctx.fillStyle = '#11131c';
      ctx.fillRect(0, 0, W, H);
      inner = { x: b * 1.5, y: b * 1.5, w: W - b * 3, h: H - b * 3 };
      break;
    case 'torn': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      const x = b;
      const y = b;
      const w = W - b * 2;
      const h = H - b * 2;
      inner = { x, y, w, h, shape: (cx) => tornPath(cx, x, y, w, h, b * 0.35) };
      break;
    }
    case 'grunge':
      inner = { x: 0, y: 0, w: W, h: H };
      break;
    case 'dots': {
      ctx.fillStyle = shade(c, 0.75);
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = c;
      const step = Math.max(8, b * 0.55);
      for (let y = step / 2, row = 0; y < H; y += step, row++)
        for (let x = (row % 2 ? step : step / 2); x < W; x += step) {
          ctx.beginPath();
          ctx.arc(x, y, step * 0.18, 0, Math.PI * 2);
          ctx.fill();
        }
      inner = { x: b * 1.1, y: b * 1.1, w: W - b * 2.2, h: H - b * 2.2, r: b * 0.3 };
      break;
    }
    case 'circle': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      const r = Math.min(W, H) / 2 - b;
      inner = { x: W / 2 - r, y: H / 2 - r, w: r * 2, h: r * 2, shape: (cx) => (cx.beginPath(), cx.arc(W / 2, H / 2, r, 0, Math.PI * 2)) };
      break;
    }
    case 'arch': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      const w = Math.min(W - b * 2, (H - b * 2) * 0.75);
      const h = H - b * 2;
      const x = (W - w) / 2;
      const y = b;
      inner = {
        x, y, w, h,
        shape: (cx) => {
          cx.beginPath();
          cx.moveTo(x, y + h);
          cx.lineTo(x, y + w / 2);
          cx.arc(x + w / 2, y + w / 2, w / 2, Math.PI, 0);
          cx.lineTo(x + w, y + h);
          cx.closePath();
        },
      };
      break;
    }
    case 'heart': {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      const s = Math.min(W, H) * 1.05 - b * 2;
      const cy = H / 2 + s * 0.06;
      inner = { x: W / 2 - s * 0.55, y: cy - s * 0.5, w: s * 1.1, h: s * 0.95, shape: (cx) => heartPath(cx, W / 2, cy, s) };
      break;
    }
    case 'double':
    case 'border':
    default:
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, W, H);
      inner = { x: b, y: b, w: W - b * 2, h: H - b * 2 };
  }
  ctx.restore();
  return inner;
}

/** The picture's shape inside the frame (for clipping). */
export function innerPath(ctx: Ctx, i: Inner) {
  if (i.shape) return i.shape(ctx);
  if (i.rot) {
    const cx = i.x + i.w / 2;
    const cy = i.y + i.h / 2;
    const a = (i.rot * Math.PI) / 180;
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
      const dx = (sx * i.w) / 2;
      const dy = (sy * i.h) / 2;
      return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
    });
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
    ctx.closePath();
    return;
  }
  roundRect(ctx, i.x, i.y, i.w, i.h, i.r ?? 0);
}

/** Puts the context so that a W × H drawing covers the inner area (centred, turned with it). Returns the scale. */
export function enterInner(ctx: Ctx, W: number, H: number, i: Inner) {
  const k = Math.max(i.w / W, i.h / H);
  ctx.translate(i.x + i.w / 2, i.y + i.h / 2);
  if (i.rot) ctx.rotate((i.rot * Math.PI) / 180);
  ctx.scale(k, k);
  ctx.translate(-W / 2, -H / 2);
  return k;
}

/** Hit boxes measured on the full canvas → where they are inside the frame (so the viewer handles stay right). */
export function mapHits(hits: HitBox[], W: number, H: number, i: Inner): HitBox[] {
  const k = Math.max(i.w / W, i.h / H);
  const a = ((i.rot ?? 0) * Math.PI) / 180;
  const cx = i.x + i.w / 2;
  const cy = i.y + i.h / 2;
  return hits.map((h) => {
    const dx = (h.cx - W / 2) * k;
    const dy = (h.cy - H / 2) * k;
    return { ...h, cx: cx + dx * Math.cos(a) - dy * Math.sin(a), cy: cy + dx * Math.sin(a) + dy * Math.cos(a), w: h.w * k, h: h.h * k, rotation: h.rotation + (i.rot ?? 0) };
  });
}

/** What goes over the picture (lines, holes, glow…). */
export function frameFront(ctx: Ctx, W: number, H: number, f: FrameSettings, i: Inner) {
  const b = thick(W, H, f.size);
  const c = f.color;
  ctx.save();
  switch (f.id) {
    case 'double': {
      ctx.strokeStyle = isLight(c) ? shade(c, -0.55) : shade(c, 0.6);
      ctx.lineWidth = Math.max(1, b * 0.08);
      const o = b * 0.45;
      ctx.strokeRect(o, o, W - o * 2, H - o * 2);
      ctx.strokeRect(i.x - b * 0.12, i.y - b * 0.12, i.w + b * 0.24, i.h + b * 0.24);
      break;
    }
    case 'film': {
      ctx.fillStyle = 'rgba(245, 240, 225, 0.9)';
      const hw = b * 0.5;
      const hh = b * 0.62;
      const gap = hw * 1.7;
      const n = Math.max(2, Math.floor(W / gap));
      const step = W / n;
      for (let k = 0; k < n; k++) {
        const x = k * step + (step - hw) / 2;
        roundRect(ctx, x, b * 0.5, hw, hh, hw * 0.25);
        ctx.fill();
        roundRect(ctx, x, H - b * 0.5 - hh, hw, hh, hw * 0.25);
        ctx.fill();
      }
      break;
    }
    case 'gallery':
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = Math.max(1, b * 0.06);
      ctx.strokeRect(i.x - b * 0.06, i.y - b * 0.06, i.w + b * 0.12, i.h + b * 0.12);
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = Math.max(1, b * 0.08);
      ctx.strokeRect(b * 0.55, b * 0.55, W - b * 1.1, H - b * 1.1);
      break;
    case 'neon':
      ctx.strokeStyle = c;
      ctx.shadowColor = c;
      for (const [lw, blur] of [[b * 0.25, b * 1.2], [b * 0.12, b * 0.5], [b * 0.05, 0]]) {
        ctx.lineWidth = Math.max(1, lw);
        ctx.shadowBlur = blur;
        roundRect(ctx, i.x - b * 0.35, i.y - b * 0.35, i.w + b * 0.7, i.h + b * 0.7, b * 0.8);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1, b * 0.03);
      roundRect(ctx, i.x - b * 0.35, i.y - b * 0.35, i.w + b * 0.7, i.h + b * 0.7, b * 0.8);
      ctx.stroke();
      break;
    case 'deco': {
      ctx.strokeStyle = c;
      ctx.fillStyle = c;
      const lw = Math.max(1, b * 0.06);
      ctx.lineWidth = lw;
      ctx.strokeRect(b * 0.45, b * 0.45, W - b * 0.9, H - b * 0.9);
      ctx.strokeRect(b * 0.7, b * 0.7, W - b * 1.4, H - b * 1.4);
      ctx.lineWidth = lw * 1.6;
      ctx.strokeRect(i.x - b * 0.15, i.y - b * 0.15, i.w + b * 0.3, i.h + b * 0.3);
      // stepped corners and a fan in the middle of each side
      for (const [sx, sy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const x = sx ? W - b * 0.7 : b * 0.7;
        const y = sy ? H - b * 0.7 : b * 0.7;
        const dx = sx ? -1 : 1;
        const dy = sy ? -1 : 1;
        for (let k = 1; k <= 3; k++) {
          const s = b * 0.22 * k;
          ctx.lineWidth = lw;
          ctx.beginPath();
          ctx.moveTo(x + dx * s, y);
          ctx.lineTo(x + dx * s, y + dy * s);
          ctx.lineTo(x, y + dy * s);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x + dx * b * 0.15, y + dy * b * 0.15, b * 0.07, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const [x, y, r] of [[W / 2, b * 0.7, 0], [W / 2, H - b * 0.7, Math.PI]] as const) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(r);
        for (let k = -3; k <= 3; k++) {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.sin(k * 0.3) * b * 0.65, Math.cos(k * 0.3) * b * 0.65);
          ctx.stroke();
        }
        ctx.restore();
      }
      break;
    }
    case 'grunge': {
      // rough, dark, blotchy edges
      const depth = b * 1.6;
      let k = 3;
      ctx.fillStyle = c;
      for (let n = 0; n < 900; n++) {
        const side = Math.floor(rnd(k++) * 4);
        const t = rnd(k++);
        const d = Math.pow(rnd(k++), 2.2) * depth;
        const s = (0.2 + rnd(k++)) * b * 0.35;
        ctx.globalAlpha = 0.25 + rnd(k++) * 0.6;
        const x = side === 0 ? t * W : side === 1 ? W - d : side === 2 ? t * W : d;
        const y = side === 0 ? d : side === 1 ? t * H : side === 2 ? H - d : t * H;
        ctx.beginPath();
        ctx.ellipse(x, y, s * (0.5 + rnd(k++)), s * (0.3 + rnd(k++) * 0.5), rnd(k++) * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.lineWidth = b * 0.35;
      ctx.strokeStyle = c;
      ctx.strokeRect(0, 0, W, H);
      break;
    }
  }
  ctx.restore();
}

/* ---------- "Marco" shapes (like phone photo editors) ---------- */

/** Shapes the picture (and its layers) can be cut to; the canvas background shows around them. */
export const FRAME_SHAPES = ['square', 'circle', 'rounded', 'heart', 'diamond', 'star', 'triangle', 'hexagon', 'triangle-down', 'wide', 'tall'] as const;
export type FrameShape = (typeof FRAME_SHAPES)[number];

function poly(ctx: Ctx, cx: number, cy: number, pts: [number, number][]) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(cx + x, cy + y) : ctx.moveTo(cx + x, cy + y)));
  ctx.closePath();
}

/** The path of a "Marco" shape, centred on a W × H canvas. */
export function shapeFramePath(ctx: Ctx, id: string, W: number, H: number) {
  const m = Math.min(W, H) * 0.94;
  const cx = W / 2;
  const cy = H / 2;
  const r = m / 2;
  switch (id as FrameShape) {
    case 'circle':
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      return;
    case 'rounded':
      return roundRect(ctx, cx - r, cy - r, m, m, m * 0.18);
    case 'heart':
      return heartPath(ctx, cx, cy + m * 0.04, m * 1.02);
    case 'diamond':
      return poly(ctx, cx, cy, [[0, -r], [r * 0.8, 0], [0, r], [-r * 0.8, 0]]);
    case 'star': {
      const pts: [number, number][] = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const k = i % 2 ? r * 0.45 : r;
        pts.push([Math.cos(a) * k, Math.sin(a) * k + r * 0.06]);
      }
      return poly(ctx, cx, cy, pts);
    }
    case 'triangle':
      return poly(ctx, cx, cy, [[0, -r], [r, r * 0.75], [-r, r * 0.75]]);
    case 'triangle-down':
      return poly(ctx, cx, cy, [[-r, -r * 0.75], [r, -r * 0.75], [0, r]]);
    case 'hexagon': {
      const pts: [number, number][] = [];
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 3;
        pts.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      return poly(ctx, cx, cy, pts);
    }
    case 'wide': {
      const w = Math.min(W * 0.94, ((H * 0.94) * 16) / 9);
      const h = (w * 9) / 16;
      ctx.beginPath();
      ctx.rect(cx - w / 2, cy - h / 2, w, h);
      return;
    }
    case 'tall': {
      const h = Math.min(H * 0.94, ((W * 0.94) * 16) / 9);
      const w = (h * 9) / 16;
      ctx.beginPath();
      ctx.rect(cx - w / 2, cy - h / 2, w, h);
      return;
    }
    case 'square':
    default:
      ctx.beginPath();
      ctx.rect(cx - r, cy - r, m, m);
  }
}
