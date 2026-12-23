import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { Brush as BrushIcon, Eraser, Eye, Redo2, Trash2, Undo2 } from 'lucide-react';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { LOCAL_PRESETS, NO_LOCAL, applyLocal, type LocalAdjust } from '../../lib/localAdjust';
import { closePhotoTool } from '../../lib/photoEdit';
import { PaintMask } from '../../lib/paintMask';
import { useBack } from '../../lib/backButton';
import { Slider } from './Crop';
import { ToolFooter } from './PhotoRail';
import MaskStage, { bakeWithMask, prepareBase, type Base } from './MaskStage';

/**
 * "Pincel de ajustes": paint where the picture should get lighter, darker, warmer, more colourful… (a local
 * adjustment, like "Selectivo" / dodge & burn). The mask is painted on the viewer (photo/MaskStage: pinch to zoom,
 * tint while painting, size ring); every stroke is a step (↶ ↷, back button); leaving the tool bakes a new picture.
 */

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
  /** bumps when the picture / mask are ready or a step changes (re-render) */
  v: number;
}
const useBrush = create<BrushState>(() => ({ clipId: null, adj: { ...NO_LOCAL, exposure: 45 }, preset: 'lighten', size: 8, hardness: 30, erase: false, showMask: false, v: 0 }));
const bump = () => useBrush.setState((s) => ({ v: s.v + 1 }));

// the mask and the picture at preview size, shared by the panel and the viewer
let mask: PaintMask | null = null;
let base: Base | null = null;

async function prepare(clip: MediaClip) {
  const b = await prepareBase(clip);
  if (!b || useBrush.getState().clipId !== clip.id) return;
  base = b;
  mask = new PaintMask(b.canvas.width, b.canvas.height);
  bump();
}

const undoStep = () => (mask?.undo(), bump());
const redoStep = () => (mask?.redo(), bump());
function clearMask() {
  if (!mask || !mask.canUndo) return;
  mask.change((ctx) => (ctx.clearRect(0, 0, mask!.w, mask!.h), null));
  bump();
}

async function applyBrush(clipId: string) {
  if (!mask || mask.empty()) return;
  const adj = useBrush.getState().adj;
  await bakeWithMask(clipId, mask.canvas, (src, m) => applyLocal(src, m, adj, src), 'ajustada', 'Ajuste local aplicado');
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
  // ↶ ↷ / ⌘Z / the back button: one stroke at a time; back with nothing left leaves the tool (keeping the work)
  const steps = { can: () => !!mask?.canUndo, run: undoStep, canRedo: () => !!mask?.canRedo, redo: redoStep };
  useBack(() => (mask?.canUndo ? undoStep() : void closePhotoTool()), steps);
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
          <span className="spacer" />
          <button className="icon-btn" title="Deshacer el último trazo" disabled={!mask?.canUndo} onClick={undoStep} data-testid="brush-undo">
            <Undo2 size={16} />
          </button>
          <button className="icon-btn" title="Rehacer" disabled={!mask?.canRedo} onClick={redoStep} data-testid="brush-redo">
            <Redo2 size={16} />
          </button>
          <button className={`icon-btn ${st.showMask ? 'active' : ''}`} title="Ver siempre dónde has pintado" onClick={() => useBrush.setState({ showMask: !st.showMask })}>
            <Eye size={16} />
          </button>
          <button className="icon-btn" title="Borrar todo lo pintado" disabled={!mask?.canUndo} onClick={clearMask}>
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
        <p className="hint">1. Elige el cambio arriba. 2. Pinta con un dedo sobre la foto (se marca en rosa mientras pintas); pellizca con dos para acercar. 3. Ajusta las barras cuando quieras: cambian todo lo pintado.</p>
      </div>
      <ToolFooter busy={busy} disabled={!mask?.canUndo} onApply={() => apply()} />
    </>
  );
}

/** The picture with the brush, over the whole viewer. */
export function BrushOverlay() {
  const st = useBrush();
  if (!base || !mask) return <div className="photo-overlay" />;
  return (
    <MaskStage
      testId="brush-overlay"
      base={base}
      mask={mask}
      paint={(src, m, out) => applyLocal(src, m, st.adj, out)}
      ver={st.adj}
      mode="paint"
      size={st.size}
      hard={st.hardness / 100}
      erase={st.erase}
      tint={st.showMask}
      onStroke={bump}
    />
  );
}
