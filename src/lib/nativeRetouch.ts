import { Capacitor, registerPlugin } from '@capacitor/core';
import { MAKEUP_FS, passExtras, passTextures, passUniforms } from './makeupGL';
import { stillPixels } from './canvas';
import { sendBytes } from './nativePhotoSave';
import { RETOUCH_SHADERS, type retouchNative } from './faceRetouch';
import type { ArtLayer, BrowLayer } from './faceArt';
import type { EyeLayer } from './makeup';
import { LIGHT_FS, type LightInputs } from './portraitLightGL';
const eyeIds = new Map<string, number>();

/** brow covers native holds, by id (a new view starts empty: see closeNativeRetouch) */
let browIds = new WeakMap<object, number>();
let browSeq = 0;
import { noteEngine } from './engineLog';

/**
 * The native picture for Retrato / Maquillaje sliders (step 1, Android, `orion.nativeRetouch = '1'` while it is
 * incomplete): while a finger drags, a GL view over the photo (RetouchView.java) draws the photo after the skin pass
 * plus the pixel makeup with the same shader as makeupGL.ts. Native keeps the picture and the look's maps; per frame only
 * the uniforms cross the bridge (S22 test: 118 fps native vs 62 for WebGL + page canvas, docs/agents/performance.md).
 * Not drawn yet natively (step 2): brows / face art / lashes / liner, shape changes, Luz → those frames stay on the web.
 * When the finger lifts the web draws the exact frame and the view hides.
 */
type Input = Parameters<typeof passUniforms>[0];
interface Api {
  open(o: { fs: string; bil: string; fin: string; light: string }): Promise<void>;
  place(o: { x: number; y: number; w: number; h: number; cx: number; cy: number; cw: number; ch: number; bg?: number[] }): Promise<void>;
  base(o: { w: number; h: number; pix?: string; id?: number }): Promise<void>;
  masks(o: { w: number; h: number; a?: string; b?: string; aId?: number; bId?: number }): Promise<void>;
  brow(o: { id: number; x: number; y: number; w: number; h: number; cov: string; lit: string; moves: { X: number; Y: number; BW: number; BH: number; g: number; gw: number; gh: number; d: string }[] }): Promise<void>;
  art(o: { id: number; x: number; y: number; w: number; h: number; skinL: number; aux1: string; aux2: string; layers: { ch: number; px: string }[] }): Promise<void>;
  eye(o: { id: number; x: number; y: number; w: number; h: number; data: string }): Promise<void>;
  field(o: { gw: number; gh: number; cell: number; x: number; y: number; w: number; h: number; d: string; fresh: boolean }): Promise<void>;
  lightMap(o: { k: number; w: number; h: number; px: string }): Promise<void>;
  pass(o: Record<string, unknown>): Promise<void>;
  map(o: { id: number; w: number; h: number; f: number; data?: string; dataId?: number }): Promise<void>;
  tiles(o: { looks: unknown[]; crop: number[]; size: number }): Promise<{ tiles: string[]; ms: number }>;
  draw(o: { passes: { idx: number; ints: Record<string, number[]>; floats: Record<string, number[]>; rect: number[]; img: number[] }[]; colour: Record<string, number[]>; sw: number; sh: number; brows: { id: number; amt: number; C: number[] }[]; arts: { id: number; scale: number }[]; light: number[]; eyes: { id: number; kind: number; amt: number; C: number[]; ks: number[] }[]; warp: boolean; lux: Record<string, unknown> | null }): Promise<{ ms: number; drawn: number }>;
  hide(): Promise<void>;
  close(): Promise<void>;
  snap(o: { png: boolean }): Promise<{ data: string }>;
}
const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<Api>('RetouchView') : null;
let broken = false;
// on by default on Android (his choice, 21 Dec 2026, after testing it by eye); `orion.nativeRetouch = '0'` turns it off, and
// any failure sends the rest of the session back to the page (noted in the engine log)
export const nativeRetouchOn = () => !!Native && !broken && localStorage.getItem('orion.nativeRetouch') !== '0';

/**
 * Bytes for native: as a binary message when the WebView can ("#<id>", RetouchView.buf takes them; 22 Dec: deflate +
 * base64 of a look's maps / layers was ~2 s of the first native tiles on the S22 while the CPU was busy). Else big
 * buffers deflated (zlib, the browser's own) before base64 ("z:…"); small ones as they are.
 */
async function pack(a: ArrayBufferView): Promise<string> {
  const id = sendBytes(a);
  if (id) return `#${id}`;
  if (a.byteLength < 1 << 16 || typeof CompressionStream === 'undefined') return b64(a);
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const z = new Uint8Array(await new Response(new Blob([u as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  return z.length < u.length * 0.8 ? 'z:' + b64(z) : b64(a);
}

const B64 = new TextEncoder().encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/');
const ascii = new TextDecoder();
/**
 * Base64 with a table into bytes, one decode at the end: the old String.fromCharCode + btoa took ~0.75 s per look tap on
 * the S22 (most of the wait before the native frame, 22 Dec).
 */
function b64(a: ArrayBufferView) {
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const n = u.length, full = n - (n % 3);
  const out = new Uint8Array(Math.ceil(n / 3) * 4);
  let o = 0;
  for (let i = 0; i < full; i += 3) {
    const v = (u[i] << 16) | (u[i + 1] << 8) | u[i + 2];
    out[o++] = B64[v >> 18];
    out[o++] = B64[(v >> 12) & 63];
    out[o++] = B64[(v >> 6) & 63];
    out[o++] = B64[v & 63];
  }
  if (n - full === 1) {
    const v = u[full] << 16;
    out[o++] = B64[v >> 18];
    out[o++] = B64[(v >> 12) & 63];
    out[o++] = 61;
    out[o++] = 61;
  } else if (n - full === 2) {
    const v = (u[full] << 16) | (u[full + 1] << 8);
    out[o++] = B64[v >> 18];
    out[o++] = B64[(v >> 12) & 63];
    out[o++] = B64[(v >> 6) & 63];
    out[o++] = 61;
  }
  return ascii.decode(out);
}

let opened: Promise<void> | null = null;
let sentBase: HTMLCanvasElement | null = null;
let sentMasks: unknown = null;
let sentWarp: unknown = null;
let warpBox: number[] | null = null;
let sentLight: unknown[] = [];
let sentMapsBy: unknown[][] = [];
/** what each face's pass textures held last time (only changed ones are sent again) */
let sentTex: { mw: number; mh: number; t: Float32Array[]; hash: Float32Array; lash: Float32Array | null }[] = [];

/*
 * The makeup maps by id (22 Dec): each map (light, skin, every product's mask) goes to native ONCE as a one-channel
 * texture; a pass then names its 14 maps and native puts the shader's 4 textures together on the GPU. With the looks'
 * maps sent ahead (prewarm), a tap sends numbers only. `mapsOff`: the phone can't (no float render targets): old way.
 */
type Keyed = Float32Array & { mapKey?: string };
let mapSeq = 0;
let mapsOff = false;
const mapByArr = new WeakMap<Float32Array, number>();
const mapByKey = new Map<string, number>();
const mapSent = new Set<number>();
function mapId(a: Float32Array | null | undefined): number {
  if (!a) return 0;
  let id = mapByArr.get(a);
  if (id) return id;
  const k = (a as Keyed).mapKey;
  id = k ? mapByKey.get(k) : undefined;
  if (!id) {
    id = ++mapSeq;
    if (k) mapByKey.set(k, id);
  }
  mapByArr.set(a, id);
  return id;
}
/** a pass's 14 maps as ids (t1: lr lg lb skin · t2: g0–3 · t3: g4–7 · t4: lashes / mascara), sending the new ones */
async function sendMaps(inp: Input): Promise<number[] | null> {
  if (mapsOff) return null;
  const list: (Float32Array | null)[] = [inp.lr, inp.lg, inp.lb, inp.skinMap, ...inp.g.slice(0, 8), inp.minL || inp.lash ? inp.g[8] : null, inp.minL];
  const ids = list.map(mapId);
  for (let i = 0; i < list.length; i++) {
    const a = list[i], id = ids[i];
    if (!a || mapSent.has(id)) continue;
    // the photo's light (lr lg lb) stays float; masks are 0…1: bytes
    const u = i < 3 ? null : toU8(a);
    try {
      // binary message when it can (deflate + base64 was most of the ~2.2 s of the first looks' maps, 22 Dec)
      const raw = u ?? a, dataId = sendBytes(raw);
      await Native!.map(dataId ? { id, w: inp.mw, h: inp.mh, f: u ? 0 : 1, dataId } : { id, w: inp.mw, h: inp.mh, f: u ? 0 : 1, data: await pack(raw) });
    } catch (e) {
      if (String(e).includes('nofloat')) mapsOff = true;
      return null;
    }
    mapSent.add(id);
    nativeRetouchStats.sent++;
  }
  while (ids.length < 16) ids.push(0);
  return ids.slice(0, 14);
}
/** Made ahead (RetouchDialog prewarm): the maps of another look's passes. */
export async function nativeRetouchMaps(inps: Input[]) {
  if (!nativeRetouchOn() || !opened || mapsOff) return false;
  await opened;
  for (const inp of inps) if (!(await sendMaps(inp))) return false;
  return true;
}

/**
 * The native picture has this photo and its skin masks (a first frame was drawn): tiles can be made. (No makeup pass
 * needed: a photo opened without makeup draws none — 22 Dec, why the tiles never ran.)
 */
export const nativeRetouchReady = () => nativeRetouchOn() && !!opened && !mapsOff && !!sentBase && !!sentMasks;

/** One look for the look tiles: what its frame needs, as worked out by the page (RetouchDialog nativeTiles). */
export interface TileLook {
  colour: NonNullable<ReturnType<typeof retouchNative>>;
  inps: Input[];
  brows: BrowLayer[];
  arts: ArtLayer[];
  eyes: EyeLayer[];
  light: number[];
}
/**
 * Android: the look tiles on the native GPU (RetouchView.tiles): each look drawn off-screen with the photo, masks,
 * maps and layers already there (only ids and numbers cross; new maps / layers are sent first), its face crop shrunk
 * to `size` px, JPEG data URLs back. null = not possible now (no frame drawn yet, other masks, native off).
 * Was ~150–430 ms a tile on the CPU (S22, 22 Dec).
 */
export async function nativeRetouchTiles(looks: TileLook[], crop: [number, number, number], size: number): Promise<string[] | null> {
  const why = (s: string) => (nativeRetouchStats.tiles.push(s), null);
  if (!nativeRetouchOn() || !opened || mapsOff || !sentBase) return why(`pre ${nativeReadyWhy()}`);
  await opened;
  const out: unknown[] = [];
  // per face: the hash grid / lash map native's pass textures hold now (sent once, then "=")
  const had = looks[0]?.inps.map((_, fi) => (sentMapsBy[fi] ? sentTex[fi] : undefined)) ?? [];
  const ms = { maps: 0, extra: 0, layers: 0, n: mapSent.size };
  let tt = performance.now();
  const lap = (k: 'maps' | 'extra' | 'layers') => ((ms[k] += performance.now() - tt), (tt = performance.now()));
  for (const L of looks) {
    if (L.colour.masks !== sentMasks) return why('masks');
    const passes: unknown[] = [];
    for (let fi = 0; fi < L.inps.length; fi++) {
      const inp = L.inps[fi];
      tt = performance.now();
      const ids = await sendMaps(inp);
      lap('maps');
      if (!ids) return why('maps');
      const x = passExtras(inp), prevX = had[fi];
      const same = !!prevX && prevX.mw === inp.mw && prevX.mh === inp.mh;
      passes.push({
        idx: fi, w: inp.w, h: inp.h, mw: inp.mw, mh: inp.mh, ids,
        hash: same && sameFloats(x.hash, prevX.hash) ? '=' : await pack(x.hash), hw: x.hw, hh: x.hh,
        lash: same && (x.lash ? sameFloats(x.lash.a, prevX.lash ?? undefined) : !prevX.lash) ? '=' : x.lash ? await pack(x.lash.a) : '',
        lw: x.lash?.w ?? 0, lh: x.lash?.h ?? 0,
      });
      had[fi] = { mw: inp.mw, mh: inp.mh, t: [], hash: x.hash, lash: x.lash?.a ?? null };
      lap('extra');
    }
    tt = performance.now();
    const { bl, al, el } = await sendLayers(L.brows, L.arts, L.eyes);
    lap('layers');
    const drawPasses = L.inps.map((inp, fi) => {
      const u = passUniforms(inp);
      return { idx: fi, ints: u.i, floats: u.f, rect: [...inp.rect], img: [inp.imgX, inp.imgY] };
    });
    out.push({ passes, draw: { passes: drawPasses, colour: L.colour.uni, sw: L.colour.sw, sh: L.colour.sh, brows: bl, arts: al, light: L.light, eyes: el, warp: false, lux: null } });
  }
  try {
    nativeRetouchStats.tiles.push(`send maps ${Math.round(ms.maps)} (${mapSent.size - ms.n} new) extra ${Math.round(ms.extra)} layers ${Math.round(ms.layers)}`);
    const r = await Native!.tiles({ looks: out, crop, size });
    nativeRetouchStats.jobMs.push(-Math.round(r.ms)); // (negative: a tiles job, for the scripts)
    return r.tiles;
  } catch (e) {
    nativeRetouchStats.err = `tiles: ${String(e)}`;
    return null;
  } finally {
    // native's pass textures now hold the last tile's look: the next frame sends its own pass again (ids: cheap)
    sentMapsBy = [];
  }
}
/** 0…1 floats as bytes (null when any value is outside) */
function toU8(a: Float32Array) {
  const u = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (!(v >= 0 && v <= 1)) return null;
    u[i] = Math.round(v * 255);
  }
  return u;
}
function sameFloats(a: Float32Array | undefined, b: Float32Array | undefined) {
  if (!a || !b || a.length !== b.length) return false;
  if (a === b) return true;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
let placed = '';
let shown = false;
let busy = false;
/** bumped when the web takes the picture back: frames asked for before it must not show */
let gen = 0;
let next: (() => Promise<void>) | null = null;
/** ms each native frame took to draw (for the test scripts) */
export const nativeRetouchStats = { frames: 0, ms: 0, sent: 0, why: [] as number[], calls: 0, err: '', jobMs: [] as number[], hides: 0, closes: 0, drawn: 0, tiles: [] as string[] };
/** why the native look tiles did / didn't run (scripts): opened, base, maps of face 0, maps off */
export const nativeReadyWhy = () => `o${+!!opened}b${+!!sentBase}k${+!!sentMasks}x${+mapsOff}`;

const mapsKey = (i: Input, b: unknown) => [b, i.lr, i.lg, i.lb, i.skinMap, ...i.g, i.minL, i.lash?.a, i.w, i.h, i.mw, i.mh, i.cell, i.imgX, i.imgY];
const sameKey = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, k) => v === b[k]);

/** the nearest ancestor that clips (the zoomed photo overflows it) */
function clipEl(el: HTMLElement): HTMLElement | null {
  for (let e = el.parentElement; e; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.overflow !== 'visible' || s.overflowX !== 'visible' || s.overflowY !== 'visible') return e;
  }
  return null;
}

/*
 * The native picture lives BEHIND the page (RetouchView.java, 22 Dec 2026): while it shows the frame, <html> gets
 * `native-hole` (styles.css), which makes the path to it transparent (stage, modal, app, body), hides the page's own
 * picture and the editor under the dialog. Panels, guides and buttons stay on top by themselves. When the page draws
 * again (hideNativeRetouch) the class goes and the page covers it.
 */
let viewEl: HTMLCanvasElement | null = null;
let clipFor: HTMLCanvasElement | null = null;
let clipBox: HTMLElement | null = null;
let stageBg: number[] = [14 / 255, 14 / 255, 16 / 255];
const hole = (on: boolean) => document.documentElement.classList.toggle('native-hole', on);
function placeArgs(view: HTMLCanvasElement) {
  // the clipping frame found once per view (getComputedStyle up the tree every screen frame cost ~40 ms a tap)
  if (clipFor !== view) (clipFor = view), (clipBox = clipEl(view));
  const r = view.getBoundingClientRect(), ce = clipBox, c = ce?.getBoundingClientRect() ?? { left: 0, top: 0, width: innerWidth, height: innerHeight };
  // the stage's colour (themes): read while the page still paints it
  if (ce && !document.documentElement.classList.contains('native-hole')) {
    const m = getComputedStyle(ce).backgroundColor.match(/[\d.]+/g);
    if (m && m.length >= 3 && (m.length < 4 || +m[3] > 0)) stageBg = m.slice(0, 3).map((v) => +v / 255);
  }
  const key = [r.left, r.top, r.width, r.height, c.left, c.top, c.width, c.height].map(Math.round).join();
  return { key, a: { x: r.left, y: r.top, w: r.width, h: r.height, cx: c.left, cy: c.top, cw: c.width, ch: c.height, bg: stageBg } };
}
/** while the native frame shows: follow the photo's place every screen frame (zoom, pan, panels), one call per change */
let following = false;
let placing = false;
function follow() {
  if (following) return;
  following = true;
  const tick = () => {
    if (!shown || !viewEl || !viewEl.isConnected) return void (following = false);
    const { key, a } = placeArgs(viewEl);
    if (key !== placed && !placing) {
      placing = true;
      placed = key;
      void Native!.place(a).catch(() => {}).finally(() => (placing = false));
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** The brow covers, face art stages and liner / lashes native doesn't have yet (kept there by id); their draw list. */
async function sendLayers(brows: BrowLayer[], arts: ArtLayer[], eyes: EyeLayer[]) {
  // the brow covers (one per style and shape step)
  const bl: { id: number; amt: number; C: number[] }[] = [];
  for (const b of brows) {
    let id = browIds.get(b.key);
    if (!id) {
      id = ++browSeq;
      const d = b.dense();
      // a shaped style's hair moves (moveBrow), applied before its mix: each a displacement grid (dx, dy interleaved)
      const moves = b.moves.map((m) => {
        const g = new Float32Array(m.gw * m.gh * 2);
        for (let i = 0; i < m.gw * m.gh; i++) (g[i * 2] = m.DX[i]), (g[i * 2 + 1] = m.DY[i]);
        return { X: m.X, Y: m.Y, BW: m.BW, BH: m.BH, g: m.g, gw: m.gw, gh: m.gh, d: b64(g) };
      });
      await Native!.brow({ id, x: b.x, y: b.y, w: b.w, h: b.h, cov: await pack(d.cov), lit: await pack(d.lit), moves });
      browIds.set(b.key, id);
      nativeRetouchStats.sent++;
    }
    bl.push({ id, amt: b.amt, C: b.C });
  }
  // the face art stages likewise (after the brows, as quickArt draws them)
  const al: { id: number; scale: number }[] = [];
  for (const a of arts) {
    let id = browIds.get(a.key);
    if (!id) {
      id = ++browSeq;
      const d = a.dense();
      await Native!.art({ id, x: a.x, y: a.y, w: a.w, h: a.h, skinL: a.skinL, aux1: await pack(d.aux1), aux2: await pack(d.aux2), layers: await Promise.all(d.layers.map(async (l) => ({ ch: l.ch, px: await pack(l.px) }))) });
      browIds.set(a.key, id);
      nativeRetouchStats.sent++;
    }
    al.push({ id, scale: a.scale });
  }
  // liner and lashes (after the face art, as drawEyeVectors comes after quickArt); keyed by style and place, not by
  // amount: a photo has a few dozen at most (all the looks are made ahead, see nativeRetouchLayers)
  const el: { id: number; kind: number; amt: number; C: number[]; ks: number[] }[] = [];
  for (const e of eyes) {
    let id = eyeIds.get(e.key);
    if (!id) {
      id = ++browSeq;
      await Native!.eye({ id, x: e.x, y: e.y, w: e.w, h: e.h, data: await pack(e.dense()) });
      if (eyeIds.size > 80) eyeIds.clear();
      eyeIds.set(e.key, id);
      nativeRetouchStats.sent++;
    }
    el.push({ id, kind: e.kind, amt: e.amt, C: e.C, ks: e.ks });
  }
  return { bl, al, el };
}

/**
 * Made ahead while nobody touches (RetouchDialog, after opening): the layers of other looks, sent to native so a tap on
 * a look only has to send its colour pass (S22: a look with new liner / lashes 650–730 ms → the colour pass alone).
 * One call at a time, after the frame jobs; false = not now (native off / busy).
 */
let layering = false;
export async function nativeRetouchLayers(brows: BrowLayer[], arts: ArtLayer[], eyes: EyeLayer[]) {
  if (!nativeRetouchOn() || !opened || busy || layering) return false;
  layering = true;
  try {
    await opened;
    await sendLayers(brows, arts, eyes);
    return true;
  } catch {
    return false;
  } finally {
    layering = false;
  }
}

/**
 * Draws this slider frame natively. false = not taken (more than one face, nothing native can draw it with): the
 * caller draws it on the web. `base` = the photo after the skin pass (same canvas while only the makeup moves).
 */
export function nativeRetouchFrame(view: HTMLCanvasElement, src: HTMLCanvasElement, colour: NonNullable<ReturnType<typeof retouchNative>>, inps: Input[], brows: BrowLayer[] = [], arts: ArtLayer[] = [], light: number[] = [1, 1, 1], eyes: EyeLayer[] = [], warm = false, lightIn: LightInputs | null = null): boolean {
  if (!nativeRetouchOn()) return false;
  if (!warm) nativeRetouchStats.calls++;
  const g = gen;
  const job = async () => {
    if (g !== gen && !warm) return;
    const T = (s: string, t: number) => nativeRetouchStats.tiles.push(`${s} ${Math.round(performance.now() - t)}`);
    let t = performance.now();
    if (src !== sentBase) nativeRetouchStats.tiles.push(`job start @${Math.round(t)} warm${+warm}`);
    opened ??= Native!.open({ fs: MAKEUP_FS, bil: RETOUCH_SHADERS.bil(), fin: RETOUCH_SHADERS.fin(), light: LIGHT_FS });
    await opened;
    if (src !== sentBase) T('open', t);
    viewEl = view;
    const pa = placeArgs(view);
    if (pa.key !== placed && !warm) {
      await Native!.place(pa.a);
      placed = pa.key;
    }
    // the photo (premultiplied, as the web pass's texture) and the skin masks: once each; the skin pass runs natively per frame
    if (src !== sentBase) {
      nativeRetouchStats.why.push(-2);
      t = performance.now();
      const px = new Uint8Array(stillPixels(src));
      T(`pixels ${src.width}x${src.height}`, t), (t = performance.now());
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3];
        if (a < 255) (px[i] = (px[i] * a + 127) / 255), (px[i + 1] = (px[i + 1] * a + 127) / 255), (px[i + 2] = (px[i + 2] * a + 127) / 255);
      }
      T('premul', t), (t = performance.now());
      // as one binary message (PhotoSave's channel); else plain base64 (deflating a photo took 1.6–1.8 s on the S22
      // while the CPU tiles ran and hardly shrank it: 3.9 → 1.7 MB)
      const id = sendBytes(px);
      T(`pack ${id ? 'bin' : 'b64'}`, t), (t = performance.now());
      await Native!.base(id ? { w: src.width, h: src.height, id } : { w: src.width, h: src.height, pix: b64(px) });
      T('base', t);
      sentBase = src;
      sentMapsBy = [];
      nativeRetouchStats.sent++;
    }
    if (colour.masks !== sentMasks) {
      const m = colour.masks;
      t = performance.now();
      // binary too (deflating them took ~1 s on the S22 while the CPU tiles ran)
      const aId = sendBytes(m.a), bId = aId ? sendBytes(m.b) : null;
      await Native!.masks(aId && bId ? { w: m.w, h: m.h, aId, bId } : { w: m.w, h: m.h, a: await pack(m.a), b: await pack(m.b) });
      T(`masks ${m.w}x${m.h}`, t);
      sentMasks = m;
      nativeRetouchStats.sent++;
    }
    // each face's makeup pass: its maps when they change (native keeps one texture set per face)
    for (let fi = 0; fi < inps.length; fi++) {
      const inp = inps[fi];
      const nk = mapsKey(inp, sentBase);
      if (sameKey(nk, sentMapsBy[fi] ?? [])) continue;
      // the maps by id: only new ones cross (none for a look made ahead); native puts the 4 textures together
      const ids = await sendMaps(inp);
      if (ids) {
        const x = passExtras(inp);
        const prevX = sentMapsBy[fi] ? sentTex[fi] : undefined;
        const same = !!prevX && prevX.mw === inp.mw && prevX.mh === inp.mh;
        await Native!.pass({
          idx: fi, w: inp.w, h: inp.h, mw: inp.mw, mh: inp.mh, ids,
          hash: same && sameFloats(x.hash, prevX.hash) ? '=' : await pack(x.hash), hw: x.hw, hh: x.hh,
          lash: same && (x.lash ? sameFloats(x.lash.a, prevX.lash ?? undefined) : !prevX.lash) ? '=' : x.lash ? await pack(x.lash.a) : '',
          lw: x.lash?.w ?? 0, lh: x.lash?.h ?? 0,
        });
        sentTex[fi] = { mw: inp.mw, mh: inp.mh, t: [], hash: x.hash, lash: x.lash?.a ?? null };
        sentMapsBy[fi] = nk;
        nativeRetouchStats.sent++;
        continue;
      }
      const t = passTextures(inp);
      // only the textures that changed since this face's last pass ("=" = keep): a new look mostly changes colours,
      // and resending all of them was ~1 s of a tap on the S22 (bridge + Java decode)
      const prev = sentMapsBy[fi] ? sentTex[fi] : undefined;
      const keep = (a: Float32Array | undefined, b: Float32Array | undefined) => !!prev && prev.mw === inp.mw && prev.mh === inp.mh && sameFloats(a, b);
      const enc = (a: Float32Array, b: Float32Array | undefined) => (keep(a, b) ? '=' : pack(a));
      // the region maps (0…1) as bytes when they fit: a new look changes them, 2 × 10.9 MB of base64 as floats
      const encMap = async (a: Float32Array, b: Float32Array | undefined): Promise<[string, string]> => {
        if (keep(a, b)) return ['=', ''];
        const u = toU8(a);
        return u ? [await pack(u), 'u8'] : [await pack(a), ''];
      };
      // all packed at once (the deflates run side by side)
      const [[m2, q2], [m3, q3], e1, e4, eh, el] = await Promise.all([
        encMap(t.t[1], prev?.t[1]), encMap(t.t[2], prev?.t[2]), enc(t.t[0], prev?.t[0]), enc(t.t[3], prev?.t[3]), enc(t.hash, prev?.hash),
        prev && prev.mw === inp.mw && prev.mh === inp.mh && (t.lash ? sameFloats(t.lash.a, prev.lash ?? undefined) : !prev.lash) ? '=' : t.lash ? pack(t.lash.a) : '',
      ]);
      await Native!.pass({
        idx: fi, w: inp.w, h: inp.h, mw: inp.mw, mh: inp.mh,
        t1: e1, t2: m2, q2, t3: m3, q3, t4: e4,
        hash: eh, hw: t.hw, hh: t.hh, lash: el, lw: t.lash?.w ?? 0, lh: t.lash?.h ?? 0,
      });
      sentTex[fi] = { mw: inp.mw, mh: inp.mh, t: t.t, hash: t.hash, lash: t.lash?.a ?? null };
      sentMapsBy[fi] = nk;
      nativeRetouchStats.sent++;
    }
    const passes = inps.map((inp, fi) => {
      const u = passUniforms(inp);
      return { idx: fi, ints: u.i, floats: u.f, rect: [...inp.rect], img: [inp.imgX, inp.imgY] };
    });
    const { bl, al, el } = await sendLayers(brows, arts, eyes);
    // a shape change: its displacement grid, sent when it changes (the exact frame's own, full precision)
    const wp = colour.warp;
    const tw = performance.now();
    if (wp && wp !== sentWarp) {
      // only the nodes that move (and those that moved last time, back to 0): the rest of the grid is zero
      const { gw, gh, d } = wp;
      let i0 = gw, j0 = gh, i1 = -1, j1 = -1;
      for (let j = 0; j < gh; j++)
        for (let i = 0; i < gw; i++) {
          const k = (j * gw + i) * 2;
          if (d[k] !== 0 || d[k + 1] !== 0) (i0 = Math.min(i0, i)), (i1 = Math.max(i1, i)), (j0 = Math.min(j0, j)), (j1 = Math.max(j1, j));
        }
      const fresh = !warpBox || warpBox[4] !== gw || warpBox[5] !== gh;
      if (!fresh && warpBox) (i0 = Math.min(i0, warpBox[0])), (j0 = Math.min(j0, warpBox[1])), (i1 = Math.max(i1, warpBox[2])), (j1 = Math.max(j1, warpBox[3]));
      if (i1 < i0) (i0 = j0 = 0), (i1 = j1 = 0);
      const bw = i1 - i0 + 1, bh = j1 - j0 + 1, sub = new Float32Array(bw * bh * 2);
      for (let j = 0; j < bh; j++) sub.set(d.subarray(((j0 + j) * gw + i0) * 2, ((j0 + j) * gw + i1 + 1) * 2), j * bw * 2);
      await Native!.field({ gw, gh, cell: wp.cell, x: i0, y: j0, w: bw, h: bh, d: b64(sub), fresh });
      warpBox = [i0, j0, i1, j1, gw, gh];
      sentWarp = wp;
      const pt = (window as unknown as { __orionRetouchParts?: Record<string, number> }).__orionRetouchParts;
      if (pt) (pt.warpSend = (pt.warpSend ?? 0) + performance.now() - tw), (pt.warpN = (pt.warpN ?? 0) + 1);
    }
    // Luz (last, over everything, as the page's paint): its maps when they change, then only the sliders and the faces
    let lu: Record<string, unknown> | null = null;
    if (lightIn) {
      const maps = [lightIn.hair, lightIn.person, lightIn.softPerson, lightIn.low, lightIn.mean];
      for (let k = 0; k < maps.length; k++) {
        const m = maps[k];
        if (sentLight[k] === m) continue;
        let px = '', w = 0, h = 0;
        if (m) {
          const b = new Uint8Array(m.w * m.h);
          for (let i = 0; i < b.length; i++) b[i] = Math.round(Math.max(0, Math.min(1, m.data[i])) * 255);
          (px = b64(b)), (w = m.w), (h = m.h);
        }
        await Native!.lightMap({ k, w, h, px });
        sentLight[k] = m;
      }
      const A: number[] = [], B: number[] = [], C: number[] = [];
      for (const f of lightIn.faces) A.push(f.ox, f.oy, f.rx, f.ry), B.push(f.right.x, f.right.y, f.down.x, f.down.y), C.push(f.cx, f.cy, f.r);
      lu = { flash: lightIn.flash, back: lightIn.back, glow: lightIn.glow, n: lightIn.faces.length, hair: !!lightIn.hair, person: !!lightIn.person, A, B, C };
    }
    if (warm) return; // everything is there for the next drag
    const res = await Native!.draw({ passes, colour: colour.uni, sw: colour.sw, sh: colour.sh, brows: bl, arts: al, light, eyes: el, warp: !!wp, lux: lu });
    nativeRetouchStats.frames++;
    nativeRetouchStats.ms += res.ms;
    nativeRetouchStats.drawn = res.drawn;
    // the web drew the exact frame meanwhile: this one must not stay over it
    if (g !== gen) {
      placed = '';
      await Native!.hide();
    } else if (!shown) {
      shown = true;
      // the page lets it through once the native frame is on screen (two screen frames: no flash of the empty stage),
      // and not while the «getting sharp» cover blurs the app (the native picture can't be blurred with it)
      const open = () => {
        if (!shown || g !== gen) return;
        if (document.querySelector('.prep-cover')) return void setTimeout(open, 120);
        hole(true);
        follow();
      };
      requestAnimationFrame(() => requestAnimationFrame(open));
    }
  };
  const run = async (j: () => Promise<void>) => {
    busy = true;
    const t0 = performance.now();
    try {
      await j();
    } catch (e) {
      broken = true;
      nativeRetouchStats.err = String(e);
      noteEngine('ai:retouch-view', 'web', `native retouch picture failed: ${String(e)}`);
      void hideNativeRetouch();
    }
    busy = false;
    if (!warm) nativeRetouchStats.jobMs.push(Math.round(performance.now() - t0));
    const n = next;
    next = null;
    if (n && !broken) void run(n);
  };
  // (a warm-up never replaces a frame waiting to be drawn)
  if (busy) {
    if (!warm || !next) next = job;
  } else void run(job);
  return true;
}

/** Test: the web's exact frame for the last native one (set by RetouchDialog) */
let exact: (() => HTMLCanvasElement) | null = null;
export const setExactFrame = (f: () => HTMLCanvasElement) => void (exact = f);
/**
 * Test (`__orionRetouchCompare`): the last native frame against the web's exact render of the same values. Mean
 * difference per channel (0–255), share of pixels off by more than 8, and the worst box of 32 px (where to look).
 */
export async function compareNativeFrame() {
  if (!Native || !exact) return null;
  const r = await (Native as unknown as { read(): Promise<{ w: number; h: number; px: string }> }).read();
  const n = Uint8Array.from(atob(r.px), (c) => c.charCodeAt(0));
  const c = exact();
  if (c.width !== r.w || c.height !== r.h) return { error: `size ${c.width}x${c.height} vs ${r.w}x${r.h}` };
  const wv = stillPixels(c);
  let sum = 0, cnt = 0, off = 0, max = 0;
  const B = 32, bw = Math.ceil(r.w / B), boxes = new Float64Array(bw * Math.ceil(r.h / B));
  for (let i = 0; i < r.w * r.h; i++) {
    if (wv[i * 4 + 3] < 250 || n[i * 4 + 3] < 250) continue;
    let d = 0;
    for (let k = 0; k < 3; k++) d += Math.abs(wv[i * 4 + k] - n[i * 4 + k]);
    sum += d / 3;
    cnt++;
    if (d / 3 > 8) off++;
    if (d / 3 > max) max = d / 3;
    boxes[Math.floor(i / r.w / B) * bw + Math.floor((i % r.w) / B)] += d / 3;
  }
  let worst = 0;
  for (let i = 1; i < boxes.length; i++) if (boxes[i] > boxes[worst]) worst = i;
  return { w: r.w, h: r.h, px: cnt, max: Math.round(max), frames: nativeRetouchStats.frames, mean: +(sum / Math.max(1, cnt)).toFixed(2), off8: +((off * 100) / Math.max(1, cnt)).toFixed(2), worstBox: [(worst % bw) * B, Math.floor(worst / bw) * B] };
}

/** The web drew the exact frame: the native view steps aside (kept, so the next drag starts at once). */
/**
 * What the native picture shows now (its newest values), as a canvas of its size; null = the page's own picture is the one
 * shown (or native can't). Retrato's closing picture: drawing it again on the web compiled its shaders on the page (~0.12 s
 * on the S22). Native reads and encodes it; the page decodes it off the main thread.
 */
export async function nativeRetouchShot(png: boolean): Promise<HTMLCanvasElement | null> {
  if (!Native || broken || !shown) return null;
  try {
    for (let k = 0; (busy || next) && k < 100; k++) await new Promise((res) => setTimeout(res, 20)); // (the last frame sent)
    if (!shown) return null;
    const { data } = await Native.snap({ png });
    const b = await createImageBitmap(await (await fetch(data)).blob());
    const c = document.createElement('canvas');
    (c.width = b.width), (c.height = b.height);
    c.getContext('2d')!.drawImage(b, 0, 0);
    b.close();
    return c;
  } catch {
    return null;
  }
}

export async function hideNativeRetouch() {
  nativeRetouchStats.hides++;
  next = null;
  gen++;
  hole(false);
  if (!Native || !shown) return;
  shown = false;
  placed = '';
  await Native.hide().catch(() => {});
}

/** The tool closed: the view and its GPU memory go. */
export async function closeNativeRetouch() {
  nativeRetouchStats.closes++;
  next = null;
  gen++;
  hole(false);
  viewEl = null;
  if (!Native || !opened) return;
  opened = null;
  sentBase = null;
  sentMasks = null;
  sentWarp = null;
  warpBox = null;
  sentLight = [];
  browIds = new WeakMap();
  eyeIds.clear();
  sentMapsBy = [];
  sentTex = [];
  mapSent.clear();
  mapByKey.clear();
  placed = '';
  shown = false;
  await Native.close().catch(() => {});
}

