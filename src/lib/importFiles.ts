import { useEditor } from '../store/editor';
import type { MediaItem } from '../types';
import { importFile, loadMoreThumbnails, loadThumbnails, loadWaveform } from './media';

/**
 * Imports files into the media bin (sorted by name, which for camera clips is the recording order).
 * Optionally adds all of them to the timeline, one after another.
 *
 * Only what's needed to edit is read first (duration, size, audio: the file's header), for all the files at once,
 * so the clips are on the timeline almost immediately. Filmstrips and waveforms fill in afterwards.
 */
export async function importFiles(files: File[], addTo?: { trackId?: string; start?: number }, keepOrder = false) {
  // picked in Leo's gallery: the order you tapped them; otherwise by name (camera clips → recording order)
  const sorted = keepOrder ? [...files] : [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const status = useEditor.getState().setStatus;
  status(sorted.length > 1 ? `Importando ${sorted.length} archivos…` : `Importando ${sorted[0]?.name ?? ''}…`);
  const results = await Promise.all(
    sorted.map((file) =>
      importFile(file).then(
        (item) => item,
        (e: unknown) => {
          status(e instanceof Error ? e.message : 'Error al importar');
          return null;
        },
      ),
    ),
  );
  const items = results.filter((x): x is MediaItem => !!x);
  for (const item of items) useEditor.getState().addMedia(item);
  const ids = items.map((i) => i.id);
  if (addTo && ids.length) useEditor.getState().addMediaClips(ids, addTo);
  if (items.length === results.length) status(ids.length > 1 ? `${ids.length} archivos importados` : null);
  void fillIn(items);
  return ids;
}

/** Filmstrips and waveforms, one file at a time, without blocking anything. */
async function fillIn(items: MediaItem[]) {
  const set = (id: string, patch: Partial<MediaItem>) => useEditor.getState().media.some((m) => m.id === id) && useEditor.getState().updateMedia(id, patch);
  for (const item of items) {
    if (item.kind !== 'video') continue;
    const thumbnails = await loadThumbnails(item);
    if (thumbnails?.length) set(item.id, { thumbnails });
  }
  for (const item of items) {
    const waveform = await loadWaveform(item);
    if (waveform) set(item.id, { waveform });
  }
  for (const item of items) {
    const thumbnails = await loadMoreThumbnails(item);
    if (thumbnails?.length) set(item.id, { thumbnails });
  }
}
