import type { TextAnim, TextClip, TextDeco, TextStyle } from '../types';
import { RECIPE_EFFECTS } from './textRecipes';

/**
 * Catalog of the text looks: "Estilos" (quick colour sets), "Efectos", "Burbujas", "Animaciones" and "Plantillas"
 * (a font + style + effect + animation together). All drawn by code (lib/textDraw.ts), no image files: free, light,
 * the same in the preview and the export.
 */

export interface TextEffect {
  id: string;
  name: string;
  /** group in the lists ("Tendencias" shows the `trending` ones of every group) */
  cat: string;
  trending?: boolean;
  /** how it is drawn (lib/textDraw.ts); default = id */
  algo?: string;
  /** what the effect sets when picked (its colours) */
  patch?: Partial<TextStyle>;
  /** the effect uses effectColor (its colour can be changed) */
  color?: boolean;
  /** layered recipes (lib/textRecipes.ts): family + palette names, translated one by one */
  parts?: [string, string];
}

export const EFFECT_CATS = ['Tendencias', 'Clásica', '3D', 'Brillo', 'Metal', 'Con textura', 'Cómic', 'Colores', 'Fondo', 'Elegante'];

const BLACK = '#000000';
const E = (id: string, name: string, cat: string, patch: Partial<TextStyle>, extra: Partial<TextEffect> = {}): TextEffect => ({ id, name, cat, patch, ...extra });

export const TEXT_EFFECTS: TextEffect[] = [
  // Clásica
  E('outline', 'Contorno', 'Clásica', { color: '#ffffff', strokeColor: BLACK, strokeWidth: 0.14 }, { algo: '' }),
  E('outline2', 'Doble borde', 'Clásica', { effectColor: '#facc15', strokeWidth: 0.12, strokeColor: BLACK, color: '#ffffff' }, { color: true, trending: true }),
  E('outline2w', 'Doble borde blanco', 'Clásica', { effectColor: '#ffffff', strokeWidth: 0.12, strokeColor: BLACK, color: '#ef4444' }, { algo: 'outline2', color: true }),
  E('triple', 'Triple borde', 'Clásica', { color: '#ffffff', strokeColor: '#ef4444', effectColor: '#facc15', strokeWidth: 0.1 }, { color: true }),
  E('softshadow', 'Sombra suave', 'Clásica', {}),
  E('longshadow', 'Sombra larga', 'Clásica', { effectColor: BLACK }, { color: true }),
  E('extrude', '3D', 'Clásica', { effectColor: '#7c2d12', color: '#facc15', strokeWidth: 0.06, strokeColor: BLACK }, { color: true, trending: true }),
  E('hollow', 'Solo borde', 'Clásica', { strokeWidth: 0 }),
  E('split', 'Dos tonos', 'Clásica', { color: '#ffffff', effectColor: '#facc15' }, { color: true }),
  E('box', 'Caja por línea', 'Clásica', { effectColor: '#ffffff', color: '#111111', strokeWidth: 0, shadow: false }, { color: true }),
  E('highlight', 'Resaltado', 'Clásica', { effectColor: '#facc15', color: '#111111', strokeWidth: 0, shadow: false }, { color: true }),
  // Brillo
  E('neon', 'Neón', 'Brillo', { color: '#22d3ee', strokeWidth: 0 }, { trending: true }),
  E('neon-pink', 'Neón rosa', 'Brillo', { color: '#f472b6', strokeWidth: 0 }, { algo: 'neon' }),
  E('neon-green', 'Neón verde', 'Brillo', { color: '#4ade80', strokeWidth: 0 }, { algo: 'neon' }),
  E('neon-purple', 'Neón morado', 'Brillo', { color: '#c084fc', strokeWidth: 0 }, { algo: 'neon' }),
  E('glowline', 'Contorno brillante', 'Brillo', { strokeColor: '#a855f7', strokeWidth: 0.1, color: '#ffffff' }),
  E('aura', 'Aura', 'Brillo', { color: '#ffffff', strokeWidth: 0, glow: 0.9, glowColor: '#fde047' }, { algo: '' }),
  E('sparkle', 'Chispas', 'Brillo', { color: '#ffffff', effectColor: '#fde047', strokeWidth: 0.06, strokeColor: BLACK }, { color: true, trending: true }),
  E('shine', 'Destello', 'Brillo', { color: '#fde047', strokeWidth: 0.06, strokeColor: '#78350f' }),
  // Metal
  E('gold', 'Oro', 'Metal', { strokeWidth: 0.08, strokeColor: '#3b2500' }, { trending: true }),
  E('chrome', 'Cromo', 'Metal', { strokeWidth: 0.08, strokeColor: '#111111' }),
  E('silver', 'Plata', 'Metal', { strokeWidth: 0.06, strokeColor: '#27272a' }),
  E('bronze', 'Bronce', 'Metal', { strokeWidth: 0.06, strokeColor: '#3f1d0b' }),
  E('rosegold', 'Oro rosa', 'Metal', { strokeWidth: 0.06, strokeColor: '#4c1d1d' }),
  // Con textura
  E('brush', 'Pincel', 'Con textura', { effectColor: '#facc15', color: '#111111', strokeWidth: 0, shadow: false }, { color: true, trending: true }),
  E('tape', 'Cinta', 'Con textura', { effectColor: '#ef4444', color: '#ffffff', strokeWidth: 0, shadow: false }, { color: true }),
  E('torn', 'Papel', 'Con textura', { effectColor: '#f5f0e6', color: '#111111', strokeWidth: 0, shadow: false }, { color: true }),
  E('splash', 'Salpicadura', 'Con textura', { color: '#ffffff', effectColor: '#ec4899', strokeWidth: 0.1, strokeColor: BLACK }, { color: true, trending: true }),
  E('halftone', 'Puntos', 'Con textura', { effectColor: '#ef4444', color: '#ffffff', strokeWidth: 0.1, strokeColor: BLACK }, { color: true }),
  E('grunge', 'Desgastado', 'Con textura', { color: '#ffffff', strokeWidth: 0 }),
  E('scanline', 'Líneas', 'Con textura', { color: '#22d3ee', strokeWidth: 0 }),
  E('candy', 'Caramelo', 'Con textura', { color: '#f472b6', effectColor: '#ffffff', strokeWidth: 0.08, strokeColor: '#831843' }, { color: true }),
  E('glitch', 'Glitch', 'Con textura', { color: '#ffffff', strokeWidth: 0 }, { trending: true }),
  // Cómic
  E('burst', 'Explosión', 'Cómic', { color: '#ffffff', effectColor: '#ef4444', strokeWidth: 0.1, strokeColor: BLACK }, { color: true, trending: true }),
  E('sticker', 'Pegatina', 'Cómic', { color: '#111111', effectColor: '#ffffff', strokeWidth: 0 }, { color: true, trending: true }),
  E('hardshadow', 'Sombra cómic', 'Cómic', { effectColor: '#ef4444', strokeWidth: 0.1, strokeColor: BLACK }, { color: true }),
  E('hardshadow-blue', 'Sombra azul', 'Cómic', { effectColor: '#2563eb', color: '#ffffff', strokeWidth: 0.12, strokeColor: BLACK }, { algo: 'hardshadow', color: true }),
  E('retro', 'Retro', 'Cómic', { effectColor: '#ec4899', color: '#fde047', strokeWidth: 0 }, { color: true }),
  E('pixel', 'Píxel', 'Cómic', { color: '#a3e635', effectColor: '#166534', strokeWidth: 0 }, { color: true }),
  E('emboss', 'Relieve', 'Cómic', { color: '#9ca3af', strokeWidth: 0 }),
  E('hearts', 'Corazones', 'Cómic', { color: '#ffffff', effectColor: '#f43f5e', strokeWidth: 0.1, strokeColor: '#be123c' }, { color: true, trending: true }),
  // Colores
  E('gradient', 'Degradado', 'Colores', { color: '#f472b6', effectColor: '#8b5cf6', strokeWidth: 0 }, { color: true }),
  E('sunset', 'Atardecer', 'Colores', { color: '#fde047', effectColor: '#f43f5e', strokeWidth: 0 }, { algo: 'gradient', color: true }),
  E('ocean', 'Océano', 'Colores', { color: '#67e8f9', effectColor: '#2563eb', strokeWidth: 0 }, { algo: 'gradient', color: true }),
  E('rainbow', 'Arcoíris', 'Colores', { strokeWidth: 0.08, strokeColor: '#111111' }, { trending: true }),
  E('fire', 'Fuego', 'Colores', { strokeWidth: 0.06, strokeColor: '#450a0a' }, { trending: true }),
  E('ice', 'Hielo', 'Colores', { strokeWidth: 0.06, strokeColor: '#082f49' }),
  // ~350 more made of layers (family × palette)
  ...RECIPE_EFFECTS.map((r) => ({ id: r.id, name: r.parts.join(' · '), parts: r.parts, cat: r.cat, trending: r.trending, algo: 'recipe', patch: r.recipe.patch, color: true })),
];
/** the name to show (recipes: "Bloque 3D · Rosa", each half translated by `tr`) */
export const effectLabel = (e: TextEffect, tr: (s: string) => string = (s) => s) => (e.parts ? `${tr(e.parts[0])} · ${tr(e.parts[1])}` : e.name);

const effectById = new Map(TEXT_EFFECTS.map((e) => [e.id, e]));
export const effectInfo = (id?: string) => (id ? effectById.get(id) : undefined);
/** How an effect is drawn (presets share drawings: "Neón rosa" is "neon"). Unknown ids draw as themselves. */
export const effectAlgo = (id?: string) => (id ? (effectById.get(id)?.algo ?? id) : '');
export const effectsIn = (cat: string) => TEXT_EFFECTS.filter((e) => (cat === 'Tendencias' ? e.trending : e.cat === cat));

export interface Bubble {
  id: string;
  name: string;
  /** default colour of the shape (text turns dark on light shapes) */
  color: string;
}

export const BUBBLES: Bubble[] = [
  { id: 'speech', name: 'Bocadillo', color: '#ffffff' },
  { id: 'oval', name: 'Bocadillo redondo', color: '#ffffff' },
  { id: 'thought', name: 'Pensamiento', color: '#ffffff' },
  { id: 'shout', name: 'Grito', color: '#fde047' },
  { id: 'rect', name: 'Recuadro', color: '#ffffff' },
  { id: 'pill', name: 'Píldora', color: '#111111' },
  { id: 'tag', name: 'Etiqueta', color: '#f97316' },
  { id: 'ribbon', name: 'Banda', color: '#dc2626' },
  { id: 'paper', name: 'Papel rasgado', color: '#f5f0e6' },
  { id: 'note', name: 'Nota', color: '#fde68a' },
  { id: 'frame', name: 'Marco', color: '#ffffff' },
  { id: 'circle', name: 'Círculo', color: '#22d3ee' },
  { id: 'arrow', name: 'Flecha', color: '#22c55e' },
  { id: 'heart', name: 'Corazón', color: '#f43f5e' },
  { id: 'star', name: 'Estrella', color: '#facc15' },
  { id: 'speech-r', name: 'Bocadillo derecho', color: '#ffffff' },
  { id: 'speech-sq', name: 'Bocadillo cuadrado', color: '#ffffff' },
  { id: 'chat', name: 'Mensaje enviado', color: '#3b82f6' },
  { id: 'chat-l', name: 'Mensaje recibido', color: '#e5e7eb' },
  { id: 'oval-plain', name: 'Óvalo', color: '#ffffff' },
  { id: 'roundrect', name: 'Rectángulo redondeado', color: '#ffffff' },
  { id: 'whisper', name: 'Susurro', color: '#ffffff' },
  { id: 'cloud', name: 'Nube', color: '#ffffff' },
  { id: 'burst2', name: 'Explosión', color: '#ef4444' },
  { id: 'badge', name: 'Insignia', color: '#facc15' },
  { id: 'hexagon', name: 'Hexágono', color: '#8b5cf6' },
  { id: 'ticket', name: 'Entrada', color: '#fde68a' },
  { id: 'lower', name: 'Rótulo', color: '#111827' },
  { id: 'stamp', name: 'Sello', color: '#dc2626' },
  { id: 'sticker', name: 'Pegatina', color: '#ffffff' },
  { id: 'arrow-l', name: 'Flecha izquierda', color: '#22c55e' },
];

/** Is this colour light (dark text reads better on it)? */
export function isLight(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150;
}

/* ---------------- animations ---------------- */

/** The state an animation gives the text at one moment (combined by lib/textDraw.ts). Lengths are in "em". */
export interface AnimState {
  alpha: number;
  scale: number;
  sx: number;
  sy: number;
  dx: number;
  dy: number;
  rot: number;
  blur: number;
  /** part of the text shown from the left (0…1), "Barrido" */
  wipe: number;
  /** part of the letters shown (0…1), "Máquina de escribir" */
  reveal: number;
  hue: number;
  glow: number;
  /** per letter (i of n, w = word index of that letter, nw words) */
  chars: ((i: number, n: number, w: number, nw: number) => Partial<Pick<AnimState, 'alpha' | 'scale' | 'dx' | 'dy' | 'rot'>>)[];
}

export const restState = (): AnimState => ({ alpha: 1, scale: 1, sx: 1, sy: 1, dx: 0, dy: 0, rot: 0, blur: 0, wipe: 1, reveal: 1, hue: 0, glow: 0, chars: [] });

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const outCubic = (p: number) => 1 - Math.pow(1 - p, 3);
const outBack = (p: number) => {
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2);
};
const outElastic = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1);
const outBounce = (p: number) => {
  const n = 7.5625, d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
};
/** progress of letter i when they arrive one after another (they overlap, each takes `each` of the time) */
const stagger = (p: number, i: number, n: number, each = 0.45) => clamp01((p - (1 - each) * (n > 1 ? i / (n - 1) : 0)) / each);
const noise = (x: number) => {
  const s = Math.sin(x * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

/** An entrance / exit: p goes 0 → 1 as the text arrives (exits get it reversed: 1 → 0 while leaving). */
type Shape = (p: number, st: AnimState) => void;

export interface AnimDef {
  id: string;
  name: string;
  fn: Shape;
}

const IN: AnimDef[] = [
  { id: 'fade', name: 'Fundido', fn: (p, s) => void (s.alpha *= p) },
  { id: 'pop', name: 'Pop', fn: (p, s) => ((s.scale *= 0.5 + 0.5 * outBack(p)), (s.alpha *= clamp01(p * 3))) },
  { id: 'grow', name: 'Crecer', fn: (p, s) => ((s.scale *= Math.max(0.001, outCubic(p))), (s.alpha *= clamp01(p * 2))) },
  { id: 'shrink', name: 'Encoger', fn: (p, s) => ((s.scale *= 1 + (1 - outCubic(p)) * 1.2), (s.alpha *= p)) },
  { id: 'up', name: 'Subir', fn: (p, s) => ((s.dy += (1 - outCubic(p)) * 1.2), (s.alpha *= p)) },
  { id: 'down', name: 'Bajar', fn: (p, s) => ((s.dy -= (1 - outCubic(p)) * 1.2), (s.alpha *= p)) },
  { id: 'left', name: 'Desde la derecha', fn: (p, s) => ((s.dx += (1 - outCubic(p)) * 4), (s.alpha *= p)) },
  { id: 'right', name: 'Desde la izquierda', fn: (p, s) => ((s.dx -= (1 - outCubic(p)) * 4), (s.alpha *= p)) },
  { id: 'blur', name: 'Desenfoque', fn: (p, s) => ((s.blur += (1 - outCubic(p)) * 0.35), (s.alpha *= p)) },
  { id: 'typewriter', name: 'Máquina de escribir', fn: (p, s) => void (s.reveal = Math.min(s.reveal, p)) },
  { id: 'wipe', name: 'Barrido', fn: (p, s) => void (s.wipe = Math.min(s.wipe, outCubic(p))) },
  {
    id: 'letters',
    name: 'Letra a letra',
    fn: (p, s) => void s.chars.push((i, n) => {
      const q = stagger(p, i, n);
      return { alpha: q, dy: (1 - outCubic(q)) * 0.5 };
    }),
  },
  {
    id: 'words',
    name: 'Palabra a palabra',
    fn: (p, s) => void s.chars.push((_i, _n, w, nw) => {
      const q = stagger(p, w, nw, 0.5);
      return { alpha: clamp01(q * 2), scale: 0.4 + 0.6 * outBack(q) };
    }),
  },
  {
    id: 'drop',
    name: 'Caída de letras',
    fn: (p, s) => void s.chars.push((i, n) => {
      const q = stagger(p, i, n, 0.5);
      return { alpha: clamp01(q * 4), dy: -(1 - outBounce(q)) * 1.6 };
    }),
  },
  { id: 'bounce', name: 'Rebote', fn: (p, s) => ((s.dy -= (1 - outBounce(p)) * 2.2), (s.alpha *= clamp01(p * 4))) },
  { id: 'elastic', name: 'Elástico', fn: (p, s) => ((s.scale *= Math.max(0.001, outElastic(p))), (s.alpha *= clamp01(p * 4))) },
  { id: 'spin', name: 'Girar', fn: (p, s) => ((s.rot -= (1 - outCubic(p)) * 270), (s.scale *= Math.max(0.001, outCubic(p)))) },
  { id: 'flip', name: 'Voltear', fn: (p, s) => void (s.sx *= Math.max(0.001, Math.sin((outCubic(p) * Math.PI) / 2))) },
  { id: 'stretch', name: 'Estirar', fn: (p, s) => ((s.sx *= 1 + (1 - outCubic(p)) * 2), (s.sy *= Math.max(0.001, outCubic(p))), (s.alpha *= p)) },
  { id: 'flicker', name: 'Neón parpadeante', fn: (p, s) => ((s.alpha *= p >= 0.85 ? 1 : p < 0.06 ? 0 : noise(Math.floor(p * 24)) > 0.45 ? 0.9 : 0.08), (s.glow += p < 1 ? 0.6 : 0)) },
];

/** Exits: the same movements leaving (sliding ones go on in their direction). */
const OUT: AnimDef[] = [
  ...IN.filter((a) => !['up', 'down', 'left', 'right', 'bounce', 'drop'].includes(a.id)).map((a) =>
    a.id === 'grow' ? { ...a, name: 'Encoger' } : a.id === 'shrink' ? { ...a, name: 'Crecer' } : a,
  ),
  { id: 'up', name: 'Subir', fn: (p, s) => ((s.dy -= (1 - outCubic(p)) * 1.2), (s.alpha *= p)) },
  { id: 'down', name: 'Bajar', fn: (p, s) => ((s.dy += (1 - outCubic(p)) * 1.2), (s.alpha *= p)) },
  { id: 'left', name: 'Hacia la izquierda', fn: (p, s) => ((s.dx -= (1 - outCubic(p)) * 4), (s.alpha *= p)) },
  { id: 'right', name: 'Hacia la derecha', fn: (p, s) => ((s.dx += (1 - outCubic(p)) * 4), (s.alpha *= p)) },
  {
    id: 'drop',
    name: 'Caída de letras',
    fn: (p, s) => void s.chars.push((i, n) => {
      const q = stagger(p, n - 1 - i, n, 0.5);
      return { alpha: clamp01(q * 3), dy: (1 - q) * (1 - q) * 2.5 };
    }),
  },
];

/** Loops: t = cycles since the text started (0…∞). */
type LoopFn = (t: number, s: AnimState) => void;
export interface LoopDef {
  id: string;
  name: string;
  fn: LoopFn;
}
const TAU = Math.PI * 2;
const LOOP: LoopDef[] = [
  { id: 'pulse', name: 'Latido', fn: (t, s) => void (s.scale *= 1 + 0.07 * Math.max(0, Math.sin(t * TAU))) },
  { id: 'float', name: 'Flotar', fn: (t, s) => void (s.dy += Math.sin(t * TAU) * 0.15) },
  { id: 'swing', name: 'Balanceo', fn: (t, s) => void (s.rot += Math.sin(t * TAU) * 7) },
  { id: 'shake', name: 'Temblor', fn: (t, s) => ((s.dx += (noise(Math.floor(t * 12)) - 0.5) * 0.12), (s.dy += (noise(Math.floor(t * 12) + 7) - 0.5) * 0.12)) },
  { id: 'wave', name: 'Ola', fn: (t, s) => void s.chars.push((i) => ({ dy: Math.sin(t * TAU - i * 0.6) * 0.16 })) },
  { id: 'jump', name: 'Saltitos', fn: (t, s) => void s.chars.push((i, n) => ({ dy: -Math.max(0, Math.sin(t * TAU - (i / Math.max(1, n)) * TAU)) * 0.25 })) },
  { id: 'jelly', name: 'Gelatina', fn: (t, s) => ((s.sx *= 1 + Math.sin(t * TAU) * 0.08), (s.sy *= 1 - Math.sin(t * TAU) * 0.08)) },
  { id: 'blink', name: 'Parpadeo', fn: (t, s) => void (s.alpha *= (t % 1) < 0.5 ? 1 : 0.25) },
  { id: 'glow', name: 'Brillo latente', fn: (t, s) => void (s.glow += 0.35 + 0.35 * Math.sin(t * TAU)) },
  { id: 'rainbow', name: 'Arcoíris', fn: (t, s) => void (s.hue += (t % 1) * 360) },
  { id: 'zoom', name: 'Zoom lento', fn: (t, s) => void (s.scale *= 1 + 0.05 * (1 - Math.cos(t * TAU)) ) },
];

export const ANIMS = { in: IN, out: OUT, loop: LOOP };
export type AnimKind = keyof typeof ANIMS;
export const ANIM_DEFAULT_DUR: Record<AnimKind, number> = { in: 0.5, out: 0.5, loop: 1.2 };

/** The animations of a text (older projects only had an entrance). */
export function textAnims(c: TextClip): { in?: TextAnim; out?: TextAnim; loop?: TextAnim } {
  if (c.anim) return c.anim;
  if (c.animation === 'pop') return { in: { id: 'pop', dur: 0.25 } };
  if (c.animation === 'fade') return { in: { id: 'fade', dur: 0.3 } };
  if (c.animation === 'slide') return { in: { id: 'up', dur: 0.3 } };
  return {};
}

/** Everything the animations do to the text at this moment. */
export function animState(c: TextClip, time: number): AnimState {
  const s = restState();
  const a = textAnims(c);
  const local = time - c.start;
  const inDur = a.in ? Math.min(a.in.dur, c.duration) : 0;
  const outDur = a.out ? Math.min(a.out.dur, c.duration - inDur * 0.5) : 0;
  if (a.loop) {
    const def = LOOP.find((d) => d.id === a.loop!.id);
    def?.fn(Math.max(0, local) / Math.max(0.1, a.loop.dur), s);
  }
  if (a.in && inDur > 0) {
    const def = IN.find((d) => d.id === a.in!.id);
    if (def) def.fn(clamp01(local / inDur), s);
  }
  if (a.out && outDur > 0) {
    const def = OUT.find((d) => d.id === a.out!.id);
    if (def) def.fn(clamp01((c.duration - local) / outDur), s);
  }
  return s;
}

/* ---------------- quick styles ("Estilos") ---------------- */

const NO_FX: Partial<TextStyle> = { effect: undefined, bubble: undefined, glow: 0, background: '' };
export const QUICK_STYLES: Partial<TextStyle>[] = [
  { ...NO_FX, color: '#ffffff', strokeWidth: 0, shadow: false },
  { ...NO_FX, color: '#ffffff', strokeColor: '#000000', strokeWidth: 0.14, shadow: true },
  { ...NO_FX, color: '#111111', strokeColor: '#ffffff', strokeWidth: 0.14, shadow: false },
  { ...NO_FX, color: '#facc15', strokeColor: '#000000', strokeWidth: 0.14, shadow: true },
  { ...NO_FX, color: '#ef4444', strokeColor: '#ffffff', strokeWidth: 0.14, shadow: false },
  { ...NO_FX, color: '#ffffff', strokeColor: '#dc2626', strokeWidth: 0.16, shadow: false },
  { ...NO_FX, color: '#ffffff', strokeWidth: 0, shadow: true, shadowBlur: 0.25, shadowDist: 0.06 },
  { ...NO_FX, color: '#ffffff', strokeWidth: 0, background: '#000000', bgOpacity: 0.75, bgRadius: 0.3, shadow: false },
  { ...NO_FX, color: '#111111', strokeWidth: 0, background: '#ffffff', bgOpacity: 1, bgRadius: 0.3, shadow: false },
  { ...NO_FX, color: '#ffffff', strokeWidth: 0, background: '#e11d48', bgOpacity: 1, bgRadius: 0.15, shadow: false },
  { ...NO_FX, color: '#111111', strokeWidth: 0, background: '#facc15', bgOpacity: 1, bgRadius: 0.15, shadow: false },
  { ...NO_FX, color: '#ffffff', strokeWidth: 0, glow: 0.6, glowColor: '#22d3ee', shadow: false },
  { ...NO_FX, color: '#ffffff', strokeWidth: 0, glow: 0.6, glowColor: '#f472b6', shadow: false },
  { ...NO_FX, color: '#a3e635', strokeColor: '#14532d', strokeWidth: 0.14, shadow: true },
  { ...NO_FX, color: '#f0abfc', strokeColor: '#7e22ce', strokeWidth: 0.16, shadow: false },
  { ...NO_FX, color: '#ffffff', strokeColor: '#2563eb', strokeWidth: 0.16, shadow: true },
];

/** Colour swatches for the colour rows. */
export const SWATCHES = ['#ffffff', '#d4d4d8', '#71717a', '#27272a', '#000000', '#facc15', '#f97316', '#ef4444', '#e11d48', '#ec4899', '#a855f7', '#6366f1', '#3b82f6', '#22d3ee', '#14b8a6', '#22c55e', '#a3e635', '#92400e'];

/* ---------------- templates ("Plantillas") ---------------- */

export interface TextTemplate {
  /** name shown under the tile when it isn't `name` (generated ones: the look's name; `name` stays a unique id) */
  label?: string;
  name: string;
  cat: string;
  trending?: boolean;
  text: string;
  style: Partial<TextStyle>;
  anim?: TextClip['anim'];
}

export const TEMPLATE_CATS = ['Tendencias', 'Títulos', 'Redes sociales', 'Intro y final', 'Noticias', 'Ventas', 'Cómic', 'Celebración', 'Elegante', 'Neón', 'Retro', 'Bocadillos', 'Subtítulos', 'Viajes', 'Comida', 'Deporte', 'Gaming'];

const T = (name: string, cat: string, text: string, style: Partial<TextStyle>, anim?: TextClip['anim'], trending = false): TextTemplate => ({
  // a template replaces the whole look (not just some of it)
  name,
  cat,
  trending,
  text,
  style: { ...NO_FX, shadow: false, deco: undefined, curve: 0, letterSpacing: 0, rotation: 0, case: undefined, underline: false, italic: false, ...style },
  anim,
});
/** a sticker next to the text: anchored on the text's box (−1…1), offset and size in font sizes */
const D = (file: string, ax: number, ay: number, dx: number, dy: number, size: number, r = 0, front = false): TextDeco => ({ file, ax, ay, dx, dy, s: size, r, front });
const TRENDING = true;

export const TEXT_TEMPLATES: TextTemplate[] = [
  // Títulos
  T('Básico', 'Títulos', 'Escribe aquí', { fontFamily: 'Montserrat', strokeWidth: 0.12, strokeColor: '#000000', shadow: true }),
  T('¡Wow!', 'Títulos', '¡WOW!', { fontFamily: 'Anton', color: '#facc15', strokeWidth: 0.12, strokeColor: '#000000', uppercase: true, fontSize: 0.14, effect: 'hardshadow', effectColor: '#ef4444' }, { in: { id: 'pop', dur: 0.4 }, loop: { id: 'pulse', dur: 0.8 } }, TRENDING),
  T('Viral', 'Títulos', 'VIRAL', { fontFamily: 'Bebas Neue', color: '#ffffff', strokeWidth: 0.08, strokeColor: '#000000', fontSize: 0.15, effect: 'outline2', effectColor: '#facc15', rotation: -4 }, { in: { id: 'elastic', dur: 0.6 } }, TRENDING),
  T('Fuego', 'Títulos', 'FINAL', { fontFamily: 'Luckiest Guy', fontSize: 0.13, effect: 'fire', strokeWidth: 0.06, strokeColor: '#450a0a', deco: [D('fire.png', -1, 0, -0.55, -0.1, 1.1, -10)] }, { in: { id: 'shrink', dur: 0.4 }, loop: { id: 'shake', dur: 1 } }, TRENDING),
  T('Titular', 'Títulos', 'TITULAR DEL DÍA', { fontFamily: 'Oswald', color: '#ffffff', fontSize: 0.075, bold: true, background: '#e11d48', bgOpacity: 1, bgRadius: 0.1, strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.5 } }),
  T('Cine', 'Títulos', 'CINEMATIC', { fontFamily: 'Cinzel', color: '#f5f5f4', fontSize: 0.08, letterSpacing: 0.35, bold: false, strokeWidth: 0, shadow: true, shadowBlur: 0.4, shadowDist: 0 }, { in: { id: 'blur', dur: 1 }, out: { id: 'fade', dur: 0.8 } }, TRENDING),
  T('Capítulo', 'Títulos', 'CAPÍTULO 1', { fontFamily: 'Cinzel', color: '#ffffff', fontSize: 0.06, letterSpacing: 0.5, bold: true, strokeWidth: 0, underline: true }, { in: { id: 'letters', dur: 1.2 }, out: { id: 'fade', dur: 0.6 } }),
  T('Episodio', 'Títulos', 'EPISODIO 01', { fontFamily: 'Teko', color: '#ffffff', fontSize: 0.12, strokeWidth: 0, effect: 'split', effectColor: '#22d3ee' }, { in: { id: 'right', dur: 0.5 } }),
  T('Mi vlog', 'Títulos', 'MI VLOG', { fontFamily: 'Rubik', color: '#ffffff', fontSize: 0.15, bold: true, strokeWidth: 0, effect: 'sticker', effectColor: '#f472b6', rotation: -3 }, { in: { id: 'pop', dur: 0.4 }, loop: { id: 'float', dur: 2 } }, TRENDING),
  T('Top 5', 'Títulos', 'TOP 5', { fontFamily: 'Anton', color: '#ffffff', fontSize: 0.16, strokeWidth: 0.08, strokeColor: '#000000', effect: 'extrude', effectColor: '#dc2626', deco: [D('hundred-points.png', 1, -1, 0.35, 0.1, 0.8, 12, true)] }, { in: { id: 'bounce', dur: 0.8 } }),
  T('Tutorial', 'Títulos', 'TUTORIAL', { fontFamily: 'Archivo Black', color: '#111111', fontSize: 0.08, effect: 'highlight', effectColor: '#22d3ee', strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.5 } }),
  T('3D', 'Títulos', 'POP!', { fontFamily: 'Titan One', color: '#facc15', fontSize: 0.14, effect: 'extrude', effectColor: '#9a3412', strokeWidth: 0.06, strokeColor: '#000000' }, { in: { id: 'bounce', dur: 0.8 } }),
  T('Oro', 'Títulos', 'CAMPEONES', { fontFamily: 'Alfa Slab One', fontSize: 0.1, effect: 'gold', strokeWidth: 0.08, strokeColor: '#3b2500', deco: [D('trophy.png', 0, -1, 0, -0.75, 1.2)] }, { in: { id: 'grow', dur: 0.5 }, loop: { id: 'glow', dur: 2 } }, TRENDING),
  T('Cromo', 'Títulos', 'METAL', { fontFamily: 'Black Ops One', fontSize: 0.12, effect: 'chrome', strokeWidth: 0.08, strokeColor: '#111111' }, { in: { id: 'spin', dur: 0.6 } }),
  // Redes sociales
  T('Suscríbete', 'Redes sociales', 'SUSCRÍBETE', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.065, bubble: 'pill', bubbleColor: '#dc2626', strokeWidth: 0, deco: [D('backhand-index-pointing-right.png', -1, 0, -0.9, 0.05, 1.1, 0, true)] }, { in: { id: 'pop', dur: 0.4 }, loop: { id: 'pulse', dur: 1 } }, TRENDING),
  T('Dale like', 'Redes sociales', 'DALE LIKE', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.065, bubble: 'pill', bubbleColor: '#2563eb', strokeWidth: 0, deco: [D('thumbs-up.png', -1, 0, -0.85, 0, 1.2, -12, true)] }, { in: { id: 'left', dur: 0.4 }, loop: { id: 'jump', dur: 1.2 } }, TRENDING),
  T('Comenta', 'Redes sociales', 'COMENTA', { fontFamily: 'Poppins', bold: true, color: '#111111', fontSize: 0.065, bubble: 'speech', bubbleColor: '#ffffff', strokeWidth: 0, deco: [D('index-pointing-at-the-viewer.png', 1, 1, 0.5, 0.3, 1.1, 0, true)] }, { in: { id: 'pop', dur: 0.35 } }),
  T('Comparte', 'Redes sociales', 'COMPARTE', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.065, bubble: 'pill', bubbleColor: '#16a34a', strokeWidth: 0, deco: [D('rocket.png', 1, 0, 0.85, -0.1, 1.1, 0, true)] }, { in: { id: 'right', dur: 0.4 } }),
  T('Sígueme', 'Redes sociales', 'SÍGUEME', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.065, bubble: 'pill', bubbleColor: '#db2777', strokeWidth: 0, deco: [D('red-heart.png', 1, -1, 0.2, 0.05, 0.9, 15, true)] }, { in: { id: 'elastic', dur: 0.6 }, loop: { id: 'pulse', dur: 0.9 } }, TRENDING),
  T('Link en bio', 'Redes sociales', 'LINK EN LA BIO', { fontFamily: 'Poppins', bold: true, color: '#111111', fontSize: 0.06, effect: 'box', effectColor: '#ffffff', strokeWidth: 0, deco: [D('backhand-index-pointing-right.png', -1, 0, -0.85, 0, 1, 0, true)] }, { in: { id: 'up', dur: 0.4 } }),
  T('Nuevo vídeo', 'Redes sociales', 'NUEVO VÍDEO', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.07, bubble: 'tag', bubbleColor: '#f97316', strokeWidth: 0, deco: [D('sparkles.png', 1, -1, 0.3, 0, 0.9, 0, true)] }, { in: { id: 'left', dur: 0.4 } }),
  T('Etiqueta', 'Redes sociales', 'OFERTA', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.07, bubble: 'tag', bubbleColor: '#f97316', strokeWidth: 0 }, { in: { id: 'left', dur: 0.4 }, loop: { id: 'swing', dur: 1.6 } }),
  T('Pregunta', 'Redes sociales', '¿Y tú qué opinas?', { fontFamily: 'Poppins', color: '#111111', fontSize: 0.05, effect: 'box', effectColor: '#ffffff', strokeWidth: 0, deco: [D('thinking-face.png', 1, -1, 0.3, -0.2, 1, 0, true)] }, { in: { id: 'up', dur: 0.4 } }),
  // Noticias
  T('Última hora', 'Noticias', 'ÚLTIMA HORA', { fontFamily: 'Oswald', bold: true, color: '#ffffff', fontSize: 0.06, background: '#dc2626', bgOpacity: 1, bgRadius: 0, strokeWidth: 0, y: 0.8, rotation: 0 }, { in: { id: 'wipe', dur: 0.5 }, out: { id: 'wipe', dur: 0.4 } }, TRENDING),
  T('Breaking', 'Noticias', 'BREAKING NEWS', { fontFamily: 'Bebas Neue', color: '#ffffff', fontSize: 0.08, bubble: 'ribbon', bubbleColor: '#b91c1c', strokeWidth: 0, y: 0.78 }, { in: { id: 'right', dur: 0.5 } }),
  T('Nombre', 'Noticias', 'Nombre Apellido', { fontFamily: 'Inter', bold: true, color: '#ffffff', fontSize: 0.05, background: '#000000', bgOpacity: 0.75, bgRadius: 0.1, strokeWidth: 0, x: 0.3, y: 0.86, align: 'left' }, { in: { id: 'wipe', dur: 0.5 }, out: { id: 'fade', dur: 0.4 } }),
  T('Rótulo', 'Noticias', 'Lugar · Fecha', { fontFamily: 'Inter', color: '#111111', fontSize: 0.045, background: '#ffffff', bgOpacity: 1, bgRadius: 0.2, strokeWidth: 0, x: 0.3, y: 0.9 }, { in: { id: 'up', dur: 0.4 } }),
  T('Dato', 'Noticias', 'DATO CURIOSO', { fontFamily: 'Archivo Black', color: '#111111', fontSize: 0.07, effect: 'box', effectColor: '#facc15', strokeWidth: 0, deco: [D('face-with-monocle.png', 1, -1, 0.35, -0.1, 1.1, 10, true)] }, { in: { id: 'pop', dur: 0.4 } }),
  T('Verificado', 'Noticias', 'VERIFICADO', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.065, bubble: 'pill', bubbleColor: '#16a34a', strokeWidth: 0, deco: [D('check-mark-button.png', -1, 0, -0.8, 0, 1, 0, true)] }, { in: { id: 'grow', dur: 0.4 } }),
  T('Falso', 'Noticias', 'FALSO', { fontFamily: 'Black Ops One', color: '#ffffff', fontSize: 0.09, bubble: 'rect', bubbleColor: '#dc2626', strokeWidth: 0, rotation: -8, deco: [D('cross-mark.png', 1, -1, 0.2, -0.1, 1, 0, true)] }, { in: { id: 'shrink', dur: 0.3 }, loop: { id: 'shake', dur: 0.8 } }),
  // Cómic
  T('¡Bam!', 'Cómic', 'BAM!', { fontFamily: 'Bangers', color: '#dc2626', fontSize: 0.1, bubble: 'shout', bubbleColor: '#fde047', strokeWidth: 0.06, strokeColor: '#ffffff' }, { in: { id: 'elastic', dur: 0.6 }, loop: { id: 'shake', dur: 0.8 } }, TRENDING),
  T('Cómic', 'Cómic', 'ZAS!', { fontFamily: 'Luckiest Guy', color: '#ffffff', fontSize: 0.13, effect: 'hardshadow', effectColor: '#2563eb', strokeWidth: 0.12, strokeColor: '#000000', rotation: 6 }, { in: { id: 'pop', dur: 0.3 }, loop: { id: 'jelly', dur: 0.8 } }),
  T('Boom', 'Cómic', 'BOOM!', { fontFamily: 'Bangers', color: '#ffffff', fontSize: 0.12, effect: 'burst', effectColor: '#f97316', strokeWidth: 0.1, strokeColor: '#000000', deco: [D('collision.png', 1, -1, 0.3, 0, 1.1, 0, true)] }, { in: { id: 'shrink', dur: 0.35 }, loop: { id: 'shake', dur: 0.7 } }, TRENDING),
  T('¿Qué?', 'Cómic', '¿¡QUÉ!?', { fontFamily: 'Luckiest Guy', color: '#facc15', fontSize: 0.13, effect: 'hardshadow', effectColor: '#000000', strokeWidth: 0.1, strokeColor: '#000000', deco: [D('exploding-head.png', 0, -1, 0, -0.75, 1.3)] }, { in: { id: 'pop', dur: 0.3 }, loop: { id: 'shake', dur: 0.6 } }, TRENDING),
  T('Jajaja', 'Cómic', 'JAJAJA', { fontFamily: 'Bangers', color: '#facc15', fontSize: 0.13, strokeWidth: 0.1, strokeColor: '#000000', deco: [D('face-with-tears-of-joy.png', 1, 0, 0.7, 0, 1.2, 12, true)] }, { in: { id: 'words', dur: 0.5 }, loop: { id: 'jelly', dur: 0.6 } }),
  T('Atención', 'Cómic', 'ATENCIÓN', { fontFamily: 'Black Ops One', color: '#ffffff', fontSize: 0.1, effect: 'sticker', effectColor: '#111111', strokeWidth: 0, deco: [D('megaphone.png', -1, 0, -0.75, -0.2, 1.4, -15, true)] }, { in: { id: 'pop', dur: 0.3 }, loop: { id: 'shake', dur: 0.8 } }, TRENDING),
  T('Huh', 'Cómic', 'HUH?!', { fontFamily: 'Luckiest Guy', color: '#ffffff', fontSize: 0.13, strokeWidth: 0.12, strokeColor: '#000000', deco: [D('thinking-face.png', 0, -1, 0, -0.8, 1.3)] }, { in: { id: 'drop', dur: 0.6 } }),
  T('Glitch', 'Cómic', 'GLITCH', { fontFamily: 'Rubik Mono One', fontSize: 0.09, color: '#ffffff', effect: 'glitch', strokeWidth: 0 }, { in: { id: 'flicker', dur: 0.5 }, loop: { id: 'shake', dur: 0.6 } }),
  // Celebración
  T('Cumpleaños', 'Celebración', '¡Feliz cumpleaños!', { fontFamily: 'Pacifico', color: '#fde047', fontSize: 0.09, effect: 'gradient', effectColor: '#f472b6', strokeWidth: 0, deco: [D('party-popper.png', -1, -1, -0.3, -0.1, 1.2, -10, true), D('confetti-ball.png', 1, -1, 0.3, -0.1, 1, 10, true)] }, { in: { id: 'letters', dur: 1 }, loop: { id: 'wave', dur: 1.6 } }, TRENDING),
  T('Récord', 'Celebración', '¡NUEVO RÉCORD!', { fontFamily: 'Luckiest Guy', fontSize: 0.09, effect: 'fire', strokeWidth: 0.06, strokeColor: '#450a0a', deco: [D('sports-medal.png', 0, -1, 0, -0.7, 1.2)] }, { in: { id: 'grow', dur: 0.5 }, loop: { id: 'pulse', dur: 0.9 } }),
  T('Gracias', 'Celebración', 'Gracias', { fontFamily: 'Great Vibes', color: '#ffffff', fontSize: 0.12, strokeWidth: 0, glow: 0.6, glowColor: '#fbbf24', deco: [D('folded-hands.png', 1, 0, 0.6, 0, 1, 0, true)] }, { in: { id: 'letters', dur: 1.2 } }),
  T('Fiesta', 'Celebración', 'FIESTA', { fontFamily: 'Monoton', color: '#f472b6', fontSize: 0.1, effect: 'neon', strokeWidth: 0, deco: [D('partying-face.png', 1, -1, 0.3, -0.1, 1.1, 10, true)] }, { in: { id: 'flicker', dur: 0.8 }, loop: { id: 'rainbow', dur: 3 } }),
  T('Elegante', 'Celebración', 'Feliz aniversario', { fontFamily: 'Great Vibes', color: '#fef3c7', fontSize: 0.1, strokeWidth: 0, shadow: true, shadowBlur: 0.3, shadowDist: 0.03, glow: 0.3, glowColor: '#fbbf24' }, { in: { id: 'letters', dur: 1.4 } }),
  T('Corazón', 'Celebración', 'Te quiero', { fontFamily: 'Pacifico', color: '#ffffff', fontSize: 0.07, bubble: 'heart', bubbleColor: '#f43f5e', strokeWidth: 0 }, { in: { id: 'elastic', dur: 0.7 }, loop: { id: 'pulse', dur: 0.8 } }),
  // Elegante
  T('Script', 'Elegante', 'Summer', { fontFamily: 'Pacifico', color: '#ffffff', fontSize: 0.11, effect: 'gradient', effectColor: '#fb7185', strokeWidth: 0 }, { in: { id: 'letters', dur: 1 }, loop: { id: 'wave', dur: 1.6 } }),
  T('Rose', 'Elegante', 'Rose', { fontFamily: 'Playfair Display', color: '#ffffff', fontSize: 0.14, bold: false, effect: 'rosegold', strokeWidth: 0, shadow: true, shadowBlur: 0.3 }, { in: { id: 'blur', dur: 1 } }, TRENDING),
  T('Boda', 'Elegante', 'Nuestra boda', { fontFamily: 'Great Vibes', color: '#ffffff', fontSize: 0.11, strokeWidth: 0, glow: 0.4, glowColor: '#ffffff' }, { in: { id: 'fade', dur: 1.2 }, out: { id: 'fade', dur: 1 } }),
  T('Minimal', 'Elegante', 'minimal', { fontFamily: 'Montserrat', bold: false, color: '#ffffff', fontSize: 0.06, letterSpacing: 0.45, case: 'lower', strokeWidth: 0 }, { in: { id: 'blur', dur: 0.8 }, out: { id: 'blur', dur: 0.6 } }),
  T('Revista', 'Elegante', 'EDITORIAL', { fontFamily: 'Bodoni Moda', color: '#ffffff', fontSize: 0.1, bold: true, italic: true, letterSpacing: 0.08, strokeWidth: 0, shadow: true }, { in: { id: 'up', dur: 0.6 } }),
  T('Papel', 'Elegante', 'Recuerdos', { fontFamily: 'Special Elite', color: '#292524', fontSize: 0.07, bubble: 'paper', bubbleColor: '#f5f0e6', strokeWidth: 0 }, { in: { id: 'typewriter', dur: 1.2 } }),
  // Neón
  T('Neón', 'Neón', 'NEÓN', { fontFamily: 'Monoton', color: '#f472b6', fontSize: 0.11, effect: 'neon', strokeWidth: 0 }, { in: { id: 'flicker', dur: 0.8 }, loop: { id: 'glow', dur: 1.6 } }, TRENDING),
  T('Abierto', 'Neón', 'OPEN', { fontFamily: 'Audiowide', color: '#4ade80', fontSize: 0.12, effect: 'neon-green', strokeWidth: 0 }, { in: { id: 'flicker', dur: 1 }, loop: { id: 'blink', dur: 2 } }),
  T('Ciber', 'Neón', 'CYBER', { fontFamily: 'Orbitron', color: '#22d3ee', fontSize: 0.11, bold: true, effect: 'scanline', strokeWidth: 0, glow: 0.5, glowColor: '#22d3ee' }, { in: { id: 'flicker', dur: 0.6 }, loop: { id: 'glow', dur: 1.2 } }),
  T('Morado', 'Neón', 'NIGHT', { fontFamily: 'Righteous', color: '#c084fc', fontSize: 0.12, effect: 'neon-purple', strokeWidth: 0 }, { in: { id: 'fade', dur: 0.8 }, loop: { id: 'glow', dur: 2 } }),
  T('Hielo', 'Neón', 'FRESCO', { fontFamily: 'Teko', fontSize: 0.14, effect: 'ice', strokeWidth: 0.06, strokeColor: '#082f49' }, { in: { id: 'blur', dur: 0.6 } }),
  // Retro
  T('Retro', 'Retro', 'RETRO 80', { fontFamily: 'Audiowide', fontSize: 0.1, color: '#fde047', effect: 'retro', effectColor: '#ec4899', strokeWidth: 0 }, { in: { id: 'right', dur: 0.5 } }),
  T('Pixel', 'Retro', 'GAME OVER', { fontFamily: 'Press Start 2P', color: '#a3e635', fontSize: 0.05, strokeWidth: 0, effect: 'pixel', effectColor: '#166534' }, { in: { id: 'typewriter', dur: 0.8 }, loop: { id: 'blink', dur: 1 } }, TRENDING),
  T('Synthwave', 'Retro', 'SYNTHWAVE', { fontFamily: 'Faster One', color: '#fde047', fontSize: 0.1, effect: 'sunset', effectColor: '#ec4899', strokeWidth: 0, glow: 0.4, glowColor: '#ec4899' }, { in: { id: 'stretch', dur: 0.5 } }),
  T('Arcade', 'Retro', 'PLAYER 1', { fontFamily: 'Press Start 2P', color: '#ffffff', fontSize: 0.045, strokeWidth: 0, effect: 'hardshadow', effectColor: '#2563eb' }, { in: { id: 'typewriter', dur: 0.6 } }),
  T('Vintage', 'Retro', 'Vintage', { fontFamily: 'Special Elite', color: '#292524', fontSize: 0.08, effect: 'torn', effectColor: '#f5f0e6', strokeWidth: 0 }, { in: { id: 'typewriter', dur: 1 } }),
  T('Dos tonos', 'Retro', 'DOBLE', { fontFamily: 'Dela Gothic One', fontSize: 0.11, effect: 'split', color: '#ffffff', effectColor: '#22d3ee', strokeWidth: 0 }, { in: { id: 'up', dur: 0.4 } }),
  // Bocadillos
  T('Bocadillo', 'Bocadillos', '¡Hola!', { fontFamily: 'Bangers', color: '#111111', fontSize: 0.09, bubble: 'speech', bubbleColor: '#ffffff', strokeWidth: 0 }, { in: { id: 'pop', dur: 0.35 } }, TRENDING),
  T('Pensando', 'Bocadillos', 'Mmm…', { fontFamily: 'Chewy', color: '#111111', fontSize: 0.08, bubble: 'thought', bubbleColor: '#ffffff', strokeWidth: 0 }, { in: { id: 'grow', dur: 0.5 }, loop: { id: 'float', dur: 2 } }),
  T('Nota', 'Bocadillos', 'No olvides suscribirte', { fontFamily: 'Caveat', color: '#1f2937', fontSize: 0.07, bubble: 'note', bubbleColor: '#fde68a', strokeWidth: 0, rotation: -3 }, { in: { id: 'drop', dur: 0.8 } }),
  T('Estrella', 'Bocadillos', '¡WOW!', { fontFamily: 'Luckiest Guy', color: '#7c2d12', fontSize: 0.07, bubble: 'star', bubbleColor: '#facc15', strokeWidth: 0 }, { in: { id: 'spin', dur: 0.6 }, loop: { id: 'pulse', dur: 1 } }),
  T('Banda', 'Bocadillos', 'GRAN FINAL', { fontFamily: 'Russo One', color: '#ffffff', fontSize: 0.07, bubble: 'ribbon', bubbleColor: '#dc2626', strokeWidth: 0 }, { in: { id: 'stretch', dur: 0.5 } }),
  T('Pincel', 'Bocadillos', 'Vlog diario', { fontFamily: 'Permanent Marker', color: '#111111', fontSize: 0.08, effect: 'brush', effectColor: '#facc15', strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.5 } }),
  T('Cinta', 'Bocadillos', 'NUEVO', { fontFamily: 'Staatliches', color: '#ffffff', fontSize: 0.09, effect: 'tape', effectColor: '#ef4444', strokeWidth: 0, rotation: -5 }, { in: { id: 'right', dur: 0.4 } }),
  T('Resaltado', 'Bocadillos', 'Momento clave', { fontFamily: 'Kaushan Script', color: '#111111', fontSize: 0.08, effect: 'highlight', effectColor: '#a3e635', strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.6 } }),
  // Subtítulos
  T('Subtítulo', 'Subtítulos', 'Así se dice en el vídeo', { fontFamily: 'Inter', color: '#ffffff', fontSize: 0.05, strokeWidth: 0, background: '#000000', bgOpacity: 0.65, bgRadius: 0.25, y: 0.82 }, { in: { id: 'words', dur: 0.8 } }),
  T('Karaoke', 'Subtítulos', 'Cada palabra a su tiempo', { fontFamily: 'Montserrat', bold: true, color: '#ffffff', fontSize: 0.055, strokeWidth: 0.16, strokeColor: '#000000', case: 'upper', y: 0.78 }, { in: { id: 'words', dur: 1.2 } }, TRENDING),
  T('Amarillo', 'Subtítulos', 'Subtítulo amarillo', { fontFamily: 'Montserrat', bold: true, color: '#facc15', fontSize: 0.055, strokeWidth: 0.16, strokeColor: '#000000', y: 0.8 }, { in: { id: 'pop', dur: 0.2 } }),
  T('Caja blanca', 'Subtítulos', 'Texto en caja blanca', { fontFamily: 'Poppins', bold: true, color: '#111111', fontSize: 0.05, effect: 'box', effectColor: '#ffffff', strokeWidth: 0, y: 0.8 }, { in: { id: 'up', dur: 0.3 } }),
  T('Deportivo', 'Subtítulos', 'ASÍ SE JUEGA', { fontFamily: 'Anton', color: '#ffffff', fontSize: 0.065, strokeWidth: 0.2, strokeColor: '#0ea5c4', y: 0.8 }, { in: { id: 'pop', dur: 0.2 } }),
];

/* ---------- generated templates: each category's phrases × its looks (≈ 36 per category) ---------- */
type Look = { fx?: string; font: string; size: number; anim: TextClip['anim']; st?: Partial<TextStyle>; deco?: string[]; label?: string };
const L = (font: string, fx: string | undefined, size: number, anim: TextClip['anim'], st: Partial<TextStyle> = {}, deco?: string[], label?: string): Look => ({ fx, font, size, anim, st, deco, label });
const A = (id: string, dur = 0.5) => ({ id, dur });
const POP = { in: A('pop', 0.35) };
const DECO_AT: [number, number, number, number, number, number][] = [
  [1, -1, 0.3, -0.1, 1, 12],
  [-1, 0, -0.8, 0, 1.1, -10],
  [0, -1, 0, -0.75, 1.2, 0],
  [1, 0, 0.75, 0, 1, 8],
];
const LOOKS: Record<string, Look[]> = {
  'Títulos': [
    L('Anton', 'r:blk:3', 0.13, { in: A('bounce', 0.8) }), L('Bebas Neue', 'r:lng:1', 0.15, { in: A('right') }), L('Archivo Black', 'r:grs:0', 0.1, { in: A('elastic', 0.6) }),
    L('Titan One', 'r:stk:4', 0.12, POP, {}, ['sparkles']), L('Oswald', 'r:skw:1', 0.08, { in: A('wipe') }, { bold: true }), L('Cinzel', 'r:met:0', 0.09, { in: A('blur', 1) }, { letterSpacing: 0.2 }),
    L('Luckiest Guy', 'r:pow:3', 0.12, { in: A('shrink', 0.4) }, {}, ['fire']), L('Russo One', 'r:chr:0', 0.11, { in: A('stretch') }),
  ],
  'Redes sociales': [
    L('Archivo Black', 'r:pll:4', 0.065, { in: A('pop', 0.4), loop: A('pulse', 1) }, {}, ['backhand-index-pointing-right']), L('Poppins', 'r:bxs:0', 0.06, { in: A('up', 0.4) }, { bold: true }, ['bell']),
    L('Rubik', 'r:stk2:0', 0.08, { in: A('elastic', 0.6), loop: A('float', 2) }, { bold: true }, ['red-heart']), L('Archivo Black', 'r:pll:8', 0.065, { in: A('left', 0.4) }, {}, ['thumbs-up']),
    L('Montserrat', 'r:mrk:0', 0.06, { in: A('wipe') }, { bold: true }, ['link']), L('Lilita One', 'r:bub:1', 0.09, POP, {}, ['play-button']),
    L('Poppins', 'r:dbl:2', 0.06, { in: A('grow', 0.4) }, { bold: true }, ['sparkles']),
  ],
  'Intro y final': [
    L('Cinzel', 'r:eln:0', 0.08, { in: A('blur', 1.2), out: A('fade', 0.8) }, { letterSpacing: 0.3 }), L('Bebas Neue', 'r:tube:0', 0.13, { in: A('flicker', 0.8) }),
    L('Anton', 'r:met3:0', 0.12, { in: A('grow', 0.6) }), L('Playfair Display', 'r:elg:0', 0.1, { in: A('letters', 1.2) }, { italic: true }),
    L('Oswald', 'r:frm:0', 0.08, { in: A('wipe', 0.6), out: A('wipe', 0.5) }, { letterSpacing: 0.25 }), L('Righteous', 'r:syn:0', 0.11, { in: A('stretch') }, {}, ['clapper-board']),
    L('Montserrat', 'r:lng:5', 0.1, { in: A('up', 0.6) }, { bold: true }, ['film-frames']),
  ],
  'Noticias': [
    L('Oswald', 'r:bxs:4', 0.06, { in: A('wipe'), out: A('wipe', 0.4) }, { bold: true, y: 0.82 }), L('Bebas Neue', 'r:rbn:4', 0.08, { in: A('right') }, { y: 0.8 }),
    L('Inter', 'r:skw:1', 0.055, { in: A('wipe') }, { bold: true, y: 0.84 }), L('Archivo Black', 'r:und:4', 0.07, { in: A('up', 0.4) }, {}, ['loudspeaker']),
    L('Roboto', 'r:dbl:1', 0.055, { in: A('left', 0.4) }, { bold: true, y: 0.85 }), L('Oswald', 'r:pll:1', 0.06, { in: A('grow', 0.4), loop: A('blink', 2) }, { bold: true }, ['red-exclamation-mark']),
  ],
  'Ventas': [
    L('Anton', 'r:blk:4', 0.15, { in: A('shrink', 0.35), loop: A('pulse', 0.9) }, {}, ['money-bag']), L('Archivo Black', 'r:rbn:3', 0.08, { in: A('right', 0.4) }, {}, ['label']),
    L('Bebas Neue', 'r:bxs:4', 0.1, { in: A('pop', 0.35), loop: A('swing', 1.6) }, { rotation: -6 }), L('Russo One', 'r:met:0', 0.12, { in: A('grow', 0.5) }, {}, ['gem-stone']),
    L('Titan One', 'r:stk2:3', 0.11, POP, {}, ['shopping-bags']), L('Oswald', 'r:skw:4', 0.08, { in: A('wipe') }, { bold: true }, ['shopping-cart']),
    L('Passion One', 'r:dsh2:4', 0.14, { in: A('bounce', 0.8) }, {}, ['wrapped-gift']),
  ],
  'Cómic': [
    L('Bangers', 'r:pow:0', 0.13, { in: A('elastic', 0.6), loop: A('shake', 0.8) }), L('Luckiest Guy', 'r:popd:3', 0.12, POP, {}, ['collision']),
    L('Bangers', 'r:stk2:1', 0.12, { in: A('shrink', 0.35), loop: A('jelly', 0.8) }, { rotation: 6 }), L('Chewy', 'r:bub:5', 0.12, { in: A('drop', 0.6) }, {}, ['exploding-head']),
    L('Boogaloo', 'r:jlly:6', 0.13, POP, {}, ['face-with-tears-of-joy']), L('Bangers', undefined, 0.11, { in: A('elastic', 0.6) }, { bubble: 'shout', bubbleColor: '#fde047', color: '#dc2626', strokeWidth: 0.06, strokeColor: '#ffffff' }, undefined, 'Explosión'),
  ],
  'Celebración': [
    L('Pacifico', 'r:grs:2', 0.1, { in: A('letters', 1), loop: A('wave', 1.6) }, {}, ['party-popper']), L('Luckiest Guy', 'r:dts:3', 0.11, POP, {}, ['confetti-ball']),
    L('Great Vibes', 'r:elg:0', 0.12, { in: A('letters', 1.2) }, {}, ['sparkling-heart']), L('Lobster', 'r:hrt:0', 0.1, { in: A('elastic', 0.7), loop: A('pulse', 0.8) }),
    L('Titan One', 'r:spk:4', 0.11, { in: A('grow', 0.5) }, {}, ['birthday-cake']), L('Monoton', 'r:tube:1', 0.1, { in: A('flicker', 0.8), loop: A('glow', 1.6) }),
    L('Fredoka', 'r:bub:0', 0.11, POP, { bold: true }, ['wrapped-gift']),
  ],
  'Elegante': [
    L('Great Vibes', 'r:elg:1', 0.13, { in: A('letters', 1.4) }), L('Playfair Display', 'r:eln:1', 0.1, { in: A('blur', 1) }, { italic: true }),
    L('Cormorant Garamond', 'r:sft:5', 0.11, { in: A('fade', 1.2) }), L('Sacramento', 'r:halo:7', 0.14, { in: A('letters', 1.4) }),
    L('Bodoni Moda', 'r:met:3', 0.1, { in: A('up', 0.8) }, { letterSpacing: 0.1 }), L('Dancing Script', 'r:grh:6', 0.12, { in: A('wipe', 0.8) }),
    L('Cinzel', 'r:sts:4', 0.08, { in: A('blur', 1) }, { letterSpacing: 0.3 }),
  ],
  'Neón': [
    L('Monoton', 'r:tube:1', 0.11, { in: A('flicker', 0.8), loop: A('glow', 1.6) }), L('Audiowide', 'r:neo2:0', 0.11, { in: A('flicker', 1) }),
    L('Orbitron', 'r:neof:2', 0.1, { in: A('flicker', 0.6), loop: A('blink', 2) }, { bold: true }), L('Righteous', 'r:tube:3', 0.12, { in: A('fade', 0.8), loop: A('glow', 2) }),
    L('Sacramento', 'r:tube:4', 0.15, { in: A('letters', 1) }), L('Bungee', 'r:neoo:5', 0.1, { in: A('flicker', 0.6) }), L('Teko', 'r:scn:0', 0.14, { in: A('flicker', 0.6) }),
  ],
  'Retro': [
    L('Audiowide', 'r:chr:0', 0.11, { in: A('right') }), L('Press Start 2P', 'r:dsh2:2', 0.05, { in: A('typewriter', 0.8), loop: A('blink', 1) }),
    L('Faster One', 'r:syn:1', 0.1, { in: A('stretch') }), L('Bungee Shade', 'r:lngs:3', 0.1, POP), L('Righteous', 'r:str:4', 0.12, { in: A('up', 0.4) }),
    L('Monoton', 'r:syn:2', 0.1, { in: A('flicker', 0.8) }), L('VT323', 'r:scn:2', 0.13, { in: A('typewriter', 0.8) }),
  ],
  'Bocadillos': [
    L('Bangers', undefined, 0.09, POP, { bubble: 'speech', bubbleColor: '#ffffff', color: '#111111', strokeWidth: 0 }, undefined, 'Bocadillo'),
    L('Chewy', undefined, 0.08, { in: A('grow', 0.5), loop: A('float', 2) }, { bubble: 'thought', bubbleColor: '#ffffff', color: '#111111', strokeWidth: 0 }, undefined, 'Pensamiento'),
    L('Caveat', undefined, 0.08, { in: A('drop', 0.8) }, { bubble: 'note', bubbleColor: '#fde68a', color: '#1f2937', strokeWidth: 0, rotation: -3 }, undefined, 'Nota'),
    L('Comic Neue', undefined, 0.07, POP, { bubble: 'oval', bubbleColor: '#ffffff', color: '#111111', strokeWidth: 0, bold: true }, undefined, 'Bocadillo redondo'),
    L('Fredoka', 'r:mrk:1', 0.08, { in: A('wipe', 0.5) }, { bold: true }), L('Permanent Marker', 'r:bxs:5', 0.07, { in: A('up', 0.4) }, { rotation: -2 }, ['eyes']),
  ],
  'Subtítulos': [
    L('Montserrat', 'r:stk2:0', 0.055, { in: A('words', 1) }, { bold: true, y: 0.8 }), L('Poppins', 'r:bxs:0', 0.05, { in: A('up', 0.3) }, { bold: true, y: 0.82 }),
    L('Inter', 'r:mrk:0', 0.05, { in: A('words', 0.8) }, { bold: true, y: 0.82 }), L('Montserrat', 'r:gap:3', 0.055, { in: A('pop', 0.2) }, { bold: true, y: 0.8 }),
    L('Rubik', 'r:sft:1', 0.055, { in: A('words', 1) }, { bold: true, y: 0.8, case: 'upper' }), L('Nunito', 'r:pll:0', 0.05, { in: A('fade', 0.3) }, { bold: true, y: 0.84 }),
  ],
  'Viajes': [
    L('Pacifico', 'r:grs:0', 0.11, { in: A('letters', 1) }, {}, ['airplane']), L('Bebas Neue', 'r:lng:7', 0.14, { in: A('right') }, {}, ['world-map']),
    L('Permanent Marker', 'r:mrk:0', 0.09, { in: A('wipe') }, {}, ['camera-with-flash']), L('Anton', 'r:blkg:0', 0.13, { in: A('bounce', 0.8) }, {}, ['sun']),
    L('Satisfy', 'r:halo:4', 0.12, { in: A('letters', 1.2) }, {}, ['beach-with-umbrella']), L('Oswald', 'r:skw:7', 0.08, { in: A('wipe') }, { bold: true }, ['mountain']),
    L('Lobster', 'r:stk2:7', 0.11, POP, {}, ['globe-showing-europe-africa']),
  ],
  'Comida': [
    L('Lobster', 'r:stk2:4', 0.11, POP, {}, ['pizza']), L('Fredoka', 'r:jlly:3', 0.11, { in: A('bounce', 0.8) }, { bold: true }, ['hamburger']),
    L('Pacifico', 'r:grs:6', 0.1, { in: A('letters', 1) }, {}, ['ice-cream']), L('Oswald', 'r:bxs:2', 0.07, { in: A('wipe') }, { bold: true }, ['fork-and-knife-with-plate']),
    L('Caveat', 'r:mrk:4', 0.09, { in: A('wipe', 0.6) }, { bold: true }, ['hot-beverage']), L('Titan One', 'r:wod:0', 0.11, { in: A('grow', 0.5) }, {}, ['taco']),
    L('Chewy', 'r:dot:4', 0.12, POP, {}, ['birthday-cake']),
  ],
  'Deporte': [
    L('Anton', 'r:blk:4', 0.15, { in: A('shrink', 0.35), loop: A('shake', 0.8) }, {}, ['soccer-ball']), L('Bebas Neue', 'r:skw:1', 0.1, { in: A('wipe') }, {}, ['stopwatch']),
    L('Teko', 'r:lngs:0', 0.16, { in: A('right', 0.4) }, {}, ['flexed-biceps']), L('Black Ops One', 'r:met3:0', 0.11, { in: A('grow', 0.5) }, {}, ['trophy']),
    L('Russo One', 'r:dsh2:1', 0.11, { in: A('stretch') }, {}, ['running-shoe']), L('Oswald', 'r:bxs:8', 0.08, { in: A('wipe') }, { bold: true }, ['basketball']),
    L('Bungee', 'r:pow:7', 0.11, POP, {}, ['fire']),
  ],
  'Gaming': [
    L('Press Start 2P', 'r:dsh2:2', 0.05, { in: A('typewriter', 0.8), loop: A('blink', 1) }, {}, ['video-game']), L('Orbitron', 'r:neo2:3', 0.1, { in: A('flicker', 0.6) }, { bold: true }, ['joystick']),
    L('Black Ops One', 'r:glt:0', 0.11, { in: A('flicker', 0.5), loop: A('shake', 0.6) }), L('Bungee', 'r:blk:5', 0.11, { in: A('bounce', 0.8) }, {}, ['crossed-swords']),
    L('Silkscreen', 'r:scn:2', 0.08, { in: A('typewriter', 0.6) }, {}, ['alien-monster']), L('Russo One', 'r:syn:2', 0.11, { in: A('stretch') }, {}, ['game-die']),
    L('Audiowide', 'r:met:5', 0.1, { in: A('grow', 0.5) }, {}, ['gem-stone']),
  ],
};
// Spanish phrases (translated as whole sentences like every UI text)
const PHRASES: Record<string, string[]> = {
  'Títulos': ['GRAN ESTRENO', 'LO NUNCA VISTO', 'EL MEJOR DÍA', 'HISTORIA REAL', 'MI RUTINA', 'ANTES Y DESPUÉS', 'RETO ACEPTADO', 'NO TE LO PIERDAS', 'PARTE 2', 'LA VERDAD', 'ÉPICO', 'INCREÍBLE'],
  'Redes sociales': ['SUSCRÍBETE', 'ACTIVA LA CAMPANITA', 'DALE A ME GUSTA', 'SÍGUEME PARA MÁS', 'COMPÁRTELO', 'GUARDA ESTE VÍDEO', 'DÉJAME TU COMENTARIO', 'NUEVO VÍDEO CADA SEMANA', 'EN DIRECTO', 'LINK EN MI PERFIL', 'ETIQUETA A UN AMIGO', 'GRACIAS POR VER'],
  'Intro y final': ['BIENVENIDOS', 'EMPEZAMOS', 'CAPÍTULO 2', 'PARTE 1', 'CONTINUARÁ…', 'FIN', 'HASTA LA PRÓXIMA', 'GRACIAS POR VER', 'INTRO', 'EN EL PRÓXIMO VÍDEO', 'CRÉDITOS', 'NOS VEMOS'],
  'Noticias': ['EN DIRECTO', 'EXCLUSIVA', 'ÚLTIMA NOTICIA', 'AHORA MISMO', 'URGENTE', 'DESDE EL LUGAR', 'ENTREVISTA', 'REPORTAJE', 'EL TIEMPO', 'RESUMEN', 'OPINIÓN', 'ACTUALIZACIÓN'],
  'Ventas': ['OFERTA', '-50%', 'REBAJAS', 'NUEVO', 'ÚLTIMAS UNIDADES', 'ENVÍO GRATIS', 'SOLO HOY', '2x1', 'PRECIO ESPECIAL', 'COMPRA YA', 'BLACK FRIDAY', 'LIQUIDACIÓN'],
  'Cómic': ['POW!', 'KABOOM!', 'ZAP!', '¡OH NO!', '¡PUM!', 'WHAAAT?!', '¡AY!', '¡CRASH!', '¡GENIAL!', '¡SORPRESA!', 'OMG', 'LOL'],
  'Celebración': ['¡FELICIDADES!', '¡ENHORABUENA!', 'FELIZ AÑO NUEVO', 'FELIZ NAVIDAD', '¡LO LOGRAMOS!', '¡SALUD!', 'BIENVENIDO', 'FELIZ DÍA', '¡SOMOS 1000!', '¡A CELEBRAR!', '¡VIVAN LOS NOVIOS!', 'FELIZ HALLOWEEN'],
  'Elegante': ['Para siempre', 'Momentos', 'Con amor', 'Serenidad', 'Inspiración', 'Nuevo comienzo', 'Gracias por todo', 'Otoño', 'Primavera', 'Esencia', 'Sueños', 'Belleza'],
  'Neón': ['LIVE', 'NIGHT CLUB', 'GAME ON', 'PARTY', 'LOVE', 'DJ SET', '24/7', 'NEON NIGHTS', 'BAR', 'DANCE', 'VIBES', 'WOW'],
  'Retro': ['AÑOS 80', 'DISCO', 'VHS', 'CASSETTE', 'REWIND', 'TOTALMENTE RETRO', 'ARCADE', 'INSERT COIN', 'RADICAL', 'FUNKY', 'BOOMBOX', 'OLD SCHOOL'],
  'Bocadillos': ['¿En serio?', '¡Mira esto!', 'Jajaja', '¡Hola a todos!', 'Yo cuando…', '¿Sabías que…?', 'Spoiler', 'Plot twist', '¡Ojo!', 'Shhh…', 'Ni idea', 'Te lo dije'],
  'Subtítulos': ['Esto es lo que pasó', 'Y entonces…', 'Mira lo que encontré', 'Nadie se lo esperaba', 'Paso 1', 'Lo mejor viene ahora', 'Atentos a esto', 'Así quedó', 'Y aquí el resultado', 'Sigue viendo', 'Esto cambió todo', 'Lo más importante'],
  'Viajes': ['VAMOS DE VIAJE', 'DÍA 1', 'DESTINO', 'AVENTURA', 'ROAD TRIP', 'VERANO', 'A LA PLAYA', 'MONTAÑA', 'BUEN VIAJE', 'DIARIO DE VIAJE', 'DESCUBRIENDO', 'DE VACACIONES'],
  'Comida': ['RECETA', 'INGREDIENTES', 'DELICIOSO', 'PASO A PASO', '¡QUÉ RICO!', 'HORA DE COMER', 'POSTRE', 'DESAYUNO', 'FÁCIL Y RÁPIDO', 'CENA', 'RESULTADO FINAL', 'A PROBAR'],
  'Deporte': ['¡GOL!', 'VICTORIA', 'ENTRENAMIENTO', 'MEJORES JUGADAS', 'EL PARTIDO', 'RÉCORD', 'CAMPEONES', 'DÍA DE PIERNA', 'SIN EXCUSAS', 'MVP', 'A POR TODAS', 'RESUMEN DEL PARTIDO'],
  'Gaming': ['GAME OVER', 'NIVEL 1', 'VICTORIA ÉPICA', 'NUEVO RÉCORD', 'JEFE FINAL', 'LEVEL UP', 'GG', 'MODO DIOS', 'SPEEDRUN', 'PARTIDA', 'RESPAWN', 'HAS GANADO'],
};
const GENERATED: TextTemplate[] = Object.entries(PHRASES).flatMap(([cat, phrases]) => {
  const looks = LOOKS[cat];
  const out: TextTemplate[] = [];
  phrases.forEach((text, i) => {
    for (let k = 0; k < 3; k++) {
      const look = looks[(i * 3 + k + Math.floor(i / looks.length)) % looks.length];
      const fx = look.fx ? effectById.get(look.fx) : undefined;
      const long = text.length > 14;
      const deco = look.deco?.length ? look.deco.map((f, j) => {
        const [ax, ay, dx, dy, size, r] = DECO_AT[(i + k + j) % DECO_AT.length];
        return D(`${f}.png`, ax, ay, dx, dy, size, r, true);
      }) : undefined;
      const tpl = T(`g:${cat}:${i}:${k}`, cat, text, {
        fontFamily: look.font,
        fontSize: long ? look.size * 0.72 : look.size,
        ...(fx ? { ...fx.patch, effect: fx.id } : {}),
        ...look.st,
        deco,
      }, look.anim, k === 0 && i < 2);
      tpl.label = look.label ?? (fx?.parts?.[0] ?? fx?.name ?? '');
      out.push(tpl);
    }
  });
  return out;
});
TEXT_TEMPLATES.push(...GENERATED);

export const templatesIn = (cat: string) => TEXT_TEMPLATES.filter((t) => (cat === 'Tendencias' ? t.trending : t.cat === cat));
