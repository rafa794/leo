/**
 * Order of the media bin (Multimedia panel): by import, name, recording date, file date, length, size or kind,
 * ascending or descending (pref `mediaSort`). Browsers don't expose a file's creation date, so «Fecha de grabación»
 * reads the date the camera / phone wrote inside the video or audio (mediabunny metadata tags), once per file,
 * falling back to the file's modification date (photos, files without that tag).
 */
import { useEffect, useState } from 'react';
import type { MediaItem } from '../types';
import { openInput } from './media';

export type MediaSortKey = 'import' | 'name' | 'recorded' | 'modified' | 'duration' | 'size' | 'kind';
export const MEDIA_SORTS: [MediaSortKey, string][] = [
  ['import', 'Orden de importación'],
  ['name', 'Nombre'],
  ['recorded', 'Fecha de grabación'],
  ['modified', 'Fecha de modificación'],
  ['duration', 'Duración'],
  ['size', 'Tamaño'],
  ['kind', 'Tipo'],
];

const recorded = new Map<File, number>();
const pending = new Set<File>();

async function readRecorded(m: MediaItem): Promise<void> {
  const f = m.file;
  if (recorded.has(f) || pending.has(f)) return;
  pending.add(f);
  let t = f.lastModified;
  if (m.kind !== 'image' && !m.missing && f.size) {
    try {
      const d = (await openInput(f).getMetadataTags()).date;
      if (d && !isNaN(d.getTime()) && d.getFullYear() > 1971) t = d.getTime();
    } catch {
      /* no tags: the file date */
    }
  }
  recorded.set(f, t);
  pending.delete(f);
}

const KIND_ORDER = { video: 0, image: 1, audio: 2 } as const;
const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

/** The media in the chosen order (recording dates are read in the background and re-sort when ready). */
export function useSortedMedia(media: MediaItem[], key: MediaSortKey, desc: boolean): MediaItem[] {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (key !== 'recorded') return;
    const todo = media.filter((m) => !recorded.has(m.file));
    if (!todo.length) return;
    let alive = true;
    void Promise.all(todo.map(readRecorded)).then(() => alive && setTick((n) => n + 1));
    return () => {
      alive = false;
    };
  }, [media, key]);
  void tick;
  if (key === 'import') return desc ? [...media].reverse() : media;
  const val = (m: MediaItem): number | string => {
    switch (key) {
      case 'name': return m.name;
      case 'recorded': return recorded.get(m.file) ?? m.file.lastModified;
      case 'modified': return m.file.lastModified;
      case 'duration': return m.kind === 'image' ? 0 : m.duration;
      case 'size': return m.file.size || m.size || 0;
      case 'kind': return KIND_ORDER[m.kind];
    }
  };
  const list = [...media].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    const c = typeof x === 'string' ? collator.compare(x, y as string) : x - (y as number);
    return c || collator.compare(a.name, b.name);
  });
  return desc ? list.reverse() : list;
}

/** Sort value of each media for this key (recording dates read first). For ordering timeline clips. */
export async function mediaSortValues(media: MediaItem[], key: MediaSortKey): Promise<Map<string, number | string>> {
  if (key === 'recorded') await Promise.all(media.map(readRecorded));
  const out = new Map<string, number | string>();
  media.forEach((m, i) => {
    const v =
      key === 'import' ? i
      : key === 'name' ? m.name
      : key === 'recorded' ? recorded.get(m.file) ?? m.file.lastModified
      : key === 'modified' ? m.file.lastModified
      : key === 'duration' ? (m.kind === 'image' ? 0 : m.duration)
      : key === 'size' ? m.file.size || m.size || 0
      : KIND_ORDER[m.kind];
    out.set(m.id, v);
  });
  return out;
}

export const compareSortValues = (x: number | string | undefined, y: number | string | undefined) =>
  typeof x === 'string' || typeof y === 'string' ? collator.compare(String(x ?? ''), String(y ?? '')) : (x ?? 0) - (y ?? 0);

/**
 * Re-orders the main track's clips (only `ids` among their own places when given) by their media. Texts / clips
 * without media keep their place. Undo: one step.
 */
export async function sortMainClips(key: MediaSortKey | 'reverse', desc: boolean, ids?: string[]) {
  const { useEditor, MAIN_TRACK } = await import('../store/editor');
  const st = useEditor.getState();
  const main = st.clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => a.start - b.start);
  const pick = main.filter((c) => (!ids || ids.length < 2 || ids.includes(c.id)) && 'mediaId' in c);
  if (pick.length < 2) return st.setStatus('Selecciona dos o más clips de la pista principal (o ninguno para ordenarlos todos)');
  let sorted: typeof pick;
  if (key === 'reverse') sorted = [...pick].reverse();
  else {
    const vals = await mediaSortValues(st.media, key);
    const v = (c: (typeof pick)[number]) => vals.get((c as { mediaId: string }).mediaId);
    sorted = [...pick].sort((a, b) => compareSortValues(v(a), v(b)) || a.start - b.start);
    if (desc) sorted.reverse();
  }
  // the picked clips go into the picked places, in the new order
  let k = 0;
  const order = main.map((c) => (pick.includes(c) ? sorted[k++] : c));
  useEditor.getState().setMainOrder(order.map((c) => c.id));
  useEditor.getState().setStatus(`${pick.length} clips ordenados`);
}
