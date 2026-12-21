import { Capacitor, registerPlugin } from '@capacitor/core';
import { captured, makeupPixelsGL, MAKEUP_FS } from './makeupGL';

/**
 * Test only: is a native picture under the page worth it for the photo sliders? The last makeup pass (set
 * `window.__orionCapture = true`, move a slider once) is drawn `n` times with a changing strength, (a) by the same
 * shader natively on a GL view (MakeupBench.java: data sent once, then only the strength), (b) by WebGL here and shown
 * on a page canvas, as the sliders do. Both wait for the screen each frame.
 */
interface Bench {
  load(o: Record<string, unknown>): Promise<{ ms: number }>;
  frame(o: { k: number }): Promise<{ ms: number }>;
  close(): Promise<void>;
}
const Native = Capacitor.getPlatform() === 'android' ? registerPlugin<Bench>('MakeupBench') : null;

function b64(a: ArrayBufferView) {
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
const raf = () => new Promise((r) => requestAnimationFrame(r));
const kOf = (i: number) => 0.5 + 0.5 * Math.sin(i / 6);

export async function makeupBench(n = 120) {
  const c = captured;
  if (!c) throw new Error('no pass captured: __orionCapture = true, then move a slider');
  const [x0, y0, x1, y1] = c.rect, rw = x1 - x0, rh = y1 - y0;
  const out: Record<string, unknown> = { region: `${c.w}x${c.h}`, rect: `${rw}x${rh}`, maps: `${c.mw}x${c.mh}/${c.mk}` };

  // (b) web: the pass + its pixels onto a visible canvas
  const cv = document.createElement('canvas');
  (cv.width = rw), (cv.height = rh);
  Object.assign(cv.style, { position: 'fixed', left: '0', top: '0', width: '50vw', zIndex: '99999' });
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d')!, img = ctx.createImageData(rw, rh);
  let gl = 0;
  await raf();
  let t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const k = kOf(i), d = new Uint8ClampedArray(c.inp.d);
    const a = performance.now();
    makeupPixelsGL({ ...c.inp, d, amt: c.inp.amt.map((v) => v * k) });
    for (let j = 0; j < rh; j++) img.data.set(d.subarray(((y0 + j) * c.w + x0) * 4, ((y0 + j) * c.w + x1) * 4), j * rw * 4);
    ctx.putImageData(img, 0, 0);
    gl += performance.now() - a;
    await raf();
  }
  out.web = { fps: +((n * 1000) / (performance.now() - t0)).toFixed(1), msWork: +(gl / n).toFixed(1) };
  cv.remove();

  // (a) native
  if (Native) {
    const l = await Native.load({
      fs: MAKEUP_FS, w: c.w, h: c.h, mw: c.mw, mh: c.mh, rect: c.rect, pix: b64(c.pix),
      t1: b64(c.t[0]), t2: b64(c.t[1]), t3: b64(c.t[2]), t4: b64(c.t[3]),
      hash: b64(c.hash), hw: c.hw, hh: c.hh, lash: c.lash ? b64(c.lash.a) : '', lw: c.lash?.w ?? 0, lh: c.lash?.h ?? 0,
      ints: c.i, floats: c.f,
    });
    out.nativeLoadMs = l.ms;
    let draw = 0;
    await Native.frame({ k: 1 });
    t0 = performance.now();
    for (let i = 0; i < n; i++) draw += (await Native.frame({ k: kOf(i) })).ms;
    out.native = { fps: +((n * 1000) / (performance.now() - t0)).toFixed(1), msDraw: +(draw / n).toFixed(2) };
    await Native.close();
  }
  return out;
}

