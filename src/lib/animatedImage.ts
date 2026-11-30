import { notifyLoaded } from './fonts';

/**
 * Animated stickers (animated WebP / GIF: Noto animated emoji, WhatsApp stickers, your own GIFs). A canvas only draws
 * the first frame of an animated <img>, so the frames are decoded once with WebCodecs' ImageDecoder (shrunk to the
 * size a sticker needs) and the right one is picked by time — the same in the preview and in the export.
 */

interface Anim {
  frames: ImageBitmap[];
  /** start of each frame (s) and the length of one loop */
  starts: number[];
  loop: number;
}

const MAX_SIDE = 480;
const MAX_FRAMES = 150;
const loaded = new Map<string, Anim | null>();
const loading = new Map<string, Promise<Anim | null>>();

const supported = () => typeof (globalThis as { ImageDecoder?: unknown }).ImageDecoder === 'function';

async function decodeAll(blob: Blob): Promise<Anim | null> {
  if (!supported()) return null;
  type Dec = {
    tracks: { ready: Promise<void>; selectedTrack: { frameCount: number; animated: boolean } | null };
    decode(o: { frameIndex: number }): Promise<{ image: VideoFrame }>;
    close(): void;
  };
  const Ctor = (globalThis as unknown as { ImageDecoder: new (o: { data: ArrayBuffer; type: string }) => Dec }).ImageDecoder;
  const dec = new Ctor({ data: await blob.arrayBuffer(), type: blob.type || 'image/webp' });
  try {
    await dec.tracks.ready;
    const track = dec.tracks.selectedTrack;
    if (!track || !track.animated || track.frameCount < 2) return null;
    const frames: ImageBitmap[] = [];
    const starts: number[] = [];
    let t = 0;
    const n = Math.min(MAX_FRAMES, track.frameCount);
    for (let i = 0; i < n; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      const k = Math.min(1, MAX_SIDE / Math.max(image.displayWidth, image.displayHeight));
      frames.push(await createImageBitmap(image, { resizeWidth: Math.round(image.displayWidth * k), resizeHeight: Math.round(image.displayHeight * k), resizeQuality: 'high' }));
      starts.push(t);
      t += Math.max(0.02, (image.duration ?? 100_000) / 1e6);
      image.close();
    }
    return { frames, starts, loop: t };
  } finally {
    dec.close();
  }
}

/** Is this file an animation (more than one frame)? */
export async function isAnimated(file: Blob): Promise<boolean> {
  if (!/gif|webp|png/.test(file.type) || !supported()) return false;
  type Dec = { tracks: { ready: Promise<void>; selectedTrack: { animated: boolean; frameCount: number } | null }; close(): void };
  const Ctor = (globalThis as unknown as { ImageDecoder: new (o: { data: ArrayBuffer; type: string }) => Dec }).ImageDecoder;
  try {
    const dec = new Ctor({ data: await file.arrayBuffer(), type: file.type });
    await dec.tracks.ready;
    const a = !!dec.tracks.selectedTrack?.animated && dec.tracks.selectedTrack.frameCount > 1;
    dec.close();
    return a;
  } catch {
    return false;
  }
}

function load(url: string): Promise<Anim | null> {
  let p = loading.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => r.blob())
      .then(decodeAll)
      .catch(() => null)
      .then((a) => {
        loaded.set(url, a);
        notifyLoaded(); // redraw with the real frames
        return a;
      });
    loading.set(url, p);
  }
  return p;
}

/** The frame to show `t` seconds into the clip (looping). null while it's being decoded: draw the plain picture. */
export function animFrame(url: string, t: number): ImageBitmap | null {
  const a = loaded.get(url);
  if (a === undefined) {
    void load(url);
    return null;
  }
  if (!a) return null;
  const x = ((t % a.loop) + a.loop) % a.loop;
  let lo = 0;
  let hi = a.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a.starts[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return a.frames[lo];
}

/** Decode these animations before drawing them (the export). */
export const animsReady = (urls: string[]) => Promise.all(urls.map(load));
