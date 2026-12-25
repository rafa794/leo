// `npm run perf` — speed check of every feature on a real Android phone, before a release.
//
// Drives the Leo app over CDP (Chrome DevTools Protocol) on a DEBUGGABLE build and prints one table: time to open each
// tool, time from tapping a tile / style to its result, slider drags (frame times avg / p95, long tasks) and anything
// with a «loading». Each number is compared with tests/perf/budgets.json; the script exits 1 when one goes past it.
//
//   1. Debuggable build: set "android.webContentsDebuggingEnabled": true in capacitor.config.json, then
//      `npm run android:install`, then put the file back (git checkout capacitor.config.json).
//   2. Phone on USB (adb), screen on, Leo installed. `npm run perf` (or `node scripts/perf.mjs --serial R5…`).
//   3. The script restarts Leo (start-up numbers), then asks you to open a PHOTO project with a face, then a VIDEO
//      project with 2+ clips. Everything it changes is undone at the end of each part (Deshacer until empty).
//   4. Afterwards install a normal build again (step 1 without the flag).
//
// Options: --serial <adb id> (default: the first USB phone), --port 9335, --only home,photo,video, --export (also time
// --skip photo.aifx,video.export (id prefixes), --save <file.json> (raw results), --write-budgets
// (budgets = these numbers × 1.6 + a margin; with --from <file.json>: from saved results, no phone), --no-fail.
import { execFileSync, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i < 0 ? d : argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true;
};
const adbBin = process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, 'platform-tools/adb') : join(homedir(), 'Library/Android/sdk/platform-tools/adb');
const BUDGETS = 'tests/perf/budgets.json';
/** budgets = value × 1.6 + a margin (redraws/s: value × 0.5, a minimum) */
function writeBudgets(results, base) {
  const b = { ...base };
  for (const r of results) {
    if (r.value == null) continue;
    if (r.unit === '/s') { b[r.id] = Math.floor(r.value * 0.5); continue; }
    const margin = /frame/i.test(r.id) ? 8 : /longTasks/.test(r.id) ? 150 : 250;
    b[r.id] = Math.round(r.value * 1.6 + margin);
  }
  mkdirSync(dirname(BUDGETS), { recursive: true });
  writeFileSync(BUDGETS, JSON.stringify(Object.fromEntries(Object.entries(b).sort()), null, 1) + '\n');
  console.log(`Presupuestos escritos en ${BUDGETS}`);
}
// --from <file.json> --write-budgets: budgets from saved results (e.g. a baseline measured in several parts), no phone
if (opt('from')) {
  if (!opt('write-budgets')) { console.error('› --from solo sirve con --write-budgets'); process.exit(2); }
  writeBudgets(JSON.parse(readFileSync(opt('from'), 'utf8')).results, {});
  process.exit(0);
}
const devices = execFileSync(adbBin, ['devices'], { encoding: 'utf8' }).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter(([id, s]) => id && s === 'device').map(([id]) => id);
const serial = opt('serial') || devices.find((d) => !d.startsWith('emulator-')) || devices[0];
if (!serial) {
  console.error('› No hay ningún móvil conectado por adb.');
  process.exit(2);
}
const port = Number(opt('port', 9335));
const only = String(opt('only', 'home,photo,video')).split(',');
const PKG = 'app.orion.editor';
const DEAD = 'Leo se cerró (¿falta de memoria?)';
const adb = (...a) => execFileSync(adbBin, ['-s', serial, ...a], { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stdout.write(s + '\n');

// ---------- CDP
let cdp = null;
async function connect() {
  cdp?.ws.close();
  let pid = '';
  for (let i = 0; i < 40 && !pid; i++) {
    try { pid = adb('shell', 'pidof ' + PKG).trim(); } catch { await sleep(250); }
  }
  if (!pid) throw new Error('Leo no está abierto');
  try { adb('forward', '--remove', 'tcp:' + port); } catch {}
  adb('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
  let pg;
  for (let i = 0; i < 40 && !pg; i++) {
    try { pg = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { await sleep(250); }
  }
  if (!pg) throw new Error('No se puede depurar el WebView: ¿es una build con webContentsDebuggingEnabled?');
  const ws = new WebSocket(pg.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pend = {};
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend[d.id]) pend[d.id](d), delete pend[d.id];
  };
  const send = (method, params) =>
    new Promise((r, j) => {
      if (ws.readyState !== 1) return j(new Error(DEAD));
      pend[++id] = (d) => r(d);
      pend[id].j = j;
      ws.send(JSON.stringify({ id, method, params }));
    });
  ws.onclose = () => {
    for (const k of Object.keys(pend)) pend[k].j(new Error(DEAD)), delete pend[k];
  };
  cdp = { ws, send };
  await ev(HELPERS);
  cdp.dpr = await ev('return devicePixelRatio');
  // where the WebView sits on the screen (status bar, cut-out): one swallowed adb tap, read back in the page
  if (!calib) {
    await ev(`window.__cal = null; const evs = ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click'];
      const eat = (e) => { if (e.type === 'pointerdown' && !__cal) __cal = [e.clientX, e.clientY]; e.stopImmediatePropagation(); e.preventDefault(); };
      evs.forEach((t) => window.addEventListener(t, eat, { capture: true, passive: false }));
      setTimeout(() => evs.forEach((t) => window.removeEventListener(t, eat, { capture: true })), 1500);`);
    const [W, H] = (/(\d+)x(\d+)/.exec(adb('shell', 'wm', 'size').split('\n').filter(Boolean).pop()) || [0, 1080, 2340]).slice(1).map(Number);
    const sx = Math.round(W / 2), sy = Math.round(H / 2);
    adb('shell', 'input', 'tap', String(sx), String(sy));
    await sleep(500);
    const c = await ev('return window.__cal');
    calib = c ? { dx: sx - c[0] * cdp.dpr, dy: sy - c[1] * cdp.dpr } : { dx: 0, dy: 0 };
    await sleep(1100);
  }
}
let calib = null;
async function ev(code) {
  const r = await cdp.send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || '').split('\n')[0]);
  return r.result?.result?.value;
}

// In-page recorder: rAF frame intervals (only while measuring), long tasks, DOM mutations, visible loaders.
// `settle(t0)` = time from t0 until the last activity before a quiet gap (no mutation, long task, busy frame or loader).
const HELPERS = `
if (!window.__pf) {
  const lt = [], fr = [];
  let lastUp = 0;
  window.addEventListener('pointerup', () => (lastUp = performance.now()), { capture: true, passive: true });
  let lastMut = 0, firstMut = 0, lastLt = 0, lastBusy = 0, on = 0, lastF = 0, lastDraw = 0, drew = 0;
  const drawn = [];
  // canvas / WebGL draws count as activity (a filter or a slider only repaints the photo, no DOM change)
  const hook = (P, names) => P && names.forEach((k) => { const f = P.prototype[k]; if (!f) return; P.prototype[k] = function (...a) { lastDraw = performance.now(); drew = 1; return f.apply(this, a); }; });
  hook(window.CanvasRenderingContext2D, ['drawImage', 'putImageData', 'fillRect', 'fill', 'stroke']);
  hook(window.WebGL2RenderingContext, ['drawArrays', 'drawElements']);
  hook(window.WebGLRenderingContext, ['drawArrays', 'drawElements']);
  try { new PerformanceObserver((l) => l.getEntries().forEach((e) => { lt.push([e.startTime, e.duration]); lastLt = Math.max(lastLt, e.startTime + e.duration); })).observe({ type: 'longtask' }); } catch {}
  new MutationObserver(() => { const n = performance.now(); lastMut = n; if (!firstMut) firstMut = n; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const loop = () => { if (!on) return; const n = performance.now(); const d = n - lastF; fr.push([n, d]); if (drew) { drawn.push(n); drew = 0; } if (d > 120) lastBusy = n; lastF = n; if (fr.length > 30000) fr.splice(0, 15000); requestAnimationFrame(loop); };
  const LOADERS = '.ai-loader, .erase-loading, .busy-card, [class*=loading], .gp-loading, .spin';
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(e).visibility !== 'hidden'; };
  const loading = () => [...document.querySelectorAll(LOADERS)].some((e) => vis(e) && !e.classList.contains('retouch-status'));
  window.__pf = {
    vis,
    start() { if (!on) { on = 1; lastF = performance.now(); requestAnimationFrame(loop); } firstMut = 0; return performance.now(); },
    stop() { on = 0; },
    redraws(t0, t1) { return drawn.filter((x) => x > t0 && x <= t1).length; },
    frames(t0, t1) { return fr.filter((f) => f[0] > t0 && f[0] <= t1).map((f) => f[1]); },
    longtasks(t0, t1) { return lt.filter((x) => x[0] >= t0 && x[0] <= t1).map((x) => x[1]); },
    async settle(t0, quiet = 700, max = 30000) {
      let lastLoad = 0;
      for (;;) {
        await new Promise((r) => setTimeout(r, 50));
        const n = performance.now();
        if (loading()) lastLoad = n;
        const last = Math.max(t0, lastMut, lastLt, lastBusy, lastLoad, lastDraw);
        if (n - last >= quiet) return { ready: Math.round(last - t0), at: last, up: lastUp, first: firstMut > t0 ? Math.round(firstMut - t0) : null };
        if (n - t0 > max) return { ready: Math.round(n - t0), first: firstMut > t0 ? Math.round(firstMut - t0) : null, timeout: true };
      }
    },
    async waitFor(fn, t0, max = 20000) {
      for (;;) { if (fn()) return Math.round(performance.now() - t0); if (performance.now() - t0 > max) return null; await new Promise((r) => setTimeout(r, 16)); }
    },
    q(sel) { return [...document.querySelectorAll(sel)].filter(vis); },
    btn(re, root = document) { return [...root.querySelectorAll('button')].filter(vis).find((b) => re.test((b.title || b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '').trim())); },
  };
}`;

// ---------- results
const results = [];
const failures = [];
const budgets = existsSync(BUDGETS) ? JSON.parse(readFileSync(BUDGETS, 'utf8')) : {};
function rec(id, value, unit = 'ms', note = '') {
  const r = { id, value: value == null ? null : Math.round(value * 10) / 10, unit, note };
  results.push(r);
  const b = budgets[id];
  const bad = b != null && r.value != null && (unit === '/s' ? r.value < b : r.value > b); // redraws/s: higher is better
  if (bad) failures.push(id);
  log(`  ${id.padEnd(44)} ${(r.value == null ? 'n/a' : r.value + ' ' + unit).padStart(11)}${b != null ? `  (${unit === '/s' ? 'mín' : 'máx'} ${b})` : ''}${bad ? '  ✗' : ''}${note ? '  ' + note : ''}`);
}
const stat = (a) => {
  if (!a.length) return { n: 0, avg: null, p95: null, max: null };
  const s = [...a].sort((x, y) => x - y);
  return { n: a.length, avg: a.reduce((x, y) => x + y, 0) / a.length, p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s[s.length - 1] };
};
const skip = String(opt('skip', '')).split(',').filter(Boolean);
async function guard(id, f) {
  if (skip.some((k) => id.startsWith(k))) return;
  try {
    await f();
    if (id.includes('.') && /\.(open|slider|intensity|studio|colour)|^retrato\.retouch|^makeup\.[a-z]+$|^video\./.test(id)) {
      memory(id);
      // --diag: the same after a forced garbage collection (garbage not collected yet vs memory really held)
      if (opt('diag')) {
        await cdp.send('HeapProfiler.collectGarbage');
        await sleep(1500);
        memory(id + '.gc');
      }
    }
  } catch (e) {
    const m = String(e.message || e);
    rec(id, null, '', 'no medido: ' + m.slice(0, 90));
    if (m === DEAD && !/^(home|photo|video)$/.test(id)) throw e; // the app died: skip the rest of this part
  }
}

/** Leo's memory after a step (MB, PSS): the app process + its WebView renderer (the page, where crashes come from). */
function memory(id) {
  try {
    const ps = adb('shell', 'dumpsys activity processes | grep "ProcessRecord{"');
    const app = ps.match(/ProcessRecord\{\w+ (\d+):app\.orion\.editor\/(u\d+a\d+)\}/);
    if (!app) return;
    const ren = ps.match(new RegExp(`ProcessRecord\\{\\w+ (\\d+):com\\.google\\.android\\.webview:sandboxed[^ ]*/${app[2]}i\\d+\\}`));
    const info = (pid) => adb('shell', `dumpsys meminfo ${pid}`);
    const num = (t, re) => Number(t.match(re)?.[1] ?? NaN) / 1024;
    const r = ren ? num(info(ren[1]), /TOTAL PSS:\s*(\d+)/) : NaN;
    const ai = info(app[1]), a = num(ai, /TOTAL PSS:\s*(\d+)/), gfx = num(ai, /Graphics:\s*(\d+)/);
    rec(`${id}.mem`, Number.isFinite(r) ? r : null, 'MB', `página; app ${Math.round(a)} MB (gráficos ${Math.round(gfx)})`);
  } catch {}
}

/**
 * Page (WebView renderer) memory sampled every ~0.5 s while `f` runs (a save): records `<id>.memPeak` (MB, PSS).
 * Sampling uses async adb calls, so the page keeps being driven meanwhile.
 */
async function memPeak(id, f) {
  let pid = null;
  try {
    const ps = adb('shell', 'dumpsys activity processes | grep "ProcessRecord{"');
    const app = ps.match(/ProcessRecord\{\w+ (\d+):app\.orion\.editor\/(u\d+a\d+)\}/);
    const ren = app && ps.match(new RegExp(`ProcessRecord\\{\\w+ (\\d+):com\\.google\\.android\\.webview:sandboxed[^ ]*/${app[2]}i\\d+\\}`));
    pid = ren?.[1] ?? null;
  } catch {}
  let peak = 0, n = 0, on = !!pid;
  const loop = (async () => {
    while (on) {
      const t = await new Promise((r) => execFile(adbBin, ['-s', serial, 'shell', `dumpsys meminfo ${pid} | grep "TOTAL PSS"`], { encoding: 'utf8' }, (e, out) => r(e ? '' : out)));
      const v = Number(t.match(/TOTAL PSS:\s*(\d+)/)?.[1] ?? NaN) / 1024;
      if (Number.isFinite(v)) { peak = Math.max(peak, v); n++; }
      await sleep(300);
    }
  })();
  try {
    return await f();
  } finally {
    on = false;
    await loop;
    if (pid) rec(`${id}.memPeak`, n ? peak : null, 'MB', `página, ${n} muestras`);
  }
}

/** The save's own steps (performance.measure 'save.*' from RetouchDialog), then cleared. */
async function saveSteps(id) {
  const m = await ev(`const r = performance.getEntriesByType('measure').filter((e) => e.name.startsWith('save.')).map((e) => [e.name, e.duration]); performance.clearMeasures(); return r;`);
  for (const [name, d] of m || []) rec(`${id}.${name.slice(5)}`, d);
}

// ---------- actions
/** Run `act` (page code that clicks something), then wait for the page to settle; records `<id>` (time to result). */
async function tap(id, act, { quiet, max, waitFor } = {}) {
  // --profile-steps a,b (ids): a CPU profile of those taps, saved next to --profile (or the scratch dir)
  const prof = String(opt('profile-steps', '')).split(',').filter(Boolean).includes(id);
  if (prof) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  try {
    return await tapRun(id, act, { quiet, max, waitFor });
  } finally {
    if (prof) {
      const profile = (await cdp.send('Profiler.stop')).result?.profile;
      const f = `${opt('profile', 'perf')}.${id}.cpuprofile`;
      writeFileSync(f, JSON.stringify(profile));
      log(`Perfil: ${f}`);
    }
  }
}
async function tapRun(id, act, { quiet, max, waitFor } = {}) {
  const r = await ev(`const t0 = __pf.start(); const ok = await (async () => { ${act} })(); if (ok === false) { __pf.stop(); return { missing: true }; }
    const w = ${waitFor ? `await __pf.waitFor(() => { ${waitFor} }, t0, ${max || 20000})` : 'null'};
    const s = await __pf.settle(t0, ${quiet || 700}, ${max || 30000}); __pf.stop();
    const lt = __pf.longtasks(t0, t0 + s.ready + 50);
    return { ...s, w, ltMax: Math.max(0, ...lt), ltSum: lt.reduce((a, b) => a + b, 0) };`);
  if (r.missing) throw new Error('no encontrado');
  if (waitFor) rec(id + '.content', r.w);
  rec(id, r.ready, 'ms', (r.timeout ? 'tiempo agotado ' : '') + (r.ltMax > 200 ? `bloqueo máx ${Math.round(r.ltMax)} ms` : ''));
  return r;
}
const clickSel = (sel, i = 0) => `const e = __pf.q(${JSON.stringify(sel)})[${i}]; if (!e) return false; e.click();`;
// a selected layer / clip swaps the tool bar for its own: «Volver» first
const tool = (t) => `const bk = __pf.q('.m-back')[0]; if (bk) { bk.click(); await new Promise((r) => setTimeout(r, 400)); } ${clickSel(`.m-tool[data-tool=${t}]`)}`;
const clickBtn = (re) => `const e = __pf.btn(${re}); if (!e) return false; e.click();`;

/** Real finger swipe (adb) across an element: from fx0 to fx1 of its width at height fy (fractions). */
async function swipe(id, sel, { fx0 = 0.15, fx1 = 0.85, fy = 0.5, fy1, ms = 1500, idx = 0, lift = true } = {}) {
  const box = await ev(`const e = __pf.q(${JSON.stringify(sel)})[${idx}]; if (!e) return null; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); await new Promise((r) => setTimeout(r, 300)); const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, e.value ?? null];`);
  if (!box) throw new Error('no encontrado');
  const d = cdp.dpr;
  const [x, y, w, h] = box;
  const P = (fx, fyy) => [Math.round((x + w * fx) * d + calib.dx), Math.round((y + h * fyy) * d + calib.dy)];
  const [x1, y1] = P(fx0, fy);
  const [x2, y2] = P(fx1, fy1 ?? fy);
  const t0 = await ev('return __pf.start()');
  adb('shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(ms));
  const r = await ev(`const t1 = performance.now(); const fr = __pf.frames(${t0} + 120, t1); const lt = __pf.longtasks(${t0}, t1); const rd = __pf.redraws(${t0} + 120, t1) / ((t1 - ${t0} - 120) / 1000);
    const s = ${lift ? `await __pf.settle(${t0}, 600, 15000)` : 'null'}; __pf.stop();
    const e = __pf.q(${JSON.stringify(sel)})[${idx}];
    return { fr, lt, rd, lift: s && s.up > ${t0} ? Math.max(0, Math.round(s.at - s.up)) : null, value: e?.value ?? null };`);
  const f = stat(r.fr);
  const l = stat(r.lt);
  rec(id + '.frameAvg', f.avg, 'ms');
  rec(id + '.frameP95', f.p95, 'ms');
  rec(id + '.redrawsPerSec', r.rd, '/s');
  rec(id + '.longTasks', l.n ? l.avg * l.n : 0, 'ms', l.n ? `${l.n} tareas, máx ${Math.round(l.max)} ms` : '');
  if (lift) rec(id + '.afterLift', r.lift, 'ms');
  if (box[4] != null && r.value === box[4]) log(`    (aviso: ${id} no cambió de valor; ¿algo tapaba el deslizador?)`);
}
const undoAll = async () => {
  const n = await ev(`let n = 0; for (; n < 120; n++) { const b = [...document.querySelectorAll('button[title="Deshacer"]')].find((b) => __pf.vis(b)); if (!b || b.disabled) break; b.click(); await new Promise((r) => setTimeout(r, 120)); } return n;`);
  log(`  (deshecho: ${n} pasos)`);
};
const closeTool = () => ev(`const b = __pf.btn(/^(Cerrar \\(se guarda\\)|Hecho|Cerrar|Volver \\(se guarda\\))/); b?.click(); await new Promise((r) => setTimeout(r, 900)); return !!b;`);
const ask = (q) => new Promise((r) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, (a) => (rl.close(), r(a))); });
async function waitUntil(code, msg) {
  if (await ev(code)) return;
  log('\n› ' + msg);
  for (let i = 1; ; i++) {
    await sleep(1000);
    try { if (await ev(code)) break; } catch { await connect().catch(() => {}); }
    if (i % 30 === 0) log(`  …sigo esperando (${i} s)`);
    if (i > 600) throw new Error('no se abrió a tiempo (10 min)');
  }
  await sleep(2500); // let it finish opening
}

// ---------- parts
async function home() {
  log('\n== Inicio');
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(800);
  const out = adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  rec('home.coldStart', Number(/TotalTime: (\d+)/.exec(out)?.[1]), 'ms');
  await sleep(2500);
  await connect();
  const p = await ev(`const n = performance.getEntriesByType('navigation')[0]; const fcp = performance.getEntriesByName('first-contentful-paint')[0]; return { dcl: n.domContentLoadedEventEnd, fcp: fcp?.startTime };`);
  rec('home.domReady', p.dcl);
  rec('home.firstPaint', p.fcp);
  // reload with a recorder installed before the app runs: when the project list and its covers appear
  await cdp.send('Page.enable');
  const { result } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__home = {}; const tick = () => { const p = document.querySelectorAll('.m-project'); if (p.length && !__home.list) __home.list = performance.now(); const im = [...document.querySelectorAll('.m-project img')]; if (im.length && im.every((i) => i.complete) && !__home.covers) __home.covers = performance.now(); if (!__home.covers) requestAnimationFrame(tick); }; requestAnimationFrame(tick);`,
  });
  await cdp.send('Page.reload', {});
  await sleep(4000);
  await connect();
  const h = await ev('return window.__home');
  await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: result.identifier });
  rec('home.reload.projectList', h?.list);
  rec('home.reload.covers', h?.covers);
}

const PHOTO_OPEN = `return __pf.q('.m-tool[data-tool=makeup]').length > 0`;
async function photo() {
  log('\n== Editor de fotos');
  await waitUntil(PHOTO_OPEN, 'Abre en el móvil un proyecto de FOTO con una cara (recién abierto). Espero…');
  if (await ev(`return !document.querySelector('button[title="Deshacer"]')?.disabled`))
    log('  (aviso: el proyecto ya tenía cambios para deshacer; al final se deshará TODO hasta el principio)');

  // sheet tools with tiles: open, three tiles, back to «none»
  for (const [t, tile, none] of [
    ['filters', '.m-sheet .look', '.m-sheet .look'],
    ['effects', '.m-sheet .look', '.m-sheet .look'],
    ['aifx', '.m-sheet .look', '.m-sheet .look'],
    ['textures', '.m-sheet .look', '.m-sheet .look'],
    ['frames', '.m-sheet .look', '.m-sheet .none'],
  ]) {
    await guard(`photo.${t}.open`, async () => {
      await tap(`photo.${t}.open`, tool(t), { waitFor: `return __pf.q('${tile} img').length >= 3` });
      const taps = [];
      for (const i of [1, 2, 3]) taps.push((await tap(`photo.${t}.tile${i}`, clickSel(tile, i), { max: 40000 })).ready);
      const ranges = await ev(`return __pf.q('.m-sheet input[type=range]').length`);
      if (ranges) await guard(`photo.${t}.intensity`, () => swipe(`photo.${t}.intensity`, '.m-sheet input[type=range]'));
      await ev(clickSel(none, 0));
      await sleep(800);
      await closeTool();
    });
  }
  // sliders
  await guard('photo.adjust.open', async () => {
    await tap('photo.adjust.open', tool('adjust'));
    const idx = await ev(`return __pf.q('.m-sheet input[type=range]').findIndex((e) => /Exposición/.test(e.closest('.prop, .prop-body, label, div')?.parentElement?.innerText || ''))`);
    await swipe('photo.adjust.exposure', '.m-sheet input[type=range]', { idx: Math.max(0, idx) });
    await swipe('photo.adjust.temperature', '.m-sheet input[type=range]', { idx: 0 });
    await closeTool();
  });
  await guard('photo.levels.open', async () => {
    await tap('photo.levels.open', tool('levels'));
    await swipe('photo.levels.black', '.m-sheet input[type=range]', { fx0: 0.05, fx1: 0.6 });
    await closeTool();
  });
  await guard('photo.curves.open', async () => {
    await tap('photo.curves.open', tool('curves'));
    await swipe('photo.curves.drag', '.curve-box', { fx0: 0.5, fx1: 0.5, fy: 0.5, fy1: 0.2, ms: 1200 });
    await closeTool();
  });
  // text / stickers (nothing is added)
  await guard('photo.text.open', async () => {
    await tap('photo.text.open', tool('text'));
    await tap('photo.text.effects', clickBtn(/^\s*Efectos de texto/), { waitFor: `return __pf.q('.m-sheet img, .m-sheet canvas').length >= 6` });
    await tap('photo.text.templates', clickBtn(/^\s*Plantillas de text/), { waitFor: `return __pf.q('.m-sheet img, .m-sheet canvas').length >= 6` });
    await closeTool();
  });
  await guard('photo.stickers.open', async () => {
    await tap('photo.stickers.open', tool('stickers'), { waitFor: `return __pf.q('.m-sheet .sticker img').length >= 6` });
    await tap('photo.stickers.category', `const c = __pf.q('.m-sheet .chip')[3]; if (!c) return false; c.click();`);
    await closeTool();
  });
  // painting tools
  const stage = 'canvas';
  const bigCanvas = `__pf.q('canvas').sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0]`;
  await ev(`window.__big = () => ${bigCanvas}; document.querySelectorAll('[data-pf-big]').forEach((e) => e.removeAttribute('data-pf-big'));`);
  const markBig = () => ev(`document.querySelectorAll('[data-pf-big]').forEach((e) => e.removeAttribute('data-pf-big')); __big()?.setAttribute('data-pf-big', '');`);
  for (const [t, label] of [['draw', 'Pincel'], ['liquify', 'Remodelar'], ['erase', 'Borrar']]) {
    await guard(`photo.${t}.open`, async () => {
      await tap(`photo.${t}.open`, tool(t), { max: 40000 });
      await markBig();
      await swipe(`photo.${t}.stroke`, '[data-pf-big]', { fx0: 0.35, fx1: 0.65, fy: 0.45, ms: 1000 });
      await tap(`photo.${t}.close`, `const b = __pf.btn(/^Cerrar \\(se guarda\\)/); if (!b) return false; b.click();`, { max: 40000 });
      void label;
    });
  }
  void stage;
  await guard('photo.cutout.open', async () => {
    await tap('photo.cutout.open', tool('bg'), { max: 60000 });
    await tap('photo.cutout.ai', `const b = __pf.q('.portrait-item').find((b) => /Recorte/.test(b.innerText)); if (!b) return false; b.click();`, { max: 90000, quiet: 1200 });
    await tap('photo.cutout.close', `const b = __pf.btn(/^Cerrar \\(se guarda\\)/); if (!b) return false; b.click();`, { max: 40000 });
  });
  await retrato();
  await undoAll();
}

async function retrato() {
  log('\n== Retrato y maquillaje');
  const slider = '.portrait-dock .portrait-slider input[type=range]';
  const item = (k) => `const b = document.querySelector('.portrait-item[data-item="${k}"]'); if (!b) return false; b.click();`;
  await guard('retrato.open', async () => {
    await tap('retrato.open', `document.querySelector('.m-tool[data-tool=portrait]').click();`, { max: 60000, waitFor: `return !!document.querySelector('.portrait-item') && !__pf.q('.ai-loader').length` });
    const faces = await ev(`return !/ninguna cara/.test(document.querySelector('.retouch-status')?.innerText || '')`);
    if (!faces) throw new Error('la foto no tiene una cara');
    await tap('retrato.retouch.auto', item('auto'));
    await guard('retrato.retouch.autoSlider', async () => {
      await ev(`window.__orionRetouchParts = {}; const s = window.__orionNativeRetouch; if (s) (s.frames = 0, s.ms = 0, s.jobMs.length = 0); return 1`);
      await sleep(400);
      await swipe('retrato.retouch.autoSlider', slider, { fx0: 0.3, fx1: 0.95, ms: 5000 });
      const parts = await ev(`return window.__orionRetouchParts`);
      const nat = await ev(`const s = window.__orionNativeRetouch; if (!s) return null; const j = s.jobMs.filter((x) => x > 0); return { frames: s.frames, gpuAvg: s.frames ? Math.round(s.ms / s.frames) : 0, jobs: j.length, jobAvg: j.length ? Math.round(j.reduce((a, b) => a + b, 0) / j.length) : 0, err: s.err }`);
      log('    nativo: ' + JSON.stringify(nat));
      if (parts) log('    partes (ms totales / fotogramas): ' + JSON.stringify(parts));
    });
    for (const k of ['smooth', 'eyebags']) {
      await guard(`retrato.retouch.${k}`, async () => {
        await ev(item(k));
        await sleep(400);
        await swipe(`retrato.retouch.${k}`, slider);
      });
    }
    await tap('retrato.face.tab', `document.querySelector('[data-retouch-tab=face]').click();`);
    await guard('retrato.face.slider', () => swipe('retrato.face.slider', slider, { fx0: 0.5, fx1: 0.85 }));
    await tap('retrato.face.eyes', `const b = [...document.querySelectorAll('.portrait-parts button')].find((b) => /Ojos/.test(b.innerText)); if (!b) return false; b.click();`);
    await guard('retrato.face.eyesSlider', () => swipe('retrato.face.eyesSlider', slider, { fx0: 0.5, fx1: 0.85 }));
    await tap('retrato.light.tab', `document.querySelector('[data-retouch-tab=light]').click();`);
    await guard('retrato.light.slider', () => swipe('retrato.light.slider', slider));
    await memPeak('retrato.close', async () => {
      await tap('retrato.close', `const b = __pf.btn(/^Cerrar \\(se guarda\\)/); if (!b) return false; b.click();`, { max: 40000 });
      // the save goes on in the background (a busy card): how long until the photo is replaced; undo only after it
      const t0 = Date.now();
      await ev(`for (let i = 0; i < 1200 && (document.querySelector('[data-busy^="retouch-"]') || document.querySelector('.busy-cover')); i++) await new Promise((r) => setTimeout(r, 50)); return 1`);
      rec('retrato.saveBackground', Date.now() - t0, 'ms', 'tras cerrar');
    });
    await saveSteps('retrato.close');
  });

  // Maquillaje the way people enter it: the photo bar's «Maquillaje» (Retrato straight in that tab)
  await guard('makeup.open', async () => {
    await sleep(1500);
    await tap('makeup.open', `document.querySelector('.m-tool[data-tool=makeup]').click();`, { max: 60000, waitFor: `return __pf.q('.mk-look img').length >= 20` });
    await tap('makeup.look1', `const b = __pf.q('.mk-look')[2]; if (!b) return false; b.click();`);
    await tap('makeup.look2', `const b = __pf.q('.mk-look')[6]; if (!b) return false; b.click();`);
    await guard('makeup.lookIntensity', () => swipe('makeup.lookIntensity', slider, { fx0: 0.9, fx1: 0.3 }));
    // every product (the order of the Maquillaje bar): open, a style, its slider, then a colour (Personalizar tab)
    for (const k of ['foundation', 'concealer', 'contour', 'highlight', 'blush', 'shadow', 'liner', 'lashes', 'lips', 'lipLiner', 'lenses', 'shimmer', 'browMakeup']) {
      await guard(`makeup.${k}`, async () => {
        await tap(`makeup.${k}.open`, item(k), { waitFor: `return __pf.q('.portrait-opts .mk-tile img').length >= 4 || !__pf.q('.portrait-opts .mk-tile').length` });
        const tiles = await ev(`return __pf.q('.portrait-opts .mk-tile').length`);
        if (tiles > 2) await tap(`makeup.${k}.style`, `const b = __pf.q('.portrait-opts .mk-tile')[2]; if (!b) return false; b.click();`);
        await guard(`makeup.${k}.slider`, () => swipe(`makeup.${k}.slider`, slider, { fx0: 0.2, fx1: 0.9 }));
        await guard(`makeup.${k}.colour`, async () => {
          // «Personalizar» (only products with styles have the tab), then wait for its colour row (any container: the
          // phone and the desktop place the options differently; the old `.portrait-opts` path found nothing)
          await ev(`const b = [...document.querySelectorAll('.mk-seg button')].find((b) => /Personalizar/.test(b.textContent)); b?.scrollIntoView({ block: 'nearest' }); b?.click(); for (let i = 0; i < 30 && !document.querySelector('[data-testid=mk-colors] .mk-swatch'); i++) await new Promise((r) => setTimeout(r, 100)); document.querySelector('[data-testid=mk-colors]')?.scrollIntoView({ block: 'nearest' }); await new Promise((r) => setTimeout(r, 300)); return 1`);
          await tap(`makeup.${k}.colour`, `const s = [...document.querySelectorAll('[data-testid=mk-colors] .mk-swatch')]; const b = s[Math.min(3, s.length - 1)]; if (!b) return false; b.click();`);
        });
      });
    }
    await guard('makeup.studio.open', async () => {
      // the item opens the full-screen studio straight away; ready = its face on screen and the loader gone
      await tap('makeup.studio.open', item('faceArt'), { waitFor: `return __pf.q('.mk-studio-live').length > 0 && !document.body.dataset.aiLoading` });
      await swipe('makeup.studio.stroke', '.mk-studio-live', { fx0: 0.35, fx1: 0.6, fy: 0.55, ms: 1000 });
      await tap('makeup.studio.close', `const b = document.querySelector('.mk-studio-done'); if (!b) return false; b.click();`);
    });
    // --profile <file>: a CPU profile of the save (open in Chrome DevTools → Performance, or analyse with a script)
    if (opt('profile')) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
    }
    await memPeak('makeup.close', async () => {
      await tap('makeup.close', `const b = __pf.btn(/^Cerrar \\(se guarda\\)/); if (!b) return false; b.click();`, { max: 40000 });
      const t0 = Date.now();
      await ev(`for (let i = 0; i < 1200 && (document.querySelector('[data-busy^="retouch-"]') || document.querySelector('.busy-cover')); i++) await new Promise((r) => setTimeout(r, 50)); return 1`);
      rec('makeup.saveBackground', Date.now() - t0, 'ms', 'tras cerrar');
    });
    if (opt('profile')) {
      const profile = (await cdp.send('Profiler.stop')).result?.profile;
      writeFileSync(opt('profile'), JSON.stringify(profile));
      log(`Perfil: ${opt('profile')}`);
    }
    await saveSteps('makeup.close');
  });
}

const VIDEO_OPEN = `return __pf.q('.m-tool[data-tool=audio]').length > 0 && __pf.q('.mt').length > 0`;
async function video() {
  log('\n== Editor de vídeo');
  await waitUntil(VIDEO_OPEN, 'Vuelve al inicio y abre un proyecto de VÍDEO con 2 clips o más (recién abierto). Espero…');
  await guard('video.scrub', () => swipe('video.scrub', '.mt', { fx0: 0.8, fx1: 0.2, fy: 0.55, ms: 2000 }));
  await guard('video.play', async () => {
    const r = await ev(`const t0 = __pf.start(); document.querySelector('.m-play').click(); await new Promise((r) => setTimeout(r, 4000)); const t1 = performance.now(); document.querySelector('.m-play').click(); __pf.stop(); return { fr: __pf.frames(t0 + 300, t1), lt: __pf.longtasks(t0, t1) };`);
    const f = stat(r.fr);
    rec('video.play.frameAvg', f.avg);
    rec('video.play.frameP95', f.p95);
    rec('video.play.longTasks', r.lt.reduce((a, b) => a + b, 0), 'ms', r.lt.length ? `${r.lt.length} tareas` : '');
  });
  await guard('video.transition.open', async () => {
    await tap('video.transition.open', clickSel('.joint'), { waitFor: `return __pf.q('.tp canvas, .m-sheet canvas').length >= 3` }); // the picker is .tp, not .m-sheet
    await tap('video.transition.pick', `const b = __pf.q('.tp .tr-pick, .m-sheet .tr-pick')[2]; if (!b) return false; b.click();`);
    await closeTool();
  });
  for (const t of ['filters', 'effects']) {
    await guard(`video.${t}.open`, async () => {
      await ev(`document.querySelector('.mt-clip')?.click()`);
      await tap(`video.${t}.open`, tool(t), { waitFor: `return __pf.q('.m-sheet .look img').length >= 3` });
      await tap(`video.${t}.tile`, clickSel('.m-sheet .look', 2));
      await closeTool();
    });
  }
  await guard('video.text.open', async () => {
    await tap('video.text.open', tool('text'));
    await tap('video.text.effects', clickBtn(/^\s*Efectos de texto/), { waitFor: `return __pf.q('.m-sheet img, .m-sheet canvas').length >= 6` });
    await closeTool();
  });
  await guard('video.music.open', async () => {
    await tap('video.music.open', tool('audio'), { waitFor: `return __pf.q('.mus-play').length >= 3` });
    await tap('video.music.category', `const c = __pf.q('.m-sheet .chip')[1]; if (!c) return false; c.click();`);
    await closeTool();
  });
  await guard('video.import.picker', async () => {
    await tap('video.import.picker', clickSel('.mt-plus'), { waitFor: `return __pf.q('.gp img').length >= 6`, max: 30000 });
    await ev(`document.querySelector('.gp-top .icon-btn[title="Cerrar"]')?.click()`);
    await sleep(800);
  });
  if (opt('export')) {
    await guard('video.export', async () => {
      const dur = await ev(`const t = [...document.querySelectorAll('.mt-time, .m-time, .tc')].map((e) => e.innerText).join(' '); return t;`);
      await ev(`document.querySelector('.m-export').click(); await new Promise((r) => setTimeout(r, 1200));`);
      await tap('video.export', `const b = __pf.q('.modal .btn.primary.block')[0]; if (!b) return false; b.click();`, { waitFor: `return __pf.q('.export-jobs .ok').length > 0`, max: 600000, quiet: 400 });
      log(`    (duración del proyecto: ${dur})`);
    });
  }
  await undoAll();
}

// ---------- run
log(`Leo · rendimiento en ${serial} (${adb('shell', 'getprop ro.product.model').trim()}, Android ${adb('shell', 'getprop ro.build.version.release').trim()})`);
const t0 = Date.now();
if (only.includes('home')) await guard('home', home);
else await connect();
if (only.includes('photo')) await guard('photo', photo);
if (only.includes('retrato')) {
  await waitUntil(PHOTO_OPEN, 'Abre en el móvil un proyecto de FOTO con una cara. Espero…');
  await guard('retrato', retrato);
  await undoAll();
}
if (only.includes('video')) await guard('video', video);
cdp?.ws.close();

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const out = {
  date: new Date().toISOString().slice(0, 10),
  device: adb('shell', 'getprop ro.product.model').trim(),
  android: adb('shell', 'getprop ro.build.version.release').trim(),
  build: `${version} (${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()}, release APK, debuggable WebView)`,
  minutes: Math.round((Date.now() - t0) / 6000) / 10,
  results,
};
if (opt('save')) {
  mkdirSync(dirname(opt('save')), { recursive: true });
  writeFileSync(opt('save'), JSON.stringify(out, null, 1) + '\n');
  log(`\nGuardado: ${opt('save')}`);
}
if (opt('write-budgets')) writeBudgets(results, budgets);
const missing = results.filter((r) => r.value == null).length;
log(`\n${results.length} medidas, ${missing} sin medir, ${failures.length} por encima del presupuesto${failures.length ? ': ' + failures.join(', ') : ''}.`);
if (failures.length && !opt('no-fail')) process.exit(1);
void ask;
