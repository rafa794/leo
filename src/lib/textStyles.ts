import type { TextAnim, TextClip, TextStyle } from '../types';

/**
 * Catalog of the text looks: "Estilos" (quick colour sets), "Efectos", "Burbujas", "Animaciones" and "Plantillas"
 * (a font + style + effect + animation together). All drawn by code (lib/textDraw.ts), no image files: free, light,
 * the same in the preview and the export.
 */

export interface TextEffect {
  id: string;
  name: string;
  /** what the effect sets when picked (colours it needs) */
  patch?: Partial<TextStyle>;
  /** the effect uses effectColor (its colour can be changed) */
  color?: boolean;
}

export const TEXT_EFFECTS: TextEffect[] = [
  { id: 'outline2', name: 'Doble borde', color: true, patch: { effectColor: '#ffffff', strokeWidth: 0.12, strokeColor: '#000000' } },
  { id: 'neon', name: 'Neón', patch: { color: '#22d3ee', strokeWidth: 0 } },
  { id: 'hollow', name: 'Solo borde', patch: { strokeWidth: 0 } },
  { id: 'extrude', name: '3D', color: true, patch: { effectColor: '#7c2d12', color: '#facc15', strokeWidth: 0.06, strokeColor: '#000000' } },
  { id: 'longshadow', name: 'Sombra larga', color: true, patch: { effectColor: '#000000' } },
  { id: 'hardshadow', name: 'Sombra cómic', color: true, patch: { effectColor: '#ef4444', strokeWidth: 0.1, strokeColor: '#000000' } },
  { id: 'softshadow', name: 'Sombra suave', patch: {} },
  { id: 'gradient', name: 'Degradado', color: true, patch: { color: '#f472b6', effectColor: '#8b5cf6', strokeWidth: 0 } },
  { id: 'gold', name: 'Oro', patch: { strokeWidth: 0.08, strokeColor: '#3b2500' } },
  { id: 'chrome', name: 'Cromo', patch: { strokeWidth: 0.08, strokeColor: '#111111' } },
  { id: 'fire', name: 'Fuego', patch: { strokeWidth: 0.06, strokeColor: '#450a0a' } },
  { id: 'ice', name: 'Hielo', patch: { strokeWidth: 0.06, strokeColor: '#082f49' } },
  { id: 'glitch', name: 'Glitch', patch: { strokeWidth: 0 } },
  { id: 'retro', name: 'Retro', color: true, patch: { effectColor: '#ec4899', color: '#fde047', strokeWidth: 0 } },
  { id: 'split', name: 'Dos tonos', color: true, patch: { color: '#ffffff', effectColor: '#facc15' } },
  { id: 'highlight', name: 'Resaltado', color: true, patch: { effectColor: '#facc15', color: '#111111', strokeWidth: 0, shadow: false } },
  { id: 'box', name: 'Caja por línea', color: true, patch: { effectColor: '#ffffff', color: '#111111', strokeWidth: 0, shadow: false } },
  { id: 'brush', name: 'Pincel', color: true, patch: { effectColor: '#facc15', color: '#111111', strokeWidth: 0, shadow: false } },
  { id: 'tape', name: 'Cinta', color: true, patch: { effectColor: '#ef4444', color: '#ffffff', strokeWidth: 0, shadow: false } },
  { id: 'glowline', name: 'Contorno brillante', patch: { strokeColor: '#a855f7', strokeWidth: 0.1, color: '#ffffff' } },
];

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
  name: string;
  text: string;
  style: Partial<TextStyle>;
  anim?: TextClip['anim'];
}

const T = (name: string, text: string, style: Partial<TextStyle>, anim?: TextClip['anim']): TextTemplate => ({ name, text, style: { ...NO_FX, shadow: false, ...style }, anim });

export const TEXT_TEMPLATES: TextTemplate[] = [
  T('Básico', 'Escribe aquí', { fontFamily: 'Montserrat', strokeWidth: 0.12, strokeColor: '#000000', shadow: true }),
  T('¡Wow!', '¡WOW!', { fontFamily: 'Anton', color: '#facc15', strokeWidth: 0.12, strokeColor: '#000000', uppercase: true, fontSize: 0.14, effect: 'hardshadow', effectColor: '#ef4444' }, { in: { id: 'pop', dur: 0.4 }, loop: { id: 'pulse', dur: 0.8 } }),
  T('Viral', 'VIRAL', { fontFamily: 'Bebas Neue', color: '#ffffff', strokeWidth: 0.08, strokeColor: '#000000', fontSize: 0.15, effect: 'outline2', effectColor: '#facc15', rotation: -4 }, { in: { id: 'elastic', dur: 0.6 } }),
  T('Fuego', 'FINAL', { fontFamily: 'Luckiest Guy', fontSize: 0.13, effect: 'fire', strokeWidth: 0.06, strokeColor: '#450a0a' }, { in: { id: 'shrink', dur: 0.4 }, loop: { id: 'shake', dur: 1 } }),
  T('Neón', 'NEÓN', { fontFamily: 'Monoton', color: '#f472b6', fontSize: 0.11, effect: 'neon', strokeWidth: 0 }, { in: { id: 'flicker', dur: 0.8 }, loop: { id: 'glow', dur: 1.6 } }),
  T('Titular', 'TITULAR DEL DÍA', { fontFamily: 'Oswald', color: '#ffffff', fontSize: 0.075, bold: true, background: '#e11d48', bgOpacity: 1, bgRadius: 0.1, strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.5 } }),
  T('Pregunta', '¿Y tú qué opinas?', { fontFamily: 'Poppins', color: '#111111', fontSize: 0.05, effect: 'box', effectColor: '#ffffff', strokeWidth: 0 }, { in: { id: 'up', dur: 0.4 } }),
  T('Resaltado', 'Momento clave', { fontFamily: 'Kaushan Script', color: '#111111', fontSize: 0.08, effect: 'highlight', effectColor: '#a3e635', strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.6 } }),
  T('Cine', 'CINEMATIC', { fontFamily: 'Cinzel', color: '#f5f5f4', fontSize: 0.08, letterSpacing: 0.35, bold: false, strokeWidth: 0, shadow: true, shadowBlur: 0.4, shadowDist: 0 }, { in: { id: 'blur', dur: 1 }, out: { id: 'fade', dur: 0.8 } }),
  T('Oro', 'CAMPEONES', { fontFamily: 'Alfa Slab One', fontSize: 0.1, effect: 'gold', strokeWidth: 0.08, strokeColor: '#3b2500' }, { in: { id: 'grow', dur: 0.5 }, loop: { id: 'glow', dur: 2 } }),
  T('Cromo', 'METAL', { fontFamily: 'Black Ops One', fontSize: 0.12, effect: 'chrome', strokeWidth: 0.08, strokeColor: '#111111' }, { in: { id: 'spin', dur: 0.6 } }),
  T('3D', 'POP!', { fontFamily: 'Titan One', color: '#facc15', fontSize: 0.14, effect: 'extrude', effectColor: '#9a3412', strokeWidth: 0.06, strokeColor: '#000000' }, { in: { id: 'bounce', dur: 0.8 } }),
  T('Retro', 'RETRO 80', { fontFamily: 'Audiowide', fontSize: 0.1, color: '#fde047', effect: 'retro', effectColor: '#ec4899', strokeWidth: 0 }, { in: { id: 'right', dur: 0.5 } }),
  T('Glitch', 'GLITCH', { fontFamily: 'Rubik Mono One', fontSize: 0.09, color: '#ffffff', effect: 'glitch', strokeWidth: 0 }, { in: { id: 'flicker', dur: 0.5 }, loop: { id: 'shake', dur: 0.6 } }),
  T('Bocadillo', '¡Hola!', { fontFamily: 'Bangers', color: '#111111', fontSize: 0.09, bubble: 'speech', bubbleColor: '#ffffff', strokeWidth: 0 }, { in: { id: 'pop', dur: 0.35 } }),
  T('¡Bam!', 'BAM!', { fontFamily: 'Bangers', color: '#dc2626', fontSize: 0.1, bubble: 'shout', bubbleColor: '#fde047', strokeWidth: 0.06, strokeColor: '#ffffff' }, { in: { id: 'elastic', dur: 0.6 }, loop: { id: 'shake', dur: 0.8 } }),
  T('Pensando', 'Mmm…', { fontFamily: 'Chewy', color: '#111111', fontSize: 0.08, bubble: 'thought', bubbleColor: '#ffffff', strokeWidth: 0 }, { in: { id: 'grow', dur: 0.5 }, loop: { id: 'float', dur: 2 } }),
  T('Nota', 'No olvides suscribirte', { fontFamily: 'Caveat', color: '#1f2937', fontSize: 0.07, bubble: 'note', bubbleColor: '#fde68a', strokeWidth: 0, rotation: -3 }, { in: { id: 'drop', dur: 0.8 } }),
  T('Papel', 'Recuerdos', { fontFamily: 'Special Elite', color: '#292524', fontSize: 0.07, bubble: 'paper', bubbleColor: '#f5f0e6', strokeWidth: 0 }, { in: { id: 'typewriter', dur: 1.2 } }),
  T('Etiqueta', 'OFERTA', { fontFamily: 'Archivo Black', color: '#ffffff', fontSize: 0.07, bubble: 'tag', bubbleColor: '#f97316', strokeWidth: 0 }, { in: { id: 'left', dur: 0.4 }, loop: { id: 'swing', dur: 1.6 } }),
  T('Banda', 'GRAN FINAL', { fontFamily: 'Russo One', color: '#ffffff', fontSize: 0.07, bubble: 'ribbon', bubbleColor: '#dc2626', strokeWidth: 0 }, { in: { id: 'stretch', dur: 0.5 } }),
  T('Pincel', 'Vlog diario', { fontFamily: 'Permanent Marker', color: '#111111', fontSize: 0.08, effect: 'brush', effectColor: '#facc15', strokeWidth: 0 }, { in: { id: 'wipe', dur: 0.5 } }),
  T('Cinta', 'NUEVO', { fontFamily: 'Staatliches', color: '#ffffff', fontSize: 0.09, effect: 'tape', effectColor: '#ef4444', strokeWidth: 0, rotation: -5 }, { in: { id: 'right', dur: 0.4 } }),
  T('Elegante', 'Feliz aniversario', { fontFamily: 'Great Vibes', color: '#fef3c7', fontSize: 0.1, strokeWidth: 0, shadow: true, shadowBlur: 0.3, shadowDist: 0.03, glow: 0.3, glowColor: '#fbbf24' }, { in: { id: 'letters', dur: 1.4 } }),
  T('Script', 'Summer', { fontFamily: 'Pacifico', color: '#ffffff', fontSize: 0.11, effect: 'gradient', effectColor: '#fb7185', strokeWidth: 0 }, { in: { id: 'letters', dur: 1 }, loop: { id: 'wave', dur: 1.6 } }),
  T('Pixel', 'GAME OVER', { fontFamily: 'Press Start 2P', color: '#a3e635', fontSize: 0.05, strokeWidth: 0, effect: 'hardshadow', effectColor: '#166534' }, { in: { id: 'typewriter', dur: 0.8 }, loop: { id: 'blink', dur: 1 } }),
  T('Subtítulo', 'Así se dice en el vídeo', { fontFamily: 'Inter', color: '#ffffff', fontSize: 0.05, strokeWidth: 0, background: '#000000', bgOpacity: 0.65, bgRadius: 0.25, y: 0.82 }, { in: { id: 'words', dur: 0.8 } }),
  T('Hielo', 'FRESCO', { fontFamily: 'Teko', fontSize: 0.14, effect: 'ice', strokeWidth: 0.06, strokeColor: '#082f49' }, { in: { id: 'blur', dur: 0.6 } }),
  T('Cómic', 'ZAS!', { fontFamily: 'Luckiest Guy', color: '#ffffff', fontSize: 0.13, effect: 'hardshadow', effectColor: '#2563eb', strokeWidth: 0.12, strokeColor: '#000000', rotation: 6 }, { in: { id: 'pop', dur: 0.3 }, loop: { id: 'jelly', dur: 0.8 } }),
  T('Dos tonos', 'DOBLE', { fontFamily: 'Dela Gothic One', fontSize: 0.11, effect: 'split', color: '#ffffff', effectColor: '#22d3ee', strokeWidth: 0 }, { in: { id: 'up', dur: 0.4 } }),
];
