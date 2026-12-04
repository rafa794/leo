import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { X } from 'lucide-react';
import Range from './Range';
import { useEditor } from '../store/editor';
import { exportImage } from '../lib/exporter';
import { player } from '../lib/player';
import { newPhotoProject } from '../lib/photoMode';
import { saveNow } from '../lib/project';
import { TEXT_TEMPLATES } from '../lib/textStyles';

/**
 * «Portada» (a cover / thumbnail): pick the moment of a video (or take the frame under the playhead), the shape of the
 * thumbnail, drag to frame it → a photo project at that size with a big title ready to type, so every photo tool
 * (texts, stickers, cutout, retouch…) is there to finish it. Saved as a picture with «Exportar».
 */
interface CoverSrc {
  file: File;
  video: boolean;
  name?: string;
  from?: string;
}
export const useCover = create<{ src: CoverSrc | null; done?: () => void }>(() => ({ src: null }));
export const openCover = (file: File, done?: () => void) => useCover.setState({ src: { file, video: file.type.startsWith('video/') }, done });

/** From inside the video editor: the composed frame under the playhead (texts and all) is the starting picture. */
export async function coverFromProject(done?: () => void) {
  player.pause();
  const s = useEditor.getState();
  if (!s.clips.length) return s.setStatus('Añade primero un vídeo');
  const blob = await exportImage({ clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings }, { width: s.settings.width, height: s.settings.height, time: s.time, format: 'png' });
  useCover.setState({ src: { file: new File([blob], 'Portada.png', { type: 'image/png' }), video: false }, done });
}

const FORMATS: { id: string; label: string; w: number; h: number }[] = [
  { id: '16:9', label: 'Miniatura 16:9', w: 1280, h: 720 },
  { id: '9:16', label: '9:16', w: 1080, h: 1920 },
  { id: '1:1', label: '1:1', w: 1080, h: 1080 },
  { id: '4:5', label: '4:5', w: 1080, h: 1350 },
];

export default function CoverDialog() {
  const src = useCover((s) => s.src);
  return src ? <Cover src={src} /> : null;
}

function Cover({ src }: { src: CoverSrc }) {
  const close = () => useCover.setState({ src: null, done: undefined });
  const [fmt, setFmt] = useState(FORMATS[0]);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [off, setOff] = useState({ x: 0, y: 0 }); // −1…1: which part of the picture the thumbnail shows
  const [busy, setBusy] = useState(false);
  const [url] = useState(() => URL.createObjectURL(src.file));
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const vid = useRef<HTMLVideoElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const source = () => (src.video ? vid.current : img.current);
  const size = () => {
    const el = source();
    if (!el) return null;
    const w = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
    const h = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
    return w && h ? { w, h } : null;
  };
  // the thumbnail as it will be: the picture covering the shape, moved by the offset
  const draw = (c: HTMLCanvasElement, W: number, H: number) => {
    const el = source();
    const s = size();
    if (!el || !s) return;
    const k = Math.max(W / s.w, H / s.h);
    const dw = s.w * k;
    const dh = s.h * k;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(el, (W - dw) / 2 + (off.x * (dw - W)) / 2, (H - dh) / 2 + (off.y * (dh - H)) / 2, dw, dh);
  };
  const redraw = () => {
    const c = canvas.current;
    if (!c) return;
    const W = 480;
    const H = Math.round((W * fmt.h) / fmt.w);
    c.width = W;
    c.height = H;
    draw(c, W, H);
  };
  useEffect(redraw);

  const seek = (v: number) => {
    setT(v);
    if (vid.current) vid.current.currentTime = v;
  };
  const drag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const s = size();
    if (!s) return;
    const k = Math.max(fmt.w / s.w, fmt.h / s.h);
    // how far the picture can move in each direction, in screen pixels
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
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const make = async () => {
    setBusy(true);
    try {
      const c = document.createElement('canvas');
      c.width = fmt.w;
      c.height = fmt.h;
      draw(c, fmt.w, fmt.h);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
      if (!blob) throw new Error('No se pudo crear la portada');
      await newPhotoProject(new File([blob], 'Portada.png', { type: 'image/png' }), { name: 'Portada' });
      // a big title, selected and ready to type over
      const tpl = TEXT_TEMPLATES.find((x) => x.name === '¡Wow!');
      useEditor.getState().addText('TU TÍTULO', { ...(tpl?.style ?? {}), fontSize: 0.13 }, undefined, true);
      await saveNow();
      const done = useCover.getState().done;
      close();
      done?.();
      useEditor.getState().setStatus('Escribe tu título y guárdala con «Exportar»');
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo crear la portada');
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="modal cover-modal" data-testid="cover">
        <div className="row" style={{ marginBottom: 2 }}>
          <h3 style={{ margin: 0 }}>Portada</h3>
          <div style={{ flex: 'none' }}>
            <button className="icon-btn" onClick={close} title="Cerrar" disabled={busy}>
              <X size={18} />
            </button>
          </div>
        </div>
        {src.video ? (
          <video
            ref={vid}
            src={url}
            muted
            playsInline
            preload="auto"
            hidden
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration || 0;
              setDur(d);
              seek(Math.min(d * 0.3, 3));
            }}
            onSeeked={redraw}
            onLoadedData={redraw}
          />
        ) : (
          <img ref={img} src={url} alt="" hidden onLoad={redraw} />
        )}
        <canvas ref={canvas} className="cover-prev" title="Arrastra para encuadrar" onPointerDown={drag} />
        {src.video && dur > 0 && (
          <label className="erase-size">
            <span>Momento</span>
            <Range min={0} max={dur} step={0.04} value={t} onChange={(e) => seek(Number(e.target.value))} />
          </label>
        )}
        <div className="chips">
          {FORMATS.map((f) => (
            <button key={f.id} className={`chip ${fmt.id === f.id ? 'active' : ''}`} onClick={() => (setFmt(f), setOff({ x: 0, y: 0 }))}>
              {f.label}
            </button>
          ))}
        </div>
        <p className="hint">Arrastra la imagen para encuadrarla. Después añade el título, stickers o recorta a una persona.</p>
        <button className="btn primary block" data-testid="cover-create" disabled={busy} onClick={() => void make()}>
          {busy ? 'Creando…' : 'Crear portada'}
        </button>
      </div>
    </div>
  );
}
