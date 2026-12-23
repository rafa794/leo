/**
 * "Pincel de ajustes" (photo editor → Editar): light / colour changes only where you paint (like a dodge & burn or
 * a local adjustment brush). Plain CPU maths on RGBA pixels, used for the live preview (small) and the final picture
 * (full size), then mixed with the painted mask.
 */

export interface LocalAdjust {
  /** −100…100 (≈ ±1.5 stops) */
  exposure: number;
  contrast: number;
  saturation: number;
  /** warm (+) / cool (−) */
  temp: number;
  /** lift (+) or deepen (−) the shadows only */
  shadows: number;
}

export const NO_LOCAL: LocalAdjust = { exposure: 0, contrast: 0, saturation: 0, temp: 0, shadows: 0 };

export const LOCAL_PRESETS: { id: string; label: string; v: Partial<LocalAdjust> }[] = [
  { id: 'lighten', label: 'Aclarar', v: { exposure: 45 } },
  { id: 'darken', label: 'Oscurecer', v: { exposure: -45 } },
  { id: 'pop', label: 'Dar color', v: { saturation: 45, contrast: 15 } },
  { id: 'mute', label: 'Quitar color', v: { saturation: -80 } },
  { id: 'warm', label: 'Más cálido', v: { temp: 70 } },
  { id: 'cool', label: 'Más frío', v: { temp: -70 } },
  { id: 'shadows', label: 'Abrir sombras', v: { shadows: 55 } },
];

/** One pixel, values 0…255. */
export function adjustPixel(r: number, g: number, b: number, a: LocalAdjust): [number, number, number] {
  let R = r / 255;
  let G = g / 255;
  let B = b / 255;
  const ex = Math.pow(2, (a.exposure / 100) * 1.5);
  R *= ex;
  G *= ex;
  B *= ex;
  if (a.shadows) {
    const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const w = 1 - Math.min(1, Math.max(0, L / 0.6));
    const k = (a.shadows / 100) * 0.35 * w * w;
    R += k;
    G += k;
    B += k;
  }
  if (a.temp) {
    R += (a.temp / 100) * 0.16; // 23 Dec: 0.08 was barely visible on the phone
    B -= (a.temp / 100) * 0.16;
  }
  if (a.contrast) {
    const c = 1 + (a.contrast / 100) * 0.8;
    R = (R - 0.5) * c + 0.5;
    G = (G - 0.5) * c + 0.5;
    B = (B - 0.5) * c + 0.5;
  }
  if (a.saturation) {
    const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const s = 1 + a.saturation / 100;
    R = L + (R - L) * s;
    G = L + (G - L) * s;
    B = L + (B - L) * s;
  }
  const q = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return [q(R), q(G), q(B)];
}

/** out = src where mask is 0, adjusted src where it is 255 (soft in between). Alpha is kept. */
export function applyLocal(src: Uint8ClampedArray, mask: Uint8ClampedArray, a: LocalAdjust, out: Uint8ClampedArray = new Uint8ClampedArray(src.length)) {
  for (let i = 0; i < src.length; i += 4) {
    const m = mask[i + 3] / 255; // the mask's alpha channel
    if (m <= 0) {
      out[i] = src[i];
      out[i + 1] = src[i + 1];
      out[i + 2] = src[i + 2];
    } else {
      const [r, g, b] = adjustPixel(src[i], src[i + 1], src[i + 2], a);
      out[i] = src[i] + (r - src[i]) * m;
      out[i + 1] = src[i + 1] + (g - src[i + 1]) * m;
      out[i + 2] = src[i + 2] + (b - src[i + 2]) * m;
    }
    out[i + 3] = src[i + 3];
  }
  return out;
}
