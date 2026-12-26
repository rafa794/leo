import { screenOf, screenOfUrl, settledUrl, shapeChanged } from './draftPicture';
import { create } from 'zustand';
import { MAIN_TRACK, useEditor } from '../store/editor';
import { isMediaClip, isTextClip, type Clip, type Geo, type MediaClip, type MediaItem } from '../types';
import { bakeGeometry, identityGeo, isIdentity, orientedSize, resultToSource, sourceToResult } from './geometry';
import { encodePicture, pictureSoon } from './objectRemoval';

/**
 * The desktop photo editor's tools (like BeFunky / Fotor on the web): a column of groups on the left, each with a
 * list of tools; a tool opens its own panel. Tools that change the picture itself (crop, adjustment brush…) are
 * "modes" with ✓ Aplicar / ✗ Cancelar; looks (adjust, filters…) apply live.
 */

export type PhotoGroup = 'edit' | 'adjust' | 'retouch' | 'erase' | 'cutout' | 'looks' | 'frames' | 'stickers' | 'text' | 'textures' | 'draw' | 'media' | 'search';
export type PhotoTool = 'crop' | 'straighten' | 'resize' | 'adjust' | 'levels' | 'curves' | 'replace' | 'brush' | 'upscale' | 'bg' | 'mask' | 'canvas' | 'lienzo' | 'integrate' | 'rotate' | 'expand' | null;

interface PhotoUi {
  group: PhotoGroup;
  tool: PhotoTool;
  /** "Comparar": the original picture is shown while held */
  compare: boolean;
  /** before / after divider (Mejorar): where it is across the visible photo, 0 (left) … 1 (right); null = off */
  split: number | null;
}
export const usePhotoUi = create<PhotoUi>(() => ({ group: 'edit', tool: null, compare: false, split: null }));

export const openPhotoTool = (tool: PhotoTool, group?: PhotoGroup) => usePhotoUi.setState((s) => ({ tool, group: group ?? s.group }));
/**
 * A "mode" tool (Recortar, Enderezar, Pincel de ajustes) registers how to keep its work: there is no «Aplicar», leaving
 * the tool (back, ✕, another tool) keeps it — ⌘Z in the project takes it back.
 */
let modeFinish: (() => Promise<void> | void) | null = null;
export const setModeFinish = (fn: (() => Promise<void> | void) | null) => {
  modeFinish = fn;
};
/** Leaves the open photo tool, keeping a mode's work first. */
export const closePhotoTool = (): Promise<void> => {
  const f = modeFinish;
  modeFinish = null;
  if (!f) {
    usePhotoUi.setState({ tool: null });
    return Promise.resolve();
  }
  return Promise.resolve(f()).finally(() => usePhotoUi.setState({ tool: null }));
};

/** The base picture of the photo project (main track). */
export const baseClip = (clips: Clip[] = useEditor.getState().clips) => clips.find((c) => c.trackId === MAIN_TRACK && isMediaClip(c)) as MediaClip | undefined;

/** React: the target's id (re-renders when the selection changes). */
export const usePhotoTargetId = () =>
  useEditor((s) => {
    const sel = s.selectedIds.length === 1 ? s.clips.find((c) => c.id === s.selectedIds[0]) : undefined;
    if (sel && isMediaClip(sel) && sel.type === 'image') return sel.id;
    return baseClip(s.clips)?.id;
  });

export { fixedOnViewer } from './photoLayers';

export async function loadPicture(from: string) {
  const url = await settledUrl(from); // (a picture still being written: its real file)
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo leer la imagen'));
    img.src = url;
  });
}

/**
 * The photo as a w × h bitmap, decoded and shrunk OFF the main thread (from its file: on Android's WebView
 * createImageBitmap of an <img> runs on the main thread, ~170 ms for 9 MP). null = couldn't: draw the <img>.
 */
export async function smallPicture(from: string, w: number, h: number): Promise<ImageBitmap | null> {
  try {
    const blob = await (await fetch(await settledUrl(from))).blob();
    return await createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(w)), resizeHeight: Math.max(1, Math.round(h)), resizeQuality: 'high' });
  } catch {
    return null;
  }
}

/** What a tool can look at at once: the screen copy while the tool before is still writing the photo, else the photo.
 *  Only for previews and measuring: what must be full size awaits `loadPicture`. */
export async function seenPicture(from: string): Promise<{ img: CanvasImageSource; w: number; h: number }> {
  const s = screenOfUrl(from);
  if (s) return { img: s, w: s.width, h: s.height };
  const i = await loadPicture(from);
  return { img: i, w: i.naturalWidth, h: i.naturalHeight };
}

/* ---------- Recortar y enderezar ---------- */

/** Where a crop starts from: the picture before any earlier crop, and the settings used then. */
export function cropStart(clip: MediaClip): { media: MediaItem; geo: Geo } | null {
  const s = useEditor.getState();
  const from = clip.cropFrom && s.media.find((m) => m.id === clip.cropFrom!.mediaId);
  if (from) return { media: from, geo: structuredClone(clip.cropFrom!.geo) };
  const media = s.media.find((m) => m.id === clip.mediaId);
  if (!media?.width || !media.height) return null;
  const g = identityGeo(media.width, media.height);
  // the base photo's own turn / mirror (from the old "Imagen" panel) goes into the crop
  if (clip.trackId === MAIN_TRACK) {
    const r = clip.transform.rotation || 0;
    const q = Math.round(r / 90);
    g.rot90 = ((q % 4) + 4) % 4;
    g.angle = Math.max(-45, Math.min(45, r - q * 90));
    g.flipX = !!clip.flipX;
    g.flipY = !!clip.flipY;
    const o = orientedSize(media.width, media.height, g.rot90);
    g.rect = { cx: 0, cy: 0, w: o.w, h: o.h };
  }
  return { media, geo: g };
}

/**
 * Bakes crop / straighten / turn / mirror / perspective into a new picture (one undo step). For the base photo the
 * canvas takes the new shape, and the layers above keep their place on the picture.
 */
export async function applyGeometry(clipId: string, geo: Geo, done = 'Foto recortada') {
  const s0 = useEditor.getState();
  const clip = s0.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const start = clip && cropStart(clip);
  if (!clip || !start) return;
  const { media: src } = start;
  const cur = s0.media.find((m) => m.id === clip.mediaId);
  if (!cur) return;
  const prevGeo = clip.cropFrom?.geo ?? identityGeo(src.width, src.height);
  const isBase = clip.trackId === MAIN_TRACK && s0.settings.mode === 'photo';
  // nothing to do (e.g. opened the crop and pressed ✓): only undo an earlier crop if there was one
  if (isIdentity(geo, src.width, src.height)) {
    if (!clip.cropFrom) return;
  }
  // on screen at once, the full-size one after (of a picture the tool before may still be writing)
  const seen: CanvasImageSource = screenOf(src) ?? (await loadPicture(src.url));
  const shown = bakeGeometry(seen, src.width, src.height, geo, Math.min(1, 1920 / Math.max(src.width, src.height)));
  const out = { width: Math.max(1, Math.round(geo.rect.w)), height: Math.max(1, Math.round(geo.rect.h)) };
  const type = /\.png$/i.test(cur.name) ? 'image/png' : 'image/jpeg';
  const make = async () => encodePicture(bakeGeometry(await loadPicture(src.url), src.width, src.height, geo), type, 0.95, true);
  const { width: W, height: H } = s0.settings;
  // canvas pixels per picture pixel (keeps an earlier "Cambiar tamaño")
  const k = Math.min(W / cur.width, H / cur.height);
  const patch: Partial<MediaClip> = { cropFrom: { mediaId: src.id, geo: structuredClone(geo) }, crop: undefined };
  if (isBase) Object.assign(patch, { transform: { x: 0, y: 0, scale: 1, rotation: 0 }, flipX: false, flipY: false, keyframes: undefined });
  const before = useEditor.getState().clips;
  const made = await pictureSoon(clipId, cur, shown, out.width, out.height, type, 'recortada', done, make, patch);
  shapeChanged(made.id);
  if (!isBase) return;
  const NW = Math.max(16, Math.round(out.width * k));
  const NH = Math.max(16, Math.round(out.height * k));
  // the layers above stay on the same spot of the picture (perspective left out)
  const kOld = k;
  const oldBox = { w: cur.width * kOld, h: cur.height * kOld };
  const ox = (W - oldBox.w) / 2;
  const oy = (H - oldBox.h) / 2;
  const turn = geo.angle - prevGeo.angle + (geo.rot90 - prevGeo.rot90) * 90;
  const move = (px: number, py: number) => {
    const inOld = { x: (px - ox) / kOld, y: (py - oy) / kOld }; // old result's pixels
    const p = sourceToResult(geo, src.width, src.height, resultToSource(prevGeo, src.width, src.height, inOld));
    return { x: p.x * k, y: p.y * k };
  };
  const st = useEditor.getState();
  const clips = st.clips.map((c) => {
    if (c.id === clipId || !before.some((b) => b.id === c.id)) return c;
    if (isTextClip(c)) {
      const p = move(c.style.x * W, c.style.y * H);
      return { ...c, style: { ...c.style, x: p.x / NW, y: p.y / NH, fontSize: (c.style.fontSize * H) / NH, rotation: (c.style.rotation ?? 0) + turn } };
    }
    if (!isMediaClip(c) || c.type === 'audio') return c;
    const m = st.media.find((x) => x.id === c.mediaId);
    const p = move(W / 2 + c.transform.x * W, H / 2 + c.transform.y * H);
    const fitOld = m ? Math.min(W / m.width, H / m.height) : 1;
    const fitNew = m ? Math.min(NW / m.width, NH / m.height) : 1;
    return { ...c, transform: { ...c.transform, x: p.x / NW - 0.5, y: p.y / NH - 0.5, scale: (c.transform.scale * fitOld) / fitNew, rotation: c.transform.rotation + turn } };
  });
  useEditor.setState((s) => ({ clips, settings: { ...s.settings, width: NW, height: NH } }));
}

/** Quick turn by 90° (photo base: the canvas turns too). */
export async function turnPhoto(clipId: string, dir: number) {
  // `dir` = quarter turns (+ clockwise); several quick taps are added up and baked ONCE (Rafa 26 dic 2026: it was slow)
  const n = ((Math.round(dir) % 4) + 4) % 4;
  if (!n) return;
  const clip = useEditor.getState().clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const start = clip && cropStart(clip);
  if (!clip || !start) return;
  const g = start.geo;
  // turning the whole result: the crop rectangle turns with it around the picture's centre
  for (let i = 0; i < n; i++) {
    const r = g.rect;
    g.rot90 = (g.rot90 + 1) % 4;
    g.rect = { cx: -r.cy, cy: r.cx, w: r.h, h: r.w };
  }
  await applyGeometry(clipId, g, 'Foto girada');
}

/** Mirror (the base photo bakes it, so the crop and the comparison stay right; layers just flip). */
export async function flipPhoto(clipId: string, axis: 'x' | 'y') {
  const clip = useEditor.getState().clips.find((c) => c.id === clipId) as MediaClip | undefined;
  if (!clip) return;
  if (clip.trackId !== MAIN_TRACK) return useEditor.getState().updateClip(clip.id, axis === 'x' ? { flipX: !clip.flipX } : { flipY: !clip.flipY });
  const start = cropStart(clip);
  if (!start) return;
  const g = start.geo;
  // mirroring the result = mirroring the oriented picture: flip the source axis that is horizontal on screen now
  const swap = g.rot90 % 2 === 1;
  const flipSrcX = (axis === 'x') !== swap;
  if (flipSrcX) g.flipX = !g.flipX;
  else g.flipY = !g.flipY;
  if (axis === 'x') g.rect.cx = -g.rect.cx;
  else g.rect.cy = -g.rect.cy;
  g.angle = -g.angle;
  await applyGeometry(clipId, g, 'Foto volteada');
}

/* ---------- Cambiar tamaño ---------- */

/** The photo's export size (the picture keeps all its pixels; layers keep their place). */
export function resizePhoto(w: number, h: number) {
  const s = useEditor.getState();
  s.checkpoint();
  useEditor.setState((st) => ({ settings: { ...st.settings, width: Math.max(16, Math.round(w)), height: Math.max(16, Math.round(h)) } }));
  s.setStatus(`Tamaño de la foto: ${Math.round(w)} × ${Math.round(h)}`);
}

/* ---------- Capas ---------- */

/** The layers above the photo, front first (one track each in a photo project). */
export function layerTracks() {
  const s = useEditor.getState();
  return s.tracks.filter((t) => t.id !== MAIN_TRACK && t.kind !== 'audio' && s.clips.some((c) => c.trackId === t.id));
}

/** Puts a layer at position `index` among the layers (0 = front). One undo step. */
export function moveLayer(clipId: string, where: number | 'up' | 'down' | 'front' | 'back') {
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.id === clipId);
  if (!clip || clip.trackId === MAIN_TRACK) return;
  const layers = layerTracks();
  const from = layers.findIndex((t) => t.id === clip.trackId);
  if (from < 0) return;
  const to = where === 'up' ? from - 1 : where === 'down' ? from + 1 : where === 'front' ? 0 : where === 'back' ? layers.length - 1 : where;
  const dest = Math.max(0, Math.min(layers.length - 1, to));
  if (dest === from) return;
  const order = [...layers];
  const [t] = order.splice(from, 1);
  order.splice(dest, 0, t);
  const rest = s.tracks.filter((x) => !order.includes(x));
  const main = rest.filter((x) => x.id === MAIN_TRACK);
  const others = rest.filter((x) => x.id !== MAIN_TRACK);
  s.checkpoint();
  useEditor.setState({ tracks: [...order, ...main, ...others.filter((x) => x.kind !== 'audio'), ...others.filter((x) => x.kind === 'audio')] });
}

export function toggleLayer(clipId: string, key: 'hidden' | 'locked') {
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.id === clipId);
  if (!clip) return;
  s.checkpoint();
  useEditor.setState((st) => ({ tracks: st.tracks.map((t) => (t.id === clip.trackId ? { ...t, [key]: !t[key] } : t)), selectedIds: key === 'locked' && !st.tracks.find((t) => t.id === clip.trackId)?.locked ? st.selectedIds.filter((id) => id !== clipId) : st.selectedIds }));
}
