/**
 * A file's picture as an ImageBitmap, decoded, cropped and shrunk in a worker (bitmap.worker.ts): on the page only the
 * decoding is off the main thread, the crop and the shrinking blocked it 0.15–0.3 s per photo on a Galaxy S22 (Retrato's
 * save, the preview's screen copy). Falls back to the page's own createImageBitmap.
 */
type Crop = [number, number, number, number];
let worker: Worker | null | undefined;
let seq = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const waiting = new Map<number, { ok: (b: any) => void; no: (e: unknown) => void }>();

function start(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./bitmap.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; b?: ImageBitmap; jpg?: Blob; err?: string }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.b || e.data.jpg) w?.ok(e.data.b ?? e.data.jpg);
      else w?.no(new Error(e.data.err ?? 'bitmap'));
    };
    worker.onerror = () => {
      worker = null;
      for (const w of waiting.values()) w.no(new Error('bitmap worker'));
      waiting.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
}

const onPage = (blob: Blob, crop: Crop | null, opts: ImageBitmapOptions) => (crop ? createImageBitmap(blob, ...crop, opts) : createImageBitmap(blob, opts));

export function bitmapOffPage(blob: Blob, opts: ImageBitmapOptions, crop: Crop | null = null): Promise<ImageBitmap> {
  const w = typeof Worker === 'undefined' ? null : start();
  if (!w) return onPage(blob, crop, opts);
  const id = ++seq;
  return new Promise<ImageBitmap>((ok, no) => {
    waiting.set(id, { ok, no });
    w.postMessage({ id, blob, crop, opts });
  }).catch(() => onPage(blob, crop, opts));
}

/** A photo file as a JPEG of ≤ `max` px on its long side, made in the worker; null where there is none (nothing on the page). */
export function jpegOffPage(blob: Blob, max: number, q = 0.9): Promise<Blob | null> {
  const w = typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' ? null : start();
  if (!w) return Promise.resolve(null);
  const id = ++seq;
  return new Promise<Blob>((ok, no) => {
    waiting.set(id, { ok, no });
    w.postMessage({ id, blob, crop: null, opts: {}, jpeg: { max, q } });
  }).catch(() => null);
}
