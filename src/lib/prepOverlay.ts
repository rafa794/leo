/**
 * «Preparando tus clips» (Android, his choice 18 Dec): when a project opens and the native preview still has work
 * to do (load, light all-key-frame copies of the videos, the sound mix), the AI loading cover (AiLoader: orb,
 * sparkles, «N %») waits for it, so everything plays smoothly afterwards. Only when something is missing (it shows
 * after 400 ms: an already-prepared project opens straight away); no skip button; gives up after 5 minutes (the work
 * goes on in the background). The percentage moves smoothly (every 100 ms, never back, never 100 % before the end).
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { nativePreview } from './nativePreview';

const SHOW_AFTER = 400;
const GIVE_UP = 300_000;
let runId = 0;

export async function prepareAfterOpen() {
  if (!nativePreview.enabled()) return;
  const id = ++runId;
  const t0 = performance.now();
  let target = 0.02;
  let step = 'Cargando la vista previa…';
  let shown = 0;
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const { default: AiLoader } = await import('../components/AiLoader');
  const draw = () => root?.render(createElement(AiLoader, { progress: shown, label: step }));
  // smooth: eases towards the known progress; while a step has no progress of its own it creeps on slowly
  const tick = setInterval(() => {
    if (id !== runId) return;
    const cap = target >= 1 ? 1 : Math.min(0.97, target + 0.25);
    shown = target >= 1 ? Math.min(1, shown + 0.05) : Math.max(shown, Math.min(cap, shown + Math.max((target - shown) * 0.15, (cap - shown) * 0.015)));
    if (!host && performance.now() - t0 > SHOW_AFTER) {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
    }
    draw();
  }, 100);
  try {
    const ok = await nativePreview.ensure();
    if (!ok || id !== runId) return;
    const nx = await import('./nativeExport');
    // load 10 %, copies 60 %, sound 30 %
    for (;;) {
      if (id !== runId || performance.now() - t0 > GIVE_UP) return;
      const c = await nx.nativePlugin!.copiesStatus().catch(() => ({ total: 0, done: 0, busy: false }));
      const sound = nativePreview.soundDone;
      if (!c.busy && sound) break;
      target = Math.max(target, 0.1 + 0.6 * (c.busy && c.total > 0 ? c.done / c.total : 1) + (sound ? 0.3 : 0));
      step = c.busy ? 'Preparando tus clips…' : 'Mezclando el sonido…';
      await new Promise((r) => setTimeout(r, 250));
    }
    // (shown: let the number run up to 100 % before it goes)
    target = 1;
    step = 'Listo';
    if (host) while (shown < 1 && id === runId) await new Promise((r) => setTimeout(r, 100));
  } finally {
    clearInterval(tick);
    (root as Root | null)?.unmount();
    (host as HTMLDivElement | null)?.remove();
  }
}

/** Another project / leaving the editor: the cover goes. */
export function cancelPrepare() {
  runId++;
}
