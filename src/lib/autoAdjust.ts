import type { Adjustments } from '../types';

/**
 * One-tap adjustments ("Automático", "Intensificar color", "Mejorar", "Borrar neblina", "Flash", "Iluminación"), like
 * photo apps: they only SET normal adjustment values (so every slider still shows what they did and can be tweaked).
 * "Automático" measures the picture (exposure, contrast spread, colour cast); the others are fixed recipes.
 */

export interface PictureStats {
  /** mean luminance 0…1 */
  mean: number;
  /** 2 % and 98 % luminance percentiles */
  lo: number;
  hi: number;
  /** average colour of the mid-tones (grey world), 0…1 */
  r: number;
  g: number;
  b: number;
  /** average saturation 0…1 */
  sat: number;
}

/** Statistics of a picture (pass a small copy: a few hundred px is plenty). */
export function pictureStats(px: Uint8ClampedArray): PictureStats {
  const hist = new Uint32Array(256);
  let n = 0,
    sum = 0,
    r = 0,
    g = 0,
    b = 0,
    mids = 0,
    sat = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const R = px[i] / 255,
      G = px[i + 1] / 255,
      B = px[i + 2] / 255;
    const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    hist[Math.min(255, Math.round(L * 255))]++;
    sum += L;
    n++;
    const mx = Math.max(R, G, B),
      mn = Math.min(R, G, B);
    sat += mx ? (mx - mn) / mx : 0;
    if (L > 0.2 && L < 0.85) {
      r += R;
      g += G;
      b += B;
      mids++;
    }
  }
  if (!n) return { mean: 0.5, lo: 0, hi: 1, r: 0.5, g: 0.5, b: 0.5, sat: 0.3 };
  const pct = (q: number) => {
    let acc = 0;
    for (let i = 0; i < 256; i++) if ((acc += hist[i]) >= q * n) return i / 255;
    return 1;
  };
  const m = mids || 1;
  return { mean: sum / n, lo: pct(0.02), hi: pct(0.98), r: mids ? r / m : 0.5, g: mids ? g / m : 0.5, b: mids ? b / m : 0.5, sat: sat / n };
}

const clamp = (v: number, a = -100, b = 100) => Math.round(Math.max(a, Math.min(b, v)));

/** "Automático": exposure towards a pleasant mean, stretch the tones, take away most of the colour cast. */
export function autoAdjust(s: PictureStats): Partial<Adjustments> {
  const exposure = clamp((Math.log2(0.46 / Math.max(0.04, s.mean)) / 2) * 100 * 0.7, -60, 60);
  const spread = s.hi - s.lo;
  const contrast = clamp((0.75 - spread) * 60, -15, 30);
  const blacks = clamp(-s.lo * 160, -40, 0);
  const whites = clamp((1 - s.hi) * 120, 0, 40);
  // grey world on the mid-tones: blue-yellow → temperature, green-magenta → tint
  const avg = (s.r + s.g + s.b) / 3 || 0.5;
  const temp = clamp(((s.b - s.r) / avg) * 60, -30, 30);
  const tint = clamp(((s.g - (s.r + s.b) / 2) / avg) * 70, -25, 25);
  const vibrance = clamp((0.32 - s.sat) * 80, 0, 25);
  return { exposure, contrast, blacks, whites, temp, tint, vibrance };
}

export type QuickAdjust = 'auto' | 'color' | 'enhance' | 'dehaze' | 'flash' | 'hdr';

export const QUICK_ADJUSTS: { id: QuickAdjust; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automático', hint: 'Corrige la luz, el contraste y el color de la foto' },
  { id: 'enhance', label: 'Mejorar', hint: 'Automático + más nitidez y claridad' },
  { id: 'color', label: 'Intensificar color', hint: 'Colores más vivos sin quemar la piel' },
  { id: 'dehaze', label: 'Borrar neblina', hint: 'Quita el velo gris de cielos y paisajes' },
  { id: 'flash', label: 'Flash', hint: 'Ilumina las caras y las zonas oscuras' },
  { id: 'hdr', label: 'Iluminación', hint: 'Recupera cielos quemados y sombras (efecto HDR)' },
];

/** The values a quick adjustment sets (on top of what the clip already has). */
export function quickAdjust(id: QuickAdjust, s: PictureStats | null): Partial<Adjustments> {
  const auto = s ? autoAdjust(s) : {};
  switch (id) {
    case 'auto':
      return auto;
    case 'enhance':
      return { ...auto, sharpen: 30, clarity: 25, vibrance: Math.max(auto.vibrance ?? 0, 12) };
    case 'color':
      return { vibrance: 45, saturation: 10, contrast: 8 };
    case 'dehaze':
      return { dehaze: 55, contrast: 6 };
    case 'flash':
      return { shadows: 45, exposure: 15, highlights: -15, blacks: 10 };
    case 'hdr':
      return { highlights: -45, shadows: 40, clarity: 30, whites: 10, blacks: -10, vibrance: 15 };
  }
}
