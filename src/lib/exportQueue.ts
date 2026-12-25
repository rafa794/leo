import { exportDoneChime } from './chime';
import { create } from 'zustand';
import { countExport } from './support';
import { cleanupExportFiles, exportImage, exportVideo, removeExportFile, type ExportJob, type ExportOptions } from './exporter';
import { saveFile } from './platform';
import { pauseForExport } from './scrubCache';
import { releaseScrub } from './scrub';
import { player } from './player';
import { blockingTasks, busyLabels, useBusy, whenIdle } from './busy';

/**
 * Exports run in the background, one after another, while you keep editing.
 * Each export uses a snapshot of the project taken when you pressed "Exportar",
 * so later edits don't change a video that is already being made.
 */

interface ExportTask {
  id: number;
  name: string; // file name without extension
  opts: ExportOptions;
  job: ExportJob;
  state: 'queued' | 'running' | 'saving' | 'done' | 'error' | 'cancelled';
  progress: number;
  label: string;
  startedAt?: number;
  result?: { url: string; size: number; where: string; uri?: string; secs: number; file?: string };
  error?: string;
  /**
   * Started while something was still running in the background (erasing objects…): the export waits, and the
   * project is read again when it starts, so the video includes that result.
   */
  build?: () => ExportJob;
  /** show the one-time coffee reminder under this export */
  nudge?: boolean;
  ctrl: AbortController;
  /** a photo (photo editor): the picture at this moment, in this format */
  photo?: { time: number; format: 'jpeg' | 'png' };
}

export const useExports = create<{ tasks: ExportTask[] }>(() => ({ tasks: [] }));

let nextId = 1;
const patch = (id: number, p: Partial<ExportTask>) =>
  useExports.setState((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...p } : t)) }));

export function enqueueExport(job: ExportJob, opts: ExportOptions, name: string, build?: () => ExportJob, photo?: ExportTask['photo']) {
  const task: ExportTask = { id: nextId++, name: name || 'video', opts, job, build, photo, state: 'queued', progress: 0, label: 'En cola…', ctrl: new AbortController() };
  useExports.setState((s) => ({ tasks: [...s.tasks, task] }));
  void runNext();
  return task.id;
}

export function cancelExport(id: number) {
  const t = useExports.getState().tasks.find((x) => x.id === id);
  if (!t) return;
  t.ctrl.abort();
  if (t.state === 'queued') patch(id, { state: 'cancelled', label: 'Cancelada' });
}

export function dismissExport(id: number) {
  const t = useExports.getState().tasks.find((x) => x.id === id);
  if (t?.result) {
    const r = t.result;
    setTimeout(() => {
      URL.revokeObjectURL(r.url);
      if (r.file) void removeExportFile(r.file);
    }, 60_000);
  }
  useExports.setState((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) }));
}

// export files left from earlier sessions (already saved for you) are cleaned up
void cleanupExportFiles();

let busy = false;
let waitingIdle = false;
async function runNext() {
  if (busy) return;
  const task = useExports.getState().tasks.find((t) => t.state === 'queued');
  if (!task) return;
  // something is still running in the background: wait for it, then read the project again
  if (blockingTasks().length) {
    patch(task.id, { label: `En espera: ${busyLabels()}. Exportaremos cuando termine.` });
    if (!waitingIdle) {
      waitingIdle = true;
      const off = useBusy.subscribe(() => {
        const t = useExports.getState().tasks.find((x) => x.state === 'queued');
        if (t && blockingTasks().length) patch(t.id, { label: `En espera: ${busyLabels()}. Exportaremos cuando termine.` });
      });
      void whenIdle().then(() => {
        off();
        waitingIdle = false;
        void runNext();
      });
    }
    return;
  }
  if (task.build) {
    try {
      task.job = task.build();
    } catch {
      /* the clip it was for is gone: keep the snapshot */
    }
  }
  busy = true;
  // free the editor's memory first: on a phone the OS killed the WebView right after «Exportar» (low memory)
  player.pause();
  releaseScrub();
  pauseForExport(true);
  const t0 = performance.now();
  patch(task.id, { state: 'running', startedAt: Date.now(), label: 'Preparando…' });
  if (task.photo) return void runPhoto(task, t0);
  try {
    let lastUi = 0;
    console.info(`[LeoNative] export task starts ${Math.round(performance.now() - t0)} ms after run`);
    const out = await exportVideo(
      task.job,
      { ...task.opts, saveName: `${task.name}.mp4` },
      (p, label) => {
        const now = performance.now();
        if (now - lastUi < 200 && p < 1) return; // don't re-render the panel on every frame
        lastUi = now;
        const elapsed = (now - t0) / 1000;
        const eta = p > 0.02 ? (elapsed / p) * (1 - p) : 0;
        patch(task.id, { progress: p, label: eta ? `${label} · quedan ~${fmt(eta)}` : label });
      },
      task.ctrl.signal,
    );
    let result: ExportTask['result'];
    if ('saved' in out) {
      // the native engine already wrote it to DCIM/Leo
      result = { url: '', size: out.saved.size, where: out.saved.where, uri: out.saved.uri, secs: (performance.now() - t0) / 1000 };
    } else {
      patch(task.id, { state: 'saving', progress: 1, label: 'Guardando…' });
      const saved = await saveFile(out, `${task.name}.mp4`);
      result = { url: URL.createObjectURL(out), size: out.size, where: saved.where, uri: saved.uri, secs: (performance.now() - t0) / 1000, file: out instanceof File ? out.name : undefined };
    }
    console.info(`[LeoNative] export done in ${Math.round(performance.now() - t0)} ms total`);
    exportDoneChime();
    patch(task.id, { state: 'done', label: 'Listo', nudge: countExport(), result });
  } catch (e) {
    if ((e as Error).name === 'AbortError' || task.ctrl.signal.aborted) patch(task.id, { state: 'cancelled', label: 'Cancelada' });
    else patch(task.id, { state: 'error', error: e instanceof Error ? e.message : String(e), label: 'Error' });
  } finally {
    busy = false;
    pauseForExport(false);
    void runNext();
  }
}

function fmt(s: number) {
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return m ? `${m} min ${r.toString().padStart(2, '0')} s` : `${r} s`;
}

/**
 * A photo on the same queue and screen as a video (Rafa 25 Dec 2026). Measured on the S22 for 28 MP: sources + draw
 * ~0.3 s, JPEG encode ~1.5 s (the browser's libjpeg-turbo, which a native encode wouldn't beat: it is the same
 * library, and the pixels would have to cross to Java), save ~0.3 s. The encode has no progress of its own: the bar
 * moves on an estimate of it and waits at 90 % if it takes longer.
 */
async function runPhoto(task: ExportTask, t0: number) {
  const { width, height } = task.opts;
  const ext = task.photo!.format === 'png' ? 'png' : 'jpg';
  let tick = 0;
  try {
    const blob = await exportImage(task.job, {
      width,
      height,
      time: task.photo!.time,
      format: task.photo!.format,
      onStage: (st) => {
        if (st === 'draw') return patch(task.id, { progress: 0.1, label: 'Renderizando' });
        const est = width * height * (task.photo!.format === 'png' ? 1.6e-4 : 5.5e-5); // ms (S22)
        const e0 = performance.now();
        tick = window.setInterval(() => patch(task.id, { progress: 0.15 + 0.75 * Math.min(1, (performance.now() - e0) / est) }), 100);
      },
    });
    clearInterval(tick);
    if (task.ctrl.signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    patch(task.id, { state: 'saving', progress: 1, label: 'Guardando…' });
    const saved = await saveFile(blob, `${task.name}.${ext}`);
    exportDoneChime();
    patch(task.id, { state: 'done', label: 'Listo', nudge: countExport(), result: { url: URL.createObjectURL(blob), size: blob.size, where: saved.where, uri: saved.uri, secs: (performance.now() - t0) / 1000 } });
  } catch (e) {
    clearInterval(tick);
    if ((e as Error).name === 'AbortError' || task.ctrl.signal.aborted) patch(task.id, { state: 'cancelled', label: 'Cancelada' });
    else patch(task.id, { state: 'error', error: e instanceof Error ? e.message : String(e), label: 'Error' });
  } finally {
    busy = false;
    pauseForExport(false);
    void runNext();
  }
}
