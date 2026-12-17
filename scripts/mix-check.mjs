#!/usr/bin/env node
/**
 * Native sound mix (NativeMix.java) vs the JS mix (audioMix.ts) on a connected Android phone, per video project:
 * worst RMS difference per 20 ms window (limit 0.5 dB), length in samples, lag (cross-correlation, samples) and the
 * time each mix took. Needs a build with webContentsDebuggingEnabled (see scripts/perf.mjs).
 *
 *   ANDROID_SERIAL=192.168.1.129:39905 node scripts/mix-check.mjs [--only "Proyecto 10 dic"] [--secs 60]
 */
import { execSync } from 'node:child_process';
import os from 'node:os';

const ADB = `${os.homedir()}/Library/Android/sdk/platform-tools/adb`;
const PKG = 'app.orion.editor';
const PORT = 9334;
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const ONLY = arg('--only');
const SECS = arg('--secs') ? Number(arg('--secs')) : undefined;
const sh = (c) => execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const adb = (c) => sh(`"${ADB}" ${c}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalPage(expr, timeout = 600000) {
  const list = await (await fetch(`http://localhost:${PORT}/json`)).json();
  const ws = new WebSocket((list.find((p) => p.type === 'page') ?? list[0]).webSocketDebuggerUrl);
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

await coldStart();
const names = (await evalPage(`return [...document.querySelectorAll('.m-projects .m-project')].map((c) => c.innerText.split('\\n'))`))
  .filter((l) => !l.join(' ').includes('FOTO'))
  .map((l) => l[0])
  .filter((n) => !ONLY || n.includes(ONLY));
for (const [i, name] of names.entries()) {
  try {
    if (i) await coldStart();
    const r = await evalPage(`
      const card = [...document.querySelectorAll('.m-projects .m-project')].find((c) => c.innerText.split('\\n')[0] === ${JSON.stringify(name)});
      [...card.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(name)}).click();
      await new Promise((r) => setTimeout(r, 4000));
      return await window.__leoMixAB(${SECS ?? ''});`);
    const ok = r.why ? 'JS  ' : r.worstDb <= 0.5 && r.lenJs === r.lenNat && (Math.abs(r.lag) <= 1 || !r.windows) ? 'OK  ' : 'FAIL';
    console.log(`${ok} ${name.padEnd(24)} ${JSON.stringify(r)}`);
  } catch (e) {
    console.log(`ERR  ${name.padEnd(24)} ${String(e.message).slice(0, 160)}`);
  }
}
