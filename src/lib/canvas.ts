/** Small canvas helpers shared by the editors and the image passes. */

/** A new w × h canvas (sizes are set as given: the browser truncates fractions). */
export function newCanvas(w = 1, h = 1) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * A copy of `src` (same size and pixels). `readBack`: a CPU-backed copy for pictures that are read back many times
 * (on Android a GPU canvas makes every getImageData a slow readback).
 */
export function copyCanvas(src: HTMLCanvasElement | HTMLImageElement | ImageBitmap, readBack = false) {
  const c = newCanvas(src.width, src.height);
  (readBack ? c.getContext('2d', { willReadFrequently: true }) : c.getContext('2d'))!.drawImage(src, 0, 0);
  return c;
}

/** The canvas as an image file (null when the browser can't encode it). */
export const canvasBlob = (c: HTMLCanvasElement, type = 'image/png', quality?: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
