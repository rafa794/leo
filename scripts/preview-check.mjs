#!/usr/bin/env node
/**
 * Is the phone preview really smooth? Plays each video project on a connected Android phone (adb) and checks it
 * against fixed limits (docs/agents/native-inventory.md, "Fluida = "):
 *   picture: moving < 300 ms after play · no gap between frames > 50 ms (cuts included) · never back to the web
 *   sound:   no waiting / stall / pause while playing · drift within ±40 ms (95 % of samples) · ≤ 1 sync jump per piece
 * Each project twice: cold (app just opened) and warm (paused and played again).
 *
 *   ANDROID_SERIAL=192.168.1.129:36993 node scripts/preview-check.mjs [--only "Proyecto 10 dic"] [--secs 10]
 * Also prints: the open wait («Preparando tus clips» cover), frames per second while playing (median / lowest),
 * whether the project has transitions, and the phone's battery temperature.
 *   --heat 300   one project (--only) played for 300 s in 10 s runs, printing fps / temperature / thermal status
 */
import { execSync } from 'node:child_process';
import os from 'node:os';

const ADB = `${os.homedir()}/Library/Android/sdk/platform-tools/adb`;
const PKG = 'app.orion.editor';
const PORT = 9333;
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const ONLY = arg('--only');
const SECS = Number(arg('--secs', 10));
const HEAT = Number(arg('--heat', 0));
const temp = () => Number(adb('shell dumpsys battery').match(/temperature: (\d+)/)?.[1]) / 10;
const thermal = () => adb('shell dumpsys thermalservice').match(/Thermal Status: (\d)/)?.[1];
const LIMIT = { startMs: 300, gapMs: 50, driftS: 0.033, jumps: 1 }; // (drift: under one frame at 30 fps)

const sh = (c) => execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const adb = (c) => sh(`"${ADB}" ${c}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalPage(expr, timeout = 30000) {
  const list = await (await fetch(`http://localhost:${PORT}/json`)).json();
  const page = list.find((p) => p.type === 'page') ?? list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true, userGesture: true } }));
  return await new Promise((res, rej) => {
    const t = setTimeout(() => (ws.close(), rej(new Error('timeout'))), timeout);
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id !== 1) return;
      clearTimeout(t);
      ws.close();
      if (d.result?.exceptionDetails) rej(new Error(d.result.exceptionDetails.exception?.description ?? 'exception'));
      else res(d.result?.result?.value);
    };
  });
}

async function coldStart() {
  adb(`shell am force-stop ${PKG}`);
  adb(`shell monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  // (the WebView's debug socket and the project list take a few seconds after a cold start)
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    try {
      adb(`forward tcp:${PORT} localabstract:webview_devtools_remote_${adb(`shell pidof ${PKG}`)}`);
      if (await evalPage(`return document.querySelectorAll('.m-projects .m-project').length`, 3000)) return;
    } catch {
      /* not ready yet */
    }
  }
  throw new Error('Leo did not open');
}

// in the page: listens to every media element and samples the sync while playing
const PROBE = `
  const P = window.__probe = { ev: [], drift: [], native: [], jumps: {} };
  localStorage.removeItem('orion.engineLog'); // (this project's reasons only)
  const proto = HTMLMediaElement.prototype, d = Object.getOwnPropertyDescriptor(proto, 'currentTime');
  if (!window.__probed) {
    window.__probed = 1;
    Object.defineProperty(proto, 'currentTime', { configurable: true, get() { return d.get.call(this); },
      set(v) { const p = window.__probe; if (p.on && !this.paused && this.tagName === 'AUDIO' || p.on && !this.paused && !this.muted) p.jumps[this.__id ??= Math.random()] = (p.jumps[this.__id] || 0) + 1; d.set.call(this, v); } });
    const op = proto.play;
    proto.play = function () { if (!this.__l) { this.__l = 1; for (const e of ['waiting', 'stalled']) this.addEventListener(e, () => window.__probe.on && window.__probe.ev.push(e)); } return op.call(this); };
  }`;
const PLAY = `[...document.querySelectorAll('button')].find((b) => (b.title || b.getAttribute('aria-label') || '').startsWith('Reproducir / pausa')).click();`;
const RUN = (secs) => `
  const P = window.__probe; P.ev = []; P.drift = []; P.native = []; P.jumps = {}; P.page = []; P.ns = [];
  [...document.querySelectorAll('button')].find((b) => (b.title || b.getAttribute('aria-label') || '').startsWith('Ir al inicio'))?.click();
  await new Promise((r) => setTimeout(r, 500));
  ${PLAY}
  await new Promise((r) => setTimeout(r, 600)); P.on = true; // (the start's own jumps are the start, not drift)
  const iv = setInterval(() => { const s = window.__leoSync?.(); if (!s) return; P.native.push(s.native); P.ns.push(!!s.nativeSound); P.drift.push(...s.drift); if (s.page != null) P.page.push(s.page); }, 200);
  await new Promise((r) => setTimeout(r, ${secs * 1000 - 600}));
  clearInterval(iv); P.on = false;
  ${PLAY}
  return { ev: P.ev, drift: P.drift, native: P.native, ns: P.ns, page: P.page, mixMs: window.__leoSync?.().mixMs, jumps: Object.values(P.jumps),
    why: (JSON.parse(localStorage.getItem('orion.engineLog') || '[]').filter((e) => e.area === 'preview').pop() || {}).reason };`;

function parseLog(txt) {
  const n = (re) => [...txt.matchAll(re)].map((m) => Number(m[1]));
  return {
    start: n(/(?:picture moving|player running) (\d+) ms after play/g)[0],
    // (the first report after play counts the paused time before it as a gap: left out)
    gaps: n(/longest gap (\d+) ms, state/g).slice(1),
    cuts: n(/first frame (\d+) ms after/g),
    stuck: /picture not moving/.test(txt),
    fps: n(/: (\d+) frames in the last ~1 s/g).slice(1),
    skew: n(/unit change at \d+ ms, skew (-?\d+) ms/g),
  };
}

function judge(page, log) {
  const fails = [];
  const native = page.native.length > 0 && page.native.filter(Boolean).length / page.native.length > 0.8;
  if (!native) fails.push(`web (not native${page.why ? `: ${String(page.why).slice(0, 90)}` : ''})`);
  if (log.stuck) fails.push('picture not moving');
  if (native && !(log.start <= LIMIT.startMs)) fails.push(`start ${log.start ?? '?'} ms`);
  const gap = Math.max(0, ...log.gaps);
  if (native && gap > LIMIT.gapMs) fails.push(`gap ${gap} ms`);
  if (page.ev.length) fails.push(`sound ${page.ev.length}× ${[...new Set(page.ev)].join('/')}`);
  const abs = page.drift.map(Math.abs).sort((a, b) => a - b);
  const p95 = abs.length ? abs[Math.floor(abs.length * 0.95)] : 0;
  if (p95 > LIMIT.driftS) fails.push(`drift ${Math.round(p95 * 1000)} ms`);
  const pg = page.page.map(Math.abs).sort((a, b) => a - b);
  const pageP95 = pg.length ? Math.round(pg[Math.floor(pg.length * 0.95)] * 1000) : null;
  const sound = page.ns.length && page.ns.filter(Boolean).length / page.ns.length > 0.8 ? `native sound (mix ${page.mixMs} ms)` : 'page sound';
  const jumps = Math.max(0, ...page.jumps);
  if (jumps > LIMIT.jumps) fails.push(`${jumps} jumps`);
  const fps = [...log.fps].sort((a, b) => a - b);
  const fpsTxt = fps.length ? ` · fps med ${fps[fps.length >> 1]} min ${fps[0]}` : '';
  const cutTxt = log.cuts.length ? ` · cuts ${log.cuts.join('/')} ms` : '';
  return { ok: !fails.length, fails, fps, info: `start ${log.start ?? '-'} ms · gap ${gap} ms · drift p95 ${Math.round(p95 * 1000)} ms · jumps ${jumps} · ${sound}${fpsTxt}${cutTxt}${pageP95 !== null ? ` · texts p95 ${pageP95} ms` : ''}` };
}

async function measure(project, mode) {
  adb('logcat -c');
  const page = await evalPage(RUN(SECS), (SECS + 15) * 1000);
  const log = parseLog(adb('logcat -d -s LeoPreview'));
  const r = judge(page, log);
  console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${project.padEnd(24)} ${mode.padEnd(5)} ${r.info} · ${temp()} °C${r.fails.length ? '  ← ' + r.fails.join('; ') : ''}`);
  return HEAT ? r : r.ok;
}

await coldStart();
const names = (await evalPage(`return [...document.querySelectorAll('.m-projects .m-project')].map((c) => c.innerText.split('\\n'))`))
  .filter((l) => !l.join(' ').includes('FOTO'))
  .map((l) => l[0])
  .filter((n) => !ONLY || n.includes(ONLY));
console.log(`${names.length} project(s), ${SECS} s each, limits: start ≤ ${LIMIT.startMs} ms, gap ≤ ${LIMIT.gapMs} ms, drift ≤ ${LIMIT.driftS * 1000} ms, ≤ ${LIMIT.jumps} jump\n`);
let bad = 0;
for (const [i, name] of names.entries()) {
  try {
    if (i) await coldStart();
    await evalPage(`${PROBE}
      const card = [...document.querySelectorAll('.m-projects .m-project')].find((c) => c.innerText.split('\\n')[0] === ${JSON.stringify(name)});
      if (!card) throw new Error('project not in the list');
      const t0 = performance.now();
      [...card.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(name)}).click();
      await new Promise((r) => setTimeout(r, 800));
      while (document.querySelector('.prep-cover') && performance.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 50));
      window.__openMs = Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 1500));`);
    const info = await evalPage(`return { open: window.__openMs, trans: document.querySelectorAll('.joint.on').length }`).catch(() => ({}));
    console.log(`     ${name.padEnd(24)} open ${info.open} ms (cover gone) · transitions in view ${info.trans} · ${temp()} °C`);
    if (HEAT) {
      const t0 = Date.now();
      while (Date.now() - t0 < HEAT * 1000) {
        const r = await measure(name, `${Math.round((Date.now() - t0) / 1000)}s`);
        console.log(`       thermal status ${thermal()}`);
        void r;
      }
      continue;
    }
    bad += (await measure(name, 'cold')) ? 0 : 1;
    await sleep(1000);
    bad += (await measure(name, 'warm')) ? 0 : 1;
  } catch (e) {
    bad++;
    console.log(`FAIL ${name.padEnd(24)} ${String(e.message).slice(0, 120)}`);
  }
}
console.log(`\n${bad ? `${bad} run(s) not smooth yet` : 'All smooth'}`);
process.exit(bad ? 1 : 0);

