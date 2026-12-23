import '@fontsource-variable/manrope'; // the app's letter (Rafa, 23 dic 2026), bundled so it works offline
import '@fontsource-variable/bricolage-grotesque'; // Leo's name on the home screen
import { createRoot } from 'react-dom/client';
import { playLeoIntro } from './lib/leoIntro';
import { applyAppFont } from './lib/appFont';
import App from './App';
import LanguagePicker from './components/LanguagePicker';
import { initI18n } from './i18n';
import { removeOldProxies } from './lib/proxy';
import { initScrubCache } from './lib/scrubCache';
import { installWheelScroll } from './lib/wheelScroll';
import { installLoupe } from './lib/loupe';
import { registerFonts } from './lib/fonts';
import { registerHandFonts } from './lib/handFont';
import HandFontHost from './components/HandFontEditor';
import { applyTheme } from './lib/themes';
import { usePrefs } from './store/prefs';
import { installNativeAi } from './lib/nativeAi';
import './styles.css';

installNativeAi();

// Running as the Mac app (Electron): room for the window buttons, draggable title bar
if (navigator.userAgent.includes('Electron')) document.documentElement.classList.add('is-app', /Mac/.test(navigator.platform) ? 'is-mac' : 'is-other');

initI18n();
// the fonts that ship with the app (texts and the interface): registered now, each file loads when it's used
registerFonts();
void registerHandFonts();
// the colours picked in Configuración → General → Tema, before anything is drawn
applyTheme(usePrefs.getState().theme);
installLoupe(); // painting with a finger: a magnified view of what it covers
usePrefs.subscribe((p, prev) => p.theme !== prev.theme && applyTheme(p.theme));
setTimeout(() => void removeOldProxies(), 5000);
installWheelScroll();
// small pictures of each video for smooth fast scrubbing, made in the background (see lib/scrubCache.ts)
setTimeout(initScrubCache, 3000);
// which version is running (handy when checking a deploy or a bug report)
document.documentElement.dataset.version = import.meta.env.VITE_APP_VERSION ?? '';
// a model left over from a feature that was tried and removed (smooth slow motion): free the space
void globalThis.caches?.delete('orion-models-v1').catch(() => {});
applyAppFont();
playLeoIntro();
void import("./components/Preview").then((m) => m.installTapBuzz()); // tiny tick on every button touched (Vibrar)
createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <LanguagePicker />
    <HandFontHost />
  </>,
);

// Helpers for debugging from the browser console (dev server, or a local build: `vite preview` on localhost)
// Leo itself never zooms like a web page (trackpad pinch, Ctrl + wheel; fingers: the viewport tag and html's touch-action).
// The viewer, the timeline and the photo tools have their own zoom, with their own listeners
window.addEventListener('wheel', (e) => e.ctrlKey && e.preventDefault(), { passive: false });

if (import.meta.env.DEV || (location.hostname === 'localhost' && location.port !== '') || (window as unknown as { orionApp?: { e2e?: boolean } }).orionApp?.e2e || localStorage.getItem('orion.debug') === '1') { // (the Android app is https://localhost with no port: not there)
  Promise.all([import('./store/editor'), import('./lib/importFiles'), import('./lib/player'), import('./lib/objectRemoval'), import('./lib/photoMode'), import('./components/HomeScreen'), import('./lib/smoothSlow'), import('./lib/aiUpscale'), import('./lib/busy'), import('./lib/exporter')]).then(
    ([s, i, p, o, ph, h, sm, up, bz, ex]) => {
      Object.assign(window, {
        __orion: { store: s.useEditor, importFiles: i.importFiles, player: p.player, eraseOnCanvas: o.eraseOnCanvas, newPhotoProject: ph.newPhotoProject, home: h.useHome, smooth: sm.smoothSlowMotion, upscale: up.upscalePhotoClip, busy: bz, exportVideo: ex.exportVideo },
      });
    },
  );
  import('./lib/exporter').then((x) => Object.assign(window, { __orionExport: x })); // (tests: native vs web export)
  import('./lib/faceRetouch').then((x) => Object.assign(window, { __orionFaces: x.detectFaces })); // (tests: native vs web MediaPipe)
  void Promise.all([import('./lib/faceRetouch'), import('./lib/nativePhotoSave'), import('./lib/makeup')]).then(([r, n, m]) => Object.assign(window, { __orionPhoto: { r, n, m } })); // (tests: native vs web save)
  import('./lib/relight').then((x) => Object.assign(window, { __orionRelight: x })); // (tests: native vs web face track)
  import('./lib/makeupBench').then((x) => Object.assign(window, { __orionMakeupBench: x.makeupBench })); // (tests: native vs web makeup pass)
  import('./lib/nativeRetouch').then((x) => Object.assign(window, { __orionNativeRetouch: x.nativeRetouchStats, __orionRetouchCompare: x.compareNativeFrame })); // (tests: native retouch picture)
  import('./lib/objectRemoval').then((x) => Object.assign(window, { __orionErase: x })); // (tests: native vs web «Borrar en vídeo»)
  import('./lib/cameraFollow').then((x) => Object.assign(window, { __orionFollow: x })); // (tests: native vs web detectors)
  void Promise.all([import('./lib/stabilize'), import('./lib/tracker'), import('./lib/nativeCv')]).then(([stab, track, cv]) => Object.assign(window, { __orionCv: { stab, track, cv } })); // (tests: native vs web OpenCV)
}
