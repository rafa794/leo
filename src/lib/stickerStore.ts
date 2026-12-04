import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { importFile } from './media';
import { STICKER_PATCH } from './library';
import { keptFiles } from './project';
import { getLang } from '../i18n';
import type { AddMediaOptions } from '../store/editor';
import type { MediaClip } from '../types';
import { designById, designReady, renderDesign, stickerOutline, type DesignParams } from './stickerDesigns';

/**
 * The sticker "store": ~4,500 free stickers in a catalog (src/lib/stickerCatalog.json, made by scripts/stickers.mjs),
 * downloaded one by one the first time they're used — the app doesn't grow:
 *   f = Microsoft Fluent Emoji 3D (MIT) · n = Google Noto Animated Emoji (CC BY 4.0, animated) · o = OpenMoji (CC BY-SA 4.0)
 * and illustrations (src/lib/illustrationCatalog.json, scripts/illustrations.mjs), served by jsDelivr pinned to a commit:
 *   p = Open Peeps (CC0) · h = Humaaans (CC BY 4.0) · l = Open Doodles (CC0) · k = Kenney (CC0) · g = game-icons.net (CC BY 3.0)
 * plus the ones drawn by code, which need nothing (lib/stickerDesigns.ts).
 * Where they're kept: the browser's Cache Storage ("orion-stickers-v1": in the web, that person's own browser; in the
 * apps, their app data). Once on a project, the sticker is saved INSIDE the project too, so it's never lost.
 * "Mis stickers": your own pictures / GIFs / WhatsApp stickers (WebP), kept in this device's database.
 */

export interface CatItem {
  id: string;
  /** source: f / fc / fl / b / n / o (emojis) · p / h / l / k / g (illustrations) */
  s: 'f' | 'fc' | 'fl' | 'b' | 'n' | 'o' | 'p' | 'h' | 'l' | 'k' | 'g';
  /** path / code at the source */
  p: string;
  /** category */
  c: string;
  /** the emoji itself */
  g: string;
  /** name per language */
  n: Partial<Record<'es' | 'en' | 'fr' | 'pt', string>>;
  /** search words */
  k: string;
  pop?: number;
}

let catalogP: Promise<CatItem[]> | null = null;
/** The catalog (a separate chunk: loaded when the Stickers panel opens). */
export const loadCatalog = () =>
  (catalogP ??= Promise.all([import('./stickerCatalog.json'), import('./illustrationCatalog.json'), import('./blobCatalog.json')]).then(([a, b, c]) => {
    const emojis = a.default as unknown as CatItem[];
    const byId = new Map(emojis.map((i) => [i.id, i]));
    // Fluent's "Color" and "Flat" styles: same emojis as the 3D ones, another file next to them (no catalog entries)
    const styles = (s: 'fc' | 'fl', dir: string, suf: string) =>
      emojis.filter((i) => i.s === 'f').map((i): CatItem => ({ ...i, id: `${s}:${i.id.slice(2)}`, s, p: i.p.replace('/3D/', `/${dir}/`).replace('_3d', suf).replace(/\.png$/, '.svg') }));
    // Blobmoji: each entry points ("r") to the emoji it draws; names / words / category come from it
    const blobs = (c.default as unknown as { id: string; s: 'b'; p: string; r: string }[]).flatMap((b) => {
      const r = byId.get(b.r);
      return r ? [{ ...r, id: b.id, s: 'b' as const, p: b.p, pop: undefined }] : [];
    });
    return [...(b.default as unknown as CatItem[]), ...emojis, ...styles('fc', 'Color', '_color'), ...styles('fl', 'Flat', '_flat'), ...blobs];
  }));

export const PACKS: { id: string; label: string; note: string; s: CatItem['s'][] }[] = [
  { id: 'chars', label: 'Personajes', note: 'Open Peeps, Humaaans y Open Doodles de Pablo Stanley y personajes de Kenney: dibujos libres (Humaaans: menciona «Humaaans de Pablo Stanley»)', s: ['p', 'h', 'l', 'k'] },
  { id: 'icons', label: 'Iconos', note: 'game-icons.net (CC BY 3.0): menciona «game-icons.net» y su autor en la descripción; Leo lo apunta en los créditos del proyecto', s: ['g'] },
  { id: 'n', label: 'Emojis animados', note: 'Noto Animated Emoji de Google (CC BY 4.0: menciona «Noto Emoji de Google» en la descripción)', s: ['n'] },
  { id: 'f', label: 'Emojis 3D', note: 'Fluent Emoji de Microsoft (MIT): libres, sin mencionar a nadie', s: ['f'] },
  { id: 'o', label: 'Emojis planos', note: 'OpenMoji (CC BY-SA 4.0: menciona «OpenMoji» en la descripción)', s: ['o'] },
  { id: 'fc', label: 'Emojis de color', note: 'Fluent Emoji de Microsoft, estilo color (MIT): libres, sin mencionar a nadie', s: ['fc'] },
  { id: 'fl', label: 'Emojis lisos', note: 'Fluent Emoji de Microsoft, estilo plano (MIT): libres, sin mencionar a nadie', s: ['fl'] },
  { id: 'b', label: 'Blobs', note: 'Blobmoji (Apache-2.0): libres, sin mencionar a nadie', s: ['b'] },
];

export const CATS: [string, string][] = [
  ['caras', 'Caras y emociones'],
  ['personas', 'Personas y gestos'],
  ['animales', 'Animales y naturaleza'],
  ['comida', 'Comida y bebida'],
  ['actividades', 'Actividades y deportes'],
  ['lugares', 'Viajes y lugares'],
  ['objetos', 'Objetos'],
  ['simbolos', 'Símbolos'],
  ['banderas', 'Banderas'],
  ['extra', 'Extra'],
  ['bustos', 'Bustos'],
  ['de-pie', 'De pie'],
  ['sentados', 'Sentados'],
  ['humaaans', 'Humaaans'],
  ['doodles', 'Doodles'],
  ['k-personajes', 'Personajes de juego'],
  ['k-animales', 'Animales'],
  ['k-medallas', 'Medallas'],
  ['k-juegos', 'Juegos de mesa'],
  ['g-deportes', 'Deportes'],
  ['g-fiesta', 'Fiesta y amor'],
  ['g-caras', 'Caras'],
  ['g-animales', 'Animales'],
  ['g-comida', 'Comida'],
  ['g-naturaleza', 'Naturaleza'],
  ['g-musica', 'Música'],
  ['g-tecno', 'Tecnología'],
  ['g-simbolos', 'Símbolos'],
  ['g-aventura', 'Aventura y más'],
];

/** "Memes y reacciones": what people stick on videos the most (animated when there's an animated one). */
export const MEMES = [
  '1f480', '1f602', '1f923', '1f62d', '1f921', '1f440', '1f525', '1f4af', '1f62e', '1f633', '1f644', '1f60f', '1f914', '1fae0', '1f97a', '1f92f',
  '1f631', '1f624', '1f621', '1f62c', '1f610', '1fae3', '1fae1', '1f913', '1f92b', '1f92d', '1f60e', '1f973', '1f929', '1f970', '1f494', '1f44d',
  '1f44e', '1f44f', '1f64f', '1f4aa', '1f937', '1f926', '1f6a8', '274c', '2705', '1f389', '1f4a5', '1f4a9', '1f47b', '1f47d', '1f916', '1f410',
  '1f976', '1f975', '1f971', '1f634', '1f92a', '1f61c', '1f643', '1f972', '1f979', '1f62b', '1f480', '1f9e0', '1f441', '1f4f8', '1f3c6', '1f451',
];

export const nameOf = (i: CatItem) => i.n[getLang() as 'es'] ?? i.n.es ?? i.n.en ?? i.g;

const PEEPS = 'https://cdn.jsdelivr.net/gh/idvxlab/open-peeps@8c796bfb724a921ec9177cd15b3b07a36859abd9/Flat%20Assets/';
const HUMAAANS = 'https://cdn.jsdelivr.net/gh/Calinou/humaaans@818f184343b884123e08e531ffd62c5b2f9ffef4/Flat%20Assets/Humaaans/';
const DOODLES = 'https://cdn.jsdelivr.net/gh/ymzuiku/testflowy@cda34e831c00f2ffb396f4e32b114285e6552f56/app/public/imgs/open-doodles/';
const KENNEY = 'https://cdn.jsdelivr.net/gh/shorepine/kenney@3694c6879e487c108f55677be7dd2ca75b07cc3b/';
// that copy of Kenney is bigger than jsDelivr likes: GitHub's own file server (CORS too) when jsDelivr says no
const KENNEY_RAW = 'https://raw.githubusercontent.com/shorepine/kenney/3694c6879e487c108f55677be7dd2ca75b07cc3b/';
const ICONS = 'https://cdn.jsdelivr.net/gh/game-icons/icons@82d948812bfe3f269ef8f731dcdb07b08160edc4/';
const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');
const FLUENT = 'https://cdn.jsdelivr.net/gh/microsoft/fluentui-emoji@1ffb34c752ecf5d402f04cfb4b392c77f57c54bc/assets/';
const BLOB = 'https://cdn.jsdelivr.net/gh/C1710/blobmoji@7dd14d2b0141693485fd26bc35817bd290352a79/svg/';

export function thumbUrl(i: CatItem) {
  switch (i.s) {
    case 'f':
      return `https://cdn.jsdelivr.net/gh/microsoft/fluentui-emoji@main/assets/${enc(i.p)}`;
    case 'fc':
    case 'fl':
      return `${FLUENT}${enc(i.p)}`;
    case 'b':
      return `${BLOB}${encodeURIComponent(i.p)}.svg`;
    case 'n':
      return `https://fonts.gstatic.com/s/e/notoemoji/latest/${i.p}/512.png`;
    case 'o':
      return `https://cdn.jsdelivr.net/npm/openmoji@15.1.0/color/svg/${i.p}.svg`;
    case 'p':
      return `${PEEPS}${enc(i.p)}.png`;
    case 'h':
      return `${HUMAAANS}${i.p}.png`;
    case 'l':
      return `${DOODLES}${i.p}`;
    case 'k':
      return `${KENNEY}${enc(i.p)}`;
    case 'g':
      return `${ICONS}${enc(i.p)}.svg`;
  }
}
/** what goes into the project: the 3D PNG, the animated WebP, the SVGs turned into PNGs, the bigger Humaaans */
export const fileUrl = (i: CatItem) => (i.s === 'n' ? `https://fonts.gstatic.com/s/e/notoemoji/latest/${i.p}/512.webp` : i.s === 'h' ? `${HUMAAANS}${i.p}@2x.png` : thumbUrl(i));
export const animatedPreview = (i: CatItem) => (i.s === 'n' ? fileUrl(i) : null);
/** game-icons are black squares with a white picture: the tile shows them light on the panel */
export const isIcon = (i: CatItem) => i.s === 'g';

const CREDIT = (i: CatItem): string | undefined =>
  ({
    n: 'Stickers animados: Noto Emoji de Google (CC BY 4.0)',
    o: 'Stickers: OpenMoji (CC BY-SA 4.0)',
    h: 'Ilustraciones: Humaaans de Pablo Stanley (CC BY 4.0)',
    g: `Icono «${i.n.en}» de ${i.p.split('/')[0]}, game-icons.net (CC BY 3.0)`,
  })[i.s as 'n'];

const CACHE = 'orion-stickers-v1';
async function download(url: string): Promise<Blob> {
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit.blob();
  let r = await fetch(url).catch(() => null);
  if (!r?.ok && url.startsWith(KENNEY)) r = await fetch(KENNEY_RAW + url.slice(KENNEY.length)).catch(() => null);
  if (!r?.ok) throw new Error('No se pudo descargar el sticker (¿sin internet?)');
  const blob = await r.blob();
  await cache?.put(url, new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(blob.size) } })).catch(() => {});
  return blob;
}

/** An SVG as a PNG (pictures in a project are pixels), as big as `size` on its longer side, same proportions. */
async function svgToPng(svg: Blob, size = 512): Promise<Blob> {
  const url = URL.createObjectURL(svg);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const iw = img.naturalWidth || size;
    const ih = img.naturalHeight || size;
    const k = size / Math.max(iw, ih);
    const c = document.createElement('canvas');
    c.width = Math.round(iw * k);
    c.height = Math.round(ih * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return await toPng(c);
  } finally {
    URL.revokeObjectURL(url);
  }
}
const toPng = (c: HTMLCanvasElement) => new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('png'))), 'image/png'));

/** game-icons.net: drop the black square behind, paint the picture white with a dark sticker border */
async function iconToPng(svg: Blob): Promise<Blob> {
  const src = (await svg.text()).replace(/<path d="M0 0h512v512H0z"\s*\/>/, '').replace(/fill="#fff"/g, 'fill="#ffffff"');
  const png = await svgToPng(new Blob([src], { type: 'image/svg+xml' }), 448);
  const img = await createImageBitmap(png);
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return toPng(stickerOutline(c, '#111111', 12));
}

/** Is this sticker already downloaded (works offline)? */
export async function isDownloaded(i: CatItem) {
  try {
    return !!(await (await caches.open(CACHE)).match(fileUrl(i)));
  } catch {
    return false;
  }
}

export const useStickerBusy = create<{ busy: Record<string, boolean> }>(() => ({ busy: {} }));
const setBusy = (id: string, on: boolean) => useStickerBusy.setState((s) => ({ busy: { ...s.busy, [id]: on } }));

/** Puts a sticker of the catalog at the playhead (downloading it the first time). */
export async function addCatalogSticker(i: CatItem, opts: AddMediaOptions = {}) {
  const url = fileUrl(i);
  const st = useEditor.getState();
  const existing = st.media.find((m) => m.origin === url);
  try {
    let id = existing?.id;
    if (!id) {
      setBusy(i.id, true);
      let blob = await download(url);
      if (i.s === 'o' || i.s === 'l' || i.s === 'fc' || i.s === 'fl' || i.s === 'b') blob = await svgToPng(blob, i.s === 'l' ? 900 : 512);
      else if (i.s === 'g') blob = await iconToPng(blob);
      const ext = i.s === 'n' ? 'webp' : 'png';
      const media = await importFile(new File([blob], `${nameOf(i)}.${ext}`, { type: i.s === 'n' ? 'image/webp' : 'image/png' }));
      media.origin = url;
      const credit = CREDIT(i);
      if (credit) media.credit = credit;
      useEditor.getState().addMedia(media);
      id = media.id;
    }
    useEditor.getState().addMediaClips([id], { ...opts, overlay: true, patch: STICKER_PATCH });
    recent(i.id);
  } catch (e) {
    useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo añadir el sticker');
  } finally {
    setBusy(i.id, false);
  }
}

/* ---------- recently used ---------- */

const RECENT = 'orion.stickers.recent';
export const useRecent = create<{ ids: string[] }>(() => {
  try {
    return { ids: JSON.parse(localStorage.getItem(RECENT) ?? '[]') };
  } catch {
    return { ids: [] };
  }
});
function recent(id: string) {
  const ids = [id, ...useRecent.getState().ids.filter((x) => x !== id)].slice(0, 40);
  useRecent.setState({ ids });
  try {
    localStorage.setItem(RECENT, JSON.stringify(ids));
  } catch {
    /* fine */
  }
}

/* ---------- "Mis stickers" ---------- */

export interface Mine {
  id: string;
  name: string;
  type: string;
}
const MINE = 'orion.stickers.mine';
export const useMine = create<{ list: Mine[]; urls: Record<string, string> }>(() => {
  try {
    return { list: JSON.parse(localStorage.getItem(MINE) ?? '[]'), urls: {} };
  } catch {
    return { list: [], urls: {} };
  }
});
const saveMine = (list: Mine[]) => {
  useMine.setState({ list });
  try {
    localStorage.setItem(MINE, JSON.stringify(list));
  } catch {
    /* fine */
  }
};

/** Adds your own pictures / GIFs / WhatsApp stickers (WebP) to "Mis stickers". */
export async function addMine(files: File[]) {
  const list = [...useMine.getState().list];
  for (const f of files) {
    if (!/^image\//.test(f.type) && !/\.(webp|gif|png|jpe?g)$/i.test(f.name)) continue;
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await keptFiles.put(id, f);
    list.unshift({ id, name: f.name.replace(/\.[a-z0-9]+$/i, ''), type: f.type || 'image/webp' });
  }
  saveMine(list);
}

export async function removeMine(id: string) {
  await keptFiles.del(id).catch(() => {});
  saveMine(useMine.getState().list.filter((m) => m.id !== id));
}

/** A picture URL of one of yours (for the grid). */
export async function mineUrl(m: Mine): Promise<string | null> {
  const have = useMine.getState().urls[m.id];
  if (have) return have;
  const blob = await keptFiles.get(m.id).catch(() => undefined);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  useMine.setState((s) => ({ urls: { ...s.urls, [m.id]: url } }));
  return url;
}

export async function addMineToTimeline(m: Mine, opts: AddMediaOptions = {}) {
  const origin = `mine:${m.id}`;
  const st = useEditor.getState();
  let id = st.media.find((x) => x.origin === origin)?.id;
  if (!id) {
    const blob = await keptFiles.get(m.id);
    if (!blob) return st.setStatus('No se encontró este sticker');
    const ext = m.type.split('/')[1] ?? 'png';
    const media = await importFile(new File([blob], `${m.name}.${ext}`, { type: m.type }));
    media.origin = origin;
    useEditor.getState().addMedia(media);
    id = media.id;
  }
  useEditor.getState().addMediaClips([id], { ...opts, overlay: true, patch: STICKER_PATCH });
}

/* ---------- drawn by code ("Diseños") ---------- */

async function designMedia(p: DesignParams, name: string) {
  const d = designById(p.id)!;
  await designReady(d);
  const blob = await toPng(renderDesign(p));
  const media = await importFile(new File([blob], `${name}.png`, { type: 'image/png' }));
  media.design = { id: p.id, text: p.text, colors: [...p.colors] };
  media.origin = `design:${JSON.stringify(media.design)}`;
  return media;
}

/** Puts a sticker drawn by code at the playhead (its default text already in the UI language). */
export async function addDesignSticker(p: DesignParams, name: string, opts: AddMediaOptions = {}) {
  const st = useEditor.getState();
  const d = designById(p.id);
  if (!d) return;
  try {
    let id = st.media.find((m) => m.origin === `design:${JSON.stringify({ id: p.id, text: p.text, colors: p.colors })}`)?.id;
    if (!id) {
      const media = await designMedia(p, name);
      useEditor.getState().addMedia(media);
      id = media.id;
    }
    const patch = d.full ? { ...STICKER_PATCH, transform: { ...STICKER_PATCH.transform, scale: 1 } } : STICKER_PATCH;
    useEditor.getState().addMediaClips([id], { ...opts, overlay: true, patch });
    recent(`d:${p.id}`);
  } catch (e) {
    st.setStatus(e instanceof Error ? e.message : 'No se pudo añadir el sticker');
  }
}

let redraw = 0;
/** Redraws a clip's designed sticker with another text / colours (a new picture; undo brings the old one back). */
export async function restyleDesign(clipId: string, p: DesignParams, commit: boolean) {
  const n = ++redraw;
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const old = st.media.find((m) => m.id === clip?.mediaId);
  if (!clip || !old) return;
  const media = await designMedia(p, old.name.replace(/\.png$/i, ''));
  if (n !== redraw) return; // a newer change won
  if (commit) useEditor.getState().checkpoint();
  useEditor.getState().addMedia(media);
  useEditor.getState().updateClip(clipId, { mediaId: media.id }, false);
  (window as unknown as { __orionDesignText?: string }).__orionDesignText = p.text; // for the end-to-end test
}
