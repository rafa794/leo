/**
 * «Preparando tus clips» (Android, his choice 18 Dec): when a project opens and the native preview still has work
 * to do (load, light all-key-frame copies of the videos, the sound mix), a full screen with the project's picture
 * blurred behind, a bar and the step in progress waits for it, so everything plays smoothly afterwards. Only when
 * something is missing (it shows after 400 ms: an already-prepared project opens straight away); no skip button.
 * Plain DOM (it sits over whatever screen is open). Gives up after 5 minutes (the work goes on in the background).
 */
import { nativePreview } from './nativePreview';
import { useEditor } from '../store/editor';

const SHOW_AFTER = 400;
const GIVE_UP = 300_000;
let runId = 0;

export async function prepareAfterOpen(cover?: string) {
  if (!nativePreview.enabled()) return;
  const id = ++runId;
  const t0 = performance.now();
  let el: HTMLDivElement | null = null;
  let bar: HTMLDivElement, pct: HTMLDivElement, step: HTMLDivElement;
  const show = () => {
    if (el || id !== runId) return;
    const pic = cover ?? useEditor.getState().media.find((m) => m.thumbnails?.length)?.thumbnails?.[0];
    el = document.createElement('div');
    el.className = 'prep-overlay';
    el.innerHTML = `${pic ? `<div class="prep-bg" style="background-image:url('${pic}')"></div>` : ''}
      <div class="prep-box"><div class="prep-title">Preparando tus clips</div>
      <div class="prep-track"><div class="prep-bar"></div></div><div class="prep-pct">0 %</div><div class="prep-step"></div></div>`;
    bar = el.querySelector('.prep-bar')!;
    pct = el.querySelector('.prep-pct')!;
    step = el.querySelector('.prep-step')!;
    document.body.appendChild(el);
  };
  let shown = 0;
  const set = (p: number, what: string) => {
    if (performance.now() - t0 > SHOW_AFTER) show();
    if (!el) return;
    // never goes back; while a step has no progress of its own it creeps on slowly (up to 25 % past where it is
    // known to be, never 100 % before the end)
    shown = p >= 1 ? 1 : Math.max(shown, Math.min(1, p), Math.min(0.97, shown + (Math.min(0.97, p + 0.25) - shown) * 0.03));
    bar.style.width = `${(shown * 100).toFixed(1)}%`;
    pct.textContent = `${Math.round(shown * 100)} %`;
    step.textContent = what;
  };
  try {
    set(0.02, 'Cargando la vista previa…');
    const timer = setInterval(() => set(0.02, 'Cargando la vista previa…'), 100);
    const ok = await nativePreview.ensure().finally(() => clearInterval(timer));
    if (!ok || id !== runId) return;
    const nx = await import('./nativeExport');
    // load 10 %, copies 60 %, sound 30 %
    for (;;) {
      if (id !== runId || performance.now() - t0 > GIVE_UP) return;
      const c = await nx.nativePlugin!.copiesStatus().catch(() => ({ total: 0, done: 0, busy: false }));
      const copies = c.busy && c.total > 0 ? c.done / c.total : 1;
      const sound = nativePreview.soundDone ? 1 : 0;
      if (!c.busy && sound) {
        set(1, 'Listo');
        return;
      }
      set(0.1 + 0.6 * copies + 0.3 * sound, c.busy ? 'Preparando tus clips para que vayan fluidos…' : 'Mezclando el sonido…');
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    const gone = el as HTMLDivElement | null;
    if (gone) {
      gone.classList.add('prep-done');
      setTimeout(() => gone.remove(), 300);
    }
  }
}

/** Another project / leaving the editor: the screen goes. */
export function cancelPrepare() {
  runId++;
  document.querySelectorAll('.prep-overlay').forEach((e) => e.remove());
}
