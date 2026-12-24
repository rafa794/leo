import { picturesNow, picturesSettled } from './draftPicture';
import { getRootTimeline, useEditor } from '../store/editor';
import { saveFile } from './platform';
import { sourceUris } from './media';
import type { Clip, MediaItem, ProjectSettings, Track } from '../types';
import { getLang, t } from '../i18n';

/**
 * Projects ("proyectos"): saved automatically in the browser's own database (IndexedDB),
 * so you can close Leo and continue later.
 *
 * - The timeline, settings, thumbnails and waveforms are always saved.
 * - Small files (music, effects, stickers, photos, short clips) are saved inside the project.
 * - Big camera videos are NOT copied (they can be many GB): the project remembers their name and
 *   size, and when you open it again you pick the folder once ("Vincular carpeta") to find them.
 */

const STORE_LIMIT = 300 * 1024 * 1024; // files up to 300 MB are saved inside the project

interface MediaRecord {
  id: string;
  name: string;
  kind: MediaItem['kind'];
  mime: string;
  size: number;
  lastModified: number;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbnails: string[];
  waveform?: number[];
  origin?: string;
  credit?: string;
  generated?: boolean;
  /** Android gallery id of the file (see MediaItem.sourceUri) */
  sourceUri?: string;
  noProxy?: boolean;
  /** a sticker drawn by code: what to redraw it with (MediaItem.design) — was lost on reload before 0.1.11 */
  design?: MediaItem['design'];
  /** «Avatar que habla» (MediaItem.avatar): look + mouth track */
  avatar?: MediaItem['avatar'];
  /** animated WebP / GIF sticker (MediaItem.animated) */
  animated?: boolean;
  stored: boolean;
}

interface ProjectDoc {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  version: 1;
  settings: ProjectSettings;
  tracks: Track[];
  clips: Clip[];
  media: MediaRecord[];
  zoom?: number;
  time?: number;
  cover?: string;
  /** the cover is the 640 px one (bigCover), not a filmstrip thumbnail */
  coverHi?: boolean;
  extra?: Record<string, unknown>;
}

export type ProjectSummary = Pick<ProjectDoc, 'id' | 'name' | 'createdAt' | 'updatedAt' | 'cover'> & { clips: number; missing?: number; photo?: boolean };

/* ---------------- IndexedDB ---------------- */

const DB = 'orion';
let dbp: Promise<IDBDatabase> | null = null;
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
      if (!d.objectStoreNames.contains('handles')) d.createObjectStore('handles');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
function req<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const r = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(r.result as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}
const idbGet = <T>(store: string, key: IDBValidKey) => req<T | undefined>(store, 'readonly', (s) => s.get(key));
const idbPut = (store: string, value: unknown, key?: IDBValidKey) => req<IDBValidKey>(store, 'readwrite', (s) => s.put(value, key));
const idbDel = (store: string, key: IDBValidKey | IDBKeyRange) => req<undefined>(store, 'readwrite', (s) => s.delete(key));
const idbKeys = (store: string, range?: IDBKeyRange) => req<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys(range));
const idbAll = <T>(store: string) => req<T[]>(store, 'readonly', (s) => s.getAll());

/* ---------------- current project ---------------- */

const CURRENT_KEY = 'orion.project.current';
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

type Status = { state: 'idle' | 'saving' | 'saved' | 'error'; at?: number; error?: string };
let status: Status = { state: 'idle' };
let current: { id: string; name: string; createdAt: number } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
export const onProjectChange = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const projectStatus = () => status;
export const currentProject = () => current;

const storedBlobs = new Set<string>(); // "projectId:mediaId" already written this session

function lastProjectId(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}
function rememberCurrent(id: string | null) {
  try {
    if (id) localStorage.setItem(CURRENT_KEY, id);
    else localStorage.removeItem(CURRENT_KEY);
  } catch {
    /* ignore */
  }
}

const isMissing = (m: MediaItem) => !!m.missing;

function toRecord(m: MediaItem, stored: boolean): MediaRecord {
  return {
    id: m.id,
    name: m.name,
    kind: m.kind,
    mime: m.file.type,
    size: isMissing(m) ? (m.size ?? 0) : m.file.size,
    lastModified: m.file.lastModified,
    duration: m.duration,
    width: m.width,
    height: m.height,
    hasAudio: m.hasAudio,
    thumbnails: m.thumbnails,
    waveform: m.waveform,
    origin: m.origin,
    credit: m.credit,
    generated: m.generated,
    sourceUri: m.sourceUri,
    noProxy: m.noProxy,
    design: m.design,
    animated: m.animated,
    avatar: m.avatar,
    stored,
  };
}

// named in the language picked in the app (it's the user's text afterwards, so it isn't translated again)
const defaultName = () =>
  `${t('Proyecto')} ${new Date().toLocaleDateString(getLang(), { day: 'numeric', month: 'short' })} ${new Date().toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' })}`;

/** Saves the editor state as the current project (creating it if needed). */
export async function saveNow(auto = false): Promise<void> {
  await (auto ? picturesSettled() : picturesNow()); // (a picture only there as its small copy is never stored)
  const s = useEditor.getState();
  if (!current) {
    if (!s.clips.length && !s.media.length) return; // nothing to save yet
    // the app was updated while open: keep saving into the project that was open
    const last = lastProjectId();
    const prev = last ? await idbGet<ProjectDoc>('projects', last).catch(() => undefined) : undefined;
    if (prev && !current) current = { id: prev.id, name: prev.name, createdAt: prev.createdAt };
  }
  if (!current) {
    current = { id: uid(), name: defaultName(), createdAt: Date.now() };
    rememberCurrent(current.id);
  }
  const proj = current;
  status = { state: 'saving' };
  emit();
  try {
    const media: MediaRecord[] = [];
    for (const m of s.media) {
      const key = `${proj.id}:${m.id}`;
      let stored = storedBlobs.has(key);
      // files Leo made itself (reversed clips, frozen frames) can't be found again on disk: always keep them
      if (!stored && !isMissing(m) && (m.file.size <= STORE_LIMIT || m.generated)) {
        // only write a file once
        const exists = (await idbKeys('blobs', IDBKeyRange.only(key))).length > 0;
        if (!exists) await idbPut('blobs', m.file, key);
        storedBlobs.add(key);
        stored = true;
      } else if (!stored && isMissing(m)) {
        stored = (await idbKeys('blobs', IDBKeyRange.only(key))).length > 0;
      }
      media.push(toRecord(m, stored));
    }
    const prev = await idbGet<ProjectDoc>('projects', proj.id);
    // always the whole project, even while editing inside a clip combinado
    const root = getRootTimeline();
    // the cover: the first picture ON the main track (not just any imported file: one removed from the timeline, or
    // from a whole other import, gave the project a cover that isn't in it)
    const firstMain = root.clips
      .filter((c) => c.trackId === 'main' && 'mediaId' in c)
      .sort((a, b) => a.start - b.start)
      .map((c) => s.media.find((m) => m.id === (c as { mediaId: string }).mediaId))
      .find((m) => m && m.kind !== 'audio' && m.thumbnails.length);
    const usedIds = new Set(root.clips.map((c) => ('mediaId' in c ? (c as { mediaId: string }).mediaId : '')));
    const firstVisual = firstMain ?? s.media.find((m) => usedIds.has(m.id) && m.kind !== 'audio' && m.thumbnails.length);
    const hi = firstVisual ? await bigCover(firstVisual) : undefined;
    const doc: ProjectDoc = {
      coverHi: !!hi,
      id: proj.id,
      name: proj.name,
      createdAt: proj.createdAt,
      updatedAt: Date.now(),
      version: 1,
      settings: s.settings,
      tracks: root.tracks,
      clips: root.clips,
      media,
      zoom: s.zoom,
      time: s.compoundStack.length ? s.compoundStack[0].time : s.time,
      cover: s.settings.coverImage ?? hi ?? firstVisual?.thumbnails[Math.floor(firstVisual.thumbnails.length / 3)] ?? prev?.cover,
      extra: { ...(prev?.extra ?? {}), ...collectExtra() },
    };
    await idbPut('projects', doc);
    status = { state: 'saved', at: Date.now() };
  } catch (e) {
    console.error('Leo: no se pudo guardar el proyecto', e);
    status = { state: 'error', error: e instanceof Error ? e.message : String(e) };
  }
  emit();
}

/** Extra data other modules want saved with the project (e.g. imported LUTs). */
const extraProviders = new Map<string, { get: () => unknown; set: (v: unknown) => void }>();
export function registerProjectExtra(key: string, get: () => unknown, set: (v: unknown) => void) {
  extraProviders.set(key, { get, set });
}
function collectExtra() {
  const out: Record<string, unknown> = {};
  extraProviders.forEach((p, k) => (out[k] = p.get()));
  return out;
}

/* ---------------- autosave ---------------- */

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let suspend = false;

export const hasPendingSave = () => !!timer || status.state === 'saving';
export function flushSave() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
    void saveNow();
  }
}

export function startAutosave() {
  // the Mac app calls this before closing the window
  (window as unknown as { __orionFlush?: () => Promise<void> }).__orionFlush = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    await saveNow();
  };
  if (started) return;
  started = true;
  useEditor.subscribe((s, p) => {
    if (suspend) return;
    if (s.clips === p.clips && s.tracks === p.tracks && s.media === p.media && s.settings === p.settings) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void saveNow(true), 800);
  });
  // also save when leaving / hiding the app
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      void saveNow();
    }
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}

/* ---------------- projects list ---------------- */

export async function listProjects(): Promise<ProjectSummary[]> {
  const all = await idbAll<ProjectDoc>('projects');
  void upgradeCovers(all);
  return all
    .filter((p) => !p.settings.coverFor) // a video's «Portada» lives inside that video, not in the list
    .map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: p.updatedAt, cover: p.cover, clips: p.clips.length, missing: p.media.filter((m) => !m.stored).length, photo: p.settings.mode === 'photo' }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Changes the settings of a saved project without opening it (e.g. a video getting its «Portada»). */
export async function patchProjectSettings(id: string, patch: Partial<ProjectDoc['settings']>, cover?: string) {
  const p = await idbGet<ProjectDoc>('projects', id);
  if (!p) return false;
  p.settings = { ...p.settings, ...patch };
  if (cover) p.cover = cover;
  p.updatedAt = Date.now();
  await idbPut('projects', p);
  emit();
  return true;
}

/** The full-size «Portada» picture of a video project (kept next to its files). */
/**
 * The project grid's cover (home → Fotos / Vídeos): a 640 px picture of the photo, made once per file. The filmstrip
 * thumbnails (120–150 px tall) looked blurry in a grid cell (Rafa, 23 Dec 2026). Videos keep a filmstrip frame.
 */
const covers = new Map<string, Promise<string | undefined>>();
async function makeCover(blob: Blob, mw: number, mh: number): Promise<string | undefined> {
  try {
    const k = Math.min(1, 640 / Math.max(mw || 640, mh || 640));
    const w = Math.max(1, Math.round((mw || 640) * k)), h = Math.max(1, Math.round((mh || 640) * k));
    const probe = await createImageBitmap(blob, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }); // decoded small, off the page
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(probe, 0, 0, w, h);
    probe.close();
    return c.toDataURL('image/webp', 0.86);
  } catch {
    return undefined;
  }
}
function bigCover(m: MediaItem): Promise<string | undefined> {
  if (m.kind !== 'image' || !m.file?.size) return Promise.resolve(undefined);
  const key = `${m.id}:${m.file.size}`;
  let p = covers.get(key);
  if (!p) {
    p = makeCover(m.file, m.width, m.height);
    covers.set(key, p);
  }
  return p;
}

/** Projects saved before the 640 px covers: remake theirs once, in the background, from the stored photo. */
let upgrading = false;
async function upgradeCovers(all: ProjectDoc[]) {
  if (upgrading) return;
  upgrading = true;
  try {
    for (const p of all) {
      if (p.coverHi || p.settings.mode !== 'photo' || p.settings.coverImage) continue;
      const first = p.clips
        .filter((c) => c.trackId === 'main' && 'mediaId' in c)
        .sort((a, b) => a.start - b.start)
        .map((c) => p.media.find((m) => m.id === (c as { mediaId: string }).mediaId))
        .find((m) => m && m.kind === 'image' && m.stored);
      const blob = first && (await idbGet<Blob>('blobs', `${p.id}:${first.id}`).catch(() => undefined));
      const cover = blob && (await makeCover(blob, first!.width, first!.height));
      const fresh = await idbGet<ProjectDoc>('projects', p.id);
      if (!fresh) continue;
      fresh.coverHi = true; // (tried once, even without a stored photo)
      if (cover) fresh.cover = cover;
      await idbPut('projects', fresh);
      if (cover) emit();
    }
  } finally {
    upgrading = false;
  }
}

export const saveCoverBlob = (projectId: string, blob: Blob) => idbPut('blobs', blob, `${projectId}:cover`);
export const loadCoverBlob = (projectId: string) => idbGet<Blob>('blobs', `${projectId}:cover`);

export async function renameProject(id: string, name: string) {
  const p = await idbGet<ProjectDoc>('projects', id);
  if (!p) return;
  p.name = name.trim() || p.name;
  await idbPut('projects', p);
  if (current?.id === id) current = { ...current, name: p.name };
  emit();
}

export async function deleteProject(id: string) {
  // a video takes its «Portada» project with it
  const cover = (await idbGet<ProjectDoc>('projects', id).catch(() => undefined))?.settings.coverProject;
  if (cover && cover !== id) await deleteProject(cover);
  await idbDel('projects', id);
  await idbDel('blobs', IDBKeyRange.bound(`${id}:`, `${id}:￿`));
  await idbDel('handles', id);
  if (current?.id === id) {
    current = null;
    rememberCurrent(null);
  }
  emit();
}

const freshState = () => ({
  compoundStack: [],
  time: 0,
  playing: false,
  selectedIds: [],
  past: [],
  future: [],
  mediaSelection: [],
  exportRequest: null,
});

/** Empty editor for a new project. */
export async function newProject() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
    await saveNow();
  }
  suspend = true;
  // a new project is a VIDEO project (a photo one sets its own settings afterwards)
  const { mode: _mode, from: _from, coverFor: _cf, coverProject: _cp, coverImage: _ci, ...settings } = useEditor.getState().settings;
  useEditor.setState({
    ...freshState(),
    media: [],
    clips: [],
    tracks: [{ id: 'main', kind: 'video', muted: false, hidden: false }],
    settings,
  });
  suspend = false;
  current = null;
  rememberCurrent(null);
  emit();
}

/** Opens a saved project. Big videos that weren't stored come back as "missing" until relinked. */
export async function openProject(id: string) {
  if (timer) {
    clearTimeout(timer);
    timer = null;
    await saveNow();
  }
  const p = await idbGet<ProjectDoc>('projects', id);
  if (!p) throw new Error('No se encontró el proyecto');
  const old = useEditor.getState().media;
  const media: MediaItem[] = [];
  for (const r of p.media) {
    const blob = r.stored ? await idbGet<Blob>('blobs', `${p.id}:${r.id}`) : undefined;
    if (blob) {
      const file = blob instanceof File ? blob : new File([blob], r.name, { type: r.mime, lastModified: r.lastModified });
      storedBlobs.add(`${p.id}:${r.id}`);
      media.push(fromRecord(r, file, URL.createObjectURL(file), false));
    } else {
      // keep using the file if it's still open in this tab (same name and size)
      const same = old.find((m) => !isMissing(m) && m.name === r.name && m.file.size === r.size);
      if (same) media.push(fromRecord(r, same.file, same.url, false));
      else media.push(fromRecord(r, new File([], r.name, { type: r.mime }), '', true));
    }
  }
  if (p.extra) for (const [k, v] of Object.entries(p.extra)) extraProviders.get(k)?.set(v);
  // Android: «Preparando tus clips» in the background (prepOverlay.ts)
  {
    // (what the preparation depends on: which files and where each clip cuts them; not the whole project, which
    // opening / saving touches)
    const r3 = (x: number) => Math.round((x ?? 0) * 1000);
    const sig = JSON.stringify([
      p.media.map((r) => [r.id, r.size]),
      p.clips.map((c) => ('mediaId' in c ? [c.mediaId, c.trackId, r3(c.start), r3(c.duration), r3(c.trimStart), r3(c.speed)] : c.id)),
      [p.settings.width, p.settings.height],
    ]);
    let h = 5381;
    for (let i = 0; i < sig.length; i++) h = ((h * 33) ^ sig.charCodeAt(i)) >>> 0;
    (await import('./prepOverlay')).prepareOnOpen(p.id, h);
  }
  suspend = true;
  useEditor.setState({
    ...freshState(),
    media,
    clips: p.clips,
    tracks: p.tracks,
    settings: p.settings,
    zoom: p.zoom ?? useEditor.getState().zoom,
    time: p.time ?? 0,
  });
  suspend = false;
  current = { id: p.id, name: p.name, createdAt: p.createdAt };
  rememberCurrent(p.id);
  status = { state: 'saved', at: p.updatedAt };
  emit();
  // filmstrips saved by older versions are low-res: remake them quietly
  const opened = p.id;
  void import('./media').then(({ refreshLowResThumbnails }) =>
    refreshLowResThumbnails(media, (id, thumbnails) => current?.id === opened && useEditor.getState().updateMedia(id, { thumbnails })),
  );
}

function fromRecord(r: MediaRecord, file: File, url: string, missing: boolean): MediaItem {
  const m = {
    id: r.id,
    name: r.name,
    kind: r.kind,
    file,
    url,
    duration: Number.isFinite(r.duration) && r.duration > 0 ? r.duration : 1, // old Android voice recordings saved Infinity (→ null)
    width: r.width,
    height: r.height,
    hasAudio: r.hasAudio,
    thumbnails: r.thumbnails,
    waveform: r.waveform,
    origin: r.origin,
    credit: r.credit,
    generated: r.generated,
    sourceUri: r.sourceUri,
    noProxy: r.noProxy,
    design: r.design,
    animated: r.animated,
    avatar: r.avatar,
  } as MediaItem;
  if (missing) {
    m.missing = true;
    m.size = r.size;
  }
  return m;
}

/** On start: reopen the last project if the editor is empty. Returns true if something was opened. */
export async function restoreLast(): Promise<boolean> {
  const id = lastProjectId();
  const s = useEditor.getState();
  if (s.clips.length || s.media.length) return false;
  if (!id) return false;
  try {
    await openProject(id);
    return true;
  } catch {
    rememberCurrent(null);
    return false;
  }
}

/* ---------------- relink missing videos ---------------- */

export const missingMedia = () => useEditor.getState().media.filter(isMissing);

/** Give the found files to the missing media (matched by name and size). Returns how many were found. */
export function relinkFiles(files: File[]): number {
  const s = useEditor.getState();
  let found = 0;
  const media = s.media.map((m) => {
    if (!isMissing(m)) return m;
    const size = m.size;
    const f = files.find((x) => x.name.toLowerCase() === m.name.toLowerCase() && (!size || x.size === size)) ?? files.find((x) => x.name.toLowerCase() === m.name.toLowerCase());
    if (!f) return m;
    found++;
    const { missing: _m, size: _s, ...rest } = m;
    return { ...rest, file: f, url: URL.createObjectURL(f), sourceUri: sourceUris.get(f) ?? m.sourceUri } as MediaItem;
  });
  if (found) useEditor.setState({ media });
  return found;
}

type DirHandle = FileSystemDirectoryHandle & { values: () => AsyncIterable<FileSystemHandle>; requestPermission?: (o: { mode: string }) => Promise<string>; queryPermission?: (o: { mode: string }) => Promise<string> };

async function walk(dir: DirHandle, want: Set<string>, out: File[], depth = 0) {
  for await (const h of dir.values()) {
    if (h.kind === 'file') {
      if (want.has(h.name.toLowerCase())) out.push(await (h as FileSystemFileHandle).getFile());
    } else if (depth < 4) await walk(h as DirHandle, want, out, depth + 1);
  }
}

async function relinkFromDir(dir: DirHandle) {
  const want = new Set(missingMedia().map((m) => m.name.toLowerCase()));
  const files: File[] = [];
  await walk(dir, want, files);
  return relinkFiles(files);
}

export const canPickFolder = () => 'showDirectoryPicker' in window;

/** Asks for the folder with the videos, finds them, and remembers the folder for next time. */
export async function relinkFolder(): Promise<number> {
  const pick = (window as unknown as { showDirectoryPicker: (o?: object) => Promise<DirHandle> }).showDirectoryPicker;
  const dir = await pick({ id: 'orion-media', mode: 'read' });
  if (current) await idbPut('handles', dir, current.id).catch(() => {});
  return relinkFromDir(dir);
}

/** The folder chosen last time for this project (if any), to reopen it with one click. */
export async function savedFolder(): Promise<{ name: string; reopen: () => Promise<number> } | null> {
  if (!current) return null;
  const dir = await idbGet<DirHandle>('handles', current.id).catch(() => undefined);
  if (!dir) return null;
  return {
    name: dir.name,
    reopen: async () => {
      const perm = (await dir.queryPermission?.({ mode: 'read' })) ?? 'granted';
      if (perm !== 'granted' && (await dir.requestPermission?.({ mode: 'read' })) !== 'granted') return 0;
      return relinkFromDir(dir);
    },
  };
}

/** Project as a file you can keep or move to another computer (without the big videos). */
export async function exportProjectFile() {
  await saveNow();
  if (!current) return;
  const p = await idbGet<ProjectDoc>('projects', current.id);
  if (!p) return;
  const blob = new Blob([JSON.stringify(p)], { type: 'application/json' });
  const r = await saveFile(blob, `${p.name.replace(/[\\/:*?"<>|]/g, '-')}.orion.json`);
  useEditor.getState().setStatus(`Proyecto guardado en ${r.where}`);
}

export async function importProjectFile(file: File) {
  const p = JSON.parse(await file.text()) as ProjectDoc;
  if (p.version !== 1 || !Array.isArray(p.clips)) throw new Error('No es un proyecto de Leo');
  p.id = uid();
  p.media = p.media.map((m) => ({ ...m, stored: false }));
  p.updatedAt = Date.now();
  await idbPut('projects', p);
  await openProject(p.id);
}

export async function setCurrentName(name: string) {
  if (!current) {
    await saveNow();
    if (!current) return;
  }
  await renameProject(current.id, name);
}

/** Files the user keeps outside projects ("Mis stickers"), in the same database (keys "mine:…", never a project's). */
export const keptFiles = {
  get: (id: string) => idbGet<Blob>('blobs', `mine:${id}`),
  put: (id: string, blob: Blob) => idbPut('blobs', blob, `mine:${id}`),
  del: (id: string) => idbDel('blobs', `mine:${id}`),
};

/* ---------------- loose blobs (e.g. «Fuente con tu letra») ---------------- */
export const putBlob = (key: string, v: unknown) => idbPut('blobs', v, key);
export const getBlob = <T>(key: string) => idbGet<T>('blobs', key);
export const delBlob = (key: string) => idbDel('blobs', key);
