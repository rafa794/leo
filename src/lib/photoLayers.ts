import { MAIN_TRACK, useEditor } from '../store/editor';

/** Locked layers can't be picked on the viewer; the base photo can be picked but never dragged. */
export function fixedOnViewer(): { locked: Set<string>; still: Set<string> } {
  const s = useEditor.getState();
  const locked = new Set<string>();
  const still = new Set<string>();
  if (s.settings.mode !== 'photo') return { locked, still };
  const lockedTracks = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
  for (const c of s.clips) {
    if (lockedTracks.has(c.trackId)) locked.add(c.id);
    if (c.trackId === MAIN_TRACK) still.add(c.id);
  }
  return { locked, still };
}

