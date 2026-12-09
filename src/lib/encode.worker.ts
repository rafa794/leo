/// <reference lib="webworker" />
// Encodes a big picture (JPEG / PNG) off the main thread: toBlob on a 28 MP canvas read it back on the main thread.
self.onmessage = async (e: MessageEvent<{ bmp: ImageBitmap; type: string; q: number }>) => {
  const { bmp, type, q } = e.data;
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await c.convertToBlob({ type, quality: q });
    c.width = c.height = 0;
    self.postMessage({ blob });
  } catch (err) {
    bmp.close();
    self.postMessage({ error: String(err) });
  }
};
