// «Efectos IA», the groups added in Dec 2026 (ideas from InShot › Foto › Efectos IA, behaviour only): Movimiento,
// Luz y sombra, Fondo retrato and Arte. Same contract as drawAiFx: `src` = the frame, `cut` = the person alone (both
// drawn at w × h), the result goes to `o`. Pixel work runs on a copy of at most ART px (CPU only, no GPU needed).
import { newCanvas } from './canvas';

type C2D = CanvasRenderingContext2D;
export const MORE_GROUPS = ['Movimiento', 'Luz', 'Retrato', 'Arte'] as const;
export type MoreGroup = (typeof MORE_GROUPS)[number];

const ART = 640;
let a: HTMLCanvasElement, b: HTMLCanvasElement, c: HTMLCanvasElement;
function fit(x: HTMLCanvasElement, w: number, h: number) {
  if (x.width !== w || x.height !== h) (x.width = w), (x.height = h);
  else x.getContext('2d')!.clearRect(0, 0, w, h);
  const g = x.getContext('2d', { willReadFrequently: true })!;
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  return g;
}
const rnd = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** a blurred copy (downscale + upscale: no ctx.filter, which some WebViews lack) */
function blurInto(o: C2D, src: CanvasImageSource, w: number, h: number, f: number) {
  const sw = Math.max(1, Math.round(w / Math.max(2, f)));
  const sh = Math.max(1, Math.round(h / Math.max(2, f)));
  const g = fit(c, sw, sh);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, sw, sh);
  o.imageSmoothingEnabled = true;
  o.imageSmoothingQuality = 'high';
  o.drawImage(c, 0, 0, w, h);
}
/** the person's box and centre (0…1), from a 64 px copy of the cut */
function box(cut: CanvasImageSource, w: number, h: number) {
  const bw = 64, bh = Math.max(1, Math.round((64 * h) / w));
  const g = fit(c, bw, bh);
  g.drawImage(cut, 0, 0, bw, bh);
  const d = g.getImageData(0, 0, bw, bh).data;
  let x0 = bw, y0 = bh, x1 = -1, y1 = -1;
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) if (d[(j * bw + i) * 4 + 3] > 100) (x0 = Math.min(x0, i)), (x1 = Math.max(x1, i)), (y0 = Math.min(y0, j)), (y1 = Math.max(y1, j));
  if (x1 < 0) return { x0: 0.3, y0: 0.2, x1: 0.7, y1: 1, cx: 0.5, cy: 0.55 };
  return { x0: x0 / bw, y0: y0 / bh, x1: (x1 + 1) / bw, y1: (y1 + 1) / bh, cx: (x0 + x1 + 1) / 2 / bw, cy: (y0 + y1 + 1) / 2 / bh };
}
/** the person in one colour (on `a`, w × h) */
function shape(cut: CanvasImageSource, w: number, h: number, color: string) {
  const g = fit(a, w, h);
  g.drawImage(cut, 0, 0, w, h);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';
  return a;
}
/** a pixel pass over a picture at ≤ ART px; result on `b` (pw × ph) */
function pixels(src: CanvasImageSource, w: number, h: number, fn: (d: Uint8ClampedArray, pw: number, ph: number) => void) {
  const k = Math.min(1, ART / Math.max(w, h));
  const pw = Math.max(1, Math.round(w * k)), ph = Math.max(1, Math.round(h * k));
  const g = fit(b, pw, ph);
  g.drawImage(src, 0, 0, pw, ph);
  const img = g.getImageData(0, 0, pw, ph);
  fn(img.data, pw, ph);
  g.putImageData(img, 0, 0);
  return b;
}
const lum = (d: Uint8ClampedArray, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
function gray(d: Uint8ClampedArray) {
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = lum(d, i);
}
/** grey → between two colours */
function duo(d: Uint8ClampedArray, lo: [number, number, number], hi: [number, number, number]) {
  for (let i = 0; i < d.length; i += 4) {
    const v = lum(d, i) / 255;
    d[i] = lo[0] + (hi[0] - lo[0]) * v;
    d[i + 1] = lo[1] + (hi[1] - lo[1]) * v;
    d[i + 2] = lo[2] + (hi[2] - lo[2]) * v;
  }
}
/** brightness in n steps, the colour kept (per-channel steps made yellow / white blotches on skin) */
function posterize(d: Uint8ClampedArray, n: number) {
  const s = 255 / (n - 1);
  for (let i = 0; i < d.length; i += 4) {
    const l = lum(d, i);
    const f = l > 1 ? Math.min(2.5, (Math.round(l / s) * s + s * 0.15) / l) : 1;
    d[i] *= f;
    d[i + 1] *= f;
    d[i + 2] *= f;
  }
}
/** dark lines where the brightness changes (Sobel), mixed into the pixels */
function lines(d: Uint8ClampedArray, pw: number, ph: number, strength: number, keep = true) {
  const L = new Float32Array(pw * ph);
  for (let p = 0, i = 0; p < L.length; p++, i += 4) L[p] = lum(d, i);
  for (let y = 1; y < ph - 1; y++)
    for (let x = 1; x < pw - 1; x++) {
      const p = y * pw + x;
      const gx = L[p + 1 - pw] + 2 * L[p + 1] + L[p + 1 + pw] - L[p - 1 - pw] - 2 * L[p - 1] - L[p - 1 + pw];
      const gy = L[p + pw - 1] + 2 * L[p + pw] + L[p + pw + 1] - L[p - pw - 1] - 2 * L[p - pw] - L[p - pw + 1];
      const e = Math.min(1, (Math.hypot(gx, gy) / 255) * strength);
      const i = p * 4;
      const v = keep ? 1 - e : 1 - e;
      if (keep) (d[i] *= v), (d[i + 1] *= v), (d[i + 2] *= v);
      else d[i] = d[i + 1] = d[i + 2] = 255 * v;
    }
}
/** the person's pixels changed by `fn`, drawn over the frame (the background stays) */
function artPerson(o: C2D, cut: CanvasImageSource, w: number, h: number, k: number, fn: (d: Uint8ClampedArray, pw: number, ph: number) => void, src?: CanvasImageSource) {
  // with `src`: the whole frame is changed and then cut by the person (no dark / odd seams from the cut's soft edge)
  const p = pixels(src ?? cut, w, h, fn);
  if (src) {
    const g = p.getContext('2d')!;
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(cut, 0, 0, p.width, p.height);
    g.globalCompositeOperation = 'source-over';
  }
  o.globalAlpha = 0.35 + 0.65 * k;
  o.drawImage(p, 0, 0, w, h);
  o.globalAlpha = 1;
}

export const MORE_FX: { id: string; name: string; group: MoreGroup; intensity: number; color?: string; animated?: boolean }[] = [
  // Movimiento: the person stays sharp, the motion is around them
  { id: 'mspeed', name: 'Velocidad', group: 'Movimiento', intensity: 60 },
  { id: 'mrise', name: 'Despegue', group: 'Movimiento', intensity: 55 },
  { id: 'mzoom', name: 'Zoom radial', group: 'Movimiento', intensity: 55 },
  { id: 'mspin', name: 'Remolino', group: 'Movimiento', intensity: 55 },
  { id: 'mshake', name: 'Vibración', group: 'Movimiento', intensity: 55, animated: true },
  { id: 'mtrail', name: 'Estela', group: 'Movimiento', intensity: 55, color: '#00c2ff' },
  { id: 'mpan', name: 'Barrido', group: 'Movimiento', intensity: 60 },
  { id: 'mlines', name: 'Líneas de acción', group: 'Movimiento', intensity: 55, color: '#ffffff', animated: true },
  { id: 'mrainbow', name: 'Estela arcoíris', group: 'Movimiento', intensity: 55 },
  { id: 'mjump', name: 'Salto', group: 'Movimiento', intensity: 50 },
  { id: 'mpulse', name: 'Latido', group: 'Movimiento', intensity: 50, animated: true },
  // Luz y sombra
  { id: 'lback', name: 'Contraluz', group: 'Luz', intensity: 60, color: '#ffe27a' },
  { id: 'lrays', name: 'Rayos de luz', group: 'Luz', intensity: 55, color: '#fff2c4', animated: true },
  { id: 'lfloor', name: 'Sombra en el suelo', group: 'Luz', intensity: 55 },
  { id: 'ldrop', name: 'Sombra paralela', group: 'Luz', intensity: 55 },
  { id: 'ldream', name: 'Brillo soñador', group: 'Luz', intensity: 55 },
  { id: 'lrim', name: 'Luz de borde', group: 'Luz', intensity: 60, color: '#7bdcff' },
  { id: 'lspot', name: 'Foco de escenario', group: 'Luz', intensity: 60 },
  { id: 'lsunset', name: 'Atardecer', group: 'Luz', intensity: 60 },
  { id: 'lleak', name: 'Destello de color', group: 'Luz', intensity: 55, animated: true },
  { id: 'lsil', name: 'Silueta', group: 'Luz', intensity: 100, color: '#ff8a3d' },
  { id: 'lduo', name: 'Luces de neón', group: 'Luz', intensity: 60, animated: true },
  // Fondo retrato
  { id: 'rbokeh', name: 'Bokeh', group: 'Retrato', intensity: 60, color: '#ffe27a', animated: true },
  { id: 'rsky', name: 'Cielo', group: 'Retrato', intensity: 100 },
  { id: 'rpaper', name: 'Papel', group: 'Retrato', intensity: 100 },
  { id: 'rsepia', name: 'Fondo antiguo', group: 'Retrato', intensity: 90 },
  { id: 'rnight', name: 'Noche', group: 'Retrato', intensity: 75 },
  { id: 'rhigh', name: 'Estudio blanco', group: 'Retrato', intensity: 80 },
  { id: 'rdark', name: 'Estudio negro', group: 'Retrato', intensity: 85 },
  { id: 'rinvert', name: 'Fondo invertido', group: 'Retrato', intensity: 100 },
  { id: 'rstripes', name: 'Rayas', group: 'Retrato', intensity: 100, color: '#ff4f7b' },
  { id: 'rdots', name: 'Lunares', group: 'Retrato', intensity: 100, color: '#7b5cff' },
  { id: 'rcircle', name: 'Círculo', group: 'Retrato', intensity: 100, color: '#ffd23f' },
  // Arte en la persona (el fondo queda igual)
  { id: 'apencil', name: 'Lápiz', group: 'Arte', intensity: 90 },
  { id: 'aink', name: 'Tinta', group: 'Arte', intensity: 90 },
  { id: 'acomic', name: 'Cómic', group: 'Arte', intensity: 85 },
  { id: 'aposter', name: 'Póster', group: 'Arte', intensity: 85 },
  { id: 'aduo', name: 'Bicolor', group: 'Arte', intensity: 90, color: '#ff4f7b' },
  { id: 'abw', name: 'Persona en B/N', group: 'Arte', intensity: 100 },
  { id: 'asepia', name: 'Persona antigua', group: 'Arte', intensity: 90 },
  { id: 'apixel', name: 'Persona pixelada', group: 'Arte', intensity: 55 },
  { id: 'ahalf', name: 'Trama de puntos', group: 'Arte', intensity: 80 },
  { id: 'aneon', name: 'Persona de neón', group: 'Arte', intensity: 80, color: '#3dffb4' },
  { id: 'aglass', name: 'Cristal', group: 'Arte', intensity: 60 },
  { id: 'apaint', name: 'Pintura', group: 'Arte', intensity: 80 },
];

/** draws one of these effects into `o` (w × h): frame + person, finished */
export function drawMoreFx(id: string, o: C2D, src: CanvasImageSource, cut: CanvasImageSource, w: number, h: number, k: number, color: string, t: number) {
  if (!a) [a, b, c] = [newCanvas(), newCanvas(), newCanvas()];
  const D = Math.hypot(w, h);
  const person = (alpha = 1) => ((o.globalAlpha = alpha), o.drawImage(cut, 0, 0, w, h), (o.globalAlpha = 1));
  const plain = () => o.drawImage(src, 0, 0, w, h);
  const bx = box(cut, w, h);
  o.globalAlpha = 1;
  o.globalCompositeOperation = 'source-over';
  switch (id) {
    /* ---------- Movimiento ---------- */
    case 'mspeed':
    case 'mrise':
    case 'mpan': {
      // copies of the background (mpan) or of the person (speed / rise) smeared one way
      const n = 14;
      const len = D * (0.02 + 0.12 * k);
      const vx = id === 'mrise' ? 0 : -1, vy = id === 'mrise' ? 1 : 0;
      if (id === 'mpan') {
        plain();
        for (let i = 1; i <= n; i++) ((o.globalAlpha = 0.18), o.drawImage(src, (vx * len * i) / n - len / 2, 0, w, h));
        o.globalAlpha = 1;
        person();
        break;
      }
      plain();
      for (let i = n; i >= 1; i--) ((o.globalAlpha = 0.5 * (1 - i / (n + 1))), o.drawImage(cut, (vx * len * i) / n, (vy * len * i) / n, w, h));
      person();
      break;
    }
    case 'mzoom':
    case 'mspin': {
      plain();
      const n = 12;
      for (let i = 1; i <= n; i++) {
        o.save();
        o.globalAlpha = 0.16;
        o.translate(bx.cx * w, bx.cy * h);
        if (id === 'mzoom') o.scale(1 + (0.12 * k * i) / n, 1 + (0.12 * k * i) / n);
        else o.rotate(((0.16 * k * i) / n) * (i % 2 ? 1 : -1));
        o.drawImage(src, -bx.cx * w, -bx.cy * h, w, h);
        o.restore();
      }
      person();
      break;
    }
    case 'mshake': {
      plain();
      const d = D * 0.012 * k * (0.6 + 0.4 * Math.sin(t * 30));
      o.globalCompositeOperation = 'lighter';
      o.drawImage(shape(cut, w, h, '#ff0040'), -d, 0, w, h);
      o.drawImage(shape(cut, w, h, '#00e5ff'), d, 0, w, h);
      o.globalCompositeOperation = 'source-over';
      person(0.85);
      break;
    }
    case 'mtrail':
    case 'mrainbow':
    case 'mjump': {
      plain();
      const n = 6;
      for (let i = n; i >= 1; i--) {
        const dx = id === 'mjump' ? 0 : -D * 0.03 * (0.4 + k) * i;
        const dy = id === 'mjump' ? D * 0.03 * (0.4 + k) * i : 0;
        const col = id === 'mrainbow' ? `hsl(${i * 55}, 100%, 60%)` : color;
        o.globalAlpha = 0.55 * (1 - i / (n + 1));
        o.drawImage(id === 'mjump' ? cut : shape(cut, w, h, col), dx, dy, w, h);
      }
      o.globalAlpha = 1;
      person();
      break;
    }
    case 'mlines': {
      plain();
      o.strokeStyle = color;
      o.lineCap = 'round';
      const n = Math.round(20 + 40 * k);
      for (let i = 0; i < n; i++) {
        const ang = rnd(i) * Math.PI * 2;
        const r0 = D * (0.28 + 0.12 * rnd(i + 9) + 0.02 * Math.sin(t * 8 + i));
        o.lineWidth = Math.max(1, D * 0.004 * rnd(i + 3));
        o.globalAlpha = 0.85;
        o.beginPath();
        o.moveTo(bx.cx * w + Math.cos(ang) * r0, bx.cy * h + Math.sin(ang) * r0);
        o.lineTo(bx.cx * w + Math.cos(ang) * D, bx.cy * h + Math.sin(ang) * D);
        o.stroke();
      }
      o.globalAlpha = 1;
      person();
      break;
    }
    case 'mpulse': {
      plain();
      const s = 1 + 0.08 * k * (0.5 + 0.5 * Math.sin(t * 6));
      for (const [sc, al] of [[s * 1.06, 0.25], [s, 0.45]] as const) {
        o.save();
        o.globalAlpha = al;
        o.translate(bx.cx * w, bx.cy * h);
        o.scale(sc, sc);
        o.drawImage(cut, -bx.cx * w, -bx.cy * h, w, h);
        o.restore();
      }
      person();
      break;
    }
    /* ---------- Luz y sombra ---------- */
    case 'lback':
    case 'lrim': {
      plain();
      if (id === 'lback') {
        const g = o.createRadialGradient(bx.cx * w, bx.y0 * h + (bx.y1 - bx.y0) * h * 0.3, 0, bx.cx * w, bx.cy * h, D * (0.25 + 0.35 * k));
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        o.globalCompositeOperation = 'screen';
        o.fillStyle = g;
        o.fillRect(0, 0, w, h);
        o.globalCompositeOperation = 'source-over';
      }
      person();
      // light coming round the edge: the blurred colour shape minus the person
      const sh = shape(cut, w, h, color);
      const g2 = fit(b, w, h);
      blurInto(g2, sh, w, h, 6 + 10 * k);
      g2.globalCompositeOperation = 'destination-out';
      g2.drawImage(cut, D * 0.006, D * 0.004, w, h);
      o.globalCompositeOperation = 'lighter';
      o.globalAlpha = 0.6 + 0.4 * k;
      o.drawImage(b, 0, 0, w, h);
      o.drawImage(b, 0, 0, w, h);
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'source-over';
      break;
    }
    case 'lrays': {
      plain();
      o.globalCompositeOperation = 'screen';
      const n = 9;
      const ox = w * 0.85, oy = -h * 0.1;
      for (let i = 0; i < n; i++) {
        const ang = Math.PI * (0.55 + 0.35 * (i / n)) + 0.03 * Math.sin(t + i);
        const wd = 0.03 + 0.04 * rnd(i);
        const g = o.createLinearGradient(ox, oy, ox + Math.cos(ang) * D, oy + Math.sin(ang) * D);
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        o.globalAlpha = (0.25 + 0.35 * k) * (0.5 + 0.5 * rnd(i + 4));
        o.fillStyle = g;
        o.beginPath();
        o.moveTo(ox, oy);
        o.lineTo(ox + Math.cos(ang - wd) * D * 1.4, oy + Math.sin(ang - wd) * D * 1.4);
        o.lineTo(ox + Math.cos(ang + wd) * D * 1.4, oy + Math.sin(ang + wd) * D * 1.4);
        o.fill();
      }
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'source-over';
      person();
      break;
    }
    case 'lfloor':
    case 'ldrop': {
      plain();
      const sh = shape(cut, w, h, '#000');
      o.save();
      o.globalAlpha = 0.25 + 0.45 * k;
      if (id === 'lfloor') {
        // laid on the ground from the feet, slanted away
        const fy = bx.y1 * h;
        o.translate(0, fy);
        o.transform(1, 0, -1.1, 0.35, 0, 0);
        o.translate(0, -fy);
        blurInto(o, sh, w, h, 3);
      } else {
        o.translate(D * 0.02 * (0.5 + k), D * 0.015 * (0.5 + k));
        blurInto(o, sh, w, h, 5 + 6 * k);
      }
      o.restore();
      person();
      break;
    }
    case 'ldream': {
      plain();
      o.globalCompositeOperation = 'screen';
      o.globalAlpha = 0.3 + 0.5 * k;
      blurInto(o, src, w, h, 10);
      o.globalCompositeOperation = 'source-over';
      o.globalAlpha = 1;
      person(0.5);
      o.globalCompositeOperation = 'screen';
      o.globalAlpha = 0.25 * k;
      blurInto(o, cut, w, h, 6);
      o.globalCompositeOperation = 'source-over';
      o.globalAlpha = 1;
      break;
    }
    case 'lspot': {
      plain();
      const g = o.createRadialGradient(bx.cx * w, bx.cy * h, D * 0.12, bx.cx * w, bx.cy * h, D * (0.6 - 0.25 * k));
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${0.55 + 0.4 * k})`);
      o.fillStyle = g;
      o.fillRect(0, 0, w, h);
      person();
      break;
    }
    case 'lsunset': {
      plain();
      const g = o.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#ff5e62');
      g.addColorStop(0.55, '#ff9966');
      g.addColorStop(1, '#2b1055');
      o.globalCompositeOperation = 'soft-light';
      o.globalAlpha = 0.5 + 0.5 * k;
      o.fillStyle = g;
      o.fillRect(0, 0, w, h);
      o.globalCompositeOperation = 'source-over';
      o.globalAlpha = 1;
      person();
      o.globalCompositeOperation = 'soft-light';
      o.globalAlpha = 0.35 * k;
      o.drawImage(shape(cut, w, h, '#ff9a3d'), 0, 0, w, h);
      o.globalCompositeOperation = 'source-over';
      o.globalAlpha = 1;
      break;
    }
    case 'lleak':
    case 'lduo': {
      plain();
      o.globalCompositeOperation = 'screen';
      const cols = id === 'lduo' ? ['#ff2bd6', '#00e5ff'] : ['#ff8a3d', '#ff3d7f', '#ffd23f'];
      cols.forEach((col, i) => {
        const x = id === 'lduo' ? (i ? w : 0) : w * (0.15 + 0.7 * rnd(i + 2) + 0.05 * Math.sin(t + i));
        const y = id === 'lduo' ? h * 0.4 : h * rnd(i + 7);
        const g = o.createRadialGradient(x, y, 0, x, y, D * (0.3 + 0.25 * k));
        g.addColorStop(0, col);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        o.globalAlpha = 0.45 + 0.4 * k;
        o.fillStyle = g;
        o.fillRect(0, 0, w, h);
      });
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'source-over';
      if (id === 'lleak') person(0.6);
      else {
        // the person lit by both lights on the sides
        person();
        o.globalCompositeOperation = 'soft-light';
        const g = o.createLinearGradient(0, 0, w, 0);
        g.addColorStop(0, '#ff2bd6');
        g.addColorStop(1, '#00e5ff');
        const x = fit(b, w, h);
        x.drawImage(cut, 0, 0, w, h);
        x.globalCompositeOperation = 'source-in';
        x.fillStyle = g;
        x.fillRect(0, 0, w, h);
        o.globalAlpha = 0.8 * k;
        o.drawImage(b, 0, 0, w, h);
        o.globalAlpha = 1;
        o.globalCompositeOperation = 'source-over';
      }
      break;
    }
    case 'lsil': {
      const g = o.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, color);
      g.addColorStop(1, '#2b1055');
      o.fillStyle = g;
      o.fillRect(0, 0, w, h);
      o.globalAlpha = 1 - k;
      plain();
      o.globalAlpha = 1;
      o.drawImage(shape(cut, w, h, '#0b0b12'), 0, 0, w, h);
      break;
    }
    /* ---------- Fondo retrato ---------- */
    case 'rbokeh': {
      blurInto(o, src, w, h, 14 + 10 * k);
      o.globalCompositeOperation = 'screen';
      const n = Math.round(14 + 26 * k);
      for (let i = 0; i < n; i++) {
        const r = D * (0.012 + 0.03 * rnd(i + 5));
        o.globalAlpha = 0.25 + 0.35 * rnd(i + 1) * (0.7 + 0.3 * Math.sin(t * 2 + i));
        o.fillStyle = i % 3 ? color : '#ffffff';
        o.beginPath();
        o.arc(w * rnd(i), h * rnd(i + 30), r, 0, Math.PI * 2);
        o.fill();
      }
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'source-over';
      person();
      break;
    }
    case 'rsky': {
      const g = o.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#3a8dde');
      g.addColorStop(1, '#bfe3ff');
      o.fillStyle = g;
      o.fillRect(0, 0, w, h);
      o.fillStyle = 'rgba(255,255,255,0.85)';
      for (let i = 0; i < 6; i++) {
        const x = w * rnd(i + 11), y = h * 0.5 * rnd(i + 17), r = D * (0.03 + 0.03 * rnd(i));
        for (let j = 0; j < 4; j++) (o.beginPath(), o.arc(x + j * r * 0.8, y + (j % 2) * r * 0.3, r, 0, Math.PI * 2), o.fill());
      }
      o.globalAlpha = 1 - k;
      plain();
      o.globalAlpha = 1;
      person();
      break;
    }
    case 'rpaper': {
      o.fillStyle = '#f3ecdf';
      o.fillRect(0, 0, w, h);
      const p = pixels(src, w, h, (d, pw, ph) => (lines(d, pw, ph, 2.2, false)));
      o.globalCompositeOperation = 'multiply';
      o.globalAlpha = 0.5 + 0.5 * k;
      o.drawImage(p, 0, 0, w, h);
      o.globalCompositeOperation = 'source-over';
      o.globalAlpha = 1;
      person();
      break;
    }
    case 'rsepia':
    case 'rnight':
    case 'rinvert': {
      const p = pixels(src, w, h, (d) => {
        if (id === 'rinvert') for (let i = 0; i < d.length; i += 4) (d[i] = 255 - d[i]), (d[i + 1] = 255 - d[i + 1]), (d[i + 2] = 255 - d[i + 2]);
        else if (id === 'rsepia') duo(d, [40, 22, 8], [255, 232, 190]);
        else duo(d, [4, 8, 30], [110, 150, 230]);
      });
      plain();
      o.globalAlpha = k;
      o.drawImage(p, 0, 0, w, h);
      o.globalAlpha = 1;
      person();
      break;
    }
    case 'rhigh':
    case 'rdark': {
      plain();
      o.fillStyle = id === 'rhigh' ? '#ffffff' : '#000000';
      o.globalAlpha = 0.4 + 0.6 * k;
      o.fillRect(0, 0, w, h);
      o.globalAlpha = 1;
      // a soft shadow / glow under the person so it doesn't look cut out
      o.globalAlpha = 0.35;
      blurInto(o, shape(cut, w, h, id === 'rhigh' ? '#000' : '#fff'), w, h, 8);
      o.globalAlpha = 1;
      person();
      break;
    }
    case 'rstripes':
    case 'rdots':
    case 'rcircle': {
      o.fillStyle = id === 'rcircle' ? '#ffffff' : color;
      o.fillRect(0, 0, w, h);
      o.fillStyle = id === 'rcircle' ? color : 'rgba(255,255,255,0.85)';
      if (id === 'rstripes') {
        const s = D * 0.04;
        o.save();
        o.rotate(-Math.PI / 4);
        for (let x = -D; x < D; x += s * 2) o.fillRect(x, -D, s, D * 3);
        o.restore();
      } else if (id === 'rdots') {
        const s = D * 0.05;
        for (let y = 0, r = 0; y < h + s; y += s, r++) for (let x = r % 2 ? s / 2 : 0; x < w + s; x += s) (o.beginPath(), o.arc(x, y, s * 0.22, 0, Math.PI * 2), o.fill());
      } else {
        o.beginPath();
        o.arc(bx.cx * w, (bx.y0 + (bx.y1 - bx.y0) * 0.4) * h, Math.max((bx.x1 - bx.x0) * w, (bx.y1 - bx.y0) * h) * 0.55, 0, Math.PI * 2);
        o.fill();
      }
      o.globalAlpha = 1 - k;
      plain();
      o.globalAlpha = 1;
      person();
      break;
    }
    /* ---------- Arte en la persona ---------- */
    default: {
      plain();
      const [cr, cg, cb] = rgb(color);
      switch (id) {
        case 'apencil':
          artPerson(o, cut, w, h, k, (d, pw, ph) => lines(d, pw, ph, 2.5, false), src);
          break;
        case 'aink':
          artPerson(o, cut, w, h, k, (d) => {
            for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = lum(d, i) > 115 ? 245 : 15;
          }, src);
          break;
        case 'acomic':
          artPerson(o, cut, w, h, k, (d, pw, ph) => (posterize(d, 5), lines(d, pw, ph, 0.8)), src);
          break;
        case 'aposter':
          artPerson(o, cut, w, h, k, (d) => posterize(d, 5), src);
          break;
        case 'aduo':
          artPerson(o, cut, w, h, k, (d) => duo(d, [cr * 0.15, cg * 0.15, cb * 0.15 + 20], [cr, cg, cb].map((v) => 128 + v / 2) as [number, number, number]));
          break;
        case 'abw':
          artPerson(o, cut, w, h, k, gray);
          break;
        case 'asepia':
          artPerson(o, cut, w, h, k, (d) => duo(d, [45, 25, 10], [255, 236, 200]));
          break;
        case 'apixel': {
          const n = Math.max(8, Math.round(90 - 75 * k));
          const g = fit(b, n, Math.max(1, Math.round((n * h) / w)));
          g.drawImage(cut, 0, 0, b.width, b.height);
          o.drawImage(cut, 0, 0, w, h);
          o.imageSmoothingEnabled = false;
          o.drawImage(b, 0, 0, w, h);
          o.imageSmoothingEnabled = true;
          break;
        }
        case 'ahalf':
          artPerson(o, cut, w, h, k, (d, pw, ph) => {
            const s = Math.max(3, Math.round(Math.max(pw, ph) / 90));
            const src2 = d.slice();
            for (let y = 0; y < ph; y++)
              for (let x = 0; x < pw; x++) {
                const cx = Math.floor(x / s) * s + s / 2, cy = Math.floor(y / s) * s + s / 2;
                const ci = (Math.min(ph - 1, Math.floor(cy)) * pw + Math.min(pw - 1, Math.floor(cx))) * 4;
                const r = (1 - lum(src2, ci) / 255) * s * 0.72;
                const i = (y * pw + x) * 4;
                const v = Math.hypot(x - cx, y - cy) < r ? 20 : 245;
                d[i] = d[i + 1] = d[i + 2] = v;
              }
          });
          break;
        case 'aneon':
          o.fillStyle = `rgba(0,0,0,${0.5 * k})`;
          o.fillRect(0, 0, w, h);
          {
            const p = pixels(cut, w, h, (d, pw, ph) => {
              lines(d, pw, ph, 3, false);
              for (let i = 0; i < d.length; i += 4) {
                const e = 1 - d[i] / 255;
                (d[i] = cr * e), (d[i + 1] = cg * e), (d[i + 2] = cb * e);
              }
            });
            o.globalCompositeOperation = 'lighter';
            blurInto(o, p, w, h, 3);
            o.drawImage(p, 0, 0, w, h);
            o.drawImage(p, 0, 0, w, h);
            o.globalCompositeOperation = 'source-over';
          }
          break;
        case 'aglass': {
          // the person see-through, with a bright edge
          blurInto(o, src, w, h, 6);
          o.globalAlpha = 1;
          o.drawImage(src, 0, 0, w, h);
          o.globalAlpha = 1 - 0.7 * k;
          o.drawImage(cut, 0, 0, w, h);
          o.globalAlpha = 0.6 * k;
          o.globalCompositeOperation = 'screen';
          o.drawImage(pixels(cut, w, h, (d, pw, ph) => (lines(d, pw, ph, 2.5, false), (() => { for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 255 - d[i]; })())), 0, 0, w, h);
          o.globalCompositeOperation = 'source-over';
          o.globalAlpha = 1;
          break;
        }
        case 'apaint': {
          // soft colour areas (blur + posterize) with a light line: a painted look
          const k2 = Math.min(1, ART / Math.max(w, h));
          const pw = Math.max(1, Math.round(w * k2)), ph = Math.max(1, Math.round(h * k2));
          const g = fit(b, pw, ph);
          blurInto(g, src, pw, ph, 2.5);
          const img = g.getImageData(0, 0, pw, ph);
          posterize(img.data, 9);
          g.putImageData(img, 0, 0);
          g.globalCompositeOperation = 'destination-in';
          g.drawImage(cut, 0, 0, pw, ph);
          o.globalAlpha = 0.35 + 0.65 * k;
          o.drawImage(b, 0, 0, w, h);
          o.globalAlpha = 1;
          break;
        }
        default:
          person();
      }
    }
  }
  o.globalAlpha = 1;
  o.globalCompositeOperation = 'source-over';
}
