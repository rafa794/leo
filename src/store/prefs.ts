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
  /** a tiny vibration when something snaps (phones) */
  vibrate: boolean;
  /** let the export use the graphics chip's video encoder (faster); off = software only */
  hwEncode: boolean;
  /** preview sharpness: high = one pixel per screen pixel; medium / low draw fewer pixels (smoother on modest phones) */
  previewQuality: 'auto' | 'high' | 'medium' | 'low';
  /** colours of the app (lib/themes.ts) */
  theme: string;
  /** "Nitidez al ampliar": pictures shown bigger than their own pixels are enlarged with FSR 1 (lib/upscale.ts) */
  sharpZoom: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  jumpFrames: 10,
  imageSeconds: 5,
  scrubAudio: false,
  timecode: 'auto',
  exportFps: 0,
  exportSound: true,
  magnet: true,
  vibrate: true,
  hwEncode: true,
  previewQuality: 'auto',
  theme: 'dark',
  sharpZoom: true,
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
