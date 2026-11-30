import { useEffect, useRef, useState } from 'react';
import { Eye, Hand, Minimize2, Maximize2, RotateCcw, RotateCw, Undo2, Eraser, X } from 'lucide-react';
import Range from './Range';
import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { replacePicture, sourceFrame } from '../lib/objectRemoval';
import { Liquify, type LiquifyTool } from '../lib/liquify';

let openFn: ((clipId: string) => void) | null = null;
/** "Remodelar" (liquify): push / twirl / shrink / enlarge parts of a photo with the finger. */
export function openLiquify(clipId: string) {
  openFn?.(clipId);
}

const TOOLS: { id: LiquifyTool; label: string; icon: React.ReactNode }[] = [
  { id: 'push', label: 'Deformar', icon: <Hand size={14} /> },
  { id: 'twirlL', label: 'Girar a la izquierda', icon: <RotateCcw size={14} /> },
  { id: 'twirlR', label: 'Girar a la derecha', icon: <RotateCw size={14} /> },
  { id: 'pinch', label: 'Reducir', icon: <Minimize2 size={14} /> },
  { id: 'bloat', label: 'Aumentar', icon: <Maximize2 size={14} /> },
  { id: 'restore', label: 'Restaurar', icon: <Eraser size={14} /> },
];

export default function LiquifyDialog() {
  const [clipId, setClipId] = useState<string | null>(null);
  useEffect(() => {
    openFn = (id) => setClipId(id);
    return () => {
      openFn = null;
    };
  }, []);
  return clipId ? <LiquifyEditor key={clipId} clipId={clipId} onClose={() => setClipId(null)} /> : null;
}

function LiquifyEditor({ clipId, onClose }: { clipId: string; onClose: () => void }) {
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const [tool, setTool] = useState<LiquifyTool>('push');
  const [size, setSize] = useState(30);
  const [strength, setStrength] = useState(50);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [compare, setCompare] = useState(false);
  const fullRef = useRef<HTMLCanvasElement | null>(null);
  const smallRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const liq = useRef<Liquify | null>(null);
  const undoStack = useRef<ReturnType<Liquify['snapshot']>[]>([]);
  const finger = useRef<{ x: number; y: number; px: number; py: number; down: boolean }>({ x: 0, y: 0, px: 0, py: 0, down: false });
  const raf = useRef(0);

  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    sourceFrame(clip, media, useEditor.getState().time).then((full) => {
      if (!alive) return;
      fullRef.current = full;
      const k = Math.min(1, 1280 / Math.max(full.width, full.height));
      const small = document.createElement('canvas');
      small.width = Math.round(full.width * k);
      small.height = Math.round(full.height * k);
      small.getContext('2d')!.drawImage(full, 0, 0, small.width, small.height);
      smallRef.current = small;
      liq.current = new Liquify(full.width, full.height);
      draw();
      setReady(true);
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const draw = (plain = false) => {
    const small = smallRef.current;
    const view = viewRef.current;
    const l = liq.current;
    if (!small || !view || !l) return;
    if (plain) {
      view.width = small.width;
      view.height = small.height;
      view.getContext('2d')!.drawImage(small, 0, 0);
    } else l.render(small, view, small.width / l.w);
  };
  useEffect(() => draw(compare), [compare]); // eslint-disable-line react-hooks/exhaustive-deps

  const toImage = (e: React.PointerEvent) => {
    const r = viewRef.current!.getBoundingClientRect();
    const k = fullRef.current!.width / r.width;
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const radius = () => (size / 100) * 0.25 * Math.max(fullRef.current!.width, fullRef.current!.height);

  // twirl / pinch / bloat / restore keep acting while the finger rests: one dab per frame
  const loop = () => {
    const f = finger.current;
    const l = liq.current;
    if (!f.down || !l) return;
    if (tool !== 'push') {
      l.stroke(tool, f.x, f.y, f.x, f.y, radius(), strength / 100);
      draw();
    }
    raf.current = requestAnimationFrame(loop);
  };

  const down = (e: React.PointerEvent) => {
    if (!ready || busy) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    undoStack.current.push(liq.current!.snapshot());
    if (undoStack.current.length > 20) undoStack.current.shift();
    const p = toImage(e);
    finger.current = { x: p.x, y: p.y, px: p.x, py: p.y, down: true };
    setChanged(true);
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  };
  const move = (e: React.PointerEvent) => {
    const f = finger.current;
    if (!f.down) return;
    const p = toImage(e);
    f.px = f.x;
    f.py = f.y;
    f.x = p.x;
    f.y = p.y;
    liq.current!.stroke(tool, f.x, f.y, f.px, f.py, radius(), strength / 100);
    draw();
  };
  const up = () => {
    finger.current.down = false;
    cancelAnimationFrame(raf.current);
  };
  const undo = () => {
    const s = undoStack.current.pop();
    if (s) liq.current!.restore(s);
    setChanged(undoStack.current.length > 0);
    draw();
  };

  const apply = async () => {
    if (!clip || !media || !fullRef.current || !liq.current) return;
    setBusy(true);
    try {
      const out = document.createElement('canvas');
      liq.current.render(fullRef.current, out, 1);
      await replacePicture(clip.id, media, out, 'remodelada', 'Remodelado aplicado');
      onClose();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo aplicar');
      setBusy(false);
    }
  };

  if (!clip || !media) return null;
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal erase-modal" data-testid="liquify">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>Remodelar</h3>
          <div style={{ flex: 'none', display: 'flex', gap: 4 }}>
            <button className={`icon-btn ${compare ? 'active' : ''}`} title="Mantén pulsado para ver la foto original" onPointerDown={() => setCompare(true)} onPointerUp={() => setCompare(false)} onPointerLeave={() => setCompare(false)}>
              <Eye size={18} />
            </button>
            <button className="icon-btn" onClick={onClose} title="Cerrar" disabled={busy}>
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="chips erase-modes">
          {TOOLS.map((t) => (
            <button key={t.id} className={`chip ${tool === t.id ? 'active' : ''}`} data-liquify={t.id} onClick={() => setTool(t.id)}>
              {t.icon} {t.label}
            </button>
          ))}
        </div>
        <p className="hint" style={{ marginTop: 4 }}>
          {tool === 'push' ? 'Arrastra para empujar la imagen.' : tool === 'restore' ? 'Pasa el pincel para deshacer en esa zona.' : 'Mantén pulsado: cuanto más tiempo, más efecto.'}
        </p>
        <div className="erase-stage">
          <canvas ref={viewRef} className="erase-view draw-ink" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
          {!ready && <div className="erase-loading">Cargando imagen…</div>}
        </div>
        <div className="erase-tools">
          <label className="erase-size">
            <span>Tamaño</span>
            <Range min={5} max={100} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <label className="erase-size">
            <span>Intensidad</span>
            <Range min={5} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
          </label>
          <button className="icon-btn" title="Deshacer" onClick={undo} disabled={!changed}>
            <Undo2 size={16} />
          </button>
        </div>
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <button className="btn block" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button className="btn primary block" data-testid="liquify-apply" disabled={!changed || busy} onClick={() => void apply()}>
            {busy ? 'Aplicando…' : 'Aplicar'}
          </button>
        </div>
      </div>
    </div>
  );
}
