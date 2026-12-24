/// <reference lib="webworker" />
/**
 * Borrar › «Tocar objeto» / «Lazo»: the colour work, off the page. It gets a small copy of the part of the picture that
 * matters (an ImageBitmap, already scaled down) and answers with the pick as a small red picture (ImageBitmap) to be
 * drawn, enlarged, over the mask. The page never runs a loop over the photo's pixels (28 MP froze it for 12 s–1 min).
 */
import { lassoColours, tapRegion } from '../lib/lassoPick';

type Msg =
  | { id: number; kind: 'tap'; bmp: ImageBitmap; tx: number; ty: number; maxArea: number; r: number; growBy: number }
  | { id: number; kind: 'lasso'; bmp: ImageBitmap; pts: number[]; lineWidth: number; growBy: number };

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
      for (let i = 0; i < loop.length; i++) if (a[i * 4 + 3]) loop[i] = 1;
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
  } catch (err) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id: q.id, error: String(err) });
  }
};
