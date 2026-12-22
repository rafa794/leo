import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Brush as BrushIcon, Eraser, Eye, Trash2 } from 'lucide-react';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { LOCAL_PRESETS, NO_LOCAL, applyLocal, type LocalAdjust } from '../../lib/localAdjust';
import { closePhotoTool, loadPicture, seenPicture, smallPicture } from '../../lib/photoEdit';
import { encodePicture, pictureSoon, replacePicture } from '../../lib/objectRemoval';
import { screenOfUrl } from '../../lib/draftPicture';
import { Slider } from './Crop';
import { ToolFooter } from './PhotoRail';
import { newCanvas } from '../../lib/canvas';

/**
 * "Pincel de ajustes": paint where the picture should get lighter, darker, warmer, more colourful… (a local
 * adjustment, like "Selectivo" / dodge & burn). The mask is painted on the viewer; ✓ bakes a new picture.
 */

const PREVIEW_MAX = 1400;

interface BrushState {
  clipId: string | null;
  adj: LocalAdjust;
  preset: string;
  /** brush diameter, % of the picture's short side */
  size: number;
  /** 0 = very soft edge … 100 = hard */
  hardness: number;
  erase: boolean;
  showMask: boolean;
  /** bumps when the mask changes (repaint) */
  v: number;
  painted: boolean;
}
const useBrush = create<BrushState>(() => ({ clipId: null, adj: { ...NO_LOCAL, exposure: 45 }, preset: 'lighten', size: 8, hardness: 30, erase: false, showMask: false, v: 0, painted: false }));

// the mask (alpha = strength) and the picture at preview size, shared by the panel and the viewer
let mask: HTMLCanvasElement | null = null;
let base: { url: string; canvas: HTMLCanvasElement; data: Uint8ClampedArray } | null = null;

async function prepare(clip: MediaClip) {
  const media = useEditor.getState().media.find((m) => m.id === clip.mediaId);
  if (!media) return;
  const { img, w, h } = await seenPicture(media.url);
  const k = Math.min(1, PREVIEW_MAX / Math.max(w, h));
  const c = newCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  // decoded and shrunk off the main thread (drawing the full photo here froze the opening ~170 ms on the S22)
  const small = img instanceof HTMLImageElement ? await smallPicture(media.url, c.width, c.height) : null;
  ctx.drawImage(small ?? img, 0, 0, c.width, c.height);
  small?.close();
  base = { url: media.url, canvas: c, data: ctx.getImageData(0, 0, c.width, c.height).data };
  mask = document.createElement('canvas');
  mask.width = c.width;
  mask.height = c.height;
  useBrush.setState((s) => ({ v: s.v + 1, painted: false }));
}

function clearMask() {
  if (!mask) return;
  mask.getContext('2d')!.clearRect(0, 0, mask.width, mask.height);
  useBrush.setState((s) => ({ v: s.v + 1, painted: false }));
}

async function applyBrush(clipId: string) {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && st.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media || !mask || !useBrush.getState().painted) return;
  const painted = mask, adj = useBrush.getState().adj;
  const type = /\.png$/i.test(media.name) ? 'image/png' : 'image/jpeg';
  // the painted mask, enlarged smoothly to the picture's size, and the adjustment through it
  const run = (img: CanvasImageSource, w: number, h: number) => {
    const c = newCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    const src = ctx.getImageData(0, 0, w, h);
    const m = newCanvas(w, h);
    const mctx = m.getContext('2d', { willReadFrequently: true })!;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(painted, 0, 0, w, h);
    applyLocal(src.data, mctx.getImageData(0, 0, w, h).data, adj, src.data);
    ctx.putImageData(src, 0, 0);
    m.width = 0;
    return c;
  };
  // the tool before is still writing the photo: the result goes on screen now from its screen copy, and the full-size one
  // is made after it, in order (lib/draftPicture.ts)
  const screen = screenOfUrl(media.url);
  if (screen) {
    await pictureSoon(clipId, media, run(screen, screen.width, screen.height), media.width, media.height, type, 'ajustada', 'Ajuste local aplicado', async () => {
      const img = await loadPicture(media.url);
      return encodePicture(run(img, img.naturalWidth, img.naturalHeight), type, 0.95, true);
    });
    return;
  }
  const img = await loadPicture(media.url);
  await replacePicture(clipId, media, run(img, img.naturalWidth, img.naturalHeight), 'ajustada', 'Ajuste local aplicado');
}

export function BrushPanel({ clip }: { clip: MediaClip }) {
  const st = useBrush();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    useBrush.setState({ clipId: clip.id });
    void prepare(clip);
    return () => {
      useBrush.setState({ clipId: null });
      mask = null;
      base = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id, clip.mediaId]);
  const setAdj = (patch: Partial<LocalAdjust>) => useBrush.setState((s) => ({ adj: { ...s.adj, ...patch }, preset: '' }));
  const apply = async () => {
    setBusy(true);
    try {
      await applyBrush(clip.id);
      closePhotoTool();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo aplicar');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="tool-body" data-testid="brush-panel">
        <div className="chips">
          {LOCAL_PRESETS.map((p) => (
            <button key={p.id} className={`chip ${st.preset === p.id ? 'active' : ''}`} onClick={() => useBrush.setState({ adj: { ...NO_LOCAL, ...p.v }, preset: p.id })}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="tool-label">Pincel</div>
        <div className="btn-row">
          <button className={`btn small ${!st.erase ? 'primary' : ''}`} onClick={() => useBrush.setState({ erase: false })}>
            <BrushIcon size={13} /> Pintar
          </button>
          <button className={`btn small ${st.erase ? 'primary' : ''}`} onClick={() => useBrush.setState({ erase: true })}>
            <Eraser size={13} /> Borrar
          </button>
          <button className={`icon-btn ${st.showMask ? 'active' : ''}`} title="Ver dónde has pintado" onClick={() => useBrush.setState({ showMask: !st.showMask })}>
            <Eye size={16} />
          </button>
          <button className="icon-btn" title="Borrar todo lo pintado" disabled={!st.painted} onClick={clearMask}>
            <Trash2 size={16} />
          </button>
        </div>
        <Slider label="Tamaño" value={st.size} min={1} max={40} onChange={(v) => useBrush.setState({ size: v })} />
        <Slider label="Dureza" value={st.hardness} min={0} max={100} onChange={(v) => useBrush.setState({ hardness: v })} />
        <div className="tool-label">Ajuste</div>
        <Slider label="Exposición" value={st.adj.exposure} min={-100} max={100} onChange={(v) => setAdj({ exposure: v })} />
        <Slider label="Contraste" value={st.adj.contrast} min={-100} max={100} onChange={(v) => setAdj({ contrast: v })} />
        <Slider label="Saturación" value={st.adj.saturation} min={-100} max={100} onChange={(v) => setAdj({ saturation: v })} />
        <Slider label="Temperatura" value={st.adj.temp} min={-100} max={100} onChange={(v) => setAdj({ temp: v })} />
        <Slider label="Sombras" value={st.adj.shadows} min={-100} max={100} onChange={(v) => setAdj({ shadows: v })} />
        <p className="hint">Pinta en la foto donde quieras el cambio. Los controles se pueden mover después de pintar.</p>
      </div>
      <ToolFooter busy={busy} disabled={!st.painted} onApply={() => apply()} />
    </>
  );
}

/** The picture with the brush, over the whole viewer. */
export function BrushOverlay() {
  const st = useBrush();
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [ptr, setPtr] = useState<{ x: number; y: number } | null>(null);
  const painting = useRef<{ last: { x: number; y: number } } | null>(null);
  const out = useRef<{ canvas: HTMLCanvasElement; img: ImageData } | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pad = 20;
  const bw = base?.canvas.width ?? 1;
  const bh = base?.canvas.height ?? 1;
  const scale = size.w ? Math.min((size.w - pad * 2) / bw, (size.h - pad * 2) / bh) : 1;
  const ox = (size.w - bw * scale) / 2;
  const oy = (size.h - bh * scale) / 2;

  // redraw (at most once per frame)
  const raf = useRef(0);
  const draw = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const c = cv.current;
      if (!c || !base || !mask || !size.w) return;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(size.w * dpr)) c.width = Math.round(size.w * dpr);
      if (c.height !== Math.round(size.h * dpr)) c.height = Math.round(size.h * dpr);
      const ctx = c.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.w, size.h);
      if (!out.current || out.current.canvas.width !== bw || out.current.canvas.height !== bh) {
        const oc = newCanvas(bw, bh);
        out.current = { canvas: oc, img: new ImageData(bw, bh) };
      }
      const md = mask.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, bw, bh).data;
      applyLocal(base.data, md, useBrush.getState().adj, out.current.img.data);
      out.current.canvas.getContext('2d')!.putImageData(out.current.img, 0, 0);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(out.current.canvas, ox, oy, bw * scale, bh * scale);
      if (useBrush.getState().showMask) {
        ctx.save();
        ctx.globalAlpha = 0.55;
        const tint = newCanvas(bw, bh);
        const tctx = tint.getContext('2d')!;
        tctx.drawImage(mask, 0, 0);
        tctx.globalCompositeOperation = 'source-in';
        tctx.fillStyle = '#ff3b6b';
        tctx.fillRect(0, 0, bw, bh);
        ctx.drawImage(tint, ox, oy, bw * scale, bh * scale);
        ctx.restore();
      }
    });
  };
  useEffect(draw); // after every render (adjustments, size, mask version…)

  const toPic = (e: React.PointerEvent) => {
    const b = wrap.current!.getBoundingClientRect();
    return { x: (e.clientX - b.left - ox) / scale, y: (e.clientY - b.top - oy) / scale, sx: e.clientX - b.left, sy: e.clientY - b.top };
  };
  const stamp = (x: number, y: number) => {
    if (!mask) return;
    const s = useBrush.getState();
    const r = (Math.min(bw, bh) * s.size) / 200;
    const ctx = mask.getContext('2d')!;
    ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const hard = Math.min(0.98, s.hardness / 100);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(hard, 'rgba(255,255,255,0.9)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  const line = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const s = useBrush.getState();
    const r = (Math.min(bw, bh) * s.size) / 200;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, r * 0.25)));
    for (let i = 1; i <= n; i++) stamp(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n);
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !mask) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toPic(e);
    stamp(p.x, p.y);
    painting.current = { last: p };
    useBrush.setState((s) => ({ v: s.v + 1, painted: s.painted || !s.erase }));
  };
  const onMove = (e: React.PointerEvent) => {
    const p = toPic(e);
    setPtr({ x: p.sx, y: p.sy });
    if (!painting.current) return;
    line(painting.current.last, p);
    painting.current.last = p;
    useBrush.setState((s) => ({ v: s.v + 1, painted: s.painted || !s.erase }));
  };
  const onUp = () => (painting.current = null);
  const ring = (Math.min(bw, bh) * st.size * scale) / 100;
  return (
    <div ref={wrap} className="photo-overlay brush-overlay" data-testid="brush-overlay" data-loupe onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerLeave={() => setPtr(null)}>
      <canvas ref={cv} style={{ width: size.w, height: size.h }} />
      {ptr && <span className="brush-ring" style={{ left: ptr.x, top: ptr.y, width: ring, height: ring }} />}
    </div>
  );
}
