import { userBusy, whenFree } from './foreground';
import { prefs } from '../store/prefs';
import type { ThumbIn, ThumbOut } from './thumbs.worker';
import { ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, EncodedPacketSink, Input } from 'mediabunny';
import type { MediaItem, MediaKind } from '../types';
import { uid, withTimeout } from './util';
import { isAnimated } from './animatedImage';
import { diskPiece, saveDiskPiece } from './audioPieceDisk';


const THUMB_COUNT = 12;
const WAVE_POINTS = 1500;

function detectKind(file: File): MediaKind | null {
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('image/')) return 'image';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'].includes(ext)) return 'audio';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) return 'image';
  return null;
}

/** Opens a mediabunny Input for a file. Cached per file so we decode efficiently. */
const inputCache = new WeakMap<File, Input>();
export function openInput(file: File): Input {
  let input = inputCache.get(file);
  if (!input) {
    input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
    inputCache.set(file, input);
  }
  return input;
}

function loadElementMeta(url: string, kind: 'video' | 'audio') {
  return new Promise<{ duration: number; width: number; height: number }>((resolve, reject) => {
    const el = document.createElement(kind);
    el.preload = 'metadata';
    el.muted = true;
    el.onloadedmetadata = () =>
      resolve({
        duration: el.duration,
        width: (el as HTMLVideoElement).videoWidth || 0,
        height: (el as HTMLVideoElement).videoHeight || 0,
      });
    el.onerror = () => reject(new Error('No se pudo leer el archivo'));
    el.src = url;
  });
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo leer la imagen'));
    img.src = url;
  });
}

/** a photo's 60 px thumbnail, decoded and shrunk off the main thread (drawing the <img> decoded a 28 MP photo on it) */
async function imageThumb(file: File, img: HTMLImageElement) {
  const th = 120, tw = Math.max(1, Math.round((img.naturalWidth / img.naturalHeight) * th));
  try {
    const b = await createImageBitmap(file, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'medium' });
    try {
      return canvasToDataUrl(b, b.width, b.height, 'image/png');
    } finally {
      b.close();
    }
  } catch {
    return canvasToDataUrl(img, img.naturalWidth, img.naturalHeight, 'image/png'); // PNG keeps transparency
  }
}

/**
 * Device-pixel size of a phone timeline tile (main row 56 CSS px tall, tiles 16:10, `object-fit: cover`): thumbnails
 * are made big enough to cover it, so they are 1:1 with the screen (a Galaxy S22, DPR 2.625: 236×147). 120 px tall
 * ones were upscaled ~1.2× (landscape) to ~3× (portrait, cropped) and looked blurry next to CapCut.
 */
function thumbTarget() {
  const dpr = Math.min(3, Math.max(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 2));
  return { tw: Math.ceil(56 * 1.6 * dpr), th: Math.ceil(56 * dpr) };
}

/** True when a stored filmstrip picture is smaller than a tile on this screen (old projects): worth remaking. */
async function thumbTooSmall(url: string, w: number, h: number): Promise<boolean> {
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => undefined);
  if (!img.naturalWidth) return false;
  const { tw, th } = thumbTarget();
  const k = Math.min(1, Math.max(tw / w, th / h)); // what a fresh one would be
  return img.naturalHeight < Math.round(h * k) * 0.9;
}

function canvasToDataUrl(src: CanvasImageSource, w: number, h: number, type: 'image/jpeg' | 'image/png' = 'image/jpeg') {
  const c = document.createElement('canvas');
  const { tw, th } = thumbTarget();
  const k = Math.min(1, Math.max(tw / w, th / h));
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL(type, 0.88);
}

/** Thumbnails made in a worker (thumbs.worker.ts), one at a time between drags; null if the worker can't. */
async function workerThumbnails(file: File, times: number[], onFrame?: (sofar: string[]) => void): Promise<string[] | null> {
  if (typeof Worker === 'undefined' || typeof VideoDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  let w: Worker;
  try {
    w = new Worker(new URL('./thumbs.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  const ask = (m: ThumbIn) =>
    withTimeout(
      new Promise<ThumbOut>((r) => {
        w.onmessage = (e: MessageEvent<ThumbOut>) => r(e.data);
        w.postMessage(m);
      }),
      6000,
    );
  try {
    if ((await ask({ type: 'open', file, ...thumbTarget() })).type !== 'ready') return null;
    const out: string[] = [];
    for (const t of times) {
      await whenFree(); // never in the way of the preview
      const r = await ask({ type: 'thumb', t });
      if (r.type === 'failed') return out.length ? out : null;
      if (r.type === 'thumb' && r.url) {
        out.push(r.url);
        onFrame?.(out);
      }
    }
    return out;
  } catch {
    return null;
  } finally {
    w.terminate();
  }
}

async function videoThumbnails(file: File, duration: number, count = THUMB_COUNT, onFrame?: (sofar: string[]) => void): Promise<string[]> {
  const times0 = Array.from({ length: count }, (_, i) => (duration * (i + 0.5)) / count);
  const fromWorker = await workerThumbnails(file, times0, onFrame);
  if (fromWorker?.length) return fromWorker;

  try {
    const input = openInput(file);
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('no decode');
    const sink = new CanvasSink(track, { height: Math.min(track.displayHeight, thumbTarget().th * 2), poolSize: 1 });
    const times = Array.from({ length: count }, (_, i) => (duration * (i + 0.5)) / count);
    const out: string[] = [];
    // One picture at a time, at the key frame nearest each time (a single frame to decode, not a whole GOP), and
    // nothing decoded ahead: an async iterator kept decoding while the playhead was dragged right after an import
    // (Galaxy S22, 21-min 1080p video: ~1.5 s of main-thread drawImage / frame copies in the first 4 s).
    const keys = new EncodedPacketSink(track);
    for (const t of times) {
      // never in the way of the preview: wait while the playhead is dragged or the video plays
      await whenFree();
      const kp = await keys.getKeyPacket(t, { verifyKeyPackets: false }).catch(() => null);
      // a decoder that doesn't answer in time → use the <video> fallback below
      const r = await withTimeout(sink.getCanvas(kp ? kp.timestamp : t), 6000);
      if (r) {
        out.push(canvasToDataUrl(r.canvas, r.canvas.width, r.canvas.height));
        onFrame?.(out);
      }
    }
    return out;
  } catch {
    // Fallback: seek a <video> element
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true;
    v.src = url;
    await withTimeout(new Promise((r) => (v.onloadeddata = r)), 15000).catch(() => {});
    const out: string[] = [];
    for (let i = 0; i < count && v.readyState >= 2; i++) {
      await whenFree();
      v.currentTime = (duration * (i + 0.5)) / count;
      const ok = await withTimeout(new Promise((r) => (v.onseeked = r)), 5000).then(() => true, () => false);
      if (ok) {
        out.push(canvasToDataUrl(v, v.videoWidth, v.videoHeight));
        onFrame?.(out);
      }
    }
    URL.revokeObjectURL(url);
    return out;
  }
}

/** Computes waveform peaks by streaming-decoding the audio (`points` peaks over `duration` s, 0…1). */
export async function computeWaveform(file: File, duration: number, points = WAVE_POINTS): Promise<number[] | undefined> {
  const peaks = new Array<number>(points).fill(0);
  try {
    const input = openInput(file);
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error('no decode');
    const sink = new AudioBufferSink(track);
    const it = sink.buffers()[Symbol.asyncIterator]();
    for (;;) {
      if (userBusy()) await whenFree(); // the preview first
      const r = await withTimeout(it.next(), 8000);
      if (r.done) break;
      const { buffer, timestamp } = r.value;
      const data = buffer.getChannelData(0);
      const sr = buffer.sampleRate;
      for (let i = 0; i < data.length; i += 64) {
        const t = timestamp + i / sr;
        const idx = Math.min(points - 1, Math.floor((t / duration) * points));
        const v = Math.abs(data[i]);
        if (v > peaks[idx]) peaks[idx] = v;
      }
    }
  } catch {
    try {
      const ctx = new OfflineAudioContext(1, 1, 44100);
      const buf = await ctx.decodeAudioData(await file.arrayBuffer());
      const data = buf.getChannelData(0);
      const step = data.length / points;
      for (let p = 0; p < points; p++) {
        let m = 0;
        for (let i = Math.floor(p * step); i < Math.floor((p + 1) * step); i += 16) m = Math.max(m, Math.abs(data[i]));
        peaks[p] = m;
      }
    } catch {
      return undefined;
    }
  }
  const max = Math.max(0.01, ...peaks);
  return peaks.map((p) => p / max);
}

async function detectHasAudio(file: File): Promise<boolean> {
  try {
    const track = await withTimeout(openInput(file).getPrimaryAudioTrack(), 8000);
    return !!track;
  } catch {
    return true;
  }
}

/** Android: files that came from Leo's gallery → their gallery id (set by the phone editor before importing). */
export const sourceUris = new WeakMap<File, string>();

/** Reads what's needed to edit right away (duration, size, audio). The filmstrip comes later (loadThumbnails). */
export async function importFile(file: File): Promise<MediaItem> {
  if (/^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
    // phone camera photos: the Android WebView can't decode HEIC, so the app turns them into JPEG first
    const { hasGallery, heicToJpeg } = await import('../mobile/GalleryPicker');
    if (hasGallery) {
      const uri = sourceUris.get(file);
      file = await heicToJpeg(file, uri);
      if (uri) sourceUris.set(file, uri);
    }
  }
  const kind = detectKind(file);
  if (!kind) throw new Error(`Formato no soportado: ${file.name}`);
  const url = URL.createObjectURL(file);
  const sourceUri = sourceUris.get(file);
  const base = { id: uid(), name: file.name, kind, file, url, ...(sourceUri ? { sourceUri } : {}) };

  if (kind === 'image') {
    const img = await loadImage(url);
    const animated = await isAnimated(file);
    return {
      ...base,
      ...(animated ? { animated: true } : {}),
      duration: Math.max(0.5, prefs().imageSeconds || 5), // Configuración → Duración de las fotos
      width: img.naturalWidth,
      height: img.naturalHeight,
      hasAudio: false,
      // PNG keeps transparency (stickers, logos)
      thumbnails: [await imageThumb(file, img)],
    };
  }

  const [meta, hasAudio] = await Promise.all([loadElementMeta(url, kind), kind === 'audio' ? true : detectHasAudio(file)]);
  const item: MediaItem = {
    ...base,
    duration: meta.duration,
    width: meta.width,
    height: meta.height,
    hasAudio,
    thumbnails: [],
  };
  return item;
}

/** The first filmstrip of a video (a few frames), made after it's already on the timeline. */
export async function loadThumbnails(item: MediaItem, onFrame?: (sofar: string[], total: number) => void) {
  if (item.kind !== 'video') return undefined;
  try {
    return await videoThumbnails(item.file, item.duration, THUMB_COUNT, onFrame && ((f) => onFrame(f, THUMB_COUNT)));
  } catch {
    return undefined;
  }
}

/** Long videos get more thumbnails (one every ~20 s, up to 240) in the background. */
export async function loadMoreThumbnails(item: MediaItem) {
  if (item.kind !== 'video') return undefined;
  const count = Math.min(240, Math.ceil(item.duration / 20));
  if (count <= THUMB_COUNT) return undefined;
  try {
    return await videoThumbnails(item.file, item.duration, count);
  } catch {
    return undefined;
  }
}

/**
 * Old projects keep the low-res filmstrips they were saved with: remake them in the background (one video at a time,
 * the worker waits for the preview with whenFree), keeping the same number of pictures.
 */
export async function refreshLowResThumbnails(items: MediaItem[], set: (id: string, thumbnails: string[]) => void) {
  for (const item of items) {
    if (item.kind !== 'video' || item.missing || !item.file?.size || !item.thumbnails[0]) continue;
    if (!(await thumbTooSmall(item.thumbnails[0], item.width || 16, item.height || 9))) continue;
    await whenFree();
    const t = await videoThumbnails(item.file, item.duration, Math.max(THUMB_COUNT, item.thumbnails.length)).catch(() => undefined);
    if (t?.length) set(item.id, t);
  }
}

/** Waveform is computed lazily after import so the UI isn't blocked. */
export async function loadWaveform(item: MediaItem) {
  if (!item.hasAudio) return undefined;
  return computeWaveform(item.file, item.duration);
}

/**
 * Decodes the audio of a source between [from, to) seconds into a single AudioBuffer.
 * Used for export mixing and for transcription.
 *
 * Short ranges (the sound mix asks ≤ 30 s at a time, for the export and for the phone's native preview after every
 * edit) go through a cache of decoded 10 s pieces per file, kept in memory up to ~160 MB (least recently used out):
 * decoding the clips' audio was most of the mix's time, and an edit re-mixed everything from scratch.
 */
const PIECE = 10;
const PIECE_BUDGET = 160e6;
const pieces = new Map<string, { buf: Promise<AudioBuffer | null>; bytes: number }>();
const fileIds = new WeakMap<File, number>();
const wholeDecodes = new WeakMap<File, Promise<AudioBuffer>>();
let nextFileId = 0;
let piecesBytes = 0;

function piece(file: File, i: number) {
  let id = fileIds.get(file);
  if (id === undefined) fileIds.set(file, (id = nextFileId++));
  const key = `${id}:${i}`;
  let p = pieces.get(key);
  if (p) {
    pieces.delete(key); // (most recently used goes last)
    pieces.set(key, p);
    return p.buf;
  }
  const entry = {
    buf: (async () => {
      // (Android: from the disk when an earlier session decoded it; decoded pieces are kept there for the next one)
      const fromDisk = await diskPiece(file, i);
      if (fromDisk) return fromDisk;
      const b = await decodeAudioRangeRaw(file, i * PIECE, (i + 1) * PIECE);
      if (b) void saveDiskPiece(file, i, b);
      return b;
    })(),
    bytes: 0,
  };
  pieces.set(key, entry);
  void entry.buf.then((b) => {
    if (!b || pieces.get(key) !== entry) return;
    entry.bytes = b.length * b.numberOfChannels * 4;
    piecesBytes += entry.bytes;
    for (const [k, v] of pieces) {
      if (piecesBytes <= PIECE_BUDGET) break;
      if (k === key) continue;
      pieces.delete(k);
      piecesBytes -= v.bytes;
    }
  }, () => pieces.delete(key));
  return entry.buf;
}

export async function decodeAudioRange(file: File, from: number, to: number, onProgress?: (p: number) => void): Promise<AudioBuffer | null> {
  if (!(to - from > 0) || to - from > 60) return decodeAudioRangeRaw(file, from, to, onProgress);
  const i0 = Math.floor(Math.max(0, from) / PIECE), i1 = Math.floor(Math.max(0, to - 1e-6) / PIECE);
  const bufs: (AudioBuffer | null)[] = [];
  for (let i = i0; i <= i1; i++) {
    bufs.push(await piece(file, i));
    onProgress?.((i - i0 + 1) / (i1 - i0 + 1));
  }
  const first = bufs.find((b) => b);
  if (!first) return null;
  const sr = first.sampleRate, ch = first.numberOfChannels;
  const length = Math.max(1, Math.ceil((to - from) * sr));
  const out = new AudioBuffer({ length, numberOfChannels: ch, sampleRate: sr });
  bufs.forEach((b, k) => {
    if (!b) return;
    const offset = Math.round(((i0 + k) * PIECE - from) * sr);
    for (let c = 0; c < ch; c++) {
      const src = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
      let s = 0, d = offset;
      if (d < 0) {
        s = -d;
        d = 0;
      }
      const n = Math.min(src.length - s, length - d);
      if (n > 0) out.getChannelData(c).set(src.subarray(s, s + n), d);
    }
  });
  return out;
}

async function decodeAudioRangeRaw(file: File, from: number, to: number, onProgress?: (p: number) => void): Promise<AudioBuffer | null> {
  try {
    const track = await openInput(file).getPrimaryAudioTrack();
    if (!track) return null;
    if (!(await track.canDecode())) throw new Error('no decode');
    const sink = new AudioBufferSink(track);
    const parts: { buffer: AudioBuffer; timestamp: number }[] = [];
    for await (const wb of sink.buffers(from, to)) {
      parts.push(wb);
      onProgress?.(Math.min(1, (wb.timestamp + wb.duration - from) / Math.max(1e-6, to - from)));
    }
    if (!parts.length) return null;
    const sr = parts[0].buffer.sampleRate;
    const ch = parts[0].buffer.numberOfChannels;
    const length = Math.max(1, Math.ceil((to - from) * sr));
    const out = new AudioBuffer({ length, numberOfChannels: ch, sampleRate: sr });
    for (const p of parts) {
      const offset = Math.round((p.timestamp - from) * sr);
      for (let c = 0; c < ch; c++) {
        const src = p.buffer.getChannelData(Math.min(c, p.buffer.numberOfChannels - 1));
        const dst = out.getChannelData(c);
        let s = 0;
        let d = offset;
        if (d < 0) {
          s = -d;
          d = 0;
        }
        const n = Math.min(src.length - s, length - d);
        if (n > 0) dst.set(src.subarray(s, s + n), d);
      }
    }
    return out;
  } catch {
    // Fallback: decode the whole file with WebAudio (once per file: the pieces above would each decode it all) and slice
    try {
      let whole = wholeDecodes.get(file);
      if (!whole) {
        whole = file.arrayBuffer().then((b) => new OfflineAudioContext(2, 1, 48000).decodeAudioData(b));
        wholeDecodes.set(file, whole);
        whole.catch(() => wholeDecodes.delete(file));
      }
      const full = await whole;
      const sr = full.sampleRate;
      const s0 = Math.floor(from * sr);
      const len = Math.max(1, Math.min(full.length - s0, Math.ceil((to - from) * sr)));
      const out = new AudioBuffer({ length: len, numberOfChannels: full.numberOfChannels, sampleRate: sr });
      for (let c = 0; c < full.numberOfChannels; c++) out.getChannelData(c).set(full.getChannelData(c).subarray(s0, s0 + len));
      return out;
    } catch {
      return null;
    }
  }
}
