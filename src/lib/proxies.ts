/**
 * Proxies (opt-in, «Proxies» switch of the project; off by default since 9 Dec 2026: making them was slow on phones): a light copy of each HEAVY video (4K,
 * high frame rate / bitrate, or long) at 540p on phones / 720p on computers, H.264 at a low bitrate,
 * easy to decode) made in the background, used ONLY by the preview (<video> elements). Export, thumbnails, AI
 * tools… keep reading the original file, so the final video has full quality.
 * Files live in OPFS as `orion-px-<mediaId>.mp4` (a different prefix from the 0.1.3 proxies that
 * `removeOldProxies` deletes). One job at a time, shown in the busy card with progress + cancel, optional (an export
 * never waits for it). A video can opt out with `MediaItem.noProxy`.
 */
import { Conversion, Mp4OutputFormat, Output, StreamTarget, type StreamTargetChunk } from 'mediabunny';
import { create } from 'zustand';
import { useEditor } from '../store/editor';
import type { MediaItem } from '../types';
import { beginTask, endTask, updateTask } from './busy';
import { openInput } from './media';

const PREFIX = 'orion-px-';
const PHONE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const MAX_H = PHONE ? 540 : 720;
/** OPFS budget for proxies: past it the oldest files go first. */
const LIMIT = 5 * 1024 ** 3;

/** mediaId → object URL of its finished proxy. */
export const useProxies = create<{ urls: Record<string, string>; files: Record<string, File> }>(() => ({ urls: {}, files: {} }));

const root = () => navigator.storage?.getDirectory?.();

/** Proxies are on unless the project switched them off (default ON since Dec 2026: 4K/5K preview stays fluid). */
/** Never on phones / narrow windows (maintainer's rule, Dec 2026): the phone decodes the original with the scrub decoder. */
const COMPACT = () => typeof matchMedia === 'function' && matchMedia('(max-width: 820px), (pointer: coarse)').matches;
export const proxiesOn = () => !COMPACT() && useEditor.getState().settings.proxies !== false;

/** Worth a proxy: a video bigger than the proxy size AND heavy to decode: > 1080p (4K), long (> 5 min) or a high
 * bitrate (> 12 Mbit/s ≈ 1080p60). An ordinary 1080p30 clip plays fine everywhere and doesn't get one. */
export function needsProxy(m: MediaItem) {
  if (m.kind !== 'video' || m.missing || m.generated) return false;
  const side = Math.min(m.width, m.height);
  if (side <= MAX_H) return false;
  const mbps = m.duration > 0 ? ((m.size ?? m.file?.size ?? 0) * 8) / m.duration / 1e6 : 0;
  return side > 1080 || m.duration > 300 || mbps > 12;
}

/** The source the preview plays for this media: its proxy when the project uses them, else the original. */
export function previewUrl(m: MediaItem): string {
  if (!proxiesOn() || m.noProxy) return m.url;
  return useProxies.getState().urls[m.id] ?? m.url;
}

/** The file the scrubber decodes: the proxy when in use (much faster to decode than 4K), else the original. */
export function previewFile(m: MediaItem): File {
  if (!proxiesOn() || m.noProxy) return m.file;
  return useProxies.getState().files[m.id] ?? m.file;
}

async function existing(id: string): Promise<File | null> {
  try {
    const dir = await root();
    const h = await dir?.getFileHandle(PREFIX + id + '.mp4');
    const f = await h?.getFile();
    return f && f.size > 0 ? f : null;
  } catch {
    return null;
  }
}

let running: { id: string; cancel: () => void } | null = null;
const failed = new Set<string>();

async function make(m: MediaItem): Promise<void> {
  const dir = await root();
  if (!dir) throw new Error('Este navegador no permite guardar proxies');
  const name = PREFIX + m.id + '.mp4';
  const tmp = name + '.part';
  const handle = await dir.getFileHandle(tmp, { create: true });
  const writable = await (handle as unknown as { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable();
  const scale = MAX_H / Math.min(m.width, m.height);
  const even = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);
  const output = new Output({
    format: new Mp4OutputFormat(),
    target: new StreamTarget(writable as unknown as WritableStream<StreamTargetChunk>, { chunked: true }),
  });
  const conversion = await Conversion.init({
    input: openInput(m.file),
    output,
    video: { width: even(m.width), height: even(m.height), fit: 'fill', codec: 'avc', bitrate: PHONE ? 1_500_000 : 2_500_000, forceTranscode: true },
    audio: { codec: 'aac', bitrate: 128_000 },
  });
  if (!conversion.isValid) {
    await writable.abort().catch(() => {});
    throw new Error('Este vídeo no se puede convertir en este dispositivo');
  }
  const task = 'proxy-' + m.id;
  let cancelled = false;
  running = {
    id: m.id,
    cancel: () => {
      cancelled = true;
      void conversion.cancel();
    },
  };
  beginTask(task, `Proxy de «${m.name}»…`, running.cancel, true);
  conversion.onProgress = (p) => updateTask(task, { progress: p, label: `Proxy de «${m.name}»` });
  try {
    await conversion.execute();
    // rename .part → final (OPFS has no rename everywhere: copy through a File)
    const done = await handle.getFile();
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await (fh as unknown as { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable();
    await w.write(done);
    await w.close();
    await dir.removeEntry(tmp).catch(() => {});
    const f = await fh.getFile();
    useProxies.setState((s) => ({ urls: { ...s.urls, [m.id]: URL.createObjectURL(f) }, files: { ...s.files, [m.id]: f } }));
    await trim(dir);
  } catch (e) {
    await dir.removeEntry(tmp).catch(() => {});
    if (!cancelled) throw e;
  } finally {
    endTask(task);
    running = null;
  }
}

/** Keeps the proxy files under LIMIT: deletes the oldest first, never one this project is using. */
async function trim(dir: FileSystemDirectoryHandle) {
  const inUse = new Set(Object.keys(useProxies.getState().urls).map((id) => PREFIX + id + '.mp4'));
  const all: { name: string; size: number; at: number }[] = [];
  for await (const [name, h] of (dir as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries())
    if (name.startsWith(PREFIX) && h.kind === 'file') {
      const f = await (h as FileSystemFileHandle).getFile();
      all.push({ name, size: f.size, at: f.lastModified });
    }
  let total = all.reduce((n, f) => n + f.size, 0);
  for (const f of all.sort((a, b) => a.at - b.at)) {
    if (total <= LIMIT) break;
    if (inUse.has(f.name)) continue;
    await dir.removeEntry(f.name).catch(() => {});
    total -= f.size;
  }
}

let pumping = false;
let stopped = false;

/** Finds the proxies already made and makes the missing ones, one by one, while the project has proxies on. */
async function syncProxies() {
  if (pumping) return;
  pumping = true;
  stopped = false;
  try {
    for (;;) {
      const st = useEditor.getState();
      if (!proxiesOn() || stopped) break;
      const urls = useProxies.getState().urls;
      const todo = st.media.filter((m) => needsProxy(m) && !m.noProxy && !urls[m.id] && !failed.has(m.id));
      if (!todo.length) break;
      const m = todo[0];
      const f = await existing(m.id);
      if (f) {
        useProxies.setState((s) => ({ urls: { ...s.urls, [m.id]: URL.createObjectURL(f) }, files: { ...s.files, [m.id]: f } }));
        continue;
      }
      try {
        await make(m);
        if (!useProxies.getState().urls[m.id]) failed.add(m.id); // cancelled: don't start it again by itself
      } catch (e) {
        failed.add(m.id);
        useEditor.getState().setStatus(`No se pudo crear el proxy de «${m.name}»: ${e instanceof Error ? e.message : e}`);
      }
    }
  } finally {
    pumping = false;
  }
}

/** Switches proxies for the whole project. Turning them off cancels the job in progress (made ones are kept). */
export function setProjectProxies(on: boolean) {
  const st = useEditor.getState();
  st.setSettings({ proxies: on });
  failed.clear();
  if (on) void syncProxies();
  else {
    stopped = true;
    running?.cancel();
  }
}

/** One video in / out of proxies (media bin menu). */
export function setMediaProxy(id: string, use: boolean) {
  useEditor.getState().updateMedia(id, { noProxy: use ? undefined : true });
  failed.delete(id);
  if (!use && running?.id === id) running.cancel();
  if (use) void syncProxies();
}

/** Deletes every proxy file (Configuración → Espacio). */
export async function deleteProxies() {
  running?.cancel();
  const dir = await root();
  if (!dir) return;
  const names: string[] = [];
  for await (const n of (dir as unknown as { keys: () => AsyncIterable<string> }).keys()) if (n.startsWith(PREFIX)) names.push(n);
  for (const n of names) await dir.removeEntry(n).catch(() => {});
  for (const u of Object.values(useProxies.getState().urls)) URL.revokeObjectURL(u);
  useProxies.setState({ urls: {}, files: {} });
}

/** Total size of the proxy files, for Configuración → Espacio. */
export async function proxiesSize(): Promise<number> {
  const dir = await root();
  if (!dir) return 0;
  let n = 0;
  for await (const [name, h] of (dir as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries())
    if (name.startsWith(PREFIX) && h.kind === 'file') n += (await (h as FileSystemFileHandle).getFile()).size;
  return n;
}

// new media / a project opened with proxies on → keep them in sync
let lastMedia: unknown = null;
let lastOn: boolean | undefined;
useEditor.subscribe((s) => {
  if (s.media === lastMedia && s.settings.proxies === lastOn) return;
  lastMedia = s.media;
  lastOn = s.settings.proxies;
  if (proxiesOn()) setTimeout(() => void syncProxies(), 1500);
});
