import { Capacitor, registerPlugin } from '@capacitor/core';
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
    layers: { id: number; w: number; h: number; rect: number[] }[];
    field?: { id: number; gw: number; gh: number; cell: number };
  }): Promise<{ path: string; ms: { wait: number; gpu: number; jpeg: number } }>;
}
const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<Api>('PhotoSave') : null;
const channel = () => (window as unknown as { leoBytes?: { postMessage(b: ArrayBuffer): void } }).leoBytes;

/** A change (signed, RGB, −255…255) worked out at w × h, lying on `rect` (x, y, w, h) of the photo. */
export interface ChangeLayer { data: Int16Array; w: number; h: number; rect: [number, number, number, number] }

let broken = false;
export const nativePhotoSave = () => !!Native && !!channel() && !broken && localStorage.getItem('orion.nativePhoto') !== '0';

let seq = 0;
function send(b: ArrayBufferView): number {
  const id = ++seq;
  const a = new Uint8Array(4 + b.byteLength);
  new DataView(a.buffer).setInt32(0, id, true);
  a.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), 4);
  channel()!.postMessage(a.buffer);
  return id;
}

export async function openPhoto(file: Blob) {
  await Native!.open({ file: send(new Uint8Array(await file.arrayBuffer())) });
}

/** The finished JPEG. Throws when native can't (noted; the rest of the session saves the web way). */
export async function composePhoto(width: number, height: number, layers: ChangeLayer[], field: Liquify | null): Promise<Blob> {
  const r = await Native!.save({
    width,
    height,
    quality: 95,
    layers: layers.map((l) => ({ id: send(l.data), w: l.w, h: l.h, rect: l.rect })),
    field: field ? { id: send(field.d), gw: field.gw, gh: field.gh, cell: field.cell } : undefined,
  });
  console.info(`Leo: foto guardada en nativo (espera ${r.ms.wait}, GPU ${r.ms.gpu}, JPEG ${r.ms.jpeg} ms)`);
  return (await fetch(Capacitor.convertFileSrc(r.path))).blob();
}

export function photoSaveFailed(e: unknown) {
  broken = true;
  noteEngine('photo:save', 'web', `native save failed: ${String(e)}`);
  void Native?.cancel().catch(() => {});
}
