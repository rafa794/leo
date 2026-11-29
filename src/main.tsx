import { createRoot } from 'react-dom/client';
import App from './App';
import LanguagePicker from './components/LanguagePicker';
import { initI18n } from './i18n';
import { removeOldProxies } from './lib/proxy';
import { initScrubCache } from './lib/scrubCache';
import { registerFonts } from './lib/fonts';
import { applyTheme } from './lib/themes';
import { usePrefs } from './store/prefs';
import './styles.css';

// Running as the Mac app (Electron): room for the window buttons, draggable title bar
if (navigator.userAgent.includes('Electron')) document.documentElement.classList.add('is-app', /Mac/.test(navigator.platform) ? 'is-mac' : 'is-other');

initI18n();
// the fonts that ship with the app (texts and the interface): registered now, each file loads when it's used
registerFonts();
// the colours picked in Configuración → General → Tema, before anything is drawn
applyTheme(usePrefs.getState().theme);
usePrefs.subscribe((p, prev) => p.theme !== prev.theme && applyTheme(p.theme));
setTimeout(() => void removeOldProxies(), 5000);
// small pictures of each video for smooth fast scrubbing, made in the background (see lib/scrubCache.ts)
setTimeout(initScrubCache, 3000);
// which version is running (handy when checking a deploy or a bug report)
document.documentElement.dataset.version = import.meta.env.VITE_APP_VERSION ?? '';
// a model left over from a feature that was tried and removed (smooth slow motion): free the space
void globalThis.caches?.delete('orion-models-v1').catch(() => {});
createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <LanguagePicker />
  </>,
);

// Dev-only helpers for debugging from the browser console
if (import.meta.env.DEV) {
  Promise.all([import('./store/editor'), import('./lib/importFiles'), import('./lib/player')]).then(([s, i, p]) => {
    Object.assign(window, { __orion: { store: s.useEditor, importFiles: i.importFiles, player: p.player } });
  });
}
