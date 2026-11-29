import { Check, Diamond, Trash2 } from 'lucide-react';
import type { MenuItem } from './ContextMenu';
import { EASES, easeAt, hasKeyBefore, timelineTime } from '../lib/keyframes';
import { player } from '../lib/player';
import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';

/**
 * The menu of a keyframe diamond (right click on computers, tap on phones): its curve — how the movement
 * from the previous keyframe ARRIVES at this one, speeding up / slowing down (CapCut's presets) — go there, delete.
 */
export function keyMenuItems(clip: MediaClip, s: number): MenuItem[] {
  const cur = easeAt(clip, s);
  const first = !hasKeyBefore(clip, s); // nothing arrives at the first diamond
  return [
    { header: first ? 'Curva (añade otro fotograma clave antes)' : 'Curva desde el fotograma clave anterior' },
    ...EASES.map(
      (e): MenuItem => ({
        label: e.label,
        icon: cur === e.id ? <Check size={14} /> : <span style={{ width: 14, display: 'inline-block' }} />,
        disabled: first,
        onClick: () => useEditor.getState().setKeyEase(clip.id, s, e.id),
      }),
    ),
    { separator: true },
    { label: 'Ir a este fotograma clave', icon: <Diamond size={14} />, onClick: () => player.seek(timelineTime(clip, s) + 1e-4) },
    { label: 'Eliminar fotograma clave', icon: <Trash2 size={14} />, danger: true, onClick: () => useEditor.getState().deleteKeysAt(clip.id, s) },
  ];
}
