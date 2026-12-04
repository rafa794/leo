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
  // ── 0.1.11: many more, same idea (all drawn by code)
  { id: 'leak-pink', name: 'Luz rosa', group: 'Luz', blend: 'screen', angled: true, amount: 65 },
  { id: 'leak-gold', name: 'Luz dorada', group: 'Luz', blend: 'screen', angled: true, amount: 65 },
  { id: 'leak-sunset', name: 'Atardecer', group: 'Luz', blend: 'screen', angled: true, amount: 65 },
  { id: 'golden-hour', name: 'Hora dorada', group: 'Luz', blend: 'soft-light', angled: true, amount: 70 },
  { id: 'rainbow', name: 'Arcoíris', group: 'Luz', blend: 'screen', angled: true, amount: 45 },
  { id: 'neon', name: 'Neón', group: 'Luz', blend: 'screen', amount: 65 },
  { id: 'disco', name: 'Discoteca', group: 'Luz', blend: 'screen', amount: 70 },
  { id: 'fairy', name: 'Guirnalda de luces', group: 'Luz', blend: 'screen', amount: 80 },
  { id: 'glitter', name: 'Purpurina', group: 'Luz', blend: 'screen', amount: 75 },
  { id: 'stars', name: 'Cielo estrellado', group: 'Luz', blend: 'screen', amount: 80 },
  { id: 'fireworks', name: 'Fuegos artificiales', group: 'Luz', blend: 'screen', amount: 80 },
  { id: 'blinds', name: 'Sombra de persiana', group: 'Luz', blend: 'multiply', angled: true, amount: 55 },
  { id: 'foliage', name: 'Sombra de hojas', group: 'Luz', blend: 'multiply', amount: 55 },
  { id: 'storm', name: 'Tormenta', group: 'Clima', blend: 'screen', amount: 65 },
  { id: 'drops', name: 'Gotas en el cristal', group: 'Clima', blend: 'source-over', amount: 70 },
  { id: 'blizzard', name: 'Ventisca', group: 'Clima', blend: 'screen', amount: 75 },
  { id: 'mist', name: 'Bruma baja', group: 'Clima', blend: 'screen', amount: 60 },
  { id: 'haze', name: 'Calima', group: 'Clima', blend: 'screen', amount: 40 },
  { id: 'lightning', name: 'Rayo', group: 'Clima', blend: 'screen', amount: 85 },
  { id: 'leaves', name: 'Hojas de otoño', group: 'Clima', blend: 'source-over', amount: 85 },
  { id: 'petals', name: 'Pétalos', group: 'Clima', blend: 'source-over', amount: 85 },
  { id: 'bubbles', name: 'Burbujas', group: 'Clima', blend: 'screen', amount: 70 },
  { id: 'smoke', name: 'Humo', group: 'Clima', blend: 'screen', amount: 55 },
  { id: 'burn', name: 'Película quemada', group: 'Vintage', blend: 'screen', angled: true, amount: 70 },
  { id: 'scratches', name: 'Rayado', group: 'Vintage', blend: 'source-over', amount: 65 },
  { id: 'sepia', name: 'Sepia', group: 'Vintage', blend: 'multiply', amount: 65 },
  { id: 'creases', name: 'Foto doblada', group: 'Vintage', blend: 'soft-light', amount: 70 },
  { id: 'vignette', name: 'Viñeta', group: 'Vintage', blend: 'multiply', amount: 60 },
  { id: 'vignette-white', name: 'Viñeta blanca', group: 'Vintage', blend: 'screen', amount: 60 },
  { id: 'vhs', name: 'VHS', group: 'Vintage', blend: 'overlay', amount: 55 },
  { id: 'kraft', name: 'Papel kraft', group: 'Vintage', blend: 'multiply', amount: 60 },
  { id: 'watercolor', name: 'Papel de acuarela', group: 'Vintage', blend: 'multiply', amount: 60 },
  { id: 'canvas', name: 'Lienzo', group: 'Vintage', blend: 'multiply', amount: 55 },
  { id: 'crumpled', name: 'Papel arrugado', group: 'Vintage', blend: 'soft-light', amount: 75 },
  { id: 'newsprint', name: 'Periódico', group: 'Vintage', blend: 'multiply', amount: 60 },
  { id: 'checker', name: 'Cuadros', group: 'Superposiciones', blend: 'soft-light', amount: 55 },
  { id: 'plaid', name: 'Tartán', group: 'Superposiciones', blend: 'soft-light', amount: 60 },
  { id: 'diamonds', name: 'Rombos', group: 'Superposiciones', blend: 'soft-light', amount: 55 },
  { id: 'waves', name: 'Ondas', group: 'Superposiciones', blend: 'soft-light', amount: 55 },
  { id: 'zigzag', name: 'Zigzag', group: 'Superposiciones', blend: 'soft-light', amount: 55 },
  { id: 'hexagons', name: 'Hexágonos', group: 'Superposiciones', blend: 'overlay', amount: 45 },
  { id: 'heart-pattern', name: 'Corazoncitos', group: 'Superposiciones', blend: 'soft-light', amount: 60 },
  { id: 'star-pattern', name: 'Estrellitas', group: 'Superposiciones', blend: 'soft-light', amount: 60 },
  { id: 'scanlines', name: 'Líneas de pantalla', group: 'Superposiciones', blend: 'multiply', amount: 45 },
  { id: 'mesh', name: 'Malla', group: 'Superposiciones', blend: 'multiply', amount: 50 },
  { id: 'wood', name: 'Madera', group: 'Superposiciones', blend: 'multiply', amount: 55 },
  { id: 'marble', name: 'Mármol', group: 'Superposiciones', blend: 'multiply', amount: 50 },
  { id: 'concrete', name: 'Hormigón', group: 'Superposiciones', blend: 'multiply', amount: 55 },
  { id: 'brick', name: 'Ladrillo', group: 'Superposiciones', blend: 'multiply', amount: 50 },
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
      if (!makeMore(t.id, ctx, W, H, r, m, D, ang, from)) ctx.clearRect(0, 0, W, H);
  }
  return c;
}

function star(ctx: Ctx, x: number, y: number, s: number) {
  ctx.beginPath();
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5, rr = k % 2 ? s * 0.45 : s;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
}

/** A soft coloured light leak from `from` with the given palette (r,g,b strings). */
function leak(ctx: Ctx, W: number, H: number, r: () => number, m: number, D: number, from: { x: number; y: number }, pal: string[]) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.filter = `blur(${Math.round(m * 0.04)}px)`;
  for (let k = 0; k < 5; k++) {
    const x = from.x + (r() - 0.5) * W * 0.5, y = from.y + (r() - 0.5) * H * 0.5, rad = D * (0.25 + r() * 0.35);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, `rgba(${pal[k % pal.length]},0.95)`);
    g.addColorStop(0.5, `rgba(${pal[(k + 1) % pal.length]},0.45)`);
    g.addColorStop(1, `rgba(${pal[k % pal.length]},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.filter = 'none';
}

/** Grey (neutral for soft-light / overlay) with white shapes drawn by `draw`. */
function greyWith(ctx: Ctx, W: number, H: number, draw: () => void) {
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = ctx.strokeStyle = '#fff';
  draw();
}

/** Noise scaled up to the layer with a CSS filter (for paper, marble, smoke…). */
function noiseOver(ctx: Ctx, W: number, H: number, r: () => number, res: number, octaves: number, base: number, filter: string) {
  const n = noiseCanvas(res, Math.max(8, Math.round((res * H) / W)), r, octaves, base);
  ctx.filter = filter;
  ctx.drawImage(n, 0, 0, W, H);
  ctx.filter = 'none';
}

/** The textures added in 0.1.11. Returns false for an unknown id. */
function makeMore(id: string, ctx: Ctx, W: number, H: number, r: () => number, m: number, D: number, ang: number, from: { x: number; y: number }): boolean {
  switch (id) {
    case 'leak-pink':
      leak(ctx, W, H, r, m, D, from, ['255,80,170', '255,140,200', '230,60,255', '255,180,220']);
      return true;
    case 'leak-gold':
      leak(ctx, W, H, r, m, D, from, ['255,190,60', '255,220,120', '255,160,40', '255,235,170']);
      return true;
    case 'leak-sunset':
      leak(ctx, W, H, r, m, D, from, ['255,110,50', '200,60,160', '255,170,70', '120,60,200']);
      return true;
    case 'golden-hour': {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, W, H);
      const g = ctx.createRadialGradient(from.x, from.y, 0, from.x, from.y, D * 1.1);
      g.addColorStop(0, 'rgba(255,190,90,1)');
      g.addColorStop(0.6, 'rgba(230,140,70,0.6)');
      g.addColorStop(1, 'rgba(80,50,90,0.7)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'rainbow': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      const cx = from.x + (W / 2 - from.x) * 0.3, cy = H * 1.05, R = D * 0.62, band = m * 0.12;
      ctx.filter = `blur(${Math.round(m * 0.02)}px)`;
      const hues = ['255,40,40', '255,140,0', '255,235,0', '40,220,80', '40,140,255', '140,60,255'];
      hues.forEach((h, i) => {
        ctx.strokeStyle = `rgba(${h},0.55)`;
        ctx.lineWidth = band / hues.length + 1;
        ctx.beginPath();
        ctx.arc(cx, cy, R - (i * band) / hues.length, Math.PI, Math.PI * 2);
        ctx.stroke();
      });
      ctx.filter = 'none';
      return true;
    }
    case 'neon': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      for (const [x, col] of [[0, '255,40,200'], [W, '40,220,255']] as const) {
        const g = ctx.createRadialGradient(x, H * (0.3 + r() * 0.4), 0, x, H / 2, D * 0.6);
        g.addColorStop(0, `rgba(${col},0.95)`);
        g.addColorStop(1, `rgba(${col},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }
      return true;
    }
    case 'disco': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.filter = `blur(${Math.round(m * 0.006)}px)`;
      const pal = ['255,60,60', '60,255,120', '80,120,255', '255,220,60', '255,80,220', '60,230,255'];
      for (let k = 0; k < 45; k++) {
        ctx.fillStyle = `rgba(${pal[Math.floor(r() * pal.length)]},${0.35 + r() * 0.5})`;
        ctx.beginPath();
        ctx.arc(r() * W, r() * H, m * (0.01 + r() * 0.03), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.filter = 'none';
      return true;
    }
    case 'fairy': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      for (let s = 0; s < 2; s++) {
        const y0 = H * (0.15 + s * 0.55 + r() * 0.1), sag = H * (0.08 + r() * 0.08);
        for (let k = 0; k <= 22; k++) {
          const u = k / 22, x = u * W, y = y0 + Math.sin(u * Math.PI) * sag;
          const rad = m * (0.012 + r() * 0.012);
          const g = ctx.createRadialGradient(x, y, 0, x, y, rad * 3);
          g.addColorStop(0, 'rgba(255,240,190,1)');
          g.addColorStop(0.25, 'rgba(255,200,110,0.7)');
          g.addColorStop(1, 'rgba(255,170,80,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, rad * 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      return true;
    }
    case 'glitter': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      const pal = ['255,255,255', '255,220,150', '255,180,220', '180,220,255'];
      for (let k = 0; k < 1500; k++) {
        ctx.fillStyle = `rgba(${pal[Math.floor(r() * pal.length)]},${0.2 + r() * 0.8})`;
        const s = m * (0.0012 + Math.pow(r(), 5) * 0.006);
        ctx.fillRect(r() * W, r() * H, s, s);
      }
      return true;
    }
    case 'stars': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      for (let k = 0; k < 700; k++) {
        ctx.fillStyle = `rgba(255,255,255,${0.2 + r() * 0.7})`;
        ctx.beginPath();
        ctx.arc(r() * W, r() * H, m * (0.0006 + Math.pow(r(), 6) * 0.004), 0, Math.PI * 2);
        ctx.fill();
      }
      for (let k = 0; k < 8; k++) {
        const x = r() * W, y = r() * H, s = m * (0.004 + r() * 0.006);
        const g = ctx.createRadialGradient(x, y, 0, x, y, s * 4);
        g.addColorStop(0, 'rgba(255,255,255,0.95)');
        g.addColorStop(1, 'rgba(200,220,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, s * 4, 0, Math.PI * 2);
        ctx.fill();
      }
      return true;
    }
    case 'fireworks': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.lineCap = 'round';
      const pal = ['255,80,80', '255,210,80', '120,200,255', '200,120,255', '120,255,160', '255,140,220'];
      for (let b = 0; b < 4; b++) {
        const cx = W * (0.15 + r() * 0.7), cy = H * (0.1 + r() * 0.45), R = m * (0.12 + r() * 0.12), col = pal[Math.floor(r() * pal.length)];
        for (let k = 0; k < 60; k++) {
          const a = (k / 60) * Math.PI * 2 + r() * 0.05, l = R * (0.6 + r() * 0.4);
          const g = ctx.createLinearGradient(cx, cy, cx + Math.cos(a) * l, cy + Math.sin(a) * l);
          g.addColorStop(0, `rgba(${col},0)`);
          g.addColorStop(1, `rgba(${col},0.9)`);
          ctx.strokeStyle = g;
          ctx.lineWidth = Math.max(1, m * 0.0025);
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * l * 0.2, cy + Math.sin(a) * l * 0.2);
          ctx.lineTo(cx + Math.cos(a) * l, cy + Math.sin(a) * l + l * 0.08);
          ctx.stroke();
        }
      }
      return true;
    }
    case 'blinds': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(ang + Math.PI / 6);
      ctx.filter = `blur(${Math.round(m * 0.012)}px)`;
      ctx.fillStyle = 'rgba(40,30,30,0.85)';
      const step = m / 9;
      for (let y = -D; y < D; y += step) ctx.fillRect(-D, y, D * 2, step * 0.45);
      ctx.restore();
      ctx.filter = 'none';
      return true;
    }
    case 'foliage': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'multiply';
      noiseOver(ctx, W, H, r, 128, 4, 5, `blur(${Math.round(m * 0.008)}px) contrast(3.5) brightness(1.3) sepia(0.4)`);
      ctx.globalCompositeOperation = 'source-over';
      return true;
    }
    case 'storm': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.lineCap = 'round';
      const slant = 0.4;
      for (let k = 0; k < 1600; k++) {
        const x = r() * (W + H * slant) - H * slant, y = r() * H, len = m * (0.05 + r() * 0.1);
        ctx.strokeStyle = `rgba(210,220,240,${0.12 + r() * 0.4})`;
        ctx.lineWidth = Math.max(1, m * (0.0008 + r() * 0.0016));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + len * slant, y + len);
        ctx.stroke();
      }
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, 'rgba(120,130,150,0.35)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'drops': {
      ctx.clearRect(0, 0, W, H);
      for (let k = 0; k < 160; k++) {
        const x = r() * W, y = r() * H, s = m * (0.004 + Math.pow(r(), 3) * 0.02);
        const g = ctx.createRadialGradient(x - s * 0.3, y - s * 0.3, s * 0.1, x, y, s);
        g.addColorStop(0, 'rgba(255,255,255,0.75)');
        g.addColorStop(0.5, 'rgba(255,255,255,0.08)');
        g.addColorStop(0.9, 'rgba(0,0,0,0.25)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(x, y, s, s * (1 + r() * 0.3), 0, 0, Math.PI * 2);
        ctx.fill();
      }
      return true;
    }
    case 'blizzard': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.lineCap = 'round';
      for (let k = 0; k < 900; k++) {
        const x = r() * W, y = r() * H, len = m * (0.005 + r() * 0.03);
        ctx.strokeStyle = `rgba(255,255,255,${0.3 + r() * 0.6})`;
        ctx.lineWidth = Math.max(1, m * (0.002 + r() * 0.004));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + len, y + len * 0.35);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(220,230,240,0.18)';
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'mist': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      noiseOver(ctx, W, H, r, 200, 4, 3, `blur(${Math.round(m * 0.015)}px) contrast(1.3)`);
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.6)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'haze': {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, 'rgb(150,130,100)');
      g.addColorStop(1, 'rgb(90,75,55)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'lightning': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      const bolt = (x: number, y: number, len: number, width: number, depth: number) => {
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x, y);
        let px = x, py = y;
        const steps = 14;
        for (let k = 0; k < steps; k++) {
          px += (r() - 0.5) * len * 0.18;
          py += len / steps;
          ctx.lineTo(px, py);
          if (depth && r() < 0.18) {
            ctx.stroke();
            bolt(px, py, len * 0.4, width * 0.5, depth - 1);
            ctx.lineWidth = width;
            ctx.beginPath();
            ctx.moveTo(px, py);
          }
        }
        ctx.stroke();
      };
      ctx.strokeStyle = 'rgba(220,230,255,0.95)';
      ctx.shadowColor = 'rgba(160,190,255,1)';
      ctx.shadowBlur = m * 0.03;
      bolt(W * (0.3 + r() * 0.4), 0, H * 0.85, Math.max(1.5, m * 0.004), 2);
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(120,140,200,0.15)';
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'leaves':
    case 'petals': {
      ctx.clearRect(0, 0, W, H);
      const pal = id === 'leaves' ? ['#c2410c', '#ea580c', '#b45309', '#a16207', '#7c2d12', '#d97706'] : ['#fbcfe8', '#f9a8d4', '#fce7f3', '#f472b6', '#ffe4ef'];
      for (let k = 0; k < (id === 'leaves' ? 70 : 120); k++) {
        ctx.save();
        ctx.translate(r() * W, r() * H);
        ctx.rotate(r() * Math.PI * 2);
        const s = m * (id === 'leaves' ? 0.015 + r() * 0.025 : 0.008 + r() * 0.012);
        ctx.globalAlpha = 0.75 + r() * 0.25;
        ctx.fillStyle = pal[Math.floor(r() * pal.length)];
        ctx.beginPath();
        if (id === 'leaves') {
          ctx.moveTo(0, -s);
          ctx.quadraticCurveTo(s * 0.8, 0, 0, s);
          ctx.quadraticCurveTo(-s * 0.8, 0, 0, -s);
        } else ctx.ellipse(0, 0, s, s * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      return true;
    }
    case 'bubbles': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      for (let k = 0; k < 40; k++) {
        const x = r() * W, y = r() * H, s = m * (0.015 + Math.pow(r(), 2) * 0.06);
        ctx.strokeStyle = `rgba(200,230,255,${0.3 + r() * 0.4})`;
        ctx.lineWidth = Math.max(1, s * 0.06);
        ctx.beginPath();
        ctx.arc(x, y, s, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.beginPath();
        ctx.ellipse(x - s * 0.4, y - s * 0.4, s * 0.18, s * 0.1, -0.7, 0, Math.PI * 2);
        ctx.fill();
      }
      return true;
    }
    case 'smoke': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      noiseOver(ctx, W, H, r, 160, 5, 4, `blur(${Math.round(m * 0.01)}px) contrast(2.4) brightness(0.8)`);
      return true;
    }
    case 'burn': {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.filter = `blur(${Math.round(m * 0.03)}px)`;
      for (let k = 0; k < 4; k++) {
        const x = from.x + (r() - 0.5) * W * 0.3, y = from.y + (r() - 0.5) * H * 0.3, R = D * (0.3 + r() * 0.25);
        const g = ctx.createRadialGradient(x, y, 0, x, y, R);
        g.addColorStop(0, 'rgba(255,250,220,1)');
        g.addColorStop(0.3, 'rgba(255,170,40,0.9)');
        g.addColorStop(0.6, 'rgba(220,40,20,0.6)');
        g.addColorStop(1, 'rgba(120,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }
      ctx.filter = 'none';
      return true;
    }
    case 'scratches': {
      ctx.clearRect(0, 0, W, H);
      for (let k = 0; k < 40; k++) {
        const x = r() * W;
        ctx.strokeStyle = r() > 0.4 ? `rgba(255,250,240,${0.25 + r() * 0.45})` : `rgba(20,15,10,${0.25 + r() * 0.4})`;
        ctx.lineWidth = Math.max(1, m * (0.0006 + r() * 0.001));
        ctx.beginPath();
        let y = r() * H * 0.5;
        ctx.moveTo(x, y);
        const end = y + H * (0.2 + r() * 0.8);
        let xx = x;
        while (y < end) {
          y += H * 0.02;
          xx += (r() - 0.5) * m * 0.003;
          ctx.lineTo(xx, y);
        }
        ctx.stroke();
      }
      for (let k = 0; k < 900; k++) {
        ctx.fillStyle = r() > 0.5 ? `rgba(255,250,240,${0.2 + r() * 0.5})` : `rgba(20,15,10,${0.2 + r() * 0.4})`;
        ctx.fillRect(r() * W, r() * H, Math.max(1, m * 0.0012), Math.max(1, m * 0.0012));
      }
      return true;
    }
    case 'sepia': {
      ctx.fillStyle = 'rgb(240,210,160)';
      ctx.fillRect(0, 0, W, H);
      const v = ctx.createRadialGradient(W / 2, H / 2, m * 0.35, W / 2, H / 2, D * 0.62);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, 'rgba(90,55,20,0.6)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'creases': {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, W, H);
      ctx.filter = `blur(${Math.max(1, Math.round(m * 0.003))}px)`;
      const fold = (x0: number, y0: number, x1: number, y1: number) => {
        for (const [off, col] of [[-1, 'rgba(255,255,255,0.8)'], [1, 'rgba(0,0,0,0.6)']] as const) {
          ctx.strokeStyle = col;
          ctx.lineWidth = Math.max(1, m * 0.004);
          ctx.beginPath();
          ctx.moveTo(x0 + off * m * 0.003, y0);
          ctx.lineTo(x1 + off * m * 0.003, y1);
          ctx.stroke();
        }
      };
      fold(W * (0.3 + r() * 0.4), 0, W * (0.3 + r() * 0.4), H);
      fold(0, H * (0.3 + r() * 0.4), W, H * (0.3 + r() * 0.4));
      ctx.filter = 'none';
      return true;
    }
    case 'vignette':
    case 'vignette-white': {
      const dark = id === 'vignette';
      ctx.fillStyle = dark ? '#fff' : '#000';
      ctx.fillRect(0, 0, W, H);
      const v = ctx.createRadialGradient(W / 2, H / 2, m * 0.3, W / 2, H / 2, D * 0.6);
      v.addColorStop(0, dark ? 'rgba(255,255,255,0)' : 'rgba(0,0,0,0)');
      v.addColorStop(1, dark ? 'rgba(0,0,0,0.95)' : 'rgba(255,255,255,0.95)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, W, H);
      return true;
    }
    case 'vhs':
      greyWith(ctx, W, H, () => {
        for (let y = 0; y < H; y += Math.max(2, m * 0.004)) {
          ctx.fillStyle = 'rgba(0,0,0,0.35)';
          ctx.fillRect(0, y, W, Math.max(1, m * 0.0015));
        }
        for (let k = 0; k < 6; k++) {
          const y = r() * H, h = m * (0.005 + r() * 0.02);
          ctx.fillStyle = `rgba(${r() > 0.5 ? '255,80,200' : '80,220,255'},0.35)`;
          ctx.fillRect(0, y, W, h);
        }
      });
      return true;
    case 'kraft': {
      ctx.fillStyle = 'rgb(205,165,115)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = ctx.createPattern(grainTile(r, 256, 0.6), 'repeat')!;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 0.3;
      noiseOver(ctx, W, H, r, 160, 4, 5, 'none');
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      return true;
    }
    case 'watercolor': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.55;
      noiseOver(ctx, W, H, r, 220, 5, 6, 'contrast(1.6) brightness(1.15)');
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = ctx.createPattern(grainTile(r, 256, 0.45), 'repeat')!;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      return true;
    }
    case 'canvas': {
      ctx.fillStyle = 'rgb(245,240,228)';
      ctx.fillRect(0, 0, W, H);
      const step = Math.max(2, m * 0.006);
      ctx.fillStyle = 'rgba(120,100,70,0.22)';
      for (let y = 0; y < H; y += step * 2) ctx.fillRect(0, y, W, step * 0.8);
      ctx.fillStyle = 'rgba(120,100,70,0.16)';
      for (let x = 0; x < W; x += step * 2) ctx.fillRect(x, 0, step * 0.8, H);
      return true;
    }
    case 'crumpled': {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, W, H);
      noiseOver(ctx, W, H, r, 96, 3, 7, 'contrast(2.6)');
      ctx.globalAlpha = 0.5;
      noiseOver(ctx, W, H, r, 256, 2, 14, 'contrast(1.8)');
      ctx.globalAlpha = 1;
      return true;
    }
    case 'newsprint': {
      ctx.fillStyle = 'rgb(238,228,205)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(60,55,50,0.35)';
      const step = m / 90;
      for (let y = 0; y < H + step; y += step)
        for (let x = (Math.round(y / step) % 2) * step * 0.5; x < W + step; x += step) {
          ctx.beginPath();
          ctx.arc(x, y, step * 0.28, 0, Math.PI * 2);
          ctx.fill();
        }
      return true;
    }
    case 'checker':
      greyWith(ctx, W, H, () => {
        const s = m / 10;
        for (let y = 0, i = 0; y < H; y += s, i++) for (let x = (i % 2) * s; x < W; x += s * 2) ctx.fillRect(x, y, s, s);
      });
      return true;
    case 'plaid':
      greyWith(ctx, W, H, () => {
        const s = m / 6;
        ctx.globalAlpha = 0.45;
        for (let x = 0; x < W; x += s) (ctx.fillRect(x, 0, s * 0.35, H), ctx.fillRect(x + s * 0.55, 0, s * 0.06, H));
        for (let y = 0; y < H; y += s) (ctx.fillRect(0, y, W, s * 0.35), ctx.fillRect(0, y + s * 0.55, W, s * 0.06));
        ctx.globalAlpha = 1;
      });
      return true;
    case 'diamonds':
      greyWith(ctx, W, H, () => {
        const s = m / 8;
        for (let y = 0, i = 0; y < H + s; y += s / 2, i++)
          for (let x = (i % 2) * (s / 2); x < W + s; x += s) {
            ctx.beginPath();
            ctx.moveTo(x, y - s * 0.22);
            ctx.lineTo(x + s * 0.22, y);
            ctx.lineTo(x, y + s * 0.22);
            ctx.lineTo(x - s * 0.22, y);
            ctx.fill();
          }
      });
      return true;
    case 'waves':
    case 'zigzag':
      greyWith(ctx, W, H, () => {
        const s = m / 12;
        ctx.lineWidth = s * 0.3;
        for (let y = 0; y < H + s; y += s) {
          ctx.beginPath();
          for (let x = 0; x <= W + s; x += s / 4) {
            const yy = id === 'waves' ? y + Math.sin((x / s) * Math.PI) * s * 0.25 : y + ((Math.round(x / (s / 4)) % 4) < 2 ? -1 : 1) * s * 0.2;
            if (x === 0) ctx.moveTo(x, yy);
            else ctx.lineTo(x, yy);
          }
          ctx.stroke();
        }
      });
      return true;
    case 'hexagons':
      greyWith(ctx, W, H, () => {
        const s = m / 14;
        ctx.lineWidth = Math.max(1, m * 0.002);
        const hx = s * Math.sqrt(3);
        for (let y = 0, i = 0; y < H + s * 2; y += s * 1.5, i++)
          for (let x = (i % 2) * (hx / 2); x < W + hx; x += hx) {
            ctx.beginPath();
            for (let k = 0; k < 6; k++) ctx.lineTo(x + Math.cos(Math.PI / 6 + (k * Math.PI) / 3) * s, y + Math.sin(Math.PI / 6 + (k * Math.PI) / 3) * s);
            ctx.closePath();
            ctx.stroke();
          }
      });
      return true;
    case 'heart-pattern':
    case 'star-pattern':
      greyWith(ctx, W, H, () => {
        const s = m / 9;
        for (let y = s / 2, i = 0; y < H + s; y += s, i++)
          for (let x = (i % 2 ? s / 2 : 0) + s / 4; x < W + s; x += s) id === 'heart-pattern' ? heart(ctx, x, y, s * 0.22) : star(ctx, x, y, s * 0.22);
      });
      return true;
    case 'scanlines': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      const step = Math.max(2, m * 0.005);
      for (let y = 0; y < H; y += step) ctx.fillRect(0, y, W, step * 0.45);
      return true;
    }
    case 'mesh': {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(30,30,30,0.7)';
      ctx.lineWidth = Math.max(1, m * 0.003);
      const s = m / 18;
      ctx.beginPath();
      for (let k = -H; k < W + H; k += s) (ctx.moveTo(k, 0), ctx.lineTo(k + H, H), ctx.moveTo(k, H), ctx.lineTo(k + H, 0));
      ctx.stroke();
      return true;
    }
    case 'wood': {
      ctx.fillStyle = 'rgb(222,184,135)';
      ctx.fillRect(0, 0, W, H);
      ctx.lineWidth = Math.max(1, m * 0.002);
      for (let k = 0; k < 70; k++) {
        ctx.strokeStyle = `rgba(110,70,35,${0.15 + r() * 0.3})`;
        const x0 = r() * W;
        ctx.beginPath();
        for (let y = 0; y <= H; y += H / 40) {
          const x = x0 + Math.sin(y / (H * 0.12) + k) * m * 0.01 + Math.sin(y / (H * 0.03)) * m * 0.002;
          if (y === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      return true;
    }
    case 'marble': {
      ctx.fillStyle = 'rgb(245,243,240)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'multiply';
      noiseOver(ctx, W, H, r, 200, 5, 3, 'contrast(1.4) brightness(1.2) grayscale(1)');
      ctx.globalCompositeOperation = 'source-over';
      for (let k = 0; k < 9; k++) {
        ctx.strokeStyle = `rgba(110,110,120,${0.2 + r() * 0.3})`;
        ctx.lineWidth = Math.max(1, m * (0.001 + r() * 0.003));
        ctx.beginPath();
        let x = r() * W, y = 0;
        ctx.moveTo(x, y);
        while (y < H) {
          y += H * 0.04;
          x += (r() - 0.45) * m * 0.05;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      return true;
    }
    case 'concrete': {
      ctx.fillStyle = 'rgb(200,198,192)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'multiply';
      noiseOver(ctx, W, H, r, 180, 5, 6, 'contrast(1.6) brightness(1.15)');
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = ctx.createPattern(grainTile(r, 256, 0.7), 'repeat')!;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      return true;
    }
    case 'brick': {
      ctx.fillStyle = 'rgb(235,225,215)';
      ctx.fillRect(0, 0, W, H);
      const bh = m / 14, bw = bh * 2.2;
      for (let y = 0, i = 0; y < H; y += bh, i++)
        for (let x = (i % 2) * (-bw / 2); x < W; x += bw) {
          ctx.fillStyle = `rgb(${170 + Math.floor(r() * 40)},${90 + Math.floor(r() * 30)},${70 + Math.floor(r() * 20)})`;
          ctx.fillRect(x + bh * 0.06, y + bh * 0.06, bw - bh * 0.12, bh - bh * 0.12);
        }
      return true;
    }
  }
  return false;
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
