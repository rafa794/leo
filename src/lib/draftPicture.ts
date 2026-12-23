import type { MediaItem } from '../types';
import { beginTask, endTask } from './busy';
import { newCanvas } from './canvas';
import { freeHands, inAHurry } from './hands';

/**
 * A photo tool closes with its result on screen at once: the new picture is media of the project straight away, shown from
 * a screen-size copy (its stand-in), while its full-size file is still being made; then the file takes its place in the
 * same media item, so undo / redo never notice. Until then its url is `pending:<id>` and whoever needs the real pixels
 * waits: `settled` / `settledUrl` (tools opening it, exports) and `picturesSettled` (saving the project: a small copy is
 * never stored as if it were the photo).
 */
const jobs = new Map<string, Promise<void>>();
const standIns = new Map<string, ImageBitmap>();
/** the picture each one was made from (a failed one goes back through these) */
const madeFrom = new Map<string, string>();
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

const moved = new Set<string>();
/** The tool bent or cut the picture: what was known of where things are in it no longer holds. */
export const shapeChanged = (mediaId: string) => void moved.add(mediaId);
/** This picture and the ones it was made from where everything is still in the same place, newest first. */
export function sameLayout(mediaId: string): string[] {
  const out = [mediaId];
  for (let id: string | undefined = mediaId; id && !moved.has(id) && (id = madeFrom.get(id)); ) out.push(id);
  return out;
}

/** Saving, exporting, leaving: somebody waits for them, so they stop stepping aside. */
export const picturesNow = (): Promise<unknown> => {
  const p = picturesSettled();
  return p ? inAHurry(p) : Promise.resolve();
};
/** The closest picture before this one that has its file. */
export function lastGood(mediaId: string, media: MediaItem[]): string | undefined {
  let id: string | undefined = mediaId;
  while (id && isPending(media.find((m) => m.id === id)?.url)) id = madeFrom.get(id);
  return id;
}
/** What is on screen of a picture whose file isn't written yet, as a canvas (null: it has its file, use that). */
export const screenOf = (m: MediaItem) => screenOfUrl(m.url);
export function screenOfUrl(url: string): HTMLCanvasElement | null {
  const b = isPending(url) ? standIns.get(url.slice(PENDING.length)) : undefined;
  if (!b) return null;
  const c = newCanvas(b.width, b.height);
  c.getContext('2d')!.drawImage(b, 0, 0);
  return c;
}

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
export async function draftPicture(o: { from?: string; shown: HTMLCanvasElement; width: number; height: number; name: string; type: string; make: () => Promise<Blob>; failed: (e: unknown) => void; task?: boolean }): Promise<MediaItem> {
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  for (const k of standIns.keys()) if (standIns.size > 3 && !jobs.has(k)) dropStandIn(k); // (undone ones nobody drew again)
  const bmp = await createImageBitmap(o.shown);
  standIns.set(id, bmp);
  await new Promise((r) => setTimeout(r, 0)); // (the bitmap often comes back in the same task)
  // the thumbnail from the copy, in a task of its own: read from `shown` it waited for the GPU to finish drawing it, in the
  // closing tap's task (Quitar fondo: ~85 ms on a Galaxy S22)
  const th = newCanvas(Math.max(1, Math.round((o.width / o.height) * 120)), 120);
  th.getContext('2d')!.drawImage(bmp, 0, 0, th.width, th.height);
  const item: MediaItem = {
    id, name: o.name, kind: 'image', file: new File([], o.name, { type: o.type }), url: PENDING + id, duration: 5, width: o.width, height: o.height,
    hasAudio: false, thumbnails: [th.toDataURL('image/png')], generated: true,
  };
  const task = `picture-${id}`;
  if (o.task !== false) beginTask(task, 'Guardando la foto…');
  made.add(id);
  if (o.from) madeFrom.set(id, o.from);
  const job = (async () => {
    await new Promise((r) => setTimeout(r, 60)); // the tool closes and the result is painted first
    try {
      await freeHands();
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
