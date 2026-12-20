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

/**
 * The pixels of canvases that never change after they are made, kept beside them: reading a canvas somebody has just drawn on
 * costs ~10–20 ms on phones, even a software one.
 */
const known = new WeakMap<HTMLCanvasElement, Uint8ClampedArray<ArrayBuffer>>();
export const knownPixels = (c: HTMLCanvasElement) => known.get(c);
/** All the pixels of a canvas that won't change (read once). */
export function stillPixels(c: HTMLCanvasElement): Uint8ClampedArray<ArrayBuffer> {
  let d = known.get(c);
  if (!d || d.length !== c.width * c.height * 4) known.set(c, (d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data));
  return d;
}
/** A software canvas with these pixels. `still`: it won't be drawn on, so they stay known. */
export function canvasOf(d: Uint8ClampedArray<ArrayBuffer>, w: number, h: number, still = false): HTMLCanvasElement {
  const c = newCanvas(w, h);
  c.getContext('2d', { willReadFrequently: true })!.putImageData(new ImageData(d, w, h), 0, 0);
  if (still) known.set(c, d);
  return c;
}
