// Gallery tiles made from HER photo, shared by Maquillaje (RetouchDialog) and Efectos IA (MediaInspector): the first
// tiles (the ones on screen) appear together so a loading cover can go, the rest are made only while nobody touches
// the screen, a few at a time, each encoded to JPEG off the main thread. Moved out of RetouchDialog, 24 Dec 2026.
import { sleep } from './util';

let lastTouch = 0;
const noteInput = () => (lastTouch = performance.now());
// (touches too: sliding the tiles pauses the background tiles; not `scroll`, which fires by itself)
if (typeof window !== 'undefined') for (const t of ['pointerdown', 'click', 'keydown', 'touchstart', 'touchmove']) window.addEventListener(t, noteInput, { capture: true, passive: true });
/** when the screen was last touched (performance.now()) */
export const lastInput = () => lastTouch;
/** how each first tile was made (cache / shared / made, ms): read in phone tests */
export const tileLog: string[] = [];
/** Tiles being made right now, by cache key: a second caller waits for it instead of making it again. */
export const tileJobs = new Map<string, Promise<string>>();
/** A tile as a JPEG blob URL, encoded off the main thread (toDataURL cost ~12 ms per tile on phones). */
export const jpegUrl = (c: HTMLCanvasElement, q: number) =>
  new Promise<string>((res) => c.toBlob((b) => res(b ? URL.createObjectURL(b) : c.toDataURL('image/jpeg', q)), 'image/jpeg', q));
const tick = () => sleep(0);

/**
 * Style / look tiles, one by one, without stealing frames from the finger (phones): it waits while the photo is being
 * edited (`busyUntil`), takes tiles already made for the same face from `cache`, and shows new ones in batches
 * (one re-render of the whole dialog every ~150 ms instead of one per tile).
 */
export async function renderTiles(jobs: { key: string; cache: string; make: () => string | Promise<string> }[], cache: Map<string, string>, alive: () => boolean, busyUntil: () => number, show: (part: Record<string, string>) => void, first?: { n: number; done: () => void; each?: (made: number) => void }) {
  let part: Record<string, string> = {};
  const todo = jobs.filter((j) => {
    const hit = cache.get(j.cache);
    if (hit) part[j.key] = hit;
    return !hit;
  });
  // `first`: the first n tiles (the ones on screen) appear together, then `done()` (the loader can go); the rest follow
  const need = first ? jobs.slice(0, first.n).map((j) => j.cache) : [];
  let fired = !first;
  const check = () => {
    if (fired || !need.every((c) => cache.has(c))) return false;
    fired = true;
    first!.done();
    return true;
  };
  if (Object.keys(part).length || !todo.length) show(part);
  part = {};
  check();
  // let the panel paint its first frame, then make the tiles in one go and show them TOGETHER (no trickle); only a
  // very slow device (> 700 ms) shows what is ready meanwhile
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  let last = performance.now();
  for (const j of todo) {
    const tw = performance.now();
    while (alive() && performance.now() < busyUntil()) await sleep(80);
    if (!alive()) return;
    if (cache.size > 600) (cache.forEach((u) => u.startsWith('blob:') && URL.revokeObjectURL(u)), cache.clear());
    // the background prefetch and the dialog make the SAME tiles (same cache, same keys): one made meanwhile, or being
    // made, is taken, not made twice (opening right after the photo did the work twice: ~320 ms a tile, 22 Dec)
    let url = cache.get(j.cache);
    const tm = performance.now();
    let how = 'cache';
    if (!url) {
      let job = tileJobs.get(j.cache);
      how = job ? 'shared' : 'made';
      if (!job) {
        job = Promise.resolve(j.make());
        tileJobs.set(j.cache, job);
        void job.finally(() => tileJobs.delete(j.cache));
      }
      url = await job;
    }
    if (first) tileLog.push(`tile ${j.key} ${how} wait ${Math.round(tm - tw)} make ${Math.round(performance.now() - tm)}`);
    if (!alive()) return;
    cache.set(j.cache, url);
    part[j.key] = url;
    if (first?.each && !fired) first.each(need.filter((c) => cache.has(c)).length);
    if (!fired && need.every((c) => cache.has(c))) (show(part), (part = {}), check(), (last = performance.now()));
    else if (fired && performance.now() - last > 700) (show(part), (part = {}), (last = performance.now()));
    await tick(); // never one long freeze: the finger and the screen keep their frames
  }
  if (alive() && Object.keys(part).length) show(part);
}

