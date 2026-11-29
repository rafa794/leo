/// <reference lib="webworker" />
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';

/**
 * Builds the scrub cache of one video (see scrubCache.ts): small JPEG pictures at regular steps (10 a second, fewer for
 * long videos), so a fast drag can show ~30 different pictures a second however fast the finger goes.
 *
 * It reads the video once with the video chip (one decoder, packets in order: ~150 frames/s on a Galaxy S22 with 4K
 * HEVC) and only draws and keeps the frames it needs. Nothing is re-encoded as video. It pauses whenever the editor
 * asks (playing, scrubbing), so it never takes the chip from what you're doing.
 *
 * Stored on this device only (origin private file system): `orion-scrub-<key>.bin` (the pictures one after the
 * other) and `orion-scrub-<key>.json` (time, offset and length of each), written when it's complete.
 */

type In =
  | { type: 'build'; key: string; file: File; width: number; quality?: number; perSecond: number; maxPictures: number; prefix: string }
  | { type: 'pause'; on: boolean }
  | { type: 'cancel'; key: string };

export type CacheOut =
  | { type: 'progress'; key: string; p: number }
  | { type: 'done'; key: string; count: number; bytes: number }
  | { type: 'failed'; key: string; reason: string };

let paused = false;
let resume: (() => void) | null = null;
const cancelled = new Set<string>();
const post = (m: CacheOut) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);
const waitIfPaused = () => (paused ? new Promise<void>((r) => (resume = r)) : Promise.resolve());

async function build(key: string, file: File, width: number, perSecond: number, maxPictures: number, prefix: string, quality = 0.6) {
  const dir = await navigator.storage.getDirectory();
  const binName = `${prefix}${key}.bin`;
  const jsonName = `${prefix}${key}.json`;
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('no video');
  const base = (await track.getDecoderConfig()) as VideoDecoderConfig | null;
  if (!base) throw new Error('no config');
  let config: VideoDecoderConfig = { ...base, hardwareAcceleration: 'prefer-hardware' };
  if (!(await VideoDecoder.isConfigSupported(config).catch(() => null))?.supported) config = { ...base };
  const duration = await track.computeDuration();
  const step = Math.max(1 / perSecond, duration / maxPictures);
  let mime = '';
  const w = Math.min(width, track.displayWidth);
  const h = Math.max(2, Math.round((w * track.displayHeight) / track.displayWidth / 2) * 2);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.imageSmoothingQuality = 'high'; // made once in the background: the good filter costs nothing that matters
  const rotation = track.rotation;

  const fileHandle = await dir.getFileHandle(binName, { create: true });
  const out = await fileHandle.createSyncAccessHandle();
  out.truncate(0);
  const index: [number, number, number][] = []; // [time, offset, length]
  let offset = 0;
  let next = 0; // the next picture's time
  let writing = Promise.resolve();
  let failed: unknown = null;

  const decoder = new VideoDecoder({
    output: (frame) => {
      const t = frame.timestamp / 1e6;
      if (t + 1e-3 >= next) {
        next = Math.max(next + step, t + step * 0.5);
        if (rotation) {
          ctx.save();
          ctx.translate(w / 2, h / 2);
          ctx.rotate((rotation * Math.PI) / 180);
          const side = rotation % 180 !== 0;
          ctx.drawImage(frame, -(side ? h : w) / 2, -(side ? w : h) / 2, side ? h : w, side ? w : h);
          ctx.restore();
        } else ctx.drawImage(frame, 0, 0, w, h);
        // WebP: about a third smaller than JPEG at the same look (JPEG where it can't be made)
        const blob = canvas.convertToBlob({ type: 'image/webp', quality });
        writing = writing.then(async () => {
          const b = await blob;
          mime ||= b.type;
          const bytes = new Uint8Array(await b.arrayBuffer());
          out.write(bytes, { at: offset });
          index.push([+t.toFixed(4), offset, bytes.length]);
          offset += bytes.length;
        });
      }
      frame.close();
    },
    error: (e) => (failed = e),
  });
  decoder.configure(config);

  try {
    const packets = new EncodedPacketSink(track);
    let lastProgress = 0;
    for await (const p of packets.packets()) {
      if (cancelled.has(key)) throw new Error('cancelled');
      if (failed) throw failed;
      await waitIfPaused();
      if (cancelled.has(key)) throw new Error('cancelled');
      while (decoder.decodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
      decoder.decode(p.toEncodedVideoChunk());
      if (performance.now() - lastProgress > 500) {
        lastProgress = performance.now();
        post({ type: 'progress', key, p: duration ? Math.min(1, p.timestamp / duration) : 0 });
      }
    }
    await decoder.flush();
    await writing;
    out.flush();
    out.close();
    index.sort((a, b) => a[0] - b[0]);
    const jsonHandle = await dir.getFileHandle(jsonName, { create: true });
    const j = await jsonHandle.createSyncAccessHandle();
    const text = new TextEncoder().encode(JSON.stringify({ v: 2, w, h, step, mime, index }));
    j.truncate(0);
    j.write(text, { at: 0 });
    j.flush();
    j.close();
    post({ type: 'done', key, count: index.length, bytes: offset });
  } catch (e) {
    try {
      out.close();
    } catch {
      /* closed */
    }
    await dir.removeEntry(binName).catch(() => {});
    throw e;
  } finally {
    try {
      decoder.close();
    } catch {
      /* closed */
    }
  }
}

// one video at a time
let chain = Promise.resolve();
self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  if (m.type === 'pause') {
    paused = m.on;
    if (!paused) {
      resume?.();
      resume = null;
    }
  } else if (m.type === 'cancel') {
    cancelled.add(m.key);
    resume?.(); // a paused build wakes up just to stop
    resume = null;
  } else if (m.type === 'build') {
    cancelled.delete(m.key);
    chain = chain.then(() =>
      build(m.key, m.file, m.width, m.perSecond, m.maxPictures, m.prefix, m.quality).catch((err) => post({ type: 'failed', key: m.key, reason: String((err as Error)?.message ?? err).slice(0, 160) })),
    );
  }
};
