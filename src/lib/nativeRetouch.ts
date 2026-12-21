import { Capacitor, registerPlugin } from '@capacitor/core';
import { MAKEUP_FS, passTextures, passUniforms } from './makeupGL';
import { stillPixels } from './canvas';
import { RETOUCH_SHADERS, type retouchNative } from './faceRetouch';
import type { ArtLayer, BrowLayer } from './faceArt';
import type { EyeLayer } from './makeup';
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
  open(o: { fs: string; bil: string; fin: string }): Promise<void>;
  place(o: { x: number; y: number; w: number; h: number; cx: number; cy: number; cw: number; ch: number }): Promise<void>;
  base(o: { w: number; h: number; pix: string }): Promise<void>;
  masks(o: { w: number; h: number; a: string; b: string }): Promise<void>;
  brow(o: { id: number; x: number; y: number; w: number; h: number; cov: string; lit: string }): Promise<void>;
  art(o: { id: number; x: number; y: number; w: number; h: number; skinL: number; aux1: string; aux2: string; layers: { ch: number; px: string }[] }): Promise<void>;
  eye(o: { id: number; x: number; y: number; w: number; h: number; data: string }): Promise<void>;
  pass(o: Record<string, unknown>): Promise<void>;
  draw(o: { ints: Record<string, number[]> | null; floats: Record<string, number[]> | null; rect: number[] | null; img: number[] | null; colour: Record<string, number[]>; sw: number; sh: number; brows: { id: number; amt: number; C: number[] }[]; arts: { id: number; scale: number }[]; light: number[]; eyes: { id: number; kind: number; amt: number; C: number[]; ks: number[] }[] }): Promise<{ ms: number; drawn: number }>;
  hide(): Promise<void>;
  close(): Promise<void>;
}
const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<Api>('RetouchView') : null;
let broken = false;
export const nativeRetouchOn = () => !!Native && !broken && localStorage.getItem('orion.nativeRetouch') === '1';

function b64(a: ArrayBufferView) {
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

let opened: Promise<void> | null = null;
let sentBase: HTMLCanvasElement | null = null;
let sentMasks: unknown = null;
let sentMaps: unknown[] = [];
let placed = '';
let shown = false;
let busy = false;
/** bumped when the web takes the picture back: frames asked for before it must not show */
let gen = 0;
let next: (() => Promise<void>) | null = null;
/** ms each native frame took to draw (for the test scripts) */
export const nativeRetouchStats = { frames: 0, ms: 0, sent: 0, why: [] as number[], calls: 0, err: '', jobMs: [] as number[], hides: 0, closes: 0, drawn: 0 };

const mapsKey = (i: Input, b: unknown) => [b, i.lr, i.lg, i.lb, i.skinMap, ...i.g, i.minL, i.lash?.a, i.w, i.h, i.mw, i.mh, i.cell, i.imgX, i.imgY];
const sameKey = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, k) => v === b[k]);

/** the nearest ancestor that clips (the zoomed photo overflows it) */
function clipOf(el: HTMLElement) {
  for (let e = el.parentElement; e; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.overflow !== 'visible' || s.overflowX !== 'visible' || s.overflowY !== 'visible') return e.getBoundingClientRect();
  }
  return { left: 0, top: 0, width: innerWidth, height: innerHeight };
}

/**
 * Draws this slider frame natively. false = not taken (more than one face, nothing native can draw it with): the
 * caller draws it on the web. `base` = the photo after the skin pass (same canvas while only the makeup moves).
 */
export function nativeRetouchFrame(view: HTMLCanvasElement, src: HTMLCanvasElement, colour: NonNullable<ReturnType<typeof retouchNative>>, inps: Input[], brows: BrowLayer[] = [], arts: ArtLayer[] = [], light: number[] = [1, 1, 1], eyes: EyeLayer[] = []): boolean {
  if (!nativeRetouchOn() || inps.length > 1) return false;
  nativeRetouchStats.calls++;
  const inp = inps[0] ?? null, g = gen;
  const job = async () => {
    if (g !== gen) return;
    opened ??= Native!.open({ fs: MAKEUP_FS, bil: RETOUCH_SHADERS.bil(), fin: RETOUCH_SHADERS.fin() });
    await opened;
    const r = view.getBoundingClientRect(), c = clipOf(view);
    const pk = [r.left, r.top, r.width, r.height, c.left, c.top, c.width, c.height].map(Math.round).join();
    if (pk !== placed) {
      await Native!.place({ x: r.left, y: r.top, w: r.width, h: r.height, cx: c.left, cy: c.top, cw: c.width, ch: c.height });
      placed = pk;
    }
    // the photo (premultiplied, as the web pass's texture) and the skin masks: once each; the skin pass runs natively per frame
    if (src !== sentBase) {
      nativeRetouchStats.why.push(-2);
      const px = new Uint8Array(stillPixels(src));
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3];
        if (a < 255) (px[i] = (px[i] * a + 127) / 255), (px[i + 1] = (px[i + 1] * a + 127) / 255), (px[i + 2] = (px[i + 2] * a + 127) / 255);
      }
      await Native!.base({ w: src.width, h: src.height, pix: b64(px) });
      sentBase = src;
      sentMaps = [];
      nativeRetouchStats.sent++;
    }
    if (colour.masks !== sentMasks) {
      const m = colour.masks;
      await Native!.masks({ w: m.w, h: m.h, a: b64(m.a), b: b64(m.b) });
      sentMasks = m;
      nativeRetouchStats.sent++;
    }
    if (inp && !sameKey(mapsKey(inp, sentBase), sentMaps)) {
      const nk = mapsKey(inp, sentBase);
      nativeRetouchStats.why.push(sentMaps.length ? nk.findIndex((v, k) => v !== sentMaps[k]) : -1);
      const t = passTextures(inp);
      await Native!.pass({
        w: inp.w, h: inp.h, mw: inp.mw, mh: inp.mh,
        t1: b64(t.t[0]), t2: b64(t.t[1]), t3: b64(t.t[2]), t4: b64(t.t[3]),
        hash: b64(t.hash), hw: t.hw, hh: t.hh, lash: t.lash ? b64(t.lash.a) : '', lw: t.lash?.w ?? 0, lh: t.lash?.h ?? 0,
      });
      sentMaps = nk;
      nativeRetouchStats.sent++;
    }
    const u = inp ? passUniforms(inp) : null;
    // the brow covers native doesn't have yet (one per style and shape step; kept there by id)
    const bl: { id: number; amt: number; C: number[] }[] = [];
    for (const b of brows) {
      let id = browIds.get(b.key);
      if (!id) {
        id = ++browSeq;
        const d = b.dense();
        await Native!.brow({ id, x: b.x, y: b.y, w: b.w, h: b.h, cov: b64(d.cov), lit: b64(d.lit) });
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
        await Native!.art({ id, x: a.x, y: a.y, w: a.w, h: a.h, skinL: a.skinL, aux1: b64(d.aux1), aux2: b64(d.aux2), layers: d.layers.map((l) => ({ ch: l.ch, px: b64(l.px) })) });
        browIds.set(a.key, id);
        nativeRetouchStats.sent++;
      }
      al.push({ id, scale: a.scale });
    }
    // liner and lashes (after the face art, as drawEyeVectors comes after quickArt)
    const el: { id: number; kind: number; amt: number; C: number[]; ks: number[] }[] = [];
    for (const e of eyes) {
      let id = eyeIds.get(e.key);
      if (!id) {
        id = ++browSeq;
        await Native!.eye({ id, x: e.x, y: e.y, w: e.w, h: e.h, data: b64(e.dense()) });
        if (eyeIds.size > 20) eyeIds.clear();
        eyeIds.set(e.key, id);
        nativeRetouchStats.sent++;
      }
      el.push({ id, kind: e.kind, amt: e.amt, C: e.C, ks: e.ks });
    }
    const res = await Native!.draw({ ints: u?.i ?? null, floats: u?.f ?? null, rect: inp ? [...inp.rect] : null, img: inp ? [inp.imgX, inp.imgY] : null, colour: colour.uni, sw: colour.sw, sh: colour.sh, brows: bl, arts: al, light, eyes: el });
    nativeRetouchStats.frames++;
    nativeRetouchStats.ms += res.ms;
    nativeRetouchStats.drawn = res.drawn;
    // the web drew the exact frame meanwhile: this one must not stay over it
    if (g !== gen) {
      placed = '';
      await Native!.hide();
    } else shown = true;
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
    nativeRetouchStats.jobMs.push(Math.round(performance.now() - t0));
    const n = next;
    next = null;
    if (n && !broken) void run(n);
  };
  if (busy) next = job;
  else void run(job);
  return true;
}

/** The web drew the exact frame: the native view steps aside (kept, so the next drag starts at once). */
export async function hideNativeRetouch() {
  nativeRetouchStats.hides++;
  next = null;
  gen++;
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
  if (!Native || !opened) return;
  opened = null;
  sentBase = null;
  sentMasks = null;
  browIds = new WeakMap();
  eyeIds.clear();
  sentMaps = [];
  placed = '';
  shown = false;
  await Native.close().catch(() => {});
}

