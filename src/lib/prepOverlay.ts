/**
 * «Preparando tus clips» (Android, his choice 18 Dec): when a project opens and the native preview still has work to
 * do (load, light all-key-frame copies of the videos, the sound mix), the editor shows straight away but blurred,
 * getting sharper as the percentage goes up (like an AI picture appearing), with «Preparando tus clips · N %» on it;
 * at 100 % it is sharp and can be used (taps wait until then). Set before the project is first drawn. Not shown for a project prepared already and
 * unchanged since (`orion.prepared`: id → hash of its files / cuts). Gives up after 5 minutes. The percentage moves
 * smoothly (every 100 ms, never back, never 100 % before the end).
 */
import { nativePreview } from './nativePreview';

const GIVE_UP = 300_000;
const KEY = 'orion.prepared';
let runId = 0;

const prepared = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
};

/** Called when a project is opened (`hash`: its files / cuts, see openProject). */
export function prepareOnOpen(projectId: string, hash: number) {
  if (!nativePreview.enabled()) return;
  if (prepared()[projectId] === hash) return;
  const id = ++runId;
  const t0 = performance.now();
  const mark = () => {
    const all = prepared();
    all[projectId] = hash;
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-100))));
  };
  let target = 0.02;
  let shown = 0;
  let label = 'Preparando tus clips';
  const app = document.getElementById('root');
  const cover = document.createElement('div');
  cover.className = 'prep-cover';
  cover.innerHTML =
    '<div class="prep-label"><div class="prep-row"><span></span><b translate="no"></b></div><i><em></em></i></div>';
  const txt = cover.querySelector('span')!, pct = cover.querySelector('b')!, bar = cover.querySelector('em')!;
  document.body.appendChild(cover);
  // drawn every frame, easing towards `shown`, so the blur never moves in steps
  let vis = 0, raf = 0;
  const draw = () => {
    vis = shown >= 1 && vis > 0.995 ? 1 : vis + (shown - vis) * 0.12;
    const soft = Math.pow(1 - vis, 1.4); // sharpens gently, the last bit of focus lands softly
    if (app) app.style.filter = vis >= 1 ? '' : `blur(${(16 * soft).toFixed(2)}px) saturate(${(0.45 + 0.55 * vis).toFixed(3)}) brightness(${(0.62 + 0.38 * vis).toFixed(3)})`;
    cover.style.setProperty('--prep', vis.toFixed(3));
    txt.textContent = label;
    pct.textContent = `${Math.floor(vis * 100)} %`;
    bar.style.transform = `scaleX(${vis.toFixed(3)})`;
    raf = requestAnimationFrame(draw);
  };
  draw();
  // smooth: eases towards the known progress; while a step has no progress of its own it creeps on slowly
  const tick = setInterval(() => {
    const cap = target >= 1 ? 1 : Math.min(0.97, target + 0.25);
    shown = target >= 1 ? Math.min(1, shown + 0.06) : Math.max(shown, Math.min(cap, shown + Math.max((target - shown) * 0.15, (cap - shown) * 0.015)));
  }, 100);
  void (async () => {
    try {
      await new Promise((r) => setTimeout(r, 0)); // (the project goes into the editor first)
      const ok = await nativePreview.ensure();
      if (id !== runId) return;
      if (!ok) return mark(); // (the web preview plays it: nothing to prepare next time)
      const nx = await import('./nativeExport');
      // load 10 %, copies 60 %, sound 30 %
      for (;;) {
        if (id !== runId || performance.now() - t0 > GIVE_UP) return;
        const c = await nx.nativePlugin!.copiesStatus().catch(() => ({ total: 0, done: 0, busy: false }));
        const sound = nativePreview.soundDone;
        if (!c.busy && sound) break;
        target = Math.max(target, 0.1 + 0.6 * (c.busy && c.total > 0 ? c.done / c.total : 1) + (sound ? 0.3 : 0));
        label = c.busy ? 'Preparando tus clips' : 'Mezclando el sonido';
        await new Promise((r) => setTimeout(r, 250));
      }
      mark();
      // (the number runs up to 100 % as the picture gets sharp)
      target = 1;
      label = 'Listo';
      while (vis < 1 && id === runId) await new Promise((r) => setTimeout(r, 50));
      cover.classList.add('done'); // the card fades out over the now sharp editor
      await new Promise((r) => setTimeout(r, 260));
    } finally {
      clearInterval(tick);
      cancelAnimationFrame(raf);
      if (app) app.style.filter = '';
      cover.remove();
    }
  })();
}

/** Another project / leaving the editor: sharp again at once. */
export function cancelPrepare() {
  runId++;
}
