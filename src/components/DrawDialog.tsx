import { useEffect, useRef, useState } from 'react';
import { Eraser, Highlighter, PenLine, RotateCcw, Sparkle, Stamp, Trash2, Type, X } from 'lucide-react';
import Range from './Range';
import { useEditor } from '../store/editor';
import { importFile } from '../lib/media';

let openFn: (() => void) | null = null;
/** "Pincel": draw on the picture; the drawing becomes its own layer (a transparent picture the size of the canvas). */
export function openDraw() {
  openFn?.();
}

type Brush = 'pen' | 'neon' | 'marker' | 'stamp' | 'text' | 'eraser';
const BRUSHES: { id: Brush; label: string; icon: React.ReactNode }[] = [
  { id: 'pen', label: 'Simple', icon: <PenLine size={14} /> },
  { id: 'neon', label: 'Neón', icon: <Sparkle size={14} /> },
  { id: 'marker', label: 'Rotulador', icon: <Highlighter size={14} /> },
  { id: 'stamp', label: 'Patrón', icon: <Stamp size={14} /> },
  { id: 'text', label: 'Texto', icon: <Type size={14} /> },
  { id: 'eraser', label: 'Goma', icon: <Eraser size={14} /> },
];
const COLORS = ['#ffffff', '#000000', '#ff4d6d', '#ff2d2d', '#ff9f1c', '#ffd60a', '#2ec4b6', '#3a86ff', '#8338ec', '#ff70a6', '#70e000'];
const STAMPS = ['❤️', '⭐', '✨', '🌸', '🦋', '🔥', '⚽', '🎉', '💎', '🌈', '👑', '😂'];

export default function DrawDialog() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    openFn = () => setOpen(true);
    return () => {
      openFn = null;
    };
  }, []);
  return open ? <DrawEditor onClose={() => setOpen(false)} /> : null;
}

function DrawEditor({ onClose }: { onClose: () => void }) {
  const settings = useEditor((s) => s.settings);
  const W = settings.width;
  const H = settings.height;
  const [brush, setBrush] = useState<Brush>('pen');
  const [color, setColor] = useState('#ff4d6d');
  const [size, setSize] = useState(16);
  const [stamp, setStamp] = useState(STAMPS[0]);
  const [text, setText] = useState('Leo');
  const [drawn, setDrawn] = useState(false);
  const [busy, setBusy] = useState(false);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef<HTMLCanvasElement>(null);
  const history = useRef<ImageData[]>([]);
  const drag = useRef<{ x: number; y: number; dist: number; ti: number } | null>(null);

  // the picture as it is now (the viewer's frame), under the drawing
  useEffect(() => {
    const bg = bgRef.current!;
    bg.width = inkRef.current!.width = W;
    bg.height = inkRef.current!.height = H;
    const view = document.querySelector<HTMLCanvasElement>('.canvas-wrap canvas');
    const ctx = bg.getContext('2d')!;
    if (view?.width) ctx.drawImage(view, 0, 0, W, H);
    else {
      ctx.fillStyle = settings.background;
      ctx.fillRect(0, 0, W, H);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const k = () => W / inkRef.current!.getBoundingClientRect().width;
  const point = (e: React.PointerEvent) => {
    const r = inkRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) * k(), y: (e.clientY - r.top) * k() };
  };
  const ictx = () => inkRef.current!.getContext('2d', { willReadFrequently: true })!;
  const px = () => (size / 400) * Math.max(W, H); // size slider → pixels of the picture

  const segment = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const ctx = ictx();
    const d = drag.current!;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const w = px();
    if (brush === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = w * 1.6;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x + 0.01, b.y);
      ctx.stroke();
    } else if (brush === 'pen' || brush === 'marker') {
      ctx.strokeStyle = color;
      ctx.lineWidth = brush === 'marker' ? w * 2.2 : w;
      if (brush === 'marker') ctx.lineCap = 'square';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x + 0.01, b.y);
      ctx.stroke();
    } else if (brush === 'neon') {
      ctx.strokeStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = w * 1.6;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x + 0.01, b.y);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = w * 0.35;
      ctx.stroke();
    } else {
      // stamps / letters spaced along the stroke
      const gap = brush === 'stamp' ? w * 2.2 : w * 1.15;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      let t = d.dist === 0 && len === 0 ? 0 : gap - (d.dist % gap);
      if (d.dist === 0) t = 0;
      for (; t <= len; t += gap) {
        const x = a.x + Math.cos(ang) * t;
        const y = a.y + Math.sin(ang) * t;
        ctx.save();
        ctx.translate(x, y);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (brush === 'stamp') {
          ctx.font = `${Math.round(w * 2)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
          ctx.fillText(stamp, 0, 0);
        } else {
          const chars = [...(text || 'Leo'), ' '];
          ctx.rotate(ang);
          ctx.font = `bold ${Math.round(w * 1.4)}px Montserrat, sans-serif`;
          ctx.fillStyle = color;
          ctx.fillText(chars[d.ti % chars.length], 0, 0);
          d.ti++;
        }
        ctx.restore();
      }
      d.dist += len;
    }
    ctx.restore();
  };

  const down = (e: React.PointerEvent) => {
    if (busy) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    history.current.push(ictx().getImageData(0, 0, W, H));
    if (history.current.length > 15) history.current.shift();
    const p = point(e);
    drag.current = { ...p, dist: 0, ti: 0 };
    segment(p, p);
    setDrawn(true);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    segment(d, p);
    d.x = p.x;
    d.y = p.y;
  };
  const up = () => {
    drag.current = null;
  };
  const undo = () => {
    const prev = history.current.pop();
    if (prev) ictx().putImageData(prev, 0, 0);
    setDrawn(history.current.length > 0);
  };
  const clear = () => {
    history.current.push(ictx().getImageData(0, 0, W, H));
    ictx().clearRect(0, 0, W, H);
    setDrawn(false);
  };

  const apply = async () => {
    setBusy(true);
    try {
      const blob = await new Promise<Blob>((r) => inkRef.current!.toBlob((b) => r(b!), 'image/png'));
      const item = await importFile(new File([blob], 'Dibujo.png', { type: 'image/png' }));
      item.generated = true;
      const st = useEditor.getState();
      st.addMedia(item);
      // the drawing is exactly the canvas' size: at 100 % it covers it, so every stroke stays where it was drawn
      st.addMediaClips([item.id], { overlay: true, start: st.time });
      st.setStatus('Dibujo añadido como capa');
      onClose();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo añadir el dibujo');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal erase-modal draw-modal" data-testid="draw-dialog">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>Pincel</h3>
          <div style={{ flex: 'none' }}>
            <button className="icon-btn" onClick={onClose} title="Cerrar">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="chips erase-modes">
          {BRUSHES.map((b) => (
            <button key={b.id} className={`chip ${brush === b.id ? 'active' : ''}`} data-brush={b.id} onClick={() => setBrush(b.id)}>
              {b.icon} {b.label}
            </button>
          ))}
        </div>
        <div className="erase-stage">
          <canvas ref={bgRef} className="erase-view" />
          <canvas ref={inkRef} className="draw-ink" data-testid="draw-ink" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        </div>
        <div className="erase-tools">
          {brush !== 'eraser' && brush !== 'stamp' && (
            <div className="canvas-bg-swatches">
              {COLORS.map((c) => (
                <button key={c} className={`te-swatch sm ${color === c ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => setColor(c)} />
              ))}
              <label className="te-swatch sm canvas-bg-pick" title="Otro color">
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
              </label>
            </div>
          )}
          {brush === 'stamp' && (
            <div className="draw-stamps">
              {STAMPS.map((s) => (
                <button key={s} className={stamp === s ? 'on' : ''} onClick={() => setStamp(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
          {brush === 'text' && <input className="draw-text" value={text} maxLength={40} onChange={(e) => setText(e.target.value)} placeholder="Escribe el texto del trazo" translate="no" />}
          <label className="erase-size">
            <span>Tamaño</span>
            <Range min={2} max={60} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <button className="icon-btn" title="Deshacer trazo" onClick={undo}>
            <RotateCcw size={16} />
          </button>
          <button className="icon-btn" title="Borrar todo lo dibujado" onClick={clear}>
            <Trash2 size={16} />
          </button>
        </div>
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <button className="btn block" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn primary block" data-testid="draw-apply" disabled={!drawn || busy} onClick={() => void apply()}>
            {busy ? 'Guardando…' : 'Añadir dibujo'}
          </button>
        </div>
      </div>
    </div>
  );
}
