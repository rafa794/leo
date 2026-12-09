// Before / after promo reel of the hands-on makeup (TikTok, Instagram Reels, Shorts — 9:16, ~20 s):
//   npm run promo:makeup -- path/to/photo.jpg
// 1. prepare: the photo made vertical (1080×1920): Real-ESRGAN ×4 on the CPU (the same free model Leo uses, run here
//    with onnxruntime-node), cropped round the subject, background colour above and a soft fade below (no generative AI).
// 2. record: the phone editor in a throwaway profile (never your own projects), driven like a person:
//    the whole look recreated in the full-face studio with the step-by-step tutorial («Hazlo por mí» on each step).
//    A visible finger follows every tap. Frames come from a CDP screencast (sharp, 1080 px wide).
// 3. compose (ffmpeg): ANTES card → the process → DESPUÉS (wipe) → end card «Gratis · sin marca de agua · a mano».
// Output in promo/ (git-ignored): makeup-reel.mp4, makeup-antes-despues.png (side by side) and the pieces.
// Env: PROMO_STAGE=record|compose to skip the earlier stages (reuses promo/makeup-work/), PROMO_SECONDS (default 38), PROMO_LOOK (default Glam esculpido).
import { _electron as electron } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import ort from 'onnxruntime-node';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'promo');
const WORK = join(OUT, 'makeup-work');
const MODEL = join(OUT, 'models', 'realesr-general-x4v3.onnx');
const MODEL_URL = 'https://huggingface.co/vlad-grig/realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx';
const W = 1080, H = 1920;
const STAGE = process.env.PROMO_STAGE ?? 'prepare';
const SECONDS = Number(process.env.PROMO_SECONDS ?? 38);
const photo = process.argv[2] && resolve(process.argv[2]);
if (STAGE === 'prepare' && (!photo || !existsSync(photo))) {
  console.error('Usage: npm run promo:makeup -- photo.jpg');
  process.exit(1);
}
mkdirSync(WORK, { recursive: true });
const BEFORE = join(WORK, 'antes.png'); // the vertical photo (also what the editor opens)
const AFTER = join(WORK, 'despues.png'); // exported from Leo

// ---------------------------------------------------------------- 1. prepare
async function upscale4(file) {
  if (!existsSync(MODEL)) {
    mkdirSync(join(OUT, 'models'), { recursive: true });
    console.log('Downloading Real-ESRGAN (5 MB, once)…');
    execFileSync('curl', ['-sSL', '-o', MODEL, MODEL_URL]);
  }
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const n = w * h;
  const x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = data[i * 3 + c] / 255;
  const s = await ort.InferenceSession.create(MODEL);
  const y = (await s.run({ input: new ort.Tensor('float32', x, [1, 3, h, w]) })).output.data;
  const N = 16 * n;
  // 30 % of a plain Lanczos enlargement keeps the skin and eyes natural (the AI alone looks a bit waxy)
  const soft = await sharp(file).removeAlpha().resize(4 * w, 4 * h, { kernel: 'lanczos3' }).raw().toBuffer();
  const px = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) px[i * 3 + c] = Math.max(0, Math.min(255, Math.round(y[c * N + i] * 255 * 0.7 + soft[i * 3 + c] * 0.3)));
  return { px, w: 4 * w, h: 4 * h };
}

async function prepare() {
  const t0 = Date.now();
  const big = await upscale4(photo);
  console.log(`Real-ESRGAN ×4: ${big.w}×${big.h} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const at = (x, y, c) => big.px[(y * big.w + x) * 3 + c];
  // background = the corners' colour; the subject = columns that differ from it
  const bg = [0, 1, 2].map((c) => Math.round((at(2, 2, c) + at(big.w - 3, 2, c)) / 2));
  let sum = 0, wsum = 0;
  for (let x = 0; x < big.w; x += 2) {
    let d = 0;
    for (let y = 0; y < big.h; y += 8) d += Math.abs(at(x, y, 0) - bg[0]) + Math.abs(at(x, y, 1) - bg[1]) + Math.abs(at(x, y, 2) - bg[2]) > 60 ? 1 : 0;
    sum += x * d;
    wsum += d;
  }
  const cx = wsum ? sum / wsum : big.w / 2;
  // a 3:4 crop round the subject (whole height), placed on a 9:16 canvas
  const cw = Math.min(big.w, Math.round(big.h * 0.75));
  const x0 = Math.max(0, Math.min(big.w - cw, Math.round(cx - cw / 2)));
  const sc = W / cw;
  const ih = Math.min(H, Math.round(big.h * sc));
  const top = Math.round((H - ih) * 0.42);
  const img = await sharp(big.px, { raw: { width: big.w, height: big.h, channels: 3 } })
    .extract({ left: x0, top: 0, width: cw, height: big.h })
    .resize(W, ih, { kernel: 'lanczos3' })
    .raw()
    .toBuffer();
  const out = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) out.set(bg, i * 3);
  const fade = Math.round(ih * 0.2); // the cut-off bottom (shoulders) melts into the background
  for (let y = 0; y < ih; y++) {
    const t = y < ih - fade ? 1 : (ih - y) / fade;
    const a = t * t * (3 - 2 * t);
    for (let x = 0; x < W; x++) {
      const s = (y * W + x) * 3, d = ((y + top) * W + x) * 3;
      for (let c = 0; c < 3; c++) out[d + c] = Math.round(img[s + c] * a + bg[c] * (1 - a));
    }
  }
  await sharp(out, { raw: { width: W, height: H, channels: 3 } }).png().toFile(BEFORE);
  console.log('promo/makeup-work/antes.png');
}

if (STAGE === 'prepare') await prepare();

// ---------------------------------------------------------------- 2. record
const VW = 405, VH = 720; // phone window (CSS px), captured at W / VW = 2.67× → 1080×1920
const FRAMES = join(WORK, 'frames');

/** The lips in a picture of the mouth (the «Dibujar labios» pad): per column, the top of the upper lip, the line
 *  between the lips and the bottom of the lower lip (in the picture's pixels), and the corners. Lips are the reddest
 *  part of the picture (red minus green, above the 72nd percentile of the middle area), the line is the darkest row. */
async function findLips(png) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const red = (x, y) => data[(y * w + x) * 3] - data[(y * w + x) * 3 + 1];
  const lum = (x, y) => data[(y * w + x) * 3] * 0.3 + data[(y * w + x) * 3 + 1] * 0.59 + data[(y * w + x) * 3 + 2] * 0.11;
  const xa = Math.round(w * 0.06), xb = Math.round(w * 0.94), ya = Math.round(h * 0.15), yb = Math.round(h * 0.9);
  // 1. the line between the lips: the darkest row near the middle; its dark run = corner to corner
  let line = Math.round(h / 2), lv = 1e9;
  for (let y = Math.round(h * 0.3); y < h * 0.7; y++) {
    let s = 0;
    for (let x = Math.round(w * 0.4); x < w * 0.6; x++) s += lum(x, y);
    if (s < lv) (lv = s), (line = y);
  }
  const rowMin = (x, y0) => { let m = 1e9; for (let y = y0 - 6; y <= y0 + 6; y++) m = Math.min(m, lum(x, Math.max(0, Math.min(h - 1, y)))); return m; };
  let skin = 0;
  for (let x = xa; x < xa + 10; x++) skin += lum(x, line);
  skin /= 10;
  const dark = (x) => rowMin(x, line) < skin - 0.18 * skin;
  const cx = Math.round(w / 2);
  let x0 = cx, x1 = cx;
  while (x0 > xa && (dark(x0 - 1) || dark(x0 - 2) || dark(x0 - 3))) x0--;
  while (x1 < xb && (dark(x1 + 1) || dark(x1 + 2) || dark(x1 + 3))) x1++;
  // 2. per column: the reddest run around the line = the lips; mid = the darkest pixel near the line
  const vals = [];
  for (let y = ya; y < yb; y += 2) for (let x = x0; x < x1; x += 2) vals.push(red(x, y));
  vals.sort((a, b) => a - b);
  const thr = vals[Math.floor(vals.length * 0.6)];
  const top = new Array(w).fill(NaN), bot = new Array(w).fill(NaN), mid = new Array(w).fill(NaN);
  for (let x = x0; x <= x1; x++) {
    let m = line, mv = 1e9;
    for (let y = line - 8; y <= line + 8; y++) if (lum(x, y) < mv) (mv = lum(x, y)), (m = y);
    mid[x] = m;
    let t = m, b = m;
    while (t > ya && (red(x, t - 1) > thr || red(x, t - 2) > thr)) t--;
    while (b < yb && (red(x, b + 1) > thr || red(x, b + 2) > thr)) b++;
    if (m - t > 2) top[x] = t;
    if (b - m > 2) bot[x] = b;
  }
  // columns the colour missed (light on one side): the mirror column, then neighbours; then smooth
  const c = (x0 + x1) / 2;
  const fix = (a) => {
    const f = a.map((v, x) => (Number.isNaN(v) ? (a[Math.round(2 * c - x)] ?? NaN) : v));
    for (let x = 0; x < w; x++) if (Number.isNaN(f[x])) { let l = x, r = x; while (l > 0 && Number.isNaN(f[l])) l--; while (r < w - 1 && Number.isNaN(f[r])) r++; f[x] = Number.isNaN(f[l]) ? f[r] : Number.isNaN(f[r]) ? f[l] : (f[l] + f[r]) / 2; }
    const k = Math.round(w * 0.025);
    return f.map((_, x) => { let s = 0, n = 0; for (let i = Math.max(0, x - k); i <= Math.min(w - 1, x + k); i++) (s += f[i]), n++; return s / n; });
  };
  // the lower lip's edge is a smooth curve (its shine breaks the colour in the middle): at least a parabola fit
  const b = fix(bot);
  const xs = [], ys = [];
  for (let x = x0; x <= x1; x++) xs.push((x - c) / (x1 - x0)), ys.push(b[x]);
  const S = (f) => xs.reduce((s, x, i) => s + f(x, ys[i]), 0);
  const [s0, s2, s4, t0, t2] = [S(() => 1), S((x) => x * x), S((x) => x ** 4), S((_, y) => y), S((x, y) => x * x * y)];
  const k2 = (s0 * t2 - s2 * t0) / (s0 * s4 - s2 * s2), k0 = (t0 - k2 * s2) / s0; // y = k0 + k2 x² (symmetric)
  const pad = Math.round((x1 - x0) * 0.03);
  const med = (a) => a.map((v, x) => { const n = a.slice(Math.max(0, x - 6), x + 7).filter((q) => !Number.isNaN(q)).sort((p, q) => p - q); return n.length ? n[n.length >> 1] : v; });
  return { w, h, x0: x0 - pad, x1: x1 + pad, line, top: fix(med(top)), mid: fix(mid), bot: b.map((y, x) => Math.max(y, k0 + k2 * ((x - c) / (x1 - x0)) ** 2)) };
}

async function record() {
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), 'leo-promo-'));
  const app = await electron.launch({ args: [ROOT, `--user-data-dir=${profile}`], cwd: ROOT });
  const frames = []; // { file, t } (t = wall-clock seconds)
  const skips = []; // [t0, t1]: waiting for Leo (loading a face, opening the studio) — cut from the video
  const captions = []; // { t, text }
  const fast = []; // [t0, t1]: taps and moves between strokes — shown, but much faster than the drawing
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => console.warn('page error:', e.message));
    await page.setViewportSize({ width: VW, height: VH });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: W / VW, mobile: false });
    const now = () => Date.now() / 1000;
    /** waits for Leo without showing it (the wait is cut) */
    const idle = async (ms) => {
      const a = now();
      await page.waitForTimeout(ms);
      skips.push([a, now()]);
    };
    const until = async (sel, ms = 30_000) => {
      const a = now();
      await page.locator(sel).first().waitFor({ timeout: ms });
      await page.waitForTimeout(400);
      skips.push([a, now()]);
    };
    const pause = (ms) => page.waitForTimeout(ms); // shown
    const caption = (text) => captions.push({ t: now(), text });

    // first run: the language picker, then the welcome pages (either may show up late)
    for (let i = 0; i < 40; i++) {
      const lang = page.locator('.lang-opt', { hasText: 'Español' });
      const skip = page.getByText('Saltar', { exact: true });
      if (await lang.count()) await lang.first().click().catch(() => {});
      else if (await skip.count()) await skip.first().click().catch(() => {});
      else if (i > 8) break;
      await page.waitForTimeout(500);
    }
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.home-sc', { hasText: 'Retrato' }).first().click()]);
    await fc.setFiles(BEFORE);
    await page.locator('.m-tool[data-tool=makeup]').waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);

    // the finger: a soft white dot that follows the pointer and shrinks while pressing
    await page.evaluate(() => {
      const f = document.createElement('div');
      const dot = document.createElement('div');
      f.appendChild(dot);
      Object.assign(f.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none', zIndex: '2147483647', transform: 'translate(-200px,-200px)' });
      Object.assign(dot.style, { width: '34px', height: '34px', margin: '-17px 0 0 -17px', borderRadius: '50%', background: 'rgba(255,255,255,.42)', border: '2px solid rgba(255,255,255,.95)', boxShadow: '0 3px 12px rgba(0,0,0,.45)', transition: 'transform .12s, background .12s' });
      const host = () => document.querySelector('dialog[open]') ?? document.body; // stay above modal dialogs (top layer)
      const keep = () => f.parentElement !== host() && host().appendChild(f);
      addEventListener('pointermove', (e) => { keep(); f.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
      addEventListener('pointerdown', () => { dot.style.transform = 'scale(.72)'; dot.style.background = 'rgba(255,255,255,.75)'; }, true);
      addEventListener('pointerup', () => { dot.style.transform = ''; dot.style.background = 'rgba(255,255,255,.42)'; }, true);
      document.body.appendChild(f);
    });

    let mx = VW * 0.62, my = VH * 0.86;
    const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
    const glide = async (x, y, ms = 420) => {
      const n = Math.max(6, Math.round(ms / 16));
      const x0 = mx, y0 = my;
      for (let i = 1; i <= n; i++) {
        const e = ease(i / n);
        await page.mouse.move(x0 + (x - x0) * e, y0 + (y - y0) * e);
        await page.waitForTimeout(12);
      }
      mx = x;
      my = y;
    };
    const center = async (loc) => {
      await loc.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }));
      await page.waitForTimeout(450);
      const b = await loc.boundingBox();
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    const quick = async (fn) => {
      const a = now();
      await fn();
      fast.push([a, now()]);
    };
    const tap = (loc, after = 450) => quick(() => tap0(loc, after));
    const tap0 = async (loc, after) => {
      loc = loc.first();
      const [x, y] = await center(loc);
      await glide(x, y);
      await page.waitForTimeout(80);
      await page.mouse.down();
      await page.waitForTimeout(110);
      await page.mouse.up();
      await page.waitForTimeout(after);
    };
    /** a hand stroke through the points (CSS px) at `speed` px/s */
    const stroke = async (pts, speed = 230) => {
      if (STAGE === 'photo') speed *= 12; // only the AFTER picture: no need to draw slowly
      await quick(() => glide(pts[0][0], pts[0][1], 320));
      await page.mouse.down();
      for (let i = 1; i < pts.length; i++) {
        const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
        const d = Math.hypot(x1 - x0, y1 - y0);
        const n = Math.max(1, Math.round(d / 3));
        for (let k = 1; k <= n; k++) await page.mouse.move(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
        await page.waitForTimeout((d / speed) * 1000);
      }
      mx = pts.at(-1)[0];
      my = pts.at(-1)[1];
      await page.mouse.up();
      await page.waitForTimeout(140);
    };
    /** drags a slider (input range) to a fraction of its width */
    const slide = async (loc, frac) => {
      loc = loc.first();
      const v = await loc.evaluate((el) => (el.value - el.min) / (el.max - el.min || 1));
      const b = await loc.boundingBox();
      const xAt = (f) => b.x + 9 + f * (b.width - 18);
      await quick(() => stroke([[xAt(v), b.y + b.height / 2], [xAt(frac), b.y + b.height / 2]], 420));
    };
    const item = (name) => page.locator('.portrait-item', { hasText: new RegExp(`^\\s*${name}\\s*$`) });
    const silently = (sel) => page.locator(sel).first().evaluate((b) => b.click()); // a click the video doesn't show

    // ---- start filming
    let shots = 0;
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = join(FRAMES, `${String(shots++).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ file, t: metadata.timestamp ?? now() });
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
    await pause(700);
    const t0 = now();
    await tap(page.locator('.m-tool[data-tool=makeup]'), 0);
    await until('.portrait-item');
    await idle(2500);

    // ---- The full-face studio, free hand (no tutorial): Rafa's own look, tool by tool
    caption('');
    await tap(item('Maquillar a mano'), 300);
    await until('[data-testid=face-studio] .fs-tut-btn');
    const PLAN = [
      // [group, tool, swatch index, passes]
      ['Cara', 'sponge', 0, 1],
      ['Cara', 'fan', 2, 1],
      ['Cara', 'blush', 3, 2],
      ['Ojos', 'shadow', 9, 2],
      ['Ojos', 'liquid', 0, 1],
      ['Cejas', 'browPomade', 2, 1],
      ['Arte', 'gems', 2, 1],
    ];
    // PROMO_COLOURS='shadow:4,blush:9' picks other swatches for the plan
    for (const kv of (process.env.PROMO_COLOURS ?? '').split(',').filter(Boolean)) {
      const [t, i] = kv.split(':');
      const row = PLAN.find((r) => r[1] === t);
      if (row) row[2] = Number(i);
    }
    // where each tool goes: read from the zone guides once (unseen), then the guides are switched off
    const zoneLines = () =>
      page.locator('.fs-zone:not(.fs-zone-area)').evaluateAll((els) =>
        els.map((el) => {
          const len = el.getTotalLength(), m = el.getScreenCTM(), n = Math.max(2, Math.ceil(len / 12));
          return Array.from({ length: n + 1 }, (_, i) => {
            const q = el.getPointAtLength((len * i) / n);
            return [m.a * q.x + m.c * q.y + m.e, m.b * q.x + m.d * q.y + m.f];
          });
        }),
      );
    const clickIn = (sel, text) => page.evaluate(([s, t]) => [...document.querySelectorAll(s)].find((e) => !t || e.textContent.includes(t) || e.title === t)?.click(), [sel, text]);
    const where = {};
    for (const [g, t] of PLAN) {
      await clickIn('.fs-cat-back');
      await clickIn('.fs-cats .mk-kind', g);
      await clickIn(`.mk-kind[data-tool=${t}]`);
      await page.waitForTimeout(300);
      where[t] = await zoneLines();
    }
    // crystals only on the lids (the two highest lines)
    const yOf = (l) => l.reduce((a, q) => a + q[1], 0) / l.length;
    where.gems = [...(where.gems ?? [])].sort((a, b) => yOf(a) - yOf(b)).slice(0, 2);
    await clickIn('.fs-cat-back');
    await clickIn('.fs-tabs button', 'Ayudas');
    await page.waitForTimeout(300);
    await clickIn('.fs-helper', 'Zonas');
    await clickIn('.fs-tabs button', 'Ayudas');
    await idle(1500);
    console.log('zones', Object.fromEntries(Object.entries(where).map(([k, v]) => [k, v.length])));

    const vis = (loc) => loc.first().isVisible().catch(() => false);
    for (const [g, t, sw, passes] of PLAN) {
      if (await vis(page.locator('.fs-cat-back'))) await tap(page.locator('.fs-cat-back'), 150);
      await tap(page.locator('.fs-cats .mk-kind', { hasText: g }), 200);
      await tap(page.locator(`.mk-kind[data-tool=${t}]`), 200);
      if (t !== 'sponge') {
        await tap(page.locator('.fs-tabs button', { hasText: 'Color' }), 250);
        await tap(page.locator('.fs-sec[data-open] .mk-swatch').nth(sw), 200);
        await tap(page.locator('.fs-tabs button', { hasText: 'Color' }), 200);
      }
      for (let k = 0; k < passes; k++)
        for (const l of where[t] ?? []) await stroke(k % 2 ? [...l].reverse() : l, t === 'gems' ? 160 : 300);
      await pause(500);
    }
    await pause(900);
    await tap(page.locator('.mk-studio-done'), 0);
    await idle(1500);
    // the lips from the Labios styles
    
    await tap(item('Labios'), 300);
    await until('[data-testid=mk-styles-lips]');
    await pause(500);
    await tap(page.locator('[data-testid=mk-styles-lips] .mk-tile[title="' + (process.env.PROMO_LIPS ?? 'Rojo clásico') + '"]'), 0);
    await idle(1500);
    await pause(1200);

    // ---- before / after: hold the eye button
    caption('');
    const eyeBtn = page.locator('[title^="Mantén pulsado para ver la fot"]').last();
    const eb = await eyeBtn.boundingBox();
    await glide(eb.x + eb.width / 2, eb.y + eb.height / 2);
    await page.mouse.down();
    await pause(1300);
    await page.mouse.up();
    await pause(1200);
    const t1 = now();
    await cdp.send('Page.stopScreencast');
    writeFileSync(join(WORK, 'record.json'), JSON.stringify({ t0, t1, frames, skips, fast, captions }, null, 1));
    await page.screenshot({ path: join(WORK, 'last.png') });

    // ---- the AFTER picture: the photo full screen (9:16 on a 9:16 window = 1080×1920)
    await page.locator('[data-testid=retouch-close]').click();
    await page.waitForTimeout(2500);
    await page.mouse.move(-10, -10);
    await page.locator('.m-float-btn[title="Pantalla completa"], [title="Pantalla completa"]').first().click();
    await page.waitForTimeout(2500);
    await page.evaluate(() => {
      // only the photo: hide everything that is not a canvas or holds one (buttons, the selection frame…)
      const keep = new Set();
      document.querySelectorAll('canvas').forEach((c) => { for (let e = c; e; e = e.parentElement) keep.add(e); });
      document.querySelectorAll('body *').forEach((e) => !keep.has(e) && e.tagName !== 'CANVAS' && (e.style.visibility = 'hidden'));
    });
    await page.waitForTimeout(300);
    // where the photo is drawn (full screen keeps a small margin round it)
    const box = await page.evaluate(() => {
      const c = [...document.querySelectorAll('canvas')].map((e) => e.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0];
      return { x: c.x, y: c.y, w: c.width, h: c.height };
    });
    const k = W / VW, ar = W / H; // the photo is 9:16: fit that inside the canvas box
    const pw = Math.min(box.w, box.h * ar), ph = pw / ar;
    const photoRect = { left: Math.round((box.x + (box.w - pw) / 2) * k), top: Math.round((box.y + (box.h - ph) / 2) * k), width: Math.round(pw * k), height: Math.round(ph * k) };
    console.log('after photo at', JSON.stringify(photoRect));
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    // the editor's selection frame and rotate handle stay on the photo's edges: keep the made-up middle only, on the
    // untouched picture (same size and place — the makeup is on the face)
    const inset = { left: 24, top: 120, width: W - 48, height: H - 144 };
    const mid = await sharp(Buffer.from(data, 'base64')).extract(photoRect).resize(W, H, { kernel: 'lanczos3' }).extract(inset).toBuffer();
    await sharp(BEFORE).composite([{ input: mid, left: inset.left, top: inset.top }]).png().toFile(AFTER);
    console.log('promo/makeup-work/despues.png');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

if (STAGE === 'lips') {
  // debugging: PROMO_STAGE=lips draws the lips found in the last mouth picture → promo/makeup-work/mouth-found.png
  const m = await findLips(readFileSync(join(WORK, 'mouth.png')));
  const { data, info } = await sharp(join(WORK, 'mouth.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let x = m.x0; x <= m.x1; x++) for (const [arr, c] of [[m.top, [0, 255, 0]], [m.mid, [0, 0, 255]], [m.bot, [255, 255, 0]]]) { const y = Math.round(arr[x]); if (y >= 0 && y < info.height) data.set(c, (y * info.width + x) * 3); }
  await sharp(data, { raw: info }).png().toFile(join(WORK, 'mouth-found.png'));
  console.log(JSON.stringify({ x0: m.x0, x1: m.x1, line: m.line, nan: m.top.filter(Number.isNaN).length }));
  process.exit(0);
}
if (STAGE === 'prepare' || STAGE === 'record') await record();

// ---------------------------------------------------------------- 3. compose
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const dataUri = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
const ICON = join(ROOT, 'public', 'icon-512.png');

/** Text cards and captions, drawn by Chromium (ffmpeg here has no text filter). */
async function cards(captionTexts) {
  // a bare Electron window (no download needed: Playwright's own Chromium may not be installed)
  const main = join(WORK, 'cards-main.cjs');
  writeFileSync(main, `const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => new BrowserWindow({ width: ${W}, height: ${H}, show: false, webPreferences: { offscreen: false } }).loadURL('about:blank'));`);
  const browser = await electron.launch({ args: [main] });
  const page = await browser.firstWindow();
  await page.setViewportSize({ width: W, height: H });
  const css = `*{margin:0;box-sizing:border-box}body{width:${W}px;height:${H}px;font-family:-apple-system,'SF Pro Display','Helvetica Neue',Arial,sans-serif;color:#fff;overflow:hidden}
    .bg{position:absolute;inset:0;background-size:cover;background-position:center}
    .pill{position:absolute;left:50%;transform:translateX(-50%);padding:18px 54px;border-radius:999px;font-weight:800;font-size:64px;letter-spacing:6px;box-shadow:0 10px 40px rgba(0,0,0,.25)}
    .hook{position:absolute;left:0;right:0;text-align:center;font-weight:800;font-size:84px;line-height:1.05;color:#18181b;letter-spacing:-1px}
    .hook{text-shadow:0 0 24px #fff,0 0 12px #fff}.hook small{display:block;margin-top:18px;font-size:46px;font-weight:700;color:#27272a;letter-spacing:0}
    .cap{position:absolute;left:50%;transform:translateX(-50%);top:360px;padding:16px 40px;border-radius:999px;background:rgba(15,15,20,.78);font-weight:700;font-size:50px;white-space:nowrap;backdrop-filter:blur(8px)}`;
  const shot = async (name, body, transparent = false) => {
    await page.setContent(`<html><head><style>${css}</style></head><body style="background:${transparent ? 'transparent' : '#fff'}">${body}</body></html>`);
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(WORK, `${name}.png`), omitBackground: transparent });
  };
  await shot('card-antes', `<div class="bg" style="background-image:url(${dataUri(BEFORE)})"></div>
    <div class="hook" style="top:190px">Maquillaje<br>hecho a mano<small>con Leo, en el móvil</small></div>
    <div class="pill" style="bottom:170px;background:#fff;color:#18181b">ANTES</div>`);
  await shot('card-despues', `<div class="bg" style="background-image:url(${dataUri(AFTER)})"></div>
    <div class="pill" style="bottom:170px;background:#ec4899;color:#fff">DESPUÉS</div>`);
  await shot('card-final', `<div class="bg" style="background-image:url(${dataUri(AFTER)});filter:blur(26px) brightness(.55);transform:scale(1.1)"></div>
    <div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;text-align:center">
      <img src="${dataUri(ICON)}" style="width:230px;height:230px;border-radius:52px;box-shadow:0 20px 60px rgba(0,0,0,.45)">
      <div style="font-size:150px;font-weight:800;letter-spacing:-3px">Leo</div>
      <div style="font-size:62px;font-weight:700;line-height:1.3">Gratis · sin marca de agua<br>· a mano ·</div>
      <div style="margin-top:30px;font-size:54px;font-weight:600;padding:16px 46px;border-radius:999px;background:#fff;color:#18181b">leoapp.dev</div>
    </div>`);
  // «Leo» on top from the first second to the last
  await shot('brand', `<div style="position:absolute;top:26px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:18px;padding:12px 34px 12px 14px;border-radius:999px;background:#0f0f14;border:2px solid rgba(255,255,255,.18);box-shadow:0 8px 30px rgba(0,0,0,.3)">
    <img src="${dataUri(ICON)}" style="width:72px;height:72px;border-radius:18px"><span style="font-size:56px;font-weight:800;letter-spacing:-1px">Leo</span><span style="font-size:38px;font-weight:600;opacity:.8">· editor gratis</span></div>`, true);
  for (let i = 0; i < captionTexts.length; i++) await shot(`cap-${i}`, captionTexts[i] ? `<div class="cap">${captionTexts[i]}</div>` : '', true);
  // before | after, side by side (the face area of the 9:16 pictures)
  const crop = { y: Math.round(H * 0.1), h: Math.round(H * 0.68) };
  await page.setViewportSize({ width: 2 * W, height: crop.h });
  await page.setContent(`<html><head><style>${css} body{width:${2 * W}px;height:${crop.h}px}</style></head><body style="background:#fff">
    ${[BEFORE, AFTER].map((f, i) => `<div style="position:absolute;top:0;left:${i * W}px;width:${W}px;height:${crop.h}px;background:url(${dataUri(f)}) 0 -${crop.y}px / ${W}px ${H}px no-repeat"></div>`).join('')}
    <div style="position:absolute;top:0;bottom:0;left:${W - 3}px;width:6px;background:#fff"></div>
    <div class="pill" style="left:${W / 2}px;bottom:60px;background:#fff;color:#18181b;font-size:54px">ANTES</div>
    <div class="pill" style="left:${W * 1.5}px;bottom:60px;background:#ec4899;color:#fff;font-size:54px">DESPUÉS</div>
    <div style="position:absolute;left:${W}px;top:44px;transform:translateX(-50%);padding:14px 36px;border-radius:999px;background:rgba(15,15,20,.8);font-weight:700;font-size:40px;white-space:nowrap">Hecho a mano en Leo · gratis</div>
  </body></html>`);
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(OUT, 'makeup-antes-despues.png') });
  console.log('promo/makeup-antes-despues.png');
  await browser.close();
}

async function compose() {
  const rec = JSON.parse(readFileSync(join(WORK, 'record.json'), 'utf8'));
  const { frames, skips, fast = [], captions } = rec;
  const FAST = 4; // taps and moves between strokes play this much faster than the drawing
  const over = (a, b, ivs) => ivs.reduce((d, [s0, s1]) => d + Math.max(0, Math.min(b, s1) - Math.max(a, s0)), 0);
  const shown = (a, b) => {
    if (b <= a) return 0;
    const cut = over(a, b, skips), quick = over(a, b, fast);
    return Math.max(0, b - a - cut - quick) + quick / FAST;
  };
  // every frame lasts until the next one, minus the waits that are cut
  const start = Math.max(frames[0].t, rec.t0 - 0.3);
  const list = [];
  let total = 0;
  for (let i = 0; i < frames.length; i++) {
    const a = Math.max(frames[i].t, start), b = i + 1 < frames.length ? frames[i + 1].t : rec.t1;
    if (b <= start) continue;
    const d = shown(a, b);
    if (d > 0.001) list.push(`file '${frames[i].file}'\nduration ${d.toFixed(4)}`);
    total += d;
  }
  list.push(`file '${frames.at(-1).file}'`);
  writeFileSync(join(WORK, 'frames.txt'), list.join('\n'));
  const CARDS = 2.2 + 3.4 + 2.6; // ANTES, the reveal, the end card
  const speed = Math.max(1, total / Math.max(6, SECONDS - CARDS));
  const proc = total / speed;
  console.log(`process: ${total.toFixed(1)} s filmed → ${proc.toFixed(1)} s (×${speed.toFixed(2)})`);
  // captions: from their moment to the next one, on the sped-up clock
  const caps = captions.map((c, i) => ({ text: c.text, a: shown(start, c.t) / speed, b: i + 1 < captions.length ? shown(start, captions[i + 1].t) / speed : proc }));
  await cards(caps.map((c) => c.text));

  // 1. the process, sped up, with captions
  const inputs = ['-f', 'concat', '-safe', '0', '-i', join(WORK, 'frames.txt')];
  let chain = `[0:v]setpts=PTS/${speed.toFixed(4)},fps=30,scale=${W}:${H}:flags=lanczos,setsar=1[v0]`;
  caps.forEach((c, i) => {
    inputs.push('-loop', '1', '-i', join(WORK, `cap-${i}.png`));
    chain += `;[v${i}][${i + 1}:v]overlay=0:0:shortest=1:enable='between(t,${c.a.toFixed(2)},${(c.b - 0.05).toFixed(2)})'[v${i + 1}]`;
  });
  ff([...inputs, '-filter_complex', chain, '-map', `[v${caps.length}]`, '-t', proc.toFixed(2), '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', '30', join(WORK, 'process.mp4')]);
  // 2. ANTES card (slow push-in), the reveal (wipe from before to after), the end card
  const still = (img, secs, out, zoom = true) =>
    ff(['-loop', '1', '-t', String(secs), '-i', img, '-vf', zoom ? `scale=${W * 2}:${H * 2},zoompan=z='1+0.04*on/(${secs}*30)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=30,setsar=1` : `scale=${W}:${H},fps=30,setsar=1`, '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', '30', out]);
  still(join(WORK, 'card-antes.png'), 2.2, join(WORK, 'seg-antes.mp4'));
  ff(['-loop', '1', '-t', '1.2', '-i', join(WORK, 'card-antes.png'), '-loop', '1', '-t', '3.4', '-i', join(WORK, 'card-despues.png'), '-filter_complex',
    `[0:v]scale=${W}:${H},fps=30,setsar=1[a];[1:v]scale=${W}:${H},fps=30,setsar=1[b];[a][b]xfade=transition=wiperight:duration=0.9:offset=0.3,format=yuv420p[v]`,
    '-map', '[v]', '-t', '3.4', '-c:v', 'libx264', '-crf', '17', '-r', '30', join(WORK, 'seg-reveal.mp4')]);
  still(join(WORK, 'card-final.png'), 2.6, join(WORK, 'seg-final.mp4'));
  const parts = ['seg-antes.mp4', 'process.mp4', 'seg-reveal.mp4', 'seg-final.mp4'].map((f) => join(WORK, f));
  // «Leo» on top until the end card (which says it big); a silent stereo track: some apps refuse videos without sound (add the music in TikTok / Instagram)
  ff([...parts.flatMap((f) => ['-i', f]), '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-loop', '1', '-i', join(WORK, 'brand.png'), '-filter_complex', `${parts.map((_, i) => `[${i}:v]`).join('')}concat=n=${parts.length}:v=1:a=0[c];[c][${parts.length + 1}:v]overlay=0:0:shortest=1:enable='lt(t,${(2.2 + proc + 3.4).toFixed(2)})'[v]`,
    '-map', '[v]', '-map', `${parts.length}:a`, '-shortest', '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '128k', join(OUT, 'makeup-reel.mp4')]);
  console.log('promo/makeup-reel.mp4');
}

// PROMO_STAGE=photo: only the makeup and the AFTER picture (to approve the look before making the video)
if (STAGE === 'photo') await record();
if (STAGE === 'prepare' || STAGE === 'record' || STAGE === 'compose') await compose();
