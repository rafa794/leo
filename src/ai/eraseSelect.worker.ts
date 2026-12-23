/// <reference lib="webworker" />
/**
 * Borrar › «Tocar objeto» / «Lazo»: the colour work, off the page. It gets a small copy of the part of the picture that
 * matters (an ImageBitmap, already scaled down) and answers with the pick as a small red picture (ImageBitmap) to be
 * drawn, enlarged, over the mask. The page never runs a loop over the photo's pixels (28 MP froze it for 12 s–1 min).
 */
import { lassoColours, tapRegion } from '../lib/lassoPick';

type Msg =
  | { id: number; kind: 'tap'; bmp: ImageBitmap; tx: number; ty: number; maxArea: number; r: number; growBy: number }
  | { id: number; kind: 'lasso'; bmp: ImageBitmap; pts: number[]; lineWidth: number; growBy: number }
  | { id: number; kind: 'combine'; masks: { data: Uint8Array; w: number; h: number }[]; crop: { x: number; y: number; w: number; h: number; W: number; H: number } };

/** the last loop (its pixels), for 'combine' */
let last: { loop: Uint8Array; w: number; h: number; area: number } | null = null;

function pixels(bmp: ImageBitmap) {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return g.getImageData(0, 0, c.width, c.height).data;
}

/** a pick as a red picture (what the mask shows), or null when empty */
function red(m: Uint8Array, w: number, h: number): ImageBitmap | null {
  const img = new ImageData(w, h);
  const d = new Uint32Array(img.data.buffer);
  const RED = new Uint32Array(new Uint8Array([255, 40, 80, 255]).buffer)[0];
  let any = false;
  for (let i = 0; i < m.length; i++) if (m[i]) (d[i] = RED, any = true);
  if (!any) return null;
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c.transferToImageBitmap();
}

function reply(id: number, bmp: ImageBitmap | null, extra: Record<string, unknown> = {}) {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id, bmp, ...extra }, bmp ? [bmp] : []);
}

self.onmessage = (e: MessageEvent<Msg>) => {
  const q = e.data;
  try {
    if (q.kind === 'tap') {
      const w = q.bmp.width, h = q.bmp.height;
      const m = tapRegion(pixels(q.bmp), w, h, q.tx, q.ty, q.maxArea, q.r);
      return reply(q.id, m ? red(m, w, h) : null);
    }
    if (q.kind === 'lasso') {
      const w = q.bmp.width, h = q.bmp.height;
      const px = pixels(q.bmp);
      // the loop's pixels, a little wider (edges / shadows stay in)
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d', { willReadFrequently: true })!;
      const path = new Path2D();
      for (let i = 0; i < q.pts.length; i += 2) (i ? path.lineTo(q.pts[i], q.pts[i + 1]) : path.moveTo(q.pts[i], q.pts[i + 1]));
      path.closePath();
      g.fillStyle = g.strokeStyle = '#fff';
      g.lineWidth = q.lineWidth;
      g.fill(path);
      g.stroke(path);
      const a = g.getImageData(0, 0, w, h).data;
      const loop = new Uint8Array(w * h);
      let area = 0;
      for (let i = 0; i < loop.length; i++) if (a[i * 4 + 3]) (loop[i] = 1, area++);
      last = { loop, w, h, area };
      // the surroundings: colours ON the loop line (at most ~64 different ones: the map is pixels × colours)
      const ring: number[][] = [];
      const seen = new Set<number>();
      const n = q.pts.length / 2, step = Math.max(1, Math.floor(n / 96));
      for (let i = 0; i < n; i += step) {
        const x = Math.round(Math.min(w - 1, Math.max(0, q.pts[2 * i]))), y = Math.round(Math.min(h - 1, Math.max(0, q.pts[2 * i + 1])));
        const j = (y * w + x) * 4;
        const key = ((px[j] >> 3) << 10) | ((px[j + 1] >> 3) << 5) | (px[j + 2] >> 3);
        if (seen.has(key)) continue;
        seen.add(key);
        ring.push([px[j], px[j + 1], px[j + 2]]);
      }
      const m = lassoColours(px, w, h, loop, ring, q.growBy);
      return reply(q.id, m ? red(m, w, h) : null);
    }
    // the AI's masks (whole picture, small) inside the last loop; null when that is no better than the loop itself
    const L = last;
    if (!L) return reply(q.id, null);
    const { crop } = q;
    const pick = new Uint8Array(L.w * L.h);
    let n = 0;
    for (const mk of q.masks)
      for (let y = 0; y < L.h; y++) {
        const my = Math.min(mk.h - 1, Math.floor(((crop.y + ((y + 0.5) * crop.h) / L.h) / crop.H) * mk.h)) * mk.w;
        for (let x = 0; x < L.w; x++) {
          const i = y * L.w + x;
          if (pick[i] || !L.loop[i]) continue;
          const mx = Math.min(mk.w - 1, Math.floor(((crop.x + ((x + 0.5) * crop.w) / L.w) / crop.W) * mk.w));
          if (mk.data[my + mx] > 127) (pick[i] = 1, n++);
        }
      }
    if (n < L.area * 0.08 || n > L.area * 0.92) return reply(q.id, null);
    return reply(q.id, red(pick, L.w, L.h));
  } catch (err) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id: q.id, error: String(err) });
  }
};
