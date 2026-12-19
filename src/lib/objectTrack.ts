/**
 * «Quitar fondo», Animal u objeto: follows what was tapped through the clip, once, in the background (card with
 * progress + cancel), and gives its masks to lib/objectMask.ts. First every 2nd picture, forwards and backwards from the
 * tap: usable at once; then the ones in between, each looking at both its neighbours (97 % like following every picture;
 * averaging masks 83 %).
 * Android: one native job (ObjectTrack.java, ncnn on the GPU). Computers: ai/object.worker.ts (WebGPU 72 ms a picture on
 * an M2 Pro, processor ~370 ms with 4 threads). Not on the website (without a GPU it's too slow).
 */
import { CanvasSink, EncodedPacketSink } from 'mediabunny';
import type { ObjectReply, ObjectRequest } from '../ai/object.worker';
import { useEditor } from '../store/editor';
import type { Clip, MediaClip, MediaItem } from '../types';
import { syncTasks } from './busy';
import { noteEngine } from './engineLog';
import { whenFree } from './foreground';
import { openInput } from './media';
import { nativeObject } from './nativeAi';
import { dropPreviewMask, packMasks, putMasks } from './objectMask';

const L2 = 128 * 128;
/** the published website: this mode is only in the computer and Android versions */
export const objectModeHere = !(location.protocol === 'https:' && location.hostname !== 'localhost');

interface Job {
  key: string;
  progress: number;
  label: string;
  ctrl: AbortController;
}
let job: Job | null = null;
const errors = new Map<string, string>();
const listeners = new Set<() => void>();
export const onObjectJobs = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
const emit = () => {
  const j = job;
  syncTasks('object', j?.label ?? '', j ? [{ id: j.key, progress: j.progress, cancel: () => cancelObject(j.key) }] : []);
  listeners.forEach((f) => f());
};
export const objectJob = (key?: string) => (key && job?.key === key ? job : null);
export const objectError = (key?: string) => (key ? errors.get(key) : undefined);

function cancelObject(key: string) {
  if (job?.key !== key) return;
  job.ctrl.abort();
  job = null;
  dropPreviewMask(key);
  emit();
}

/** Every copy of the tapped clip (halves of a cut, inside a compound): new masks → the native preview loads them. */
function bump(key: string, rev: number) {
  const fix = (cs: Clip[]): Clip[] =>
    cs.map((c) => {
      if (c.type === 'text') return c;
      const m = c as MediaClip;
      if (m.compound) return { ...m, compound: { ...m.compound, clips: fix(m.compound.clips) } };
      return m.cutObject?.key === key ? { ...m, cutObject: { ...m.cutObject, rev } } : c;
    });
  useEditor.setState((s) => ({ clips: fix(s.clips) }));
}

/** x, y: the tap, 0…1 of the whole source picture; t: source seconds. */
export async function trackObject(clipId: string, x: number, y: number, t: number, part = false) {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && st.media.find((m) => m.id === clip.mediaId);
  if (!clip || clip.type !== 'video' || !media || media.missing) return;
  if (job) cancelObject(job.key);
  const key = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  st.updateClip(clipId, { removeBg: true, cutObject: { key, media: media.id, x, y, t, rev: 0, part: part || undefined } });
  // a transition shows a little more of the clip than its length
  const prev = st.clips.find((c) => c.trackId === clip.trackId && c.type !== 'text' && Math.abs(c.start + c.duration - clip.start) < 0.01) as MediaClip | undefined;
  const from = Math.max(0, clip.trimStart - ((prev?.transition?.duration ?? 0) / 2) * clip.speed);
  const to = Math.min(media.duration, clip.trimStart + (clip.duration + (clip.transition?.duration ?? 0) / 2) * clip.speed);
  const j: Job = (job = { key, progress: 0, label: 'Siguiendo el objeto', ctrl: new AbortController() });
  let last = Promise.resolve(); // (one after another)
  const on: On = {
    progress: (p) => {
      if (job !== j) return;
      j.progress = p;
      emit();
    },
    masks: (rev, data) => (last = last.then(() => put(rev, data))),
    signal: j.ctrl.signal,
  };
  const put = async (rev: number, data: Uint8Array) => {
    if (rev === 1) j.label = 'Afinando el recorte del objeto';
    if (rev > 0) await whenFree(); // (the native preview loads them: not while it plays)
    if (j.ctrl.signal.aborted) return;
    if (!(await putMasks(key, rev, data))) {
      errors.set(key, 'Ahí no se distingue nada: toca otro punto del animal u objeto');
      return cancelObject(key);
    }
    if (rev > 0) bump(key, rev);
  };
  emit();
  const t0 = performance.now();
  try {
    const o = { key, from, to, t: Math.max(from, Math.min(to, t)), x, y, part };
    const native = nativeObject ? await nativeObject(media, o, on) : null;
    await on.masks(2, native ?? (await onComputer(media, o, on)));
    console.info(`Leo: objeto seguido en ${Math.round(performance.now() - t0)} ms`);
  } catch (e) {
    if (!j.ctrl.signal.aborted) {
      console.warn('[objeto]', e);
      errors.set(key, /descargar|fetch|download|host/i.test(String(e)) ? 'No se pudo descargar la IA (¿sin conexión?)' : 'No se ha podido seguir el objeto');
      dropPreviewMask(key);
    }
  } finally {
    if (job === j) job = null;
    emit();
  }
}

export interface ObjectArgs { key: string; from: number; to: number; t: number; x: number; y: number; part: boolean }
export interface On {
  progress: (p: number) => void;
  masks: (rev: number, data: Uint8Array) => Promise<void>;
  signal: AbortSignal;
}

// ---- computers ----
let worker: Worker | null = null;
let rid = 0;
type Ask = ObjectRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
function ask(q: Ask, onProgress?: (p: number) => void) {
  const w = (worker ??= new Worker(new URL('../ai/object.worker.ts', import.meta.url), { type: 'module' }));
  const id = ++rid;
  return new Promise<{ mask?: Int8Array; gpu?: boolean }>((ok, no) => {
    const end = () => (w.removeEventListener('message', got), w.removeEventListener('error', bad));
    const got = (e: MessageEvent<ObjectReply>) => {
      const r = e.data;
      if (r.id !== id) return;
      if ('progress' in r) return onProgress?.(r.progress);
      end();
      if ('error' in r) no(new Error(r.error));
      else ok(r);
    };
    const bad = (e: ErrorEvent) => (end(), no(new Error(e.message)));
    w.addEventListener('message', got);
    w.addEventListener('error', bad);
    w.postMessage({ ...q, id }, 'rgba' in q ? [q.rgba.buffer as ArrayBuffer] : []);
  });
}

async function onComputer(media: MediaItem, o: ObjectArgs, on: On): Promise<Uint8Array> {
  try {
    const track = await openInput(media.file).getPrimaryVideoTrack();
    if (!track) throw new Error('El archivo no tiene vídeo');
    // the real times of the frames, about 30 a second at most, the tapped one among them (as ObjectTrack.java `times`)
    const packets = new EncodedPacketSink(track);
    const all: number[] = [];
    const start = (await packets.getKeyPacket(o.from)) ?? (await packets.getFirstPacket());
    if (!start) throw new Error('El archivo no tiene vídeo');
    for await (const p of packets.packets(start, undefined, { metadataOnly: true })) {
      if (p.timestamp > o.to + 1) break;
      all.push(p.timestamp);
    }
    all.sort((a, b) => a - b);
    const gaps = all.slice(1).map((v, i) => v - all[i]).sort((a, b) => a - b);
    const dt = Math.max(0.001, gaps[gaps.length >> 1] ?? 1 / 30);
    const at = (s: number) => Math.max(0, all.findLastIndex((v) => v <= s + 0.002));
    const a = at(o.from), b = at(o.to), tap = Math.max(a, Math.min(b, at(o.t)));
    const every = Math.max(1, Math.round(1 / 30 / dt));
    const t: number[] = [];
    for (let i = a + ((tap - a) % every); i <= b; i += every) t.push(all[i]);
    const n = t.length;
    const c = t.indexOf(all[tap]);

    let loading = true;
    const { gpu } = await ask({ open: true, threads: Math.min(8, Math.max(1, (navigator.hardwareConcurrency || 4) - 2)) }, (p) => loading && on.progress(p * 0.1));
    loading = false;
    if (!gpu) noteEngine('ai:object', 'cpu', 'no WebGPU');
    const sink = new CanvasSink(track, { width: 512, height: 512, fit: 'fill', poolSize: 1 });
    const masks: Int8Array[] = [];
    let done = 0;
    const pixels = async function* (idx: number[]) {
      let k = 0;
      for await (const f of sink.canvasesAtTimestamps(idx.map((i) => t[i] + 0.0005))) {
        if (on.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
        if (f) yield [idx[k], (f.canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, 512, 512).data] as const;
        k++;
      }
    };
    const run = async (i: number, q: Ask) => {
      await whenFree();
      if (on.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      masks[i] = (await ask(q)).mask!;
      on.progress(0.1 + (0.9 * ++done) / (n + 1));
    };
    const pack = (rev: number, idx: number[], from = o.from, to = o.to) => {
      const m = new Int8Array(idx.length * L2);
      idx.forEach((i, k) => m.set(masks[i], k * L2));
      return packMasks({ rev, dt, from, to, t: Float64Array.from(idx, (i) => t[i]), m });
    };
    const every2nd = (dir: 1 | -1) => {
      const end = dir > 0 ? n - 1 : 0;
      const l: number[] = [];
      for (let i = c; dir > 0 ? i <= end : i >= end; i += 2 * dir) l.push(i);
      if (l[l.length - 1] !== end) l.push(end);
      return l;
    };
    const have = () => t.map((_, i) => i).filter((i) => masks[i]);
    for await (const [i, rgba] of pixels(every2nd(1))) {
      await run(i, { rgba, at: i, point: i === c ? [o.x, o.y] : null, part: o.part });
      if (i === c) await on.masks(0, await pack(0, [c], t[c], t[c]));
    }
    const bw = every2nd(-1).slice(1);
    if (bw.length) await ask({ rewind: true });
    for (let k = 0; k < bw.length; k += 20) {
      const part: (readonly [number, Uint8ClampedArray])[] = [];
      for await (const p of pixels(bw.slice(k, k + 20).reverse())) part.push(p);
      for (const [i, rgba] of part.reverse()) await run(i, { rgba, at: i, point: null });
    }
    const first = have();
    const rest = t.map((_, i) => i).filter((i) => !masks[i] || (i === c && n > 1)); // (the tapped one was seen alone: again)
    if (rest.length) {
      await on.masks(1, await pack(1, first));
      for await (const [i, rgba] of pixels(rest)) {
        const a = first.findLast((k) => k < i) ?? first.find((k) => k > i)!;
        await run(i, { rgba, a, b: first.find((k) => k > i) ?? a });
      }
    }
    return await pack(2, have());
  } finally {
    worker?.terminate(); // (gives the model's memory back)
    worker = null;
  }
}

