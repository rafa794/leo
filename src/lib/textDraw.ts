import type { Clip, TextClip, TextStyle } from '../types';
import { fontsReady, fontWeight, notifyLoaded, requestFont } from './fonts';
import { animState, effectAlgo, isLight, type AnimState } from './textStyles';
import { recipeOf, type BgShape, type Col, type Layer } from './textRecipes';
import { capBack, drawCap, isLineKind, shapePath } from './shapes';
import { newCanvas } from './canvas';

/**
 * Draws a text clip: font, colours, stroke, glow, shadow, background, curve, the "Efectos", the "Burbujas" and the
 * animations. Used by the preview, the export and the thumbnails of the text panels (same picture everywhere).
 * Everything is canvas 2D (no WebGL, no images): cheap enough for any phone.
 */

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface TextHit {
  clipId: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

/** "May./min.": TT / tt / Tt (older texts: the uppercase switch). */
export function applyCase(text: string, s: TextStyle) {
  const c = s.case ?? (s.uppercase ? 'upper' : undefined);
  if (c === 'upper') return text.toUpperCase();
  if (c === 'lower') return text.toLowerCase();
  if (c === 'title') return text.toLowerCase().replace(/(^|[\s¿¡"«(-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  return text;
}

export function fontString(clip: TextClip, px: number) {
  const s = clip.style;
  return `${s.italic ? 'italic ' : ''}${fontWeight(s.fontFamily, s.bold)} ${px}px "${s.fontFamily}", sans-serif`;
}

function wrapLines(ctx: Ctx, text: string, maxW: number) {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxW && line) {
        out.push(line);
        line = w;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

/* letters of a line with their place (measured with the prefix, so kerning is kept) */
type Glyph = { ch: string; x: number; w: number };
const glyphCache = new Map<string, Glyph[]>();
function glyphsOf(ctx: Ctx, line: string, ls: number): Glyph[] {
  const key = `${ctx.font}|${ls}|${line}`;
  const hit = glyphCache.get(key);
  if (hit) return hit;
  const chars = Array.from(line);
  const out: Glyph[] = [];
  let prev = 0;
  let acc = '';
  for (const ch of chars) {
    acc += ch;
    const end = ctx.measureText(acc).width;
    out.push({ ch, x: prev, w: end - prev });
    prev = end;
  }
  if (glyphCache.size > 400) glyphCache.clear();
  glyphCache.set(key, out);
  return out;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const noise = (x: number) => {
  const s = Math.sin(x * 127.1 + 3.7) * 43758.5453;
  return s - Math.floor(s);
};
function withAlpha(hex: string, a: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m || a >= 1) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${clamp(a, 0, 1)})`;
}
function mixWhite(hex: string, k: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (c: number) => Math.round(c + (255 - c) * k);
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/* ---------------- shapes behind the text ("Burbujas") ---------------- */

function bubblePaths(id: string, w: number, h: number, px: number): { main: Path2D[]; dark?: Path2D[] } {
  const P = () => new Path2D();
  const W2 = w / 2;
  const H2 = h / 2;
  switch (id) {
    case 'speech': {
      const b = P();
      b.roundRect(-W2 - px * 0.25, -H2 - px * 0.2, w + px * 0.5, h + px * 0.4, px * 0.45);
      const t = P();
      t.moveTo(-W2 * 0.45, H2 + px * 0.1);
      t.lineTo(-W2 * 0.75, H2 + px * 0.95);
      t.lineTo(-W2 * 0.05, H2 + px * 0.1);
      t.closePath();
      return { main: [b, t] };
    }
    case 'oval': {
      const b = P();
      b.ellipse(0, 0, W2 * 1.22 + px * 0.3, H2 * 1.45 + px * 0.35, 0, 0, Math.PI * 2);
      const t = P();
      t.moveTo(-W2 * 0.35, H2 * 1.2);
      t.lineTo(-W2 * 0.85, H2 * 1.4 + px * 1.0);
      t.lineTo(W2 * 0.05, H2 * 1.3);
      t.closePath();
      return { main: [b, t] };
    }
    case 'thought': {
      const rx = W2 * 1.15 + px * 0.35;
      const ry = H2 * 1.35 + px * 0.35;
      const out: Path2D[] = [];
      const core = P();
      core.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      out.push(core);
      const k = Math.max(8, Math.round((rx + ry) / (px * 0.55)));
      for (let i = 0; i < k; i++) {
        const a = (i / k) * Math.PI * 2;
        const c = P();
        c.arc(Math.cos(a) * rx, Math.sin(a) * ry, px * (0.42 + 0.12 * noise(i)), 0, Math.PI * 2);
        out.push(c);
      }
      for (const [x, y, r] of [
        [-rx * 0.55, ry + px * 0.55, px * 0.28],
        [-rx * 0.75, ry + px * 1.05, px * 0.17],
      ]) {
        const c = P();
        c.arc(x, y, r, 0, Math.PI * 2);
        out.push(c);
      }
      return { main: out };
    }
    case 'shout': {
      const b = P();
      const n = 18;
      for (let i = 0; i < n * 2; i++) {
        const a = (i / (n * 2)) * Math.PI * 2;
        const outer = i % 2 === 0;
        const j = 0.85 + 0.3 * noise(i);
        const rx = (outer ? W2 * 1.45 + px * 0.9 : W2 * 1.12 + px * 0.3) * (outer ? j : 1);
        const ry = (outer ? H2 * 1.9 + px * 0.9 : H2 * 1.3 + px * 0.3) * (outer ? j : 1);
        if (i === 0) b.moveTo(Math.cos(a) * rx, Math.sin(a) * ry);
        else b.lineTo(Math.cos(a) * rx, Math.sin(a) * ry);
      }
      b.closePath();
      return { main: [b] };
    }
    case 'rect': {
      const b = P();
      b.rect(-W2 - px * 0.3, -H2 - px * 0.2, w + px * 0.6, h + px * 0.4);
      return { main: [b] };
    }
    case 'pill': {
      const b = P();
      const hh = h + px * 0.3;
      b.roundRect(-W2 - px * 0.5, -hh / 2, w + px, hh, hh / 2);
      return { main: [b] };
    }
    case 'tag': {
      const b = P();
      const x0 = -W2 - px * 0.25;
      const x1 = W2 + px * 0.35;
      const y0 = -H2 - px * 0.15;
      const y1 = H2 + px * 0.15;
      b.moveTo(x0, y0);
      b.lineTo(x1, y0);
      b.lineTo(x1, y1);
      b.lineTo(x0, y1);
      b.lineTo(x0 - (y1 - y0) / 2, 0);
      b.closePath();
      const hole = P();
      hole.arc(x0 - px * 0.05, 0, px * 0.12, 0, Math.PI * 2);
      return { main: [b], dark: [hole] };
    }
    case 'ribbon': {
      const y0 = -H2 - px * 0.15;
      const y1 = H2 + px * 0.15;
      const x0 = -W2 - px * 0.4;
      const x1 = W2 + px * 0.4;
      const tail = (dir: 1 | -1) => {
        const t = P();
        const xa = dir > 0 ? x1 - px * 0.2 : x0 + px * 0.2;
        const xb = xa + dir * px * 1.2;
        t.moveTo(xa, y0 + px * 0.3);
        t.lineTo(xb, y0 + px * 0.3);
        t.lineTo(xb - dir * px * 0.4, (y0 + y1) / 2 + px * 0.3);
        t.lineTo(xb, y1 + px * 0.3);
        t.lineTo(xa, y1 + px * 0.3);
        t.closePath();
        return t;
      };
      const b = P();
      b.rect(x0, y0, x1 - x0, y1 - y0);
      return { main: [b], dark: [tail(1), tail(-1)] };
    }
    case 'paper': {
      const b = P();
      const x0 = -W2 - px * 0.5;
      const x1 = W2 + px * 0.5;
      const y0 = -H2 - px * 0.35;
      const y1 = H2 + px * 0.35;
      const steps = Math.max(6, Math.round((x1 - x0) / (px * 0.25)));
      b.moveTo(x0, y0);
      for (let i = 1; i <= steps; i++) b.lineTo(x0 + ((x1 - x0) * i) / steps, y0 + (noise(i) - 0.5) * px * 0.18);
      b.lineTo(x1, y1);
      for (let i = steps - 1; i >= 0; i--) b.lineTo(x0 + ((x1 - x0) * i) / steps, y1 + (noise(i + 50) - 0.5) * px * 0.18);
      b.closePath();
      return { main: [b] };
    }
    case 'note': {
      const s = Math.max(w + px * 0.8, h + px * 0.8);
      const x0 = -s / 2;
      const y0 = -Math.max(h + px * 0.8, s * 0.8) / 2;
      const hh = -y0 * 2;
      const f = px * 0.6;
      const b = P();
      b.moveTo(x0, y0);
      b.lineTo(x0 + s, y0);
      b.lineTo(x0 + s, y0 + hh - f);
      b.lineTo(x0 + s - f, y0 + hh);
      b.lineTo(x0, y0 + hh);
      b.closePath();
      const fold = P();
      fold.moveTo(x0 + s, y0 + hh - f);
      fold.lineTo(x0 + s - f, y0 + hh - f);
      fold.lineTo(x0 + s - f, y0 + hh);
      fold.closePath();
      return { main: [b], dark: [fold] };
    }
    case 'circle': {
      const b = P();
      b.arc(0, 0, Math.max(W2 + px * 0.5, H2 + px * 0.5) * 1.08, 0, Math.PI * 2);
      return { main: [b] };
    }
    case 'arrow': {
      const b = P();
      const x0 = -W2 - px * 0.35;
      const x1 = W2 + px * 0.2;
      const y0 = -H2 - px * 0.15;
      const y1 = H2 + px * 0.15;
      const head = (y1 - y0) * 0.75;
      b.moveTo(x0, y0);
      b.lineTo(x1, y0);
      b.lineTo(x1, y0 - px * 0.3);
      b.lineTo(x1 + head, 0);
      b.lineTo(x1, y1 + px * 0.3);
      b.lineTo(x1, y1);
      b.lineTo(x0, y1);
      b.closePath();
      return { main: [b] };
    }
    case 'heart': {
      const s = Math.max(w * 0.75, h * 1.2) + px * 1.4;
      const b = P();
      b.moveTo(0, s * 0.42);
      b.bezierCurveTo(-s * 0.75, -s * 0.05, -s * 0.5, -s * 0.62, 0, -s * 0.32);
      b.bezierCurveTo(s * 0.5, -s * 0.62, s * 0.75, -s * 0.05, 0, s * 0.42);
      b.closePath();
      return { main: [b] };
    }
    case 'star': {
      const r = Math.max(W2, H2) * 1.45 + px * 1.1;
      const b = P();
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 === 0 ? r : r * 0.55;
        if (i === 0) b.moveTo(Math.cos(a) * rr, Math.sin(a) * rr + r * 0.08);
        else b.lineTo(Math.cos(a) * rr, Math.sin(a) * rr + r * 0.08);
      }
      b.closePath();
      return { main: [b] };
    }
    case 'speech-r':
    case 'speech-sq':
    case 'chat':
    case 'chat-l':
    case 'whisper': {
      const right = id === 'speech-r' || id === 'chat';
      const sq = id === 'speech-sq';
      const chat = id === 'chat' || id === 'chat-l';
      const b = P();
      b.roundRect(-W2 - px * 0.3, -H2 - px * 0.22, w + px * 0.6, h + px * 0.44, sq ? px * 0.05 : chat ? px * 0.55 : px * 0.45);
      const t = P();
      const s = right ? 1 : -1;
      if (chat) {
        // the little hook of chat apps, at the bottom corner
        const x = s * (W2 + px * 0.3);
        t.moveTo(x - s * px * 0.5, H2 + px * 0.22);
        t.quadraticCurveTo(x + s * px * 0.05, H2 + px * 0.25, x + s * px * 0.25, H2 + px * 0.42);
        t.quadraticCurveTo(x - s * px * 0.05, H2 + px * 0.1, x - s * px * 0.05, H2 - px * 0.2);
        t.closePath();
      } else {
        t.moveTo(s * W2 * 0.45, H2 + px * 0.1);
        t.lineTo(s * W2 * 0.75, H2 + px * 0.95);
        t.lineTo(s * W2 * 0.05, H2 + px * 0.1);
        t.closePath();
      }
      return { main: [b, t] };
    }
    case 'oval-plain': {
      const b = P();
      b.ellipse(0, 0, W2 * 1.22 + px * 0.3, H2 * 1.45 + px * 0.35, 0, 0, Math.PI * 2);
      return { main: [b] };
    }
    case 'roundrect':
    case 'sticker': {
      const b = P();
      b.roundRect(-W2 - px * 0.4, -H2 - px * 0.28, w + px * 0.8, h + px * 0.56, px * 0.35);
      return { main: [b] };
    }
    case 'cloud': {
      const rx = W2 * 1.1 + px * 0.3;
      const ry = H2 * 1.25 + px * 0.3;
      const out: Path2D[] = [];
      const core = P();
      core.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      out.push(core);
      const k = Math.max(8, Math.round((rx + ry) / (px * 0.6)));
      for (let i = 0; i < k; i++) {
        const a = (i / k) * Math.PI * 2;
        const c = P();
        c.arc(Math.cos(a) * rx, Math.sin(a) * ry, px * (0.5 + 0.15 * noise(i + 3)), 0, Math.PI * 2);
        out.push(c);
      }
      return { main: out };
    }
    case 'burst2': {
      const b = P();
      const n = 12;
      for (let i = 0; i < n * 2; i++) {
        const a = (i / (n * 2)) * Math.PI * 2 + 0.1;
        const outer = i % 2 === 0;
        const j = outer ? 0.8 + 0.5 * noise(i + 11) : 1;
        const rx = (outer ? W2 * 1.55 + px * 1.1 : W2 * 1.1 + px * 0.3) * j;
        const ry = (outer ? H2 * 2 + px * 1.1 : H2 * 1.3 + px * 0.3) * j;
        if (i === 0) b.moveTo(Math.cos(a) * rx, Math.sin(a) * ry);
        else b.lineTo(Math.cos(a) * rx, Math.sin(a) * ry);
      }
      b.closePath();
      return { main: [b] };
    }
    case 'badge': {
      const r = Math.max(W2 + px * 0.6, H2 + px * 0.6);
      const b = P();
      const n = 24;
      for (let i = 0; i < n * 2; i++) {
        const a = (i / (n * 2)) * Math.PI * 2;
        const rr = i % 2 === 0 ? r * 1.12 : r;
        if (i === 0) b.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else b.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      b.closePath();
      const ring = P();
      ring.arc(0, 0, r * 0.88, 0, Math.PI * 2);
      return { main: [b], dark: [ring] };
    }
    case 'hexagon': {
      const rx = W2 + px * 0.8;
      const ry = H2 + px * 0.35;
      const b = P();
      b.moveTo(-rx, 0);
      b.lineTo(-rx + px * 0.5, -ry);
      b.lineTo(rx - px * 0.5, -ry);
      b.lineTo(rx, 0);
      b.lineTo(rx - px * 0.5, ry);
      b.lineTo(-rx + px * 0.5, ry);
      b.closePath();
      return { main: [b] };
    }
    case 'ticket': {
      const x0 = -W2 - px * 0.5;
      const x1 = W2 + px * 0.5;
      const y0 = -H2 - px * 0.3;
      const y1 = H2 + px * 0.3;
      const r = px * 0.25;
      const b = P();
      b.moveTo(x0, y0);
      b.lineTo(x1, y0);
      b.lineTo(x1, -r);
      b.arc(x1, 0, r, -Math.PI / 2, Math.PI / 2, true);
      b.lineTo(x1, y1);
      b.lineTo(x0, y1);
      b.lineTo(x0, r);
      b.arc(x0, 0, r, Math.PI / 2, -Math.PI / 2, true);
      b.closePath();
      return { main: [b] };
    }
    case 'lower': {
      const b = P();
      b.rect(-W2 - px * 0.4, -H2 - px * 0.2, w + px * 0.8, h + px * 0.4);
      const accent = P();
      accent.rect(-W2 - px * 0.62, -H2 - px * 0.2, px * 0.18, h + px * 0.4);
      return { main: [b], dark: [accent] };
    }
    case 'arrow-l': {
      const b = P();
      const x0 = -W2 - px * 0.2;
      const x1 = W2 + px * 0.35;
      const y0 = -H2 - px * 0.15;
      const y1 = H2 + px * 0.15;
      const head = (y1 - y0) * 0.75;
      b.moveTo(x1, y0);
      b.lineTo(x0, y0);
      b.lineTo(x0, y0 - px * 0.3);
      b.lineTo(x0 - head, 0);
      b.lineTo(x0, y1 + px * 0.3);
      b.lineTo(x0, y1);
      b.lineTo(x1, y1);
      b.closePath();
      return { main: [b] };
    }
    default:
      return { main: [] };
  }
}

function drawBubble(ctx: Ctx, id: string, w: number, h: number, px: number, color: string) {
  if (id === 'whisper') {
    // a dashed outline: something said quietly
    ctx.save();
    const parts = bubblePaths('speech', w, h, px).main;
    ctx.fillStyle = color;
    for (const p of parts) ctx.fill(p);
    ctx.setLineDash([px * 0.18, px * 0.14]);
    ctx.strokeStyle = isLight(color) ? '#111111' : '#ffffff';
    ctx.lineWidth = px * 0.06;
    ctx.stroke(parts[0]);
    ctx.restore();
    return;
  }
  if (id === 'stamp') {
    ctx.save();
    ctx.rotate(-0.08);
    ctx.strokeStyle = color;
    ctx.lineWidth = px * 0.1;
    ctx.strokeRect(-w / 2 - px * 0.4, -h / 2 - px * 0.3, w + px * 0.8, h + px * 0.6);
    ctx.lineWidth = px * 0.04;
    ctx.strokeRect(-w / 2 - px * 0.58, -h / 2 - px * 0.48, w + px * 1.16, h + px * 0.96);
    ctx.restore();
    return;
  }
  if (id === 'frame') {
    ctx.strokeStyle = color;
    ctx.lineWidth = px * 0.07;
    ctx.strokeRect(-w / 2 - px * 0.35, -h / 2 - px * 0.25, w + px * 0.7, h + px * 0.5);
    ctx.lineWidth = px * 0.03;
    ctx.strokeRect(-w / 2 - px * 0.52, -h / 2 - px * 0.42, w + px * 1.04, h + px * 0.84);
    return;
  }
  const { main, dark } = bubblePaths(id, w, h, px);
  const light = isLight(color);
  ctx.save();
  if (id === 'paper' || id === 'note' || id === 'sticker') {
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = px * 0.3;
    ctx.shadowOffsetY = px * 0.08;
  }
  if (id === 'note') ctx.rotate(0.03);
  if (dark) {
    ctx.fillStyle = shade(color);
    for (const p of dark) ctx.fill(p);
  }
  // outline: drawn under the fill at double width, so only its outer half shows (no lines between the pieces)
  if (light && !['paper', 'note', 'sticker', 'chat-l', 'roundrect', 'oval-plain', 'ticket'].includes(id)) {
    ctx.strokeStyle = '#111111';
    ctx.lineJoin = 'round';
    ctx.lineWidth = px * 0.14;
    for (const p of main) ctx.stroke(p);
  }
  ctx.fillStyle = color;
  for (const p of main) ctx.fill(p);
  ctx.restore();
}

function shade(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 'rgba(0,0,0,0.5)';
  const n = parseInt(m[1], 16);
  const f = (c: number) => Math.round(c * 0.6);
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/* ---------------- the text ---------------- */

/* ---------------- stickers placed around a text (templates: a megaphone next to "ATTENTION"…) ---------------- */

const decoCache = new Map<string, { img: HTMLImageElement; ready: Promise<void> }>();
function decoEntry(file: string) {
  let e = decoCache.get(file);
  if (!e) {
    const img = new Image();
    img.src = `${import.meta.env.BASE_URL}stickers/${file}`;
    const ready = img.decode().then(
      () => notifyLoaded(),
      () => {},
    );
    e = { img, ready };
    decoCache.set(file, e);
  }
  return e;
}
/** Loads the stickers these texts use (the export waits for them, like for fonts). */
async function decosReady(clips: TextClip[]) {
  await Promise.all(clips.flatMap((c) => (c.style.deco ?? []).map((d) => decoEntry(d.file).ready)));
}
/** Everything the texts need before drawing them for the export: fonts and stickers. */
export async function textAssetsReady(clips: Clip[]) {
  const texts: TextClip[] = [];
  const walk = (cs: Clip[]) => cs.forEach((c) => (c.type === 'text' ? texts.push(c) : c.type === 'compound' && c.compound && walk(c.compound.clips)));
  walk(clips);
  await Promise.all([fontsReady(clips), decosReady(texts)]);
}
/** Are the stickers of this look loaded (thumbnails are only cached once they are)? */
export const decosLoaded = (s: TextStyle) => (s.deco ?? []).every((d) => decoEntry(d.file).img.complete && decoEntry(d.file).img.naturalWidth > 0);

function drawDecos(ctx: Ctx, s: TextStyle, boxW: number, boxH: number, px: number, front: boolean) {
  for (const d of s.deco ?? []) {
    if (!!d.front !== front) continue;
    const { img } = decoEntry(d.file);
    if (!img.complete || !img.naturalWidth) continue;
    const size = d.s * px;
    ctx.save();
    ctx.translate((d.ax * boxW) / 2 + d.dx * px, (d.ay * boxH) / 2 + d.dy * px);
    if (d.r) ctx.rotate((d.r * Math.PI) / 180);
    ctx.drawImage(img, -size / 2, -size / 2, size, size);
    ctx.restore();
  }
}

/* ---------------- fills made of a little picture (stripes, worn paint) ---------------- */

const patternCache = new Map<string, CanvasImageSource>();
function patternTile(kind: string, a: string, b: string, size: number): CanvasImageSource {
  const key = `${kind}|${a}|${b}|${size}`;
  const hit = patternCache.get(key);
  if (hit) return hit;
  const n = Math.max(4, Math.round(size));
  const cv: OffscreenCanvas | HTMLCanvasElement = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(n, n) : newCanvas(n, n);
  const g = cv.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  g.fillStyle = a;
  g.fillRect(0, 0, n, n);
  if (kind === 'scan') {
    g.fillStyle = b;
    g.fillRect(0, n / 2, n, n / 2);
  } else if (kind === 'candy') {
    g.fillStyle = b;
    g.beginPath();
    for (const o of [-n, 0, n]) {
      g.moveTo(o, n);
      g.lineTo(o + n / 2, n);
      g.lineTo(o + n, 0);
      g.lineTo(o + n / 2, 0);
      g.closePath();
    }
    g.fill();
  } else if (kind === 'stripes') {
    g.fillStyle = b;
    g.fillRect(0, 0, n, n / 2);
  } else if (kind === 'diag') {
    g.strokeStyle = b;
    g.lineWidth = n * 0.35;
    g.beginPath();
    for (const o of [-n, 0, n]) {
      g.moveTo(o, n);
      g.lineTo(o + n, 0);
    }
    g.stroke();
  } else if (kind === 'dots') {
    g.fillStyle = b;
    for (const [x, y] of [[0.25, 0.25], [0.75, 0.75]]) {
      g.beginPath();
      g.arc(x * n, y * n, n * 0.17, 0, Math.PI * 2);
      g.fill();
    }
  } else if (kind === 'checks') {
    g.fillStyle = b;
    g.fillRect(0, 0, n / 2, n / 2);
    g.fillRect(n / 2, n / 2, n / 2, n / 2);
  } else if (kind === 'zigzag') {
    g.strokeStyle = b;
    g.lineWidth = n * 0.18;
    g.beginPath();
    g.moveTo(0, n * 0.5);
    g.lineTo(n * 0.25, n * 0.25);
    g.lineTo(n * 0.75, n * 0.75);
    g.lineTo(n, n * 0.5);
    g.stroke();
  } else if (kind === 'glitter') {
    for (let i = 0; i < 90; i++) {
      g.fillStyle = i % 3 === 0 ? b : i % 3 === 1 ? '#ffffff' : 'rgba(0,0,0,0.25)';
      const r = (0.01 + 0.025 * noise(i + 5)) * n;
      g.beginPath();
      g.arc(noise(i) * n, noise(i + 50) * n, r, 0, Math.PI * 2);
      g.fill();
    }
  } else if (kind === 'wood') {
    g.strokeStyle = b;
    for (let i = 0; i < 9; i++) {
      g.lineWidth = n * (0.01 + 0.03 * noise(i + 3));
      g.beginPath();
      const y0 = (i / 9) * n;
      g.moveTo(0, y0);
      for (let x = 0; x <= n; x += n / 12) g.lineTo(x, y0 + Math.sin(x / n * Math.PI * 2 + i) * n * 0.025);
      g.stroke();
    }
  } else if (kind === 'grunge') {
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 26; i++) {
      g.beginPath();
      g.arc(noise(i) * n, noise(i + 99) * n, (0.015 + 0.05 * noise(i + 7) ** 2) * n, 0, Math.PI * 2);
      g.fill();
    }
  }
  if (patternCache.size > 64) patternCache.clear();
  patternCache.set(key, cv);
  return cv;
}

function darker(hex: string, k: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (c: number) => Math.round(c * (1 - k));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function star4(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.28;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    else ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
}
function heart(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x, y + r * 0.9);
  ctx.bezierCurveTo(x - r * 1.6, y - r * 0.1, x - r * 0.8, y - r * 1.3, x, y - r * 0.5);
  ctx.bezierCurveTo(x + r * 0.8, y - r * 1.3, x + r * 1.6, y - r * 0.1, x, y + r * 0.9);
  ctx.fill();
}
/** Places around a box for little decorations (relative: -1…1 of the half sizes), always the same. */
const AROUND: [number, number, number][] = [
  [-1.08, -0.9, 0.55],
  [1.1, -0.75, 0.42],
  [0.92, 1.05, 0.34],
  [-0.7, 1.1, 0.3],
  [0.15, -1.25, 0.26],
  [-1.25, 0.35, 0.22],
];

const METALS: Record<string, [number, string][]> = {
  gold: [
    [0, '#fff7cc'],
    [0.45, '#f5c542'],
    [0.55, '#c08a12'],
    [1, '#ffe08a'],
  ],
  chrome: [
    [0, '#ffffff'],
    [0.48, '#a1a1aa'],
    [0.52, '#3f3f46'],
    [1, '#e4e4e7'],
  ],
  fire: [
    [0, '#fff59d'],
    [0.5, '#ff9800'],
    [1, '#d32f2f'],
  ],
  ice: [
    [0, '#ffffff'],
    [0.5, '#7dd3fc'],
    [1, '#0284c7'],
  ],
  silver: [
    [0, '#fafafa'],
    [0.5, '#d4d4d8'],
    [0.52, '#a1a1aa'],
    [1, '#f4f4f5'],
  ],
  bronze: [
    [0, '#fde68a'],
    [0.45, '#d97706'],
    [0.55, '#92400e'],
    [1, '#f59e0b'],
  ],
  rosegold: [
    [0, '#ffe4e6'],
    [0.45, '#f9a8a8'],
    [0.55, '#be7b7b'],
    [1, '#fecdd3'],
  ],
  rainbow: [
    [0, '#f43f5e'],
    [0.2, '#f97316'],
    [0.4, '#facc15'],
    [0.6, '#22c55e'],
    [0.8, '#3b82f6'],
    [1, '#a855f7'],
  ],
};

export function drawText(ctx: Ctx, W: number, H: number, clip: TextClip, time: number, an: AnimState = animState(clip, time)): TextHit {
  const s = clip.style;
  if (s.shape) return drawShape(ctx, W, H, clip, an);
  const px = Math.max(4, s.fontSize * H);
  const text = applyCase(clip.text, s);
  const fx = effectAlgo(s.effect);
  const fxColor = s.effectColor ?? '#ffffff';
  ctx.save();
  ctx.font = fontString(clip, px);
  requestFont(ctx.font, text);
  const ls = (s.letterSpacing ?? 0) * px;
  const anyCtx = ctx as unknown as { letterSpacing?: string; filter?: string };
  const canSpace = 'letterSpacing' in ctx;
  if (canSpace) anyCtx.letterSpacing = `${ls}px`;
  const spacing = canSpace ? ls : 0;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = wrapLines(ctx, text, W * 0.9);
  const lineH = px * (s.lineHeight ?? 1.15);
  // with letter spacing the measured width ends with one extra space: leave it out (centring)
  const widths = lines.map((l) => Math.max(0, ctx.measureText(l).width - (l ? spacing : 0)));
  const blockW = Math.max(...widths, 1);
  const blockH = lines.length * lineH;
  const curve = clamp(s.curve ?? 0, -1, 1);
  const theta = curve * Math.PI * 0.95;
  const R = Math.abs(theta) > 0.02 ? blockW / Math.abs(theta) : 0;
  const sgn = curve >= 0 ? 1 : -1;
  const sag = R ? R * (1 - Math.cos(Math.abs(theta) / 2)) : 0;
  const cx = s.x * W;
  const cy = s.y * H;
  const rotation = s.rotation ?? 0;
  const padX = px * 0.35;
  const padY = px * 0.2;
  const boxW = blockW + padX * 2;
  const boxH = blockH + sag + padY * 2;
  const bubbleK = s.bubble ? 1.35 : 1;
  const k = Math.max(0.01, s.scale ?? 1);
  const sk = k * an.scale; // canvas shadows ignore the transform: blur / offsets are scaled by hand
  const hit: TextHit = { clipId: clip.id, cx, cy, w: (blockW + px * 0.6) * bubbleK * k, h: (blockH + sag + px * 0.4) * bubbleK * k, rotation };

  const alpha = clamp(an.alpha * (s.opacity ?? 1), 0, 1);
  if (alpha <= 0.002 || !text.trim()) {
    ctx.restore();
    return hit;
  }
  ctx.globalAlpha = alpha;
  ctx.translate(cx + an.dx * px, cy + an.dy * px);
  const rot = rotation + an.rot;
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  ctx.scale(an.scale * an.sx * k, an.scale * an.sy * k);
  const filters: string[] = [];
  if (an.blur > 0.002) filters.push(`blur(${(an.blur * px).toFixed(1)}px)`);
  if (an.hue) filters.push(`hue-rotate(${Math.round(an.hue)}deg)`);
  if (filters.length && 'filter' in ctx) anyCtx.filter = filters.join(' ');
  if (an.wipe < 1) {
    const left = -boxW / 2 - px * 2;
    ctx.beginPath();
    ctx.rect(left, -boxH - px * 3, (boxW + px * 4) * Math.max(0, an.wipe), boxH * 2 + px * 6);
    ctx.clip();
  }
  const yShift = R ? -sgn * (sag / 2) : 0; // keep the bent text centred on its box

  /* ---- behind the text ---- */
  const wordOnly = karaokeSplit.part === 'word' && !!s.karaoke;
  if (s.bubble && !wordOnly) drawBubble(ctx, s.bubble, boxW - padX, boxH - padY, px, s.bubbleColor ?? '#ffffff');
  if (s.background && fx !== 'box' && !wordOnly) {
    const r = clamp(s.bgRadius ?? 0.4, 0, 1) * Math.min(boxH / 2, px * 0.7);
    ctx.fillStyle = withAlpha(s.background, s.bgOpacity ?? 1);
    ctx.beginPath();
    ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, r);
    ctx.fill();
  }
  const lineLeft = (i: number) => (s.align === 'left' ? -blockW / 2 : s.align === 'right' ? blockW / 2 - widths[i] : -widths[i] / 2);
  const lineY = (i: number) => -blockH / 2 + lineH * (i + 0.5) + yShift;
  const kara = R ? null : karaokeLayout(ctx, clip, time, lines, ls, spacing, lineLeft, lineY, px);
  if (kara?.box) {
    const b = kara.box;
    ctx.fillStyle = b.color;
    ctx.beginPath();
    ctx.roundRect(b.x - px * 0.14, b.y - px * 0.58, b.w + px * 0.28, px * 1.16, px * 0.18);
    ctx.fill();
  }
  if (fx === 'box' || fx === 'highlight') {
    ctx.fillStyle = fxColor;
    lines.forEach((l, i) => {
      if (!l.trim()) return;
      ctx.beginPath();
      if (fx === 'box') ctx.roundRect(lineLeft(i) - padX * 0.7, lineY(i) - lineH / 2 + px * 0.02, widths[i] + padX * 1.4, lineH - px * 0.04, px * 0.2);
      else ctx.roundRect(lineLeft(i) - px * 0.12, lineY(i) - px * 0.05, widths[i] + px * 0.24, px * 0.5, px * 0.08);
      ctx.fill();
    });
  } else if (fx === 'brush') {
    ctx.fillStyle = fxColor;
    const x0 = -boxW / 2 - px * 0.2;
    const x1 = boxW / 2 + px * 0.2;
    const steps = Math.max(8, Math.round((x1 - x0) / (px * 0.2)));
    ctx.beginPath();
    ctx.moveTo(x0 + noise(1) * px * 0.3, -boxH / 2);
    for (let i = 1; i <= steps; i++) ctx.lineTo(x0 + ((x1 - x0) * i) / steps, -boxH / 2 + (noise(i) - 0.5) * px * 0.25);
    for (let k = 0; k <= 4; k++) ctx.lineTo(x1 + (noise(k + 20) - 0.3) * px * 0.4, -boxH / 2 + (boxH * k) / 4);
    for (let i = steps; i >= 0; i--) ctx.lineTo(x0 + ((x1 - x0) * i) / steps, boxH / 2 + (noise(i + 40) - 0.5) * px * 0.25);
    for (let k = 4; k >= 0; k--) ctx.lineTo(x0 - (noise(k + 60) - 0.3) * px * 0.4, -boxH / 2 + (boxH * k) / 4);
    ctx.closePath();
    ctx.fill();
  } else if (fx === 'tape') {
    ctx.save();
    ctx.rotate(-0.025);
    ctx.fillStyle = fxColor;
    const x0 = -boxW / 2 - px * 0.3;
    const x1 = boxW / 2 + px * 0.3;
    const y0 = -boxH / 2;
    const y1 = boxH / 2;
    const teeth = 5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y0);
    for (let k = 1; k <= teeth; k++) ctx.lineTo(x1 + (k % 2 ? px * 0.15 : 0), y0 + ((y1 - y0) * k) / teeth);
    ctx.lineTo(x0, y1);
    for (let k = teeth - 1; k >= 0; k--) ctx.lineTo(x0 - (k % 2 ? px * 0.15 : 0), y0 + ((y1 - y0) * k) / teeth);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  } else if (fx === 'torn') {
    ctx.fillStyle = fxColor;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.3)';
    ctx.shadowBlur = px * 0.25 * sk;
    for (const p of bubblePaths('paper', boxW - padX, boxH - padY, px).main) ctx.fill(p);
    ctx.restore();
  } else if (fx === 'splash') {
    ctx.fillStyle = fxColor;
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + noise(i) * 0.4;
      const rx = (boxW / 2) * (0.55 + 0.5 * noise(i + 3));
      const ry = (boxH / 2) * (0.5 + 0.6 * noise(i + 5));
      ctx.beginPath();
      ctx.arc(Math.cos(a) * rx, Math.sin(a) * ry, px * (0.25 + 0.35 * noise(i + 9)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.ellipse(0, 0, boxW * 0.48, boxH * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 4; i++) {
      // drips
      const x = (noise(i + 30) - 0.5) * boxW * 0.8;
      ctx.beginPath();
      ctx.roundRect(x - px * 0.06, 0, px * 0.12, boxH * 0.45 + px * (0.3 + noise(i + 40) * 0.6), px * 0.06);
      ctx.arc(x, boxH * 0.45 + px * (0.3 + noise(i + 40) * 0.6), px * 0.1, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (fx === 'halftone') {
    ctx.fillStyle = fxColor;
    const step = px * 0.16;
    const rx = boxW * 0.62;
    const ry = boxH * 0.85;
    for (let y = -ry; y <= ry; y += step)
      for (let x = -rx; x <= rx; x += step) {
        const d = Math.hypot(x / rx, y / ry);
        if (d > 1) continue;
        ctx.beginPath();
        ctx.arc(x, y, step * 0.48 * (1 - d * 0.85), 0, Math.PI * 2);
        ctx.fill();
      }
  } else if (fx === 'burst') {
    const b = new Path2D();
    const n = 14;
    for (let i = 0; i < n * 2; i++) {
      const a = (i / (n * 2)) * Math.PI * 2;
      const out = i % 2 === 0;
      const rx = out ? boxW * 0.66 + px * 0.5 * noise(i) : boxW * 0.5;
      const ry = out ? boxH * 0.95 + px * 0.5 * noise(i + 1) : boxH * 0.6;
      if (i === 0) b.moveTo(Math.cos(a) * rx, Math.sin(a) * ry);
      else b.lineTo(Math.cos(a) * rx, Math.sin(a) * ry);
    }
    b.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = px * 0.14;
    ctx.stroke(b);
    ctx.fillStyle = fxColor;
    ctx.fill(b);
  }
  const recipe = fx === 'recipe' ? recipeOf(s.effect) : undefined;
  // a recipe's colours: fixed, or the text's own ($c / $e / $s, ±k = lighter / darker)
  const col = (c: Col): string => {
    const m = /^\$([ces])([+-][\d.]+)?$/.exec(c);
    if (!m) return c;
    const base = m[1] === 'c' ? s.color : m[1] === 'e' ? fxColor : s.strokeColor;
    const k = Number(m[2] ?? 0);
    return k > 0 ? mixWhite(base, k) : k < 0 ? darker(base, -k) : base;
  };
  if (recipe)
    for (const l of recipe.layers) if (l.k === 'bg') drawRecipeBg(ctx, l.shape, col(l.c), l.c2 ? col(l.c2) : '#111111', l.w ?? 0.06, boxW, boxH, px, lines.map((_, i) => [lineLeft(i), lineY(i), widths[i]] as [number, number, number]), lineH);
  drawDecos(ctx, s, boxW, boxH, px, false);

  /* ---- the letters: each layer goes through every line (or every letter, when they move on their own) ---- */
  const nChars = lines.reduce((a, l) => a + Array.from(l).length, 0);
  const shown = an.reveal < 1 ? Math.floor(an.reveal * nChars + 1e-6) : nChars;
  const chars = kara ? [...an.chars, kara.hide] : an.chars;
  const perLetter = !!R || chars.length > 0 || shown < nChars;
  // word index of every letter (for "Palabra a palabra")
  const wordOf: number[] = [];
  let nWords = 0;
  {
    let inWord = false;
    for (const l of lines) {
      for (const ch of Array.from(l)) {
        const sp = /\s/.test(ch);
        if (!sp && !inWord) nWords++;
        inWord = !sp;
        wordOf.push(Math.max(0, nWords - 1));
      }
      inWord = false;
    }
  }
  const baseAlpha = ctx.globalAlpha;
  const layer = (paint: (str: string, x: number, y: number) => void) => {
    let gi = 0;
    lines.forEach((line, i) => {
      const y = lineY(i);
      const left = lineLeft(i);
      if (!perLetter) {
        if (line) paint(line, left + widths[i] / 2 + spacing / 2, y);
        return;
      }
      for (const g of glyphsOf(ctx, line, ls)) {
        const idx = gi++;
        if (idx >= shown) return;
        if (/\s/.test(g.ch)) continue;
        const u = left + g.x + (g.w - spacing) / 2;
        let gx = u;
        let gy = y;
        let gr = 0;
        if (R) {
          const a = u / R;
          gx = R * Math.sin(a);
          gy = y + sgn * R * (1 - Math.cos(a));
          gr = sgn * a;
        }
        let ca = 1;
        let cs = 1;
        let cdx = 0;
        let cdy = 0;
        let crot = 0;
        for (const f of chars) {
          const v = f(idx, nChars, wordOf[idx] ?? 0, Math.max(1, nWords));
          if (v.alpha !== undefined) ca *= v.alpha;
          if (v.scale !== undefined) cs *= v.scale;
          cdx += v.dx ?? 0;
          cdy += v.dy ?? 0;
          crot += v.rot ?? 0;
        }
        if (ca <= 0.002 || cs <= 0.001) continue;
        ctx.save();
        ctx.translate(gx + cdx * px, gy + cdy * px);
        if (gr || crot) ctx.rotate(gr + (crot * Math.PI) / 180);
        if (cs !== 1) ctx.scale(cs, cs);
        ctx.globalAlpha = baseAlpha * clamp(ca, 0, 1);
        if (canSpace) anyCtx.letterSpacing = '0px';
        paint(g.ch, 0, 0);
        if (canSpace) anyCtx.letterSpacing = `${ls}px`;
        ctx.restore();
      }
    });
  };
  const fillText = (str: string, x: number, y: number) => ctx.fillText(str, x, y);
  const strokeText = (str: string, x: number, y: number) => ctx.strokeText(str, x, y);
  const fillWith = (style: (y: number) => string | CanvasGradient | CanvasPattern) => layer((str, x, y) => {
    ctx.fillStyle = style(y);
    ctx.fillText(str, x, y);
  });
  const vgrad = (y: number, stops: [number, string][]) => {
    const g = ctx.createLinearGradient(0, y - px * 0.45, 0, y + px * 0.45);
    for (const [o, c] of stops) g.addColorStop(o, c);
    return g;
  };
  const strokeW = s.strokeWidth * px;
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  if (recipe) {
    drawRecipeLetters(recipe.layers);
    if (s.underline && !R) {
      ctx.fillStyle = s.color;
      lines.forEach((l, i) => l.trim() && !perLetter && ctx.fillRect(lineLeft(i), lineY(i) + px * 0.5, widths[i], Math.max(1, px * 0.07)));
    }
    kara?.draw(baseAlpha);
    drawDecos(ctx, s, boxW, boxH, px, true);
    ctx.restore();
    return hit;
  }
  function drawRecipeLetters(layers: Layer[]) {
    const a0 = ctx.globalAlpha;
    let userShadow = s.shadow;
    const shadowOn = () => {
      if (!userShadow) return;
      userShadow = false;
      const d = (s.shadowDist ?? 0.05) * px;
      const a = ((s.shadowAngle ?? 90) * Math.PI) / 180;
      ctx.shadowColor = s.shadowColor ? withAlpha(s.shadowColor, 0.85) : 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = (s.shadowBlur ?? 0.15) * px * sk;
      ctx.shadowOffsetX = Math.cos(a) * d * sk;
      ctx.shadowOffsetY = Math.sin(a) * d * sk;
    };
    const shadowOff = () => {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    };
    const at = (ox: number, oy: number, paint: (str: string, x: number, y: number) => void) => layer((str, x, y) => paint(str, x + ox, y + oy));
    // the user's own outline ("Trazo") goes under the recipe's letters when it's set and the recipe has none
    const hasStroke = layers.some((l) => l.k === 'stroke');
    for (const l of layers) {
      ctx.globalAlpha = a0;
      switch (l.k) {
        case 'bg':
        case 'deco':
          break;
        case 'stroke': {
          shadowOn();
          if (l.glow) {
            ctx.shadowColor = col(l.c);
            ctx.shadowBlur = px * l.glow * sk;
          }
          if (l.dash) ctx.setLineDash([px * l.dash, px * l.dash * 0.6]);
          ctx.strokeStyle = col(l.c);
          ctx.lineWidth = Math.max(1, px * (l.c === '$s' ? Math.max(l.w, s.strokeWidth) : l.w));
          layer(strokeText);
          ctx.setLineDash([]);
          shadowOff();
          break;
        }
        case 'fill': {
          if (l.alpha === 0) break;
          if (!hasStroke && strokeW > 0) {
            shadowOn();
            ctx.strokeStyle = s.strokeColor;
            ctx.lineWidth = strokeW;
            layer(strokeText);
            shadowOff();
          }
          shadowOn();
          if (l.alpha !== undefined) ctx.globalAlpha = a0 * l.alpha;
          if (l.pat) {
            const tile = patternTile(l.pat, col(l.c ?? '$c'), col(l.c2 ?? '$e'), Math.max(4, px * (l.size ?? 0.3)));
            const pat = ctx.createPattern(tile, 'repeat');
            fillWith(() => pat ?? s.color);
          } else if (l.grad) {
            const stops = l.grad.map((c) => col(c));
            fillWith((y) => {
              const g =
                l.dir === 'h'
                  ? ctx.createLinearGradient(-blockW / 2, 0, blockW / 2, 0)
                  : l.dir === 'd'
                    ? ctx.createLinearGradient(-blockW / 2, y - px * 0.45, blockW / 2, y + px * 0.45)
                    : ctx.createLinearGradient(0, y - px * 0.45, 0, y + px * 0.45);
              stops.forEach((c, i) => g.addColorStop(stops.length === 1 ? 0 : i / (stops.length - 1), c));
              return g;
            });
          } else fillWith(() => col(l.c ?? '$c'));
          shadowOff();
          break;
        }
        case 'copy': {
          if (l.alpha !== undefined) ctx.globalAlpha = a0 * l.alpha;
          ctx.fillStyle = ctx.strokeStyle = col(l.c);
          ctx.lineWidth = px * (l.w ?? 0);
          at(l.dx * px, l.dy * px, (str, x, y) => {
            if (l.w) ctx.strokeText(str, x, y);
            if (!l.hollow) ctx.fillText(str, x, y);
          });
          break;
        }
        case 'extrude': {
          const n = Math.max(4, Math.round(Math.hypot(l.dx, l.dy) * px));
          const c1 = col(l.c);
          const c2 = l.c2 ? col(l.c2) : c1;
          for (let k = n; k >= 1; k--) {
            const c = c2 === c1 ? c1 : mixHex(c1, c2, k / n);
            ctx.fillStyle = ctx.strokeStyle = c;
            ctx.lineWidth = px * (l.w ?? 0);
            at((l.dx * px * k) / n, (l.dy * px * k) / n, (str, x, y) => {
              if (l.w) ctx.strokeText(str, x, y);
              ctx.fillText(str, x, y);
            });
          }
          break;
        }
        case 'long': {
          const n = Math.max(8, Math.round(Math.hypot(l.dx, l.dy) * px * 0.7));
          ctx.fillStyle = col(l.c);
          for (let k = n; k >= 1; k--) {
            if (l.fade) ctx.globalAlpha = a0 * (1 - k / (n + 1)) * 0.85;
            at((l.dx * px * k) / n, (l.dy * px * k) / n, fillText);
          }
          break;
        }
        case 'echo': {
          for (let k = l.n; k >= 1; k--) {
            ctx.globalAlpha = a0 * (1 - k / (l.n + 1));
            ctx.fillStyle = ctx.strokeStyle = col(l.c);
            ctx.lineWidth = Math.max(1, px * 0.03);
            at(l.dx * px * k, l.dy * px * k, l.hollow ? strokeText : fillText);
          }
          break;
        }
        case 'glow': {
          ctx.shadowColor = col(l.c);
          ctx.shadowBlur = px * l.blur * sk;
          ctx.fillStyle = col(l.c);
          for (let k = 0; k < (l.passes ?? 1); k++) layer(fillText);
          shadowOff();
          break;
        }
        case 'shadow': {
          ctx.shadowColor = withAlpha(col(l.c), l.alpha ?? 1);
          ctx.shadowBlur = px * l.blur * sk;
          ctx.shadowOffsetX = l.dx * px * sk;
          ctx.shadowOffsetY = l.dy * px * sk;
          ctx.fillStyle = col(l.c);
          layer(fillText);
          shadowOff();
          break;
        }
      }
    }
    ctx.globalAlpha = a0;
    for (const l of layers) if (l.k === 'deco') drawRecipeDeco(ctx, l.kind, col(l.c), boxW, boxH, px, sk);
  }

  // copies under the text
  const copies = (n: number, step: (k: number) => [number, number], color: (k: number) => string, withStroke = false) => {
    for (let k = n; k >= 1; k--) {
      const [ox, oy] = step(k);
      ctx.fillStyle = color(k);
      ctx.strokeStyle = color(k);
      ctx.lineWidth = strokeW;
      layer((str, x, y) => {
        if (withStroke && strokeW > 0) ctx.strokeText(str, x + ox, y + oy);
        ctx.fillText(str, x + ox, y + oy);
      });
    }
  };
  if (fx === 'extrude') {
    const n = Math.max(3, Math.round(px * 0.12));
    copies(n, (k) => [(k * px * 0.09) / n, (k * px * 0.09) / n], () => fxColor, true);
  }
  else if (fx === 'longshadow') {
    const n = Math.max(6, Math.round(px * 0.5));
    const a0 = ctx.globalAlpha;
    for (let k = n; k >= 1; k--) {
      ctx.globalAlpha = a0 * (1 - k / (n + 1)) * 0.8;
      ctx.fillStyle = fxColor;
      const o = (k * px * 0.5) / n;
      layer((str, x, y) => ctx.fillText(str, x + o, y + o));
    }
    ctx.globalAlpha = a0;
  } else if (fx === 'hardshadow') copies(1, () => [px * 0.07, px * 0.09], () => fxColor, true);
  else if (fx === 'retro') {
    copies(1, () => [px * 0.12, px * 0.12], () => '#22d3ee');
    copies(1, () => [px * 0.06, px * 0.06], () => fxColor);
  } else if (fx === 'glitch') {
    const a0 = ctx.globalAlpha;
    ctx.globalAlpha = a0 * 0.9;
    copies(1, () => [-px * 0.05, -px * 0.01], () => '#ff1f5a');
    copies(1, () => [px * 0.05, px * 0.01], () => '#00e5ff');
    ctx.globalAlpha = a0;
  } else if (fx === 'pixel') {
    copies(4, (k) => [Math.round(k * px * 0.035), Math.round(k * px * 0.035)], () => fxColor);
  } else if (fx === 'emboss') {
    const a0 = ctx.globalAlpha;
    ctx.globalAlpha = a0 * 0.75;
    copies(1, () => [px * 0.035, px * 0.035], () => '#111111');
    copies(1, () => [-px * 0.03, -px * 0.03], () => '#ffffff');
    ctx.globalAlpha = a0;
  } else if (fx === 'sticker' || fx === 'triple') {
    ctx.lineJoin = 'round';
    if (fx === 'sticker') {
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = px * 0.18 * sk;
      ctx.shadowOffsetY = px * 0.05 * sk;
    }
    ctx.strokeStyle = fx === 'sticker' ? fxColor : '#111111';
    ctx.lineWidth = strokeW + px * (fx === 'sticker' ? 0.36 : 0.5);
    layer(strokeText);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    if (fx === 'triple') {
      ctx.strokeStyle = fxColor;
      ctx.lineWidth = strokeW + px * 0.3;
      layer(strokeText);
    }
  } else if (fx === 'softshadow') {
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = px * 0.6 * sk;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    layer(fillText);
    ctx.shadowColor = 'transparent';
  }

  // light around the letters ("Brillo", neon)
  const glow = (s.glow ?? 0) + an.glow + (fx === 'neon' ? 0.8 : 0);
  if (glow > 0.01) {
    ctx.shadowColor = s.glowColor ?? (fx === 'neon' ? s.color : s.color);
    ctx.shadowBlur = px * 0.55 * Math.min(2, glow) * sk;
    ctx.fillStyle = fx === 'neon' ? s.color : (s.glowColor ?? s.color);
    layer(fillText);
    if (glow > 0.5) layer(fillText);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
  }

  // drop shadow ("Sombra")
  const setShadow = () => {
    const d = (s.shadowDist ?? 0.05) * px;
    const a = ((s.shadowAngle ?? 90) * Math.PI) / 180;
    ctx.shadowColor = s.shadowColor ? withAlpha(s.shadowColor, 0.85) : 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = (s.shadowBlur ?? 0.15) * px * sk;
    ctx.shadowOffsetX = Math.cos(a) * d * sk;
    ctx.shadowOffsetY = Math.sin(a) * d * sk;
  };
  const clearShadow = () => {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  };
  let shadowPending = s.shadow;

  // outer outline of "Doble borde"
  if (fx === 'outline2') {
    if (shadowPending) setShadow();
    shadowPending = false;
    ctx.strokeStyle = fxColor;
    ctx.lineWidth = strokeW + px * 0.22;
    layer(strokeText);
    clearShadow();
  }
  // outline ("Trazo"); "Solo borde" draws only this, in the text colour
  if (fx === 'hollow') {
    if (shadowPending) setShadow();
    shadowPending = false;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = Math.max(px * 0.05, strokeW);
    layer(strokeText);
    clearShadow();
  } else if (strokeW > 0) {
    if (shadowPending) setShadow();
    shadowPending = false;
    if (fx === 'glowline') {
      ctx.shadowColor = s.strokeColor;
      ctx.shadowBlur = px * 0.4 * sk;
    }
    ctx.strokeStyle = s.strokeColor;
    ctx.lineWidth = strokeW;
    layer(strokeText);
    clearShadow();
  }
  // fill
  if (fx !== 'hollow') {
    if (shadowPending) setShadow();
    if (METALS[fx]) fillWith((y) => vgrad(y, METALS[fx]));
    else if (fx === 'gradient') fillWith((y) => vgrad(y, [[0, s.color], [1, fxColor]]));
    else if (fx === 'split')
      fillWith((y) =>
        vgrad(y, [
          [0, s.color],
          [0.53, s.color],
          [0.53, fxColor],
          [1, fxColor],
        ]),
      );
    else if (fx === 'neon') fillWith(() => mixWhite(s.color, 0.65));
    else if (fx === 'shine')
      fillWith((y) =>
        vgrad(y, [
          [0, mixWhite(s.color, 0.5)],
          [0.38, s.color],
          [0.46, '#ffffff'],
          [0.56, s.color],
          [1, darker(s.color, 0.35)],
        ]),
      );
    else if (fx === 'scanline' || fx === 'candy' || fx === 'grunge') {
      const tile = patternTile(fx === 'scanline' ? 'scan' : fx, s.color, fx === 'scanline' ? darker(s.color, 0.45) : fxColor, fx === 'grunge' ? px * 1.2 : fx === 'scanline' ? Math.max(3, px * 0.09) : px * 0.4);
      const pat = ctx.createPattern(tile, 'repeat');
      fillWith(() => pat ?? s.color);
    } else fillWith(() => s.color);
    clearShadow();
  }
  // underline
  if (s.underline && !R) {
    ctx.fillStyle = s.color;
    lines.forEach((l, i) => {
      if (!l.trim() || perLetter) return;
      ctx.fillRect(lineLeft(i), lineY(i) + px * 0.5, widths[i], Math.max(1, px * 0.07));
    });
  }
  // little things around the text
  if (fx === 'sparkle' || fx === 'hearts') {
    ctx.fillStyle = fxColor;
    if (fx === 'sparkle') {
      ctx.shadowColor = fxColor;
      ctx.shadowBlur = px * 0.3 * sk;
    }
    for (const [ax, ay, r] of AROUND) (fx === 'sparkle' ? star4 : heart)(ctx, (ax * boxW) / 2, (ay * boxH) / 2, r * px);
    clearShadow();
  }
  kara?.draw(baseAlpha);
  drawDecos(ctx, s, boxW, boxH, px, true);
  ctx.restore();
  return hit;
}

/* ---------- subtitles «palabra a palabra» and «palabras clave» ---------- */

type CharFx = AnimState['chars'][number];
interface WordBox { line: number; x: number; w: number; y: number; text: string }

/** Which word is being said at `time`: the caption's time is shared by its words in proportion to their length. */
export function activeWord(words: string[], u: number) {
  const weights = words.map((w) => Array.from(w).length + 1.5);
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < words.length; i++) {
    acc += weights[i];
    if (u * total < acc) return { i, k: clamp((u * total - (acc - weights[i])) / weights[i], 0, 1) };
  }
  return { i: words.length - 1, k: 1 };
}

/**
 * Native export of word-by-word captions: draw only the still part (`base`: everything but the jumping word) or only
 * the jumping word at rest (`word`), so the GPU can animate the word (see nativeExport.ts). '' = normal drawing.
 */
export const karaokeSplit: { part: '' | 'base' | 'word' } = { part: '' };

/** The word being said and how it jumps: scale (around its centre) and lift (font sizes, up = negative). */
export function karaokeMotion(clip: TextClip, time: number, words: string[] = applyCase(clip.text, clip.style).split(/\s+/).filter(Boolean)) {
  const K = clip.style.karaoke;
  const mode = K?.mode;
  const u = clip.duration > 0 ? clamp((time - clip.start) / clip.duration, 0, 0.9999) : 0;
  const { i: act, k } = K ? activeWord(words, u) : { i: -1, k: 0 };
  const jumps = mode === 'pop' || mode === 'one' || mode === 'bounce';
  const scale = jumps ? 1 + 0.22 * Math.sin(Math.min(1, k * 4) * Math.PI) * (k < 0.25 ? 1 : 0) + (mode === 'pop' || mode === 'one' ? 0.12 : 0) : 1;
  const lift = mode === 'bounce' ? -Math.sin(Math.min(1, k * 3) * Math.PI) * 0.18 : 0;
  return { act, k, jumps, scale, lift, rest: jumps && mode !== 'bounce' ? 1.12 : 1 };
}

function karaokeLayout(ctx: Ctx, clip: TextClip, time: number, lines: string[], ls: number, spacing: number, lineLeft: (i: number) => number, lineY: (i: number) => number, px: number) {
  const s = clip.style;
  const K = s.karaoke;
  const colors = s.wordColors && Object.keys(s.wordColors).length ? s.wordColors : null;
  if (!K && !colors) return null;
  // the words, where they are
  const words: WordBox[] = [];
  lines.forEach((line, li) => {
    let cur: WordBox | null = null;
    for (const g of glyphsOf(ctx, line, ls)) {
      if (/\s/.test(g.ch)) {
        cur = null;
        continue;
      }
      if (!cur) words.push((cur = { line: li, x: lineLeft(li) + g.x, w: 0, y: lineY(li), text: '' }));
      cur.w = lineLeft(li) + g.x + g.w - spacing - cur.x;
      cur.text += g.ch;
    }
  });
  if (!words.length) return null;
  const mo = karaokeMotion(clip, time, words.map((w) => w.text));
  const { act } = mo;
  const mode = K?.mode;
  const part = mo.jumps ? karaokeSplit.part : '';
  const coloured = (w: number) => (K && (w === act || (mode === 'fill' && w < act)) ? (mode === 'box' ? null : K.color) : (colors?.[w] ?? null));
  const redraw = (w: number) => coloured(w) !== null || (K && w === act && (mode === 'pop' || mode === 'bounce' || mode === 'one'));
  const hide: CharFx = (_i, _n, w) => {
    if (part === 'word') return { alpha: 0 };
    if (K && (mode === 'reveal' || mode === 'one') && w > act) return { alpha: 0 };
    if (K && mode === 'one' && w < act) return { alpha: 0 };
    return redraw(w) ? { alpha: 0 } : {};
  };
  // a little pop as each word starts (split: the word at rest, the GPU makes it jump)
  const popK = part === 'word' ? mo.rest : mo.scale;
  const draw = (alpha: number) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'transparent';
    ctx.textAlign = 'left';
    words.forEach((wb, w) => {
      if (!redraw(w)) return;
      if ((part === 'word' && w !== act) || (part === 'base' && w === act)) return;
      if (K && (mode === 'reveal' || mode === 'one') && w > act) return;
      ctx.save();
      const cx = wb.x + wb.w / 2;
      ctx.translate(cx, wb.y + (K && w === act && part !== 'word' ? mo.lift * px : 0));
      if (K && w === act && (mode === 'pop' || mode === 'one' || mode === 'bounce')) ctx.scale(popK, popK);
      const x = -wb.w / 2;
      if (s.strokeWidth > 0) {
        ctx.lineWidth = s.strokeWidth * px;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = s.strokeColor;
        ctx.strokeText(wb.text, x, 0);
      }
      ctx.fillStyle = coloured(w) ?? s.color;
      ctx.fillText(wb.text, x, 0);
      ctx.restore();
    });
    ctx.restore();
  };
  const ab = K && mode === 'box' && act >= 0 && part !== 'word' ? words[act] : null;
  return { hide, draw, box: ab ? { x: ab.x, y: ab.y, w: ab.w, color: K!.box ?? K!.color } : null };
}

/** "Formas": a vector shape clip (lib/shapes.ts), placed / animated like a text. Sizes are fractions of H. */
function drawShape(ctx: Ctx, W: number, H: number, clip: TextClip, an: AnimState): TextHit {
  const s = clip.style;
  const sh = s.shape!;
  const line = isLineKind(sh.kind);
  const w = Math.max(1, sh.w * H);
  const h = line ? 0 : Math.max(1, sh.h * H);
  const weight = Math.max(0.5, sh.weight * H);
  const k = Math.max(0.01, s.scale ?? 1);
  const sk = k * an.scale;
  const cx = s.x * W;
  const cy = s.y * H;
  const rotation = s.rotation ?? 0;
  const pad = weight * (line ? 4 : 1);
  const hit: TextHit = { clipId: clip.id, cx, cy, w: (w + pad * 2) * k, h: Math.max(h + pad * 2, H * 0.04) * k, rotation };
  const alpha = clamp(an.alpha * (s.opacity ?? 1), 0, 1);
  if (alpha <= 0.002) return hit;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx + an.dx * H * 0.08, cy + an.dy * H * 0.08);
  const rot = rotation + an.rot;
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  ctx.scale(an.scale * an.sx * k, an.scale * an.sy * k);
  const anyCtx = ctx as unknown as { filter?: string };
  const filters: string[] = [];
  if (an.blur > 0.002) filters.push(`blur(${(an.blur * H * 0.08).toFixed(1)}px)`);
  if (an.hue) filters.push(`hue-rotate(${Math.round(an.hue)}deg)`);
  if (filters.length && 'filter' in ctx) anyCtx.filter = filters.join(' ');
  if (an.wipe < 1) {
    // "Barrido" draws the shape from left to right — a line or arrow looks like it's being drawn
    ctx.beginPath();
    ctx.rect(-w / 2 - pad * 2, -h / 2 - pad * 4 - H, (w + pad * 4) * Math.max(0, an.wipe), h + pad * 8 + H * 2);
    ctx.clip();
  }
  if (s.shadow) {
    const d = (s.shadowDist ?? 0.05) * H * 0.2;
    const a = ((s.shadowAngle ?? 90) * Math.PI) / 180;
    ctx.shadowColor = s.shadowColor ? withAlpha(s.shadowColor, 0.85) : 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = (s.shadowBlur ?? 0.15) * H * 0.15 * sk;
    ctx.shadowOffsetX = Math.cos(a) * d * sk;
    ctx.shadowOffsetY = Math.sin(a) * d * sk;
  }
  const dash = sh.dash === 'dash' ? [weight * 3, weight * 2] : sh.dash === 'dot' ? [0.01, weight * 2] : [];
  ctx.lineWidth = weight;
  ctx.strokeStyle = s.strokeColor;
  ctx.fillStyle = s.strokeColor;
  if (line) {
    const capOf = (c: string | undefined): CanvasLineCap => (c === 'round' || sh.dash === 'dot' ? 'round' : c === 'square' ? 'square' : 'butt');
    const x0 = -w / 2 + capBack(sh.capStart, weight);
    const x1 = w / 2 - capBack(sh.capEnd, weight);
    ctx.globalAlpha = alpha * clamp(sh.strokeOpacity ?? 1, 0, 1);
    ctx.lineCap = capOf(sh.capEnd);
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.lineTo(x1, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    drawCap(ctx, sh.capStart, -w / 2, 0, Math.PI, weight);
    drawCap(ctx, sh.capEnd, w / 2, 0, 0, weight);
  } else {
    const path = shapePath(sh, w, h);
    if (sh.fill) {
      ctx.fillStyle = s.color;
      ctx.fill(path);
      if (sh.stroke) {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      }
    }
    if (sh.stroke) {
      ctx.globalAlpha = alpha * clamp(sh.strokeOpacity ?? 1, 0, 1);
      ctx.lineJoin = 'round';
      ctx.lineCap = sh.dash === 'dot' ? 'round' : 'butt';
      ctx.setLineDash(dash);
      ctx.strokeStyle = s.strokeColor;
      ctx.stroke(path);
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
  return hit;
}

function mixHex(a: string, b: string, k: number) {
  const pa = /^#?([0-9a-f]{6})/i.exec(a);
  const pb = /^#?([0-9a-f]{6})/i.exec(b);
  if (!pa || !pb) return a;
  const x = parseInt(pa[1], 16);
  const y = parseInt(pb[1], 16);
  const ch = (sh: number) => Math.round(((x >> sh) & 255) * (1 - k) + ((y >> sh) & 255) * k);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}

/** shapes behind a recipe's letters (box, pill, marker, slanted tag…), around the block or under each line */
function drawRecipeBg(ctx: Ctx, shape: BgShape, c: string, c2: string, w: number, boxW: number, boxH: number, px: number, lines: [number, number, number][], lineH: number) {
  ctx.save();
  ctx.fillStyle = c;
  ctx.strokeStyle = c;
  ctx.beginPath();
  if (shape === 'box') ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, px * 0.12);
  else if (shape === 'pill') ctx.roundRect(-boxW / 2 - px * 0.2, -boxH / 2, boxW + px * 0.4, boxH, boxH / 2);
  else if (shape === 'circle') ctx.ellipse(0, 0, boxW * 0.62, Math.max(boxH * 0.9, boxW * 0.3), 0, 0, Math.PI * 2);
  else if (shape === 'mark') {
    for (const [x, y, lw] of lines) {
      if (lw <= 0) continue;
      ctx.moveTo(x - px * 0.15, y - px * 0.1);
      ctx.lineTo(x + lw + px * 0.18, y - px * 0.16);
      ctx.lineTo(x + lw + px * 0.12, y + px * 0.42);
      ctx.lineTo(x - px * 0.1, y + px * 0.46);
      ctx.closePath();
    }
  } else if (shape === 'underline') {
    for (const [x, y, lw] of lines) if (lw > 0) ctx.roundRect(x - px * 0.05, y + px * 0.28, lw + px * 0.1, px * 0.2, px * 0.1);
  } else if (shape === 'skew') {
    ctx.fillStyle = c2;
    ctx.moveTo(-boxW / 2 + px * 0.06, -boxH / 2 + px * 0.12);
    ctx.lineTo(boxW / 2 + px * 0.42, -boxH / 2 + px * 0.12);
    ctx.lineTo(boxW / 2 + px * 0.18, boxH / 2 + px * 0.12);
    ctx.lineTo(-boxW / 2 - px * 0.18, boxH / 2 + px * 0.12);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.fillStyle = c;
    ctx.moveTo(-boxW / 2 - px * 0.06, -boxH / 2);
    ctx.lineTo(boxW / 2 + px * 0.3, -boxH / 2);
    ctx.lineTo(boxW / 2 + px * 0.06, boxH / 2);
    ctx.lineTo(-boxW / 2 - px * 0.3, boxH / 2);
    ctx.closePath();
  } else if (shape === 'double') {
    ctx.lineWidth = px * 0.05;
    ctx.strokeStyle = c2;
    ctx.strokeRect(-boxW / 2 + px * 0.1, -boxH / 2 + px * 0.1, boxW, boxH);
    ctx.beginPath();
    ctx.rect(-boxW / 2, -boxH / 2, boxW, boxH);
  } else if (shape === 'ribbon') {
    const h = boxH * 0.8;
    ctx.fillStyle = c2;
    for (const sg of [-1, 1]) {
      ctx.beginPath();
      const x0 = (sg * boxW) / 2;
      ctx.moveTo(x0 - sg * px * 0.2, -h / 2 + px * 0.25);
      ctx.lineTo(x0 + sg * px * 0.6, -h / 2 + px * 0.25);
      ctx.lineTo(x0 + sg * px * 0.35, px * 0.25);
      ctx.lineTo(x0 + sg * px * 0.6, h / 2 + px * 0.25);
      ctx.lineTo(x0 - sg * px * 0.2, h / 2 + px * 0.25);
      ctx.closePath();
      ctx.fill();
    }
    ctx.beginPath();
    ctx.fillStyle = c;
    ctx.rect(-boxW / 2, -h / 2, boxW, h);
  } else if (shape === 'frame') {
    ctx.lineWidth = px * w;
    ctx.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);
    ctx.restore();
    return;
  }
  void lineH;
  ctx.fill();
  ctx.restore();
}

/** little things around a recipe's text */
function drawRecipeDeco(ctx: Ctx, kind: string, c: string, boxW: number, boxH: number, px: number, sk: number) {
  ctx.save();
  ctx.fillStyle = c;
  ctx.strokeStyle = c;
  if (kind === 'line') {
    ctx.lineWidth = Math.max(1, px * 0.03);
    for (const sg of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-boxW * 0.35, (sg * boxH) / 2 + sg * px * 0.05);
      ctx.lineTo(boxW * 0.35, (sg * boxH) / 2 + sg * px * 0.05);
      ctx.stroke();
    }
  } else {
    if (kind === 'sparkle' || kind === 'star') {
      ctx.shadowColor = c;
      ctx.shadowBlur = px * 0.3 * sk;
    }
    AROUND.forEach(([ax, ay, r], i) => {
      const x = (ax * boxW) / 2;
      const y = (ay * boxH) / 2;
      if (kind === 'heart') heart(ctx, x, y, r * px);
      else if (kind === 'dot') {
        ctx.fillStyle = i % 2 ? c : mixWhite(c, 0.5);
        ctx.beginPath();
        ctx.arc(x, y, r * px * 0.35, 0, Math.PI * 2);
        ctx.fill();
      } else if (kind === 'star') {
        ctx.beginPath();
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
          const rr = (k % 2 ? 0.4 : 1) * r * px * 0.7;
          ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
        }
        ctx.closePath();
        ctx.fill();
      } else star4(ctx, x, y, r * px);
    });
  }
  ctx.restore();
}

/** A pretend text clip, for the thumbnails of the panels. */
export function sampleClip(text: string, style: TextStyle, anim?: TextClip['anim']): TextClip {
  return { id: 'sample', type: 'text', trackId: '', start: 0, duration: 100, text, style, animation: 'none', anim: anim ?? {} };
}

let measureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
/** Size of a text on a W×H canvas at time t (its box, as drawn), without drawing it anywhere visible. */
export function textBox(clip: TextClip, W: number, H: number, t: number): TextHit {
  measureCtx ??= (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')).getContext('2d') as CanvasRenderingContext2D;
  return drawText(measureCtx, W, H, clip, t);
}
