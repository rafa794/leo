/**
 * «Borrar en vídeo» helpers (pure, unit-tested). The video job itself is `eraseInVideo` in objectRemoval.ts.
 *
 * LaMa costs ~0.3–1 s per frame on a laptop CPU and several seconds on a phone, so frames that barely change around
 * the painted area reuse the last result instead of running the model again (a logo over a steady shot: most frames).
 */

/** Phones without a usable GPU: only clips up to this long (seconds of source footage), ~10 s a filled frame on the S22. */
export const PHONE_MAX_SECONDS = 8;
/** Phones that fill on the GPU (native job, EraseVideo.java): ~0.2 s a frame when everything moves, so 30 s ≈ 3 min at worst. */
export const PHONE_GPU_MAX_SECONDS = 30;
/** Native job: LaMa's side when few frames need a fill (the same as photos). */
export const STILL_SIDE = 512;
/** Native job, moving video: LaMa's side for a crop this big. Speed first there (proposed to him, 19 Dec 2026). */
export const fillSide = (crop: number) => (crop <= 640 ? 256 : 384);
/** Mean per-channel difference (0–255) under which a frame reuses the previous fill. */
export const REUSE_THRESHOLD = 4;

/**
 * Mean absolute RGB difference between two RGBA buffers of the same size, read every `step`-th pixel (fast enough to
 * run on every frame). Only pixels where `region` is set count (the painted area and its surroundings).
 */
export function regionChange(a: Uint8ClampedArray, b: Uint8ClampedArray, region: Uint8Array, step = 3): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < region.length; i += step) {
    if (!region[i]) continue;
    const j = i * 4;
    sum += Math.abs(a[j] - b[j]) + Math.abs(a[j + 1] - b[j + 1]) + Math.abs(a[j + 2] - b[j + 2]);
    n += 3;
  }
  return n ? sum / n : 0;
}

/** Can this device erase a clip that uses `seconds` of footage? Phones: short clips only (longer ones on the GPU). */
export const videoEraseAllowed = (seconds: number, phone: boolean, gpu = false) => !phone || seconds <= (gpu ? PHONE_GPU_MAX_SECONDS : PHONE_MAX_SECONDS) + 0.01;
