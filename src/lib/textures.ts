import type { TextureSettings } from '../types';

/**
 * "Texturas" / ambiences for photos: light leaks, sun rays, bokeh, dust, paper, rain, snow, patterns… all made by
 * code (canvas 2D with a seeded random generator: no image files, no network, nothing heavy). Each one is drawn once
 * per size / seed into a cached layer, then blended over the picture with its own mode (screen, multiply…).
 */

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface TextureDef {
  id: string;
  name: string;
  group: 'Luz' | 'Clima' | 'Vintage' | 'Superposiciones';
  blend: GlobalCompositeOperation;
  /** light leaks / rays: the angle slider means something */
  angled?: boolean;
  amount: number;
}

export const TEXTURES: TextureDef[] = [
  { id: 'leak-warm', name: 'Luz cálida', group: 'Luz', blend: 'screen', angled: true, amount: 70 },
  { id: 'leak-cool', name: 'Luz fría', group: 'Luz', blend: 'screen', angled: true, amount: 70 },
  { id: 'prism', name: 'Prisma', group: 'Luz', blend: 'screen', angled: true, amount: 60 },
  { id: 'rays', name: 'Rayos de sol', group: 'Luz', blend: 'screen', angled: true, amount: 65 },
  { id: 'flare', name: 'Destello de lente', group: 'Luz', blend: 'screen', angled: true, amount: 75 },
  { id: 'bokeh', name: 'Bokeh', group: 'Luz', blend: 'screen', amount: 65 },
  { id: 'sparkle', name: 'Destellos', group: 'Luz', blend: 'screen', amount: 80 },
  { id: 'hearts', name: 'Corazones', group: 'Luz', blend: 'screen', amount: 70 },
  { id: 'rain', name: 'Lluvia', group: 'Clima', blend: 'screen', amount: 60 },
  { id: 'snow', name: 'Nieve', group: 'Clima', blend: 'screen', amount: 80 },
  { id: 'fog', name: 'Niebla', group: 'Clima', blend: 'screen', amount: 55 },
  { id: 'dust', name: 'Polvo y rayas', group: 'Vintage', blend: 'source-over', amount: 60 },
  { id: 'film', name: 'Película antigua', group: 'Vintage', blend: 'multiply', amount: 70 },
  { id: 'paper', name: 'Papel', group: 'Vintage', blend: 'multiply', amount: 70 },
  { id: 'grunge', name: 'Grunge', group: 'Vintage', blend: 'multiply', amount: 60 },
  { id: 'confetti', name: 'Confeti', group: 'Superposiciones', blend: 'source-over', amount: 90 },
  { id: 'dots', name: 'Lunares', group: 'Superposiciones', blend: 'soft-light', amount: 70 },
  { id: 'stripes', name: 'Rayas', group: 'Superposiciones', blend: 'soft-light', amount: 60 },
  { id: 'grid', name: 'Cuadrícula', group: 'Superposiciones', blend: 'overlay', amount: 50 },
  { id: 'halftone', name: 'Trama de puntos', group: 'Superposiciones', blend: 'multiply', amount: 45 },
];
export const textureDef = (id?: string) => TEXTURES.find((t) => t.id === id);

/** Small repeatable random generator (mulberry32). */
function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

/** Smooth noise at low resolution (scaled up by the caller): value noise, a few octaves. */
function noiseCanvas(w: number, h: number, r: () => number, octaves = 4, base = 6): HTMLCanvasElement {
  const c = canvas(w, h);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(c.width, c.height);
  const acc = new Float32Array(c.width * c.height);
  let amp = 1;
  let sum = 0;
  for (let o = 0; o < octaves; o++) {
    const g = base * 2 ** o;
    const gw = g + 2;
    const gh = Math.ceil((g * c.height) / c.width) + 2;
    const grid = new Float32Array(gw * gh).map(() => r());
    for (let y = 0; y < c.height; y++) {
      const fy = (y / c.width) * g;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < c.width; x++) {
        const fx = (x / c.width) * g;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = grid[y0 * gw + x0];
        const b = grid[y0 * gw + x0 + 1];
        const cc = grid[(y0 + 1) * gw + x0];
        const d = grid[(y0 + 1) * gw + x0 + 1];
        acc[y * c.width + x] += amp * (a + (b - a) * sx + (cc - a) * sy + (a - b - cc + d) * sx * sy);
      }
    }
    sum += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < acc.length; i++) {
    const v = Math.round((acc[i] / sum) * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Fine grain tile (repeated as a pattern). */
function grainTile(r: () => number, size = 256, contrast = 1) {
  const c = canvas(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 128 + (r() - 0.5) * 255 * contrast;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function heart(ctx: Ctx, x: number, y: number, s: number) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.35);
  ctx.bezierCurveTo(x - s, y - s * 0.3, x - s * 0.4, y - s, x, y - s * 0.4);
  ctx.bezierCurveTo(x + s * 0.4, y - s, x + s, y - s * 0.3, x, y + s * 0.35);
  ctx.fill();
}

/** Draws the texture's own layer at W × H (no blending). */
function make(t: TextureSettings, W: number, H: number): HTMLCanvasElement {
  const c = canvas(W, H);
  const ctx = c.getContext('2d')!;
  const r = rng(t.seed + 1);
  const D = Math.hypot(W, H);
  const m = Math.min(W, H);
  const ang = ((t.angle ?? 0) * Math.PI) / 180;
  // where light comes from: a point outside the edge, turned by the angle (0° = top left)
  const from = { x: W / 2 + Math.cos(ang + Math.PI * 1.25) * D * 0.55, y: H / 2 + Math.sin(ang + Math.PI * 1.25) * D * 0.55 };
  ctx.fillStyle = '#000';
  switch (t.id) {
    case 'leak-warm':
    case 'leak-cool': {
      ctx.fillRect(0, 0, W, H);
      const pal = t.id === 'leak-warm' ? ['255,120,40', '255,60,40', '255,200,80', '255,90,140'] : ['60,140,255', '120,80,255', '60,230,220', '200,120,255'];
      ctx.filter = `blur(${Math.round(m * 0.04)}px)`;
      for (let k = 0; k < 5; k++) {
        const x = from.x + (r() - 0.5) * W * 0.5;
        const y = from.y + (r() - 0.5) * H * 0.5;
        const rad = D * (0.25 + r() * 0.35);
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(${pal[k % pal.length]},0.95)`);
        g.addColorStop(0.5, `rgba(${pal[(k + 1) % pal.length]},0.45)`);
        g.addColorStop(1, `rgba(${pal[k % pal.length]},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }
      break;
    }
    case 'prism': {
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(ang + Math.PI / 5);
      ctx.filter = `blur(${Math.round(m * 0.03)}px)`;
      const w = D * 0.35;
      const g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
      const hues = ['255,0,60', '255,140,0', '255,240,0', '0,255,120', '0,160,255', '140,0,255'];
      hues.forEach((h, i) => g.addColorStop(i / (hues.length - 1), `rgba(${h},0.75)`));
      ctx.fillStyle = g;
      ctx.fillRect(-w / 2 + (r() - 0.5) * W * 0.4, -D, w, D * 2);
      ctx.restore();
      break;
    }
    case 'rays': {
      ctx.fillRect(0, 0, W, H);
      ctx.filter = `blur(${Math.round(m * 0.012)}px)`;
      const n = 16 + Math.floor(r() * 8);
      const toCentre = Math.atan2(H / 2 - from.y, W / 2 - from.x);
      for (let k = 0; k < n; k++) {
        const a = toCentre + (r() - 0.5) * 1.1;
        const spread = 0.01 + r() * 0.035;
        const len = D * (0.8 + r() * 0.6);
        const g = ctx.createRadialGradient(from.x, from.y, 0, from.x, from.y, len);
        g.addColorStop(0, `rgba(255,236,180,${0.5 + r() * 0.4})`);
        g.addColorStop(1, 'rgba(255,220,150,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(from.x + Math.cos(a - spread) * len, from.y + Math.sin(a - spread) * len);
        ctx.lineTo(from.x + Math.cos(a + spread) * len, from.y + Math.sin(a + spread) * len);
        ctx.closePath();
        ctx.fill();
      }
      const glow = ctx.createRadialGradient(from.x, from.y, 0, from.x, from.y, D * 0.6);
      glow.addColorStop(0, 'rgba(255,240,200,0.9)');
      glow.addColorStop(1, 'rgba(255,200,120,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      break;
    }
    case 'flare': {
      ctx.fillRect(0, 0, W, H);
      const src = { x: W / 2 + Math.cos(ang + Math.PI * 1.25) * m * 0.38, y: H / 2 + Math.sin(ang + Math.PI * 1.25) * m * 0.38 };
      const g = ctx.createRadialGradient(src.x, src.y, 0, src.x, src.y, m * 0.5);
      g.addColorStop(0, 'rgba(255,255,240,1)');
      g.addColorStop(0.08, 'rgba(255,230,180,0.8)');
      g.addColorStop(0.4, 'rgba(255,160,80,0.15)');
      g.addColorStop(1, 'rgba(255,140,60,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // ghosts along the line through the centre
      const dx = W / 2 - src.x;
      const dy = H / 2 - src.y;
      const ghosts = [[0.5, 0.05, '120,200,255'], [0.8, 0.02, '255,200,120'], [1.2, 0.08, '160,255,180'], [1.5, 0.03, '255,140,200'], [1.9, 0.12, '140,160,255']] as const;
      for (const [k, s, col] of ghosts) {
        const x = src.x + dx * k;
        const y = src.y + dy * k;
        const rad = m * s;
        const gg = ctx.createRadialGradient(x, y, rad * 0.6, x, y, rad);
        gg.addColorStop(0, `rgba(${col},0.28)`);
        gg.addColorStop(0.9, `rgba(${col},0.45)`);
        gg.addColorStop(1, `rgba(${col},0)`);
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      // a soft streak
      ctx.save();
      ctx.translate(src.x, src.y);
      ctx.rotate(Math.atan2(dy, dx) + Math.PI / 2);
      const st = ctx.createLinearGradient(-m * 0.6, 0, m * 0.6, 0);
      st.addColorStop(0, 'rgba(255,220,180,0)');
      st.addColorStop(0.5, 'rgba(255,240,220,0.5)');
      st.addColorStop(1, 'rgba(255,220,180,0)');
      ctx.fillStyle = st;
      ctx.fillRect(-m * 0.6, -m * 0.004, m * 1.2, m * 0.008);
      ctx.restore();
      break;
    }
    case 'bokeh':
    case 'hearts': {
      ctx.fillRect(0, 0, W, H);
      const pal = t.id === 'hearts' ? ['255,90,140', '255,150,190', '255,60,110', '255,200,220'] : ['255,210,140', '255,170,90', '255,240,200', '180,220,255', '255,140,170'];
      for (let layer = 0; layer < 2; layer++) {
        ctx.filter = `blur(${Math.round(m * (layer ? 0.004 : 0.012))}px)`;
        const n = layer ? 26 : 18;
        for (let k = 0; k < n; k++) {
          const x = r() * W;
          const y = r() * H;
          const s = m * (layer ? 0.015 + r() * 0.03 : 0.04 + r() * 0.07);
          ctx.fillStyle = `rgba(${pal[Math.floor(r() * pal.length)]},${0.3 + r() * 0.5})`;
          if (t.id === 'hearts') heart(ctx, x, y, s);
          else {
            ctx.beginPath();
            ctx.arc(x, y, s, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      break;
    }
    case 'sparkle': {
      ctx.fillRect(0, 0, W, H);
      for (let k = 0; k < 40; k++) {
        const x = r() * W;
        const y = r() * H;
        const s = m * (0.008 + Math.pow(r(), 3) * 0.05);
        const g = ctx.createRadialGradient(x, y, 0, x, y, s * 1.6);
        g.addColorStop(0, 'rgba(255,255,255,0.95)');
        g.addColorStop(1, 'rgba(255,240,210,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, s * 1.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        for (const a of [0, Math.PI / 2]) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(a + Math.PI / 4 * (r() > 0.7 ? 1 : 0));
          ctx.beginPath();
          ctx.moveTo(-s * 4, 0);
          ctx.lineTo(0, -s * 0.12);
          ctx.lineTo(s * 4, 0);
          ctx.lineTo(0, s * 0.12);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
      break;
    }
    case 'rain': {
      ctx.fillRect(0, 0, W, H);
      ctx.lineCap = 'round';
      const slant = 0.25;
      for (let k = 0; k < 900; k++) {
        const x = r() * (W + H * slant) - H * slant;
        const y = r() * H;
        const len = m * (0.02 + r() * 0.06);
        ctx.strokeStyle = `rgba(220,230,255,${0.15 + r() * 0.45})`;
        ctx.lineWidth = Math.max(1, m * (0.0008 + r() * 0.0015));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + len * slant, y + len);
        ctx.stroke();
      }
      break;
    }
    case 'snow': {
      ctx.fillRect(0, 0, W, H);
      for (let layer = 0; layer < 3; layer++) {
        ctx.filter = layer === 0 ? `blur(${Math.round(m * 0.004)}px)` : 'none';
        for (let k = 0; k < (layer === 0 ? 60 : 260); k++) {
          const s = m * (layer === 0 ? 0.008 + r() * 0.012 : 0.0015 + r() * 0.004);
          ctx.fillStyle = `rgba(255,255,255,${0.5 + r() * 0.5})`;
          ctx.beginPath();
          ctx.arc(r() * W, r() * H, s, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
    case 'fog': {
      const n = noiseCanvas(256, Math.max(8, Math.round((256 * H) / W)), r, 4, 3);
      ctx.filter = `blur(${Math.round(m * 0.01)}px) contrast(1.4)`;
      ctx.drawImage(n, 0, 0, W, H);
      ctx.filter = 'none';
      // more fog at the bottom
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, 'rgba(0,0,0,0.55)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      break;
    }
    case 'dust': {
      ctx.clearRect(0, 0, W, H);
      for (let k = 0; k < 500; k++) {
        const light = r() > 0.5;
        ctx.fillStyle = light ? `rgba(255,250,240,${0.2 + r() * 0.6})` : `rgba(20,15,10,${0.2 + r() * 0.5})`;
        const s = m * (0.0006 + Math.pow(r(), 4) * 0.004);
        ctx.beginPath();
        ctx.ellipse(r() * W, r() * H, s, s * (0.4 + r() * 0.8), r() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let k = 0; k < 7; k++) {
        const x = r() * W;
        ctx.strokeStyle = r() > 0.5 ? `rgba(255,250,240,${0.25 + r() * 0.35})` : `rgba(20,15,10,${0.25 + r() * 0.3})`;
        ctx.lineWidth = Math.max(1, m * 0.0008);
        ctx.beginPath();
        let y = r() * H * 0.3;
        ctx.moveTo(x, y);
        const end = y + H * (0.3 + r() * 0.7);
        while (y < end) {
          y += H * 0.03;
          ctx.lineTo(x + (r() - 0.5) * m * 0.004, y);
        }
        ctx.stroke();
      }
      break;
    }
    case 'film': {
      // warm paper tone + vignette + grain (multiplied)
      ctx.fillStyle = 'rgb(255,236,205)';
      ctx.fillRect(0, 0, W, H);
      const v = ctx.createRadialGradient(W / 2, H / 2, m * 0.3, W / 2, H / 2, D * 0.62);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, 'rgba(60,35,10,0.75)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 0.35;
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = ctx.createPattern(grainTile(r, 256, 0.5), 'repeat')!;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      for (let k = 0; k < 5; k++) {
        ctx.strokeStyle = `rgba(80,60,40,${0.2 + r() * 0.3})`;
        ctx.lineWidth = Math.max(1, m * 0.0007);
        const x = r() * W;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + (r() - 0.5) * m * 0.02, H);
        ctx.stroke();
      }
      break;
    }
    case 'paper': {
      ctx.fillStyle = 'rgb(250,244,232)';
      ctx.fillRect(0, 0, W, H);
      const n = noiseCanvas(192, Math.max(8, Math.round((192 * H) / W)), r, 5, 4);
      ctx.globalAlpha = 0.35;
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(n, 0, 0, W, H);
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = ctx.createPattern(grainTile(r, 256, 0.35), 'repeat')!;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      // fibres
      for (let k = 0; k < 160; k++) {
        ctx.strokeStyle = `rgba(150,130,100,${0.08 + r() * 0.15})`;
        ctx.lineWidth = Math.max(0.5, m * 0.0005);
        const x = r() * W;
        const y = r() * H;
        const a = r() * Math.PI;
        const l = m * (0.005 + r() * 0.02);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + (r() - 0.5) * l * 0.3, y + Math.sin(a) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
        ctx.stroke();
      }
      break;
    }
    case 'grunge': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      const n = noiseCanvas(160, Math.max(8, Math.round((160 * H) / W)), r, 5, 5);
      ctx.filter = 'contrast(2.2) brightness(1.25)';
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(n, 0, 0, W, H);
      ctx.filter = 'none';
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = ctx.createPattern(grainTile(r, 256, 0.6), 'repeat')!;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      break;
    }
    case 'confetti': {
      ctx.clearRect(0, 0, W, H);
      const pal = ['#ff4d6d', '#ffd166', '#06d6a0', '#118ab2', '#ef476f', '#ffffff', '#a78bfa'];
      for (let k = 0; k < 220; k++) {
        ctx.save();
        ctx.translate(r() * W, r() * H);
        ctx.rotate(r() * Math.PI);
        ctx.fillStyle = pal[Math.floor(r() * pal.length)];
        const s = m * (0.006 + r() * 0.01);
        if (r() > 0.5) ctx.fillRect(-s, -s * 0.4, s * 2, s * 0.8);
        else {
          ctx.beginPath();
          ctx.arc(0, 0, s * 0.6, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      break;
    }
    case 'dots': {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      const step = m / 14;
      for (let y = step / 2, row = 0; y < H + step; y += step, row++)
        for (let x = row % 2 ? 0 : step / 2; x < W + step; x += step) {
          ctx.beginPath();
          ctx.arc(x, y, step * 0.22, 0, Math.PI * 2);
          ctx.fill();
        }
      break;
    }
    case 'stripes': {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#fff';
      const step = m / 12;
      for (let x = -D; x < D; x += step) ctx.fillRect(x, -D, step * 0.4, D * 2);
      ctx.restore();
      break;
    }
    case 'grid': {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(1, m * 0.002);
      const step = m / 10;
      ctx.beginPath();
      for (let x = (W % step) / 2; x <= W; x += step) (ctx.moveTo(x, 0), ctx.lineTo(x, H));
      for (let y = (H % step) / 2; y <= H; y += step) (ctx.moveTo(0, y), ctx.lineTo(W, y));
      ctx.stroke();
      break;
    }
    case 'halftone': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgb(90,90,90)';
      const step = m / 70;
      for (let y = 0; y < H + step; y += step)
        for (let x = 0; x < W + step; x += step) {
          // dots grow towards one corner
          const k = Math.min(1, Math.max(0, (x / W) * 0.5 + (y / H) * 0.5));
          ctx.beginPath();
          ctx.arc(x, y, step * 0.5 * k, 0, Math.PI * 2);
          ctx.fill();
        }
      break;
    }
    default:
      ctx.clearRect(0, 0, W, H);
  }
  return c;
}

const cache = new Map<string, HTMLCanvasElement>();

/** The texture's layer for this size (made once, kept for the last few sizes). */
export function textureLayer(t: TextureSettings, W: number, H: number) {
  const key = `${t.id}|${t.seed}|${t.angle ?? 0}|${Math.round(W)}|${Math.round(H)}`;
  let c = cache.get(key);
  if (!c) {
    c = make(t, W, H);
    cache.set(key, c);
    while (cache.size > 6) cache.delete(cache.keys().next().value!);
  }
  return c;
}

/** Blends the texture over what is already drawn (the picture and its layers). */
export function drawTexture(ctx: Ctx, W: number, H: number, t: TextureSettings) {
  const def = textureDef(t.id);
  if (!def || t.amount <= 0) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, t.amount / 100);
  ctx.globalCompositeOperation = def.blend;
  ctx.drawImage(textureLayer(t, W, H), 0, 0, W, H);
  ctx.restore();
}
