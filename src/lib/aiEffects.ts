import type { ClipAiFx } from '../types';
import { newCanvas } from './canvas';
import { drawFaceFx, faceScene } from './faceFx';
import { drawMoreFx, MORE_FX, MORE_GROUPS, type MoreGroup } from './aiEffectsMore';

/**
 * "Efectos IA": effects that know where the PERSON is (like the "AI effects" of phone editors), made only with the
 * free, on-device person segmenter that "Quitar fondo" already uses (MediaPipe selfie model, ai/segmenter.ts).
 * Everything here is canvas 2D: an outline, clones, sparkles or a new background drawn around the cut-out person.
 * No generative model, no GPU needed, the same code for the preview, the export and the gallery tiles.
 *
 * Input: the frame (`src`) and the person alone on transparent (`cut`), both w × h. Output: a composed canvas.
 * Effect layers are drawn on a smaller canvas (≤ LAYER px) and stretched (outlines / glows don't need the detail);
 * the person on top is always drawn at full resolution.
 */

type AiFxGroup = 'Cara' | 'Adornos' | 'Contorno' | 'Clones' | 'Brillos' | 'Fondo' | MoreGroup;
interface AiFxDef {
  id: string;
  name: string;
  group: AiFxGroup;
  intensity: number;
  /** default colour (the panel shows a colour row when set) */
  color?: string;
  /** moves by itself over time (videos) */
  animated?: boolean;
}

export const AI_FX: AiFxDef[] = [
  // «Cara»: they follow the faces (lib/faceFx.ts), not the person's outline
  { id: 'bighead', name: 'Cabeza grande', group: 'Cara', intensity: 60 },
  { id: 'bigeyes', name: 'Ojos grandes', group: 'Cara', intensity: 60 },
  { id: 'bigmouth', name: 'Boca grande', group: 'Cara', intensity: 60 },
  { id: 'tinyface', name: 'Cara mini', group: 'Cara', intensity: 60 },
  { id: 'stretch', name: 'Cara estirada', group: 'Cara', intensity: 60 },
  { id: 'squash', name: 'Cara aplastada', group: 'Cara', intensity: 60 },
  { id: 'wavy', name: 'Cara ondulada', group: 'Cara', intensity: 55, animated: true },
  { id: 'eyeglow', name: 'Ojos que brillan', group: 'Cara', intensity: 55, color: '#3dffb4', animated: true },
  { id: 'laser', name: 'Láser en los ojos', group: 'Cara', intensity: 55, color: '#ff2a3d', animated: true },
  { id: 'lightning', name: 'Rayos', group: 'Cara', intensity: 55, color: '#7bdcff', animated: true },
  { id: 'eyeglitch', name: 'Ojos glitch', group: 'Cara', intensity: 60, animated: true },
  { id: 'hearteyes', name: 'Ojos de corazón', group: 'Cara', intensity: 55, color: '#ff4f7b', animated: true },
  { id: 'spiral', name: 'Ojos hipnóticos', group: 'Cara', intensity: 55, animated: true },
  { id: 'pixel', name: 'Cara pixelada', group: 'Cara', intensity: 55 },
  { id: 'blurface', name: 'Cara borrosa', group: 'Cara', intensity: 60 },
  { id: 'invert', name: 'Cara invertida', group: 'Cara', intensity: 100 },
  { id: 'alien', name: 'Alien', group: 'Cara', intensity: 70, color: '#3dff6a' },
  { id: 'thermal', name: 'Térmica', group: 'Cara', intensity: 75 },
  { id: 'multiface', name: 'Multicara', group: 'Cara', intensity: 50, animated: true },
  { id: 'horns', name: 'Cuernos', group: 'Adornos', intensity: 50 },
  { id: 'halo', name: 'Aureola', group: 'Adornos', intensity: 50, color: '#ffd23f', animated: true },
  { id: 'facehearts', name: 'Corazones', group: 'Adornos', intensity: 50, color: '#ff4f7b', animated: true },
  { id: 'dizzy', name: 'Mareado', group: 'Adornos', intensity: 50, animated: true },
  { id: 'angry', name: 'Enfadado', group: 'Adornos', intensity: 55, animated: true },
  { id: 'confused', name: 'Confuso', group: 'Adornos', intensity: 50, animated: true },
  { id: 'tears', name: 'Lágrimas', group: 'Adornos', intensity: 55, animated: true },
  { id: 'laugh', name: 'Risa', group: 'Adornos', intensity: 50, animated: true },
  { id: 'flowers', name: 'Flores', group: 'Adornos', intensity: 50, animated: true },
  { id: 'music', name: 'Música', group: 'Adornos', intensity: 50, animated: true },
  // Contorno
  { id: 'line', name: 'Línea', group: 'Contorno', intensity: 45, color: '#ffffff' },
  { id: 'double', name: 'Doble línea', group: 'Contorno', intensity: 45, color: '#ff4fa3' },
  { id: 'neon', name: 'Neón', group: 'Contorno', intensity: 55, color: '#ff3df2', animated: true },
  { id: 'dazzle', name: 'Deslumbrante', group: 'Contorno', intensity: 50 },
  { id: 'rainbow', name: 'Arcoíris', group: 'Contorno', intensity: 50, animated: true },
  { id: 'sticker', name: 'Pegatina', group: 'Contorno', intensity: 55, color: '#ffffff' },
  { id: 'glow', name: 'Halo', group: 'Contorno', intensity: 60, color: '#ffe27a' },
  { id: 'dots', name: 'Puntos', group: 'Contorno', intensity: 50, color: '#ffffff' },
  { id: 'fire', name: 'Fuego', group: 'Contorno', intensity: 60, animated: true },
  // Clones
  { id: 'echo', name: 'Eco', group: 'Clones', intensity: 55 },
  { id: 'popclones', name: 'Clones de color', group: 'Clones', intensity: 55 },
  { id: 'zoomecho', name: 'Eco de zoom', group: 'Clones', intensity: 50 },
  { id: 'fan', name: 'Abanico', group: 'Clones', intensity: 50 },
  { id: 'longshadow', name: 'Sombra larga', group: 'Clones', intensity: 50, color: '#1b1b2f' },
  { id: 'glitch', name: 'Falla RGB', group: 'Clones', intensity: 50, animated: true },
  { id: 'ghost', name: 'Fantasma', group: 'Clones', intensity: 55, animated: true },
  { id: 'twins', name: 'Gemelos', group: 'Clones', intensity: 60 },
  // Brillos y adornos
  { id: 'sparkle', name: 'Destellos', group: 'Brillos', intensity: 55, color: '#fff6c2', animated: true },
  { id: 'hearts', name: 'Corazones', group: 'Brillos', intensity: 55, color: '#ff4f7b', animated: true },
  { id: 'stars', name: 'Estrellas', group: 'Brillos', intensity: 55, color: '#ffd23f', animated: true },
  { id: 'bubbles', name: 'Burbujas', group: 'Brillos', intensity: 50, color: '#bfefff', animated: true },
  { id: 'confetti', name: 'Confeti', group: 'Brillos', intensity: 55, animated: true },
  { id: 'rays', name: 'Cómic', group: 'Brillos', intensity: 55, color: '#ffffff' },
  { id: 'doodle', name: 'Garabatos', group: 'Brillos', intensity: 55, color: '#ffffff', animated: true },
  // Fondo
  { id: 'bgblur', name: 'Desenfoque', group: 'Fondo', intensity: 60 },
  { id: 'bgbw', name: 'Color selectivo', group: 'Fondo', intensity: 100 },
  { id: 'bgdark', name: 'Foco', group: 'Fondo', intensity: 65 },
  { id: 'bgcolor', name: 'Color', group: 'Fondo', intensity: 100, color: '#ffd84d' },
  { id: 'bggrad', name: 'Degradado', group: 'Fondo', intensity: 100, color: '#7b5cff' },
  { id: 'bgduo', name: 'Duotono', group: 'Fondo', intensity: 80, color: '#00c2ff' },
  { id: 'bgmosaic', name: 'Mosaico', group: 'Fondo', intensity: 55 },
  { id: 'bgpop', name: 'Pop art', group: 'Fondo', intensity: 100, color: '#ff4f7b' },
  ...MORE_FX,
];
export const AI_FX_GROUPS: [AiFxGroup, string][] = [
  ['Cara', 'Cara'],
  ['Adornos', 'Adornos de cara'],
  ['Contorno', 'Contorno'],
  ['Clones', 'Clones'],
  ['Brillos', 'Brillos y adornos'],
  ['Fondo', 'Fondo'],
  ['Retrato', 'Fondo retrato'],
  ['Movimiento', 'Movimiento'],
  ['Luz', 'Luz y sombra'],
  ['Arte', 'Arte en la persona'],
];
export const aiFxDef = (id: string | undefined) => AI_FX.find((d) => d.id === id);
/** a face effect (follows the faces, lib/faceFx.ts) rather than one drawn around the person */
export const isFaceFx = (id: string | undefined) => {
  const g = aiFxDef(id)?.group;
  return g === 'Cara' || g === 'Adornos';
};
/** colour choices of the panel */
export const AI_FX_COLORS = ['#ffffff', '#ffe27a', '#ffd23f', '#ff8a3d', '#ff4f7b', '#ff3df2', '#7b5cff', '#00c2ff', '#3dffb4', '#1b1b2f'];

const LAYER = 960;

type C2D = CanvasRenderingContext2D;
function size(c: HTMLCanvasElement, w: number, h: number) {
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  } else c.getContext('2d')!.clearRect(0, 0, w, h);
  return c.getContext('2d')!;
}
// reused canvases (drawing is synchronous: one effect at a time), made on first use
let out: HTMLCanvasElement;
let small: HTMLCanvasElement; // the person, small
let sil: HTMLCanvasElement; // its silhouette in one colour
let layer: HTMLCanvasElement; // effect layer, small
let tmp: HTMLCanvasElement;
let edgeC: HTMLCanvasElement;
function canvases() {
  if (out) return;
  [out, small, sil, layer, tmp, edgeC] = [newCanvas(), newCanvas(), newCanvas(), newCanvas(), newCanvas(), newCanvas()];
}

const rnd = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const hex = (c: string) => {
  const n = parseInt(c.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

/** silhouette of the (small) person filled with one colour */
function silhouette(color: string) {
  const x = size(sil, small.width, small.height);
  x.drawImage(small, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color;
  x.fillRect(0, 0, sil.width, sil.height);
  x.globalCompositeOperation = 'source-over';
  return sil;
}
/** grows a shape by drawing it at offsets all around (a cheap dilation) */
function dilate(ctx: C2D, src: CanvasImageSource, r: number, dx = 0, dy = 0) {
  const n = r < 3 ? 8 : r < 8 ? 12 : 16;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    ctx.drawImage(src, dx + Math.cos(a) * r, dy + Math.sin(a) * r);
    if (r > 4) ctx.drawImage(src, dx + Math.cos(a) * r * 0.5, dy + Math.sin(a) * r * 0.5);
  }
  ctx.drawImage(src, dx, dy);
}
/** soft blur that works everywhere (shrink, then stretch back with smoothing) */
function softBlur(ctx: C2D, src: CanvasImageSource, w: number, h: number, k: number) {
  const f = Math.max(2, k);
  const sw = Math.max(1, Math.round(w / f));
  const sh = Math.max(1, Math.round(h / f));
  const t = size(tmp, sw, sh);
  t.imageSmoothingEnabled = true;
  t.imageSmoothingQuality = 'high';
  t.drawImage(src, 0, 0, sw, sh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tmp, 0, 0, w, h);
}

interface Edge {
  x: number;
  y: number;
  nx: number;
  ny: number;
}
/** points on the person's outline (0…1 coordinates) with the outward direction; stable for a still picture */
function edges(spacing: number): { pts: Edge[]; cx: number; cy: number; top: number; bottom: number } {
  const ew = 120;
  const eh = Math.max(1, Math.round((ew * small.height) / small.width));
  const x = size(edgeC, ew, eh);
  x.drawImage(small, 0, 0, ew, eh);
  const a = x.getImageData(0, 0, ew, eh).data;
  const A = (i: number, j: number) => (i < 0 || j < 0 || i >= ew || j >= eh ? 0 : a[(j * ew + i) * 4 + 3]);
  const pts: Edge[] = [];
  let sx = 0;
  let sy = 0;
  let n = 0;
  let top = 1;
  let bottom = 0;
  const cell = Math.max(2, Math.round(spacing));
  const seen = new Set<number>();
  for (let j = 0; j < eh; j++)
    for (let i = 0; i < ew; i++) {
      const v = A(i, j);
      if (v > 127) {
        sx += i;
        sy += j;
        n++;
        top = Math.min(top, j / eh);
        bottom = Math.max(bottom, j / eh);
        if (A(i - 1, j) <= 127 || A(i + 1, j) <= 127 || A(i, j - 1) <= 127 || A(i, j + 1) <= 127) {
          const key = Math.floor(i / cell) * 1000 + Math.floor(j / cell);
          if (seen.has(key)) continue;
          seen.add(key);
          const gx = A(i + 1, j) - A(i - 1, j);
          const gy = A(i, j + 1) - A(i, j - 1);
          const l = Math.hypot(gx, gy) || 1;
          pts.push({ x: (i + 0.5) / ew, y: (j + 0.5) / eh, nx: -gx / l, ny: -gy / l });
        }
      }
    }
  return { pts, cx: n ? sx / n / ew : 0.5, cy: n ? sy / n / eh : 0.5, top, bottom };
}

function star(ctx: C2D, x: number, y: number, r: number, points: number, inner: number) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const a = -Math.PI / 2 + (i / (points * 2)) * Math.PI * 2;
    const rr = i % 2 ? r * inner : r;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
}
function heart(ctx: C2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x, y + r * 0.9);
  ctx.bezierCurveTo(x - r * 1.4, y, x - r * 0.8, y - r * 1.1, x, y - r * 0.35);
  ctx.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.4, y, x, y + r * 0.9);
  ctx.closePath();
}

/**
 * Composes one frame with an AI effect. `src` = the frame, `cut` = the person alone (transparent around), both
 * w × h; `t` = the clip's own seconds (animated effects). Returns a canvas w × h that is reused by the next call.
 */
export function drawAiFx(fx: ClipAiFx, src: CanvasImageSource, cut: CanvasImageSource, w: number, h: number, t: number): HTMLCanvasElement {
  canvases();
  const def = aiFxDef(fx.id);
  const o = size(out, w, h);
  o.globalCompositeOperation = 'source-over';
  o.globalAlpha = 1;
  if (!def) {
    o.drawImage(src, 0, 0, w, h);
    return out;
  }
  const k = Math.max(0, Math.min(1, fx.intensity / 100));
  const color = fx.color ?? def.color ?? '#ffffff';
  const s = Math.min(1, LAYER / Math.max(w, h));
  const lw = Math.max(1, Math.round(w * s));
  const lh = Math.max(1, Math.round(h * s));
  const sx = size(small, lw, lh);
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(cut, 0, 0, lw, lh);
  const D = Math.hypot(lw, lh); // layer diagonal: sizes scale with the picture
  const L = size(layer, lw, lh);
  const person = () => o.drawImage(cut, 0, 0, w, h);
  const stretch = (alpha = 1, op: GlobalCompositeOperation = 'source-over') => {
    o.globalAlpha = alpha;
    o.globalCompositeOperation = op;
    o.imageSmoothingEnabled = true;
    o.imageSmoothingQuality = 'high';
    o.drawImage(layer, 0, 0, w, h);
    o.globalAlpha = 1;
    o.globalCompositeOperation = 'source-over';
  };
  const ring = (c: string, r: number, dx = 0, dy = 0) => dilate(L, silhouette(c), r, dx, dy);

  if ((MORE_GROUPS as readonly string[]).includes(def.group)) {
    drawMoreFx(def.id, o, src, cut, w, h, k, color, t);
    return out;
  }
  switch (def.group) {
    case 'Fondo':
      background(def.id, o, src, w, h, k, color, t);
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'source-over';
      person();
      return out;
    default:
      o.drawImage(src, 0, 0, w, h);
  }

  const r = D * (0.003 + 0.012 * k);
  switch (def.id) {
    case 'line':
      ring(color, r);
      stretch();
      break;
    case 'double':
      ring(color, r * 2.2);
      L.globalCompositeOperation = 'destination-out';
      dilate(L, silhouette('#000'), r * 1.3);
      L.globalCompositeOperation = 'source-over';
      ring('#ffffff', r);
      stretch();
      break;
    case 'neon': {
      const pulse = def.animated ? 0.85 + 0.15 * Math.sin(t * 5) : 1;
      L.shadowColor = color;
      L.shadowBlur = r * 4 * pulse;
      ring(color, r * 0.9);
      L.shadowBlur = 0;
      ring('#ffffff', r * 0.35);
      stretch();
      stretch(0.35 * pulse, 'lighter');
      break;
    }
    case 'dazzle': {
      const d = r * 1.2;
      L.globalCompositeOperation = 'lighter';
      ring('#00e5ff', r, -d, 0);
      ring('#ff2bd6', r, d, 0);
      ring('#ffe500', r, 0, -d);
      L.globalCompositeOperation = 'source-over';
      stretch();
      break;
    }
    case 'rainbow': {
      const n = 6;
      for (let i = n; i >= 1; i--) ring(`hsl(${Math.round(i * 60 + t * 120) % 360}, 100%, 58%)`, (r * i) / 1.8);
      stretch();
      break;
    }
    case 'sticker':
      L.shadowColor = 'rgba(0,0,0,.45)';
      L.shadowBlur = r * 1.5;
      L.shadowOffsetX = r * 0.4;
      L.shadowOffsetY = r * 0.8;
      ring(color, r * 1.6);
      L.shadowColor = 'transparent';
      stretch();
      break;
    case 'glow': {
      softBlur(L, silhouette(color), lw, lh, 6 + 18 * k);
      dilate(L, sil, r * 0.6);
      stretch(0.6 + 0.4 * k, 'lighter');
      break;
    }
    case 'dots': {
      const e = edges(4 + 4 * (1 - k));
      L.fillStyle = color;
      const rad = Math.max(1.2, r * 0.7);
      for (const p of e.pts) {
        L.beginPath();
        L.arc((p.x + p.nx * 0.012) * lw, (p.y + p.ny * 0.012) * lh, rad, 0, Math.PI * 2);
        L.fill();
      }
      stretch();
      break;
    }
    case 'fire': {
      const e = edges(3);
      L.globalCompositeOperation = 'lighter';
      for (let i = 0; i < e.pts.length; i++) {
        const p = e.pts[i];
        if (p.ny > 0.6) continue; // flames rise from the top and the sides
        const f = 0.6 + 0.4 * Math.sin(t * 9 + i * 1.7);
        const len = D * (0.02 + 0.05 * k) * f * (0.6 + rnd(i) * 0.8);
        const x0 = p.x * lw;
        const y0 = p.y * lh;
        const gr = L.createLinearGradient(x0, y0, x0, y0 - len);
        gr.addColorStop(0, 'rgba(255,200,40,.9)');
        gr.addColorStop(0.5, 'rgba(255,90,20,.6)');
        gr.addColorStop(1, 'rgba(255,40,0,0)');
        L.fillStyle = gr;
        L.beginPath();
        L.ellipse(x0 + Math.sin(t * 6 + i) * len * 0.1, y0 - len / 2, len * 0.22, len / 2, 0, 0, Math.PI * 2);
        L.fill();
      }
      L.globalCompositeOperation = 'source-over';
      ring('rgba(255,170,40,.9)', r * 0.5);
      stretch();
      break;
    }
    case 'echo':
    case 'ghost': {
      const n = 3;
      const step = D * (0.03 + 0.05 * k);
      for (let i = n; i >= 1; i--) {
        const wob = def.id === 'ghost' ? Math.sin(t * 2.5 + i) * step * 0.6 : 0;
        L.globalAlpha = (0.55 * (n + 1 - i)) / n;
        L.drawImage(small, -i * step + wob, def.id === 'ghost' ? -i * step * 0.25 : 0);
        if (def.id === 'echo') L.drawImage(small, i * step, 0);
      }
      L.globalAlpha = 1;
      stretch(def.id === 'ghost' ? 0.7 : 1);
      break;
    }
    case 'popclones': {
      const step = D * (0.025 + 0.045 * k);
      const cols = ['#ffe500', '#00e5ff', '#ff2bd6'];
      for (let i = 3; i >= 1; i--) L.drawImage(silhouette(cols[i - 1]), i * step, -i * step * 0.4);
      stretch();
      break;
    }
    case 'zoomecho': {
      const e = edges(8);
      const cx = e.cx * lw;
      const cy = e.cy * lh;
      for (let i = 4; i >= 1; i--) {
        const z = 1 + i * (0.04 + 0.08 * k);
        L.globalAlpha = 0.18 + 0.12 * (4 - i);
        L.drawImage(small, cx - cx * z, cy - cy * z, lw * z, lh * z);
      }
      L.globalAlpha = 1;
      stretch();
      break;
    }
    case 'fan': {
      const e = edges(8);
      const px = e.cx * lw;
      const py = e.bottom * lh;
      for (const [a, al] of [
        [-2, 0.3],
        [2, 0.3],
        [-1, 0.5],
        [1, 0.5],
      ] as const) {
        L.save();
        L.translate(px, py);
        L.rotate(((a * (6 + 10 * k)) * Math.PI) / 180);
        L.globalAlpha = al;
        L.drawImage(small, -px, -py);
        L.restore();
      }
      stretch();
      break;
    }
    case 'longshadow': {
      const n = Math.round(10 + 30 * k);
      const st = Math.max(1, D * 0.0025);
      const shape = silhouette(color);
      for (let i = n; i >= 1; i--) L.drawImage(shape, i * st, i * st);
      stretch(0.85);
      break;
    }
    case 'glitch': {
      const j = Math.floor(t * 12);
      const d = D * (0.006 + 0.02 * k) * (def.animated ? 0.6 + rnd(j) * 0.8 : 1);
      L.globalCompositeOperation = 'lighter';
      L.drawImage(silhouette('#ff1744'), -d, 0);
      L.drawImage(silhouette('#00e5ff'), d, 0);
      L.globalCompositeOperation = 'source-over';
      stretch(0.85, 'screen');
      break;
    }
    case 'twins': {
      const z = 0.55 + 0.25 * (1 - k);
      const e = edges(8);
      const by = e.bottom * lh;
      for (const side of [-1, 1]) {
        const cx = e.cx * lw + side * lw * (0.22 + 0.12 * k);
        L.save();
        L.globalAlpha = 0.95;
        L.translate(cx, by);
        L.scale(z * (side < 0 ? -1 : 1), z);
        L.drawImage(small, -e.cx * lw, -by);
        L.restore();
      }
      stretch();
      break;
    }
    case 'sparkle':
    case 'stars':
    case 'hearts':
    case 'bubbles':
    case 'confetti': {
      const e = edges(def.id === 'confetti' ? 5 : 7 + 6 * (1 - k));
      const base = D * (0.008 + 0.012 * k);
      const conf = ['#ff4f7b', '#ffd23f', '#3dffb4', '#00c2ff', '#7b5cff', '#ff8a3d'];
      e.pts.forEach((p, i) => {
        if (rnd(i * 3.1) > 0.35 + 0.5 * k) return;
        const out = D * (0.01 + 0.04 * rnd(i * 7.7));
        let x = p.x * lw + p.nx * out;
        let y = p.y * lh + p.ny * out;
        const tw = def.animated ? 0.5 + 0.5 * Math.sin(t * 4 + i * 2.3) : 0.8;
        const sz = base * (0.5 + rnd(i * 1.3));
        L.save();
        if (def.id === 'sparkle') {
          L.shadowColor = color;
          L.shadowBlur = sz * 1.5;
          L.fillStyle = color;
          L.globalAlpha = 0.35 + 0.65 * tw;
          star(L, x, y, sz * (0.6 + 0.6 * tw), 4, 0.22);
          L.fill();
        } else if (def.id === 'stars') {
          L.fillStyle = color;
          L.globalAlpha = 0.5 + 0.5 * tw;
          star(L, x, y, sz, 5, 0.45);
          L.fill();
        } else if (def.id === 'hearts') {
          y -= ((t * 0.6 + rnd(i)) % 1) * D * 0.03; // they float up
          L.fillStyle = color;
          L.globalAlpha = 0.6 + 0.4 * tw;
          heart(L, x, y, sz * 0.8);
          L.fill();
        } else if (def.id === 'bubbles') {
          y -= ((t * 0.4 + rnd(i)) % 1) * D * 0.04;
          L.strokeStyle = color;
          L.lineWidth = Math.max(1, sz * 0.15);
          L.globalAlpha = 0.7;
          L.beginPath();
          L.arc(x, y, sz * 0.8, 0, Math.PI * 2);
          L.stroke();
          L.fillStyle = 'rgba(255,255,255,.6)';
          L.beginPath();
          L.arc(x - sz * 0.3, y - sz * 0.3, sz * 0.18, 0, Math.PI * 2);
          L.fill();
        } else {
          x += Math.sin(t * 3 + i) * sz;
          L.translate(x, y);
          L.rotate(rnd(i) * 6 + t * 3);
          L.fillStyle = conf[i % conf.length];
          L.fillRect(-sz * 0.5, -sz * 0.25, sz, sz * 0.5);
        }
        L.restore();
      });
      stretch();
      break;
    }
    case 'rays': {
      const e = edges(5 + 5 * (1 - k));
      L.strokeStyle = color;
      L.lineCap = 'round';
      e.pts.forEach((p, i) => {
        if (p.ny > 0.3 || rnd(i * 5.3) > 0.55) return;
        const a = D * 0.012;
        const len = D * (0.015 + 0.035 * k) * (0.6 + rnd(i) * 0.8);
        L.lineWidth = Math.max(1, D * 0.004);
        L.beginPath();
        L.moveTo(p.x * lw + p.nx * a, p.y * lh + p.ny * a);
        L.lineTo(p.x * lw + p.nx * (a + len), p.y * lh + p.ny * (a + len));
        L.stroke();
      });
      stretch();
      break;
    }
    case 'doodle': {
      const e = edges(9 + 6 * (1 - k));
      L.strokeStyle = color;
      L.fillStyle = color;
      L.lineCap = 'round';
      L.lineJoin = 'round';
      L.lineWidth = Math.max(1, D * 0.0035);
      e.pts.forEach((p, i) => {
        if (rnd(i * 2.9) > 0.3 + 0.4 * k) return;
        const off = D * (0.03 + 0.02 * rnd(i));
        const x = p.x * lw + p.nx * off;
        const y = p.y * lh + p.ny * off;
        const sz = D * (0.012 + 0.012 * k);
        const wig = def.animated ? Math.sin(t * 3 + i) * 0.15 : 0;
        L.save();
        L.translate(x, y);
        L.rotate(rnd(i) * 6 + wig);
        L.beginPath();
        switch (i % 4) {
          case 0: // spiral
            for (let a = 0; a < Math.PI * 4; a += 0.3) L.lineTo(Math.cos(a) * (a / 12) * sz, Math.sin(a) * (a / 12) * sz);
            L.stroke();
            break;
          case 1: // zigzag
            for (let z = 0; z <= 4; z++) L.lineTo(-sz + (z / 2) * sz, z % 2 ? -sz * 0.35 : sz * 0.35);
            L.stroke();
            break;
          case 2: // little star
            star(L, 0, 0, sz * 0.7, 5, 0.5);
            L.stroke();
            break;
          default: // swoosh
            L.moveTo(-sz, sz * 0.3);
            L.quadraticCurveTo(0, -sz, sz, sz * 0.3);
            L.stroke();
        }
        L.restore();
      });
      ring(color, Math.max(1, r * 0.35));
      L.globalCompositeOperation = 'destination-out';
      dilate(L, silhouette('#000'), Math.max(0.5, r * 0.1));
      L.globalCompositeOperation = 'source-over';
      stretch();
      break;
    }
  }
  person();
  return out;
}

/** "Fondo" effects: the background changes, the person stays as they are (drawn on top afterwards). */
function background(id: string, o: C2D, src: CanvasImageSource, w: number, h: number, k: number, color: string, t: number) {
  void t;
  switch (id) {
    case 'bgblur':
      softBlur(o, src, w, h, 4 + 36 * k);
      break;
    case 'bgbw':
      o.drawImage(src, 0, 0, w, h);
      o.globalCompositeOperation = 'saturation';
      o.globalAlpha = k;
      o.fillStyle = '#808080';
      o.fillRect(0, 0, w, h);
      break;
    case 'bgdark': {
      o.drawImage(src, 0, 0, w, h);
      o.globalAlpha = 0.25 + 0.65 * k;
      o.fillStyle = '#000';
      o.fillRect(0, 0, w, h);
      o.globalAlpha = 1;
      // a soft light behind the person
      const e = edges(10);
      const g = o.createRadialGradient(e.cx * w, e.cy * h, 0, e.cx * w, e.cy * h, Math.max(w, h) * 0.45);
      g.addColorStop(0, 'rgba(255,255,255,.18)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      o.fillStyle = g;
      o.globalCompositeOperation = 'lighter';
      o.fillRect(0, 0, w, h);
      break;
    }
    case 'bgcolor':
      o.drawImage(src, 0, 0, w, h);
      o.globalAlpha = k;
      o.fillStyle = color;
      o.fillRect(0, 0, w, h);
      break;
    case 'bggrad': {
      o.drawImage(src, 0, 0, w, h);
      const g = o.createLinearGradient(0, 0, w, h);
      const [r, gg, b] = hex(color);
      g.addColorStop(0, color);
      g.addColorStop(1, `rgb(${255 - r * 0.3}, ${Math.min(255, gg * 0.4 + 120)}, ${Math.min(255, b * 0.3 + 140)})`);
      o.globalAlpha = k;
      o.fillStyle = g;
      o.fillRect(0, 0, w, h);
      break;
    }
    case 'bgduo':
    case 'bgpop':
      o.drawImage(src, 0, 0, w, h);
      o.globalCompositeOperation = 'saturation';
      o.fillStyle = '#808080';
      o.fillRect(0, 0, w, h);
      if (id === 'bgpop') {
        // high contrast, then the colour on top
        o.globalCompositeOperation = 'overlay';
        o.drawImage(src, 0, 0, w, h);
      }
      o.globalCompositeOperation = id === 'bgpop' ? 'multiply' : 'color';
      o.globalAlpha = k;
      o.fillStyle = color;
      o.fillRect(0, 0, w, h);
      break;
    case 'bgmosaic': {
      const cells = Math.max(6, Math.round(90 - 80 * k));
      const mw = cells;
      const mh = Math.max(1, Math.round((cells * h) / w));
      const x = size(tmp, mw, mh);
      x.drawImage(src, 0, 0, mw, mh);
      o.imageSmoothingEnabled = false;
      o.drawImage(tmp, 0, 0, w, h);
      o.imageSmoothingEnabled = true;
      break;
    }
    default:
      o.drawImage(src, 0, 0, w, h);
  }
  o.globalAlpha = 1;
  o.globalCompositeOperation = 'source-over';
}

/* ---------- gallery tiles: a drawn person on a small scene (no model needed, same code as the real thing) ---------- */

let sample: { src: HTMLCanvasElement; cut: HTMLCanvasElement } | null = null;
function sampleScene() {
  if (sample) return sample;
  const W = 120;
  const H = 150;
  const src = newCanvas(W, H);
  const g = src.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#5a8fd0');
  sky.addColorStop(1, '#e9b98a');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#4c7a46';
  g.fillRect(0, H * 0.72, W, H * 0.28);
  g.fillStyle = '#d9d2c3';
  g.fillRect(W * 0.05, H * 0.35, W * 0.22, H * 0.37);
  const cut = newCanvas(W, H);
  const c = cut.getContext('2d')!;
  // a person: head, neck, shoulders and body
  c.fillStyle = '#f0c7a0';
  c.beginPath();
  c.ellipse(W * 0.52, H * 0.3, W * 0.11, H * 0.1, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#3a2a22';
  c.beginPath();
  c.ellipse(W * 0.52, H * 0.25, W * 0.12, H * 0.07, 0, Math.PI, 0);
  c.fill();
  c.fillStyle = '#f0c7a0';
  c.fillRect(W * 0.48, H * 0.38, W * 0.08, H * 0.05);
  c.fillStyle = '#e8574d';
  c.beginPath();
  c.moveTo(W * 0.28, H);
  c.lineTo(W * 0.3, H * 0.52);
  c.quadraticCurveTo(W * 0.32, H * 0.42, W * 0.44, H * 0.42);
  c.lineTo(W * 0.6, H * 0.42);
  c.quadraticCurveTo(W * 0.72, H * 0.42, W * 0.74, H * 0.52);
  c.lineTo(W * 0.76, H);
  c.closePath();
  c.fill();
  g.drawImage(cut, 0, 0);
  sample = { src, cut };
  return sample;
}
// the tiles never depend on the photo (a drawn sample scene): kept between sessions, so they are made once per install
// (50–120 ms each on a Galaxy S22, Dec 2026)
const TILE_STORE = 'leo.aiFxTiles.v1';
const tiles = new Map<string, string>(
  (() => {
    try {
      return Object.entries(JSON.parse(localStorage.getItem(TILE_STORE) ?? '{}') as Record<string, string>);
    } catch {
      return [];
    }
  })(),
);
let tileSave = 0;
const keepTiles = () => {
  clearTimeout(tileSave);
  tileSave = window.setTimeout(() => {
    try {
      localStorage.setItem(TILE_STORE, JSON.stringify(Object.fromEntries(tiles)));
    } catch {
      /* full: they are made again next time */
    }
  }, 1500);
};
/** the gallery picture of one AI effect if it is made already ('' = not yet: see aiFxThumb) */
export const aiFxThumbReady = (id: string, color?: string) => tiles.get(`${id}|${color ?? ''}`) ?? '';
/** the gallery picture of one AI effect (cached) */
export function aiFxThumb(id: string, color?: string): string {
  const key = `${id}|${color ?? ''}`;
  const hit = tiles.get(key);
  if (hit) return hit;
  const def = aiFxDef(id);
  if (!def) return '';
  let c: HTMLCanvasElement;
  if (isFaceFx(id)) {
    const f = faceScene();
    c = drawFaceFx({ id, intensity: def.intensity, color }, color ?? def.color ?? '#ffffff', f.src, [f.face], f.src.width, f.src.height, 0.4);
  } else {
  const s = sampleScene();
  c = drawAiFx({ id, intensity: def.intensity, color }, s.src, s.cut, s.src.width, s.src.height, 0.4);
  }
  const url = c.toDataURL('image/jpeg', 0.82);
  tiles.set(key, url);
  keepTiles();
  return url;
}

/* ---------- tiles with her own photo (photos only, like Maquillaje's): the same drawing on a small copy ---------- */

const PHOTO_TILE = 420; // (the tile is a crop of it around the face)
let photoTileSrc: { photo: object; small: HTMLCanvasElement; cut: HTMLCanvasElement | null } | null = null;
/** the scaled copy of the photo the tiles are drawn on (one per photo, ~2 ms) */
export function photoTileBase(photo: CanvasImageSource & object, w: number, h: number) {
  if (photoTileSrc?.photo !== photo) {
    const k = PHOTO_TILE / Math.max(w, h);
    const small = newCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    small.getContext('2d')!.drawImage(photo, 0, 0, small.width, small.height);
    photoTileSrc = { photo, small, cut: null };
  }
  return photoTileSrc;
}
/** the person cut of the tile copy, from the photo's person map (or a cut already at this size) */
export function setPhotoTileCut(base: { small: HTMLCanvasElement; cut: HTMLCanvasElement | null }, mask: CanvasImageSource) {
  const cut = newCanvas(base.small.width, base.small.height);
  const g = cut.getContext('2d')!;
  g.drawImage(base.small, 0, 0);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(mask, 0, 0, cut.width, cut.height);
  base.cut = cut;
}
/** tiles made on her photo, by `${photoKey}|${id}` (this session only: they depend on the photo) */
export const photoTiles = new Map<string, string>();
export const aiFxPhotoThumbReady = (photoKey: string, id: string) => photoTiles.get(`${photoKey}|${id}`) ?? '';
const TILE_W = 128, TILE_H = 160;
/**
 * One tile drawn on her photo, framed on the face (centred, like Maquillaje's; the whole photo put the face low, his
 * report 24 Dec) or on the middle of the photo when no face is known; null when what it needs isn't there yet.
 */
export function aiFxPhotoTile(id: string, base: { small: HTMLCanvasElement; cut: HTMLCanvasElement | null }, faces: import('./faceFxGeom').FaceInfo[] | null): HTMLCanvasElement | null {
  const def = aiFxDef(id);
  if (!def) return null;
  const { small, cut } = base;
  let c: HTMLCanvasElement;
  if (isFaceFx(id)) {
    if (!faces?.length) return null;
    c = drawFaceFx({ id, intensity: def.intensity, color: def.color }, def.color ?? '#ffffff', small, faces, small.width, small.height, 0.4);
  } else {
    if (!cut) return null;
    c = drawAiFx({ id, intensity: def.intensity, color: def.color }, small, cut, small.width, small.height, 0.4);
  }
  // the frame: ~2.3 face heights tall around the face (a bit more room above for hair, horns, halos)
  const W = small.width, H = small.height;
  const f = faces?.[0];
  let h = f ? Math.min(H, f.size * 2.3) : H;
  let w = (h * TILE_W) / TILE_H;
  if (w > W) (w = W), (h = (w * TILE_H) / TILE_W);
  const cx = f ? f.cx : W / 2, cy = f ? f.cy - f.size * 0.08 : H / 2;
  const x = Math.max(0, Math.min(W - w, cx - w / 2)), y = Math.max(0, Math.min(H - h, cy - h / 2));
  const t = newCanvas(TILE_W, TILE_H);
  const g = t.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, x, y, w, h, 0, 0, TILE_W, TILE_H);
  return t;
}
