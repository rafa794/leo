import { MAIN_TRACK, useEditor } from '../store/editor';
import { isMediaClip, isTextClip, type MediaClip } from '../types';
import { syncTasks } from './busy';
import { newCanvas } from './canvas';
import { eraseOnCanvas, replacePicture, sourceFrame, warmupEraser } from './objectRemoval';
import { expandFillNative } from './nativeAi';
import { isNative } from './platform';

/**
 * «Ampliar con IA» (photos): the picture gets a new shape (or simply more room) and the new borders are filled by
 * LaMa, the same model as «Borrar con IA». Works in 512 px tiles, from the photo's edge outwards, so every tile sees
 * real (or already filled) picture next to it; big photos are worked on a copy ≤ WORK_LONG px and only the new
 * borders are pasted back, enlarged, around the untouched full-size original. Best with simple backgrounds (sky,
 * walls, grass, sand): LaMa continues textures, it does not invent new objects.
 */

export type ExpandRatio = 'free' | '9:16' | '16:9' | '1:1' | '4:3' | '4:5';
export const EXPAND_RATIOS: [ExpandRatio, string, number | null][] = [
  ['free', 'Libre', null],
  ['9:16', '9:16', 9 / 16],
  ['16:9', '16:9', 16 / 9],
  ['1:1', '1:1', 1],
  ['4:3', '4:3', 4 / 3],
  ['4:5', '4:5', 4 / 5],
];
export const TILE = 512;
/** Long side of the copy the model works on (more = slower and no better: LaMa sees 512 px at a time). */
export const WORK_LONG = 1600;
/** Largest result (long side), so phones never run out of memory. */
export const MAX_LONG = 8000;

export interface ExpandLayout {
  /** new picture size */
  W: number;
  H: number;
  /** where the original goes inside it */
  x: number;
  y: number;
}

/**
 * New size for a `w`×`h` photo: the smallest canvas of `ratio` that holds it (or the same shape when 'free'), then
 * `extra` (0…1) more on every side. The photo is centred. Capped at MAX_LONG.
 */
export function expandLayout(w: number, h: number, ratio: number | null, extra: number): ExpandLayout {
  let W = w;
  let H = h;
  if (ratio) {
    if (w / h < ratio) W = h * ratio;
    else H = w / ratio;
  }
  W *= 1 + extra;
  H *= 1 + extra;
  const cap = Math.min(1, MAX_LONG / Math.max(W, H));
  // the cap shrinks only the added room, never below the photo itself
  W = Math.max(w, Math.round(W * cap));
  H = Math.max(h, Math.round(H * cap));
  return { W, H, x: Math.round((W - w) / 2), y: Math.round((H - h) / 2) };
}

export interface Win {
  x: number;
  y: number;
}

/**
 * The TILE×TILE windows (in a W×H picture whose known part is the box) that cover every unknown pixel, nearest to
 * the box first. Windows overlap by a quarter, so each one sees what the previous ones filled.
 */
export function expandTiles(W: number, H: number, box: { x: number; y: number; w: number; h: number }, tile = TILE): Win[] {
  const T = Math.min(tile, W, H);
  const step = Math.max(1, Math.floor(T * 0.75));
  const pos = (n: number) => {
    const out: number[] = [];
    for (let p = 0; ; p += step) {
      if (p + T >= n) {
        out.push(Math.max(0, n - T));
        break;
      }
      out.push(p);
    }
    return [...new Set(out)];
  };
  const wins: (Win & { d: number })[] = [];
  for (const y of pos(H))
    for (const x of pos(W)) {
      const inside = x >= box.x && y >= box.y && x + T <= box.x + box.w && y + T <= box.y + box.h;
      if (inside) continue;
      // distance from the window's centre to the box (0 = touching it)
      const cx = x + T / 2;
      const cy = y + T / 2;
      const dx = Math.max(box.x - cx, 0, cx - (box.x + box.w));
      const dy = Math.max(box.y - cy, 0, cy - (box.y + box.h));
      wins.push({ x, y, d: Math.hypot(dx, dy) });
    }
  wins.sort((a, b) => a.d - b.d);
  return wins.map(({ x, y }) => ({ x, y }));
}

/** Fills everything outside `box` of `canvas` (in place), tile by tile. */
async function fillOutside(canvas: HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }, signal: AbortSignal, progress: (p: number) => void) {
  const W = canvas.width;
  const H = canvas.height;
  const known = new Uint8Array(W * H);
  for (let y = box.y; y < box.y + box.h; y++) known.fill(1, y * W + box.x, y * W + box.x + box.w);
  const ctx = canvas.getContext('2d')!;
  // Android with LaMa on the GPU: every window in one native call (no bridge trip per window; S22 12.8 → see hand-over)
  if (isNative && W >= TILE && H >= TILE) {
    await warmupEraser('high');
    const img = ctx.getImageData(0, 0, W, H);
    const out = await expandFillNative(img.data, W, H, box, signal, progress);
    if (out) {
      img.data.set(out);
      ctx.putImageData(img, 0, 0);
      return progress(1);
    }
  }
  const wins = expandTiles(W, H, box);
  const T = Math.min(TILE, W, H);
  for (let i = 0; i < wins.length; i++) {
    if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
    const { x, y } = wins[i];
    const mask = new Uint8Array(T * T);
    let any = false;
    for (let r = 0; r < T; r++)
      for (let c = 0; c < T; c++)
        if (!known[(y + r) * W + x + c]) {
          mask[r * T + c] = 255;
          any = true;
        }
    if (!any) continue;
    const tile = new OffscreenCanvas(T, T);
    const tctx = tile.getContext('2d')!;
    tctx.drawImage(canvas, x, y, T, T, 0, 0, T, T);
    // the new borders are empty (alpha 0): make them opaque first, or the canvas drops the fill's colour
    // (premultiplied) and everything away from the photo comes out black
    const pre = tctx.getImageData(0, 0, T, T);
    for (let k = 0; k < mask.length; k++) if (mask[k]) pre.data[k * 4 + 3] = 255;
    tctx.putImageData(pre, 0, 0);
    await eraseOnCanvas(tile, mask, 'high', (p) => progress((i + p) / wins.length));
    // paste back only the pixels that were unknown (the real photo stays exactly as it was)
    const got = tctx.getImageData(0, 0, T, T);
    const cur = ctx.getImageData(x, y, T, T);
    for (let k = 0; k < mask.length; k++)
      if (mask[k]) {
        const j = k * 4;
        cur.data[j] = got.data[j];
        cur.data[j + 1] = got.data[j + 1];
        cur.data[j + 2] = got.data[j + 2];
        cur.data[j + 3] = 255;
        known[(y + ((k / T) | 0)) * W + x + (k % T)] = 1;
      }
    ctx.putImageData(cur, x, y);
    progress((i + 1) / wins.length);
  }
}

/* ---------------- job ---------------- */

interface ExpandJob {
  clipId: string;
  progress: number;
  ctrl: AbortController;
}
const jobs = new Map<string, ExpandJob>();
const listeners = new Set<() => void>();
const emit = () => {
  listeners.forEach((f) => f());
  syncTasks('expand', 'Ampliando con IA', [...jobs.values()].map((j) => ({ id: j.clipId, progress: j.progress, cancel: () => cancelExpand(j.clipId) })));
};
export const onExpandJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const expandJob = (clipId: string) => jobs.get(clipId);
export const cancelExpand = (clipId: string) => jobs.get(clipId)?.ctrl.abort();

export async function expandPhotoClip(clipId: string, ratio: number | null, extra: number) {
  const s0 = useEditor.getState();
  const clip = s0.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && s0.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || jobs.has(clipId)) return;
  if (media.kind !== 'image' || media.animated) return s0.setStatus('Solo se pueden ampliar fotos');
  const job: ExpandJob = { clipId, progress: 0, ctrl: new AbortController() };
  jobs.set(clipId, job);
  emit();
  try {
    const src = await sourceFrame(clip, media, s0.time);
    const w = src.width;
    const h = src.height;
    const L = expandLayout(w, h, ratio, extra);
    if (L.W === w && L.H === h) return s0.setStatus('La foto ya tiene esa forma: sube «Más espacio»');
    // the model's working copy
    const k = Math.min(1, WORK_LONG / Math.max(L.W, L.H));
    const work = newCanvas(Math.max(1, Math.round(L.W * k)), Math.max(1, Math.round(L.H * k)));
    const box = { x: Math.round(L.x * k), y: Math.round(L.y * k), w: Math.round(w * k), h: Math.round(h * k) };
    box.w = Math.min(box.w, work.width - box.x);
    box.h = Math.min(box.h, work.height - box.y);
    const wctx = work.getContext('2d')!;
    wctx.imageSmoothingQuality = 'high';
    wctx.drawImage(src, box.x, box.y, box.w, box.h);
    await fillOutside(work, box, job.ctrl.signal, (p) => {
      job.progress = p * 0.95;
      emit();
    });
    // full size: the filled copy enlarged underneath, the untouched photo on top
    const out = newCanvas(L.W, L.H);
    const octx = out.getContext('2d')!;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(work, 0, 0, L.W, L.H);
    octx.drawImage(src, L.x, L.y);
    work.width = work.height = 0;

    const st = useEditor.getState();
    const isBase = clip.trackId === MAIN_TRACK && st.settings.mode === 'photo';
    const { width: CW, height: CH } = st.settings;
    const kc = Math.min(CW / media.width, CH / media.height); // canvas px per picture px (keeps «Cambiar tamaño»)
    const patch: Partial<MediaClip> = { crop: undefined };
    if (isBase) Object.assign(patch, { transform: { x: 0, y: 0, scale: 1, rotation: 0 }, flipX: false, flipY: false, keyframes: undefined });
    const before = st.clips;
    await replacePicture(clipId, media, out, 'ampliada', 'Foto ampliada con IA', false, patch, true);
    if (!isBase) return;
    // base photo: the canvas takes the new shape, layers above stay on the same spot of the photo
    const NW = Math.max(16, Math.round(L.W * kc));
    const NH = Math.max(16, Math.round(L.H * kc));
    const ox = (CW - w * kc) / 2;
    const oy = (CH - h * kc) / 2;
    const move = (px: number, py: number) => ({ x: px - ox + L.x * kc, y: py - oy + L.y * kc });
    const s = useEditor.getState();
    const clips = s.clips.map((c) => {
      if (c.id === clipId || !before.some((b) => b.id === c.id)) return c;
      if (isTextClip(c)) {
        const p = move(c.style.x * CW, c.style.y * CH);
        return { ...c, style: { ...c.style, x: p.x / NW, y: p.y / NH, fontSize: (c.style.fontSize * CH) / NH } };
      }
      if (!isMediaClip(c) || c.type === 'audio') return c;
      const m = s.media.find((x) => x.id === c.mediaId);
      const p = move(CW / 2 + c.transform.x * CW, CH / 2 + c.transform.y * CH);
      const fitOld = m ? Math.min(CW / m.width, CH / m.height) : 1;
      const fitNew = m ? Math.min(NW / m.width, NH / m.height) : 1;
      return { ...c, transform: { ...c.transform, x: p.x / NW - 0.5, y: p.y / NH - 0.5, scale: (c.transform.scale * fitOld) / fitNew } };
    });
    useEditor.setState((x) => ({ clips, settings: { ...x.settings, width: NW, height: NH } }));
  } catch (e) {
    if (!job.ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo ampliar la foto');
  } finally {
    jobs.delete(clipId);
    emit();
  }
}
