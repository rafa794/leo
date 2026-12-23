import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Brush as BrushIcon, Eraser, Eye, Pipette, Redo2, Trash2, Undo2 } from 'lucide-react';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { closePhotoTool } from '../../lib/photoEdit';
import { PaintMask } from '../../lib/paintMask';
import { useBack } from '../../lib/backButton';
import { hexRgb, recolor, sampleColor, selectColor, type RGB } from '../../lib/recolor';
import { newCanvas } from '../../lib/canvas';
import { Slider } from './Crop';
import { ToolFooter } from './PhotoRail';
import MaskStage, { bakeWithMask, prepareBase, type Base } from './MaskStage';

/**
 * «Cambiar color» (maintainer's choice, 23 Dec 2026): tap the colour on the photo (pinch to zoom first; the loupe
 * shows the spot while the finger is down, the pick is where it lifts) → the area of that colour around the tap is
 * selected (or every pixel of it, «En toda la foto»), tinted while you work; «Añadir» / «Quitar» paint the selection's
 * edges by hand. It takes the new colour naturally (lib/recolor.ts). Every tap / stroke is a step (↶ ↷, back button);
 * leaving the tool keeps the work as a new picture. The old whole-photo shader replace (`adjust.replace`) still
 * renders on projects that have it.
 */

const TARGETS = ['#ff8fb1', '#d6409f', '#e5484d', '#f76b15', '#ffd60a', '#30a46c', '#12a594', '#0090ff', '#8e4ec6', '#8b5a2b', '#1c1c1c', '#ffffff'];

type Mode = 'tap' | 'add' | 'erase';
interface RecolorState {
  clipId: string | null;
  to: string;
  /** how different a colour may be and still be selected, 0…100 */
  range: number;
  /** 0…100 */
  amount: number;
  whole: boolean;
  mode: Mode;
  /** brush diameter, % of the picture's short side */
  size: number;
  showMask: boolean;
  /** the colour picked last (what turns into `to`) */
  from: RGB | null;
  v: number;
}
const useRecolor = create<RecolorState>(() => ({ clipId: null, to: '#ff8fb1', range: 35, amount: 100, whole: false, mode: 'tap', size: 6, showMask: false, from: null, v: 0 }));
const bump = () => useRecolor.setState((s) => ({ v: s.v + 1 }));

let mask: PaintMask | null = null;
let base: Base | null = null;
/** the last tap, while it is the newest step: «Rango» / «En toda la foto» redo it */
let lastTap: { x: number; y: number; seed: RGB } | null = null;

async function prepare(clip: MediaClip) {
  const b = await prepareBase(clip);
  if (!b || useRecolor.getState().clipId !== clip.id) return;
  base = b;
  mask = new PaintMask(b.canvas.width, b.canvas.height);
  lastTap = null;
  bump();
}

function fill(x: number, y: number, seed: RGB, again: boolean) {
  if (!base || !mask) return;
  const m = mask, w = m.w, h = m.h;
  const { range, whole } = useRecolor.getState();
  const { a, box } = selectColor(base.data, w, h, x, y, seed, range, whole);
  const draw = (ctx: CanvasRenderingContext2D) => {
    if (!box) return { x0: 0, y0: 0, x1: 1, y1: 1 };
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const img = new ImageData(bw, bh);
    const [r, g, b] = m.rgb.split(',').map(Number);
    for (let j = 0; j < bh; j++)
      for (let i = 0; i < bw; i++) {
        const v = a[(box.y0 + j) * w + box.x0 + i];
        if (!v) continue;
        const k = (j * bw + i) * 4;
        img.data[k] = r;
        img.data[k + 1] = g;
        img.data[k + 2] = b;
        img.data[k + 3] = v;
      }
    const tmp = newCanvas(bw, bh);
    tmp.getContext('2d')!.putImageData(img, 0, 0);
    ctx.save();
    ctx.filter = 'blur(1px)'; // no stair-step edge
    ctx.drawImage(tmp, box.x0, box.y0);
    ctx.restore();
    return { x0: box.x0 - 3, y0: box.y0 - 3, x1: box.x1 + 3, y1: box.y1 + 3 };
  };
  if (again) m.redoLast(draw);
  else m.change(draw);
  lastTap = { x, y, seed };
  m.flash();
  bump();
}

const undoStep = () => (mask?.undo(), (lastTap = null), bump());
const redoStep = () => (mask?.redo(), (lastTap = null), bump());
function clearMask() {
  if (!mask || !mask.canUndo) return;
  mask.change((ctx) => (ctx.clearRect(0, 0, mask!.w, mask!.h), null));
  lastTap = null;
  bump();
}

async function applyRecolor(clipId: string) {
  const { from, to, amount } = useRecolor.getState();
  if (!mask || !from || mask.empty()) return;
  const target = hexRgb(to);
  await bakeWithMask(clipId, mask.canvas, (src, m) => recolor(src, m, from, target, amount / 100, src), 'color', 'Color cambiado');
}

export function RecolorPanel({ clip }: { clip: MediaClip }) {
  const st = useRecolor();
  const [busy, setBusy] = useState(false);
  const old = !!useEditor((s) => (s.clips.find((c) => c.id === clip.id) as MediaClip | undefined)?.adjust?.replace);
  useEffect(() => {
    useRecolor.setState({ clipId: clip.id, from: null, mode: 'tap' });
    void prepare(clip);
    return () => {
      useRecolor.setState({ clipId: null });
      mask = null;
      base = null;
      lastTap = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id, clip.mediaId]);
  const steps = { can: () => !!mask?.canUndo, run: undoStep, canRedo: () => !!mask?.canRedo, redo: redoStep };
  useBack(() => (mask?.canUndo ? undoStep() : void closePhotoTool()), steps);
  // «Rango» / «En toda la foto» redo the last tap (at most once a frame while the slider moves)
  const raf = useRef(0);
  const refill = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => lastTap && fill(lastTap.x, lastTap.y, lastTap.seed, true));
  };
  const apply = async () => {
    setBusy(true);
    try {
      await applyRecolor(clip.id);
      closePhotoTool();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo aplicar');
    } finally {
      setBusy(false);
    }
  };
  const has = !!mask?.canUndo && !!st.from;
  return (
    <>
      <div className="tool-body" data-testid="replace-panel">
        <p className="hint" style={{ marginTop: 0 }}>
          {st.mode !== 'tap'
            ? st.mode === 'add'
              ? 'Pinta con un dedo lo que también debe cambiar.'
              : 'Pinta con un dedo lo que no debe cambiar.'
            : st.from
              ? 'Toca otra zona para añadirla, o retoca los bordes con «Añadir» / «Quitar».'
              : 'Toca en la foto el color que quieres cambiar. Pellizca con dos dedos para acercar; con el dedo apoyado verás la lupa y se elige donde lo levantas.'}
        </p>
        <div className="tool-label">Nuevo color</div>
        <div className="canvas-bg-swatches">
          {TARGETS.map((c) => (
            <button key={c} className={`te-swatch ${st.to === c ? 'active' : ''}`} style={{ background: c }} onClick={() => useRecolor.setState({ to: c })} />
          ))}
          <label className="te-swatch canvas-bg-pick" title="Otro color">
            <input type="color" value={st.to} onChange={(e) => useRecolor.setState({ to: e.target.value })} />
          </label>
        </div>
        <div className="btn-row">
          {(
            [
              ['tap', 'Tocar color', <Pipette key="t" size={13} />],
              ['add', 'Añadir', <BrushIcon key="a" size={13} />],
              ['erase', 'Quitar', <Eraser key="e" size={13} />],
            ] as [Mode, string, React.ReactNode][]
          ).map(([m, label, icon]) => (
            <button key={m} className={`btn small ${st.mode === m ? 'primary' : ''}`} data-recolor-mode={m} onClick={() => useRecolor.setState({ mode: m })}>
              {icon} {label}
            </button>
          ))}
        </div>
        <div className="btn-row">
          <button
            className={`chip ${st.whole ? 'active' : ''}`}
            title="Cambia ese color en toda la foto, no solo en la zona que tocas"
            onClick={() => (useRecolor.setState({ whole: !st.whole }), refill())}
          >
            En toda la foto
          </button>
          <span className="spacer" />
          <button className="icon-btn" title="Deshacer" disabled={!mask?.canUndo} onClick={undoStep} data-testid="recolor-undo">
            <Undo2 size={16} />
          </button>
          <button className="icon-btn" title="Rehacer" disabled={!mask?.canRedo} onClick={redoStep}>
            <Redo2 size={16} />
          </button>
          <button className={`icon-btn ${st.showMask ? 'active' : ''}`} title="Ver siempre la zona elegida" onClick={() => useRecolor.setState({ showMask: !st.showMask })}>
            <Eye size={16} />
          </button>
          <button className="icon-btn" title="Empezar de nuevo" disabled={!mask?.canUndo} onClick={clearMask}>
            <Trash2 size={16} />
          </button>
        </div>
        {st.mode === 'tap' ? (
          <Slider label="Rango" value={st.range} min={0} max={100} onChange={(v) => (useRecolor.setState({ range: v }), refill())} />
        ) : (
          <Slider label="Tamaño" value={st.size} min={1} max={30} onChange={(v) => useRecolor.setState({ size: v })} />
        )}
        <Slider label="Intensidad" value={st.amount} min={0} max={100} onChange={(v) => useRecolor.setState({ amount: v })} />
        {old && (
          <button className="btn small" onClick={() => useEditor.getState().updateClip(clip.id, { adjust: { ...clip.adjust, replace: undefined } })}>
            <Undo2 size={13} /> Quitar el cambio de color anterior
          </button>
        )}
      </div>
      <ToolFooter busy={busy} disabled={!has} onApply={() => apply()} />
    </>
  );
}

/** The photo, zoomable, where you tap the colour and touch up the selection. */
export function RecolorOverlay() {
  const st = useRecolor();
  if (!base || !mask) return <div className="photo-overlay" />;
  const from = st.from, to = hexRgb(st.to), amount = st.amount / 100;
  return (
    <MaskStage
      testId="recolor-overlay"
      base={base}
      mask={mask}
      paint={(src, m, out) => (from ? recolor(src, m, from, to, amount, out) : out.set(src))}
      ver={`${st.to}|${st.amount}|${from?.join(',')}`}
      mode={st.mode === 'tap' ? 'tap' : 'paint'}
      size={st.size}
      hard={0.5}
      erase={st.mode === 'erase'}
      tint={st.showMask}
      onTap={(x, y) => {
        const seed = sampleColor(base!.data, mask!.w, mask!.h, x, y);
        useRecolor.setState({ from: seed });
        fill(x, y, seed, false);
      }}
      onStroke={() => ((lastTap = null), bump())}
    />
  );
}
