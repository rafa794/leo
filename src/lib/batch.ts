import { create } from 'zustand';
import { MAIN_TRACK, useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { importFile } from './media';
import { exportImage } from './exporter';
import { saveFile } from './platform';
import { newPhotoProject } from './photoMode';

/**
 * "Editar en lote" (like photo apps): pick several photos, edit the FIRST one (adjustments, filter, effect…), then
 * save them all with that same look. Each photo keeps its own size; nothing is uploaded.
 */
export const useBatch = create<{ files: File[]; running: boolean; done: number }>(() => ({ files: [], running: false, done: 0 }));

/** Asks for the photos and opens the first one in the photo editor, with the "apply to all" bar. */
export function startBatch(onOpened?: () => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = async () => {
    const files = Array.from(input.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    await newPhotoProject(files[0], { name: `Lote de ${files.length} fotos` });
    useBatch.setState({ files, running: false, done: 0 });
    onOpened?.();
  };
  input.click();
}

/** Saves every photo of the batch with the look of the photo being edited. */
export async function applyBatch() {
  const { files } = useBatch.getState();
  const st = useEditor.getState();
  const base = st.clips.find((c) => c.trackId === MAIN_TRACK) as MediaClip | undefined;
  if (!files.length || !base) return;
  useBatch.setState({ running: true, done: 0 });
  let saved = 0;
  try {
    for (const f of files) {
      const m = await importFile(f);
      if (m.kind !== 'image') continue;
      // the base photo's look on this photo, at its own size (no crop / position: every photo is whole)
      const clip: MediaClip = { ...base, id: `batch-${saved}`, mediaId: m.id, crop: undefined, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: undefined };
      const png = /\.png$/i.test(f.name);
      const blob = await exportImage(
        { clips: [clip], tracks: st.tracks, media: [m], settings: { ...st.settings, width: m.width, height: m.height, bgStyle: 'color' } },
        { width: m.width, height: m.height, time: base.start, format: png ? 'png' : 'jpeg' },
      );
      await saveFile(blob, `${f.name.replace(/\.[^.]+$/, '')} (editada).${png ? 'png' : 'jpg'}`);
      URL.revokeObjectURL(m.url);
      saved++;
      useBatch.setState({ done: saved });
    }
    useEditor.getState().setStatus(`${saved} fotos guardadas con el mismo estilo`);
    useBatch.setState({ files: [], running: false });
  } catch (e) {
    useBatch.setState({ running: false });
    useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudieron guardar las fotos');
  }
}
