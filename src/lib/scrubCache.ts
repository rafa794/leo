import { useEditor } from '../store/editor';
import type { MediaItem } from '../types';
import { deviceTier, ensureMeasured, setTierScrubbing, useDeviceTier } from './deviceTier';
import { prefs, usePrefs } from '../store/prefs';
import type { CacheOut } from './scrubCache.worker';

/**
 * Scrub cache ("caché de arrastre"): small pictures of every video at regular steps, made once in the background and
 * kept on this device, so a FAST drag of the playhead (a zoomed-out timeline, minutes on screen) shows ~30 different
 * pictures a second at any speed. Without it, only the key frames (one every second or so in camera files) can be
 * decoded that fast. Slow drags and the exact frame when you stop still come from the live decoder (scrub.ts) at
 * full preview quality.
 *
 * Made by scrubCache.worker.ts, one video at a time, paused while you play or drag. Configuración → Espacio shows
 * its size and can delete it (it's made again when needed).
 */

// Picture width: the preview quality picked in Configuración, or (Automática) what this device can take
// (deviceTier.ts). Measured on a Galaxy S22 with 4K HEVC: reading one picture takes 7 ms at 640 px, 9.5 ms at 854,
// 14 at 1080 — a 30-a-second drag has 33 ms per picture.
// Computers draw the preview much bigger (and decode much faster): bigger, less compressed pictures, so a fast drag
// looks almost as sharp as the paused frame (854 px at 60 % looked soft on a 1440 px wide preview).
const PHONE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
// (phones: 1280 = 720 p while dragging, his choice 18 Dec: smaller pictures looked bad)
const WIDTHS = PHONE ? ({ high: 1280, medium: 854, low: 480 } as const) : ({ high: 1280, medium: 854, low: 640 } as const);
const ALL_WIDTHS = [1280, 854, 640, 480]; // every size a cache may have been made at (to find / delete old ones)
const QUALITY = PHONE ? 0.6 : 0.8; // WebP
const widthFor = () => {
  const q = prefs().previewQuality;
  // Automática: computers always the biggest; phones what they can take (measured, deviceTier.ts)
  return WIDTHS[q === 'auto' ? (PHONE ? (deviceTier() ?? 'medium') : 'high') : q];
};
const baseOf = (key: string) => key.replace(/-\d+$/, '');
const active = new Map<string, string>(); // a video's key → the key of the cache in use (it includes the width)
// 6 a second: the cache is used at fast drags (3× and more), where that's already 18–100+ different pictures a
// second; slower ones come from the live decoder. Long videos get fewer, spread out (~30 MB per video at most).
const PER_SECOND = 6;
const MAX_PICTURES = 2000;
const DECODED = 40; // pictures kept decoded in memory (~1.4 MB each)
const PREFIX = 'orion-scrub3-';
const ANY_PREFIX = 'orion-scrub'; // this version and older ones (deleted at start)

interface Index {
  times: Float64Array;
  offs: Float64Array;
  lens: Float64Array;
  mime: string;
  data: File; // the .bin, read in slices
}

type State = { kind: 'ready'; index: Index } | { kind: 'building' } | { kind: 'failed' } | { kind: 'queued' };

const states = new Map<string, State>();
const keys = new WeakMap<File, string>();
const decoded = new Map<string, ImageBitmap>(); // `${key}:${i}` → picture, oldest first
const decoding = new Set<string>();
let worker: Worker | null = null;
const quickKeys = new Set<string>(); // caches that are still the quick key-frame pass

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** A name for this video's cache: changes if the file changes. */
function cacheKey(file: File) {
  let k = keys.get(file);
  if (!k) {
    k = `${hash(file.name)}-${file.size.toString(36)}-${Math.round(file.lastModified / 1000).toString(36)}`;
    keys.set(file, k);
  }
  return k;
}

const opfs = () => (navigator.storage?.getDirectory ? navigator.storage.getDirectory() : Promise.reject(new Error('no OPFS')));

async function loadIndex(key: string): Promise<Index | null> {
  try {
    const dir = await opfs();
    const json = JSON.parse(await (await (await dir.getFileHandle(`${PREFIX}${key}.json`)).getFile()).text()) as { index: [number, number, number][]; mime?: string };
    const data = await (await dir.getFileHandle(`${PREFIX}${key}.bin`)).getFile();
    const n = json.index.length;
    const idx: Index = { times: new Float64Array(n), offs: new Float64Array(n), lens: new Float64Array(n), mime: json.mime ?? 'image/jpeg', data };
    json.index.forEach(([t, o, l], i) => {
      idx.times[i] = t;
      idx.offs[i] = o;
      idx.lens[i] = l;
    });
    return n ? idx : null;
  } catch {
    return null;
  }
}

function dropDecoded(key: string) {
  for (const id of [...decoded.keys()]) if (id.startsWith(`${key}:`)) (decoded.get(id)?.close(), decoded.delete(id));
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./scrubCache.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = async (e: MessageEvent<CacheOut>) => {
    const m = e.data;
    if (m.type === 'quick') {
      // key frames over the whole video: use them until the full cache is done
      const index = await loadIndex(m.key + '-q');
      const base = baseOf(m.key);
      const cur = states.get(m.key);
      if (index && (cur?.kind !== 'ready' || quickKeys.has(m.key)) && (active.get(base) === m.key || states.get(active.get(base) ?? '')?.kind !== 'ready')) {
        quickKeys.add(m.key);
        dropDecoded(m.key); // the pictures' numbers change with each new index
        states.set(m.key, { kind: 'ready', index });
        active.set(base, m.key);
      }
    } else if (m.type === 'done') {
      if (quickKeys.delete(m.key)) dropDecoded(m.key);
      void opfs().then((d) => Promise.all(['.json', '.bin'].map((x) => d.removeEntry(`${PREFIX}${m.key}-q${x}`).catch(() => {}))));
      const index = await loadIndex(m.key);
      states.set(m.key, index ? { kind: 'ready', index } : { kind: 'failed' });
      if (index) cacheStats.ready++;
      if (index) {
        // the new size is ready: use it, and the one at the old size goes
        const base = baseOf(m.key);
        active.set(base, m.key);
        building.delete(base);
        void removeOtherSizes(base, m.key);
      }
    } else if (m.type === 'failed') {
      states.set(m.key, { kind: 'failed' });
      building.delete(baseOf(m.key));
    }
  };
  worker.postMessage({ type: 'pause', on: busy() });
  return worker;
}

/* ---- pause while the chip is needed for something you're doing ---- */
let scrubbing = false;
let exporting = false;
/** An export is running: the cache builder stops (its decoders and pictures compete for the phone's memory). */
export function pauseForExport(on: boolean) {
  exporting = on;
  syncPause();
}
const busy = () => scrubbing || exporting || useEditor.getState().playing;
let lastBusy: boolean | null = null;
function syncPause() {
  const b = busy();
  if (b === lastBusy || !worker) return;
  lastBusy = b;
  worker.postMessage({ type: 'pause', on: b });
}
/** The player says when the playhead is being dragged. */
export function setScrubbing(on: boolean) {
  scrubbing = on;
  setTierScrubbing(on);
  syncPause();
}

/* ---- which videos need one ---- */
const asked = new Set<string>(); // `${video}-${width}` already looked at
const building = new Map<string, string>(); // a video's key → the cache being made for it

async function removeOtherSizes(base: string, keep: string) {
  const dir = await opfs().catch(() => null);
  for (const w of ALL_WIDTHS) {
    const key = `${base}-${w}`;
    if (key === keep) continue;
    states.delete(key);
    asked.delete(key);
    for (const id of [...decoded.keys()]) if (id.startsWith(`${key}:`)) (decoded.get(id)?.close(), decoded.delete(id));
    await dir?.removeEntry(`${PREFIX}${key}.json`).catch(() => {});
    await dir?.removeEntry(`${PREFIX}${key}.bin`).catch(() => {});
  }
}

async function ensure(m: MediaItem) {
  const file = m.file;
  const base = cacheKey(file);
  // Automática: how big the pictures can be on this device (measured once, see deviceTier.ts)
  if (PHONE && prefs().previewQuality === 'auto') await ensureMeasured(file, m.width, m.height);
  const width = widthFor();
  const want = `${base}-${width}`;
  if (asked.has(want)) return;
  asked.add(want);
  const index = await loadIndex(want);
  if (index) {
    states.set(want, { kind: 'ready', index });
    active.set(base, want);
    void removeOtherSizes(base, want);
    return;
  }
  // meanwhile, one made before at another size keeps the drag smooth
  if (!active.has(base) || states.get(active.get(base)!)?.kind !== 'ready') {
    for (const w of ALL_WIDTHS) {
      const old = await loadIndex(`${base}-${w}`);
      if (old) {
        states.set(`${base}-${w}`, { kind: 'ready', index: old });
        active.set(base, `${base}-${w}`);
        break;
      }
    }
  }
  // the size changed again before the last one finished: stop that one
  const prev = building.get(base);
  if (prev && prev !== want) {
    worker?.postMessage({ type: 'cancel', key: prev });
    states.delete(prev);
    asked.delete(prev);
  }
  building.set(base, want);
  if (!active.has(base)) active.set(base, want);
  states.set(want, { kind: 'building' });
  getWorker().postMessage({ type: 'build', key: want, file, width, quality: QUALITY, perSecond: PER_SECOND, maxPictures: MAX_PICTURES, prefix: PREFIX });
}

let started = false;
/** Start making caches for the project's videos (and the ones you add later). */
export function initScrubCache() {
  if (started || typeof Worker === 'undefined' || typeof VideoDecoder === 'undefined' || !navigator.storage?.getDirectory) return;
  started = true;
  void removeOld();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    if (timer) clearTimeout(timer);
    // a moment after things change (imports first fill in their filmstrips)
    timer = setTimeout(() => {
      for (const m of useEditor.getState().media) if (m.kind === 'video' && !m.missing && m.file) void ensure(m);
    }, 500); // thumbnails are made in a worker now: no need to wait for them (was 2.5 s)
  };
  check();
  useEditor.subscribe((s, prev) => {
    if (s.media !== prev.media) check();
    if (s.playing !== prev.playing) syncPause();
  });
  // a different preview quality (Configuración) or a new measure of the device: pictures of the matching size
  usePrefs.subscribe((p, prev) => p.previewQuality !== prev.previewQuality && check());
  useDeviceTier.subscribe((d, prev) => d.tier !== prev.tier && check());
}

/* ---- pictures for the player ---- */
function nearestIndex(times: Float64Array, t: number) {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  // lo = first ≥ t; the one before may be closer
  if (lo > 0 && Math.abs(times[lo - 1] - t) <= Math.abs(times[lo] - t)) return lo - 1;
  return lo;
}

function decode(key: string, idx: Index, i: number, onReady: () => void) {
  const id = `${key}:${i}`;
  if (decoded.has(id) || decoding.has(id) || i < 0 || i >= idx.times.length) return;
  decoding.add(id);
  createImageBitmap(idx.data.slice(idx.offs[i], idx.offs[i] + idx.lens[i], idx.mime))
    .then((bmp) => {
      decoded.set(id, bmp);
      while (decoded.size > DECODED) {
        const [old, b] = decoded.entries().next().value as [string, ImageBitmap];
        decoded.delete(old);
        b.close();
      }
      onReady();
    })
    .catch(() => {})
    .finally(() => decoding.delete(id));
}

/**
 * The cached picture nearest to source time t of this video (null if there's no cache yet, or it's still being
 * read: onReady is called when it's there). Also gets the next ones ready in the direction you're going.
 */
/** How many videos have their scrub cache ready (tests wait for it). */
const cacheStats = { ready: 0 };
(globalThis as unknown as { __orionScrubCache?: typeof cacheStats }).__orionScrubCache = cacheStats;

let lastFocus = 0;
/** Tells the worker where the playhead is, so a cache still being made fills in around it first. */
function sendFocus(file: File, t: number) {
  const now = performance.now();
  if (now - lastFocus < 150 || !worker) return;
  const k = building.get(cacheKey(file));
  if (!k) return;
  lastFocus = now;
  worker.postMessage({ type: 'focus', key: k, t });
}

export function cachedFrame(file: File, t: number, onReady: () => void): { t: number; image: ImageBitmap } | null {
  sendFocus(file, t);
  const key = active.get(cacheKey(file));
  if (!key) return null;
  const st = states.get(key);
  if (st?.kind !== 'ready') return null;
  const idx = st.index;
  const i = nearestIndex(idx.times, t);
  decode(key, idx, i, onReady);
  decode(key, idx, i + 1, onReady);
  decode(key, idx, i + 2, onReady);
  decode(key, idx, i - 1, onReady);
  // the exact one, or the nearest that's already decoded (one step away at most)
  for (const j of [i, i - 1, i + 1]) {
    const b = decoded.get(`${key}:${j}`);
    if (b) {
      // keep it as recently used
      decoded.delete(`${key}:${j}`);
      decoded.set(`${key}:${j}`, b);
      return { t: idx.times[j], image: b };
    }
  }
  return null;
}

async function cacheFiles() {
  const out: [string, FileSystemFileHandle][] = [];
  try {
    const dir = await opfs();
    for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (name.startsWith(ANY_PREFIX) && h.kind === 'file') out.push([name, h as FileSystemFileHandle]);
    }
  } catch {
    /* none */
  }
  return out;
}

/** Caches made by an older version (smaller pictures): gone, the new ones are made instead. */
async function removeOld() {
  const dir = await opfs().catch(() => null);
  if (!dir) return;
  for (const [name] of await cacheFiles()) if (!name.startsWith(PREFIX)) await dir.removeEntry(name).catch(() => {});
}

/* ---- Configuración → Espacio ---- */
export async function scrubCacheBytes() {
  let total = 0;
  for (const [, h] of await cacheFiles()) total += (await h.getFile().catch(() => null))?.size ?? 0;
  return total;
}

export async function clearScrubCache() {
  for (const [key, st] of states) if (st.kind === 'building' || st.kind === 'queued') worker?.postMessage({ type: 'cancel', key });
  states.clear();
  active.clear();
  asked.clear();
  building.clear();
  decoded.forEach((b) => b.close());
  decoded.clear();
  const dir = await opfs().catch(() => null);
  if (!dir) return;
  for (const [name] of await cacheFiles()) await dir.removeEntry(name).catch(() => {});
}
