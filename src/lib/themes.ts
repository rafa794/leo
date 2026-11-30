/**
 * Themes (Configuración → General → Tema): colour sets for the whole app — computers, the web and phones.
 *
 * Palettes from free, open-source theme families (all MIT): Catppuccin (Latte, Mocha), Rosé Pine (Dawn, main),
 * Nord, Tokyo Night and Dracula — credited in Licencias (scripts/licenses.mjs). "Leo", "Claro" and "Flores" are
 * Leo's own. Every colour the UI uses is a CSS variable (styles.css :root); a theme just sets them.
 */

export interface Theme {
  id: string;
  name: string;
  light: boolean;
  vars: Record<string, string>;
}

// a soft repeating pattern of little flowers (drawn here, no image files)
const flowers = (petal: string, center: string, leaf: string) => {
  const flower = (x: number, y: number, r: number, rot: number) =>
    `<g transform="translate(${x} ${y}) rotate(${rot})">${[0, 72, 144, 216, 288]
      .map((a) => `<ellipse cx="0" cy="${-r}" rx="${r * 0.62}" ry="${r}" fill="${petal}" transform="rotate(${a})"/>`)
      .join('')}<circle r="${r * 0.55}" fill="${center}"/></g>`;
  const leafAt = (x: number, y: number, rot: number) => `<ellipse cx="${x}" cy="${y}" rx="5" ry="2.4" fill="${leaf}" transform="rotate(${rot} ${x} ${y})"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" opacity="0.5">${flower(28, 30, 7, 10)}${leafAt(44, 40, 30)}${flower(112, 58, 5, 40)}${leafAt(100, 70, -20)}${flower(62, 118, 8, 0)}${leafAt(78, 128, 15)}${flower(140, 138, 4.5, 25)}${flower(18, 98, 3.5, 60)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
};

/** Common light-theme values (dark marks for the playhead and selection, so they show on light backgrounds). */
const light = (v: Record<string, string>) => ({
  // playhead, selection and grips: the theme's own deep colour (dark enough on light backgrounds, not a grey)
  '--hi': v['--accent-2'] ?? v['--text'],
  '--hi-contrast': v['--bg'],
  '--key': '#b7791f',
  // behind text previews: a deep shade of the theme's own colour (white texts show, the theme's look stays)
  '--text-stage': `color-mix(in srgb, ${v['--accent-2'] ?? v['--accent']} 58%, #2a1d2c)`,
  'color-scheme': 'light',
  ...v,
});
const dark = (v: Record<string, string>) => ({ '--hi': '#ffffff', '--hi-contrast': '#000000', '--key': '#fde047', 'color-scheme': 'dark', ...v });

export const THEMES: Theme[] = [
  // ---- dark ----
  {
    id: 'dark',
    name: 'Leo',
    light: false,
    vars: dark({}), // the defaults in styles.css
  },
  {
    id: 'tokyo',
    name: 'Medianoche',
    light: false,
    vars: dark({
      '--bg': '#16161e', '--panel': '#1a1b26', '--panel-2': '#1f2335', '--panel-3': '#292e42', '--border': '#2f344c',
      '--text': '#c0caf5', '--muted': '#7a83ad', '--accent': '#7aa2f7', '--accent-2': '#5d87e8', '--accent-hover': '#9ab8ff',
      '--on-accent': '#0f1320', '--grad-2': '#bb9af7', '--line': '#20222f', '--line-2': '#3b4261', '--scroll': '#3b4261',
      '--menu': '#1f2335', '--menu-border': '#3b4261', '--range-track': '#2f344c', '--danger': '#f7768e',
      '--video': '#3d59a1', '--audio': '#41704a', '--text-clip': '#7a5bb5',
    }),
  },
  {
    id: 'nord',
    name: 'Océano',
    light: false,
    vars: dark({
      '--bg': '#242933', '--panel': '#2e3440', '--panel-2': '#3b4252', '--panel-3': '#434c5e', '--border': '#434c5e',
      '--text': '#eceff4', '--muted': '#9aa5b8', '--accent': '#88c0d0', '--accent-2': '#5e81ac', '--accent-hover': '#a3d3e0',
      '--on-accent': '#1d2530', '--grad-2': '#5e81ac', '--line': '#2a303b', '--line-2': '#4c566a', '--scroll': '#4c566a',
      '--menu': '#3b4252', '--menu-border': '#4c566a', '--range-track': '#434c5e', '--danger': '#bf616a',
      '--video': '#4c6f8f', '--audio': '#5f7f52', '--text-clip': '#8a6f94', '--caption': '#a68a52',
    }),
  },
  {
    id: 'dracula',
    name: 'Drácula',
    light: false,
    vars: dark({
      '--bg': '#1e1f29', '--panel': '#282a36', '--panel-2': '#30323f', '--panel-3': '#3a3c4e', '--border': '#44475a',
      '--text': '#f8f8f2', '--muted': '#a0a6c8', '--accent': '#bd93f9', '--accent-2': '#a57cec', '--accent-hover': '#d0b0ff',
      '--on-accent': '#1b1726', '--grad-2': '#ff79c6', '--line': '#25262f', '--line-2': '#44475a', '--scroll': '#44475a',
      '--menu': '#30323f', '--menu-border': '#44475a', '--range-track': '#44475a', '--danger': '#ff5555',
      '--video': '#4b5d9e', '--audio': '#3f7a52', '--text-clip': '#8a4fa8',
    }),
  },
  {
    id: 'rosepine',
    name: 'Noche rosa',
    light: false,
    vars: dark({
      '--bg': '#191724', '--panel': '#1f1d2e', '--panel-2': '#26233a', '--panel-3': '#2f2b45', '--border': '#403d52',
      '--text': '#e0def4', '--muted': '#908caa', '--accent': '#ebbcba', '--accent-2': '#eb6f92', '--accent-hover': '#f5d0ce',
      '--on-accent': '#2a1a22', '--grad-2': '#c4a7e7', '--line': '#21202e', '--line-2': '#403d52', '--scroll': '#403d52',
      '--menu': '#26233a', '--menu-border': '#403d52', '--range-track': '#403d52', '--danger': '#eb6f92',
      '--video': '#31748f', '--audio': '#3f7268', '--text-clip': '#7d5fa3', '--caption': '#b08a4f',
    }),
  },
  {
    id: 'mocha',
    name: 'Pastel oscuro',
    light: false,
    vars: dark({
      '--bg': '#181825', '--panel': '#1e1e2e', '--panel-2': '#262637', '--panel-3': '#313244', '--border': '#45475a',
      '--text': '#cdd6f4', '--muted': '#9399b2', '--accent': '#f5c2e7', '--accent-2': '#cba6f7', '--accent-hover': '#fad6ef',
      '--on-accent': '#2a1d29', '--grad-2': '#89b4fa', '--line': '#1f1f2e', '--line-2': '#45475a', '--scroll': '#45475a',
      '--menu': '#262637', '--menu-border': '#45475a', '--range-track': '#45475a', '--danger': '#f38ba8',
      '--video': '#4a6fa5', '--audio': '#4c7d5b', '--text-clip': '#8b62b8', '--caption': '#b0894f',
    }),
  },
  // ---- light ----
  {
    id: 'light',
    name: 'Claro',
    light: true,
    vars: light({
      '--bg': '#e9e9ee', '--panel': '#f7f7f9', '--panel-2': '#ededf1', '--panel-3': '#e2e2e8', '--border': '#d6d6de',
      '--text': '#1d1d22', '--muted': '#6b6b76', '--accent': '#0891b2', '--accent-2': '#0e7490', '--accent-hover': '#06a3c9',
      '--on-accent': '#ffffff', '--grad-2': '#9333ea', '--line': '#dedee5', '--line-2': '#c8c8d2', '--scroll': '#c4c4ce',
      '--menu': '#ffffff', '--menu-border': '#d6d6de', '--range-track': '#d4d4dc', '--danger': '#e11d48',
    }),
  },
  {
    id: 'latte',
    name: 'Pastel',
    light: true,
    vars: light({
      '--bg': '#e6e9ef', '--panel': '#eff1f5', '--panel-2': '#e6e9ef', '--panel-3': '#dce0e8', '--border': '#ccd0da',
      '--text': '#4c4f69', '--muted': '#7c7f93', '--accent': '#ea76cb', '--accent-2': '#8839ef', '--accent-hover': '#f08fd7',
      '--on-accent': '#ffffff', '--grad-2': '#7287fd', '--line': '#dce0e8', '--line-2': '#bcc0cc', '--scroll': '#bcc0cc',
      '--menu': '#eff1f5', '--menu-border': '#ccd0da', '--range-track': '#ccd0da', '--danger': '#d20f39',
      '--video': '#5b7fd1', '--audio': '#4f9a5b', '--text-clip': '#9a64e0', '--caption': '#c98a2c',
    }),
  },
  {
    id: 'dawn',
    name: 'Rosa',
    light: true,
    vars: light({
      '--bg': '#f2e9e1', '--panel': '#fffaf3', '--panel-2': '#faf4ed', '--panel-3': '#f2e9e1', '--border': '#dfdad9',
      '--text': '#575279', '--muted': '#8a85a0', '--accent': '#d7827e', '--accent-2': '#b4637a', '--accent-hover': '#e2958f',
      '--on-accent': '#ffffff', '--grad-2': '#907aa9', '--line': '#efe6de', '--line-2': '#cecacd', '--scroll': '#cecacd',
      '--menu': '#fffaf3', '--menu-border': '#dfdad9', '--range-track': '#dfdad9', '--danger': '#b4637a',
      '--video': '#56949f', '--audio': '#5f8f6b', '--text-clip': '#907aa9', '--caption': '#c98f3c',
    }),
  },
  {
    id: 'flowers',
    name: 'Flores',
    light: true,
    vars: light({
      '--bg': '#fbe9f0', '--panel': '#fff6fa', '--panel-2': '#fdeef4', '--panel-3': '#f8e1ea', '--border': '#f0cfdc',
      '--text': '#5a3d4f', '--muted': '#9b7a8c', '--accent': '#f472b6', '--accent-2': '#db2777', '--accent-hover': '#f78fc6',
      '--on-accent': '#ffffff', '--grad-2': '#a78bfa', '--line': '#f6dde7', '--line-2': '#eac2d2', '--scroll': '#eac2d2',
      '--menu': '#fff6fa', '--menu-border': '#f0cfdc', '--range-track': '#f0cfdc', '--danger': '#e11d48',
      '--video': '#c06c97', '--audio': '#6a9e78', '--text-clip': '#8f6bd1', '--caption': '#c98f3c',
      '--pattern': flowers('#f9a8d4', '#fde68a', '#bbf7d0'),
    }),
  },
];

export const DEFAULT_THEME = 'dark';
export const themeById = (id: string) => THEMES.find((t) => t.id === id) ?? THEMES[0];

const applied = new Set<string>();
/** Puts a theme on the whole page (and the phone's browser bar colour). */
export function applyTheme(id: string) {
  const root = document.documentElement;
  const t = themeById(id);
  // clear what the previous theme set, so the defaults in styles.css come back
  for (const k of applied) root.style.removeProperty(k);
  applied.clear();
  for (const [k, v] of Object.entries(t.vars)) {
    root.style.setProperty(k, v);
    applied.add(k);
  }
  root.dataset.theme = t.id;
  const bg = t.vars['--bg'] ?? '#0e0e10';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
}
