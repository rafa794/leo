import { MAIN_TRACK, useEditor } from '../store/editor';
import { useLayout, type LeftTab } from '../store/layout';
import { newProject } from './project';
import { importFiles } from './importFiles';
import { newPhotoProject } from './photoMode';
import { player } from './player';

/**
 * Start-screen shortcuts (like the tool row outside CapCut's editors): each picks a file and lands straight in the
 * right tool of the editor — nothing new underneath, only quicker ways in. Montaje / Portada open their own dialogs.
 */
export type ShortcutId = 'autoedit' | 'cover' | 'captions' | 'retouch' | 'enhance' | 'cutout';
export const SHORTCUTS: { id: ShortcutId; label: string; accept: string; multiple?: boolean }[] = [
  { id: 'autoedit', label: 'Montaje automático', accept: 'video/*,image/*', multiple: true },
  { id: 'cover', label: 'Portada', accept: 'video/*,image/*' },
  { id: 'captions', label: 'Subtítulos', accept: 'video/*' },
  { id: 'retouch', label: 'Retrato', accept: 'image/*' },
  { id: 'enhance', label: 'Mejorar', accept: 'image/*' },
  { id: 'cutout', label: 'Quitar fondo', accept: 'image/*' },
];
export const shortcutWantsPhotos = (id: ShortcutId) => SHORTCUTS.find((s) => s.id === id)?.accept === 'image/*';

const baseClipId = () => useEditor.getState().clips.find((c) => c.trackId === MAIN_TRACK)?.id;

/**
 * Runs a shortcut with the picked files. `opened` runs once an editor is open (to hide the start screen); the answer
 * says which left panel to show (phones open it as a sheet, computers as the left panel).
 */
export async function runShortcut(id: ShortcutId, files: File[], opened: () => void): Promise<{ panel?: LeftTab } | void> {
  if (!files.length) return;
  if (id === 'autoedit') {
    const { openAutoEdit } = await import('../components/AutoEditDialog');
    return openAutoEdit(files, opened);
  }
  if (id === 'cover') {
    const { openCover } = await import('../components/CoverDialog');
    return openCover(files[0], opened);
  }
  if (id === 'captions') {
    player.pause();
    await newProject();
    await importFiles(files.slice(0, 1), { trackId: MAIN_TRACK, start: 0 });
    useEditor.getState().select([]);
    useLayout.getState().set({ leftTab: 'captions', leftOpen: true });
    opened();
    return { panel: 'captions' };
  }
  // photo tools: a photo project with the picture, then the tool open on it
  await newPhotoProject(files[0]);
  opened();
  const clip = baseClipId();
  if (!clip) return;
  if (id === 'retouch') (await import('../components/RetouchDialog')).openRetouch(clip, 'auto');
  else if (id === 'cutout') (await import('../components/CutoutDialog')).openCutout(clip);
  else if (id === 'enhance') {
    const { autoFix } = await import('../components/photo/photoMenu');
    await autoFix(clip);
    const { quickEnhanceClip } = await import('./aiUpscale');
    await quickEnhanceClip(clip);
  }
}

/** Computers: a file picker for the shortcut, then runs it. */
export function pickForShortcut(id: ShortcutId, opened: () => void) {
  const sc = SHORTCUTS.find((s) => s.id === id)!;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = sc.accept;
  input.multiple = !!sc.multiple;
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    void runShortcut(id, files, opened).catch((e) => useEditor.getState().setStatus(e instanceof Error ? e.message : String(e)));
  };
  input.click();
}
