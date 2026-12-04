import { useEditor } from '../store/editor';

/** Locked layers can't be picked on the viewer (the base photo is dragged / resized like the others). */
export function fixedOnViewer(): { locked: Set<string>; still: Set<string> } {
  const s = useEditor.getState();
  const locked = new Set<string>();
  const still = new Set<string>();
  if (s.settings.mode !== 'photo') return { locked, still };
  const lockedTracks = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
  for (const c of s.clips) {
    if (lockedTracks.has(c.trackId)) locked.add(c.id);
    // the base picture moves / resizes / turns on the viewer like any layer (0.1.11): drag it, pull a corner — the
    // background (Fondo del lienzo) shows around it. `still` stays for pictures that must not move (none today).
  }
  return { locked, still };
}

