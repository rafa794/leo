import { create } from 'zustand';
import type { TextClip, TextStyle } from '../types';

/**
 * "Tuyos": what you starred (effects, templates, bubbles, animations) and your own saved looks ("Guardar como
 * predefinido"). Kept on this device (localStorage), like the app settings.
 */

export interface TextPreset {
  id: string;
  name: string;
  style: Partial<TextStyle>;
  anim?: TextClip['anim'];
}

interface State {
  /** 'effect:neon', 'template:Viral', 'bubble:speech', 'anim:in:pop' */
  favs: string[];
  presets: TextPreset[];
}

const KEY = 'orion.textFavs';
function load(): State {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '');
    return { favs: Array.isArray(v?.favs) ? v.favs : [], presets: Array.isArray(v?.presets) ? v.presets : [] };
  } catch {
    return { favs: [], presets: [] };
  }
}

export const useTextFavs = create<State>(() => load());
useTextFavs.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ favs: s.favs, presets: s.presets }));
  } catch {
    /* this session only */
  }
});

export const isFav = (id: string) => useTextFavs.getState().favs.includes(id);
export const toggleFav = (id: string) => useTextFavs.setState((s) => ({ favs: s.favs.includes(id) ? s.favs.filter((f) => f !== id) : [...s.favs, id] }));

/** The look of a text, without where it is (position belongs to each text). */
export function savePreset(name: string, clip: TextClip) {
  const { x: _x, y: _y, ...style } = clip.style;
  const p: TextPreset = { id: `p${Date.now().toString(36)}`, name: name.trim() || 'Mi estilo', style, anim: clip.anim };
  useTextFavs.setState((s) => ({ presets: [p, ...s.presets] }));
  return p;
}
export const deletePreset = (id: string) => useTextFavs.setState((s) => ({ presets: s.presets.filter((p) => p.id !== id) }));
