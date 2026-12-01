import type { TextStyle } from '../types';

/**
 * Text effects made of layers ("recipes"): a family (how it's drawn: 3D block, neon tube, echo, stripes…) × a colour
 * palette. ~40 families × their palettes ≈ 300 effects, all drawn by code in lib/textDraw.ts (drawRecipe), no images.
 *
 * Colours can be fixed (#rrggbb) or follow the text's own colours, so changing the colour in the editor recolours
 * the effect: `$c` text colour, `$e` effect colour, `$s` outline colour; `$c+0.5` = mixed with 50 % white,
 * `$e-0.4` = 40 % darker. Sizes are fractions of the font size.
 */
export type Col = string;
export type Layer =
  | { k: 'stroke'; c: Col; w: number; glow?: number; dash?: number }
  | { k: 'fill'; c?: Col; grad?: Col[]; dir?: 'v' | 'h' | 'd'; pat?: Pattern; c2?: Col; size?: number; alpha?: number }
  | { k: 'copy'; dx: number; dy: number; c: Col; w?: number; alpha?: number; hollow?: boolean }
  | { k: 'extrude'; dx: number; dy: number; c: Col; c2?: Col; w?: number }
  | { k: 'long'; dx: number; dy: number; c: Col; fade?: boolean }
  | { k: 'echo'; n: number; dx: number; dy: number; c: Col; hollow?: boolean }
  | { k: 'glow'; c: Col; blur: number; passes?: number }
  | { k: 'shadow'; c: Col; blur: number; dx: number; dy: number; alpha?: number }
  | { k: 'bg'; shape: BgShape; c: Col; c2?: Col; w?: number }
  | { k: 'deco'; kind: 'sparkle' | 'heart' | 'dot' | 'star' | 'line'; c: Col };
export type Pattern = 'stripes' | 'dots' | 'checks' | 'scan' | 'candy' | 'grunge' | 'glitter' | 'zigzag' | 'wood' | 'diag';
export type BgShape = 'box' | 'pill' | 'mark' | 'skew' | 'underline' | 'frame' | 'circle' | 'ribbon' | 'double';

export interface Recipe {
  layers: Layer[];
  patch: Partial<TextStyle>;
}
interface Palette {
  /** Spanish name (translated as a whole word) */
  n: string;
  /** main / second / third / dark */
  a: string;
  b: string;
  c: string;
  d: string;
}
const P = (n: string, a: string, b: string, c: string, d = '#111111'): Palette => ({ n, a, b, c, d });

// palettes families pick from
const VIVID = [
  P('Rosa', '#f472b6', '#8b5cf6', '#fde047', '#4a044e'),
  P('Azul', '#38bdf8', '#2563eb', '#f0f9ff', '#0c1e4a'),
  P('Verde', '#4ade80', '#15803d', '#fef08a', '#052e16'),
  P('Amarillo', '#fde047', '#f97316', '#ffffff', '#422006'),
  P('Rojo', '#ef4444', '#991b1b', '#fde68a', '#2a0a0a'),
  P('Morado', '#c084fc', '#6d28d9', '#f5d0fe', '#2e1065'),
  P('Naranja', '#fb923c', '#c2410c', '#fff7ed', '#3b1306'),
  P('Turquesa', '#2dd4bf', '#0f766e', '#ccfbf1', '#042f2e'),
];
const NEON = [
  P('Cian', '#22d3ee', '#0891b2', '#ffffff'),
  P('Rosa', '#f472b6', '#db2777', '#ffffff'),
  P('Verde', '#4ade80', '#16a34a', '#ffffff'),
  P('Morado', '#c084fc', '#7c3aed', '#ffffff'),
  P('Amarillo', '#fde047', '#eab308', '#ffffff'),
  P('Rojo', '#f87171', '#dc2626', '#ffffff'),
  P('Naranja', '#fdba74', '#ea580c', '#ffffff'),
  P('Blanco', '#ffffff', '#a5f3fc', '#ffffff'),
];
const DUO = [
  P('Atardecer', '#fde047', '#f43f5e', '#7c2d12'),
  P('Océano', '#67e8f9', '#1d4ed8', '#082f49'),
  P('Caramelo', '#f9a8d4', '#a78bfa', '#4c1d95'),
  P('Lima', '#d9f99d', '#16a34a', '#052e16'),
  P('Fuego', '#fef08a', '#dc2626', '#450a0a'),
  P('Aurora', '#5eead4', '#c026d3', '#2e1065'),
  P('Melocotón', '#fed7aa', '#fb7185', '#4c0519'),
  P('Noche', '#a5b4fc', '#1e1b4b', '#020617'),
];
const SOFT = [
  P('Blanco', '#ffffff', '#111111', '#facc15'),
  P('Negro', '#111111', '#ffffff', '#ef4444'),
  P('Crema', '#fef3c7', '#78350f', '#f59e0b'),
  P('Menta', '#d1fae5', '#065f46', '#10b981'),
  P('Lavanda', '#ede9fe', '#5b21b6', '#a78bfa'),
  P('Coral', '#ffe4e6', '#be123c', '#fb7185'),
];

type Family = { id: string; name: string; cat: string; pal: Palette[]; trending?: number[]; make: (p: Palette) => Recipe };
const BLACK = '#111111';
const WHITE = '#ffffff';

export const FAMILIES: Family[] = [
  /* ---------- 3D ---------- */
  { id: 'blk', name: 'Bloque 3D', cat: '3D', pal: VIVID, trending: [0, 3], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: BLACK, strokeWidth: 0.05 }, layers: [{ k: 'extrude', dx: 0.1, dy: 0.1, c: '$e', w: 0.05 }, { k: 'stroke', c: '$s', w: 0.05 }, { k: 'fill', c: '$c' }] }) },
  { id: 'blkg', name: '3D degradado', cat: '3D', pal: DUO, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'extrude', dx: 0.08, dy: 0.12, c: '$e', c2: p.c }, { k: 'fill', grad: ['$c+0.4', '$c'] }] }) },
  { id: 'blkup', name: '3D hacia arriba', cat: '3D', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeColor: p.d, strokeWidth: 0.04 }, layers: [{ k: 'extrude', dx: -0.06, dy: -0.1, c: '$e', c2: p.b, w: 0.04 }, { k: 'stroke', c: '$s', w: 0.04 }, { k: 'fill', c: '$c' }] }) },
  { id: 'iso', name: 'Isométrico', cat: '3D', pal: VIVID, make: (p) => ({ patch: { color: p.c, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'extrude', dx: 0.14, dy: 0.06, c: '$e', c2: p.d }, { k: 'fill', c: '$c' }, { k: 'stroke', c: p.a, w: 0.025 }] }) },
  { id: 'lng', name: 'Sombra larga', cat: '3D', pal: VIVID, trending: [1], make: (p) => ({ patch: { color: WHITE, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'long', dx: 0.6, dy: 0.6, c: '$e', fade: true }, { k: 'fill', c: '$c' }] }) },
  { id: 'lngs', name: 'Sombra larga sólida', cat: '3D', pal: VIVID, make: (p) => ({ patch: { color: p.c, effectColor: p.d, strokeWidth: 0 }, layers: [{ k: 'long', dx: 0.45, dy: 0.45, c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'ech', name: 'Eco', cat: '3D', pal: VIVID, trending: [5], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'echo', n: 4, dx: 0.06, dy: 0.06, c: '$e', hollow: true }, { k: 'fill', c: '$c' }] }) },
  { id: 'echf', name: 'Eco relleno', cat: '3D', pal: DUO, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'echo', n: 3, dx: 0.07, dy: -0.04, c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'stk', name: 'Apilado', cat: '3D', pal: VIVID, make: (p) => ({ patch: { color: p.c, effectColor: p.a, strokeColor: p.d, strokeWidth: 0.04 }, layers: [{ k: 'copy', dx: 0.14, dy: 0.14, c: p.b, w: 0.04 }, { k: 'copy', dx: 0.07, dy: 0.07, c: '$e', w: 0.04 }, { k: 'stroke', c: '$s', w: 0.04 }, { k: 'fill', c: '$c' }] }) },

  /* ---------- Brillo (neón) ---------- */
  { id: 'tube', name: 'Tubo de neón', cat: 'Brillo', pal: NEON, trending: [0, 1], make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'glow', c: '$c', blur: 0.6, passes: 2 }, { k: 'stroke', c: '$c', w: 0.08 }, { k: 'stroke', c: '$c+0.7', w: 0.025 }] }) },
  { id: 'neo2', name: 'Neón doble', cat: 'Brillo', pal: NEON, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'glow', c: '$e', blur: 0.8, passes: 2 }, { k: 'stroke', c: '$e', w: 0.16, glow: 0.4 }, { k: 'stroke', c: p.b, w: 0.06 }, { k: 'fill', c: '$c' }] }) },
  { id: 'neof', name: 'Neón relleno', cat: 'Brillo', pal: NEON, make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'glow', c: '$c', blur: 0.9, passes: 2 }, { k: 'fill', grad: ['$c+0.8', '$c+0.3'] }] }) },
  { id: 'neoo', name: 'Contorno de luz', cat: 'Brillo', pal: NEON, make: (p) => ({ patch: { color: BLACK, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'stroke', c: '$e', w: 0.1, glow: 0.5 }, { k: 'fill', c: '$c' }] }) },
  { id: 'halo', name: 'Halo', cat: 'Brillo', pal: NEON, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'shadow', c: '$e', blur: 1.2, dx: 0, dy: 0 }, { k: 'shadow', c: '$e', blur: 0.4, dx: 0, dy: 0 }, { k: 'fill', c: '$c' }] }) },
  { id: 'spk', name: 'Brillitos', cat: 'Brillo', pal: NEON, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeColor: p.b, strokeWidth: 0.05 }, layers: [{ k: 'glow', c: '$e', blur: 0.4 }, { k: 'stroke', c: '$s', w: 0.05 }, { k: 'fill', c: '$c' }, { k: 'deco', kind: 'sparkle', c: '$e' }] }) },

  /* ---------- Metal ---------- */
  { id: 'met', name: 'Metálico', cat: 'Metal', pal: [P('Oro', '#fff7cc', '#f5c542', '#8a5a00', '#3b2500'), P('Plata', '#ffffff', '#c4c4cc', '#52525b', '#18181b'), P('Bronce', '#fde68a', '#d97706', '#78350f', '#2a1206'), P('Oro rosa', '#ffe4e6', '#f9a8a8', '#9f5b5b', '#3b1414'), P('Cobre', '#fed7aa', '#ea7a3b', '#7c2d12', '#2a0f05'), P('Azul acero', '#e0f2fe', '#7aa7c7', '#1e3a5f', '#0b1626'), P('Esmeralda', '#d1fae5', '#34d399', '#065f46', '#022c22'), P('Rubí', '#ffe4e6', '#f43f5e', '#881337', '#2a0510')], trending: [0], make: (p) => ({ patch: { color: p.b, strokeColor: p.d, strokeWidth: 0.06 }, layers: [{ k: 'shadow', c: '#000000', blur: 0.2, dx: 0.03, dy: 0.06, alpha: 0.6 }, { k: 'stroke', c: '$s', w: 0.06 }, { k: 'fill', grad: [p.a, p.b, p.c, p.b, p.a] }] }) },
  { id: 'met3', name: 'Metal 3D', cat: 'Metal', pal: [P('Oro', '#fff7cc', '#f5c542', '#8a5a00', '#3b2500'), P('Plata', '#ffffff', '#c4c4cc', '#52525b', '#18181b'), P('Bronce', '#fde68a', '#d97706', '#78350f', '#2a1206'), P('Cromo', '#ffffff', '#a1a1aa', '#27272a', '#09090b')], make: (p) => ({ patch: { color: p.b, effectColor: p.c, strokeColor: p.d, strokeWidth: 0.04 }, layers: [{ k: 'extrude', dx: 0.05, dy: 0.09, c: '$e', c2: p.d }, { k: 'stroke', c: '$s', w: 0.04 }, { k: 'fill', grad: [p.a, p.b, p.c, p.b] }] }) },
  { id: 'chr', name: 'Cromo retro', cat: 'Metal', pal: [P('Rosa', '#ffffff', '#38bdf8', '#7c3aed', '#f472b6'), P('Naranja', '#ffffff', '#fde047', '#c2410c', '#7c2d12'), P('Azul', '#ffffff', '#93c5fd', '#1e3a8a', '#38bdf8'), P('Verde', '#ffffff', '#86efac', '#14532d', '#22c55e')], trending: [0], make: (p) => ({ patch: { color: p.b, effectColor: p.d, strokeColor: WHITE, strokeWidth: 0.04 }, layers: [{ k: 'copy', dx: 0.05, dy: 0.08, c: '$e', w: 0.06 }, { k: 'stroke', c: '$s', w: 0.05 }, { k: 'fill', grad: [p.a, p.b, p.c, p.a] }] }) },
  { id: 'glitr', name: 'Purpurina', cat: 'Metal', pal: [P('Oro', '#f5c542', '#fff7cc', '#8a5a00', '#3b2500'), P('Plata', '#d4d4d8', '#ffffff', '#52525b', '#18181b'), P('Rosa', '#f472b6', '#fdf2f8', '#9d174d', '#4a044e'), P('Azul', '#60a5fa', '#eff6ff', '#1e3a8a', '#0c1e4a'), P('Morado', '#a78bfa', '#faf5ff', '#4c1d95', '#2e1065'), P('Verde', '#4ade80', '#f0fdf4', '#14532d', '#052e16')], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: p.d, strokeWidth: 0.05 }, layers: [{ k: 'stroke', c: '$s', w: 0.05 }, { k: 'fill', pat: 'glitter', c: '$c', c2: '$e', size: 0.6 }] }) },

  /* ---------- Clásica ---------- */
  { id: 'gap', name: 'Borde separado', cat: 'Clásica', pal: VIVID, trending: [3], make: (p) => ({ patch: { color: p.a, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'stroke', c: '$e', w: 0.3 }, { k: 'stroke', c: BLACK, w: 0.17 }, { k: 'fill', c: '$c' }] }) },
  { id: 'tri2', name: 'Borde triple', cat: 'Clásica', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeColor: BLACK, strokeWidth: 0.08 }, layers: [{ k: 'stroke', c: BLACK, w: 0.42 }, { k: 'stroke', c: '$e', w: 0.3 }, { k: 'stroke', c: '$s', w: 0.12 }, { k: 'fill', c: '$c' }] }) },
  { id: 'dsh', name: 'Borde discontinuo', cat: 'Clásica', pal: SOFT, make: (p) => ({ patch: { color: p.a, effectColor: p.c, strokeWidth: 0 }, layers: [{ k: 'stroke', c: '$e', w: 0.07, dash: 0.12 }, { k: 'fill', c: '$c' }] }) },
  { id: 'hol2', name: 'Hueco con sombra', cat: 'Clásica', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'copy', dx: 0.07, dy: 0.07, c: '$e' }, { k: 'stroke', c: '$c', w: 0.06 }, { k: 'fill', c: BLACK, alpha: 0 }] }) },
  { id: 'hol3', name: 'Solo borde doble', cat: 'Clásica', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.c, strokeWidth: 0 }, layers: [{ k: 'stroke', c: '$c', w: 0.16 }, { k: 'stroke', c: BLACK, w: 0.07 }] }) },
  { id: 'dsh2', name: 'Doble sombra', cat: 'Clásica', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'copy', dx: 0.1, dy: 0.1, c: p.b }, { k: 'copy', dx: 0.05, dy: 0.05, c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'sft', name: 'Sombra de color', cat: 'Clásica', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'shadow', c: '$e', blur: 0.35, dx: 0.06, dy: 0.08 }, { k: 'fill', c: '$c' }] }) },
  { id: 'emb', name: 'Relieve', cat: 'Clásica', pal: SOFT, make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'copy', dx: -0.025, dy: -0.025, c: '$c+0.7', alpha: 0.9 }, { k: 'copy', dx: 0.03, dy: 0.03, c: '$c-0.6', alpha: 0.9 }, { k: 'fill', c: '$c' }] }) },
  { id: 'deb', name: 'Hundido', cat: 'Clásica', pal: SOFT, make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'copy', dx: 0.025, dy: 0.025, c: '$c+0.7', alpha: 0.9 }, { k: 'copy', dx: -0.03, dy: -0.03, c: '$c-0.6', alpha: 0.9 }, { k: 'fill', c: '$c' }] }) },
  { id: 'cut', name: 'Recortado', cat: 'Clásica', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: WHITE, strokeWidth: 0 }, layers: [{ k: 'stroke', c: '$e', w: 0.3 }, { k: 'shadow', c: '#000000', blur: 0.25, dx: 0, dy: 0.05, alpha: 0.5 }, { k: 'fill', c: '$c' }] }) },
  { id: 'gls', name: 'Cristal', cat: 'Clásica', pal: NEON, make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'fill', c: '$c', alpha: 0.35 }, { k: 'stroke', c: '$c+0.7', w: 0.04 }, { k: 'fill', grad: ['#ffffff', '#ffffff00'], alpha: 0.6 }] }) },

  /* ---------- Cómic ---------- */
  { id: 'pow', name: 'Cómic', cat: 'Cómic', pal: VIVID, trending: [3, 4], make: (p) => ({ patch: { color: p.a, effectColor: BLACK, strokeColor: BLACK, strokeWidth: 0.12 }, layers: [{ k: 'copy', dx: 0.08, dy: 0.1, c: '$e', w: 0.12 }, { k: 'stroke', c: '$s', w: 0.12 }, { k: 'fill', grad: ['$c+0.4', '$c', '$c-0.2'] }] }) },
  { id: 'popd', name: 'Pop art', cat: 'Cómic', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: BLACK, strokeWidth: 0.1 }, layers: [{ k: 'copy', dx: 0.07, dy: 0.07, c: BLACK, w: 0.1 }, { k: 'stroke', c: '$s', w: 0.1 }, { k: 'fill', pat: 'dots', c: '$c', c2: '$e', size: 0.2 }] }) },
  { id: 'stk2', name: 'Pegatina gruesa', cat: 'Cómic', pal: VIVID, trending: [0], make: (p) => ({ patch: { color: p.a, effectColor: WHITE, strokeColor: p.d, strokeWidth: 0.06 }, layers: [{ k: 'shadow', c: '#000000', blur: 0.25, dx: 0, dy: 0.06, alpha: 0.45 }, { k: 'stroke', c: '$e', w: 0.42 }, { k: 'stroke', c: '$s', w: 0.06 }, { k: 'fill', c: '$c' }] }) },
  { id: 'bub', name: 'Burbuja', cat: 'Cómic', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: WHITE, strokeWidth: 0.05 }, layers: [{ k: 'stroke', c: '$e', w: 0.32 }, { k: 'stroke', c: '$s', w: 0.18 }, { k: 'fill', grad: ['$c+0.6', '$c'] }] }) },
  { id: 'jlly', name: 'Gominola', cat: 'Cómic', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'extrude', dx: 0, dy: 0.08, c: '$e' }, { k: 'fill', grad: ['$c+0.5', '$c'] }, { k: 'stroke', c: '$c+0.8', w: 0.02 }] }) },

  /* ---------- Con textura ---------- */
  { id: 'str', name: 'Rayas', cat: 'Con textura', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: WHITE, strokeColor: BLACK, strokeWidth: 0.08 }, layers: [{ k: 'stroke', c: '$s', w: 0.08 }, { k: 'fill', pat: 'stripes', c: '$c', c2: '$e', size: 0.25 }] }) },
  { id: 'dia', name: 'Rayas diagonales', cat: 'Con textura', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: p.d, strokeWidth: 0.06 }, layers: [{ k: 'copy', dx: 0.06, dy: 0.06, c: p.d }, { k: 'stroke', c: '$s', w: 0.06 }, { k: 'fill', pat: 'diag', c: '$c', c2: '$e', size: 0.3 }] }) },
  { id: 'dot', name: 'Lunares', cat: 'Con textura', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: WHITE, strokeColor: p.d, strokeWidth: 0.07 }, layers: [{ k: 'stroke', c: '$s', w: 0.07 }, { k: 'fill', pat: 'dots', c: '$c', c2: '$e', size: 0.3 }] }) },
  { id: 'chk', name: 'Cuadros', cat: 'Con textura', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: WHITE, strokeColor: BLACK, strokeWidth: 0.07 }, layers: [{ k: 'stroke', c: '$s', w: 0.07 }, { k: 'fill', pat: 'checks', c: '$c', c2: '$e', size: 0.3 }] }) },
  { id: 'zig', name: 'Zigzag', cat: 'Con textura', pal: VIVID, make: (p) => ({ patch: { color: p.a, effectColor: p.c, strokeColor: p.d, strokeWidth: 0.06 }, layers: [{ k: 'stroke', c: '$s', w: 0.06 }, { k: 'fill', pat: 'zigzag', c: '$c', c2: '$e', size: 0.35 }] }) },
  { id: 'wod', name: 'Madera', cat: 'Con textura', pal: [P('Roble', '#c08a4a', '#8a5a2b', '#fef3c7', '#2a1606'), P('Nogal', '#8a5a2b', '#5a3416', '#fde68a', '#1c0d03'), P('Pino', '#e8c48a', '#c0915a', '#fff7ed', '#3b2410'), P('Cerezo', '#b45a3c', '#7a2e1a', '#ffe4d6', '#2a0d06')], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: p.d, strokeWidth: 0.05 }, layers: [{ k: 'extrude', dx: 0.04, dy: 0.06, c: p.d }, { k: 'stroke', c: '$s', w: 0.05 }, { k: 'fill', pat: 'wood', c: '$c', c2: '$e', size: 1.2 }] }) },
  { id: 'gru', name: 'Gastado', cat: 'Con textura', pal: SOFT, make: (p) => ({ patch: { color: p.a, effectColor: p.c, strokeWidth: 0 }, layers: [{ k: 'copy', dx: 0.04, dy: 0.04, c: '$e', alpha: 0.8 }, { k: 'fill', pat: 'grunge', c: '$c', c2: '$e', size: 1.2 }] }) },
  { id: 'scn', name: 'Pantalla', cat: 'Con textura', pal: NEON, make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'glow', c: '$c', blur: 0.5 }, { k: 'fill', pat: 'scan', c: '$c', c2: '$c-0.5', size: 0.1 }] }) },
  { id: 'glt', name: 'Glitch RGB', cat: 'Con textura', pal: [P('Clásico', '#ffffff', '#ff1f5a', '#00e5ff'), P('Amarillo', '#fde047', '#ff1f5a', '#2563eb'), P('Verde', '#a3e635', '#d946ef', '#06b6d4'), P('Negro', '#111111', '#ff1f5a', '#00e5ff')], trending: [0], make: (p) => ({ patch: { color: p.a, strokeWidth: 0 }, layers: [{ k: 'copy', dx: -0.06, dy: -0.015, c: p.b, alpha: 0.9 }, { k: 'copy', dx: 0.06, dy: 0.015, c: p.c, alpha: 0.9 }, { k: 'fill', c: '$c' }] }) },

  /* ---------- Colores ---------- */
  { id: 'grh', name: 'Degradado horizontal', cat: 'Colores', pal: DUO, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'fill', grad: ['$c', '$e'], dir: 'h' }] }) },
  { id: 'grs', name: 'Degradado con borde', cat: 'Colores', pal: DUO, trending: [0, 5], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: p.c, strokeWidth: 0.07 }, layers: [{ k: 'stroke', c: '$s', w: 0.07 }, { k: 'fill', grad: ['$c', '$e'] }] }) },
  { id: 'grd', name: 'Degradado 3D', cat: 'Colores', pal: DUO, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0 }, layers: [{ k: 'extrude', dx: 0.05, dy: 0.08, c: p.c }, { k: 'fill', grad: ['$c', '$e'], dir: 'd' }] }) },
  { id: 'syn', name: 'Synthwave', cat: 'Colores', pal: [P('Rosa', '#fdf4ff', '#f472b6', '#7c3aed', '#22d3ee'), P('Naranja', '#fef9c3', '#fb923c', '#be185d', '#a855f7'), P('Cian', '#ecfeff', '#22d3ee', '#1d4ed8', '#f472b6'), P('Lima', '#f7fee7', '#a3e635', '#0f766e', '#f472b6')], trending: [0], make: (p) => ({ patch: { color: p.b, effectColor: p.d, strokeWidth: 0 }, layers: [{ k: 'glow', c: '$e', blur: 0.6 }, { k: 'copy', dx: 0, dy: 0.06, c: p.c }, { k: 'fill', grad: [p.a, p.b, p.c] }] }) },
  { id: 'rnb', name: 'Arcoíris', cat: 'Colores', pal: [P('Clásico', '#f43f5e', '#facc15', '#3b82f6'), P('Pastel', '#fbcfe8', '#fef08a', '#bfdbfe'), P('Neón', '#ff2d95', '#fff200', '#00f0ff')], make: (p) => ({ patch: { color: p.a, strokeColor: BLACK, strokeWidth: 0.07 }, layers: [{ k: 'stroke', c: '$s', w: 0.07 }, { k: 'fill', grad: ['#f43f5e', '#f97316', '#facc15', '#22c55e', '#3b82f6', '#a855f7'].map((c) => (p.n === 'Pastel' ? c + 'aa' : c)), dir: 'h' }] }) },
  { id: 'two', name: 'Mitad y mitad', cat: 'Colores', pal: DUO, make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: p.c, strokeWidth: 0.05 }, layers: [{ k: 'stroke', c: '$s', w: 0.05 }, { k: 'fill', grad: ['$c', '$c', '$e', '$e'] }] }) },

  /* ---------- Fondo ---------- */
  { id: 'bxs', name: 'Caja', cat: 'Fondo', pal: SOFT.concat(VIVID.slice(0, 4)), trending: [1], make: (p) => ({ patch: { color: p.b, effectColor: p.a, strokeWidth: 0, shadow: false }, layers: [{ k: 'bg', shape: 'box', c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'pll', name: 'Pastilla', cat: 'Fondo', pal: SOFT.concat(VIVID.slice(0, 4)), make: (p) => ({ patch: { color: p.b, effectColor: p.a, strokeWidth: 0, shadow: false }, layers: [{ k: 'bg', shape: 'pill', c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'mrk', name: 'Marcador', cat: 'Fondo', pal: [P('Amarillo', '#111111', '#fde047', ''), P('Rosa', '#111111', '#f9a8d4', ''), P('Verde', '#111111', '#86efac', ''), P('Azul', '#111111', '#93c5fd', ''), P('Naranja', '#111111', '#fdba74', ''), P('Morado', '#ffffff', '#7c3aed', '')], trending: [0], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeWidth: 0, shadow: false }, layers: [{ k: 'bg', shape: 'mark', c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'skw', name: 'Etiqueta inclinada', cat: 'Fondo', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.b, strokeWidth: 0, shadow: false }, layers: [{ k: 'bg', shape: 'skew', c: '$e', c2: p.d }, { k: 'fill', c: '$c' }] }) },
  { id: 'und', name: 'Subrayado', cat: 'Fondo', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'bg', shape: 'underline', c: '$e' }, { k: 'fill', c: '$c' }] }) },
  { id: 'frm', name: 'Marco', cat: 'Fondo', pal: SOFT.concat(VIVID.slice(0, 4)), make: (p) => ({ patch: { color: p.a, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'bg', shape: 'frame', c: '$e', w: 0.06 }, { k: 'fill', c: '$c' }] }) },
  { id: 'dbl', name: 'Caja doble', cat: 'Fondo', pal: VIVID, make: (p) => ({ patch: { color: BLACK, effectColor: p.a, strokeWidth: 0, shadow: false }, layers: [{ k: 'bg', shape: 'double', c: '$e', c2: BLACK }, { k: 'fill', c: '$c' }] }) },
  { id: 'rbn', name: 'Cinta', cat: 'Fondo', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.b, strokeWidth: 0, shadow: false }, layers: [{ k: 'bg', shape: 'ribbon', c: '$e', c2: p.d }, { k: 'fill', c: '$c' }] }) },

  /* ---------- Elegante ---------- */
  { id: 'eln', name: 'Línea fina', cat: 'Elegante', pal: [P('Oro', '#f5d48a', '#ffffff', ''), P('Blanco', '#ffffff', '#ffffff', ''), P('Negro', '#111111', '#111111', ''), P('Rosa', '#fbcfe8', '#ffffff', ''), P('Plata', '#e4e4e7', '#ffffff', '')], make: (p) => ({ patch: { color: p.a, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'stroke', c: '$c', w: 0.025 }, { k: 'deco', kind: 'line', c: '$e' }] }) },
  { id: 'elg', name: 'Dorado elegante', cat: 'Elegante', pal: [P('Oro', '#fff7cc', '#e6b84a', '#8a5a00'), P('Champán', '#fffbeb', '#e7d3a7', '#8a7046'), P('Plata', '#ffffff', '#d4d4d8', '#71717a'), P('Rosa', '#fff1f2', '#f4b4b4', '#9f5b5b')], make: (p) => ({ patch: { color: p.b, strokeWidth: 0 }, layers: [{ k: 'shadow', c: '#000000', blur: 0.3, dx: 0, dy: 0.04, alpha: 0.5 }, { k: 'fill', grad: [p.a, p.b, p.c, p.b], dir: 'd' }] }) },
  { id: 'sts', name: 'Estrellas', cat: 'Elegante', pal: NEON, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeWidth: 0 }, layers: [{ k: 'shadow', c: '$e', blur: 0.4, dx: 0, dy: 0 }, { k: 'fill', c: '$c' }, { k: 'deco', kind: 'star', c: '$e' }] }) },
  { id: 'hrt', name: 'Con corazones', cat: 'Elegante', pal: [P('Rosa', '#ffffff', '#f43f5e', '#be123c'), P('Rojo', '#fee2e2', '#dc2626', '#7f1d1d'), P('Lila', '#ffffff', '#c084fc', '#6b21a8'), P('Coral', '#fff7ed', '#fb7185', '#9f1239')], make: (p) => ({ patch: { color: p.a, effectColor: p.b, strokeColor: p.c, strokeWidth: 0.07 }, layers: [{ k: 'stroke', c: '$s', w: 0.07 }, { k: 'fill', c: '$c' }, { k: 'deco', kind: 'heart', c: '$e' }] }) },
  { id: 'dts', name: 'Confeti', cat: 'Elegante', pal: VIVID, make: (p) => ({ patch: { color: WHITE, effectColor: p.a, strokeColor: p.d, strokeWidth: 0.06 }, layers: [{ k: 'stroke', c: '$s', w: 0.06 }, { k: 'fill', c: '$c' }, { k: 'deco', kind: 'dot', c: '$e' }] }) },
];

export interface RecipeEffect {
  id: string;
  /** family + palette names (Spanish keys, translated one by one) */
  parts: [string, string];
  cat: string;
  trending: boolean;
  recipe: Recipe;
}
export const RECIPE_EFFECTS: RecipeEffect[] = FAMILIES.flatMap((f) =>
  f.pal.map((p, i) => ({ id: `r:${f.id}:${i}`, parts: [f.name, p.n] as [string, string], cat: f.cat, trending: !!f.trending?.includes(i), recipe: f.make(p) })),
);
const byId = new Map(RECIPE_EFFECTS.map((e) => [e.id, e]));
export const recipeOf = (id?: string) => (id ? byId.get(id)?.recipe : undefined);
