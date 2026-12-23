/** The app's letter (Configuración › General › Letra; Rafa 23 dic 2026). Manrope by default; bundled, works offline. */
export const APP_FONTS = [
  { id: 'manrope', name: 'Manrope', css: "'Manrope Variable', system-ui, sans-serif" },
  { id: 'bricolage', name: 'Bricolage', css: "'Bricolage Grotesque Variable', system-ui, sans-serif" },
  { id: 'system', name: 'Sistema', css: 'system-ui, -apple-system, Roboto, sans-serif' },
] as const;
const KEY = 'orion.appFont';
export const getAppFont = () => localStorage.getItem(KEY) ?? 'manrope';
export function applyAppFont(id = getAppFont()) {
  const f = APP_FONTS.find((x) => x.id === id) ?? APP_FONTS[0];
  document.documentElement.style.setProperty('--app-font', f.css);
}
export function setAppFont(id: string) {
  localStorage.setItem(KEY, id);
  applyAppFont(id);
}
