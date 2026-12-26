import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useToolSteps } from '../lib/leaveTool';
import {
  ArrowUpDown, ChevronDown, ChevronUp, ChevronsUp, Circle, CircleDot, Diamond, Droplet, Expand, Eye, Lightbulb, Maximize2, Minimize2, MoveHorizontal, MoveVertical,
  RotateCw, ScanFace, Shrink, Smile, Sparkle, Sparkles, Sun, Triangle, UserRound, Users, Waves, WandSparkles, Zap, type LucideIcon,
  Brush, Feather, Gem, Hand, Palette, PenLine, ScanEye, SunMedium,
} from 'lucide-react';
import { LASH_STYLES, LENS, LINER_STYLES, LIP_LINER_STYLES, MakeupOptions, SHADOW_STYLES, STUDIO_PALETTES, type Brush as MkBrush, type MakeupItem } from './MakeupOptions';
import FaceStudio, { type FacePad } from './FaceStudio';
import { madeNow, sameLayout, settled, shapeChanged } from '../lib/draftPicture';
import { strokesAdded, strokesOnTop } from '../lib/handStrokes';
import { drawFaceArt, drawFaceArtSteps, type RubbedPart, prepareBrows, browLayers, preparedBrowLayers, artLayers, faceSpace, hexOf, type FaceArtMemo, type SkinHint, type StudioTool } from '../lib/faceArt';
import { LOOK_KEYS, MAKEUP_LOOKS, PRODUCT_STYLES, faceLightOn, handLight, primeHandLight, drawNewHandArt, litCss, eyeGeo, lookParams, makeupInputs, eyeLayers, paintLayers, type MakeupParams } from '../lib/makeup';
import { nativeRetouchOn, nativeRetouchFrame, nativeRetouchLayers, nativeRetouchMaps, nativeRetouchTiles, nativeRetouchReady, type TileLook, hideNativeRetouch, closeNativeRetouch, setExactFrame, nativeRetouchStats, nativeRetouchShot } from '../lib/nativeRetouch';
import Range from './Range';

/** Runs `fn` `ms` after now, in the first idle moment of the page (≤ 1.5 s more): heavy warm-ups wait for the
 *  opening's tiles and cover to paint. Returns the cancel function (for an effect's cleanup). */
function idleAfter(ms: number, fn: () => void): () => void {
  let idle = 0;
  const t = window.setTimeout(() => {
    if ('requestIdleCallback' in window) idle = requestIdleCallback(() => fn(), { timeout: 1500 });
    else fn();
  }, ms);
  return () => {
    clearTimeout(t);
    if (idle) cancelIdleCallback(idle);
  };
}
import ZoomStage from './ZoomStage';
import { openLiquify } from './LiquifyDialog';
import WorkLoader from './loaders/WorkLoader';
import QuickLoader from './loaders/QuickLoader';
import Modal from './Modal';
import { HoldCompare, ToolHead, ToolTiles } from './ToolHead';
import { beginTask, endTask, updateTask } from '../lib/busy';
import { useEditor } from '../store/editor';
import { useCompact } from '../store/layout';
import { ChevronLeft, Check as CheckIcon, X as XIcon, Sparkles as SecRetouch, ScanFace as SecFace, Sun as SecLight, Palette as SecMakeup, Hand as SecLiquify } from 'lucide-react';
import { useBack } from '../lib/backButton';
import type { MediaClip } from '../types';
import { encodePicture, openFrame, pictureSoon, sourceFrame } from '../lib/objectRemoval';
import { scaleFace, hasGeometry, RETOUCH_PRESET_AUTO, addSmallChange, addSmallChangeAsync, bakeRetouchAsync, retouchLayers, renderRetouchAsync, detectFaces, detectFacesOffPage, refineFace, isFaceModelCached, renderRetouch, retouchNative, type Face, type RetouchParams } from '../lib/faceRetouch';
import { composePhoto, nativePhotoSave, openPhoto, photoSaveFailed } from '../lib/nativePhotoSave';
import { warmMakeupGL } from '../lib/makeupGL';
import { warmGpuBlur } from '../lib/gpuBlur';
import { progressCover } from '../lib/progressCover';
import { applyLight, hasLight, lightInputs, type Hair } from '../lib/portraitLight';
import { portraitMasks, warmPortraitMasks } from '../ai/segmenter';
import { useToolMemory } from '../lib/toolMemory';
import { onToolRelease, releaseToolMemorySoon } from '../lib/toolMemory';
import { copyCanvas, newCanvas, stillPixels } from '../lib/canvas';
import { sleep } from '../lib/util';
import { jpegUrl, lastInput, renderTiles } from '../lib/tileMaker';

/** ms per pixel of the last full-size save (Retrato / Maquillaje), to move the loader's percentage; ~0.3 µs/px on a Galaxy S22 */
function saveRate(set?: number): number {
  try {
    if (set != null) localStorage.setItem('orion.retouchSaveRate', String(set));
    const v = Number(localStorage.getItem('orion.retouchSaveRate'));
    return v > 0 ? v : 0.0003;
  } catch {
    return set ?? 0.0003;
  }
}

export type RetouchTab = 'auto' | 'face' | 'skin' | 'makeup' | 'light';

let openFn: ((clipId: string, tab: RetouchTab) => void) | null = null;
let pendingOpen: [string, RetouchTab] | null = null; // asked before the (lazily loaded) dialog was mounted
/** Face retouch (Retrato IA, Rostro, Piel, Maquillaje) for a photo clip. Call it through `RetouchLazy` from the app. */
export function openRetouch(clipId: string, tab: RetouchTab = 'auto') {
  if (openFn) openFn(clipId, tab);
  else pendingOpen = [clipId, tab];
}

/**
 * Faces found in the background as soon as a photo is open in the editor (`prefetchFaces`, from RetouchLazy), so
 * Retrato opens with them ready instead of «Buscando caras…». Only when the face model is already downloaded.
 */
type Found = { full: HTMLCanvasElement; faces: Face[] };
const facePrefetch = new Map<string, Promise<Found>>();
/** the faces found in each picture of this session (for the ones made from it, see `sameLayout`) */
const facesOf = new Map<string, Face[]>();
/**
 * The faces found in a photo, kept on the device too (by media id, the last 30): reopening the project / the app used
 * to run face detection again (the «IA» cover for seconds every time Maquillaje opened).
 */
const FACES_KEY = 'leo.faces.v1';
function storedFaces(id: string): Face[] | undefined {
  if (facesOf.has(id)) return facesOf.get(id);
  try {
    const all = JSON.parse(localStorage.getItem(FACES_KEY) || '{}') as Record<string, { w: number; h: number; box: Face['box']; p: number[] }[]>;
    const s = all[id];
    if (!s) return undefined;
    const f = s.map((x) => ({ width: x.w, height: x.h, box: x.box, points: Float32Array.from(x.p) }));
    facesOf.set(id, f);
    return f;
  } catch {
    return undefined;
  }
}
function keepFaces(id: string, f: Face[]) {
  facesOf.set(id, f);
  try {
    const all = JSON.parse(localStorage.getItem(FACES_KEY) || '{}') as Record<string, unknown>;
    delete all[id];
    all[id] = f.map((x) => ({ w: x.width, h: x.height, box: x.box, p: Array.from(x.points, (v) => Math.round(v * 10) / 10) }));
    const ids = Object.keys(all);
    for (const old of ids.slice(0, Math.max(0, ids.length - 30))) delete all[old];
    localStorage.setItem(FACES_KEY, JSON.stringify(all));
  } catch {
    /* full storage: only this session remembers them */
  }
}
// the prefetch is ~2 s of main-thread work (face model, look tiles, makeup maps): it steps aside while the user is
// tapping (it froze the first Filtros open on a Galaxy S22 by ~0.8 s) and goes on 2 s after the last touch
let wanted = false; // Retrato / Maquillaje is waiting for the faces: no more stepping aside
// The opening cover stays until the loading is really done (face, picture drawn, first tiles): never closed by a timer
// (Rafa 26 Dec: «≤ 2 s» is the goal to reach by making it faster, not a deadline). COVER_SAFETY only ends a stuck one.
const COVER_SAFETY = 15000;
let dialogOpening = false; // the dialog is opening (its first 5 tiles, ≤ 3 s): the prefetch's warm-up waits
// a tool sheet open (Filtros, Ajustar…) counts as busy too: its own tiles / redraws come first
const quietUntil = () => (wanted ? 0 : document.querySelector('.m-sheet') ? performance.now() + 150 : lastInput() + 2000);
const whenQuiet = async () => {
  while (performance.now() < quietUntil()) await sleep(150);
};
const faceKey = (clip: MediaClip, media: { id: string }) => `${clip.id}|${media.id}`;
export async function prefetchFaces(clipId: string) {
  warmGpuBlur(); // (its shader compiled now, not on the first Maquillaje tile)
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && s.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || media.kind !== 'image') return;
  const k = faceKey(clip, media);
  if (facePrefetch.has(k) || !(await isFaceModelCached())) return;
  if (facePrefetch.size > 3) facePrefetch.clear();
  wanted = false;
  // an edited photo: she is probably going on with another tool, and opening 28 MP + finding the face again stops the page ~0.5 s
  // on a Galaxy S22: only after a good while without touching (Retrato itself doesn't wait)
  if (madeNow(media.id)) {
    while (performance.now() < lastInput() + 8000 || document.querySelector('.m-sheet, .portrait, .modal')) {
      await sleep(500);
      const c = useEditor.getState().clips.find((x) => x.id === clipId) as MediaClip | undefined;
      if (c?.mediaId !== media.id || facePrefetch.has(k)) return;
    }
  }
  const job = sourceFrame(clip, media, 0).then(async (full) => {
    // an edit that moved nothing (colour, makeup…): the faces found before it, no new search (it stopped the page ~0.5 s
    // a little after closing a tool, Galaxy S22)
    const known = sameLayout(media.id).map((id) => storedFaces(id)).find((f) => f?.length);
    if (known) return { full, faces: known.map((f) => scaleFace(f, full.width, full.height)) };
    await whenQuiet();
    // Android: found natively from the file, off the page (the web detector's cold first run held it 0.3–0.6 s, S22)
    const file = (await settled(media)).file;
    const off = file.size ? await detectFacesOffPage(file, full.width, full.height).catch(() => null) : null;
    return { full, faces: off ?? (await detectFaces(full)) };
  });
  facePrefetch.set(k, job);
  job.then(
    async ({ full, faces }) => {
      await whenQuiet();
      warmMakeupGL();
      // one face: her first 5 look tiles (the ones on screen; same canvas size and keys as the dialog), so Maquillaje
      // opens with them; the rest are made in the dialog while nobody touches (his rule, 22 Dec)
      if (faces.length !== 1) return;
      const sc = Math.min(1, 1280 / Math.max(full.width, full.height));
      const small = newCanvas(Math.round(full.width * sc), Math.round(full.height * sc));
      const sctx = small.getContext('2d', { willReadFrequently: true })!;
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(full, 0, 0, small.width, small.height);
      void renderTiles(lookJobs(small, faces[0], `look|${k}|0|${small.width}`, true).slice(0, 5), tileStore, () => true, quietUntil, () => {}).then(async () => {
        await whenQuiet();
        while (dialogOpening) await sleep(150); // (the dialog's opening first: its 5 tiles)
        // and the makeup's photo-only data (masks, skin / lips / lash maps) at the dialog's two preview sizes: those
        // caches are keyed by region + face + pixels, so the dialog's first frames find them ready
        const half = newCanvas(Math.round(small.width / 2), Math.round(small.height / 2));
        half.getContext('2d', { willReadFrequently: true })!.drawImage(small, 0, 0, half.width, half.height);
        // (in ≤ 12 ms pieces, and one product at a time first: every mask of every product is made in one piece, which
        // held the page ~250 ms; masks are kept by name, so the last pass with all of them finds them made. S22: was ~620 ms)
        for (const c of [half, small]) {
          for (const key of Object.keys(WARM_ALL) as (keyof RetouchParams)[]) {
            await whenQuiet();
            await renderRetouchAsync(() => true, c, oneFace(faces[0]), { [key]: WARM_ALL[key] });
          }
          await whenQuiet();
          await renderRetouchAsync(() => true, c, oneFace(faces[0]), WARM_ALL);
        }
      });
    },
    () => facePrefetch.delete(k),
  );
}

/** the same array for the same face: the face-mask cache is keyed by the array */
const faceLists = new WeakMap<Face, Face[]>();
const oneFace = (f: Face) => {
  let l = faceLists.get(f);
  if (!l) faceLists.set(f, (l = [f]));
  return l;
};
const tick = () => sleep(0);
/** Every product on: warms all the makeup's data at once. */
const WARM_ALL: RetouchParams = { foundation: 0.5, concealer: 0.5, contour: 0.5, highlight: 0.5, shadow: 0.5, lips: 0.5, lipLiner: 0.5, lashes: 0.5 };
/** Tiles made, across openings of Retrato (keys carry the photo). */
const tileStore = new Map<string, string>();

/** The look tiles of one face: each look on a small crop of her own face (eyebrows to chin). */
function lookJobs(small: HTMLCanvasElement, f0: Face, sig: string, sliced = false) {
  const f = scaleFace(f0, small.width, small.height);
  const b = f.box;
  // eyebrows to chin: where the makeup is (a whole head is too small to see it)
  const side = 0.78 * Math.max(b.w, b.h);
  const x0 = b.x + b.w / 2 - side / 2, y0 = b.y + b.h * 0.6 - side / 2;
  const T = 160, k = T / side;
  const crop = document.createElement('canvas');
  crop.width = crop.height = T;
  const cctx = crop.getContext('2d', { willReadFrequently: true })!;
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(small, x0, y0, side, side, 0, 0, T, T);
  stillPixels(crop); // (read once: every tile's passes then work on these pixels, no canvas read-backs)
  const points = new Float32Array(f.points.length);
  for (let i = 0; i < points.length; i++) points[i] = (f.points[i] - (i % 2 ? y0 : x0)) * k;
  const face: Face = { points, width: T, height: T, box: { x: (b.x - x0) * k, y: (b.y - y0) * k, w: b.w * k, h: b.h * k } };
  // sliced: in ≤ 12 ms pieces (the background prefetch: one tile in one go held the page 130–180 ms, S22)
  const one = (l: (typeof MAKEUP_LOOKS)[number]) =>
    sliced
      ? renderRetouchAsync(() => true, crop, oneFace(face), lookParams(l, 1), tileOut()).then((c) => jpegUrl(c!, 0.85))
      : jpegUrl(renderRetouch(crop, oneFace(face), lookParams(l, 1), tileOut()), 0.85);
  return MAKEUP_LOOKS.map((l) => ({ key: l.id, cache: `${sig}|${l.id}`, make: () => one(l) }));
}
/** A tile's output canvas: a software one, so encoding it (toBlob) needs no read-back from the GPU. */
const tileOut = () => {
  const c = document.createElement('canvas');
  c.getContext('2d', { willReadFrequently: true });
  return c;
};

/**
 * Android: the look tiles on the native GPU (nativeRetouch.ts nativeRetouchTiles), 4 per call, each batch only when
 * `quiet()` says nobody touches, into the same cache / keys as the CPU tiles (lookJobs: same crop, eyebrows to chin of
 * `f0`); `show` gets each batch. Each look's maps and layers are worked out by the page; native draws them off-screen.
 */
async function nativeLookTiles(small: HTMLCanvasElement, faces: Face[], f0: Face, sig: string, cache: Map<string, string>, alive: () => boolean, each: (made: number) => void, quiet: () => Promise<void>, show: (part: Record<string, string>) => void) {
  const f = scaleFace(f0, small.width, small.height), b = f.box;
  const side = 0.78 * Math.max(b.w, b.h);
  const crop: [number, number, number] = [b.x + b.w / 2 - side / 2, b.y + b.h * 0.6 - side / 2, side];
  const fs = faces.map((x) => scaleFace(x, small.width, small.height));
  const todo = MAKEUP_LOOKS.filter((l) => !cache.has(`${sig}|${l.id}`));
  const onScreen = MAKEUP_LOOKS.slice(0, 5).map((l) => `${sig}|${l.id}`);
  for (let i = 0; i < todo.length; ) {
    await quiet();
    if (!alive()) return;
    const batch = todo.slice(i, i + 4); // (small batches: each one's page work is a short task, 22 Dec)
    i += batch.length;
    const looks: TileLook[] = [];
    const tb = performance.now();
    for (const l of batch) {
      const q = lookParams(l, 1);
      const colour = retouchNative(small, faces, q);
      const mi = colour ? makeupInputs(small, faces, q, small) : null;
      if (!colour || !mi) return void nativeRetouchStats.tiles.push(`look ${l.id} c${+!!colour} m${+!!mi}`);
      const light0 = mi.lights[0] ?? ([1, 1, 1] as [number, number, number]);
      const brows: ReturnType<typeof browLayers> = [], arts: ReturnType<typeof artLayers> = [], eyes: ReturnType<typeof eyeLayers> = [];
      fs.forEach((ff, k) => {
        const L = mi.lights[k] ?? light0;
        brows.push(...browLayers(ff, q, L, small));
        arts.push(...artLayers(ff, q, L, mi.skins[k] ?? [0.6, 0.45, 0.4], null, small));
        eyes.push(...eyeLayers(ff, q, L));
      });
      looks.push({ colour, inps: mi.inps, brows, arts, eyes, light: light0 });
    }
    const tp = performance.now();
    const urls = await nativeRetouchTiles(looks, crop, 160);
    if (!urls || urls.length !== batch.length) return void nativeRetouchStats.tiles.push(`urls ${urls?.length ?? 'null'}`);
    nativeRetouchStats.tiles.push(`ok ${urls.length} prep ${Math.round(tp - tb)} send+gpu ${Math.round(performance.now() - tp)}`);
    const part: Record<string, string> = {};
    batch.forEach((l, k) => (cache.set(`${sig}|${l.id}`, urls[k]), (part[l.id] = urls[k])));
    each(onScreen.filter((c) => cache.has(c)).length);
    show(part);
    await tick();
  }
}

/** The settings that are amounts (sliders), not colours / styles / strokes. */
type Num = { [K in keyof RetouchParams]-?: NonNullable<RetouchParams[K]> extends number ? K : never }[keyof RetouchParams];
type Key = Num | 'auto' | 'look' | 'paint';
type Section = 'retouch' | 'face' | 'light' | 'makeup';
type FacePart = 'head' | 'face' | 'brows' | 'eyes' | 'nose' | 'lips';
// [param, label, bipolar (−100…100), icon]
type ItemIcon = LucideIcon | ((props: { size?: number }) => React.ReactNode);
type Item = [Key, string, boolean, ItemIcon];
/** an eyebrow (lucide has none; a dash read as «minus»): a tapered arch, thicker at the start */
const BrowIcon = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M2.6 15.4c2.4-3.9 6.3-6.2 10.6-6.4 3.6-.2 6.6 1.1 8.4 3.6.2.3-.1.6-.4.5-2.3-1-4.8-1.4-7.6-1.1-3.8.4-7.2 1.9-10.3 4.1-.5.3-1-.2-.7-.7z" />
  </svg>
);
const ITEMS: Record<Exclude<Section, 'face'>, Item[]> = {
  retouch: [
    ['auto', 'Automático', false, WandSparkles],
    ['acne', 'Granos', false, CircleDot],
    ['smooth', 'Suavizar', false, Droplet],
    ['wrinkles', 'Arrugas', false, Waves],
    ['brighten', 'Iluminar', true, Sun],
    ['darkCircles', 'Ojeras', false, Eye],
    ['doubleChin', 'Papada', false, ChevronsUp],
    ['whiten', 'Blanquear dientes', false, Sparkle],
  ],
  light: [
    ['flash', 'Luz de cara', false, Zap],
    ['backlight', 'Contraluz', false, Lightbulb],
    ['hairGlow', 'Brillo del pelo', false, Sparkles],
  ],
  // in the order makeup is put on
  makeup: [
    ['look', 'Looks', false, Sparkles],
    ['faceArt', 'Maquillar a mano', false, Hand],
    ['foundation', 'Base', false, Droplet],
    ['concealer', 'Corrector', false, ScanEye],
    ['contour', 'Contorno', false, Triangle],
    ['highlight', 'Iluminador', false, SunMedium],
    ['blush', 'Colorete', false, Circle],
    ['shadow', 'Sombras', false, Palette],
    ['liner', 'Delineado', false, PenLine],
    ['lashes', 'Pestañas', false, Feather],
    ['lips', 'Labios', false, Smile],
    ['lipLiner', 'Perfilador', false, Diamond],
    ['lenses', 'Lentillas', false, CircleDot],
    ['shimmer', 'Purpurina', false, Gem],
    ['browMakeup', 'Cejas', false, BrowIcon],
    ['paint', 'Pincel', false, Brush],
  ],
};
const FACE: Record<FacePart, Item[]> = {
  head: [['head', 'Tamaño', true, UserRound]],
  face: [
    ['faceSize', 'Tamaño', true, ScanFace],
    ['slimFace', 'Afinar', true, Shrink],
    ['faceWidth', 'Anchura', true, MoveHorizontal],
    ['forehead', 'Línea del pelo', true, ArrowUpDown],
    ['cheekbones', 'Pómulos', true, Triangle],
    ['temples', 'Sienes', true, Expand],
    ['jaw', 'Mandíbula', true, Diamond],
    ['chin', 'Barbilla', true, MoveVertical],
  ],
  brows: [
    ['browHeight', 'Altura', true, MoveVertical],
    ['browTilt', 'Inclinación', true, RotateCw],
    ['browDistance', 'Separación', true, MoveHorizontal],
    ['brows', 'Definir', false, BrowIcon],
  ],
  eyes: [
    ['eyes', 'Tamaño', true, Eye],
    ['eyeDistance', 'Separación', true, MoveHorizontal],
    ['eyeHeight', 'Altura', true, MoveVertical],
    ['eyeTilt', 'Inclinación', true, RotateCw],
  ],
  nose: [
    ['noseSize', 'Tamaño', true, Maximize2],
    ['nose', 'Anchura', true, MoveHorizontal],
    ['noseLength', 'Largo', true, MoveVertical],
    ['noseBridge', 'Tabique', true, Minimize2],
    ['noseTip', 'Punta', true, Circle],
  ],
  lips: [
    ['mouth', 'Tamaño', true, Maximize2],
    ['lipThick', 'Grosor', true, ArrowUpDown],
    ['lipWidth', 'Ancho', true, MoveHorizontal],
    ['lipHeight', 'Altura', true, MoveVertical],
    ['smile', 'Sonrisa', true, Smile],
  ],
};
const SECTIONS: [Section, string][] = [
  ['retouch', 'Retoque IA'],
  ['face', 'Rostro'],
  ['light', 'Luz'],
  ['makeup', 'Maquillaje'],
];
const PARTS: [FacePart, string][] = [
  ['head', 'Cabeza'],
  ['face', 'Cara'],
  ['brows', 'Cejas'],
  ['eyes', 'Ojos'],
  ['nose', 'Nariz'],
  ['lips', 'Labios'],
];
const fromTab = (t: RetouchTab): Section => (t === 'face' ? 'face' : t === 'makeup' ? 'makeup' : t === 'light' ? 'light' : 'retouch');
export default function RetouchDialog() {
  const [open, setOpen] = useState<{ clipId: string; tab: RetouchTab } | null>(null);
  useEffect(() => {
    openFn = (clipId, tab) => setOpen({ clipId, tab });
    if (pendingOpen) (setOpen({ clipId: pendingOpen[0], tab: pendingOpen[1] }), (pendingOpen = null));
    return () => {
      openFn = null;
    };
  }, []);
  return open ? <RetouchEditor key={open.clipId} clipId={open.clipId} tab0={open.tab} onClose={() => setOpen(null)} /> : null;
}

function RetouchEditor({ clipId, tab0, onClose }: { clipId: string; tab0: RetouchTab; onClose: () => void }) {
  useToolMemory();
  useEffect(() => warmPortraitMasks(), []);
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const [sec, setSec] = useState<Section>(fromTab(tab0));
  const secRef = useRef(sec);
  secRef.current = sec;
  const [part, setPart] = useState<FacePart>('face');
  const [p, setP] = useState<RetouchParams>({}); // the photo as it came: nothing until you touch something
  const [auto, setAuto] = useState(0); // "Automático": the preset, scaled
  const items = sec === 'face' ? FACE[part] : ITEMS[sec];
  const [pick, setPick] = useState<Record<string, Key>>({});
  const compact = useCompact();
  // phones, opened from «Maquillaje»: only makeup (Rafa 23 dic 2026) — no Retoque IA / Rostro / Luz / Remodelar tabs
  const onlyMakeup = compact && tab0 === 'makeup';
  // phones: first the sections alone; a section opens with «✕ name ✓» and only its tools (Rafa 25 Dec 2026).
  // Opened for one section (Rostro, Luz…) it starts inside it. `entry` = the state when it was entered (✕ goes back to it)
  const [entered, setEntered] = useState(tab0 !== 'auto' && !onlyMakeup); // Maquillaje: the categories alone first, too
  const [entry, setEntry] = useState<{ p: RetouchParams; auto: number; look: string | null; lookAmt: number } | null>({ p: {}, auto: 0, look: null, lookAmt: 0 });
  const [chosen, setChosen] = useState(false); // the slider shows once a tool is picked
  // phones, Retrato (Rafa 26 dic 2026): one row of tools; a tool opens its own panel («✕ tool ✓») with only its slider
  const drilled = chosen && !onlyMakeup && entered && compact && sec !== 'makeup';
  const itemLabel = (k: string) => (sec === "face" ? PARTS.flatMap(([pt]) => FACE[pt]) : items).find((x) => x[0] === k)?.[1] ?? "";
  // computers: the makeup products are a grid; one opens into its own page (slider, styles, colours)
  const [openItem, setOpenItem] = useState<Key | null>(null);
  const [brush, setBrush] = useState<MkBrush>({ color: '#c25563', size: 1, erase: false });
  const [look, setLookId] = useState<string | null>(null);
  const [lookAmt, setLookAmt] = useState(0);
  const painting = useRef<number | null>(null); // pointer drawing a Pincel stroke
  const [ring, setRing] = useState<{ x: number; y: number; d: number } | null>(null);
  const key = sec === 'face' ? `face:${part}` : sec;
  const cur = pick[key] && items.some((i) => i[0] === pick[key]) ? items.find((i) => i[0] === pick[key])! : items[sec === 'retouch' && tab0 !== 'auto' ? 2 : 0];
  const hairRef = useRef<{ small: Hair | null; person: Hair | null } | null>(null);
  const [hairTick, setHairTick] = useState(0);
  const [faces, setFaces] = useState<Face[] | null>(null);
  // which face to work on and look at closely (null = all of them, whole photo); one face → it at once
  const [only, setOnly] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  // phones: the photo fills the screen; the header and the controls float on it (their heights keep the face clear)
  const [more, setMore] = useState(false);
  const headRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const [insets, setInsets] = useState({ top: 0, bottom: 0 });
  useLayoutEffect(() => {
    if (!compact) return;
    const measure = () => {
      const top = headRef.current?.offsetHeight ?? 0, bottom = dockRef.current?.offsetHeight ?? 0;
      setInsets((o) => (Math.abs(o.top - top) < 2 && Math.abs(o.bottom - bottom) < 2 ? o : { top, bottom }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (headRef.current) ro.observe(headRef.current);
    if (dockRef.current) ro.observe(dockRef.current);
    return () => ro.disconnect();
  }, [compact]);
  // memoised: the face masks are cached per faces array, a new array each render rebuilt them on every frame
  const used = useMemo(() => (faces && only !== null && faces[only] ? oneFace(faces[only]) : faces), [faces, only]); // oneFace: the same array the background warm-up used
  // each look drawn on this photo's own face (a small square crop), so you see what you get before picking
  const [lookThumbs, setLookThumbs] = useState<Record<string, string>>({});
  // and the eye's styles (liner, lashes, eyeshadow, lenses) on the photo's own eye
  /** the looks' thumbnails are drawn: the loader waits for them, so the tab never opens with empty tiles */
  const [looksReady, setLooksReady] = useState(false);
  const [tilesMade, setTilesMade] = useState(0); // of the first 8 look tiles (the opening cover's percentage)
  const [eyeThumbs, setEyeThumbs] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('Buscando caras…');
  const [dl, setDl] = useState<number | null>(null);
  // Opening: the «getting sharp» cover (lib/progressCover.ts, his choice 22 Dec) until the face is found AND the first 8
  // look tiles are made, so everything shows at once (tiles trickling in after the cover went looked unfinished).
  // Nothing at all if that takes < 250 ms; never more than 8 s. The «IA» cover stays only for the model's first download.
  const openCover = useRef<ReturnType<typeof progressCover> | null>(null);
  const openAt = useRef(performance.now());
  const openingRef = useRef(true); // until the first 5 look tiles (or 3 s): the native picture waits (drawNext)
  // the same as state: what isn't needed under the cover (face thumbnails, the makeup warm-up, the «Maquillar a mano»
  // pad) waits for it — measured 22 Dec: 0.77 + ~1.2 + 0.72 s of main thread taken from the first 5 tiles
  const [opened, setOpened] = useState(false);
  dialogOpening = openingRef.current;
  const endOpening = () => {
    if (!openingRef.current) return;
    openingRef.current = dialogOpening = false;
    setOpened(true);
    requestAnimationFrame(() => drawNext.current?.());
  };
  const [picShown, setPicShown] = useState(false); // the photo drawn in the view at its real size
  const coverOver = useRef(false); // one opening cover per dialog, never a second one after it (his rule, 22 Dec)
  // (layout effect: the cover is up before Maquillaje's first paint — the panel showed first, his report 22 Dec)
  useLayoutEffect(() => {
    // Retrato (not the Maquillaje tab): only the face — the look tiles aren't on screen (they were ~CPU seconds of its opening)
    const ready = (picShown && !!faces && (!faces.length || looksReady || sec !== 'makeup')) || performance.now() - openAt.current > COVER_SAFETY;
    if (ready || coverOver.current) {
      coverOver.current = true;
      endOpening();
      const c = openCover.current;
      openCover.current = null;
      void c?.done();
      return;
    }
    if (dl != null) return void (openCover.current?.cancel(), (openCover.current = null));
    openCover.current ??= progressCover('Buscando la cara', { solid: true });
    openCover.current.set(faces ? 0.35 + 0.65 * Math.min(1, tilesMade / 5) : 0.12, faces ? 'Preparando los looks' : 'Buscando la cara');
  }, [faces, looksReady, tilesMade, dl, sec, picShown]);
  useEffect(() => {
    const t = window.setTimeout(() => ((coverOver.current = true), endOpening(), openCover.current?.done(), (openCover.current = null)), COVER_SAFETY);
    return () => (clearTimeout(t), (dialogOpening = false), openCover.current?.cancel());
  }, []);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  const fullRef = useRef<HTMLCanvasElement | null>(null); // the photo, full size (or, `draft`, what is on screen of it: the tool before is still writing it)
  const sizeRef = useRef({ w: 0, h: 0, draft: false }); // its own size
  const smallRef = useRef<HTMLCanvasElement | null>(null); // a ≤ 1280 px copy for the live preview
  const viewRef = useRef<HTMLCanvasElement>(null);
  const viewFor = useRef<unknown>(null); // the settings the view shows
  const prewarmed = useRef(''); // the photo / faces every look's layers were sent to native for
  // Warm-up: on entering Maquillaje, every product's photo-only data (masks, skin / lips / lash maps, at the quick
  // and the full preview size) is computed once in the background, so the first touch of any slider is already fast.
  const warmed = useRef('');
  useEffect(() => {
    const small = smallRef.current;
    if (sec !== 'makeup' || !small || !used?.length || !opened) return;
    const key = `${faces?.indexOf(used[0])}|${small.width}`;
    if (warmed.current === key) return;
    const all = WARM_ALL;
    const t = idleAfter(1500, () => {
      warmed.current = key;
      if (!halfRef.current || halfRef.current.src !== small) {
        const c = newCanvas(Math.round(small.width / 2), Math.round(small.height / 2));
        c.getContext('2d', { willReadFrequently: true })!.drawImage(small, 0, 0, c.width, c.height);
        halfRef.current = { src: small, c };
      }
      renderRetouch(halfRef.current.c, used, all);
      idleAfter(0, () => renderRetouch(small, used, all));
    });
    return t;
  }, [sec, used, opened]); // eslint-disable-line react-hooks/exhaustive-deps
  // «Maquillar a mano»: her whole face cut from the full picture, redrawn live with everything applied
  const [pad, setPad] = useState<FacePad | null>(null);
  const [studio, setStudio] = useState<{ tool?: StudioTool; tutorial?: boolean } | null>(null);
  const studioShown = !!(studio && pad); // the studio covers the whole screen: the photo under it needn't be redrawn
  const lastChange = useRef(0);
  const fingers = useRef(0); // pointers down anywhere: the full-quality frame waits for them to lift
  useEffect(() => {
    // a finger by its touches: on a slider Android ends the POINTER as soon as it starts to slide (pointercancel), and full-
    // quality frames were drawn under the moving finger (a third of the time of a drag). The mouse by its pointer.
    const down = (e: PointerEvent) => void (e.pointerType !== 'touch' && (fingers.current = 1));
    const up = (e: PointerEvent) => void (e.pointerType !== 'touch' && (fingers.current = 0));
    const touch = (e: TouchEvent) => void (fingers.current = e.touches.length);
    const on = [['pointerdown', down], ['pointerup', up], ['pointercancel', up], ['touchstart', touch], ['touchend', touch], ['touchcancel', touch]] as [string, EventListener][];
    for (const [t, f] of on) window.addEventListener(t, f, { capture: true, passive: true });
    return () => on.forEach(([t, f]) => window.removeEventListener(t, f, true));
  }, []);
  const halfRef = useRef<{ src: HTMLCanvasElement; c: HTMLCanvasElement } | null>(null);
  const [padTick, setPadTick] = useState(0);
  const padDue = useRef('');
  const editUntil = useRef(0); // tiles wait while the photo is being edited (slider / stroke)
  const lightBuf = useRef<HTMLCanvasElement | null>(null); // Luz's working copy (see draw)
  const drawNext = useRef<(() => void) | null>(null);
  const drawFrame = useRef(0);
  useEffect(() => () => {
    cancelAnimationFrame(drawFrame.current);
    drawFrame.current = 0;
  }, []);
  const drawBuf = useRef<HTMLCanvasElement | null>(null); // the quick frames' canvas (one for all, not one per frame)
  useEffect(() => () => void (lightBuf.current && (lightBuf.current.width = lightBuf.current.height = 0)), []);
  const tileCache = useRef(tileStore); // tiles already made, per photo + face (+ colour when it matters); kept between openings
  const thumbs = useMemo(() => {
    const small = smallRef.current;
    if (!faces || !small || !opened) return [] as string[];
    return faces.map((f) => {
      const k = small.width / f.width;
      const b = f.box;
      const side = Math.max(b.w, b.h) * 1.3 * k;
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      c.getContext('2d')!.drawImage(small, (b.x + b.w / 2) * k - side / 2, (b.y + b.h / 2) * k - side / 2, side, side, 0, 0, 64, 64);
      return c.toDataURL('image/jpeg', 0.8);
    });
  }, [faces, opened]);

  // the photo + its faces
  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    (async () => {
      try {
        wanted = true;
        nativeRetouchStats.tiles.push(`dialog @${Math.round(performance.now())}`);
        const pre = media.kind === 'image' ? await facePrefetch.get(faceKey(clip, media))?.catch(() => null) : null;
        nativeRetouchStats.tiles.push(`pre${+!!pre} @${Math.round(performance.now())}`);
        if (!alive) return;
        const open = pre ? { frame: pre.full, width: pre.full.width, height: pre.full.height, draft: false } : await openFrame(clip, media, useEditor.getState().time);
        nativeRetouchStats.tiles.push(`frame @${Math.round(performance.now())}`);
        const full = open.frame;
        if (!alive) return;
        fullRef.current = full;
        sizeRef.current = { w: open.width, h: open.height, draft: open.draft };
        const k = Math.min(1, 1280 / Math.max(full.width, full.height));
        const small = newCanvas(Math.round(full.width * k), Math.round(full.height * k));
        const sctx = small.getContext('2d', { willReadFrequently: true })!;
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(full, 0, 0, small.width, small.height);
        smallRef.current = small;
        viewRef.current!.width = small.width;
        viewRef.current!.height = small.height;
        viewRef.current!.getContext('2d')!.drawImage(small, 0, 0);
        setPicShown(true);
        // (an edit that moved nothing: the faces found before it)
        const known = sameLayout(media.id).map((id) => storedFaces(id)).find((f) => f?.length);
        nativeRetouchStats.tiles.push(`detect @${Math.round(performance.now())}`);
        const found = pre?.faces ?? (known ? known.map((f) => scaleFace(f, full.width, full.height)) : await detectFaces(full, (l, t) => setDl(t && l < t ? l / t : null)));
        keepFaces(media.id, found);
        if (!pre) warmMakeupGL();
        if (!alive) return;
        setDl(null);
        nativeRetouchStats.tiles.push(`faces @${Math.round(performance.now())} pre${+!!pre} known${+!!known}`);
        setFaces(found);
        // one face: it is the one retouched; the photo opens whole and centred (tap the face to look closely)
        if (found.length === 1) (setOnly(0), compact && setZoomed(true)); // phones: you make up looking at her face
        setStatus(found.length ? '' : 'No se ha encontrado ninguna cara en esta foto. La Luz sí funciona; el resto necesita una cara visible.');
      } catch (e) {
        if (alive) setStatus(e instanceof Error ? e.message : 'No se pudo analizar la foto');
      }
    })();
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // live preview on the small copy
  useEffect(() => () => void closeNativeRetouch(), []);
  useEffect(() => {
    const small = smallRef.current;
    const view = viewRef.current;
    if (!small || !view || !used) return;
    editUntil.current = performance.now() + 300;
    if (studioShown) return void hideNativeRetouch(); // (the studio's own picture: no hole under it)
    const ctx = view.getContext('2d')!;
    if (compare || !used.length) {
      void hideNativeRetouch(); // the original / no face: the page's picture
      viewFor.current = null;
      ctx.drawImage(small, 0, 0);
      return;
    }
    // While a slider is being dragged (changes < 400 ms apart) the picture is redrawn from a half-size copy, so it
    // follows the finger on phones; the full-quality frame comes once the finger rests (same result, just sharper).
    const now = performance.now();
    const dragging = now - lastChange.current < 400 || fingers.current > 0; // (the first change of a drag too)
    lastChange.current = now;
    let live = true;
    // what the native picture draws (or, `warm`, gets ahead of a drag: every brow shape step too) on `src`. false = not native
    const toNative = (src: HTMLCanvasElement, warm = false) => {
      if (!used.length || !nativeRetouchOn()) return false;
      // the skin pass runs natively too (step 1b): the page only works out the makeup's inputs (its maps come from `src`)
      const pt = (window as unknown as { __orionRetouchParts?: Record<string, number> }).__orionRetouchParts;
      const lap = (k: string, t: number) => (pt ? ((pt[k] = (pt[k] ?? 0) + performance.now() - t), performance.now()) : 0);
      let t = performance.now();
      const colour = retouchNative(src, used, p);
      t = lap('colourField', t);
      const mi = colour ? makeupInputs(src, used, p, src) : null;
      t = lap('makeupInputs', t);
      if (!colour || !mi) return false;
      // every face: its brows (prepared covers, step 2), its face art / hand strokes (step 2b), its liner / lashes (2c)
      const fs = used.map((f) => scaleFace(f, src.width, src.height));
      const light0 = mi.lights[0] ?? ([1, 1, 1] as [number, number, number]);
      const brows: ReturnType<typeof browLayers> = [], arts: ReturnType<typeof artLayers> = [], eyes: ReturnType<typeof eyeLayers> = [];
      fs.forEach((f, i) => {
        const L = mi.lights[i] ?? light0;
        brows.push(...browLayers(f, p, L, src), ...(warm ? preparedBrowLayers(f, src) : []));
        arts.push(...artLayers(f, p, L, mi.skins[i] ?? [0.6, 0.45, 0.4], skinHint() ?? null, src));
        eyes.push(...eyeLayers(f, p, L));
      });
      // «Maquillar a mano» / lip pencil / eraser over all of them (lit by the first face, as the page)
      eyes.push(...paintLayers(fs, p, src.width, src.height, light0));
      // Luz: the page's own shader inputs (maps, faces), run natively last (as paint does)
      const hairs = hairRef.current;
      const lux = hasLight(p) ? lightInputs(src.width, src.height, used, p, hairs?.small ?? null, hairs?.person ?? null, small) : null;
      if (hasLight(p) && !lux) return false;
      t = lap('layers', t);
      if (pt) pt.n = (pt.n ?? 0) + 1;
      if (!nativeRetouchFrame(view, src, colour, mi.inps, brows, arts, light0, eyes, warm, lux)) return false;
      lap('send', t);
      if (!warm) {
        const p0 = p;
        setExactFrame(() => {
          const c = copyCanvas(renderRetouch(src, used, p0, undefined, skinHint(), 0), true);
          if (hasLight(p0)) applyLight(c, used, p0, hairs?.small ?? null, hairs?.person ?? null, small);
          return c;
        });
      }
      return true;
    };
    const draw = (webSrc: HTMLCanvasElement, lagMs = 0, nativeSrc = webSrc) => {
      // a dragged slider on Android: the native picture over the photo (lib/nativeRetouch.ts, behind `orion.nativeRetouch`);
      // Luz / shape changes / several faces stay on the web for now
      if (lagMs > 0) {
        try {
          if (toNative(nativeSrc)) return;
        } catch (e) {
          // never a broken frame: the page draws it, and the reason is kept for the test scripts
          nativeRetouchStats.err = `toNative: ${String(e)}`;
        }
      }
      paint(renderRetouch(webSrc, used, p, (drawBuf.current ??= document.createElement('canvas')), skinHint(), lagMs));
    };
    // the full-quality frame in short slices (a tap's frame froze the screen ~350 ms on phones); a newer change drops it
    const drawSoft = async (src: HTMLCanvasElement) => {
      const out = await renderRetouchAsync(() => live, src, used, p, undefined, skinHint());
      if (!out || !live) return;
      paint(out);
      warmBrows(src);
    };
    const warmBrows = (src: HTMLCanvasElement) => {
      // and then, while nobody touches, the brow shapes the intensity slider will go through (~0.1 s each: they were made
      // under the moving finger)
      const h = nativeRetouchOn() ? small : halfRef.current?.src === src ? halfRef.current.c : null;
      // only the few nearest the strength in use (prepareBrows goes nearest first): all 10 steps of 70–120 ms each made the
      // second after tapping a look stutter (Galaxy S22, Dec 2026); farther ones are made under the finger, one per ~150 ms.
      // The native picture draws what the finger sees as the final frame: all of them, so no step is made mid-drag
      let left = nativeRetouchOn() ? 10 : 3;
      const next = () => {
        if (!live || !h || fingers.current > 0) return;
        let more = false;
        for (const f of used.slice(0, 2)) more = prepareBrows(h, scaleFace(f, h.width, h.height), p) || more;
        // the native picture gets what is ready so far (and, the first time, the photo, masks, art, eyes), off the finger
        // (not while opening: see openingRef)
        if (nativeRetouchOn() && !openingRef.current)
          try {
            toNative(small, true);
          } catch (e) {
            nativeRetouchStats.err = `warm: ${String(e)}`;
          }
        if (more && --left > 0) full = window.setTimeout(next, 120);
      };
      full = window.setTimeout(next, 250);
    };
    const paint = (out: HTMLCanvasElement) => {
      void hideNativeRetouch(); // the page's picture is the newest again
      viewFor.current = p;
      ctx.clearRect(0, 0, view.width, view.height);
      if (hasLight(p)) {
        // Luz at the size of what was drawn (the half-size copy while a finger drags), not of the screen: it is a
        // per-pixel pass and was 4 redraws/s on a Galaxy S22 on the full view. `out` may be cached: lit on a copy
        const lb = (lightBuf.current ??= document.createElement('canvas'));
        if (lb.width !== out.width || lb.height !== out.height) (lb.width = out.width), (lb.height = out.height);
        const lx = lb.getContext('2d')!; // (on the GPU: the retouch comes from there and Luz is a GPU pass too)
        lx.clearRect(0, 0, lb.width, lb.height);
        lx.drawImage(out, 0, 0);
        applyLight(lb, used, p, hairRef.current?.small ?? null, hairRef.current?.person ?? null, small);
        ctx.drawImage(lb, 0, 0, view.width, view.height);
      } else ctx.drawImage(out, 0, 0, view.width, view.height);
    };
    let full = 0;
    let prewarm = 0;
    // Android, native picture: every look's liner / lashes / brows / face art made and sent ahead, one look at a time
    // while nobody touches (a tap on a look then only sends its colour pass). Done once per photo and face.
    const prewarmLooks = (src: HTMLCanvasElement) => {
      const sig = `${src.width}x${src.height}|${used.length}|${clip?.id}`;
      if (!live || !used.length || prewarmed.current === sig) return;
      const colour = retouchNative(src, used, p);
      const mi = colour ? makeupInputs(src, used, p, src) : null;
      if (!mi) return;
      const fs = used.map((f) => scaleFace(f, src.width, src.height));
      const light0 = mi.lights[0] ?? ([1, 1, 1] as [number, number, number]);
      const amt = (lookAmt || 70) / 100;
      let i = 0;
      const step = async () => {
        if (!live) return;
        // only while nobody touches: wait for the finger / a fresh change to settle
        if (fingers.current > 0 || performance.now() - lastChange.current < 700) return void (prewarm = window.setTimeout(step, 300));
        const l = MAKEUP_LOOKS[i];
        if (!l) return void (prewarmed.current = sig);
        const q = { ...p, ...lookParams(l, amt) };
        const brows: ReturnType<typeof browLayers> = [], arts: ReturnType<typeof artLayers> = [], eyes: ReturnType<typeof eyeLayers> = [];
        fs.forEach((f, k) => {
          const L = mi.lights[k] ?? light0;
          brows.push(...browLayers(f, q, L, src));
          arts.push(...artLayers(f, q, L, mi.skins[k] ?? [0.6, 0.45, 0.4], skinHint() ?? null, src));
          eyes.push(...eyeLayers(f, q, L));
        });
        if (await nativeRetouchLayers(brows, arts, eyes)) {
          // and its makeup maps (skin, every product's mask), so the tap only names them
          const mq = makeupInputs(src, used, q, src);
          if (mq) await nativeRetouchMaps(mq.inps);
          i++;
        }
        if (live) prewarm = window.setTimeout(step, 40);
      };
      prewarm = window.setTimeout(step, 0);
    };
    // one draw per screen frame, always with the newest values: a new value replaces what will be drawn, it doesn't cancel
    // the frame (moving finger: every move cancelled the frame asked for by the one before, ~2 of 3 never came)
    drawNext.current = () => {
      if (!live) return;
      // Android: ONE picture, the native one (GPU), for every frame — opening, taps, drags (his decision, 22 Dec: the
      // web working out the same frame on the CPU next to it was double work). It sits behind the page, seen through a
      // hole (lib/nativeRetouch.ts), so it can never cover the panels. The page draws only when native can't (false).
      // Not while opening (until the first 5 tiles, ≤ 3 s): its first frame sends the photo / masks and its prewarm the
      // looks, which took the main thread from those tiles (5 tiles in 4.7 s, 22 Dec); the page draws meanwhile.
      if (nativeRetouchOn() && !openingRef.current) {
        try {
          if (toNative(small)) {
            if (!dragging && fingers.current <= 0) {
              warmBrows(small);
              prewarm = window.setTimeout(() => prewarmLooks(small), 900);
            }
            return;
          }
        } catch (e) {
          nativeRetouchStats.err = `frame: ${String(e)}`;
        }
      }
      // a single tap (a look, a colour) also answers at once from the quick copy; full quality follows
      if (!dragging && small.width * small.height < 400_000) return draw(small);
      if (!halfRef.current || halfRef.current.src !== small) {
        const c = newCanvas(Math.round(small.width / 2), Math.round(small.height / 2));
        c.getContext('2d', { willReadFrequently: true })!.drawImage(small, 0, 0, c.width, c.height);
        halfRef.current = { src: small, c };
      }
      draw(halfRef.current.c, dragging ? 100 : 0, small); // native: the full preview size, what the finger sees is the final frame // mid-drag the smoothing may follow in ~100 ms steps
      // full quality as soon as the finger lifts (never while it is still on the screen: no hitch mid-drag)
      // (a finger that stops without lifting: a few more quick frames, for the GPU passes that were still on their way)
      let more = dragging ? 4 : 0;
      const later = () =>
        (full = window.setTimeout(() => {
          if (fingers.current <= 0) return void drawSoft(small);
          if (more-- > 0) draw(halfRef.current!.c, 100);
          later();
        }, fingers.current > 0 ? 40 : 0));
      later();
    };
    drawFrame.current ||= requestAnimationFrame(() => {
      drawFrame.current = 0;
      drawNext.current?.();
    });
    return () => ((live = false), clearTimeout(full), clearTimeout(prewarm));
  }, [p, faces, only, compare, hairTick, studioShown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const small = smallRef.current;
    const f0 = used?.[0];
    // not only in Maquillaje: drawn in the background as soon as the faces are known, so the tab opens with them
    if (!small || !f0) return;
    let alive = true;
    void (async () => {
      const sig = `look|${clip ? faceKey(clip, media ?? { id: '' }) : ''}|${faces?.indexOf(f0)}|${small.width}`;
      let first = true;
      // the photo has just been edited: the tiles made before the edit at once, until the new ones are there (~5 s on a phone)
      const old: Record<string, string> = {};
      const same = `look|${clip?.id}|`;
      for (const [key, url] of tileCache.current) if (key.startsWith(same)) old[key.slice(key.lastIndexOf('|') + 1)] = url;
      if (Object.keys(old).length >= 8 && !tileCache.current.has(`${sig}|${MAKEUP_LOOKS[0].id}`)) (setLookThumbs(old), setLooksReady(true), (first = false));
      // opened in Retrato: the tiles wait until it has settled (3 s) or Maquillaje is opened, so they never slow its opening
      const t3 = performance.now() + 3000;
      while (alive && secRef.current !== 'makeup' && performance.now() < t3) await sleep(150);
      // His rule (22 Dec): the opening cover (≤ 3 s) waits only for the face and the first 5 tiles (made ahead by
      // prefetchFaces when the photo opened, if she gave it time); the other ~52 are made only while nobody touches the
      // screen (a scroll of the tiles or a tap pauses them; they go on ~0.7 s after), a few at a time, so she never
      // feels them. Native GPU for those when its picture already holds the photo, else the CPU.
      if (!alive) return;
      const jobs = lookJobs(small, f0, sig);
      const quiet = () => Math.max(editUntil.current, lastInput() + 700, fingers.current > 0 ? performance.now() + 150 : 0);
      const cpu = (list: typeof jobs, busy: () => number) =>
        renderTiles(
          list,
          tileCache.current,
          () => alive,
          busy,
          (part) => (setLookThumbs((o) => (first ? part : { ...o, ...part })), (first = false)),
          // the ones on screen (a phone shows ~4.5 tiles in a row): they appear together
          { n: 5, done: () => alive && setLooksReady(true), each: (made) => alive && setTilesMade(made) },
        );
      const t5 = performance.now();
      await cpu(jobs.slice(0, 5), () => editUntil.current);
      nativeRetouchStats.tiles.push(`first 5 @${Math.round(t5)} in ${Math.round(performance.now() - t5)}`);
      if (!alive) return;
      setLooksReady(true);
      if (nativeRetouchOn() && used && nativeRetouchReady() && localStorage.getItem('orion.nativeTiles') !== '0')
        await nativeLookTiles(small, used, f0, sig, tileCache.current, () => alive, () => {}, async () => {
          while (alive && performance.now() < quiet()) await sleep(120);
        }, (part) => alive && setLookThumbs((o) => ({ ...o, ...part })));
      if (alive) await cpu(jobs, quiet);
      if (alive) setLooksReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [sec, faces, only]); // eslint-disable-line react-hooks/exhaustive-deps
  const eyeItem = sec === 'makeup' ? (compact ? (pick.makeup ?? null) : openItem) : null;
  const eyeKey =
    eyeItem === 'liner' ? p.linerColor : eyeItem === 'lashes' ? p.lashColor : eyeItem === 'shadow' ? p.shadowColor : eyeItem === 'lipLiner' ? `${p.lipLinerColor}|${p.lipsColor}|${p.lipLinerWidth}` : '';
  useEffect(() => {
    const small = smallRef.current;
    const f0 = used?.[0];
    if (!small || !f0 || !eyeItem || !['liner', 'lashes', 'shadow', 'lenses', 'lipLiner', 'lips', 'foundation', 'concealer', 'contour', 'highlight', 'blush', 'shimmer', 'browMakeup'].includes(eyeItem as string)) return;
    const faceItem = ['foundation', 'contour', 'highlight', 'blush'].includes(eyeItem as string);
    let alive = true;
    void (async () => {
      const f = scaleFace(f0, small.width, small.height);
      const eyes = [eyeGeo(f, 'right'), eyeGeo(f, 'left')];
      const g = eyes[0].ew >= eyes[1].ew ? eyes[0] : eyes[1];
      let cw: number, ch: number, x0: number, y0: number;
      if (faceItem) {
        // the whole face, forehead to chin (square tiles): base, concealer, contour… are judged on all of it
        const b = f.box;
        cw = ch = Math.max(b.w, b.h) * 1.08;
        x0 = b.x + b.w / 2 - cw / 2;
        y0 = b.y + b.h * 0.5 - ch / 2;
      } else if (eyeItem === 'browMakeup') {
        // both brows, with the eyes under them
        const bl = [70, 300, 105, 334].map((i) => ({ x: f.points[i * 2], y: f.points[i * 2 + 1] }));
        const cx = (bl[0].x + bl[1].x) / 2, cy = (bl[2].y + bl[3].y) / 2;
        cw = Math.hypot(bl[1].x - bl[0].x, bl[1].y - bl[0].y) * 1.25;
        ch = cw * 0.5625;
        x0 = cx - cw / 2;
        y0 = cy - ch * 0.38;
      } else if (eyeItem === 'concealer') {
        // both eyes and the under-eye area, where concealer shows
        const cx = (eyes[0].I.x + eyes[0].O.x + eyes[1].I.x + eyes[1].O.x) / 4, cy = (eyes[0].I.y + eyes[0].O.y + eyes[1].I.y + eyes[1].O.y) / 4;
        cw = Math.hypot(eyes[0].O.x - eyes[1].O.x, eyes[0].O.y - eyes[1].O.y) * 1.35;
        ch = cw * 0.5625;
        x0 = cx - cw / 2;
        y0 = cy - ch * 0.4;
      } else if (eyeItem === 'lipLiner' || eyeItem === 'lips') {
        // the mouth, with a little room round it
        const a = { x: f.points[61 * 2], y: f.points[61 * 2 + 1] }, b2 = { x: f.points[291 * 2], y: f.points[291 * 2 + 1] };
        const mw = Math.hypot(b2.x - a.x, b2.y - a.y);
        cw = mw * 1.9;
        ch = cw * 0.5625;
        x0 = (a.x + b2.x) / 2 - cw / 2;
        y0 = (a.y + b2.y) / 2 - ch / 2;
      } else {
        // a 16:9 crop round the bigger eye, a little room above for the eyeshadow
        cw = g.ew * 2.2;
        ch = cw * 0.5625;
        x0 = (g.I.x + g.O.x) / 2 - cw / 2;
        y0 = (g.I.y + g.O.y) / 2 - ch * 0.58;
      }
      const TW = 240, TH = Math.round((TW * ch) / cw), k = TW / cw;
      const crop = newCanvas(TW, TH);
      const cctx = crop.getContext('2d', { willReadFrequently: true })!;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(small, x0, y0, cw, ch, 0, 0, TW, TH);
      stillPixels(crop); // (read once: every tile's passes then work on these pixels, no canvas read-backs)
      const points = new Float32Array(f.points.length);
      for (let i = 0; i < points.length; i++) points[i] = (f.points[i] - (i % 2 ? y0 : x0)) * k;
      const b = f.box;
      const face: Face = { points, width: TW, height: TH, box: { x: (b.x - x0) * k, y: (b.y - y0) * k, w: b.w * k, h: b.h * k } };
      const styles = PRODUCT_STYLES[eyeItem as string]?.styles ?? [];
      const variants: [string, MakeupParams][] = [
        ...styles.map((st) => [`ps:${eyeItem}:${st.id}`, st.p] as [string, MakeupParams]),
        ...((faceItem || eyeItem === 'lips' || eyeItem === 'shimmer' || eyeItem === 'browMakeup'
          ? []
          : eyeItem === 'liner'
          ? LINER_STYLES.map(([id]) => [`liner:${id}`, { liner: 1, linerStyle: id, linerColor: p.linerColor }])
          : eyeItem === 'lashes'
            ? LASH_STYLES.map(([id]) => [`lashes:${id}`, { lashes: 1, lashStyle: id, lashColor: p.lashColor }])
            : eyeItem === 'shadow'
              ? SHADOW_STYLES.map(([id]) => [`shadow:${id}`, { shadow: 0.8, shadowStyle: id, shadowColor: p.shadowColor ?? '#8b5e83' }])
                : eyeItem === 'lipLiner'
                ? LIP_LINER_STYLES.map(([id]) => [
                    `lipline:${id}`,
                    { lips: 0.55, lipsColor: p.lipsColor ?? '#c25563', lipLiner: 1, lipLinerStyle: id, lipLinerColor: p.lipLinerColor, lipLinerWidth: p.lipLinerWidth },
                  ])
                : LENS.map((c) => [`lens:${c}`, { lenses: 0.9, lensColor: c }])) as [string, MakeupParams][]),
      ];
      const sig = `tile|${clip ? faceKey(clip, media ?? { id: '' }) : ''}|${faces?.indexOf(f0)}|${small.width}`;
      await renderTiles(
        // ready-made styles and lens colours never change; liner / lashes / shadow / lip-liner tiles follow the colour
        variants.map(([key, params]) => ({
          key,
          cache: `${sig}|${key}${key.startsWith('ps:') || key.startsWith('lens:') ? '' : `|${eyeKey}`}`,
          make: () => jpegUrl(renderRetouch(crop, oneFace(face), params, tileOut()), 0.88),
        })),
        tileCache.current,
        () => alive,
        () => editUntil.current,
        (part) => Object.keys(part).length && setEyeThumbs((o) => ({ ...o, ...part })),
      );
    })();
    return () => {
      alive = false;
    };
  }, [eyeItem, eyeKey, faces, only]); // eslint-disable-line react-hooks/exhaustive-deps
  const padBase = useRef<{ crop: HTMLCanvasElement; face: Face; rect: SkinHint['rect']; key: string } | null>(null);
  /** the hair the selfie model found (so «Solo en la piel» stays off it), for a canvas showing `rect` of the photo */
  const skinHint = (rect?: SkinHint['rect']): SkinHint | null => (hairRef.current?.small ? { hair: hairRef.current.small, rect } : null);
  const padWanted = !!studio || eyeItem === 'faceArt';
  const refined = useRef<{ key: string; face: Face } | null>(null);
  const refining = useRef('');
  // her face big: painted on the real pixels as soon as the tool before has written them
  useEffect(() => {
    if (!padWanted || !sizeRef.current.draft || !clip || !media) return;
    let alive = true;
    void sourceFrame(clip, media, 0).then((c) => {
      if (!alive) return;
      fullRef.current = c;
      sizeRef.current = { ...sizeRef.current, draft: false };
      setPadTick((n) => n + 1);
    }, () => {});
    return () => void (alive = false);
  }, [padWanted, faces]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const small = smallRef.current;
    const f0 = used?.[0];
    if (!small || !f0 || sec !== 'makeup') {
      setPad(null);
      padBase.current = null;
      return;
    }
    const src = fullRef.current ?? small; // the full picture: the big view must stay sharp
    const key = `${faces?.indexOf(f0)}|${src.width}`;
    if (padBase.current?.key !== key && !padWanted && padDue.current !== key) {
      if (!opened) return; // (after the opening cover: it took ~0.7 s from the first tiles)
      // only the small «Maquillar a mano» thumbnail needs it yet: cut it after the panel has opened
      return idleAfter(1200, () => ((padDue.current = key), setPadTick((n) => n + 1)));
    }
    // the studio zooms to ~800 %: her points found again once on a sharp crop of her face (then the pad is cut again)
    if (studio && fullRef.current && refined.current?.key !== key && refining.current !== key) {
      refining.current = key;
      const t0 = performance.now();
      const f1 = scaleFace(f0, src.width, src.height);
      void refineFace(src, f1).then((rf) => {
        let d = 0;
        for (let i = 0; i < 468 * 2; i += 2) d += Math.hypot(rf.points[i] - f1.points[i], rf.points[i + 1] - f1.points[i + 1]);
        // probe: ms, and how far the points moved (mean, as a share of the face's width)
        (window as unknown as { __orionFsRefine?: unknown }).__orionFsRefine = { ms: Math.round(performance.now() - t0), moved: +(d / 468 / f1.box.w).toFixed(4), same: rf === f1 };
        refined.current = { key, face: rf };
        padBase.current = null;
        setPadTick((n) => n + 1);
      }, () => void (refined.current = { key, face: scaleFace(f0, src.width, src.height) }));
    }
    if (padBase.current?.key !== key) {
      const f = refined.current?.key === key ? refined.current.face : scaleFace(f0, src.width, src.height);
      const b = f.box;
      // the whole photo (Rafa 25 Dec: the face crop cut it), the face at the resolution it had in the old 4:5 face crop;
      // at most 2400 px a side (memory)
      const fw = Math.max(b.w * 1.45, b.h * 1.3 * 0.8), kFace = Math.min(1100, Math.max(560, fw)) / fw;
      const cw = src.width, ch = src.height, x0 = 0, y0 = 0;
      const k = Math.min(kFace, 2400 / Math.max(cw, ch));
      const TW = Math.max(2, Math.round(cw * k)), TH = Math.max(2, Math.round(ch * k));
      const crop = newCanvas(TW, TH);
      const cctx = crop.getContext('2d', { willReadFrequently: true })!;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(src, x0, y0, cw, ch, 0, 0, TW, TH);
      const points = new Float32Array(f.points.length);
      for (let i = 0; i < points.length; i++) points[i] = (f.points[i] - (i % 2 ? y0 : x0)) * k;
      const face: Face = { points, width: TW, height: TH, box: { x: (b.x - x0) * k, y: (b.y - y0) * k, w: b.w * k, h: b.h * k } };
      padBase.current = { crop, face, key, rect: { x: x0 / src.width, y: y0 / src.height, w: cw / src.width, h: ch / src.height } };
      const L = faceLightOn(crop, face);
      // her skin's tone: the cheeks under the eyes, through the face's light
      const fs = faceSpace(face);
      const cd = cctx.getImageData(0, 0, TW, TH).data;
      const acc = [0, 0, 0];
      let nn = 0;
      for (const a of [-0.45, 0.45])
        for (let dy = -0.04; dy <= 0.04; dy += 0.02)
          for (let dx = -0.08; dx <= 0.08; dx += 0.04) {
            const q = fs.from(a + dx, 0.3 + dy);
            const x = Math.round(q.x), y = Math.round(q.y);
            if (x < 0 || y < 0 || x >= TW || y >= TH) continue;
            for (let c = 0; c < 3; c++) acc[c] += cd[(y * TW + x) * 4 + c] / 255;
            nn++;
          }
      // de-lit, a very fair skin goes past 255 in red: scale it down whole (keeps its hue) instead of clipping red,
      // which made «Su tono de piel» greener than her skin
      const raw = acc.map((v, c) => v / Math.max(1, nn) / Math.max(0.6, L[c]));
      const top = Math.max(1, ...raw);
      const skinHex = nn ? hexOf(raw.map((v) => v / top)) : '#d9b49a';
      const ix = Math.max(0, -x0 * k), iy = Math.max(0, -y0 * k);
      const inside = { x: ix, y: iy, w: Math.min(TW, (src.width - x0) * k) - ix, h: Math.min(TH, (src.height - y0) * k) - iy };
      setPad({ url: '', w: TW, h: TH, face, colour: (hex: string) => litCss(hex, L), skinHex, inside });
    }
    if (!padWanted) return;
    editUntil.current = performance.now() + 300;
    let alive = true;
    let refineT = 0;
    // a slow render still on its way when one more stroke comes: it goes on to the end and the new stroke is put on it (painting
    // quickly after the finger / the remover would drop every render and show nothing until she rests)
    const before = padRun.current;
    if (before && strokesAdded(before.p, p)) before.keep = true;
    const run = { p, keep: false, done: Promise.resolve() };
    const raf = requestAnimationFrame(async () => {
      if (before?.keep) await before.done;
      const base = padBase.current;
      if (!base || !alive) return;
      // JPEG encoded off the main thread (toBlob), not toDataURL: the finger keeps its frames on phones
      const t0 = performance.now();
      const fast = padStroke(base, p);
      // opening the studio (its loader is up), undo, finger / remover: in short slices, no freeze (it was ~1 s on a Galaxy S22)
      const soft = !!studio && !fast;
      const args = [base.crop, oneFace(base.face), p, document.createElement('canvas'), skinHint(base.rect)] as const;
      let pic = fast, ended = () => {};
      try {
        if (!pic && soft) {
          let end = () => {};
          run.done = new Promise<void>((r) => (end = r));
          padRun.current = run;
          ended = () => (end(), padRun.current === run && (padRun.current = null));
          pic = await renderRetouchAsync(() => alive || run.keep, ...args);
        } else pic ??= renderRetouch(...args);
      } catch (e) {
        ended();
        if (!alive) return;
        setStudio(null); // never left behind a loader that can't end
        return setStatus(e instanceof Error ? e.message : 'No se pudo preparar la cara');
      }
      if (!pic || !(alive || run.keep)) return ended(); // a newer change draws its own
      padLast.current = { pic, p, key: base.key, memo: padLast.current?.key === base.key ? padLast.current.memo : {} };
      if (studio && !padLast.current.memo.ll) primePadMemo();
      if (!fast) padRough.current = false;
      if (studio && fast && padRough.current) {
        // the quick stroke lands over liner / lips drawn before it; once the finger rests, the real order comes back
        // (full render in slices, dropped as soon as a finger touches or anything changes)
        const q = p;
        const ok = () => alive && !document.querySelector('[data-painting]');
        refineT = window.setTimeout(async () => {
          const out = await renderRetouchAsync(ok, base.crop, oneFace(base.face), q, document.createElement('canvas'), skinHint(base.rect));
          if (!out || !ok()) return;
          if (padLast.current) padLast.current.pic = out;
          padRough.current = false;
          setPad((o) => {
            if (o?.pic && o.pic !== out) o.pic.width = o.pic.height = 0;
            return o ? { ...o, url: `live:${++padN.current}`, pic: out } : o;
          });
        }, 1200);
      }
      const pw = window as unknown as { __orionPadMs?: number[] };
      (pw.__orionPadMs ??= []).push(Math.round(performance.now() - t0));
      // the canvas itself goes to the studio (the JPEG round trip was half of the wait after a stroke, ≈0.25 s on a phone)
      // and is kept, so opening the studio shows it without rendering again; the JPEG is only for the small thumbnail
      setPad((o) => {
        if (o?.pic && o.pic !== pic) o.pic.width = o.pic.height = 0;
        return o ? { ...o, url: studio ? `live:${++padN.current}` : o.url, pic, orig: base.crop, hint: skinHint(base.rect) } : o;
      });
      ended();
      if (studio) return;
      pic.toBlob(
        (blob) => {
          if (!alive || !blob) return;
          const url = URL.createObjectURL(blob);
          const old = padUrl.current;
          padUrl.current = url;
          setPad((o) => (o ? { ...o, url } : o));
          if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
        },
        'image/jpeg',
        0.9,
      );
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      clearTimeout(refineT);
    };
  }, [sec, padWanted, p, faces, only, hairTick, padTick, opened]); // eslint-disable-line react-hooks/exhaustive-deps
  // ── «Maquillar a mano»: a new stroke is painted over the last render, not the whole pad rendered again (≈0.5 s on a
  // Galaxy S22 after every lift). The same engine and memo as the studio's live preview (drawFaceArt + FaceArtMemo,
  // only the stroke's box), at the pad's full size: what the finger saw is what stays. Anything else changed (undo, a
  // slider, a look) → the full render.
  const padRun = useRef<{ p: RetouchParams; keep: boolean; done: Promise<void> } | null>(null);
  const padLast = useRef<{ pic: HTMLCanvasElement; p: RetouchParams; key: string; memo: FaceArtMemo } | null>(null);
  const padStroke = (base: { crop: HTMLCanvasElement; face: Face; rect: SkinHint['rect']; key: string }, q: RetouchParams): HTMLCanvasElement | null => {
    const L = padLast.current;
    if (!L || L.key !== base.key || !L.pic.width) return null;
    const add = strokesOnTop(L.p, q) ?? rubbed(L.p, q);
    if (!add || add.lip.some((s) => !s.k || s.k === 'fill' || s.k === 'line')) return null; // (old lip strokes: the paint engine)
    const hl = handLight();
    if (!hl) return null;
    const W = L.pic.width, H = L.pic.height;
    const out = newCanvas(W, H);
    const ox = out.getContext('2d', { willReadFrequently: true })!;
    ox.drawImage(L.pic, 0, 0);
    const work = (padWork.current ??= document.createElement('canvas'));
    work.width = W;
    work.height = H;
    const wx = work.getContext('2d', { willReadFrequently: true })!;
    wx.drawImage(L.pic, 0, 0);
    L.memo.d = undefined; // the picture's pixels changed; its maps, masks and light did not
    L.memo.sameSize = true;
    const from = (add as { from?: number }).from;
    if (from !== undefined) {
      // the finger / the remover: every stroke again, only where it passed, from the face without paint
      const part: RubbedPart = { from };
      wx.drawImage(base.crop, 0, 0);
      drawFaceArt(wx, base.face, { faceArt: q.faceArt ?? 1, faceArtStrokes: q.faceArtStrokes } as MakeupParams, hl.light, hl.skin, skinHint(base.rect), L.memo, part);
      L.memo.d = undefined;
      const a = part.area;
      if (!a) return null;
      ox.save();
      ox.beginPath();
      ox.rect(a.x, a.y, a.w, a.h);
      ox.clip();
      ox.drawImage(base.crop, 0, 0);
      ox.drawImage(work, 0, 0);
      drawNewHandArt(ox, base.face, q, q.eyeArtStrokes ?? [], q.lipArtStrokes ?? [], hl.light);
      ox.restore();
      return out;
    }
    if (add.face.length) {
      drawFaceArt(wx, base.face, { faceArt: q.faceArt ?? 1, faceArtStrokes: add.face } as MakeupParams, hl.light, hl.skin, skinHint(base.rect), L.memo);
      ox.drawImage(work, 0, 0); // only the painted pixels (alpha = coverage), like the live preview
    }
    // liner and lips are the last things the real render draws: the same strokes on top are the same picture
    drawNewHandArt(ox, base.face, q, add.eye, add.lip, hl.light);
    // a brush over something that goes above it (liner, lips, the face's shape): the real order comes back when she rests
    if (refineWanted(q, add.face.length > 0)) padRough.current = true;
    return out;
  };
  /** finger / remover strokes over hand painting alone (nothing else on the face): see padStroke */
  const rubbed = (a: RetouchParams, b: RetouchParams) => {
    const add = strokesAdded(a, b);
    if (!add?.face.length || refineWanted(b, false) || padRough.current) return null;
    if (b.lipArtStrokes?.some((s) => !s.k || s.k === 'fill' || s.k === 'line')) return null;
    return { ...add, from: a.faceArtStrokes?.length ?? 0 };
  };
  const padWork = useRef<HTMLCanvasElement | null>(null);
  /** anything else drawn (it may sit over the new stroke in the real render) */
  const HAND = new Set(['faceArtStrokes', 'faceArt', 'eyeArtStrokes', 'eyeArt', 'lipArtStrokes', 'lipArt']);
  const refineWanted = (q: RetouchParams, brush: boolean) => (brush && !!(q.eyeArtStrokes?.length || q.lipArtStrokes?.length)) || Object.entries(q).some(([k, v]) => !HAND.has(k) && (Array.isArray(v) ? v.length > 0 : !!v));
  const padRough = useRef(false);
  /** the full-size maps worked out while nothing happens (one invisible stroke over the face), not on the first lift */
  const primePadMemo = () =>
    window.setTimeout(() => {
      const L = padLast.current, base = padBase.current;
      if (L && base && !handLight()) primeHandLight(base.crop, base.face);
      const hl = handLight();
      if (!L || !base || L.key !== base.key || L.memo.ll || !hl || !L.pic.width) return;
      const work = copyCanvas(L.pic, true);
      const pts: number[] = [];
      for (let v = -0.3; v <= 1.0001; v += 0.1) pts.push(0, v);
      // one tool of each kind of mask (skin, lids, brows), in short slices that wait while she paints
      const strokes = (['sponge', 'paint', 'browPencil'] as const).map((k) => ({ k, c: '#d9b49a', w: 1.4, o: 0.001, pts, s: 1 }));
      const g = drawFaceArtSteps(work.getContext('2d', { willReadFrequently: true })!, base.face, { faceArt: 1, faceArtStrokes: strokes } as unknown as MakeupParams, hl.light, hl.skin, skinHint(base.rect), L.memo);
      const step = () => {
        if (padBase.current !== base) return;
        if (document.querySelector('[data-painting]')) return void setTimeout(step, 150);
        const t = performance.now();
        while (performance.now() - t < 10) if (g.next().done) return void (work.width = work.height = 0);
        setTimeout(step, 0);
      };
      step();
    }, 600);
  const padUrl = useRef('');
  const padN = useRef(0);
  useEffect(() => () => void (padUrl.current && URL.revokeObjectURL(padUrl.current)), []);
  // "Brillo del pelo": the hair map, found once (the selfie model of "Quitar fondo")
  useEffect(() => {
    if (!((p.hairGlow ?? 0) || (p.backlight ?? 0) || padWanted || p.faceArtStrokes?.some((s) => s.s)) || hairRef.current || !smallRef.current) return;
    hairRef.current = { small: null, person: null };
    void portraitMasks(smallRef.current).then((m) => {
      hairRef.current = { small: m?.hair ?? null, person: m?.person ?? null };
      setHairTick((n) => n + 1);
      if (!m && p.hairGlow) setStatus('No se ha encontrado pelo en esta foto.');
    });
  }, [p.hairGlow, p.backlight, padWanted]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k: Num, v: number) => setP((o) => ({ ...o, [k]: v }));
  // undo (↶ and the phone's back button): one step per slider drag / colour
  const hist = useRef<{ p: RetouchParams; auto: number; look: string | null; lookAmt: number }[]>([]);
  const [, setHistN] = useState(0);
  const future = useRef<{ p: RetouchParams; auto: number; look: string | null; lookAmt: number }[]>([]);
  const remember = () => {
    future.current = [];
    hist.current.push({ p: { ...p }, auto, look, lookAmt });
    if (hist.current.length > 30) hist.current.shift();
    setHistN(hist.current.length);
  };
  const undoStep = () => {
    const h = hist.current.pop();
    if (!h) return;
    future.current.push({ p: { ...p }, auto, look, lookAmt });
    setP(h.p);
    setAuto(h.auto);
    setLookId(h.look);
    setLookAmt(h.lookAmt);
    setHistN(hist.current.length);
  };
  const redoStep = () => {
    const f = future.current.pop();
    if (!f) return;
    hist.current.push({ p: { ...p }, auto, look, lookAmt });
    setP(f.p);
    setAuto(f.auto);
    setLookId(f.look);
    setLookAmt(f.lookAmt);
    setHistN(hist.current.length);
  };
  useToolSteps(
    () => void finish(),
    { can: () => hist.current.length > 0, run: () => undoStep(), canRedo: () => future.current.length > 0, redo: () => redoStep() },
    () => busy,
  );
  // "Automático": every preset value times the amount (other settings stay)
  const setAutoAmt = (amt: number) => {
    setAuto(amt);
    setP((o) => {
      const n = { ...o };
      for (const [k, val] of Object.entries(RETOUCH_PRESET_AUTO)) (n as Record<string, unknown>)[k] = typeof val === 'number' ? (val * amt) / 100 : val;
      return n;
    });
  };
  const valueOf = (k: Key) =>
    k === 'auto'
      ? auto
      : k === 'look'
        ? look ? lookAmt : 0
        : k === 'paint' || k === 'faceArt'
          ? (p[k === 'paint' ? 'paintStrokes' : 'faceArtStrokes']?.length || (k === 'faceArt' && (p.eyeArtStrokes?.length || p.lipArtStrokes?.length)) ? Math.round((p[k] ?? 1) * 100) : 0)
          : Math.round(((p[k] as number | undefined) ?? 0) * 100);
  // a look: its products at `amt` %, the rest of the kit cleared (Rostro / Piel / Luz untouched)
  const applyLook = (id: string | null, amt: number) => {
    if (id === null) {
      // «Ninguno»: no look at all, every product a look sets goes off
      setLookId(null);
      setLookAmt(0);
      setP((o) => {
        const n: Record<string, unknown> = { ...o };
        for (const k of LOOK_KEYS) n[k] = undefined;
        return n as typeof o;
      });
      return;
    }
    const l = MAKEUP_LOOKS.find((x) => x.id === id);
    if (!l) return;
    setLookId(id);
    setLookAmt(amt);
    setP((o) => ({ ...o, ...lookParams(l, amt / 100) }));
  };
  const change = (fn: (o: RetouchParams) => RetouchParams, record = true) => {
    if (record) remember();
    setP(fn);
  };
  // Pincel: strokes in picture units (0…1), radius from the face size
  const brushR = () => {
    const f = used?.[0];
    const rel = f ? f.box.w / f.width : 0.3;
    return [0.018, 0.035, 0.07][brush.size] * rel;
  };
  const paintAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))];
  };
  const paintRing = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setRing({ x: e.clientX, y: e.clientY, d: brushR() * 2 * r.width });
  };
  // no «Aplicar»: leaving (✕, back, another tool) keeps what was done; ⌘Z in the project takes it back
  const finish = () => (hist.current.length && !busy ? apply() : busy ? undefined : onClose());
  const apply = async () => {
    if (!clip || !media || !fullRef.current || !used || (!used.length && !hasLight(p))) return;
    setBusy(true);
    editUntil.current = Infinity; // the style tiles still being made wait (they took 2 s of the save on a Galaxy S22)
    let full = fullRef.current, photo = media;
    const clipId = clip.id, m = media, faces0 = used, p0 = p;
    const hint = (rect?: SkinHint['rect']) => skinHint(rect);
    const hair = hairRef.current?.small ?? null, person = hairRef.current?.person ?? null;
    // Retrato closes at once with what is on its screen as the clip's new picture; the full-size one is made in the
    // background (a card with its progress) and takes its place in the same picture (lib/draftPicture.ts)
    const { w: W, h: H, draft } = sizeRef.current, png = /\.png$/i.test(m.name), type = png ? 'image/png' : 'image/jpeg';
    const id = `retouch-${clipId}-${Date.now()}`;
    const lit = (c: HTMLCanvasElement) => applyLight(c, faces0, p0, hair, person);
    const bake = async (): Promise<Blob> => {
      let out: HTMLCanvasElement = full;
      try {
        if (draft) photo = await settled(m); // (its turn: the tool before has finished)
        // full size, one go, as little memory as possible (several full-size copies at once made Android kill the
        // WebView on a 28 MP photo): the preview's caches go first, then only the faces' area is redone (bakeRetouch)
        await releaseToolMemorySoon(); // also the preview's GPU contexts, the prefetched photo and idle AI models
        // a big picture: the light (smooth by nature) worked out on a ≤3.9 MP copy, on the GPU, and its change added back
        // (3 s on the CPU at full size on a Galaxy S22; 1 s even on the 8 MP copy of the retouch)
        const light = { run: (c: HTMLCanvasElement) => (c.width * c.height > 4_000_000 ? addSmallChange(c, 3_900_000, lit, true) : lit(c)), used: false };
        const t0 = performance.now();
        // Android: only the change is worked out here, on a small copy; the full-size photo stays out of the page
        if (nativePhotoSave() && m.kind === 'image') {
          full.width = full.height = 0;
          fullRef.current = null;
          try {
            const est = Math.max(1000, 0.00022 * W * H);
            const tick2 = setInterval(() => updateTask(id, { progress: Math.min(0.9, 0.02 + (0.88 * (performance.now() - t0)) / est) }), 150);
            try {
              await openPhoto(photo.file);
              const { layers, field } = await retouchLayers(photo.file, W, H, faces0, p0, hint, hasLight(p0) ? (c) => (lit(c), c) : null);
              performance.measure('save.bake', { start: t0 }); // read by scripts/perf.mjs
              const t1 = performance.now();
              const blob = await composePhoto(W, H, layers, field, png);
              performance.measure('save.replace', { start: t1 });
              return blob;
            } finally {
              clearInterval(tick2);
            }
          } catch (e) {
            photoSaveFailed(e);
            out = full = await sourceFrame(clip, photo, 0);
          }
        } else if (draft) out = full = await sourceFrame(clip, photo, 0);
        // the loader's percentage moves while the bake runs: its length is guessed from the last save (ms per pixel)
        const px = full.width * full.height;
        const expect = Math.max(1500, saveRate() * px);
        const timer = setInterval(() => updateTask(id, { progress: Math.min(0.85, 0.02 + (0.83 * (performance.now() - t0)) / expect) }), 150);
        try {
          if (faces0.length) out = await bakeRetouchAsync(full, faces0, p0, hint, hasLight(p0) ? light : undefined);
        } finally {
          clearInterval(timer);
        }
        performance.measure('save.bake', { start: t0 }); // read by scripts/perf.mjs
        if (faces0.length) saveRate((performance.now() - t0) / px);
        updateTask(id, { progress: 0.86 });
        await tick();
        if (hasLight(p0) && !light.used) {
          if (out === full) {
            // the photo itself is never changed: Luz on a copy
            out = copyCanvas(full, true);
          }
          out = out.width * out.height > 4_000_000 ? await addSmallChangeAsync(out, 3_900_000, lit, true) : lit(out); // in place
        }
        updateTask(id, { progress: 0.9 });
        const t1 = performance.now();
        const blob = await encodePicture(out, type, 0.95, out !== full); // freed once encoded
        performance.measure('save.replace', { start: t1 });
        return blob;
      } finally {
        if (out !== full) out.width = out.height = 0;
        endTask(id);
      }
    };
    try {
      // what she sees; drawn again only when the screen isn't up to date (leaving straight from «Maquillar a mano»)
      let shown = viewRef.current && viewFor.current === p0 ? copyCanvas(viewRef.current) : null;
      // the native picture on screen: its own frame (no web redraw)
      shown ??= await nativeRetouchShot(png);
      const small = smallRef.current;
      if (!shown && small) {
        shown = copyCanvas(faces0.length ? renderRetouch(small, faces0, p0, undefined, hint()) : small, true);
        if (hasLight(p0)) applyLight(shown, faces0, p0, hair, person, small);
      }
      if (!shown) throw new Error('No se pudo aplicar el retoque');
      beginTask(id, 'Aplicando retoque…'); // in the background (top bar's jobs pill)
      const made = await pictureSoon(clipId, m, shown, W, H, type, 'retocada', 'Retoque aplicado', bake, {}, false);
      if (hasGeometry(p0)) shapeChanged(made.id);
    } catch (e) {
      endTask(id);
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo aplicar el retoque');
    }
    onClose();
  };

  if (!clip || !media) return null;
  const [ck, , bi] = cur;
  const paintMode = sec === 'makeup' && ck === 'paint' && (compact || openItem === 'paint');
  /** one slider's new value (−100…100 / 0…100): the 0 pulls a little, easy to go back to "untouched" */
  const setValue = (k: Key, raw: number) => {
    let v = raw;
    if (Math.abs(v) <= 4) {
      if (valueOf(k) !== 0) navigator.vibrate?.(8);
      v = 0;
    }
    if (k === 'auto') setAutoAmt(v);
    else if (k === 'look') applyLook(look ?? MAKEUP_LOOKS[0].id, v);
    else set(k, v / 100);
  };
  const sliderOf = (k: Key, bipolar: boolean) => (
    <Range
      min={bipolar ? -100 : 0}
      max={100}
      value={valueOf(k)}
      onPointerDown={remember}
      onChange={(e) => setValue(k, Number(e.target.value))}
      onDoubleClick={() => setValue(k, 0)}
    />
  );
  const openDetail = (k: Key) => {
    setPick((o) => ({ ...o, [key]: k }));
    setOpenItem(k);
    if (k === 'auto' && auto === 0) (remember(), setAutoAmt(100)); // (a step like any other: without it, closing lost it)
    if (k === 'faceArt') setStudio({}); // «Maquillar a mano» goes straight to the full-screen studio
  };
  const detail = !compact && sec === 'makeup' && openItem ? items.find((i) => i[0] === openItem) : undefined;
  // the picked face, with some room around it, in the small copy's pixels
  const small = smallRef.current;
  const pf = faces && only !== null ? faces[only] : null;
  const focusBox =
    !small || !pf || !zoomed
      ? null
      : (() => {
          const k = small.width / pf.width;
          const b = pf.box;
          const m = 0.25;
          return { x: (b.x - b.w * m) * k, y: (b.y - b.h * m) * k, w: b.w * (1 + 2 * m) * k, h: b.h * (1 + 2 * m) * k };
        })();
  const val = valueOf(ck);
  const makeupOptions = (
    <MakeupOptions
      item={ck as MakeupItem}
      p={p}
      change={change}
      brush={brush}
      setBrush={setBrush}
      look={look}
      lookAmt={lookAmt}
      lookThumbs={lookThumbs}
      eyeThumbs={eyeThumbs}
      pad={pad}
      openStudio={(tool, tutorial) => setStudio({ tool, tutorial })}
      setLook={(id) => (remember(), applyLook(id, lookAmt || 70))}
    />
  );
  return (
    <Modal onClose={onClose} canClose={!busy} className={`erase-modal retouch-modal portrait ${compact ? 'portrait-float' : ''}`} testId="retouch" style={compact ? ({ '--dock': `${insets.bottom}px` } as CSSProperties) : undefined}>
      <ToolHead ref={headRef} onClose={() => void finish()} closeId="retouch-close" closeDisabled={busy} onUndo={undoStep} canUndo={hist.current.length > 0} onRedo={redoStep} canRedo={future.current.length > 0} back={hist.current.length} fwd={future.current.length} title={onlyMakeup ? 'Maquillaje' : 'Retrato'}>
        <HoldCompare on={compare} set={setCompare} />
      </ToolHead>
      <div className="portrait-stage" onPointerDown={() => more && setMore(false)}>
        <ZoomStage
          insets={compact ? insets : undefined}
          w={smallRef.current?.width ?? 1}
          h={smallRef.current?.height ?? 1}
          pad={0}
          focus={focusBox}
          dragPan={!paintMode}
          extra={
            <button
              title="Mantén pulsado para ver la foto original"
              onPointerDown={() => setCompare(true)}
              onPointerUp={() => setCompare(false)}
              onPointerLeave={() => setCompare(false)}
            >
              <Eye size={16} />
            </button>
          }
          onPinchStart={() => {
            // the first finger of a pinch began a stroke: drop it
            if (painting.current === null) return;
            painting.current = null;
            setP((o) => ({ ...o, paintStrokes: (o.paintStrokes ?? []).slice(0, -1) }));
          }}
        >
          <canvas
            ref={viewRef}
            className={paintMode ? 'mk-paint' : ''}
            data-loupe={paintMode ? '' : 'off'}
            onPointerDown={(e) => {
              if (!paintMode || e.button !== 0 || !faces?.length) return;
              e.currentTarget.setPointerCapture?.(e.pointerId);
              painting.current = e.pointerId;
              const [x, y] = paintAt(e);
              change((o) => ({
                ...o,
                paint: o.paintStrokes?.length ? o.paint : 1,
                paintStrokes: [...(o.paintStrokes ?? []), { c: brush.color, r: brushR(), o: 0.55, pts: [x, y], e: brush.erase || undefined }],
              }));
            }}
            onPointerMove={(e) => {
              if (!paintMode) return;
              paintRing(e);
              if (painting.current !== e.pointerId) return;
              const [x, y] = paintAt(e);
              setP((o) => {
                const all = [...(o.paintStrokes ?? [])];
                const last = all[all.length - 1];
                if (!last) return o;
                const n = last.pts.length;
                if (Math.hypot(x - last.pts[n - 2], y - last.pts[n - 1]) < last.r * 0.3) return o;
                all[all.length - 1] = { ...last, pts: [...last.pts, x, y] };
                return { ...o, paintStrokes: all };
              });
            }}
            onPointerUp={() => (painting.current = null)}
            onPointerCancel={() => (painting.current = null)}
            onPointerLeave={() => setRing(null)}
          />
        </ZoomStage>
        {paintMode && ring && <span className="brush-ring cutout-ring" style={{ position: 'fixed', left: ring.x, top: ring.y, width: ring.d, height: ring.d }} />}
        {faces && faces.length > 0 && !busy && (
          // the faces found: pick one to retouch it alone and see it up close (or all of them)
          <div className="face-pick" data-testid="face-pick">
            {faces.length > 1 && (
              <button className={only === null ? 'active' : ''} title="Todas las caras, foto entera" onClick={() => (setOnly(null), setZoomed(false))}>
                <Users size={16} />
              </button>
            )}
            {faces.map((f, i) => (
              <button
                key={i}
                className={only === i ? 'active' : ''}
                data-face={i}
                title={only === i && zoomed ? 'Ver la foto entera' : faces.length > 1 ? 'Retocar solo esta cara y verla de cerca' : 'Ver la cara de cerca'}
                onClick={() => (only === i ? setZoomed(!zoomed) : (setOnly(i), setZoomed(true)))}
              >
                {thumbs[i] ? <img src={thumbs[i]} alt="" draggable={false} /> : i + 1}
              </button>
            ))}
          </div>
        )}
        {/* while applying, the editor-wide loader (busy task) is the only one */}
        {/* only while the face is being found (nothing works without it); the look tiles fill in by themselves after
            (waiting for 8 of them kept the cover up ~6 s when Maquillaje was opened right after the photo, 22 Dec) */}
        {!busy && !faces && dl != null && <WorkLoader key="faces" label="Preparando la IA que encuentra la cara…" progress={dl ?? undefined} />}
        {faces && !busy && status && <div className="erase-loading retouch-status">{status}</div>}
      </div>
      {/* phones: everything below floats on the photo, in one compact dock */}
      <DockOrNot dock={compact} dockRef={dockRef} more={more}>
      {compact && !onlyMakeup && !entered ? (
        <ToolTiles
          items
          className="portrait-secs"
          tiles={[
            ...SECTIONS.map(([id, label]) => ({ id: id as string, label, icon: id === 'retouch' ? <SecRetouch size={24} /> : id === 'face' ? <SecFace size={24} /> : id === 'light' ? <SecLight size={24} /> : <SecMakeup size={24} />, data: { 'data-retouch-tab': id } })),
            { id: 'liquify', label: 'Remodelar', icon: <SecLiquify size={24} />, data: { 'data-retouch-tab': 'liquify' } },
          ]}
          onPick={(id) => {
            if (id === 'liquify') return void (async () => {
              if (busy) return;
              if (hist.current.length) await apply();
              else onClose();
              openLiquify(clipId);
            })();
            setSec(id as Section);
            setOpenItem(null);
            setChosen(false);
            setEntry({ p: { ...p }, auto, look, lookAmt });
            setEntered(true);
          }}
        />
      ) : compact && (!onlyMakeup || entered) ? (
        <SectionHead
          title={onlyMakeup ? items.find((x) => x[0] === ck)?.[1] ?? 'Maquillaje' : drilled ? itemLabel(ck) : SECTIONS.find((x) => x[0] === sec)?.[1] ?? ''}
          onCancel={() => {
            if (drilled) return setChosen(false); // one level back: the section's tools
            if (entry && (entry.p !== p || entry.auto !== auto || entry.look !== look || entry.lookAmt !== lookAmt)) {
              remember();
              setP(entry.p);
              setAuto(entry.auto);
              setLookId(entry.look);
              setLookAmt(entry.lookAmt);
            }
            setEntered(false);
          }}
          onDone={() => (drilled ? setChosen(false) : setEntered(false))}
          onBack={() => (hist.current.length ? undoStep() : setEntered(false))}
          undo={{ can: () => hist.current.length > 0, run: undoStep, canRedo: () => future.current.length > 0, redo: redoStep }}
        />
      ) : null}
      {!compact && (<>
      <div className="portrait-sections" hidden={onlyMakeup}>
        {SECTIONS.map(([id, label]) => (
          <button key={id} className={sec === id ? 'active' : ''} data-retouch-tab={id} onClick={() => (setSec(id), setOpenItem(null))}>
            {label}
          </button>
        ))}
        {/* «Remodelar» (body / any shape) is its own tool: what was done here is kept, then it opens */}
        <button
          data-retouch-tab="liquify"
          title="Deforma con el dedo o el ratón: empujar, girar, reducir, aumentar"
          onClick={() =>
            void (async () => {
              if (busy) return;
              if (hist.current.length) await apply();
              else onClose();
              openLiquify(clipId);
            })()
          }
        >
          Remodelar
        </button>
      </div>
      {sec === 'face' && (
        <div className="portrait-parts">
          {PARTS.map(([id, label]) => (
            <button key={id} className={part === id ? 'active' : ''} onClick={() => setPart(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      </>)}
      {compact && !onlyMakeup && !entered ? null : compact ? (
        <>
          {/* phones: one slider for the picked item, the items in a row, its options under them */}
          <label className="portrait-slider" hidden={ck === 'look' && !look ? true : onlyMakeup ? !entered : (sec === 'makeup' && val === 0 && ck !== 'look') || (sec !== 'makeup' && !chosen)}>
            <b className="num">{val}</b>
            {sliderOf(ck, bi)}
          </label>
          {/* makeup: its options above the categories (the categories stay at the bottom, like the canvas) */}
          {sec === 'makeup' && (!onlyMakeup || entered) && <div className="portrait-opts">{makeupOptions}</div>}
          {!(onlyMakeup && entered) && !drilled && <ToolTiles
            items
            className={sec === 'face' ? 'portrait-face-row' : undefined}
            tiles={
              sec === 'face'
                ? PARTS.flatMap(([pt, plabel]) => FACE[pt].map(([k, label, , Icon], i) => ({ id: k, label, icon: <Icon size={24} />, on: valueOf(k) !== 0, sep: i === 0, data: i === 0 ? { 'data-part': plabel } : undefined })))
                : items.map(([k, label, , Icon]) => ({ id: k, label, icon: <Icon size={24} />, on: valueOf(k) !== 0 }))
            }
            active={chosen || sec === 'makeup' || onlyMakeup ? ck : undefined}
            onPick={(k) => {
              setChosen(true);
              // Rostro: one row with every part; the part follows the picked tool
              const pt = sec === 'face' ? PARTS.find(([x]) => FACE[x].some((i) => i[0] === k))?.[0] ?? part : part;
              if (pt !== part) setPart(pt);
              const kk = sec === 'face' ? `face:${pt}` : key;
              setPick((o) => ({ ...o, [kk]: k }));
              if (k === 'auto' && auto === 0) (remember(), setAutoAmt(100));
              if (k === 'faceArt') setStudio({});
              // Maquillaje (phones): a category opens alone, under «✕ name ✓»
              if (onlyMakeup && k !== 'faceArt') (setEntry({ p: { ...p }, auto, look, lookAmt }), setEntered(true));
            }}
            attr="data-item"
          />}
          {sec === 'makeup' && (!onlyMakeup || entered) && ck !== 'look' && (
            <>
              <button className="portrait-more" onClick={() => setMore(!more)} title={more ? 'Menos opciones' : 'Más opciones: estilos, colores, textura…'}>
                {more ? <ChevronDown size={16} /> : <ChevronUp size={16} />} {more ? 'Menos' : 'Más'}
              </button>
            </>
          )}
        </>
      ) : sec !== 'makeup' ? (
        // computers: every setting is a row with its own slider
        <div className="portrait-rows">
          {items.map(([k, label, b2, Icon]) => (
            <label key={k} className={`portrait-row ${valueOf(k) !== 0 ? 'on' : ''}`} data-item={k}>
              <span className="portrait-row-head">
                <Icon size={16} />
                <span>{label}</span>
                <b className="num">{valueOf(k)}</b>
              </span>
              {sliderOf(k, b2)}
            </label>
          ))}
        </div>
      ) : detail ? (
        // a makeup product's own page
        <div className="mk-detail" data-testid="mk-detail">
          <button className="mk-back" onClick={() => (setOpenItem(null), detail[0] === 'paint' && setRing(null))}>
            <ChevronLeft size={18} /> <span>{detail[1]}</span>
          </button>
          <label className="portrait-slider mk-intensity">
            <span>Intensidad</span>
            {sliderOf(detail[0], detail[2])}
            <b className="num">{valueOf(detail[0])}</b>
          </label>
          {makeupOptions}
        </div>
      ) : (
        <div className="portrait-grid">
          {items.map(([k, label, , Icon]) => (
            <button key={k} className={`portrait-item ${valueOf(k) !== 0 ? 'on' : ''}`} data-item={k} onClick={() => openDetail(k)}>
              <Icon size={24} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}
      </DockOrNot>
    {studio && used?.[0] && !pad?.pic && <QuickLoader key="studio" label="Preparando el maquillaje" solid />}
    {studio && pad && (
      <FaceStudio
        pad={pad}
        p={p}
        change={change}
        onClose={() => setStudio(null)}
        palettes={{ ...STUDIO_PALETTES, sponge: [...STUDIO_PALETTES.sponge] }}
        startTool={studio.tool}
        startTutorial={studio.tutorial}
        lookThumbs={lookThumbs}
      />
    )}
    </Modal>
  );
}

/** Phones, inside a Retrato section or a makeup category: «✕ title ✓»; back = undo the last step, then leave. */
function SectionHead({ title, onCancel, onDone, onBack, undo }: { title: string; onCancel: () => void; onDone: () => void; onBack: () => void; undo: Parameters<typeof useBack>[1] }) {
  useBack(onBack, undo);
  return (
    <div className="portrait-sechead">
      <button className="icon-btn" title="Cancelar: quita lo hecho aquí" onClick={onCancel}>
        <XIcon size={22} />
      </button>
      <b>{title}</b>
      <button className="icon-btn" title="Hecho: volver" onClick={onDone}>
        <CheckIcon size={22} />
      </button>
    </div>
  );
}

/** Phones: the controls in one floating dock over the photo («Más» opens the rest); computers: as they are. */
function DockOrNot({ dock, dockRef, more, children }: { dock: boolean; dockRef: RefObject<HTMLDivElement | null>; more: boolean; children: ReactNode }) {
  if (!dock) return <>{children}</>;
  return (
    <div className={`portrait-dock ${more ? 'more' : ''}`} ref={dockRef}>
      {children}
    </div>
  );
}

// Retrato closed: the prefetched full-size photo goes (faces are found again next time)
onToolRelease(() => facePrefetch.clear());
