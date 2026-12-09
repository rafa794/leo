import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, ImagePlus, Pencil, Plus, RectangleVertical, Smile, Type, X } from 'lucide-react';
import { MAIN_TRACK, useEditor } from '../store/editor';
import { isMediaClip, type MediaClip, type MediaItem } from '../types';
import { srcTime } from '../lib/keyframes';
import { formatTime } from '../lib/util';
import GalleryPicker, { hasGallery, queuePicked } from './GalleryPicker';
import { closeCoverPicker, downloadCover, editCurrentCover, startCoverEdit, useCoverPicker, type CoverAfter } from '../lib/cover';

/**
 * «Portada» picker (like CapCut, Dec 2026 redo): always 9:16 (how phones show covers), a big preview with nothing on
 * top of it; below, «Subir» (a photo from Leo's gallery, the same picker as the projects) + a strip with ONLY the main
 * track to slide to any frame; then a bottom bar Portada · Texto · Stickers · Añadir foto. Drag the preview to frame
 * it. «Siguiente» (or Texto / Stickers / Añadir foto) opens the photo editor on it with that tool (lib/cover.ts).
 */
export default function CoverPicker() {
  const open = useCoverPicker((s) => s.open);
  return open ? <Picker /> : null;
}

const fmt = { w: 1080, h: 1920 }; // 9:16
const TILE = 44; // px per strip picture

function Picker() {
  const settings = useEditor((s) => s.settings);
  const clips = useEditor((s) => s.clips);
  const media = useEditor((s) => s.media);
  const byId = new Map(media.map((m) => [m.id, m]));
  const main = clips.filter((c): c is MediaClip => c.trackId === MAIN_TRACK && isMediaClip(c) && c.type !== 'audio').sort((a, b) => a.start - b.start);
  const total = main.reduce((e, c) => Math.max(e, c.start + c.duration), 0);
  const [tab, setTab] = useState<'video' | 'device'>('video');
  const [t, setT] = useState(() => Math.min(Math.max(0, useEditor.getState().time), Math.max(0, total - 0.05)));
  const [off, setOff] = useState({ x: 0, y: 0 }); // −1…1: which part of the picture the cover shows
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [gallery, setGallery] = useState(false);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [, bump] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  /* ---- the picture under the strip's line: a <video> per media, seeked to the clip's source time ---- */
  const els = useRef(new Map<string, HTMLVideoElement | HTMLImageElement>());
  const failed = useRef(new Set<string>());
  const seek = useRef(new Map<string, { busy: boolean; next: number | null }>());
  const clipAt = (time: number) => main.find((c) => time >= c.start && time < c.start + c.duration) ?? main[main.length - 1];
  const elFor = (m: MediaItem) => {
    let el = els.current.get(m.id);
    if (el) return el;
    if (m.kind === 'image') {
      const img = new Image();
      img.onload = () => bump((n) => n + 1);
      img.src = m.url;
      el = img;
    } else {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.onseeked = () => {
        const s = seek.current.get(m.id)!;
        s.busy = false;
        if (s.next !== null) {
          const n = s.next;
          s.next = null;
          s.busy = true;
          v.currentTime = n;
        }
        bump((k) => k + 1);
      };
      v.onloadeddata = () => bump((n) => n + 1);
      v.onerror = () => (failed.current.add(m.id), bump((n) => n + 1));
      v.src = m.url;
      seek.current.set(m.id, { busy: false, next: null });
      el = v;
    }
    els.current.set(m.id, el);
    return el;
  };
  useEffect(
    () => () => {
      // free the decoders
      els.current.forEach((el) => {
        if (el instanceof HTMLVideoElement) {
          el.removeAttribute('src');
          el.load();
        }
      });
    },
    [],
  );
  // ask the right video for the frame at t (the newest request wins while one is seeking)
  const clip = clipAt(t);
  const m = clip ? byId.get(clip.mediaId) : undefined;
  useEffect(() => {
    if (tab !== 'video' || !clip || !m || m.missing) return;
    const el = elFor(m);
    if (!(el instanceof HTMLVideoElement)) return;
    const at = Math.max(0, srcTime(clip, t));
    const s = seek.current.get(m.id)!;
    if (s.busy) s.next = at;
    else if (Math.abs(el.currentTime - at) > 0.01 || el.readyState < 2) {
      s.busy = true;
      el.currentTime = at;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, tab, clip?.id, m?.id]);

  /** The thumbnail closest to t (when the file can't be read: a big video not relinked). */
  const thumbFallback = useRef(new Map<string, HTMLImageElement>());
  const fallback = () => {
    if (!clip || !m?.thumbnails.length) return null;
    const i = Math.min(m.thumbnails.length - 1, Math.max(0, Math.floor((srcTime(clip, t) / Math.max(0.01, m.duration)) * m.thumbnails.length)));
    const url = m.thumbnails[i];
    let img = thumbFallback.current.get(url);
    if (!img) {
      img = new Image();
      img.onload = () => bump((n) => n + 1);
      img.src = url;
      thumbFallback.current.set(url, img);
    }
    return img;
  };
  const source = (): { el: CanvasImageSource; w: number; h: number } | null => {
    if (tab === 'device') return photo ? { el: photo, w: photo.naturalWidth, h: photo.naturalHeight } : null;
    if (!m) return null;
    const el = !m.missing && !failed.current.has(m.id) ? elFor(m) : fallback();
    if (!el) return null;
    if (el instanceof HTMLVideoElement) {
      if (el.readyState < 2 || !el.videoWidth) {
        const f = fallback();
        return f && f.naturalWidth ? { el: f, w: f.naturalWidth, h: f.naturalHeight } : null;
      }
      return { el, w: el.videoWidth, h: el.videoHeight };
    }
    return el.naturalWidth ? { el, w: el.naturalWidth, h: el.naturalHeight } : null;
  };
  /** The cover as it will be: the picture covering the shape, moved by the offset. */
  const draw = (c: HTMLCanvasElement, W: number, H: number) => {
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    const s = source();
    if (!s) return;
    const k = Math.max(W / s.w, H / s.h);
    const dw = s.w * k;
    const dh = s.h * k;
    ctx.drawImage(s.el, (W - dw) / 2 + (off.x * (dw - W)) / 2, (H - dh) / 2 + (off.y * (dh - H)) / 2, dw, dh);
  };
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const k = 720 / Math.max(fmt.w, fmt.h);
    c.width = Math.round(fmt.w * k);
    c.height = Math.round(fmt.h * k);
    draw(c, c.width, c.height);
  });

  /* ---- strip: only the main track, the line in the middle is the chosen moment ---- */
  const [stripW, setStripW] = useState(360);
  const pps = Math.max(2, Math.min(40, 8000 / Math.max(1, total))); // px per second (long videos: still a few screens)
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    setStripW(el.clientWidth);
    el.scrollLeft = t * pps;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const onScroll = () => {
    const el = strip.current;
    if (el && tab === 'device' && Math.abs(el.scrollLeft - t * pps) > 2) setTab('video'); // sliding = back to the video
    if (el) setT(Math.min(Math.max(0, total - 0.04), Math.max(0, el.scrollLeft / pps)));
  };

  /* ---- drag the preview to frame ---- */
  const drag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const s = source();
    if (!s) return;
    const k = Math.max(fmt.w / s.w, fmt.h / s.h);
    const roomX = ((s.w * k - fmt.w) / fmt.w) * r.width;
    const roomY = ((s.h * k - fmt.h) / fmt.h) * r.height;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const o0 = off;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) =>
      setOff({
        x: roomX > 1 ? Math.max(-1, Math.min(1, o0.x + ((ev.clientX - x0) * 2) / roomX)) : 0,
        y: roomY > 1 ? Math.max(-1, Math.min(1, o0.y + ((ev.clientY - y0) * 2) / roomY)) : 0,
      });
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  /** «Del dispositivo»: straight to the photos (Leo's gallery on Android, photos only), never a black empty screen. */
  const choosePhoto = () => {
    if (hasGallery) setGallery(true);
    else file.current?.click();
  };
  const usePhoto = (f: File) => {
    const img = new Image();
    img.onload = () => (setPhoto(img), setTab('device'), setOff({ x: 0, y: 0 }));
    setPhotoUrl(img.src);
    img.src = URL.createObjectURL(f);
  };

  const next = async (after: CoverAfter = null) => {
    if (!source()) return useEditor.getState().setStatus(tab === 'device' ? 'Elige una foto' : 'Espera a que cargue el fotograma');
    setBusy(true);
    try {
      // the real frame, not the small thumbnail shown while the video loads / seeks (≤ 4 s)
      if (tab === 'video' && m && !m.missing && !failed.current.has(m.id)) {
        for (let i = 0; i < 40; i++) {
          const el = els.current.get(m.id);
          if (!(el instanceof HTMLVideoElement) || (el.readyState >= 2 && el.videoWidth && !seek.current.get(m.id)?.busy)) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      // full size, at most 2160 px on the long side
      const k = Math.min(1, 2160 / Math.max(fmt.w, fmt.h));
      const c = document.createElement('canvas');
      c.width = Math.round(fmt.w * k);
      c.height = Math.round(fmt.h * k);
      draw(c, c.width, c.height);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
      if (!blob) throw new Error('No se pudo crear la portada');
      closeCoverPicker();
      await startCoverEdit(blob);
      useCoverPicker.setState({ after }); // only now: the photo editor is open and settled
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo crear la portada');
      setBusy(false);
    }
  };

  return (
    <div className="cvp-screen" data-testid="cover-picker">
      <header className="cvp-head">
        <button className="icon-btn" title="Cerrar" onClick={closeCoverPicker} disabled={busy}>
          <X size={22} />
        </button>
        <b>Portada</b>
        <span className="spacer" />
        <button className="btn primary" data-testid="cover-next" disabled={busy} onClick={() => void next()}>
          {busy ? 'Creando…' : 'Siguiente'}
        </button>
      </header>
      {settings.coverProject && (
        <div className="cvp-current">
          {settings.coverImage && <img src={settings.coverImage} alt="" />}
          <span>Portada actual</span>
          <span className="spacer" />
          <button className="btn small" onClick={() => void editCurrentCover().then((ok) => ok && closeCoverPicker())}>
            <Pencil size={14} /> Editar
          </button>
          <button className="btn small" onClick={() => void downloadCover()}>
            <Download size={14} /> Guardar portada
          </button>
        </div>
      )}
      <div className="cvp-stage">
        <canvas ref={canvas} title="Arrastra para encuadrar" onPointerDown={drag} />
      </div>
      <div className="cvp-pick">
        <button className={'cvp-upload' + (tab === 'device' ? ' active' : '')} data-testid="cover-upload" onClick={() => (photo && tab !== 'device' ? (setTab('device'), setOff({ x: 0, y: 0 })) : choosePhoto())}>
          {photoUrl ? <img src={photoUrl} alt="" /> : <Plus size={22} />}
          <span>{photoUrl ? 'Foto' : 'Subir'}</span>
        </button>
        <div className={'cvp-strip-wrap' + (tab === 'video' ? ' active' : '')}>
          <div className="cvp-strip" ref={strip} onScroll={onScroll}>
            <div className="cvp-strip-track" style={{ paddingLeft: stripW / 2, paddingRight: stripW / 2 }}>
              {main.map((c) => {
                const mm = byId.get(c.mediaId);
                const w = Math.max(TILE / 2, c.duration * pps);
                const n = Math.max(1, Math.ceil(w / TILE));
                return (
                  <div key={c.id} className="cvp-strip-clip" style={{ width: w }}>
                    {Array.from({ length: n }, (_, i) => {
                      const th = mm?.thumbnails ?? [];
                      const st = srcTime(c, c.start + ((i + 0.5) / n) * c.duration);
                      const url = th.length ? th[Math.min(th.length - 1, Math.max(0, Math.floor((st / Math.max(0.01, mm!.duration)) * th.length)))] : undefined;
                      return <span key={i} style={{ width: w / n, backgroundImage: url ? `url(${url})` : undefined }} />;
                    })}
                  </div>
                );
              })}
            </div>
          </div>
          <i className="cvp-line" />
        </div>
      </div>
      <div className="cvp-hint">{tab === 'video' ? `Desliza para elegir · ${formatTime(t, true)}` : 'Desliza la tira para volver al vídeo'}</div>
      <nav className="cvp-bar">
        <button className="active">
          <RectangleVertical size={22} />
          <span>Portada</span>
        </button>
        <button disabled={busy} onClick={() => void next('text')}>
          <Type size={22} />
          <span>Texto</span>
        </button>
        <button disabled={busy} onClick={() => void next('stickers')}>
          <Smile size={22} />
          <span>Stickers</span>
        </button>
        <button disabled={busy} onClick={() => void next('overlay')}>
          <ImagePlus size={22} />
          <span>Añadir foto</span>
        </button>
      </nav>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) usePhoto(f);
        }}
      />
      {gallery && (
        <div className="cvp-gallery">
          <GalleryPicker
            title="Portada"
            photosOnly
            single
            onCancel={() => setGallery(false)}
            onSystemPicker={() => (setGallery(false), file.current?.click())}
            onPick={async (uris) => {
              setGallery(false);
              if (!uris.length) return;
              await queuePicked(uris.slice(0, 1));
              file.current?.click(); // MainActivity answers the input with the picked photo, no system picker
            }}
          />
        </div>
      )}
    </div>
  );
}

