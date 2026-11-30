import catalog from './fonts.json';
import type { Clip, TextClip } from '../types';

/**
 * The fonts for texts: 76 free fonts (Google Fonts, OFL / Apache) that ship with the app in public/fonts
 * (scripts/fonts.mjs downloads them). They are registered once with the FontFace API and each file only loads when
 * a text (or the font picker) uses it. Texts are drawn on a canvas, which doesn't wait for fonts: the preview redraws
 * when one arrives (onFontLoaded), and the export waits for all of them first (fontsReady).
 */

export interface FontInfo {
  id: string;
  family: string;
  cat: string;
  weights: number[];
  subsets: Record<string, string>;
  license: string;
}

export const FONTS: FontInfo[] = catalog as FontInfo[];
export const FONT_CATS = [...new Set(FONTS.map((f) => f.cat))];
const byFamily = new Map(FONTS.map((f) => [f.family, f]));
export const fontInfo = (family: string) => byFamily.get(family);

/** Weight used for normal / bold text in this family (the font's own bold if it has one). */
export function fontWeight(family: string, bold: boolean) {
  const f = byFamily.get(family);
  if (!f) return bold ? 900 : 500;
  return bold ? f.weights[f.weights.length - 1] + (f.weights.length === 1 ? 300 : 0) : f.weights[0];
}

let registered = false;
const fontSet = () => (typeof document !== 'undefined' ? document.fonts : (self as unknown as { fonts?: FontFaceSet }).fonts);

export function registerFonts() {
  if (registered) return;
  registered = true;
  const set = fontSet();
  if (!set || typeof FontFace === 'undefined') return;
  const base = import.meta.env.BASE_URL;
  for (const f of FONTS)
    for (const w of f.weights)
      for (const [subset, range] of Object.entries(f.subsets)) {
        const face = new FontFace(f.family, `url(${base}fonts/${f.id}/${subset}-${w}.woff2) format("woff2")`, { weight: String(w), unicodeRange: range, display: 'swap' });
        set.add(face);
      }
  set.addEventListener?.('loadingdone', () => listeners.forEach((l) => l()));
}

const listeners = new Set<() => void>();
/** Called when a font finished loading (to redraw texts that were drawn with the fallback). */
export const onFontLoaded = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
/** Something a text uses (a font, a sticker) arrived: redraw. */
export const notifyLoaded = () => listeners.forEach((l) => l());

/** Loads the fonts these texts need (only the letters they use), before drawing them for the export. */
export async function fontsReady(clips: Clip[]): Promise<void> {
  registerFonts();
  const set = fontSet();
  if (!set) return;
  const want = new Map<string, string>();
  const walk = (cs: Clip[]) => {
    for (const c of cs) {
      if (c.type === 'text') {
        const t = c as TextClip;
        const key = `${t.style.italic ? 'italic ' : ''}${fontWeight(t.style.fontFamily, t.style.bold)} 40px "${t.style.fontFamily}"`;
        want.set(key, (want.get(key) ?? '') + t.text + t.text.toUpperCase());
      }
      if (c.type === 'compound' && c.compound) walk(c.compound.clips);
    }
  };
  walk(clips);
  await Promise.all([...want].map(([font, text]) => set.load(font, text || 'A').catch(() => [])));
}

/** Loads one family (e.g. picked in the font list), resolves when it can be drawn. */
export function loadFont(family: string, bold: boolean, text = 'Aa'): Promise<unknown> {
  registerFonts();
  return fontSet()?.load(`${fontWeight(family, bold)} 40px "${family}"`, text).catch(() => []) ?? Promise.resolve();
}

const asked = new Set<string>();
/** Drawing on a canvas doesn't always start loading a font: ask for it the first time (redraws when it arrives). */
export function requestFont(font: string, text: string) {
  const ext = /[\u0100-\u024f\u1e00-\u1eff]/.test(text) ? '+ext' : '';
  const key = font.replace(/[\d.]+px/, '40px') + ext;
  if (asked.has(key)) return;
  asked.add(key);
  const set = fontSet();
  if (set && !set.check(font, text)) void set.load(font, text).then(() => listeners.forEach((l) => l()), () => {});
}
