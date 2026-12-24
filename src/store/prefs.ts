import { create } from 'zustand';

/**
 * The app's own settings ("Configuración"), the same on the Mac / PC app, the web and phones.
 * Kept in this device only (localStorage), never sent anywhere. Project settings (format, fps…) live in the project.
 */
export interface Prefs {
  /** ⇧ + ← / → jumps this many frames */
  jumpFrames: number;
  /** how long a photo lasts when it's added */
  imageSeconds: number;
  /** hear the sound while dragging the playhead */
  scrubAudio: boolean;
  /** time display: automatic (frames on computers, not on phones), mm:ss, or mm:ss:frame */
  timecode: 'auto' | 'seconds' | 'frames';
  /** frame rate the export dialog starts with: 0 = like your videos */
  exportFps: number;
  /** a short sound (and a buzz on phones) when an export finishes */
  exportSound: boolean;
  /** magnets on the timeline (playhead, clip edges) */
  magnet: boolean;
  /** phone: separated audio moves / gets deleted with its video (off = free, like CapCut's default) */
  audioLink: boolean;
  /** phone: texts, stickers, effects and overlays move / get deleted with the main-track clip under them */
  attachToMain: boolean;
  /** a tiny vibration when something snaps (phones) */
  vibrate: boolean;
  /** the gift bows on tools other editors charge for */
  giftBows: boolean;
  /** long waits (> ~8 s): Leo the dog runs at the bottom of the loader, tap to make him jump (its ✕ turns this off) */
  leoGame: boolean;
  /** let the export use the graphics chip's video encoder (faster); off = software only */
  hwEncode: boolean;
  /** preview sharpness: high = one pixel per screen pixel; medium / low draw fewer pixels (smoother on modest phones) */
  previewQuality: 'auto' | 'high' | 'medium' | 'low';
  /** colours of the app (lib/themes.ts) */
  theme: string;
  /** Android: play / scrub the viewer with the native engine (lib/nativePreview.ts); falls back to the web one */
  nativePreview: boolean;
  /** "Nitidez al ampliar": pictures shown bigger than their own pixels are enlarged with FSR 1 (lib/upscale.ts) */
  sharpZoom: boolean;
  /** order of the media bin (lib/mediaSort.ts) */
  mediaSort: 'import' | 'name' | 'recorded' | 'modified' | 'duration' | 'size' | 'kind';
  mediaSortDesc: boolean;
  /** «Quitar silencios» fine settings (the phone only shows Suave / Normal / Agresivo on top of these) */
  silenceSensitivity: number;
  silenceMinPause: number;
  silencePad: number;
}

export const DEFAULT_PREFS: Prefs = {
  jumpFrames: 10,
  imageSeconds: 5,
  scrubAudio: false,
  timecode: 'auto',
  exportFps: 0,
  exportSound: true,
  magnet: true,
  audioLink: false,
  attachToMain: true,
  vibrate: true,
  giftBows: true,
  leoGame: true,
  hwEncode: true,
  previewQuality: 'auto',
  theme: 'dark',
  sharpZoom: true,
  nativePreview: true,
  mediaSort: 'import',
  mediaSortDesc: false,
  silenceSensitivity: 0.5,
  silenceMinPause: 0.5,
  silencePad: 0.12,
};

const KEY = 'orion.prefs';

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>;
    return { ...DEFAULT_PREFS, ...raw };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const usePrefs = create<Prefs>(() => load());

export function setPrefs(patch: Partial<Prefs>) {
  usePrefs.setState(patch);
  try {
    localStorage.setItem(KEY, JSON.stringify(usePrefs.getState()));
  } catch {
    /* kept for this session only */
  }
}

export function resetPrefs() {
  usePrefs.setState({ ...DEFAULT_PREFS });
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing saved */
  }
}

export const prefs = () => usePrefs.getState();
