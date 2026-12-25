import { useEffect, useMemo, useRef, useState } from 'react';
import { measureOpenCover } from '../lib/openCover';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { ArrowUpDown, Check, ChevronDown, FolderOpen, X } from 'lucide-react';
import { formatTime } from '../lib/util';
import { sourceUris } from '../lib/media';
import { missingMedia, relinkFiles } from '../lib/project';
import { useEditor } from '../store/editor';

/**
 * Leo's own gallery on Android (like other mobile editors) instead of the system file browser: your videos and photos,
 * newest first, with tabs and albums. Tap to pick (numbered in the order you tap: that's the order on the timeline).
 * Everything stays on the phone; the picked items reach the editor as normal files, without copying them.
 */

interface GalleryItem {
  uri: string;
  kind: 'video' | 'image';
  name: string;
  date: number;
  size: number;
  duration: number;
  album: string | null;
  width: number;
  height: number;
}

interface GalleryApi {
  list(): Promise<{ items: GalleryItem[]; denied?: boolean; limited?: boolean }>;
  thumb(o: { uri: string; size?: number }): Promise<{ src: string }>;
  /** the real photo decoded at most `size` px (the long-press preview) */
  preview(o: { uri: string; size?: number }): Promise<{ path: string }>;
  queue(o: { uris: string[] }): Promise<void>;
  chooseMore(): Promise<{ items: GalleryItem[]; denied?: boolean; limited?: boolean }>;
  toJpeg(o: { uri?: string; data?: string }): Promise<{ path: string }>;
}

const Gallery = registerPlugin<GalleryApi>('Gallery');

/** Only in the Android app (the web and computers keep their usual file picker). */
export const hasGallery = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('Gallery');

/** The gallery's own (instant) thumbnail of an item, as an image URL. */
export const galleryThumb = (uri: string, size = 200) => Gallery.thumb({ uri, size }).then((r) => r.src);

/**
 * HEIC / HEIF photos (phone cameras) as a JPEG File: the WebView can't decode them, Android can. Gallery items are
 * read by their uri; other files are sent over as bytes. The EXIF turn is applied by the decoder.
 */
export async function heicToJpeg(file: File, uri?: string): Promise<File> {
  let data: string | undefined;
  if (!uri) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    data = btoa(s);
  }
  const { path } = await Gallery.toJpeg({ uri, data });
  const blob = await (await fetch(Capacitor.convertFileSrc(path))).blob();
  return new File([blob], file.name.replace(/\.(heic|heif)$/i, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
}

/** Hands the picked items to the next file input the editor opens. */
export const queuePicked = (uris: string[]) => Gallery.queue({ uris });

// what the gallery showed last (uri → item), to know which picked item each received file is
const known = new Map<string, GalleryItem>();

/** Remember the gallery id of each file received from these picked items (matched by name and size). */
export function tagPicked(files: File[], uris: string[]) {
  const left = [...uris];
  for (const f of files) {
    const i = left.findIndex((u) => known.get(u)?.name === f.name && (!known.get(u)?.size || known.get(u)?.size === f.size));
    if (i < 0) continue;
    sourceUris.set(f, left[i]);
    left.splice(i, 1);
  }
}

/**
 * Big videos aren't copied inside the project; on Android they come back from the gallery without choosing them
 * again (no picker is shown: MainActivity answers the file input with them). Videos with a remembered gallery id use
 * it; the others (added with the system picker, or before Leo had its gallery) are looked up in the gallery by name
 * and size — and remember their id from then on. Needs a tap shortly before (opening the project, or the
 * "Recuperar vídeos" button). Returns how many came back.
 */
let relinking: Promise<number> | null = null;
export function relinkFromGallery(): Promise<number> {
  // (opening a project and its bar both ask: one run)
  relinking ??= relinkNow().finally(() => (relinking = null));
  return relinking;
}
async function relinkNow(): Promise<number> {
  if (!hasGallery) return 0;
  const missing = missingMedia();
  if (!missing.length) return 0;
  const { items } = await Gallery.list().catch(() => ({ items: [] as GalleryItem[] }));
  // (no gallery access → nothing is known: leave the project as it is)
  if (!items.length) return 0;
  const inGallery = new Set(items.map((i) => i.uri));
  const uris: string[] = [];
  const gone: string[] = [];
  for (const m of missing) {
    if (m.sourceUri && inGallery.has(m.sourceUri)) {
      uris.push(m.sourceUri);
      continue;
    }
    const same = (i: GalleryItem) => i.name.toLowerCase() === m.name.toLowerCase();
    const it = items.find((i) => same(i) && (!m.size || !i.size || i.size === m.size)) ?? items.find(same);
    if (it && !uris.includes(it.uri)) {
      known.set(it.uri, it);
      uris.push(it.uri);
    } else if (!it) gone.push(m.id);
  }
  // deleted from the phone: they leave the project (his choice), so nothing asks for them again — and nothing
  // opens Android's own picker for a file that isn't there (that was the quick «buscar vídeo» flash)
  if (gone.length) {
    const st = useEditor.getState();
    for (const id of gone) st.removeMedia(id);
  }
  if (!uris.length) return 0;
  return relinkPicked(uris, 4000);
}

/** Relinks missing media with these gallery items (picked in Leo's gallery, or found by relinkFromGallery). */
export async function relinkPicked(uris: string[], wait = 15000): Promise<number> {
  await Gallery.queue({ uris });
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  const files = await new Promise<File[]>((resolve) => {
    // no tap to allow it (e.g. the project reopened by itself): forget the queue, so it doesn't reach another picker
    const timer = setTimeout(() => {
      void Gallery.queue({ uris: [] });
      resolve([]);
    }, wait);
    input.addEventListener(
      'change',
      () => {
        clearTimeout(timer);
        resolve(Array.from(input.files ?? []));
      },
      { once: true },
    );
    input.click();
  });
  tagPicked(files, uris); // the relinked videos keep their gallery id: next time they come back by themselves
  return files.length ? relinkFiles(files) : 0;
}

/** A new photo project from the gallery (Rafa, 25 Dec 2026): its thumbnail (already decoded in the grid) as the
 *  preview's cover at once, then a sharper 960 px copy if the real photo isn't drawn yet (lib/openCover.ts). */
export function coverFromGallery(uri: string, set: (u: string) => void, upgrade: (u: string) => void) {
  const t = thumbCache.get(uri);
  if (t) (set(t), measureOpenCover(t));
  Gallery.preview({ uri, size: 960 }).then((r) => (t ? upgrade : (u: string) => (set(u), measureOpenCover(u)))(Capacitor.convertFileSrc(r.path)), () => {});
}

// thumbnails stay for the whole session: opening the gallery again is instant
const thumbCache = new Map<string, string>();
const thumbWaiting = new Map<string, Promise<string>>();
/** the long-press preview's sharp picture: started when the finger goes down (the long press gives it a head start),
 *  remembered per photo */
const bigCache = new Map<string, Promise<string | null>>();
function bigPicture(uri: string) {
  let p = bigCache.get(uri);
  if (!p) {
    p = Gallery.preview({ uri, size: 2400 }).then((r) => Capacitor.convertFileSrc(r.path), () => null);
    bigCache.set(uri, p);
    if (bigCache.size > 40) bigCache.delete(bigCache.keys().next().value!);
  }
  return p;
}
let active = 0;
const queue: (() => void)[] = [];
function loadThumb(uri: string): Promise<string> {
  const hit = thumbCache.get(uri);
  if (hit) return Promise.resolve(hit);
  let p = thumbWaiting.get(uri);
  if (p) return p;
  p = new Promise<string>((resolve, reject) => {
    const run = () => {
      active++;
      Gallery.thumb({ uri, size: 240 })
        .then((r) => {
          thumbCache.set(uri, r.src);
          resolve(r.src);
        }, reject)
        .finally(() => {
          active--;
          thumbWaiting.delete(uri);
          queue.shift()?.();
        });
    };
    if (active < 6) run();
    else queue.push(run);
  });
  thumbWaiting.set(uri, p);
  return p;
}

function Thumb({ item }: { item: GalleryItem }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState(() => thumbCache.get(item.uri) ?? '');
  useEffect(() => {
    if (src) return;
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(
      (es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io.disconnect();
        loadThumb(item.uri).then((s) => alive && setSrc(s), () => {});
      },
      { rootMargin: '400px 0px' },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [item.uri, src]);
  return <div ref={ref} className="gp-img" style={src ? { backgroundImage: `url(${src})` } : undefined} />;
}

type Tab = 'video' | 'image' | 'all';
type Sort = 'new' | 'old' | 'name' | 'big';
const SORTS: [Sort, string][] = [
  ['new', 'Más recientes'],
  ['old', 'Más antiguas'],
  ['name', 'Por nombre'],
  ['big', 'Más pesadas'],
];

export default function GalleryPicker({
  title,
  onCancel,
  onPick,
  onSystemPicker,
  initialTab = 'all',
  photosOnly = false,
  single = false,
}: {
  title: string;
  onCancel: () => void;
  onPick: (uris: string[]) => void;
  onSystemPicker: () => void;
  initialTab?: Tab;
  /** the photo editor: no videos, no tabs */
  photosOnly?: boolean;
  /** one item only (the cover): a tap picks it straight away */
  single?: boolean;
}) {
  const [items, setItems] = useState<GalleryItem[] | null>(null);
  const [limited, setLimited] = useState(false);
  const [tab, setTab] = useState<Tab>(photosOnly ? 'image' : initialTab);
  const [sort, setSort] = useState<Sort>(() => {
    try {
      return (localStorage.getItem('orion.gallerySort') as Sort) || 'new';
    } catch {
      return 'new';
    }
  });
  const [sortOpen, setSortOpen] = useState(false);
  const chooseSort = (s2: Sort) => {
    setSort(s2);
    setSortOpen(false);
    try {
      localStorage.setItem('orion.gallerySort', s2);
    } catch {
      /* private mode */
    }
  };
  const [album, setAlbum] = useState<string | null>(null);
  const [albumsOpen, setAlbumsOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  const load = (r: { items: GalleryItem[]; denied?: boolean; limited?: boolean }) => {
    if (r.denied && !r.items.length) return onSystemPicker(); // no permission: the system picker still works
    r.items.forEach((i) => known.set(i.uri, i));
    setItems(r.items);
    setLimited(!!r.limited);
  };
  useEffect(() => {
    Gallery.list().then(load, () => onSystemPicker());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const albums = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items ?? []) if (i.album && (!photosOnly || i.kind === 'image')) m.set(i.album, (m.get(i.album) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [items, photosOnly]);
  const shown = useMemo(() => {
    const list = (items ?? []).filter((i) => (tab === 'all' || i.kind === tab) && (!album || i.album === album));
    const cmp: Record<Sort, (a: GalleryItem, b: GalleryItem) => number> = {
      new: (a, b) => b.date - a.date,
      old: (a, b) => a.date - b.date,
      name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
      big: (a, b) => b.size - a.size,
    };
    return list.sort(cmp[sort]);
  }, [items, tab, album, sort]);
  const byUri = useMemo(() => new Map((items ?? []).map((i) => [i.uri, i])), [items]);

  // long press on a cell: a big preview that plays the video (or shows the photo) before picking it
  const [preview, setPreview] = useState<GalleryItem | null>(null);
  // the preview: the real photo decoded by Android at ≤ 2400 px (every format: HEIC, cloud copies…); loading the file
  // itself failed for some photos (a broken-picture icon over the blurry thumbnail: Rafa, 24 Dec 2026)
  const [bigThumb, setBigThumb] = useState<{ uri: string; src: string } | null>(null);
  useEffect(() => {
    if (!preview || preview.kind === 'video') return;
    let off = false;
    void bigPicture(preview.uri).then((src) => !off && src && setBigThumb({ uri: preview.uri, src }));
    return () => void (off = true);
  }, [preview]);
  const press = useRef({ timer: 0, pre: 0, long: false, x: 0, y: 0 });
  const toggle = (uri: string) => (single ? onPick([uri]) : setPicked((p) => (p.includes(uri) ? p.filter((u) => u !== uri) : [...p, uri])));
  const totalSecs = picked.reduce((a, u) => a + (byUri.get(u)?.duration || 0), 0);

  return (
    <div className="gp" role="dialog" aria-label={title}>
      <header className="gp-top">
        <button className="icon-btn" title="Cerrar" onClick={onCancel}>
          <X size={22} />
        </button>
        <button className="gp-album" onClick={() => setAlbumsOpen(!albumsOpen)}>
          <span translate={album ? 'no' : undefined}>{album ?? 'Recientes'}</span> <ChevronDown size={16} />
        </button>
        <button className={`icon-btn ${sortOpen ? 'active' : ''}`} title="Ordenar" data-testid="gallery-sort" onClick={() => setSortOpen(!sortOpen)}>
          <ArrowUpDown size={20} />
        </button>
        <button className="icon-btn" title="Buscar en otras carpetas" onClick={onSystemPicker}>
          <FolderOpen size={20} />
        </button>
      </header>
      {sortOpen && (
        <div className="gp-sort">
          {SORTS.map(([id, label]) => (
            <button key={id} className={sort === id ? 'active' : ''} data-sort={id} onClick={() => chooseSort(id)}>
              {label} {sort === id && <Check size={16} />}
            </button>
          ))}
        </div>
      )}
      <div className="gp-tabs" hidden={photosOnly}>
        {(
          [
            ['all', 'Todo'],
            ['video', 'Vídeos'],
            ['image', 'Fotos'],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} data-gp-tab={id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {albumsOpen && (
        <div className="gp-albums">
          <button className={!album ? 'active' : ''} onClick={() => (setAlbum(null), setAlbumsOpen(false))}>
            Recientes <span>{(photosOnly ? items?.filter((i) => i.kind === 'image') : items)?.length ?? 0}</span>
          </button>
          {albums.map(([name, n]) => (
            <button key={name} className={album === name ? 'active' : ''} onClick={() => (setAlbum(name), setAlbumsOpen(false))}>
              <span translate="no">{name}</span> <span>{n}</span>
            </button>
          ))}
        </div>
      )}
      {limited && (
        <button className="gp-limited" onClick={() => Gallery.chooseMore().then(load, () => {})}>
          Leo solo ve algunas fotos y vídeos. Toca para elegir más.
        </button>
      )}
      <div className="gp-grid">
        {items === null && <p className="hint gp-empty">Cargando tu galería…</p>}
        {items && !shown.length && <p className="hint gp-empty">No hay nada aquí.</p>}
        {shown.map((i) => {
          const n = picked.indexOf(i.uri);
          return (
            <button
              key={i.uri}
              className={`gp-cell ${n >= 0 ? 'on' : ''}`}
              data-kind={i.kind}
              onClick={() => (press.current.long ? (press.current.long = false) : toggle(i.uri))}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                const p = press.current;
                p.long = false;
                p.x = e.clientX;
                p.y = e.clientY;
                clearTimeout(p.timer);
                // the sharp picture starts decoding during the long press (a held finger, not a scroll going by)
                clearTimeout(p.pre);
                if (i.kind !== 'video') p.pre = window.setTimeout(() => void bigPicture(i.uri), 150);
                p.timer = window.setTimeout(() => ((p.long = true), navigator.vibrate?.(10), setPreview(i)), 450);
              }}
              onPointerMove={(e) => {
                const p = press.current;
                if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) (clearTimeout(p.timer), clearTimeout(p.pre));
              }}
              onPointerUp={() => (clearTimeout(press.current.timer), clearTimeout(press.current.pre))}
              onPointerCancel={() => (clearTimeout(press.current.timer), clearTimeout(press.current.pre))}
            >
              <Thumb item={i} />
              {i.kind === 'video' && <span className="gp-dur">{formatTime(i.duration)}</span>}
              <span className="gp-mark">{n >= 0 ? n + 1 : ''}</span>
            </button>
          );
        })}
      </div>
      {preview && (
        <div className="gp-preview" data-testid="gallery-preview" onClick={() => setPreview(null)}>
          <div className="gp-preview-box" onClick={(e) => e.stopPropagation()}>
            {preview.kind === 'video' ? (
              <video src={Capacitor.convertFileSrc(preview.uri)} poster={thumbCache.get(preview.uri)} autoPlay loop playsInline controls />
            ) : (
              <img src={bigThumb?.uri === preview.uri ? bigThumb.src : thumbCache.get(preview.uri)} alt="" />
            )}
            {/* Leo's look (Rafa, 24 Dec 2026): a round ✕ up top, the golden ✓ bottom right like «Añadir» */}
            <button className="gp-pv-close" title="Cerrar" onClick={() => setPreview(null)}>
              <X size={22} />
            </button>
            <button
              className={`gp-done gp-pv-pick ${picked.includes(preview.uri) ? 'on' : ''}`}
              title={picked.includes(preview.uri) ? 'Seleccionado' : 'Seleccionar'}
              onClick={() => (picked.includes(preview.uri) || toggle(preview.uri), setPreview(null))}
            >
              <Check size={28} strokeWidth={2.6} />
            </button>
          </div>
        </div>
      )}
      {/* a floating ✓ over the photos, like every other «done» in Leo (Rafa, 24 Dec 2026), with how many are picked */}
      {picked.length > 0 && (
        <button className="gp-done" data-testid="gallery-add" title={`Añadir (${picked.length}${totalSecs > 0 ? ` · ${formatTime(totalSecs)}` : ''})`} onClick={() => onPick(picked)}>
          <Check size={28} strokeWidth={2.6} />
          <b>{picked.length}</b>
        </button>
      )}
    </div>
  );
}
