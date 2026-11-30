import { fontWeight, loadFont } from './fonts';

/**
 * Stickers drawn by code ("Diseños"): sale badges, seasonal pictures, creator buttons, sports, meme captions…
 * Nothing to download, nothing to license, and they stay EDITABLE: the media remembers its design
 * (`media.design = { id, text, colors }`) and the inspector redraws it with another text or other colours.
 * Everything is canvas 2D with the fonts that ship with the app.
 */

export type DesignCat = 'tienda' | 'fechas' | 'redes' | 'deportes' | 'memes' | 'formas';
export interface DesignParams {
  id: string;
  text?: string;
  colors: string[];
}
type Ctx = CanvasRenderingContext2D;
export interface Design {
  id: string;
  cat: DesignCat;
  /** subgroup inside "Fechas especiales" (Navidad, Halloween…) */
  sub?: string;
  name: string;
  /** default text (editable); undefined = a picture without text */
  text?: string;
  colors: string[];
  fonts?: string[];
  w?: number;
  h?: number;
  /** white sticker border + soft shadow (default true) */
  outline?: boolean;
  /** made to cover the whole frame (speed lines, REC frame): added at full size */
  full?: boolean;
  draw: (c: Ctx, w: number, h: number, text: string, col: string[]) => void;
}

export const DESIGN_CATS: [DesignCat, string][] = [
  ['tienda', 'Rebajas y tienda'],
  ['fechas', 'Fechas especiales'],
  ['redes', 'Redes y creadores'],
  ['deportes', 'Deportes'],
  ['memes', 'Memes y frases'],
  ['formas', 'Formas'],
];
export const DESIGN_SUBS: [string, string][] = [
  ['navidad', 'Navidad'],
  ['halloween', 'Halloween'],
  ['amor', 'San Valentín'],
  ['fiesta', 'Cumpleaños y fiestas'],
  ['familia', 'Mamá y papá'],
];

/* ---------- helpers ---------- */

const W8 = (family: string) => fontWeight(family, true);
const font = (family: string, size: number, weight = W8(family)) => `${weight} ${Math.round(size)}px "${family}", sans-serif`;

let seed = 1;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const reseed = (s: number) => (seed = s);

interface TextOpts {
  fill?: string | CanvasGradient;
  stroke?: string;
  strokeW?: number;
  /** solid 3D depth below-right */
  extrude?: { color: string; depth: number };
  glow?: string;
  shadow?: boolean;
  align?: CanvasTextAlign;
  weight?: number;
  /** line height factor */
  lh?: number;
  maxSize?: number;
}

/** Draws (multi-line) text as big as fits in w × h, centred on (x, y). Returns the size used. */
function text(c: Ctx, s: string, x: number, y: number, w: number, h: number, family: string, o: TextOpts = {}) {
  const lines = (s || ' ').split('\n');
  const lh = o.lh ?? 1.05;
  const wt = o.weight ?? W8(family);
  let size = Math.min(o.maxSize ?? 999, h / (lines.length * lh));
  c.font = font(family, 100, wt);
  const widest = Math.max(...lines.map((l) => c.measureText(l).width), 1);
  size = Math.min(size, (w / widest) * 100);
  c.font = font(family, size, wt);
  c.textAlign = o.align ?? 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  const top = y - ((lines.length - 1) * size * lh) / 2;
  lines.forEach((l, i) => {
    const ly = top + i * size * lh;
    if (o.glow) {
      c.save();
      c.shadowColor = o.glow;
      c.shadowBlur = size * 0.35;
      c.fillStyle = o.glow;
      c.fillText(l, x, ly);
      c.shadowBlur = size * 0.12;
      c.fillText(l, x, ly);
      c.restore();
    }
    if (o.extrude) {
      c.fillStyle = o.extrude.color;
      for (let d = o.extrude.depth; d > 0; d -= 1) {
        if (o.stroke) {
          c.strokeStyle = o.extrude.color;
          c.lineWidth = (o.strokeW ?? size * 0.12) * 2;
          c.strokeText(l, x + d, ly + d);
        }
        c.fillText(l, x + d, ly + d);
      }
    }
    if (o.shadow) {
      c.save();
      c.shadowColor = 'rgba(0,0,0,.35)';
      c.shadowBlur = size * 0.08;
      c.shadowOffsetY = size * 0.05;
    }
    if (o.stroke) {
      c.strokeStyle = o.stroke;
      c.lineWidth = (o.strokeW ?? size * 0.12) * 2;
      c.strokeText(l, x, ly);
    }
    c.fillStyle = o.fill ?? '#fff';
    c.fillText(l, x, ly);
    if (o.shadow) c.restore();
  });
  return size;
}

const path = (c: Ctx, pts: [number, number][]) => {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
};
function starPath(c: Ctx, cx: number, cy: number, r1: number, r2: number, n: number, rot = -Math.PI / 2) {
  const pts: [number, number][] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? r2 : r1;
    const a = rot + (i * Math.PI) / n;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  path(c, pts);
}
function burst(c: Ctx, cx: number, cy: number, r: number, n = 18, depth = 0.18, s = 3) {
  reseed(s);
  const pts: [number, number][] = [];
  for (let i = 0; i < n * 2; i++) {
    const rr = i % 2 ? r * (1 - depth * (0.7 + rnd() * 0.6)) : r * (0.92 + rnd() * 0.08);
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.82]);
  }
  path(c, pts);
}
function scallop(c: Ctx, cx: number, cy: number, r: number, n = 24, d = 0.06) {
  c.beginPath();
  for (let i = 0; i <= 360; i += 2) {
    const a = (i * Math.PI) / 180;
    const rr = r * (1 - d + d * Math.cos(a * n));
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr;
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  }
  c.closePath();
}
function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
}
function heart(c: Ctx, cx: number, cy: number, s: number) {
  c.beginPath();
  c.moveTo(cx, cy + s * 0.9);
  c.bezierCurveTo(cx - s * 1.3, cy + s * 0.05, cx - s * 1.05, cy - s * 1.05, cx, cy - s * 0.42);
  c.bezierCurveTo(cx + s * 1.05, cy - s * 1.05, cx + s * 1.3, cy + s * 0.05, cx, cy + s * 0.9);
  c.closePath();
}
function bubble(c: Ctx, x: number, y: number, w: number, h: number, r: number, tail: number, tailSide: 1 | -1 = 1) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  const tx = x + w * tail;
  c.moveTo(tx - h * 0.12, y + h - 2);
  c.lineTo(tx + tailSide * h * 0.18, y + h + h * 0.3);
  c.lineTo(tx + h * 0.14, y + h - 2);
  c.closePath();
}
function ribbon(c: Ctx, x: number, y: number, w: number, h: number, back: string, front: string) {
  const t = h * 0.6;
  c.fillStyle = back;
  path(c, [[x - t, y + h * 0.3], [x + t * 0.6, y + h * 0.3], [x + t * 0.6, y + h * 1.3], [x - t, y + h * 1.3], [x - t * 0.55, y + h * 0.8]]);
  c.fill();
  path(c, [[x + w + t, y + h * 0.3], [x + w - t * 0.6, y + h * 0.3], [x + w - t * 0.6, y + h * 1.3], [x + w + t, y + h * 1.3], [x + w + t * 0.55, y + h * 0.8]]);
  c.fill();
  c.fillStyle = front;
  c.fillRect(x, y, w, h);
}
function tagShape(c: Ctx, x: number, y: number, w: number, h: number) {
  const n = h * 0.42;
  c.beginPath();
  c.moveTo(x + n, y);
  c.lineTo(x + w - 18, y);
  c.quadraticCurveTo(x + w, y, x + w, y + 18);
  c.lineTo(x + w, y + h - 18);
  c.quadraticCurveTo(x + w, y + h, x + w - 18, y + h);
  c.lineTo(x + n, y + h);
  c.lineTo(x, y + h / 2);
  c.closePath();
}
function torn(c: Ctx, x: number, y: number, w: number, h: number, s = 7, j = 10) {
  reseed(s);
  c.beginPath();
  c.moveTo(x, y + rnd() * j);
  for (let i = 1; i <= 24; i++) c.lineTo(x + (w * i) / 24, y + rnd() * j);
  for (let i = 1; i <= 8; i++) c.lineTo(x + w - rnd() * j * 0.6, y + (h * i) / 8);
  for (let i = 24; i >= 0; i--) c.lineTo(x + (w * i) / 24, y + h - rnd() * j);
  for (let i = 8; i >= 0; i--) c.lineTo(x + rnd() * j * 0.6, y + (h * i) / 8);
  c.closePath();
}
const lin = (c: Ctx, x0: number, y0: number, x1: number, y1: number, stops: string[]) => {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  stops.forEach((s, i) => g.addColorStop(i / Math.max(1, stops.length - 1), s));
  return g;
};
const shade = (hex: string, k: number) => {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, '0')).join('')}`;
};

/* ---------- small pictures used by several designs ---------- */

function cart(c: Ctx, x: number, y: number, s: number, col: string) {
  c.save();
  c.strokeStyle = col;
  c.fillStyle = col;
  c.lineWidth = s * 0.09;
  c.lineCap = c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x + s * 0.18, y);
  c.lineTo(x + s * 0.32, y + s * 0.6);
  c.lineTo(x + s * 0.88, y + s * 0.6);
  c.lineTo(x + s, y + s * 0.18);
  c.lineTo(x + s * 0.24, y + s * 0.18);
  c.stroke();
  for (const cx of [0.38, 0.82]) {
    c.beginPath();
    c.arc(x + s * cx, y + s * 0.8, s * 0.09, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}
function bell(c: Ctx, cx: number, cy: number, s: number, col: string) {
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(cx - s * 0.5, cy + s * 0.35);
  c.quadraticCurveTo(cx - s * 0.38, cy + s * 0.2, cx - s * 0.38, cy - s * 0.05);
  c.bezierCurveTo(cx - s * 0.38, cy - s * 0.48, cx + s * 0.38, cy - s * 0.48, cx + s * 0.38, cy - s * 0.05);
  c.quadraticCurveTo(cx + s * 0.38, cy + s * 0.2, cx + s * 0.5, cy + s * 0.35);
  c.closePath();
  c.fill();
  c.beginPath();
  c.arc(cx, cy + s * 0.45, s * 0.12, 0, Math.PI * 2);
  c.fill();
  c.beginPath();
  c.arc(cx, cy - s * 0.44, s * 0.07, 0, Math.PI * 2);
  c.fill();
}
function thumb(c: Ctx, cx: number, cy: number, s: number, col: string) {
  c.fillStyle = col;
  rr(c, cx - s * 0.5, cy - s * 0.05, s * 0.2, s * 0.55, s * 0.04);
  c.fill();
  c.beginPath();
  c.moveTo(cx - s * 0.24, cy - s * 0.02);
  c.lineTo(cx - s * 0.02, cy - s * 0.3);
  c.quadraticCurveTo(cx + s * 0.05, cy - s * 0.55, cx + s * 0.12, cy - s * 0.45);
  c.quadraticCurveTo(cx + s * 0.18, cy - s * 0.35, cx + s * 0.08, cy - s * 0.08);
  c.lineTo(cx + s * 0.4, cy - s * 0.08);
  c.quadraticCurveTo(cx + s * 0.52, cy - s * 0.06, cx + s * 0.48, cy + s * 0.06);
  c.lineTo(cx + s * 0.38, cy + s * 0.44);
  c.quadraticCurveTo(cx + s * 0.34, cy + s * 0.5, cx + s * 0.26, cy + s * 0.5);
  c.lineTo(cx - s * 0.24, cy + s * 0.5);
  c.closePath();
  c.fill();
}
function soccerBall(c: Ctx, cx: number, cy: number, r: number, dark = '#1d1d1f') {
  c.save();
  c.fillStyle = '#fff';
  c.beginPath();
  c.arc(cx, cy, r, 0, Math.PI * 2);
  c.fill();
  c.clip();
  c.fillStyle = dark;
  const pent = (x: number, y: number, s: number, rot: number) => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 5; i++) pts.push([x + Math.cos(rot + (i * 2 * Math.PI) / 5) * s, y + Math.sin(rot + (i * 2 * Math.PI) / 5) * s]);
    path(c, pts);
    c.fill();
  };
  pent(cx, cy, r * 0.32, -Math.PI / 2);
  c.strokeStyle = dark;
  c.lineWidth = r * 0.05;
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    const a2 = a + Math.PI / 5;
    c.beginPath();
    c.moveTo(cx + Math.cos(a) * r * 0.32, cy + Math.sin(a) * r * 0.32);
    c.lineTo(cx + Math.cos(a) * r * 0.62, cy + Math.sin(a) * r * 0.62);
    c.stroke();
    pent(cx + Math.cos(a2) * r * 0.95, cy + Math.sin(a2) * r * 0.95, r * 0.3, a2);
  }
  c.restore();
  c.strokeStyle = dark;
  c.lineWidth = r * 0.06;
  c.beginPath();
  c.arc(cx, cy, r, 0, Math.PI * 2);
  c.stroke();
  // shine
  c.fillStyle = 'rgba(255,255,255,.25)';
  c.beginPath();
  c.ellipse(cx - r * 0.35, cy - r * 0.45, r * 0.25, r * 0.12, -0.6, 0, Math.PI * 2);
  c.fill();
}
function sparkle(c: Ctx, cx: number, cy: number, s: number, col: string) {
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(cx, cy - s);
  c.quadraticCurveTo(cx + s * 0.12, cy - s * 0.12, cx + s, cy);
  c.quadraticCurveTo(cx + s * 0.12, cy + s * 0.12, cx, cy + s);
  c.quadraticCurveTo(cx - s * 0.12, cy + s * 0.12, cx - s, cy);
  c.quadraticCurveTo(cx - s * 0.12, cy - s * 0.12, cx, cy - s);
  c.fill();
}
/** a hand-drawn line through points (slightly wobbly, round ends) */
function hand(c: Ctx, pts: [number, number][], col: string, w: number) {
  c.strokeStyle = col;
  c.lineWidth = w;
  c.lineCap = c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    c.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const l = pts[pts.length - 1];
  c.lineTo(l[0], l[1]);
  c.stroke();
}
function arrowHead(c: Ctx, x: number, y: number, ang: number, s: number, col: string, w: number) {
  hand(c, [[x + Math.cos(ang + 2.6) * s, y + Math.sin(ang + 2.6) * s], [x, y], [x + Math.cos(ang - 2.6) * s, y + Math.sin(ang - 2.6) * s]], col, w);
}
const PIXEL_HAND = [
  '....##..........',
  '...#..#.........',
  '...#..#.........',
  '...#..#.........',
  '...#..####......',
  '...#..#..###....',
  '.###..#..#..##..',
  '#..#.........#..',
  '#..#.........#..',
  '#............#..',
  '.#...........#..',
  '..#.........#...',
  '...#........#...',
  '....#......#....',
  '....########....',
];
const PIXEL_ARROW = ['#...........', '##..........', '#.#.........', '#..#........', '#...#.......', '#....#......', '#.....#.....', '#......#....', '#.......#...', '#........#..', '#.....#####.', '#..#..#.....', '#.#.#..#....', '##..#..#....', '#....#..#...', '.....#..#...', '......##....'];
function pixels(c: Ctx, rows: string[], w: number, h: number, line: string, fill: string) {
  const cols = rows[0].length;
  const s = Math.floor(Math.min(w / cols, h / rows.length));
  const ox = (w - s * cols) / 2;
  const oy = (h - s * rows.length) / 2;
  // inside = flood from the outside, everything not reached and not a line is filled
  const R = rows.length;
  const out = rows.map((r) => [...r].map(() => false));
  const stack: [number, number][] = [];
  for (let y = 0; y < R; y++) for (const x of [0, cols - 1]) stack.push([x, y]);
  for (let x = 0; x < cols; x++) for (const y of [0, R - 1]) stack.push([x, y]);
  while (stack.length) {
    const [x, y] = stack.pop()!;
    if (x < 0 || y < 0 || x >= cols || y >= R || out[y][x] || rows[y][x] === '#') continue;
    out[y][x] = true;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  for (let y = 0; y < R; y++)
    for (let x = 0; x < cols; x++) {
      if (rows[y][x] === '#') c.fillStyle = line;
      else if (!out[y][x]) c.fillStyle = fill;
      else continue;
      c.fillRect(ox + x * s, oy + y * s, s + 0.5, s + 0.5);
    }
}

/* ---------- the catalog ---------- */

const D: Design[] = [];
const add = (d: Design) => D.push(d);

/* ===== Rebajas y tienda ===== */

add({ id: 'sale-block', cat: 'tienda', name: 'SALE', text: 'SALE', colors: ['#e11d2a', '#ffffff'], fonts: ['Archivo Black'], w: 560, h: 300,
  draw: (c, w, h, t, [a, b]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.06);
    c.fillStyle = a;
    c.fillRect(-w * 0.45, -h * 0.34, w * 0.9, h * 0.68);
    text(c, t, 0, 4, w * 0.8, h * 0.56, 'Archivo Black', { fill: b });
    c.restore();
  } });
add({ id: 'sale-burst', cat: 'tienda', name: 'SALE (estallido)', text: 'SALE', colors: ['#ffd400', '#e11d2a'], fonts: ['Luckiest Guy'],
  draw: (c, w, h, t, [a, b]) => {
    burst(c, w / 2, h / 2, w * 0.47, 16, 0.2);
    c.fillStyle = a;
    c.fill();
    text(c, t, w / 2, h / 2 + 8, w * 0.66, h * 0.42, 'Luckiest Guy', { fill: b, extrude: { color: shade(b, -0.45), depth: 8 } });
  } });
add({ id: 'promo-burst', cat: 'tienda', name: 'PROMO', text: 'PROMO', colors: ['#ff1f4b', '#ffffff'], fonts: ['Archivo Black'],
  draw: (c, w, h, t, [a, b]) => {
    burst(c, w / 2, h / 2, w * 0.48, 20, 0.16, 9);
    c.fillStyle = a;
    c.fill();
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.28);
    text(c, t, 0, 0, w * 0.66, h * 0.25, 'Archivo Black', { fill: b });
    c.restore();
  } });
add({ id: 'black-friday-ticket', cat: 'tienda', name: 'Black Friday (entrada)', text: 'BLACK\nFRIDAY', colors: ['#1f1f22', '#d7a86e', '#ffffff'], fonts: ['Anton'], w: 600, h: 400,
  draw: (c, w, h, t, [a, b, f]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.12);
    const W = w * 0.8;
    const H = h * 0.56;
    c.fillStyle = shade(a, 0.15);
    rr(c, -W / 2 + 14, -H / 2 + 18, W, H, 22);
    c.fill();
    c.fillStyle = lin(c, 0, -H / 2, 0, H / 2, [shade(a, 0.2), a]);
    rr(c, -W / 2, -H / 2, W, H, 22);
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 6;
    c.setLineDash([14, 10]);
    c.beginPath();
    c.moveTo(W / 2 - 80, -H / 2 + 14);
    c.lineTo(W / 2 - 80, H / 2 - 14);
    c.stroke();
    c.setLineDash([]);
    for (let i = 0; i < 5; i++) {
      sparkle(c, W / 2 - 40, -H / 2 + 40 + i * (H - 80) / 4, 9, b);
    }
    text(c, t, -40, 4, W - 180, H - 50, 'Anton', { fill: f, lh: 0.95 });
    c.restore();
    // coins
    for (const [x, y, r] of [[w * 0.1, h * 0.16, 34], [w * 0.88, h * 0.82, 40], [w * 0.16, h * 0.86, 26]] as const) {
      c.fillStyle = lin(c, x - r, y - r, x + r, y + r, [shade(b, 0.3), shade(b, -0.35)]);
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = shade(b, -0.5);
      c.lineWidth = 3;
      c.beginPath();
      c.arc(x, y, r * 0.7, 0, Math.PI * 2);
      c.stroke();
    }
  } });
add({ id: 'black-friday-neon', cat: 'tienda', name: 'Black Friday (neón)', text: 'BLACK\nFRIDAY', colors: ['#ff4fd8', '#ffd9f6'], fonts: ['Monoton'], outline: false, w: 600, h: 420,
  draw: (c, w, h, t, [a, b]) => {
    text(c, t, w / 2, h / 2, w * 0.86, h * 0.8, 'Monoton', { fill: b, glow: a, lh: 1.1 });
  } });
add({ id: 'black-friday-3d', cat: 'tienda', name: 'Black Friday (3D)', text: 'BLACK\nFRIDAY', colors: ['#f5c2e7', '#c264a8'], fonts: ['Titan One'], w: 600, h: 440,
  draw: (c, w, h, t, [a, b]) => {
    text(c, t, w / 2 - 6, h / 2 - 6, w * 0.84, h * 0.82, 'Titan One', { fill: lin(c, 0, h * 0.1, 0, h * 0.9, [shade(a, 0.5), a]), extrude: { color: b, depth: 14 }, lh: 1 });
  } });
add({ id: 'black-friday-balloon', cat: 'tienda', name: 'Black Friday (globo)', text: 'Black\nFriday', colors: ['#141416', '#ff5fc8'], fonts: ['Pacifico'], h: 600,
  draw: (c, w, h, t, [a, b]) => {
    const r = w * 0.42;
    c.strokeStyle = '#bbb';
    c.lineWidth = 3;
    hand(c, [[w / 2, h * 0.86], [w / 2 - 14, h * 0.92], [w / 2 + 10, h * 0.97]], '#bbb', 3);
    c.fillStyle = a;
    path(c, [[w / 2 - 16, h * 0.83], [w / 2 + 16, h * 0.83], [w / 2, h * 0.8]]);
    c.fill();
    c.beginPath();
    c.ellipse(w / 2, h * 0.42, r, r * 1.1, 0, 0, Math.PI * 2);
    c.fill();
    reseed(5);
    for (let i = 0; i < 60; i++) {
      c.fillStyle = `rgba(255,255,255,${0.15 + rnd() * 0.5})`;
      c.beginPath();
      c.arc(w / 2 + (rnd() - 0.5) * r * 1.5, h * 0.42 + (rnd() - 0.5) * r * 1.7, 1 + rnd() * 2.5, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = 'rgba(255,255,255,.18)';
    c.beginPath();
    c.ellipse(w / 2 - r * 0.45, h * 0.42 - r * 0.6, r * 0.18, r * 0.32, 0.6, 0, Math.PI * 2);
    c.fill();
    text(c, t, w / 2, h * 0.42, r * 1.5, r * 1.3, 'Pacifico', { fill: b, lh: 1.1 });
  } });
add({ id: 'black-friday-tag', cat: 'tienda', name: 'Black Friday (colgante)', text: 'BLACK\nFRIDAY\nSALE', colors: ['#111111', '#ffffff'], fonts: ['Anton'], h: 600,
  draw: (c, w, h, t, [a, b]) => {
    hand(c, [[w / 2, h * 0.38], [w / 2 - 30, h * 0.18], [w / 2 + 10, h * 0.04], [w / 2 + 6, h * 0.38]], '#888', 4);
    c.save();
    c.translate(w / 2, h * 0.62);
    c.rotate(-0.25);
    c.fillStyle = a;
    c.beginPath();
    c.arc(0, 0, w * 0.32, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 3;
    c.beginPath();
    c.arc(0, 0, w * 0.28, 0, Math.PI * 2);
    c.stroke();
    text(c, t, 0, 0, w * 0.4, w * 0.4, 'Anton', { fill: b, lh: 1 });
    c.restore();
  } });
add({ id: 'special-offer', cat: 'tienda', name: 'Oferta especial', text: 'OFERTA\nESPECIAL', colors: ['#e11d2a', '#ffffff'], fonts: ['Archivo Black'], w: 560, h: 420,
  draw: (c, w, h, t, [a, b]) => {
    bubble(c, w * 0.08, h * 0.12, w * 0.84, h * 0.6, 40, 0.3, -1);
    c.fillStyle = a;
    c.fill();
    rr(c, w * 0.08 + 14, h * 0.12 + 14, w * 0.84 - 28, h * 0.6 - 28, 28);
    c.fillStyle = b;
    c.fill();
    text(c, t, w / 2, h * 0.42, w * 0.66, h * 0.4, 'Archivo Black', { fill: a, lh: 1.05 });
    c.strokeStyle = a;
    c.lineWidth = 8;
    c.lineCap = 'round';
    for (const [x1, y1, x2, y2] of [[w * 0.86, h * 0.1, w * 0.95, h * 0.0], [w * 0.9, h * 0.15, w * 0.99, h * 0.11], [w * 0.82, h * 0.06, w * 0.86, h * -0.04]]) {
      c.beginPath();
      c.moveTo(x1, y1 + 30);
      c.lineTo(x2, y2 + 30);
      c.stroke();
    }
  } });
add({ id: 'buy-now', cat: 'tienda', name: 'Compra ya', text: 'COMPRA\nYA', colors: ['#e11d2a', '#ffffff'], fonts: ['Archivo Black'], w: 600, h: 320,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.04, h * 0.12, w * 0.92, h * 0.76, 40);
    c.fillStyle = shade(a, -0.35);
    c.fill();
    rr(c, w * 0.04, h * 0.08, w * 0.92, h * 0.72, 40);
    c.fillStyle = lin(c, 0, h * 0.08, 0, h * 0.8, [shade(a, 0.25), a]);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,.85)';
    c.lineWidth = 6;
    rr(c, w * 0.04 + 14, h * 0.08 + 14, w * 0.92 - 28, h * 0.72 - 28, 28);
    c.stroke();
    text(c, t, w * 0.4, h * 0.44, w * 0.5, h * 0.5, 'Archivo Black', { fill: b, lh: 0.95 });
    cart(c, w * 0.68, h * 0.3, h * 0.32, b);
  } });
add({ id: 'off-50', cat: 'tienda', name: 'OFF 50%', text: 'OFF!\n50%', colors: ['#1d1d1f'], fonts: ['Permanent Marker'], outline: true,
  draw: (c, w, h, t, [a]) => {
    text(c, t, w / 2, h / 2, w * 0.86, h * 0.86, 'Permanent Marker', { fill: a, lh: 1 });
  } });
add({ id: 'discount-tag', cat: 'tienda', name: 'Descuento', text: '-50%', colors: ['#ffd400', '#1d1d1f'], fonts: ['Archivo Black'], w: 560, h: 300,
  draw: (c, w, h, t, [a, b]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.08);
    c.translate(-w / 2, -h / 2);
    tagShape(c, w * 0.05, h * 0.15, w * 0.9, h * 0.7);
    c.fillStyle = a;
    c.fill();
    c.fillStyle = '#fff';
    c.beginPath();
    c.arc(w * 0.18, h / 2, 16, 0, Math.PI * 2);
    c.fill();
    text(c, t, w * 0.58, h / 2 + 4, w * 0.6, h * 0.5, 'Archivo Black', { fill: b });
    c.restore();
  } });
add({ id: 'price-tag', cat: 'tienda', name: 'Etiqueta de precio', text: '19,99 €', colors: ['#ffffff', '#e11d2a'], fonts: ['Bebas Neue'], w: 560, h: 300,
  draw: (c, w, h, t, [a, b]) => {
    tagShape(c, w * 0.05, h * 0.15, w * 0.9, h * 0.7);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 6;
    c.stroke();
    c.fillStyle = b;
    c.beginPath();
    c.arc(w * 0.18, h / 2, 14, 0, Math.PI * 2);
    c.fill();
    text(c, t, w * 0.58, h / 2 + 4, w * 0.6, h * 0.52, 'Bebas Neue', { fill: b });
  } });
add({ id: 'limited', cat: 'tienda', name: 'Edición limitada', text: 'Limited\nEdition', colors: ['#f2f2f2'], fonts: ['Yellowtail'], outline: false, w: 600, h: 420,
  draw: (c, w, h, t, [a]) => {
    text(c, t, w / 2, h / 2, w * 0.9, h * 0.86, 'Yellowtail', { fill: a, lh: 1, shadow: true });
  } });
add({ id: 'last-chance', cat: 'tienda', name: 'Última oportunidad', text: 'ÚLTIMA\nOPORTUNIDAD', colors: ['#e11d2a', '#111111', '#ffffff'], fonts: ['Bebas Neue'], w: 560, h: 520,
  draw: (c, w, h, t, [a, b, f]) => {
    path(c, [[w / 2, h * 0.04], [w * 0.96, h / 2], [w / 2, h * 0.96], [w * 0.04, h / 2]]);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,.5)';
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(w * 0.22, h * 0.32);
    for (let i = 0; i <= 8; i++) c.lineTo(w * 0.22 + (w * 0.56 * i) / 8, h * 0.32 + (i % 2 ? -12 : 12));
    c.stroke();
    rr(c, w * 0.06, h * 0.4, w * 0.88, h * 0.24, 18);
    c.fillStyle = b;
    c.fill();
    c.strokeStyle = f;
    c.lineWidth = 4;
    c.stroke();
    text(c, t.split('\n').join(' '), w / 2, h * 0.52 + 3, w * 0.8, h * 0.18, 'Bebas Neue', { fill: f });
  } });
add({ id: 'new-seal', cat: 'tienda', name: 'Nuevo', text: 'NUEVO', colors: ['#16a34a', '#ffffff'], fonts: ['Archivo Black'],
  draw: (c, w, h, t, [a, b]) => {
    scallop(c, w / 2, h / 2, w * 0.46, 22, 0.07);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 5;
    c.setLineDash([10, 8]);
    c.beginPath();
    c.arc(w / 2, h / 2, w * 0.36, 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([]);
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.2);
    text(c, t, 0, 0, w * 0.6, h * 0.25, 'Archivo Black', { fill: b });
    c.restore();
  } });
add({ id: 'best-seller', cat: 'tienda', name: 'Top ventas', text: 'TOP\nVENTAS', colors: ['#d4a017', '#7a5200', '#ffffff'], fonts: ['Anton'],
  draw: (c, w, h, t, [a, b, f]) => {
    c.fillStyle = b;
    path(c, [[w * 0.3, h * 0.6], [w * 0.2, h * 0.96], [w * 0.34, h * 0.88], [w * 0.42, h * 0.98], [w * 0.48, h * 0.62]]);
    c.fill();
    path(c, [[w * 0.7, h * 0.6], [w * 0.8, h * 0.96], [w * 0.66, h * 0.88], [w * 0.58, h * 0.98], [w * 0.52, h * 0.62]]);
    c.fill();
    scallop(c, w / 2, h * 0.42, w * 0.38, 20, 0.06);
    c.fillStyle = lin(c, 0, 0, w, h, [shade(a, 0.35), a, shade(a, -0.2)]);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,.6)';
    c.lineWidth = 4;
    c.beginPath();
    c.arc(w / 2, h * 0.42, w * 0.29, 0, Math.PI * 2);
    c.stroke();
    text(c, t, w / 2, h * 0.43, w * 0.4, h * 0.34, 'Anton', { fill: f, lh: 0.95, shadow: true });
  } });
add({ id: 'free-shipping', cat: 'tienda', name: 'Envío gratis', text: 'ENVÍO GRATIS', colors: ['#2563eb', '#1e3a8a', '#ffffff'], fonts: ['Archivo Black'], w: 640, h: 240,
  draw: (c, w, h, t, [a, b, f]) => {
    ribbon(c, w * 0.12, h * 0.18, w * 0.76, h * 0.5, b, a);
    text(c, t, w / 2, h * 0.43, w * 0.68, h * 0.34, 'Archivo Black', { fill: f });
  } });
add({ id: 'two-for-one', cat: 'tienda', name: '2x1', text: '2x1', colors: ['#7c3aed', '#ffffff'], fonts: ['Luckiest Guy'],
  draw: (c, w, h, t, [a, b]) => {
    c.fillStyle = a;
    c.beginPath();
    c.arc(w / 2, h / 2, w * 0.44, 0, Math.PI * 2);
    c.fill();
    text(c, t, w / 2, h / 2 + 10, w * 0.66, h * 0.5, 'Luckiest Guy', { fill: b, extrude: { color: shade(a, -0.45), depth: 8 } });
  } });
add({ id: 'cyber-monday', cat: 'tienda', name: 'Cyber Monday', text: 'CYBER\nMONDAY', colors: ['#22d3ee', '#e0fbff'], fonts: ['Orbitron'], outline: false, w: 600, h: 400,
  draw: (c, w, h, t, [a, b]) => {
    c.strokeStyle = a;
    c.lineWidth = 6;
    c.shadowColor = a;
    c.shadowBlur = 24;
    rr(c, w * 0.06, h * 0.1, w * 0.88, h * 0.8, 26);
    c.stroke();
    c.shadowBlur = 0;
    text(c, t, w / 2, h / 2, w * 0.76, h * 0.62, 'Orbitron', { fill: b, glow: a, lh: 1.1 });
  } });
add({ id: 'shopping-bag', cat: 'tienda', name: 'Bolsa de compras', text: '%', colors: ['#f9a8a8', '#c0392b'], fonts: ['Archivo Black'],
  draw: (c, w, h, t, [a, b]) => {
    c.strokeStyle = shade(b, -0.2);
    c.lineWidth = 16;
    c.lineCap = 'round';
    c.beginPath();
    c.arc(w * 0.5, h * 0.34, w * 0.16, Math.PI, 0);
    c.stroke();
    c.fillStyle = lin(c, 0, h * 0.3, 0, h * 0.95, [shade(a, 0.2), a]);
    path(c, [[w * 0.18, h * 0.34], [w * 0.82, h * 0.34], [w * 0.88, h * 0.94], [w * 0.12, h * 0.94]]);
    c.fill();
    c.fillStyle = 'rgba(0,0,0,.08)';
    path(c, [[w * 0.18, h * 0.34], [w * 0.82, h * 0.34], [w * 0.82, h * 0.4], [w * 0.18, h * 0.4]]);
    c.fill();
    text(c, t, w / 2, h * 0.66, w * 0.5, h * 0.4, 'Archivo Black', { fill: b });
  } });
add({ id: 'barcode', cat: 'tienda', name: 'Código de barras', text: 'BLACK FRIDAY SALE', colors: ['#f4efe2', '#111111'], fonts: ['Special Elite'], w: 420, h: 520,
  draw: (c, w, h, t, [a, b]) => {
    c.fillStyle = a;
    c.fillRect(w * 0.06, h * 0.04, w * 0.88, h * 0.92);
    reseed(11);
    c.fillStyle = b;
    let x = w * 0.12;
    while (x < w * 0.86) {
      const bw = 2 + Math.floor(rnd() * 3) * 3;
      c.fillRect(x, h * 0.1, bw, h * 0.7);
      x += bw + 3 + rnd() * 8;
    }
    c.fillStyle = a;
    c.fillRect(w * 0.1, h * 0.8, w * 0.8, h * 0.12);
    text(c, t, w / 2, h * 0.86, w * 0.76, h * 0.08, 'Special Elite', { fill: b });
  } });
add({ id: 'sold-out', cat: 'tienda', name: 'Agotado (sello)', text: 'AGOTADO', colors: ['#d11a2a'], fonts: ['Black Ops One'], outline: false, w: 600, h: 300,
  draw: (c, w, h, t, [a]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.16);
    c.strokeStyle = a;
    c.lineWidth = 12;
    rr(c, -w * 0.42, -h * 0.3, w * 0.84, h * 0.6, 16);
    c.stroke();
    c.lineWidth = 4;
    rr(c, -w * 0.39, -h * 0.24, w * 0.78, h * 0.48, 10);
    c.stroke();
    text(c, t, 0, 4, w * 0.7, h * 0.38, 'Black Ops One', { fill: a });
    // worn ink
    c.globalCompositeOperation = 'destination-out';
    reseed(4);
    for (let i = 0; i < 260; i++) {
      c.globalAlpha = rnd() * 0.8;
      c.beginPath();
      c.arc((rnd() - 0.5) * w * 0.9, (rnd() - 0.5) * h * 0.7, 1 + rnd() * 4, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  } });

/* ===== Fechas especiales ===== */

add({ id: 'xmas-tree', cat: 'fechas', sub: 'navidad', name: 'Árbol de Navidad', colors: ['#1f8a4c', '#e3342f', '#ffd166'], h: 560,
  draw: (c, w, h, _t, [g, r, y]) => {
    c.fillStyle = '#8b5a2b';
    c.fillRect(w * 0.44, h * 0.8, w * 0.12, h * 0.14);
    for (const [top, bot, half] of [[0.12, 0.42, 0.24], [0.28, 0.62, 0.32], [0.44, 0.84, 0.4]] as const) {
      path(c, [[w / 2, h * top], [w / 2 + w * half, h * bot], [w / 2 - w * half, h * bot]]);
      c.fillStyle = lin(c, 0, h * top, 0, h * bot, [shade(g, 0.15), g]);
      c.fill();
    }
    reseed(2);
    for (const [x, yy] of [[0.42, 0.36], [0.6, 0.4], [0.34, 0.56], [0.55, 0.52], [0.66, 0.6], [0.3, 0.76], [0.48, 0.7], [0.7, 0.78]]) {
      c.fillStyle = rnd() > 0.5 ? r : y;
      c.beginPath();
      c.arc(w * x, h * yy, w * 0.035, 0, Math.PI * 2);
      c.fill();
    }
    starPath(c, w / 2, h * 0.1, w * 0.09, w * 0.04, 5);
    c.fillStyle = y;
    c.fill();
  } });
add({ id: 'gift', cat: 'fechas', sub: 'navidad', name: 'Regalo', colors: ['#e3342f', '#ffd166'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = shade(a, -0.15);
    c.fillRect(w * 0.16, h * 0.42, w * 0.68, h * 0.48);
    c.fillStyle = a;
    c.fillRect(w * 0.12, h * 0.32, w * 0.76, h * 0.14);
    c.fillStyle = b;
    c.fillRect(w * 0.45, h * 0.32, w * 0.1, h * 0.58);
    c.strokeStyle = b;
    c.lineWidth = w * 0.06;
    for (const s of [-1, 1]) {
      c.beginPath();
      c.ellipse(w / 2 + s * w * 0.12, h * 0.24, w * 0.12, w * 0.07, s * -0.5, 0, Math.PI * 2);
      c.stroke();
    }
  } });
add({ id: 'snowflake', cat: 'fechas', sub: 'navidad', name: 'Copo de nieve', colors: ['#7cc7f2'],
  draw: (c, w, h, _t, [a]) => {
    c.strokeStyle = a;
    c.lineCap = 'round';
    c.lineWidth = w * 0.05;
    c.translate(w / 2, h / 2);
    for (let i = 0; i < 6; i++) {
      c.rotate(Math.PI / 3);
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(0, -w * 0.4);
      for (const k of [0.18, 0.3]) {
        c.moveTo(0, -w * k);
        c.lineTo(-w * 0.08, -w * (k + 0.08));
        c.moveTo(0, -w * k);
        c.lineTo(w * 0.08, -w * (k + 0.08));
      }
      c.stroke();
    }
  } });
add({ id: 'santa-hat', cat: 'fechas', sub: 'navidad', name: 'Gorro de Papá Noel', colors: ['#d62828', '#ffffff'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = lin(c, 0, 0, w, h, [shade(a, 0.15), a]);
    c.beginPath();
    c.moveTo(w * 0.16, h * 0.7);
    c.quadraticCurveTo(w * 0.3, h * 0.2, w * 0.66, h * 0.16);
    c.quadraticCurveTo(w * 0.86, h * 0.2, w * 0.84, h * 0.46);
    c.quadraticCurveTo(w * 0.74, h * 0.32, w * 0.7, h * 0.4);
    c.quadraticCurveTo(w * 0.8, h * 0.56, w * 0.84, h * 0.7);
    c.closePath();
    c.fill();
    c.fillStyle = b;
    rr(c, w * 0.1, h * 0.64, w * 0.8, h * 0.18, h * 0.09);
    c.fill();
    c.beginPath();
    c.arc(w * 0.84, h * 0.5, w * 0.08, 0, Math.PI * 2);
    c.fill();
  } });
add({ id: 'candy-cane', cat: 'fechas', sub: 'navidad', name: 'Bastón de caramelo', colors: ['#e3342f', '#ffffff'],
  draw: (c, w, h, _t, [a, b]) => {
    const p = new Path2D();
    p.moveTo(w * 0.42, h * 0.92);
    p.lineTo(w * 0.42, h * 0.3);
    p.arc(w * 0.56, h * 0.3, w * 0.14, Math.PI, 0);
    p.lineTo(w * 0.7, h * 0.4);
    c.lineCap = 'round';
    c.lineWidth = w * 0.11;
    c.strokeStyle = b;
    c.stroke(p);
    c.lineCap = 'butt';
    c.strokeStyle = a;
    c.setLineDash([w * 0.06, w * 0.06]);
    c.stroke(p);
    c.setLineDash([]);
  } });
add({ id: 'ornament', cat: 'fechas', sub: 'navidad', name: 'Bola de Navidad', colors: ['#9b1d2a', '#f4e3c3'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = '#c9a54a';
    c.fillRect(w * 0.43, h * 0.1, w * 0.14, h * 0.1);
    c.strokeStyle = '#c9a54a';
    c.lineWidth = 5;
    c.beginPath();
    c.arc(w / 2, h * 0.08, w * 0.04, 0, Math.PI * 2);
    c.stroke();
    c.save();
    c.beginPath();
    c.arc(w / 2, h * 0.56, w * 0.38, 0, Math.PI * 2);
    c.fillStyle = a;
    c.fill();
    c.clip();
    c.fillStyle = b;
    for (const y of [0.42, 0.7]) c.fillRect(0, h * y, w, h * 0.04);
    for (let i = 0; i < 6; i++) sparkle(c, w * (0.22 + i * 0.12), h * 0.56, w * 0.04, b);
    c.restore();
    c.fillStyle = 'rgba(255,255,255,.2)';
    c.beginPath();
    c.ellipse(w * 0.36, h * 0.4, w * 0.08, w * 0.14, 0.6, 0, Math.PI * 2);
    c.fill();
  } });
add({ id: 'xmas-text', cat: 'fechas', sub: 'navidad', name: 'Feliz Navidad', text: 'Feliz Navidad', colors: ['#c1121f', '#ffffff', '#1f8a4c'], fonts: ['Great Vibes'], w: 680, h: 300,
  draw: (c, w, h, t, [a, b, g]) => {
    ribbon(c, w * 0.12, h * 0.22, w * 0.76, h * 0.46, shade(a, -0.3), a);
    text(c, t, w / 2, h * 0.45, w * 0.7, h * 0.4, 'Great Vibes', { fill: b });
    c.fillStyle = g;
    for (const s of [-1, 1]) {
      c.beginPath();
      c.ellipse(w / 2 + s * w * 0.05, h * 0.14, w * 0.06, w * 0.025, s * 0.5, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = '#e3342f';
    c.beginPath();
    c.arc(w / 2, h * 0.16, w * 0.02, 0, Math.PI * 2);
    c.fill();
  } });
add({ id: 'pumpkin', cat: 'fechas', sub: 'halloween', name: 'Calabaza', colors: ['#f77f00', '#2b2b2b'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = '#4d7c0f';
    rr(c, w * 0.46, h * 0.14, w * 0.08, h * 0.16, 6);
    c.fill();
    for (const [x, rw] of [[0.3, 0.22], [0.7, 0.22], [0.42, 0.2], [0.58, 0.2], [0.5, 0.2]] as const) {
      c.fillStyle = shade(a, x === 0.5 ? 0.1 : -0.08);
      c.beginPath();
      c.ellipse(w * x, h * 0.58, w * rw, h * 0.3, 0, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = b;
    path(c, [[w * 0.34, h * 0.5], [w * 0.44, h * 0.5], [w * 0.39, h * 0.4]]);
    c.fill();
    path(c, [[w * 0.56, h * 0.5], [w * 0.66, h * 0.5], [w * 0.61, h * 0.4]]);
    c.fill();
    c.beginPath();
    c.moveTo(w * 0.3, h * 0.62);
    for (let i = 0; i <= 8; i++) c.lineTo(w * (0.3 + i * 0.05), h * (0.62 + (i % 2 ? 0.05 : 0)));
    c.quadraticCurveTo(w * 0.5, h * 0.86, w * 0.3, h * 0.62);
    c.fill();
  } });
add({ id: 'ghost', cat: 'fechas', sub: 'halloween', name: 'Fantasma', colors: ['#ffffff', '#1d1d1f'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = a;
    c.beginPath();
    c.moveTo(w * 0.22, h * 0.86);
    c.lineTo(w * 0.22, h * 0.42);
    c.bezierCurveTo(w * 0.22, h * 0.06, w * 0.78, h * 0.06, w * 0.78, h * 0.42);
    c.lineTo(w * 0.78, h * 0.86);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(w * (0.78 - i * 0.14 - 0.07), h * (i % 2 ? 0.78 : 0.94), w * (0.78 - (i + 1) * 0.14), h * 0.86);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(0,0,0,.12)';
    c.lineWidth = 4;
    c.stroke();
    c.fillStyle = b;
    for (const x of [0.4, 0.6]) {
      c.beginPath();
      c.ellipse(w * x, h * 0.4, w * 0.04, h * 0.06, 0, 0, Math.PI * 2);
      c.fill();
    }
    c.beginPath();
    c.ellipse(w / 2, h * 0.56, w * 0.06, h * 0.07, 0, 0, Math.PI * 2);
    c.fill();
  } });
add({ id: 'bat', cat: 'fechas', sub: 'halloween', name: 'Murciélago', colors: ['#2b1f3a', '#ffd166'], w: 600, h: 360,
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = a;
    c.beginPath();
    c.moveTo(w / 2, h * 0.3);
    c.quadraticCurveTo(w * 0.3, h * 0.05, w * 0.04, h * 0.2);
    c.quadraticCurveTo(w * 0.12, h * 0.4, w * 0.08, h * 0.6);
    c.quadraticCurveTo(w * 0.18, h * 0.5, w * 0.26, h * 0.66);
    c.quadraticCurveTo(w * 0.34, h * 0.56, w * 0.42, h * 0.72);
    c.lineTo(w / 2, h * 0.8);
    c.lineTo(w * 0.58, h * 0.72);
    c.quadraticCurveTo(w * 0.66, h * 0.56, w * 0.74, h * 0.66);
    c.quadraticCurveTo(w * 0.82, h * 0.5, w * 0.92, h * 0.6);
    c.quadraticCurveTo(w * 0.88, h * 0.4, w * 0.96, h * 0.2);
    c.quadraticCurveTo(w * 0.7, h * 0.05, w / 2, h * 0.3);
    c.fill();
    c.beginPath();
    c.ellipse(w / 2, h * 0.42, w * 0.08, h * 0.2, 0, 0, Math.PI * 2);
    c.fill();
    path(c, [[w * 0.45, h * 0.28], [w * 0.44, h * 0.14], [w * 0.49, h * 0.24]]);
    c.fill();
    path(c, [[w * 0.55, h * 0.28], [w * 0.56, h * 0.14], [w * 0.51, h * 0.24]]);
    c.fill();
    c.fillStyle = b;
    for (const x of [0.47, 0.53]) {
      c.beginPath();
      c.arc(w * x, h * 0.34, w * 0.012, 0, Math.PI * 2);
      c.fill();
    }
  } });
add({ id: 'witch-hat', cat: 'fechas', sub: 'halloween', name: 'Sombrero de bruja', colors: ['#3b2a5a', '#f77f00'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = a;
    c.beginPath();
    c.ellipse(w / 2, h * 0.78, w * 0.46, h * 0.1, 0, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(w * 0.26, h * 0.76);
    c.quadraticCurveTo(w * 0.36, h * 0.4, w * 0.5, h * 0.3);
    c.quadraticCurveTo(w * 0.62, h * 0.1, w * 0.84, h * 0.12);
    c.quadraticCurveTo(w * 0.64, h * 0.24, w * 0.7, h * 0.4);
    c.quadraticCurveTo(w * 0.72, h * 0.6, w * 0.74, h * 0.76);
    c.closePath();
    c.fill();
    c.fillStyle = b;
    path(c, [[w * 0.27, h * 0.64], [w * 0.73, h * 0.64], [w * 0.74, h * 0.74], [w * 0.26, h * 0.74]]);
    c.fill();
    c.fillStyle = '#ffd166';
    rr(c, w * 0.45, h * 0.62, w * 0.1, h * 0.14, 4);
    c.fill();
    c.fillStyle = b;
    c.fillRect(w * 0.47, h * 0.65, w * 0.06, h * 0.08);
  } });
add({ id: 'spider-web', cat: 'fechas', sub: 'halloween', name: 'Telaraña', colors: ['#e5e5e5'], outline: false,
  draw: (c, w, h, _t, [a]) => {
    c.strokeStyle = a;
    c.lineWidth = 3;
    const cx = 0;
    const cy = 0;
    const n = 7;
    for (let i = 0; i <= n; i++) {
      const ang = (i / n) * (Math.PI / 2);
      c.beginPath();
      c.moveTo(cx, cy);
      c.lineTo(Math.cos(ang) * w * 1.1, Math.sin(ang) * h * 1.1);
      c.stroke();
    }
    for (let r = 0.12; r < 1.1; r += 0.14) {
      c.beginPath();
      for (let i = 0; i <= n; i++) {
        const ang = (i / n) * (Math.PI / 2);
        const x = Math.cos(ang) * w * r;
        const y = Math.sin(ang) * h * r;
        if (!i) c.moveTo(x, y);
        else {
          const pa = ((i - 0.5) / n) * (Math.PI / 2);
          c.quadraticCurveTo(Math.cos(pa) * w * r * 0.86, Math.sin(pa) * h * r * 0.86, x, y);
        }
      }
      c.stroke();
    }
    c.fillStyle = '#111';
    c.beginPath();
    c.arc(w * 0.5, h * 0.62, w * 0.05, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.arc(w * 0.5, h * 0.54, w * 0.032, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#111';
    c.lineWidth = 4;
    for (const s of [-1, 1])
      for (let k = 0; k < 4; k++) {
        c.beginPath();
        c.moveTo(w * 0.5, h * 0.6);
        c.quadraticCurveTo(w * (0.5 + s * 0.08), h * (0.52 + k * 0.05), w * (0.5 + s * 0.12), h * (0.58 + k * 0.05));
        c.stroke();
      }
    c.strokeStyle = a;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(w * 0.5, h * 0.5);
    c.lineTo(w * 0.5, h * 0.2);
    c.stroke();
  } });
add({ id: 'halloween-text', cat: 'fechas', sub: 'halloween', name: 'Happy Halloween', text: 'Happy\nHalloween', colors: ['#f77f00', '#1d1d1f'], fonts: ['Creepster'], w: 600, h: 400,
  draw: (c, w, h, t, [a, b]) => {
    text(c, t, w / 2, h / 2, w * 0.9, h * 0.86, 'Creepster', { fill: a, stroke: b, strokeW: 8, lh: 1 });
  } });
add({ id: 'heart-big', cat: 'fechas', sub: 'amor', name: 'Corazón', colors: ['#ef233c'],
  draw: (c, w, h, _t, [a]) => {
    heart(c, w / 2, h * 0.5, w * 0.4);
    c.fillStyle = lin(c, 0, 0, w, h, [shade(a, 0.3), a, shade(a, -0.25)]);
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.35)';
    c.beginPath();
    c.ellipse(w * 0.32, h * 0.34, w * 0.07, w * 0.04, -0.7, 0, Math.PI * 2);
    c.fill();
  } });
add({ id: 'love-text', cat: 'fechas', sub: 'amor', name: 'Te quiero', text: 'Te quiero', colors: ['#ef233c', '#ffffff'], fonts: ['Pacifico'],
  draw: (c, w, h, t, [a, b]) => {
    heart(c, w / 2, h * 0.5, w * 0.44);
    c.fillStyle = a;
    c.fill();
    text(c, t, w / 2, h * 0.46, w * 0.6, h * 0.3, 'Pacifico', { fill: b });
  } });
add({ id: 'hearts-trio', cat: 'fechas', sub: 'amor', name: 'Corazones', colors: ['#ff4d8d', '#ffb3c9', '#ef233c'],
  draw: (c, w, h, _t, col) => {
    [[0.34, 0.6, 0.2, -0.3], [0.66, 0.4, 0.24, 0.25], [0.6, 0.76, 0.12, 0.4]].forEach(([x, y, s, r], i) => {
      c.save();
      c.translate(w * x, h * y);
      c.rotate(r);
      heart(c, 0, 0, w * s);
      c.fillStyle = col[i % col.length];
      c.fill();
      c.restore();
    });
  } });
add({ id: 'love-letter', cat: 'fechas', sub: 'amor', name: 'Carta de amor', colors: ['#fff1f2', '#ef233c'], w: 560, h: 420,
  draw: (c, w, h, _t, [a, b]) => {
    rr(c, w * 0.08, h * 0.16, w * 0.84, h * 0.68, 18);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = shade(b, 0.4);
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(w * 0.1, h * 0.2);
    c.lineTo(w / 2, h * 0.55);
    c.lineTo(w * 0.9, h * 0.2);
    c.stroke();
    heart(c, w / 2, h * 0.55, w * 0.09);
    c.fillStyle = b;
    c.fill();
  } });
add({ id: 'valentine-text', cat: 'fechas', sub: 'amor', name: 'San Valentín', text: 'Feliz San Valentín', colors: ['#ffffff', '#ef233c'], fonts: ['Lobster'], w: 640, h: 300,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.04, h * 0.18, w * 0.92, h * 0.64, h * 0.32);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 6;
    c.stroke();
    text(c, t, w / 2 + 20, h / 2, w * 0.72, h * 0.4, 'Lobster', { fill: b });
    heart(c, w * 0.12, h / 2, w * 0.05);
    c.fillStyle = b;
    c.fill();
  } });
add({ id: 'balloons', cat: 'fechas', sub: 'fiesta', name: 'Globos', colors: ['#ef476f', '#ffd166', '#118ab2'], h: 600,
  draw: (c, w, h, _t, col) => {
    [[0.3, 0.32, -0.2], [0.68, 0.28, 0.2], [0.5, 0.42, 0]].forEach(([x, y, r], i) => {
      hand(c, [[w * x, h * (y + 0.17)], [w * (x + 0.04), h * 0.72], [w * 0.5, h * 0.94]], '#999', 3);
      c.save();
      c.translate(w * x, h * y);
      c.rotate(r);
      c.fillStyle = col[i];
      c.beginPath();
      c.ellipse(0, 0, w * 0.17, h * 0.15, 0, 0, Math.PI * 2);
      c.fill();
      path(c, [[-8, h * 0.15], [8, h * 0.15], [0, h * 0.14 - 6]]);
      c.fill();
      c.fillStyle = 'rgba(255,255,255,.35)';
      c.beginPath();
      c.ellipse(-w * 0.06, -h * 0.06, w * 0.03, h * 0.05, 0.5, 0, Math.PI * 2);
      c.fill();
      c.restore();
    });
  } });
add({ id: 'cake', cat: 'fechas', sub: 'fiesta', name: 'Tarta', colors: ['#f9c6d0', '#8b5a2b', '#ffd166'],
  draw: (c, w, h, _t, [a, b, y]) => {
    c.fillStyle = b;
    rr(c, w * 0.16, h * 0.52, w * 0.68, h * 0.34, 18);
    c.fill();
    c.fillStyle = a;
    c.beginPath();
    c.moveTo(w * 0.16, h * 0.62);
    c.lineTo(w * 0.16, h * 0.56);
    c.quadraticCurveTo(w * 0.16, h * 0.5, w * 0.24, h * 0.5);
    c.lineTo(w * 0.76, h * 0.5);
    c.quadraticCurveTo(w * 0.84, h * 0.5, w * 0.84, h * 0.56);
    c.lineTo(w * 0.84, h * 0.62);
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(w * (0.84 - i * 0.113 - 0.056), h * 0.72, w * (0.84 - (i + 1) * 0.113), h * 0.62);
    c.fill();
    for (const x of [0.34, 0.5, 0.66]) {
      c.fillStyle = '#7dd3fc';
      c.fillRect(w * x - 7, h * 0.32, 14, h * 0.18);
      c.fillStyle = y;
      c.beginPath();
      c.ellipse(w * x, h * 0.28, 8, 16, 0, 0, Math.PI * 2);
      c.fill();
    }
  } });
add({ id: 'party-hat', cat: 'fechas', sub: 'fiesta', name: 'Gorro de fiesta', colors: ['#7c3aed', '#ffd166', '#ef476f'],
  draw: (c, w, h, _t, [a, b, p]) => {
    c.save();
    path(c, [[w / 2, h * 0.12], [w * 0.8, h * 0.86], [w * 0.2, h * 0.86]]);
    c.fillStyle = a;
    c.fill();
    c.clip();
    c.strokeStyle = b;
    c.lineWidth = 22;
    for (let i = -4; i < 8; i++) {
      c.beginPath();
      c.moveTo(0, h * 0.2 + i * 70);
      c.lineTo(w, h * 0.2 + i * 70 - 160);
      c.stroke();
    }
    c.restore();
    c.fillStyle = p;
    c.beginPath();
    c.arc(w / 2, h * 0.12, w * 0.07, 0, Math.PI * 2);
    c.fill();
  } });
add({ id: 'confetti', cat: 'fechas', sub: 'fiesta', name: 'Confeti', colors: ['#ef476f', '#ffd166', '#06d6a0', '#118ab2'], outline: false,
  draw: (c, w, h, _t, col) => {
    reseed(17);
    for (let i = 0; i < 70; i++) {
      c.save();
      c.translate(w * (0.05 + rnd() * 0.9), h * (0.05 + rnd() * 0.9));
      c.rotate(rnd() * Math.PI);
      c.fillStyle = col[i % col.length];
      if (i % 3) c.fillRect(-10, -4, 20, 8);
      else {
        c.beginPath();
        c.arc(0, 0, 6, 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }
  } });
add({ id: 'fireworks', cat: 'fechas', sub: 'fiesta', name: 'Fuegos artificiales', colors: ['#ffd166', '#ef476f', '#7dd3fc'], outline: false,
  draw: (c, w, h, _t, col) => {
    c.lineCap = 'round';
    [[0.35, 0.38, 0.28], [0.7, 0.6, 0.2], [0.68, 0.24, 0.14]].forEach(([x, y, r], k) => {
      c.strokeStyle = col[k % col.length];
      c.lineWidth = 6;
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        c.beginPath();
        c.moveTo(w * x + Math.cos(a) * w * r * 0.35, h * y + Math.sin(a) * w * r * 0.35);
        c.lineTo(w * x + Math.cos(a) * w * r, h * y + Math.sin(a) * w * r);
        c.stroke();
        c.fillStyle = col[(k + 1) % col.length];
        c.beginPath();
        c.arc(w * x + Math.cos(a) * w * r * 1.12, h * y + Math.sin(a) * w * r * 1.12, 4, 0, Math.PI * 2);
        c.fill();
      }
    });
  } });
add({ id: 'birthday-text', cat: 'fechas', sub: 'fiesta', name: 'Feliz cumpleaños', text: '¡Feliz\ncumpleaños!', colors: ['#ef476f', '#ffd166', '#118ab2'], fonts: ['Lobster'], w: 600, h: 440,
  draw: (c, w, h, t, [a, b, d]) => {
    // bunting
    c.strokeStyle = '#999';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(w * 0.04, h * 0.08);
    c.quadraticCurveTo(w / 2, h * 0.24, w * 0.96, h * 0.08);
    c.stroke();
    const cols = [a, b, d];
    for (let i = 0; i < 7; i++) {
      const x = w * (0.1 + i * 0.13);
      const y = h * (0.08 + 0.16 * (1 - Math.pow((x / w - 0.5) * 2, 2)) * 0.62);
      path(c, [[x - 24, y], [x + 24, y], [x, y + 50]]);
      c.fillStyle = cols[i % 3];
      c.fill();
    }
    text(c, t, w / 2, h * 0.62, w * 0.86, h * 0.6, 'Lobster', { fill: a, stroke: '#fff', strokeW: 6, lh: 1.05, shadow: true });
  } });
add({ id: 'newyear-text', cat: 'fechas', sub: 'fiesta', name: 'Feliz Año Nuevo', text: 'FELIZ AÑO\nNUEVO', colors: ['#d4a017', '#1d1d1f'], fonts: ['Cinzel'], w: 600, h: 400,
  draw: (c, w, h, t, [a, b]) => {
    text(c, t, w / 2, h / 2, w * 0.86, h * 0.62, 'Cinzel', { fill: lin(c, 0, h * 0.2, 0, h * 0.8, [shade(a, 0.5), a, shade(a, -0.3)]), stroke: b, strokeW: 4, lh: 1.15 });
    for (const [x, y, s] of [[0.08, 0.18, 22], [0.92, 0.2, 16], [0.9, 0.84, 24], [0.1, 0.82, 14]] as const) sparkle(c, w * x, h * y, s, a);
  } });
add({ id: 'mom-text', cat: 'fechas', sub: 'familia', name: 'Mejor mamá', text: 'La mejor\nmamá', colors: ['#fde2e4', '#d6336c'], fonts: ['Lobster'],
  draw: (c, w, h, t, [a, b]) => {
    scallop(c, w / 2, h / 2, w * 0.46, 16, 0.05);
    c.fillStyle = a;
    c.fill();
    text(c, t, w / 2, h * 0.48, w * 0.7, h * 0.46, 'Lobster', { fill: b, lh: 1 });
    for (const x of [0.3, 0.7]) {
      heart(c, w * x, h * 0.78, w * 0.035);
      c.fillStyle = b;
      c.fill();
    }
  } });
add({ id: 'dad-text', cat: 'fechas', sub: 'familia', name: 'Mejor papá', text: 'BEST\nDAD\nEVER', colors: ['#e63946', '#ffffff'], fonts: ['Alfa Slab One'],
  draw: (c, w, h, t, [a, b]) => {
    heart(c, w / 2, h * 0.5, w * 0.44);
    c.fillStyle = a;
    c.fill();
    text(c, t, w / 2, h * 0.47, w * 0.5, h * 0.44, 'Alfa Slab One', { fill: b, lh: 0.95 });
  } });

/* ===== Redes y creadores ===== */

add({ id: 'subscribe', cat: 'redes', name: 'Suscríbete', text: 'SUSCRÍBETE', colors: ['#e11d2a', '#ffffff'], fonts: ['Archivo Black'], w: 680, h: 220,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.02, h * 0.16, w * 0.74, h * 0.68, h * 0.18);
    c.fillStyle = a;
    c.fill();
    text(c, t, w * 0.39, h / 2 + 2, w * 0.64, h * 0.36, 'Archivo Black', { fill: b });
    rr(c, w * 0.8, h * 0.16, w * 0.18, h * 0.68, h * 0.18);
    c.fillStyle = '#e5e5e5';
    c.fill();
    bell(c, w * 0.89, h * 0.48, h * 0.44, '#1d1d1f');
  } });
add({ id: 'like', cat: 'redes', name: 'Me gusta', text: 'ME GUSTA', colors: ['#2563eb', '#ffffff'], fonts: ['Archivo Black'], w: 600, h: 220,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.02, h * 0.16, w * 0.96, h * 0.68, h * 0.34);
    c.fillStyle = a;
    c.fill();
    thumb(c, w * 0.17, h * 0.5, h * 0.52, b);
    text(c, t, w * 0.6, h / 2 + 2, w * 0.62, h * 0.36, 'Archivo Black', { fill: b });
  } });
add({ id: 'like-circle', cat: 'redes', name: 'Pulgar arriba', colors: ['#2563eb', '#ffffff'],
  draw: (c, w, h, _t, [a, b]) => {
    c.fillStyle = a;
    c.beginPath();
    c.arc(w / 2, h / 2, w * 0.44, 0, Math.PI * 2);
    c.fill();
    thumb(c, w / 2 + 6, h / 2, w * 0.5, b);
  } });
add({ id: 'bell-notify', cat: 'redes', name: 'Campanita', text: '1', colors: ['#ffd166', '#e11d2a', '#ffffff'], fonts: ['Archivo Black'],
  draw: (c, w, h, t, [a, b, f]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.2);
    bell(c, 0, 0, w * 0.72, a);
    c.restore();
    c.fillStyle = b;
    c.beginPath();
    c.arc(w * 0.74, h * 0.26, w * 0.15, 0, Math.PI * 2);
    c.fill();
    text(c, t, w * 0.74, h * 0.27, w * 0.2, w * 0.18, 'Archivo Black', { fill: f });
  } });
add({ id: 'follow', cat: 'redes', name: 'Seguir', text: '+ SEGUIR', colors: ['#ff2d55', '#ffffff'], fonts: ['Archivo Black'], w: 560, h: 200,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.02, h * 0.16, w * 0.96, h * 0.68, 22);
    c.fillStyle = a;
    c.fill();
    text(c, t, w / 2, h / 2 + 2, w * 0.8, h * 0.4, 'Archivo Black', { fill: b });
  } });
add({ id: 'follow-me', cat: 'redes', name: 'Sígueme', text: 'Sígueme', colors: ['#ffffff', '#7c3aed'], fonts: ['Pacifico'], w: 600, h: 300,
  draw: (c, w, h, t, [a, b]) => {
    bubble(c, w * 0.06, h * 0.08, w * 0.88, h * 0.62, 40, 0.7);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 7;
    c.stroke();
    text(c, t, w / 2, h * 0.38, w * 0.74, h * 0.42, 'Pacifico', { fill: b });
  } });
add({ id: 'live', cat: 'redes', name: 'En directo', text: 'EN DIRECTO', colors: ['#e11d2a', '#ffffff'], fonts: ['Archivo Black'], w: 560, h: 180,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.02, h * 0.14, w * 0.96, h * 0.72, 16);
    c.fillStyle = a;
    c.fill();
    c.fillStyle = b;
    c.beginPath();
    c.arc(w * 0.12, h / 2, h * 0.13, 0, Math.PI * 2);
    c.fill();
    text(c, t, w * 0.56, h / 2 + 2, w * 0.72, h * 0.4, 'Archivo Black', { fill: b });
  } });
add({ id: 'rec-frame', cat: 'redes', name: 'Marco REC', text: 'REC', colors: ['#ffffff', '#e11d2a'], fonts: ['VT323'], outline: false, full: true, w: 1280, h: 720,
  draw: (c, w, h, t, [a, b]) => {
    c.strokeStyle = a;
    c.lineWidth = 8;
    const m = 50;
    const L = 90;
    for (const [x, y, dx, dy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) {
      c.beginPath();
      c.moveTo(x, y + dy * L);
      c.lineTo(x, y);
      c.lineTo(x + dx * L, y);
      c.stroke();
    }
    c.fillStyle = b;
    c.beginPath();
    c.arc(m + 70, m + 70, 16, 0, Math.PI * 2);
    c.fill();
    text(c, t, m + 150, m + 72, 160, 70, 'VT323', { fill: a });
    // battery
    c.strokeRect(w - m - 150, m + 50, 90, 40);
    c.fillStyle = a;
    c.fillRect(w - m - 142, m + 58, 60, 24);
    c.fillRect(w - m - 58, m + 60, 8, 20);
  } });
add({ id: 'new-video', cat: 'redes', name: 'Nuevo vídeo', text: 'NUEVO VÍDEO', colors: ['#ffd400', '#111111'], fonts: ['Anton'], w: 640, h: 240,
  draw: (c, w, h, t, [a, b]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.05);
    c.fillStyle = b;
    c.fillRect(-w * 0.44 + 10, -h * 0.3 + 10, w * 0.88, h * 0.6);
    c.fillStyle = a;
    c.fillRect(-w * 0.44, -h * 0.3, w * 0.88, h * 0.6);
    path(c, [[-w * 0.36, -h * 0.13], [-w * 0.36, h * 0.13], [-w * 0.27, 0]]);
    c.fillStyle = b;
    c.fill();
    text(c, t, w * 0.05, 4, w * 0.64, h * 0.42, 'Anton', { fill: b });
    c.restore();
  } });
add({ id: 'play-button', cat: 'redes', name: 'Botón de play', colors: ['#e11d2a', '#ffffff'], w: 560, h: 400,
  draw: (c, w, h, _t, [a, b]) => {
    rr(c, w * 0.06, h * 0.1, w * 0.88, h * 0.8, h * 0.2);
    c.fillStyle = a;
    c.fill();
    path(c, [[w * 0.42, h * 0.32], [w * 0.42, h * 0.68], [w * 0.64, h * 0.5]]);
    c.fillStyle = b;
    c.fill();
  } });
add({ id: 'comment', cat: 'redes', name: 'Comentario', text: '¡Me encanta!', colors: ['#ffffff', '#1d1d1f', '#9ca3af'], fonts: ['Poppins'], w: 640, h: 240,
  draw: (c, w, h, t, [a, b, g]) => {
    bubble(c, w * 0.04, h * 0.1, w * 0.92, h * 0.62, 30, 0.12);
    c.fillStyle = a;
    c.fill();
    c.fillStyle = g;
    c.beginPath();
    c.arc(w * 0.14, h * 0.41, h * 0.17, 0, Math.PI * 2);
    c.fill();
    text(c, t, w * 0.25, h * 0.41, w * 0.66, h * 0.26, 'Poppins', { fill: b, align: 'left' });
  } });
add({ id: 'counter', cat: 'redes', name: 'Corazones (contador)', text: '1,2 K', colors: ['#ff2d55', '#ffffff'], fonts: ['Archivo Black'], w: 480, h: 200,
  draw: (c, w, h, t, [a, b]) => {
    rr(c, w * 0.02, h * 0.14, w * 0.96, h * 0.72, h * 0.36);
    c.fillStyle = a;
    c.fill();
    heart(c, w * 0.2, h * 0.5, h * 0.24);
    c.fillStyle = b;
    c.fill();
    text(c, t, w * 0.6, h / 2 + 2, w * 0.55, h * 0.42, 'Archivo Black', { fill: b });
  } });
add({ id: 'countdown', cat: 'redes', name: 'Cuenta atrás', text: '3', colors: ['#111111', '#ffffff', '#e11d2a'], fonts: ['Anton'],
  draw: (c, w, h, t, [a, b, r]) => {
    c.fillStyle = a;
    c.beginPath();
    c.arc(w / 2, h / 2, w * 0.44, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = r;
    c.lineWidth = w * 0.05;
    c.beginPath();
    c.arc(w / 2, h / 2, w * 0.38, -Math.PI / 2, Math.PI * 1.1);
    c.stroke();
    text(c, t, w / 2, h / 2 + 6, w * 0.5, h * 0.5, 'Anton', { fill: b });
  } });
add({ id: 'arrow-curve', cat: 'redes', name: 'Flecha curva', colors: ['#ffd400'], outline: false,
  draw: (c, w, h, _t, [a]) => {
    hand(c, [[w * 0.12, h * 0.88], [w * 0.3, h * 0.1], [w * 0.72, h * 0.1], [w * 0.86, h * 0.72]], a, 16);
    arrowHead(c, w * 0.86, h * 0.74, Math.PI / 2 - 0.3, 60, a, 16);
  } });
add({ id: 'arrow-loop', cat: 'redes', name: 'Flecha con bucle', colors: ['#1e3a8a'], outline: false,
  draw: (c, w, h, _t, [a]) => {
    hand(c, [[w * 0.12, h * 0.8], [w * 0.4, h * 0.82], [w * 0.5, h * 0.55], [w * 0.36, h * 0.48], [w * 0.36, h * 0.66], [w * 0.62, h * 0.6], [w * 0.8, h * 0.2]], a, 14);
    arrowHead(c, w * 0.81, h * 0.18, -Math.PI / 2 + 0.3, 50, a, 14);
  } });
add({ id: 'arrow-up', cat: 'redes', name: 'Flecha hacia arriba', colors: ['#ff8a3d'], outline: false,
  draw: (c, w, h, _t, [a]) => {
    hand(c, [[w * 0.32, h * 0.2], [w * 0.4, h * 0.9], [w * 0.54, h * 0.6], [w * 0.62, h * 0.1]], a, 20);
    arrowHead(c, w * 0.62, h * 0.1, -Math.PI / 2 + 0.2, 60, a, 20);
  } });
add({ id: 'arrow-straight', cat: 'redes', name: 'Flecha', colors: ['#ffffff'], outline: false, w: 600, h: 300,
  draw: (c, w, h, _t, [a]) => {
    c.shadowColor = 'rgba(0,0,0,.4)';
    c.shadowBlur = 10;
    hand(c, [[w * 0.06, h * 0.56], [w * 0.5, h * 0.46], [w * 0.9, h * 0.5]], a, 20);
    arrowHead(c, w * 0.92, h * 0.5, 0, 70, a, 20);
  } });
add({ id: 'circle-scribble', cat: 'redes', name: 'Círculo a mano', colors: ['#e11d2a'], outline: false,
  draw: (c, w, h, _t, [a]) => {
    c.strokeStyle = a;
    c.lineWidth = 12;
    c.lineCap = 'round';
    c.beginPath();
    for (let i = 0; i <= 420; i += 4) {
      const t = (i * Math.PI) / 180;
      const r = 1 + 0.06 * Math.sin(t * 1.3) - i / 4200;
      const x = w / 2 + Math.cos(t - 0.6) * w * 0.4 * r;
      const y = h / 2 + Math.sin(t - 0.6) * h * 0.3 * r;
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.stroke();
  } });
add({ id: 'underline', cat: 'redes', name: 'Subrayado', colors: ['#ffd400'], outline: false, w: 640, h: 160,
  draw: (c, w, h, _t, [a]) => {
    hand(c, [[w * 0.04, h * 0.5], [w * 0.5, h * 0.4], [w * 0.96, h * 0.46]], a, 18);
    hand(c, [[w * 0.12, h * 0.72], [w * 0.5, h * 0.62], [w * 0.86, h * 0.68]], a, 12);
  } });
add({ id: 'highlight', cat: 'redes', name: 'Rotulador', colors: ['#ffe14d'], outline: false, w: 640, h: 180,
  draw: (c, w, h, _t, [a]) => {
    c.globalAlpha = 0.55;
    c.fillStyle = a;
    c.beginPath();
    c.moveTo(w * 0.03, h * 0.3);
    c.lineTo(w * 0.97, h * 0.22);
    c.lineTo(w * 0.98, h * 0.74);
    c.lineTo(w * 0.02, h * 0.8);
    c.closePath();
    c.fill();
  } });
add({ id: 'tape', cat: 'redes', name: 'Cinta adhesiva', colors: ['#e8e1cf'], outline: false, w: 560, h: 200,
  draw: (c, w, h, _t, [a]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.08);
    c.globalAlpha = 0.85;
    c.fillStyle = a;
    c.beginPath();
    const x0 = -w * 0.44;
    const x1 = w * 0.44;
    const y0 = -h * 0.26;
    const y1 = h * 0.26;
    c.moveTo(x0, y0);
    c.lineTo(x1, y0);
    for (let i = 0; i <= 8; i++) c.lineTo(x1 + (i % 2 ? -10 : 0), y0 + ((y1 - y0) * i) / 8);
    c.lineTo(x0, y1);
    for (let i = 8; i >= 0; i--) c.lineTo(x0 + (i % 2 ? 10 : 0), y0 + ((y1 - y0) * i) / 8);
    c.fill();
    c.globalAlpha = 0.15;
    c.fillStyle = '#fff';
    c.fillRect(x0, y0, x1 - x0, (y1 - y0) * 0.35);
    c.restore();
  } });
add({ id: 'torn-paper', cat: 'redes', name: 'Papel rasgado', text: '', colors: ['#f06b83', '#ffffff', '#1d1d1f'], fonts: ['Permanent Marker'], outline: false, w: 640, h: 240,
  draw: (c, w, h, t, [a, b, f]) => {
    torn(c, w * 0.02, h * 0.16, w * 0.96, h * 0.68, 7, 16);
    c.fillStyle = b;
    c.fill();
    torn(c, w * 0.04, h * 0.2, w * 0.92, h * 0.56, 13, 12);
    c.fillStyle = a;
    c.fill();
    if (t) text(c, t, w / 2, h / 2, w * 0.8, h * 0.4, 'Permanent Marker', { fill: f });
  } });
add({ id: 'crumpled-paper', cat: 'redes', name: 'Papel arrugado', text: '', colors: ['#e9e4d8', '#1d1d1f'], fonts: ['Caveat'], outline: false, w: 600, h: 320,
  draw: (c, w, h, t, [a, f]) => {
    torn(c, w * 0.04, h * 0.08, w * 0.92, h * 0.84, 21, 8);
    c.fillStyle = a;
    c.fill();
    c.save();
    c.clip();
    reseed(8);
    for (let i = 0; i < 26; i++) {
      c.strokeStyle = `rgba(0,0,0,${0.04 + rnd() * 0.06})`;
      c.lineWidth = 2 + rnd() * 3;
      c.beginPath();
      c.moveTo(rnd() * w, rnd() * h);
      c.lineTo(rnd() * w, rnd() * h);
      c.stroke();
    }
    c.restore();
    if (t) text(c, t, w / 2, h / 2, w * 0.8, h * 0.5, 'Caveat', { fill: f });
  } });
add({ id: 'tv-bars', cat: 'redes', name: 'Carta de ajuste', colors: [], outline: false, w: 640, h: 400,
  draw: (c, w, h) => {
    const bars = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
    bars.forEach((b, i) => {
      c.fillStyle = b;
      c.fillRect((w * i) / 7, 0, w / 7 + 1, h * 0.72);
    });
    ['#0000c0', '#131313', '#c000c0', '#131313', '#00c0c0', '#131313', '#c0c0c0'].forEach((b, i) => {
      c.fillStyle = b;
      c.fillRect((w * i) / 7, h * 0.72, w / 7 + 1, h * 0.08);
    });
    ['#00214c', '#ffffff', '#32006a', '#131313', '#090909', '#131313', '#1d1d1d'].forEach((b, i) => {
      c.fillStyle = b;
      c.fillRect((w * i) / 7, h * 0.8, w / 7 + 1, h * 0.2);
    });
  } });
add({ id: 'speed-lines', cat: 'redes', name: 'Líneas de velocidad', colors: ['#ffffff'], outline: false, full: true, w: 1280, h: 720,
  draw: (c, w, h, _t, [a]) => {
    reseed(31);
    c.fillStyle = a;
    for (let i = 0; i < 150; i++) {
      const ang = rnd() * Math.PI * 2;
      const r0 = 0.32 + rnd() * 0.2;
      const spread = 0.004 + rnd() * 0.01;
      c.globalAlpha = 0.5 + rnd() * 0.5;
      const R = Math.hypot(w, h);
      path(c, [
        [w / 2 + Math.cos(ang) * w * r0, h / 2 + Math.sin(ang) * h * r0],
        [w / 2 + Math.cos(ang - spread) * R, h / 2 + Math.sin(ang - spread) * R],
        [w / 2 + Math.cos(ang + spread) * R, h / 2 + Math.sin(ang + spread) * R],
      ]);
      c.fill();
    }
  } });
add({ id: 'cursor-hand', cat: 'redes', name: 'Cursor (mano)', colors: ['#111111', '#ffffff'], w: 400, h: 400,
  draw: (c, w, h, _t, [a, b]) => pixels(c, PIXEL_HAND, w, h, a, b) });
add({ id: 'cursor-arrow', cat: 'redes', name: 'Cursor (flecha)', colors: ['#111111', '#ffffff'], w: 360, h: 460,
  draw: (c, w, h, _t, [a, b]) => pixels(c, PIXEL_ARROW, w, h, a, b) });
add({ id: 'sparkles', cat: 'redes', name: 'Destellos', colors: ['#ffd400', '#ffffff'], outline: false,
  draw: (c, w, h, _t, [a, b]) => {
    sparkle(c, w * 0.42, h * 0.48, w * 0.26, a);
    sparkle(c, w * 0.74, h * 0.24, w * 0.12, b);
    sparkle(c, w * 0.72, h * 0.74, w * 0.09, a);
    sparkle(c, w * 0.18, h * 0.2, w * 0.07, b);
  } });
add({ id: 'emphasis', cat: 'redes', name: 'Énfasis', colors: ['#111111'], outline: false,
  draw: (c, w, h, _t, [a]) => {
    c.strokeStyle = a;
    c.lineWidth = 16;
    c.lineCap = 'round';
    for (const [x0, y0, x1, y1] of [[0.3, 0.62, 0.12, 0.44], [0.5, 0.52, 0.5, 0.18], [0.7, 0.62, 0.88, 0.44]]) {
      c.beginPath();
      c.moveTo(w * x0, h * y0);
      c.lineTo(w * x1, h * y1);
      c.stroke();
    }
  } });
add({ id: 'loading', cat: 'redes', name: 'Cargando', text: 'Cargando…', colors: ['#111111', '#22c55e', '#ffffff'], fonts: ['VT323'], w: 600, h: 220,
  draw: (c, w, h, t, [a, g, f]) => {
    rr(c, w * 0.04, h * 0.08, w * 0.92, h * 0.84, 18);
    c.fillStyle = a;
    c.fill();
    text(c, t, w / 2, h * 0.32, w * 0.8, h * 0.26, 'VT323', { fill: f });
    c.strokeStyle = f;
    c.lineWidth = 4;
    c.strokeRect(w * 0.1, h * 0.56, w * 0.8, h * 0.22);
    for (let i = 0; i < 9; i++) {
      c.fillStyle = g;
      c.fillRect(w * 0.12 + i * w * 0.054, h * 0.6, w * 0.044, h * 0.14);
    }
  } });

/* ===== Deportes ===== */

add({ id: 'soccer-ball', cat: 'deportes', name: 'Balón de fútbol', colors: ['#1d1d1f'],
  draw: (c, w, h, _t, [a]) => soccerBall(c, w / 2, h / 2, w * 0.44, a) });
add({ id: 'goal', cat: 'deportes', name: '¡GOL!', text: '¡GOL!', colors: ['#ffd400', '#e11d2a', '#1d1d1f'], fonts: ['Luckiest Guy'], w: 600, h: 400,
  draw: (c, w, h, t, [a, b, d]) => {
    burst(c, w / 2, h / 2, w * 0.48, 14, 0.24, 6);
    c.fillStyle = b;
    c.fill();
    text(c, t, w / 2, h / 2 + 10, w * 0.72, h * 0.5, 'Luckiest Guy', { fill: a, stroke: d, strokeW: 8, extrude: { color: d, depth: 8 } });
  } });
add({ id: 'golazo', cat: 'deportes', name: '¡Golazo!', text: '¡GOLAZO!', colors: ['#ffffff', '#16a34a', '#0b3d1e'], fonts: ['Bangers'], w: 680, h: 300,
  draw: (c, w, h, t, [a, b, d]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.transform(1, 0, -0.18, 1, 0, 0);
    c.fillStyle = d;
    c.fillRect(-w * 0.42 + 10, -h * 0.3 + 10, w * 0.84, h * 0.6);
    c.fillStyle = b;
    c.fillRect(-w * 0.42, -h * 0.3, w * 0.84, h * 0.6);
    c.restore();
    text(c, t, w / 2, h / 2 + 4, w * 0.74, h * 0.48, 'Bangers', { fill: a, stroke: d, strokeW: 6 });
  } });
add({ id: 'vs', cat: 'deportes', name: 'VS', text: 'VS', colors: ['#e11d2a', '#2563eb', '#ffffff'], fonts: ['Anton'],
  draw: (c, w, h, t, [a, b, f]) => {
    path(c, [[w * 0.06, h * 0.12], [w * 0.62, h * 0.12], [w * 0.38, h * 0.88], [w * 0.06, h * 0.88]]);
    c.fillStyle = a;
    c.fill();
    path(c, [[w * 0.94, h * 0.12], [w * 0.68, h * 0.12], [w * 0.44, h * 0.88], [w * 0.94, h * 0.88]]);
    c.fillStyle = b;
    c.fill();
    text(c, t, w / 2, h / 2 + 6, w * 0.7, h * 0.6, 'Anton', { fill: f, stroke: '#111', strokeW: 8, shadow: true });
  } });
add({ id: 'scoreboard', cat: 'deportes', name: 'Marcador', text: '2 - 1', colors: ['#111827', '#facc15', '#ffffff'], fonts: ['Teko'], w: 600, h: 260,
  draw: (c, w, h, t, [a, y, f]) => {
    rr(c, w * 0.04, h * 0.1, w * 0.92, h * 0.8, 20);
    c.fillStyle = a;
    c.fill();
    rr(c, w * 0.22, h * 0.22, w * 0.56, h * 0.56, 12);
    c.fillStyle = shade(a, 0.12);
    c.fill();
    text(c, t, w / 2, h / 2 + 6, w * 0.5, h * 0.5, 'Teko', { fill: y, glow: shade(y, -0.2) });
    for (const x of [0.12, 0.88]) {
      c.fillStyle = f;
      c.beginPath();
      c.arc(w * x, h / 2, h * 0.1, 0, Math.PI * 2);
      c.fill();
    }
  } });
add({ id: 'trophy', cat: 'deportes', name: 'Trofeo', colors: ['#e7b416', '#8a6a00'],
  draw: (c, w, h, _t, [a, b]) => {
    const g = lin(c, w * 0.2, 0, w * 0.8, 0, [shade(a, -0.2), shade(a, 0.45), a, shade(a, -0.25)]);
    c.strokeStyle = a;
    c.lineWidth = w * 0.05;
    for (const s of [-1, 1]) {
      c.beginPath();
      c.arc(w / 2 + s * w * 0.27, h * 0.3, w * 0.1, s > 0 ? -Math.PI / 2 : Math.PI / 2, s > 0 ? Math.PI / 2 : -Math.PI / 2, s < 0);
      c.stroke();
    }
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(w * 0.26, h * 0.14);
    c.lineTo(w * 0.74, h * 0.14);
    c.quadraticCurveTo(w * 0.74, h * 0.56, w / 2, h * 0.6);
    c.quadraticCurveTo(w * 0.26, h * 0.56, w * 0.26, h * 0.14);
    c.fill();
    c.fillRect(w * 0.46, h * 0.58, w * 0.08, h * 0.14);
    c.fillStyle = b;
    rr(c, w * 0.3, h * 0.72, w * 0.4, h * 0.14, 8);
    c.fill();
    starPath(c, w / 2, h * 0.32, w * 0.08, w * 0.035, 5);
    c.fillStyle = '#fff6';
    c.fill();
  } });
add({ id: 'medal', cat: 'deportes', name: 'Medalla', text: '1', colors: ['#e7b416', '#2563eb', '#e11d2a'], fonts: ['Archivo Black'],
  draw: (c, w, h, t, [a, b, r]) => {
    c.fillStyle = b;
    path(c, [[w * 0.3, 0], [w * 0.46, 0], [w * 0.56, h * 0.46], [w * 0.42, h * 0.46]]);
    c.fill();
    c.fillStyle = r;
    path(c, [[w * 0.7, 0], [w * 0.54, 0], [w * 0.44, h * 0.46], [w * 0.58, h * 0.46]]);
    c.fill();
    c.fillStyle = lin(c, w * 0.3, h * 0.4, w * 0.7, h * 0.9, [shade(a, 0.4), a, shade(a, -0.3)]);
    c.beginPath();
    c.arc(w / 2, h * 0.66, w * 0.26, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = shade(a, -0.3);
    c.lineWidth = 5;
    c.beginPath();
    c.arc(w / 2, h * 0.66, w * 0.2, 0, Math.PI * 2);
    c.stroke();
    text(c, t, w / 2, h * 0.67, w * 0.24, w * 0.24, 'Archivo Black', { fill: shade(a, -0.45) });
  } });
add({ id: 'yellow-card', cat: 'deportes', name: 'Tarjeta amarilla', colors: ['#facc15'], w: 400, h: 520,
  draw: (c, w, h, _t, [a]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(0.12);
    rr(c, -w * 0.3, -h * 0.4, w * 0.6, h * 0.8, 16);
    c.fillStyle = a;
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.25)';
    rr(c, -w * 0.3, -h * 0.4, w * 0.6, h * 0.25, 16);
    c.fill();
    c.restore();
  } });
add({ id: 'red-card', cat: 'deportes', name: 'Tarjeta roja', colors: ['#dc2626'], w: 400, h: 520,
  draw: (c, w, h, _t, [a]) => {
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-0.12);
    rr(c, -w * 0.3, -h * 0.4, w * 0.6, h * 0.8, 16);
    c.fillStyle = a;
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.2)';
    rr(c, -w * 0.3, -h * 0.4, w * 0.6, h * 0.25, 16);
    c.fill();
    c.restore();
  } });
add({ id: 'whistle', cat: 'deportes', name: 'Silbato', colors: ['#9ca3af', '#e11d2a'], w: 560, h: 400,
  draw: (c, w, h, _t, [a, r]) => {
    c.strokeStyle = r;
    c.lineWidth = 10;
    c.beginPath();
    c.moveTo(w * 0.28, h * 0.46);
    c.bezierCurveTo(w * 0.1, h * 0.1, w * 0.04, h * 0.6, w * 0.16, h * 0.86);
    c.stroke();
    c.fillStyle = lin(c, 0, h * 0.3, 0, h * 0.8, [shade(a, 0.5), a, shade(a, -0.3)]);
    c.beginPath();
    c.arc(w * 0.4, h * 0.58, h * 0.24, 0, Math.PI * 2);
    c.fill();
    rr(c, w * 0.4, h * 0.34, w * 0.5, h * 0.18, 10);
    c.fill();
    c.fillStyle = shade(a, -0.4);
    c.beginPath();
    c.arc(w * 0.4, h * 0.58, h * 0.08, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#111';
    c.lineWidth = 6;
    c.lineCap = 'round';
    for (const [x0, y0, x1, y1] of [[0.94, 0.3, 0.99, 0.2], [0.95, 0.44, 1, 0.44]]) {
      c.beginPath();
      c.moveTo(w * x0, h * y0);
      c.lineTo(w * x1 - 6, h * y1);
      c.stroke();
    }
  } });
add({ id: 'basketball', cat: 'deportes', name: 'Balón de baloncesto', colors: ['#f97316', '#3a1d08'],
  draw: (c, w, h, _t, [a, b]) => {
    const r = w * 0.44;
    c.fillStyle = lin(c, 0, 0, w, h, [shade(a, 0.2), a, shade(a, -0.2)]);
    c.beginPath();
    c.arc(w / 2, h / 2, r, 0, Math.PI * 2);
    c.fill();
    c.save();
    c.clip();
    c.strokeStyle = b;
    c.lineWidth = w * 0.022;
    c.beginPath();
    c.moveTo(w / 2 - r, h / 2);
    c.lineTo(w / 2 + r, h / 2);
    c.moveTo(w / 2, h / 2 - r);
    c.lineTo(w / 2, h / 2 + r);
    c.stroke();
    for (const s of [-1, 1]) {
      c.beginPath();
      c.ellipse(w / 2 + s * r * 1.05, h / 2, r * 0.6, r * 1.1, 0, 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();
  } });
add({ id: 'tennis-ball', cat: 'deportes', name: 'Pelota de tenis', colors: ['#d4e157', '#ffffff'],
  draw: (c, w, h, _t, [a, b]) => {
    const r = w * 0.42;
    c.fillStyle = a;
    c.beginPath();
    c.arc(w / 2, h / 2, r, 0, Math.PI * 2);
    c.fill();
    c.save();
    c.clip();
    c.strokeStyle = b;
    c.lineWidth = w * 0.035;
    for (const s of [-1, 1]) {
      c.beginPath();
      c.arc(w / 2 + s * r * 1.25, h / 2, r * 0.9, 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();
  } });
add({ id: 'stopwatch', cat: 'deportes', name: 'Cronómetro', text: "90'", colors: ['#1d1d1f', '#ffffff', '#e11d2a'], fonts: ['Teko'],
  draw: (c, w, h, t, [a, b, r]) => {
    c.fillStyle = a;
    rr(c, w * 0.44, h * 0.06, w * 0.12, h * 0.1, 6);
    c.fill();
    c.beginPath();
    c.arc(w / 2, h * 0.56, w * 0.4, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = b;
    c.beginPath();
    c.arc(w / 2, h * 0.56, w * 0.33, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = r;
    c.lineWidth = w * 0.03;
    c.beginPath();
    c.arc(w / 2, h * 0.56, w * 0.29, -Math.PI / 2, Math.PI * 0.9);
    c.stroke();
    text(c, t, w / 2, h * 0.6, w * 0.42, h * 0.36, 'Teko', { fill: a });
  } });
add({ id: 'mvp', cat: 'deportes', name: 'MVP', text: 'MVP', colors: ['#7c3aed', '#facc15', '#ffffff'], fonts: ['Anton'],
  draw: (c, w, h, t, [a, y, f]) => {
    starPath(c, w / 2, h / 2, w * 0.48, w * 0.3, 5);
    c.fillStyle = y;
    c.fill();
    c.fillStyle = a;
    c.beginPath();
    c.arc(w / 2, h * 0.52, w * 0.22, 0, Math.PI * 2);
    c.fill();
    text(c, t, w / 2, h * 0.53, w * 0.34, h * 0.22, 'Anton', { fill: f });
  } });
add({ id: 'final', cat: 'deportes', name: 'Final', text: 'FINAL', colors: ['#111111', '#d4a017'], fonts: ['Cinzel'], w: 600, h: 260,
  draw: (c, w, h, t, [a, b]) => {
    ribbon(c, w * 0.14, h * 0.2, w * 0.72, h * 0.5, shade(b, -0.35), a);
    c.strokeStyle = b;
    c.lineWidth = 4;
    c.strokeRect(w * 0.16, h * 0.24, w * 0.68, h * 0.42);
    text(c, t, w / 2, h * 0.45, w * 0.6, h * 0.34, 'Cinzel', { fill: b });
  } });
add({ id: 'podium', cat: 'deportes', name: 'Podio', colors: ['#e7b416', '#c0c0c0', '#cd7f32', '#ffffff'], fonts: ['Archivo Black'], w: 600, h: 420,
  draw: (c, w, h, _t, [g, s, br, f]) => {
    const steps: [number, number, string, string][] = [[0.36, 0.38, g, '1'], [0.04, 0.52, s, '2'], [0.68, 0.62, br, '3']];
    for (const [x, y, col, n] of steps) {
      c.fillStyle = col;
      c.fillRect(w * x, h * y, w * 0.28, h * (0.94 - y));
      text(c, n, w * (x + 0.14), h * ((y + 0.94) / 2), w * 0.2, h * 0.2, 'Archivo Black', { fill: f });
    }
  } });

/* ===== Memes y frases ===== */

const caption = (id: string, name: string, t: string, family: string, colors: string[], style: 'impact' | 'bubble' | 'card' | 'glitch' | 'pov' | 'sticker') =>
  add({ id, cat: 'memes', name, text: t, colors, fonts: [family], outline: style === 'sticker' || style === 'bubble', w: 640, h: style === 'card' ? 360 : 260,
    draw: (c, w, h, tx, col) => {
      if (style === 'impact') text(c, tx, w / 2, h / 2, w * 0.94, h * 0.8, family, { fill: col[0], stroke: col[1], strokeW: 9 });
      else if (style === 'bubble') {
        bubble(c, w * 0.04, h * 0.06, w * 0.92, h * 0.66, 50, 0.25);
        c.fillStyle = col[0];
        c.fill();
        c.strokeStyle = col[1];
        c.lineWidth = 6;
        c.stroke();
        text(c, tx, w / 2, h * 0.39, w * 0.8, h * 0.44, family, { fill: col[1] });
      } else if (style === 'card') {
        c.fillStyle = col[0];
        c.fillRect(0, 0, w, h);
        c.strokeStyle = col[1];
        c.lineWidth = 10;
        c.strokeRect(18, 18, w - 36, h - 36);
        text(c, tx, w / 2, h / 2, w * 0.82, h * 0.6, family, { fill: col[1], stroke: col[2], strokeW: 5, lh: 1.05 });
      } else if (style === 'glitch') {
        c.globalCompositeOperation = 'lighter';
        text(c, tx, w / 2 - 6, h / 2, w * 0.9, h * 0.7, family, { fill: '#ff0040' });
        text(c, tx, w / 2 + 6, h / 2 + 2, w * 0.9, h * 0.7, family, { fill: '#00e5ff' });
        c.globalCompositeOperation = 'source-over';
        text(c, tx, w / 2, h / 2, w * 0.9, h * 0.7, family, { fill: col[0] });
      } else if (style === 'pov') {
        rr(c, w * 0.04, h * 0.18, w * 0.92, h * 0.64, 14);
        c.fillStyle = col[0];
        c.fill();
        text(c, tx, w / 2, h / 2, w * 0.84, h * 0.4, family, { fill: col[1] });
      } else text(c, tx, w / 2, h / 2, w * 0.9, h * 0.76, family, { fill: col[0], extrude: { color: col[1], depth: 7 } });
    } });
caption('m-bruh', 'BRUH', 'BRUH', 'Anton', ['#ffffff', '#000000'], 'impact');
caption('m-nope', '¿EN SERIO?', '¿EN SERIO?', 'Anton', ['#ffffff', '#000000'], 'impact');
caption('m-pov', 'POV', 'POV: tú editando a las 3 AM', 'Poppins', ['#111111', '#ffffff'], 'pov');
caption('m-plot', 'Plot twist', 'PLOT TWIST', 'Bangers', ['#ffd400', '#e11d2a'], 'sticker');
caption('m-mood', 'Mood', 'MOOD', 'Rubik Mono One', ['#ff4fd8', '#5b21b6'], 'sticker');
caption('m-ok', 'Ok…', 'Ok…', 'Comic Neue', ['#ffffff', '#111111'], 'bubble');
caption('m-wait', '¿Qué?', '¿¡QUÉ!?', 'Bangers', ['#ffffff', '#111111'], 'bubble');
caption('m-later', 'Horas después', '3 horas después…', 'Pacifico', ['#7ec8e3', '#fde047', '#7c2d12'], 'card');
caption('m-meanwhile', 'Mientras tanto', 'Mientras tanto…', 'Pacifico', ['#a78bfa', '#ffffff', '#4c1d95'], 'card');
caption('m-fail', 'Epic fail', 'EPIC FAIL', 'Black Ops One', ['#ffffff'], 'glitch');
caption('m-lol', 'LOL', 'LOL', 'Luckiest Guy', ['#22c55e', '#14532d'], 'sticker');
caption('m-noway', 'No way', 'NO WAY', 'Bungee', ['#38bdf8', '#0c4a6e'], 'sticker');
caption('m-404', 'Error 404', 'ERROR 404', 'VT323', ['#ffffff'], 'glitch');
caption('m-end', 'Fin', 'Fin.', 'Playfair Display', ['#111111', '#ffffff', '#111111'], 'card');
add({ id: 'm-continued', cat: 'memes', name: 'Continuará', text: 'CONTINUARÁ', colors: ['#d9c9a3', '#3b2f1e'], fonts: ['Bebas Neue'], w: 640, h: 200, outline: false,
  draw: (c, w, h, t, [a, b]) => {
    path(c, [[w * 0.02, h * 0.24], [w * 0.8, h * 0.24], [w * 0.98, h * 0.5], [w * 0.8, h * 0.76], [w * 0.02, h * 0.76]]);
    c.fillStyle = a;
    c.fill();
    c.strokeStyle = b;
    c.lineWidth = 5;
    c.stroke();
    text(c, t, w * 0.44, h / 2 + 2, w * 0.7, h * 0.4, 'Bebas Neue', { fill: b });
  } });

/* ---------- Formas: plain shapes (one colour + optional outline), like the "Forma" tab of photo apps ---------- */
const shape = (id: string, name: string, w: number, h: number, outline: boolean, fn: (c: Ctx, w: number, h: number) => void) =>
  add({ id: `f-${id}`, cat: 'formas', name, colors: ['#ffffff', '#111111'], w, h, outline: false,
    draw: (c, W, H, _t, [fill, line]) => {
      fn(c, W, H);
      c.fillStyle = fill;
      c.fill();
      if (outline) {
        c.lineWidth = Math.max(W, H) * 0.02;
        c.strokeStyle = line;
        c.lineJoin = 'round';
        c.stroke();
      }
    } });
const P = (pts: [number, number][]) => (c: Ctx, w: number, h: number) => path(c, pts.map(([x, y]) => [x * w, y * h]));
shape('bubble', 'Bocadillo', 512, 400, true, (c, w, h) => {
  c.beginPath();
  c.roundRect(w * 0.04, h * 0.04, w * 0.92, h * 0.68, w * 0.06);
  c.moveTo(w * 0.22, h * 0.7);
  c.lineTo(w * 0.16, h * 0.96);
  c.lineTo(w * 0.42, h * 0.7);
});
shape('thought', 'Pensamiento', 512, 420, true, (c, w, h) => {
  c.beginPath();
  c.ellipse(w * 0.5, h * 0.38, w * 0.46, h * 0.34, 0, 0, Math.PI * 2);
  c.moveTo(w * 0.27, h * 0.82);
  c.arc(w * 0.22, h * 0.82, w * 0.05, 0, Math.PI * 2);
  c.moveTo(w * 0.15, h * 0.95);
  c.arc(w * 0.12, h * 0.95, w * 0.03, 0, Math.PI * 2);
});
shape('tag', 'Etiqueta', 512, 260, true, P([[0.03, 0.1], [0.75, 0.1], [0.97, 0.5], [0.75, 0.9], [0.03, 0.9]]));
shape('arrow-r', 'Flecha derecha', 512, 300, true, P([[0.03, 0.33], [0.6, 0.33], [0.6, 0.06], [0.97, 0.5], [0.6, 0.94], [0.6, 0.67], [0.03, 0.67]]));
shape('arrow-l', 'Flecha izquierda', 512, 300, true, P([[0.97, 0.33], [0.4, 0.33], [0.4, 0.06], [0.03, 0.5], [0.4, 0.94], [0.4, 0.67], [0.97, 0.67]]));
shape('arrow-up', 'Flecha arriba', 300, 512, true, P([[0.33, 0.97], [0.33, 0.4], [0.06, 0.4], [0.5, 0.03], [0.94, 0.4], [0.67, 0.4], [0.67, 0.97]]));
shape('arrow-both', 'Flecha doble', 512, 280, true, P([[0.03, 0.5], [0.26, 0.06], [0.26, 0.32], [0.74, 0.32], [0.74, 0.06], [0.97, 0.5], [0.74, 0.94], [0.74, 0.68], [0.26, 0.68], [0.26, 0.94]]));
shape('star', 'Estrella', 512, 512, true, (c, w) => starPath(c, w / 2, w * 0.53, w * 0.47, w * 0.19, 5));
shape('star4', 'Destello', 512, 512, false, (c, w) => starPath(c, w / 2, w / 2, w * 0.48, w * 0.12, 4));
shape('hexagon', 'Hexágono', 512, 512, true, (c, w) => starPath(c, w / 2, w / 2, w * 0.47, w * 0.47, 3, 0));
shape('pentagon', 'Pentágono', 512, 512, true, (c, w) => {
  const pts: [number, number][] = [];
  for (let i = 0; i < 5; i++) pts.push([w / 2 + Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / 5) * w * 0.47, w * 0.53 + Math.sin(-Math.PI / 2 + (i * 2 * Math.PI) / 5) * w * 0.47]);
  path(c, pts);
});
shape('circle', 'Círculo', 512, 512, true, (c, w) => {
  c.beginPath();
  c.arc(w / 2, w / 2, w * 0.46, 0, Math.PI * 2);
});
shape('square', 'Cuadrado', 512, 512, true, (c, w) => {
  c.beginPath();
  c.roundRect(w * 0.05, w * 0.05, w * 0.9, w * 0.9, w * 0.06);
});
shape('heart', 'Corazón', 512, 480, true, (c, w, h) => {
  c.beginPath();
  c.moveTo(w / 2, h * 0.95);
  c.bezierCurveTo(w * -0.15, h * 0.5, w * 0.12, h * -0.12, w / 2, h * 0.24);
  c.bezierCurveTo(w * 0.88, h * -0.12, w * 1.15, h * 0.5, w / 2, h * 0.95);
});
shape('banner', 'Cinta', 640, 220, true, P([[0.02, 0.15], [0.98, 0.15], [0.9, 0.5], [0.98, 0.85], [0.02, 0.85], [0.1, 0.5]]));
shape('burst', 'Explosión', 512, 512, true, (c, w) => starPath(c, w / 2, w / 2, w * 0.48, w * 0.33, 14));

export const DESIGNS: Design[] = D;
const byId = new Map(D.map((d) => [d.id, d]));
export const designById = (id: string) => byId.get(id);

/** Loads the fonts a design uses. */
export async function designReady(d: Design) {
  await Promise.all((d.fonts ?? []).map((f) => loadFont(f, true)));
}

/** Draws a design; `scale` < 1 for the panel's tiles. White sticker border + soft shadow unless `outline: false`. */
export function renderDesign(p: DesignParams, scale = 1): HTMLCanvasElement {
  const d = byId.get(p.id)!;
  const w = d.w ?? 512;
  const h = d.h ?? 512;
  const pad = 24;
  const art = document.createElement('canvas');
  art.width = Math.round((w + pad * 2) * scale);
  art.height = Math.round((h + pad * 2) * scale);
  const c = art.getContext('2d')!;
  c.scale(scale, scale);
  c.translate(pad, pad);
  const colors = d.colors.map((x, i) => p.colors[i] ?? x);
  c.save();
  d.draw(c, w, h, p.text ?? d.text ?? '', colors);
  c.restore();
  if (d.outline === false) return art;
  return stickerOutline(art, '#ffffff', 10 * scale);
}

/** A sticker border: the picture's shape grown by `r` pixels in `color`, with a soft shadow under it. */
export function stickerOutline(art: HTMLCanvasElement, color: string, r: number): HTMLCanvasElement {
  const pad = Math.ceil(r * 2);
  const out = document.createElement('canvas');
  out.width = art.width + pad * 2;
  out.height = art.height + pad * 2;
  const o = out.getContext('2d')!;
  const sil = document.createElement('canvas');
  sil.width = out.width;
  sil.height = out.height;
  const s = sil.getContext('2d')!;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    s.drawImage(art, pad + Math.cos(a) * r, pad + Math.sin(a) * r);
  }
  s.drawImage(art, pad, pad);
  s.globalCompositeOperation = 'source-in';
  s.fillStyle = color;
  s.fillRect(0, 0, sil.width, sil.height);
  o.save();
  o.shadowColor = 'rgba(0,0,0,.28)';
  o.shadowBlur = r * 1.2;
  o.shadowOffsetY = r * 0.4;
  o.drawImage(sil, 0, 0);
  o.restore();
  o.drawImage(art, pad, pad);
  return out;
}
