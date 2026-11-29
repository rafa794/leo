import type { MediaItem } from '../types';
import type { ScrubOut } from './scrub.worker';
import { cachedFrame } from './scrubCache';
import { deviceTier } from './deviceTier';

/**
 * Fast frames while dragging the playhead (like CapCut).
 *
 * A <video> element re-decodes from the previous keyframe on EVERY seek, which is slow with long-GOP camera files
 * (4K phone / GoPro). Here a WebCodecs decoder is kept running instead, in a worker (scrub.worker.ts) so the timeline
 * keeps following the finger however long a 4K frame takes. This side keeps the frames it sends (small ImageBitmaps)
 * and answers at once with the nearest one it has: never black, never waiting.
 * Frames are decoded small (preview size); the full-quality frame comes back when you let go.
 */

// Phones: smaller frames and fewer of them (memory pressure made everything slow)
const PHONE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
// Frames as wide as the preview draws them (no pixels nobody sees), within limits; kept in memory up to a budget
// (measured on a Galaxy S22: one frame is 1.4 MB at 640 px, 4.1 MB at 1080; 90 of them at 1080 was too much).
const MIN_WIDTH = 480;
const MAX_WIDTH = PHONE ? 1280 : 1920;
const MEMORY = (PHONE ? 200 : 450) * 1e6;
const scrubWidth = (previewWidth: number) => {
  const w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round((previewWidth || 960) / 32) * 32));
  return deviceTier() === 'low' ? Math.min(w, 640) : w;
};

interface Frame {
  t: number;
  bitmap: ImageBitmap;
}

let worker: Worker | null = null;
let workerFailed = false;
function getWorker(): Worker | null {
  if (worker || workerFailed) return worker;
  try {
    worker = new Worker(new URL('./scrub.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<ScrubOut>) => {
      const m = e.data;
      const s = byId.get(m.id);
      if (m.type === 'frame') {
        if (s) s.receive(m.t, m.bitmap);
        else m.bitmap.close();
      } else if (m.type === 'info' && s) s.info(m.frameDur, m.failed);
    };
    worker.onerror = () => {
      workerFailed = true;
      byId.forEach((s) => (s.failed = true));
    };
  } catch {
    workerFailed = true;
  }
  return worker;
}

let nextId = 0;
const byId = new Map<string, ScrubSource>();

class ScrubSource {
  readonly id = `s${nextId++}`;
  private frames: Frame[] = []; // sorted by time
  private target = 0;
  private sentTarget = NaN;
  frameDur = 1 / 30;
  failed = false;
  onFrame: (() => void) | null = null;

  private maxFrames = PHONE ? 90 : 160;

  constructor(
    readonly file: File,
    readonly width: number,
  ) {
    const w = getWorker();
    if (!w) {
      this.failed = true;
      return;
    }
    byId.set(this.id, this);
    w.postMessage({ type: 'open', id: this.id, file, width, smooth: PHONE ? 'low' : 'high' });
  }

  info(frameDur: number, failed: boolean) {
    this.frameDur = frameDur;
    this.failed = failed;
    if (failed) this.onFrame?.(); // let the player fall back to the <video>
  }

  receive(t: number, bitmap: ImageBitmap) {
    this.add({ t, bitmap });
    // show every frame on the way to where the finger is: what passes under the playhead is seen moving
    this.onFrame?.();
  }

  /** Best frame we have for time t (exact if cached, else the nearest), and asks the worker for t. */
  get(t: number): ImageBitmap | null {
    this.target = t;
    if (!this.failed && t !== this.sentTarget) {
      this.sentTarget = t;
      worker?.postMessage({ type: 'target', id: this.id, t, have: this.has(t) });
    }
    const live = this.nearest(t);
    if (live && this.has(t)) return live.bitmap;
    // a fast drag: the scrub cache's picture when it's nearer to the finger than the last live frame
    const c = cachedFrame(this.file, t, () => this.onFrame?.());
    if (c && (!live || Math.abs(c.t - t) < Math.abs(live.t - t))) return c.image;
    return live?.bitmap ?? null;
  }

  private nearest(t: number): Frame | null {
    const f = this.frames;
    if (!f.length) return null;
    // the frame on screen at t is the last one starting at or before t
    let lo = 0;
    let hi = f.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (f[mid].t <= t + 1e-4) lo = mid;
      else hi = mid - 1;
    }
    const a = f[lo];
    const b = f[lo + 1];
    // the exact frame when we have it; otherwise the closest one, before or after (best feedback while moving)
    if (a.t <= t + 1e-4 && t - a.t < this.frameDur * 1.5) return a;
    if (b && (a.t > t + 1e-4 || Math.abs(b.t - t) < Math.abs(t - a.t))) return b;
    return a;
  }

  private has(t: number) {
    const n = this.nearest(t);
    return !!n && n.t <= t + 1e-4 && t - n.t < this.frameDur * 1.5;
  }

  private add(fr: Frame) {
    const f = this.frames;
    let i = f.length;
    while (i > 0 && f[i - 1].t > fr.t) i--;
    if (i > 0 && Math.abs(f[i - 1].t - fr.t) < 1e-4) {
      fr.bitmap.close();
      return;
    }
    f.splice(i, 0, fr);
    // forget the frames furthest from where you are
    // as many as fit in the memory budget at this size
    this.maxFrames = Math.max(24, Math.min(PHONE ? 90 : 160, Math.floor(MEMORY / Math.max(1, fr.bitmap.width * fr.bitmap.height * 4))));
    while (f.length > this.maxFrames) {
      const gone = Math.abs(f[0].t - this.target) > Math.abs(f[f.length - 1].t - this.target) ? f.shift() : f.pop();
      gone?.bitmap.close();
    }
  }

  dispose() {
    worker?.postMessage({ type: 'close', id: this.id });
    byId.delete(this.id);
    this.frames.forEach((f) => f.bitmap.close());
    this.frames = [];
  }
}

const sources = new Map<string, ScrubSource>();

/** A small, fast frame of this video at source time t for scrubbing (null if not available). */
export function scrubFrame(media: MediaItem, t: number, onFrame: () => void, previewWidth = 0) {
  if (media.missing || media.kind !== 'video') return null;
  const file = media.file;
  let s = sources.get(media.id);
  const width = scrubWidth(previewWidth);
  // another file, or the preview got much bigger / smaller (quality setting, rotating, window size)
  if (s && (s.file !== file || Math.abs(s.width - width) > 96)) {
    s.dispose();
    s = undefined;
  }
  if (!s) {
    s = new ScrubSource(file, width);
    sources.set(media.id, s);
  }
  s.onFrame = onFrame;
  if (s.failed) return null;
  return s.get(t);
}

/** Free the decoders and cached frames (e.g. some seconds after you stop scrubbing). */
export function releaseScrub() {
  sources.forEach((s) => s.dispose());
  sources.clear();
}
