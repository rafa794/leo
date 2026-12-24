/**
 * The app's letter (Configuración › General › Letra; Rafa 23 Dec 2026): 15 bundled fonts (work offline, each one's
 * CSS loaded only when used or when the picker shows them), plus size, weight and spacing for the whole UI.
 */
type F = { id: string; name: string; css: string; load?: () => Promise<unknown> };
export const APP_FONTS: F[] = [
  { id: 'manrope', name: 'Manrope', css: "'Manrope Variable'" },
  { id: 'bricolage', name: 'Bricolage', css: "'Bricolage Grotesque Variable'" },
  { id: 'inter', name: 'Inter', css: "'Inter Variable'", load: () => import('@fontsource-variable/inter') },
  { id: 'dmsans', name: 'DM Sans', css: "'DM Sans Variable'", load: () => import('@fontsource-variable/dm-sans') },
  { id: 'outfit', name: 'Outfit', css: "'Outfit Variable'", load: () => import('@fontsource-variable/outfit') },
  { id: 'sora', name: 'Sora', css: "'Sora Variable'", load: () => import('@fontsource-variable/sora') },
  { id: 'lexend', name: 'Lexend', css: "'Lexend Variable'", load: () => import('@fontsource-variable/lexend') },
  { id: 'rubik', name: 'Rubik', css: "'Rubik Variable'", load: () => import('@fontsource-variable/rubik') },
  { id: 'nunito', name: 'Nunito', css: "'Nunito Variable'", load: () => import('@fontsource-variable/nunito') },
  { id: 'quicksand', name: 'Quicksand', css: "'Quicksand Variable'", load: () => import('@fontsource-variable/quicksand') },
  { id: 'space', name: 'Space Grotesk', css: "'Space Grotesk Variable'", load: () => import('@fontsource-variable/space-grotesk') },
  { id: 'mono', name: 'JetBrains Mono', css: "'JetBrains Mono Variable'", load: () => import('@fontsource-variable/jetbrains-mono') },
  { id: 'fraunces', name: 'Fraunces', css: "'Fraunces Variable'", load: () => import('@fontsource-variable/fraunces') },
  { id: 'playfair', name: 'Playfair', css: "'Playfair Display Variable'", load: () => import('@fontsource-variable/playfair-display') },
  { id: 'caveat', name: 'Caveat', css: "'Caveat Variable'", load: () => import('@fontsource-variable/caveat') },
  { id: 'system', name: 'Sistema', css: 'system-ui, -apple-system, Roboto' },
];
const KEY = 'orion.appFont';
export type FontLook = { size: number; weight: number; spacing: number };
const LOOK = 'orion.appFontLook';
export const DEFAULT_LOOK: FontLook = { size: 100, weight: 400, spacing: 0 };
export const getAppFont = () => localStorage.getItem(KEY) ?? 'manrope';
export function getFontLook(): FontLook {
  try {
    return { ...DEFAULT_LOOK, ...JSON.parse(localStorage.getItem(LOOK) ?? '{}') };
  } catch {
    return DEFAULT_LOOK;
  }
}
export function applyAppFont(id = getAppFont()) {
  const f = APP_FONTS.find((x) => x.id === id) ?? APP_FONTS[0];
  void f.load?.();
  const r = document.documentElement.style;
  r.setProperty('--app-font', `${f.css}, system-ui, sans-serif`);
  const l = getFontLook();
  r.setProperty('--app-zoom', String(l.size / 100));
  r.setProperty('--app-weight', String(l.weight));
  r.setProperty('--app-spacing', `${l.spacing / 100}em`);
}
export function setAppFont(id: string) {
  localStorage.setItem(KEY, id);
  applyAppFont(id);
}
export function setFontLook(p: Partial<FontLook>) {
  localStorage.setItem(LOOK, JSON.stringify({ ...getFontLook(), ...p }));
  applyAppFont();
}
/** the picker shows every font in its own face */
export const loadAllFonts = () => Promise.all(APP_FONTS.map((f) => f.load?.()));
