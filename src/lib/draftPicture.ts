import type { MediaItem } from '../types';
import { beginTask, endTask } from './busy';
import { newCanvas } from './canvas';

/**
 * A photo tool closes with its result on screen at once: the new picture is media of the project straight away, shown from
 * a screen-size copy (its stand-in), while its full-size file is still being made; then the file takes its place in the
 * same media item, so undo / redo never notice. Until then its url is `pending:<id>` and whoever needs the real pixels
 * waits: `settled` / `settledUrl` (tools opening it, exports) and `picturesSettled` (saving the project: a small copy is
 * never stored as if it were the photo).
 */
const jobs = new Map<string, Promise<void>>();
const standIns = new Map<string, ImageBitmap>();
const made = new Set<string>();
/** Was this picture made by a tool just now (not in an earlier session)? */
export const madeNow = (mediaId: string) => made.has(mediaId);
const PENDING = 'pending:';
const store = async () => (await import('../store/editor')).useEditor;

export const isPending = (url: string | undefined) => !!url && url.startsWith(PENDING);
/** What to draw for a picture whose file isn't there yet (or isn't decoded yet). */
export const standInOf = (mediaId: string) => standIns.get(mediaId);
export function dropStandIn(mediaId: string) {
  standIns.get(mediaId)?.close();
  standIns.delete(mediaId);
}

/** Every full-size picture on its way is there (undefined: none is). */
export const picturesSettled = (): Promise<unknown> | undefined => (jobs.size ? Promise.all(jobs.values()).then(() => picturesSettled()) : undefined);

/** The same media with its real file. */
export async function settled(m: MediaItem): Promise<MediaItem> {
  if (!isPending(m.url)) return m;
  await jobs.get(m.id);
  const now = (await store()).getState().media.find((x) => x.id === m.id);
  if (!now || isPending(now.url)) throw new Error('No se pudo guardar la foto');
  return now;
}
export async function settledUrl(url: string): Promise<string> {
  if (!isPending(url)) return url;
  const id = url.slice(PENDING.length);
  await jobs.get(id);
  const now = (await store()).getState().media.find((x) => x.id === id)?.url;
  if (!now || isPending(now)) throw new Error('No se pudo guardar la foto');
  return now;
}

/**
 * Media for a picture of width × height whose file `make` is still going to write. `shown`: the same picture, smaller (read
 * before this resolves). The caller puts it in the project; `failed` takes it out again if there is never a file.
 */
export async function draftPicture(o: { shown: HTMLCanvasElement; width: number; height: number; name: string; type: string; make: () => Promise<Blob>; failed: (e: unknown) => void; task?: boolean }): Promise<MediaItem> {
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const th = newCanvas(Math.max(1, Math.round((o.width / o.height) * 120)), 120);
  th.getContext('2d')!.drawImage(o.shown, 0, 0, th.width, th.height);
  for (const k of standIns.keys()) if (standIns.size > 3 && !jobs.has(k)) dropStandIn(k); // (undone ones nobody drew again)
  standIns.set(id, await createImageBitmap(o.shown));
  const item: MediaItem = {
    id, name: o.name, kind: 'image', file: new File([], o.name, { type: o.type }), url: PENDING + id, duration: 5, width: o.width, height: o.height,
    hasAudio: false, thumbnails: [th.toDataURL('image/png')], generated: true,
  };
  const task = `picture-${id}`;
  if (o.task !== false) beginTask(task, 'Guardando la foto…');
  made.add(id);
  const job = (async () => {
    await new Promise((r) => setTimeout(r, 60)); // the tool closes and the result is painted first
    try {
      const blob = await o.make();
      // (it must open and be the picture: the small copy on screen would hide a broken file)
      const b = await createImageBitmap(blob, { resizeWidth: 16, resizeHeight: 16 });
      b.close();
      const file = new File([blob], o.name, { type: o.type });
      (await store()).getState().updateMedia(id, { file, url: URL.createObjectURL(file) });
    } catch (e) {
      dropStandIn(id);
      o.failed(e);
    } finally {
      jobs.delete(id);
      endTask(task);
    }
  })();
  jobs.set(id, job);
  return item;
}

/** A picture's copy for the screen (≤ `max` px on its long side). */
export function screenCopy(c: HTMLCanvasElement, max = 1920): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(c.width, c.height));
  const s = newCanvas(Math.max(1, Math.round(c.width * k)), Math.max(1, Math.round(c.height * k)));
  const g = s.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, 0, 0, s.width, s.height);
  return s;
}
