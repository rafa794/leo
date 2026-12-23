/**
 * «Preparando tus clips» (Android, his choice 18 Dec): when a project opens and the native preview still has work to
 * do (load, light all-key-frame copies of the videos, the sound mix), the editor shows straight away but blurred,
 * getting sharper as the percentage goes up (like an AI picture appearing), with «Preparando tus clips · N %» on it;
 * at 100 % it is sharp and can be used (taps wait until then). Set before the project is first drawn. A project
 * prepared already and unchanged since (`orion.prepared`: id → hash of its files / cuts) is still checked (its sound
 * may need mixing again: 3–10 s, 18 Dec), but the cover shows only if it is not ready after QUIET ms. Ready = the
 * light copies made and the first part of the sound mixed (the rest goes on in the background); **never more than
 * 8 s** (his rule, 18 Dec): after that the editor is usable whatever is left. The percentage moves smoothly (every
 * 100 ms, never back, never 100 % before the end).
 */
import { nativePreview } from './nativePreview';
import { useEditor } from '../store/editor';

const GIVE_UP = 6_500; // (+ well under 1 s for the picture to get sharp: ≤ 8 s in all)
const QUIET = 400;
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
  const quiet = prepared()[projectId] === hash;
  const id = ++runId;
  const t0 = performance.now();
  const mark = () => {
    const all = prepared();
    all[projectId] = hash;
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-100))));
  };
  // loader 1 for every project (components/loaders/quickCover.ts, his choice 23 Dec: the ring pill, no long bar)
  void prepare(id, quiet, t0, mark, useEditor.getState().settings.mode === 'photo');
}

/** The wait, shown by loader 1: «Preparando foto» / «Preparando tus clips» (then «Mezclando el sonido»). */
async function prepare(id: number, quiet: boolean, t0: number, mark: () => void, photo: boolean) {
  const { quickCover } = await import('../components/loaders/quickCover');
  if (id !== runId) return;
  const qc = quickCover(photo ? 'Preparando foto' : 'Preparando tus clips', { quiet: quiet ? QUIET : 0 });
  try {
    await new Promise((r) => setTimeout(r, 0)); // (the project goes into the editor first)
    const ok = await nativePreview.ensure();
    if (id !== runId) return qc.cancel();
    if (!ok) {
      mark();
      return void qc.done();
    }
    qc.set(0.1);
    const nx = await import('./nativeExport');
    for (;;) {
      if (id !== runId) return qc.cancel();
      if (performance.now() - t0 > GIVE_UP) break;
      const c = await nx.nativePlugin!.copiesStatus().catch(() => ({ total: 0, done: 0, busy: false }));
      const sound = nativePreview.soundStarted || nativePreview.soundDone;
      if (!c.busy && sound) break;
      qc.set(0.1 + 0.6 * (c.busy && c.total > 0 ? c.done / c.total : 1) + (sound ? 0.3 : 0), photo ? undefined : c.busy ? 'Preparando tus clips' : 'Mezclando el sonido');
      await new Promise((r) => setTimeout(r, 250));
    }
    if (nativePreview.soundStarted || nativePreview.soundDone) mark();
    await qc.done();
  } catch {
    qc.cancel();
  }
}

/** Another project / leaving the editor: sharp again at once. */
export function cancelPrepare() {
  runId++;
}
