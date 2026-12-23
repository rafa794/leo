/// <reference lib="webworker" />
/**
 * createImageBitmap(file, crop, resize) off the main thread (lib/bitmapOff.ts). On the page Chromium decodes a file in
 * the background but crops and shrinks it on the main thread: 0.15–0.3 s blocks per photo on a Galaxy S22.
 */
type Job = { id: number; blob: Blob; crop: [number, number, number, number] | null; opts: ImageBitmapOptions; jpeg?: { max: number; q: number } };
self.onmessage = async (e: MessageEvent<Job>) => {
  const { id, blob, crop, opts, jpeg } = e.data;
  try {
    if (jpeg) {
      // the file as a JPEG of ≤ max px on its long side (lib/bitmapOff.ts jpegOffPage)
      const b = await createImageBitmap(blob);
      const k = Math.min(1, jpeg.max / Math.max(b.width, b.height));
      const c = new OffscreenCanvas(Math.max(1, Math.round(b.width * k)), Math.max(1, Math.round(b.height * k)));
      const g = c.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(b, 0, 0, c.width, c.height);
      b.close();
      self.postMessage({ id, jpg: await c.convertToBlob({ type: 'image/jpeg', quality: jpeg.q }) });
      return;
    }
    const b = crop ? await createImageBitmap(blob, crop[0], crop[1], crop[2], crop[3], opts) : await createImageBitmap(blob, opts);
    self.postMessage({ id, b }, [b]);
  } catch (err) {
    self.postMessage({ id, err: String(err) });
  }
};
