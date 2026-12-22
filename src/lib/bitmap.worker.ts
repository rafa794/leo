/// <reference lib="webworker" />
/**
 * createImageBitmap(file, crop, resize) off the main thread (lib/bitmapOff.ts). On the page Chromium decodes a file in
 * the background but crops and shrinks it on the main thread: 0.15–0.3 s blocks per photo on a Galaxy S22.
 */
type Job = { id: number; blob: Blob; crop: [number, number, number, number] | null; opts: ImageBitmapOptions };
self.onmessage = async (e: MessageEvent<Job>) => {
  const { id, blob, crop, opts } = e.data;
  try {
    const b = crop ? await createImageBitmap(blob, crop[0], crop[1], crop[2], crop[3], opts) : await createImageBitmap(blob, opts);
    self.postMessage({ id, b }, [b]);
  } catch (err) {
    self.postMessage({ id, err: String(err) });
  }
};
