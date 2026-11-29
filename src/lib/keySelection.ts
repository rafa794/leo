import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { KF_EPS } from './keyframes';
import { isMediaClip } from '../types';

/**
 * The keyframe diamond picked in the computer timeline (click on it). While one is picked, ⌫ / Supr deletes that
 * keyframe instead of the clip. It's forgotten when the clip selection changes or you click elsewhere in the timeline.
 */
export const useKeySel = create<{ sel: { clipId: string; t: number } | null }>(() => ({ sel: null }));

export const pickKey = (clipId: string, t: number) => useKeySel.setState({ sel: { clipId, t } });
export const dropKey = () => useKeySel.getState().sel && useKeySel.setState({ sel: null });

/** The picked keyframe, if it still exists on a selected clip. */
export function pickedKey(): { clipId: string; t: number } | null {
  const sel = useKeySel.getState().sel;
  if (!sel) return null;
  const s = useEditor.getState();
  const c = s.clips.find((x) => x.id === sel.clipId);
  const there = !!c && isMediaClip(c) && s.selectedIds.includes(c.id) && Object.values(c.keyframes ?? {}).some((ks) => ks?.some((k) => Math.abs(k.t - sel.t) < KF_EPS));
  if (!there) dropKey();
  return there ? sel : null;
}

// another clip selected (or none): the picked diamond is forgotten
useEditor.subscribe((s, p) => {
  const sel = useKeySel.getState().sel;
  if (sel && s.selectedIds !== p.selectedIds && !(s.selectedIds.length === 1 && s.selectedIds[0] === sel.clipId)) dropKey();
});
