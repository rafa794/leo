import { Capacitor, registerPlugin } from '@capacitor/core';
import { MAKEUP_FS, passTextures, passUniforms } from './makeupGL';
import { stillPixels } from './canvas';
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
  open(o: { fs: string }): Promise<void>;
  place(o: { x: number; y: number; w: number; h: number; cx: number; cy: number; cw: number; ch: number }): Promise<void>;
  base(o: { w: number; h: number; pix: string }): Promise<void>;
  pass(o: Record<string, unknown>): Promise<void>;
  draw(o: { ints: Record<string, number[]> | null; floats: Record<string, number[]> | null; rect: number[] | null; img: number[] | null }): Promise<{ ms: number }>;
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
let sentBase = '';
let sentMaps: unknown[] = [];
let placed = '';
let shown = false;
let busy = false;
/** bumped when the web takes the picture back: frames asked for before it must not show */
let gen = 0;
let next: (() => Promise<void>) | null = null;
/** ms each native frame took to draw (for the test scripts) */
export const nativeRetouchStats = { frames: 0, ms: 0, sent: 0, why: [] as number[], calls: 0, err: '', jobMs: [] as number[], hides: 0, closes: 0 };

const mapsKey = (i: Input, b: string) => [b, i.lr, i.lg, i.lb, i.skinMap, ...i.g, i.minL, i.lash?.a, i.w, i.h, i.mw, i.mh, i.cell, i.imgX, i.imgY];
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
export function nativeRetouchFrame(view: HTMLCanvasElement, base: { pic: HTMLCanvasElement; key: string }, inps: Input[]): boolean {
  if (!nativeRetouchOn() || inps.length > 1) return false;
  nativeRetouchStats.calls++;
  const inp = inps[0] ?? null, g = gen;
  const job = async () => {
    if (g !== gen) return;
    opened ??= Native!.open({ fs: MAKEUP_FS });
    await opened;
    const r = view.getBoundingClientRect(), c = clipOf(view);
    const pk = [r.left, r.top, r.width, r.height, c.left, c.top, c.width, c.height].map(Math.round).join();
    if (pk !== placed) {
      await Native!.place({ x: r.left, y: r.top, w: r.width, h: r.height, cx: c.left, cy: c.top, cw: c.width, ch: c.height });
      placed = pk;
    }
    // the skin pass changes with a look's strength too, and sending the photo is ~0.6 s: mid-drag the base from the
    // drag's start stays (the skin follows when the finger lifts, the web's exact frame). Step 1b: that pass natively
    if (base.key !== sentBase && !shown) {
      nativeRetouchStats.why.push(-2);
      await Native!.base({ w: base.pic.width, h: base.pic.height, pix: b64(stillPixels(base.pic)) });
      sentBase = base.key;
      sentMaps = [];
      nativeRetouchStats.sent++;
    }
    if (inp && !sameKey(mapsKey(inp, sentBase), sentMaps)) {
      const nk = mapsKey(inp, sentBase);
      nativeRetouchStats.why.push(sentMaps.length ? nk.findIndex((v, k) => v !== sentMaps[k]) : -1);
      const t = passTextures(inp);
      await Native!.pass({
        w: inp.w, h: inp.h, mw: inp.mw, mh: inp.mh, pix: b64(inp.d),
        t1: b64(t.t[0]), t2: b64(t.t[1]), t3: b64(t.t[2]), t4: b64(t.t[3]),
        hash: b64(t.hash), hw: t.hw, hh: t.hh, lash: t.lash ? b64(t.lash.a) : '', lw: t.lash?.w ?? 0, lh: t.lash?.h ?? 0,
      });
      sentMaps = nk;
      nativeRetouchStats.sent++;
    }
    const u = inp ? passUniforms(inp) : null;
    const res = await Native!.draw({ ints: u?.i ?? null, floats: u?.f ?? null, rect: inp ? [...inp.rect] : null, img: inp ? [inp.imgX, inp.imgY] : null });
    nativeRetouchStats.frames++;
    nativeRetouchStats.ms += res.ms;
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
  sentBase = '';
  sentMaps = [];
  placed = '';
  shown = false;
  await Native.close().catch(() => {});
}

