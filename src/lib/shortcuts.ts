import { openSettings } from '../components/SettingsDialog';
import { prefs, setPrefs } from '../store/prefs';
import { actionFor } from './keymap';
import { capturing } from '../components/ShortcutsEditor';
import { useEffect } from 'react';
import { projectDuration, useEditor } from '../store/editor';
import { player } from './player';
import { useLayout } from '../store/layout';
import { transformKeys } from './keyframes';
import { openPasteAttributes } from '../components/PasteAttributes';
import { dropKey, pickedKey } from './keySelection';

/** Keyboard shortcuts: the keys come from Configuración → Atajos (lib/keymap.ts). */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      if (el instanceof HTMLElement && el.closest('input, textarea, select, [contenteditable]')) return;
      if (capturing()) return; // Configuración → Atajos is waiting for a key
      const s = useEditor.getState();
      const fps = s.settings.fps;
      const action = actionFor(e);
      // Esc also closes the full view / leaves a clip combinado, whatever it is bound to
      if (!action && e.key === 'Escape' && useLayout.getState().cinema) return useLayout.getState().set({ cinema: false });
      if (!action) return;
      const seek = (t: number) => player.seek(Math.max(0, t));
      const pick = () => {
        e.preventDefault();
      };
      switch (action) {
        case 'playPause':
          pick();
          player.toggle();
          break;
        case 'split':
          pick();
          s.splitAtPlayhead();
          break;
        case 'trimLeft':
        case 'trimRight': {
          pick();
          const to = s.trimAtPlayhead(action === 'trimLeft' ? 'left' : 'right');
          if (to !== null) seek(to);
          break;
        }
        case 'delete': {
          pick();
          // a picked keyframe diamond: delete that keyframe, not the clip
          const key = s.focusArea === 'timeline' ? pickedKey() : null;
          if (key) {
            s.deleteKeysAt(key.clipId, key.t);
            dropKey();
          } else if (s.focusArea === 'timeline') s.deleteSelected();
          break;
        }
        case 'settings':
          pick();
          openSettings();
          break;
        case 'undo':
          pick();
          s.undo();
          break;
        case 'redo':
          pick();
          s.redo();
          break;
        case 'copyAttrs':
          pick();
          if (s.selectedIds.length === 1) s.copyAttributes(s.selectedIds[0]);
          break;
        case 'pasteAttrs':
          pick();
          if (s.selectedIds.length) openPasteAttributes(s.selectedIds);
          break;
        case 'copy':
          pick();
          // in the media bin: copy the files (⌘V inserts them at the playhead)
          if (s.focusArea === 'media' && s.mediaSelection.length) s.copyMedia(s.media.filter((m) => s.mediaSelection.includes(m.id)).map((m) => m.id));
          else s.copySelected();
          break;
        case 'cut':
          pick();
          s.copySelected();
          s.deleteSelected();
          break;
        case 'paste':
          pick();
          s.paste();
          break;
        case 'duplicate':
          pick();
          s.duplicateSelected();
          break;
        case 'selectAll':
          pick();
          if (s.focusArea === 'media') s.setMediaSelection(s.media.map((m) => m.id));
          else s.select(s.clips.map((c) => c.id));
          break;
        case 'selectLeft':
        case 'selectRight':
          pick();
          s.selectFromPlayhead(action === 'selectLeft' ? 'left' : 'right');
          break;
        case 'deselect':
          if (useLayout.getState().cinema) {
            useLayout.getState().set({ cinema: false });
            break;
          }
          // Esc with nothing selected leaves the clip combinado
          if (!s.selectedIds.length && s.compoundStack.length) s.exitCompound();
          s.select([]);
          s.setMediaSelection([]);
          break;
        case 'link':
          pick();
          s.linkSelected();
          break;
        case 'unlink':
          pick();
          s.unlinkSelected();
          break;
        case 'syncAudio':
          pick();
          void import('./audioSync').then((m) => m.syncSelectedAudio());
          break;
        case 'prevFrame':
        case 'nextFrame':
        case 'jumpBack':
        case 'jumpForward': {
          pick();
          const step = (action === 'jumpBack' || action === 'jumpForward' ? Math.max(1, prefs().jumpFrames) : 1) / fps; // the jump set in Configuración
          seek(s.time + (action === 'prevFrame' || action === 'jumpBack' ? -step : step));
          break;
        }
        case 'prevEdit':
        case 'nextEdit': {
          pick();
          const cuts = [...new Set([0, ...s.clips.flatMap((c) => [c.start, c.start + c.duration])])].sort((a, b) => a - b);
          const eps = 0.5 / fps;
          const t = action === 'prevEdit' ? [...cuts].reverse().find((c) => c < s.time - eps) : cuts.find((c) => c > s.time + eps);
          if (t !== undefined) seek(t);
          break;
        }
        case 'goStart':
          pick();
          seek(0);
          break;
        case 'goEnd':
          pick();
          seek(projectDuration(s.clips));
          break;
        case 'zoomIn':
          pick();
          s.setZoom(s.zoom * 1.25);
          break;
        case 'zoomOut':
          pick();
          s.setZoom(s.zoom / 1.25);
          break;
        case 'zoomFit':
          pick();
          window.dispatchEvent(new Event('orion:zoom-fit'));
          break;
        case 'snap': {
          pick();
          const on = !prefs().magnet;
          setPrefs({ magnet: on });
          s.setStatus(on ? 'Imán activado' : 'Imán desactivado');
          break;
        }
        case 'compound':
          pick();
          s.createCompound();
          break;
        case 'ungroup':
          pick();
          s.selectedIds.forEach((id) => s.ungroupCompound(id));
          break;
        case 'mute':
          pick();
          s.toggleMute(s.selectedIds);
          break;
        case 'keyframe':
          pick();
          if (s.selectedIds.length === 1) {
            const c = s.clips.find((x) => x.id === s.selectedIds[0]);
            if (c) s.toggleKeys(c.id, transformKeys(c));
          } else s.setStatus('Selecciona un clip para ponerle un fotograma clave');
          break;
        case 'fullView':
          pick();
          useLayout.getState().set({ cinema: !useLayout.getState().cinema });
          break;
        case 'frameToPhoto':
          pick();
          if (s.settings.mode !== 'photo') void import('./photoMode').then((m) => m.frameToPhoto());
          break;
        case 'save':
          pick();
          void import('./project').then((m) => m.saveNow()).then(() => useEditor.getState().setStatus('Proyecto guardado'));
          break;
        case 'export':
          pick();
          if (s.settings.mode !== 'photo') s.requestExport({});
          break;
        case 'import':
          pick();
          document.querySelector<HTMLInputElement>('input[type=file][accept^="video/*"]')?.click();
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
