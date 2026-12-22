import { Capacitor, registerPlugin } from '@capacitor/core';
import { freeHands } from './hands';
import { noteEngine } from './engineLog';
import type { Liquify } from './liquify';

/**
 * Android: the full-size half of Retrato / Maquillaje's save (PhotoSave.java). The page sends the photo's file, what changed on a
 * small copy and the shape field; the JPEG comes back as a file. Pixels travel as binary messages (`leoBytes`).
 */
interface Api {
  open(o: { file: number }): Promise<void>;
  cancel(): Promise<void>;
  save(o: {
    width: number;
    height: number;
    quality: number;
    /** a see-through photo stays PNG */
    png?: boolean;
    layers: { id: number; w: number; h: number; rect: number[] }[];
    field?: { id: number; gw: number; gh: number; cell: number };
  }): Promise<{ path: string; ms: { wait: number; gpu: number; jpeg: number } }>;
  encodeOpen(o: { width: number; height: number; band: number; png: boolean }): Promise<void>;
  encodeBand(o: { i: number; id?: number }): Promise<void>;
  encodeEnd(o: { quality: number }): Promise<{ path: string; ms: number }>;
}
const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<Api>('PhotoSave') : null;
const channel = () => (window as unknown as { leoBytes?: { postMessage(b: ArrayBuffer): void } }).leoBytes;

/** A change (signed, RGB, −255…255) worked out at w × h, lying on `rect` (x, y, w, h) of the photo. */
export interface ChangeLayer { data: Int16Array; w: number; h: number; rect: [number, number, number, number] }

let broken = false;
export const nativePhotoSave = () => !!Native && !!channel() && !broken && localStorage.getItem('orion.nativePhoto') !== '0';

let seq = 0;
let encoding: Promise<unknown> = Promise.resolve();
/**
 * A finished canvas → PNG / JPEG file, compressed by the phone's cores (photoencode.cpp); same pixels as `toBlob`, which
 * takes ~10 s for a 28 MP PNG on one core. Null = not here or it failed (the canvas is untouched: encode it the web way).
 */
export async function encodeOnPhone(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  const png = type === 'image/png';
  if (!nativePhotoSave() || (!png && type !== 'image/jpeg') || canvas.width * canvas.height < 4_000_000) return null;
  const run = encoding.then(async () => {
    const { width: w, height: h } = canvas, BAND = 512;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    await Native!.encodeOpen({ width: w, height: h, band: BAND, png });
    const way = new Set<Promise<void>>();
    let failed: unknown = null;
    for (let i = 0; i * BAND < h && !failed; i++) {
      await freeHands();
      const d = ctx.getImageData(0, i * BAND, w, Math.min(BAND, h - i * BAND)).data;
      // an empty band (most of a drawing) isn't worth sending
      const q = png ? new Uint32Array(d.buffer) : null;
      let k = 0;
      if (q) while (k < q.length && !q[k]) k++;
      const one: Promise<void> = Native!.encodeBand({ i, id: q && k === q.length ? undefined : send(d) }).catch((e) => void (failed = e)).finally(() => way.delete(one));
      way.add(one);
      if (way.size >= 4) await Promise.race(way);
    }
    await Promise.all(way);
    if (failed) throw failed;
    const r = await Native!.encodeEnd({ quality: Math.round(quality * 100) });
    return (await fetch(Capacitor.convertFileSrc(r.path))).blob();
  });
  encoding = run.catch(() => null);
  try {
    const b = await run;
    return b && new Blob([b], { type });
  } catch (e) {
    void Native?.cancel().catch(() => {});
    noteEngine('photo:encode', 'web', `native encode failed: ${String(e)}`);
    return null;
  }
}

/** Bytes to native as one binary message; native takes them by the returned id (PhotoSave.takeBytes). */
export function sendBytes(b: ArrayBufferView): number | null {
  return Native && channel() ? send(b) : null;
}
function send(b: ArrayBufferView): number {
  const id = ++seq;
  const a = new Uint8Array(4 + b.byteLength);
  new DataView(a.buffer).setInt32(0, id, true);
  a.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), 4);
  channel()!.postMessage(a.buffer);
  return id;
}

/**
 * Big bytes in 2 MB parts with a pause between them (Luz's layer, ~23 MB as one message, held the page ~80 ms on the
 * S22 right after Retrato closed); native joins them under the returned id (PhotoSave's listener).
 */
async function sendParts(b: ArrayBufferView): Promise<number> {
  const src = new Uint8Array(b.buffer, b.byteOffset, b.byteLength), P = 2 << 20;
  if (src.length <= P) return send(b);
  const id = ++seq;
  for (let o = 0; o < src.length; o += P) {
    const n = Math.min(P, src.length - o), a = new Uint8Array(12 + n), v = new DataView(a.buffer);
    v.setInt32(0, -id, true);
    v.setInt32(4, src.length, true);
    v.setInt32(8, o, true);
    a.set(src.subarray(o, o + n), 12);
    channel()!.postMessage(a.buffer);
    await new Promise((res) => setTimeout(res, 0));
  }
  return id;
}

export async function openPhoto(file: Blob) {
  await Native!.open({ file: send(new Uint8Array(await file.arrayBuffer())) });
}

/** The finished JPEG. Throws when native can't (noted; the rest of the session saves the web way). */
export async function composePhoto(width: number, height: number, layers: ChangeLayer[], field: Liquify | null, png = false): Promise<Blob> {
  const ids: number[] = [];
  for (const l of layers) ids.push(await sendParts(l.data));
  const fid = field ? await sendParts(field.d) : 0;
  const r = await Native!.save({
    width,
    height,
    quality: 95,
    png,
    layers: layers.map((l, i) => ({ id: ids[i], w: l.w, h: l.h, rect: l.rect })),
    field: field ? { id: fid, gw: field.gw, gh: field.gh, cell: field.cell } : undefined,
  });
  console.info(`Leo: foto guardada en nativo (espera ${r.ms.wait}, GPU ${r.ms.gpu}, JPEG ${r.ms.jpeg} ms)`);
  return (await fetch(Capacitor.convertFileSrc(r.path))).blob();
}

export function photoSaveFailed(e: unknown) {
  broken = true;
  noteEngine('photo:save', 'web', `native save failed: ${String(e)}`);
  void Native?.cancel().catch(() => {});
}
