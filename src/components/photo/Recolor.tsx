import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { ArrowRight, Brush as BrushIcon, Eraser, Globe, Pipette, RotateCcw, SlidersHorizontal, Target, Undo2 } from 'lucide-react';
import { useCompact } from '../../store/layout';
import CustomColours, { ColourButton } from '../ColourPicker';
import { Tile, TileRow, ToolSlider } from '../../mobile/Tiles';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { closePhotoTool } from '../../lib/photoEdit';
import { PaintMask } from '../../lib/paintMask';
import { toolStepsChanged, useBack } from '../../lib/backButton';
import { hexRgb, recolor, sampleColor, selectColor, type RGB } from '../../lib/recolor';
import { newCanvas } from '../../lib/canvas';
import { Slider } from './Crop';
import { ToolFooter } from './PhotoRail';
import MaskStage, { bakeWithMask, prepareBase, type Base } from './MaskStage';

/**
 * «Cambiar color» (maintainer's choice, 23 Dec 2026), two clear steps:
 *  1. «¿Qué quieres cambiar?»: tap the photo (pinch to zoom first; the loupe shows the spot while the finger is down,
 *     the pick is where it lifts) → the area of that colour is marked pink (or every pixel of it, «En toda la foto»);
 *     nothing changes colour yet. «Retocar zona» opens Añadir / Quitar brushes for the edges.
 *  2. «Nuevo color»: a swatch, any colour, or the eyedropper (next tap on the photo) → the zone takes it naturally
 *     (lib/recolor.ts).
 * Every tap / stroke is a step on the editor's main ↶ ↷ (no second undo in the panel) and the back button; leaving
 * the tool keeps the work as a new picture. The old whole-photo shader replace (`adjust.replace`) still renders.
 */

const TARGETS = ['#ff8fb1', '#d6409f', '#e5484d', '#f76b15', '#ffd60a', '#30a46c', '#12a594', '#0090ff', '#8e4ec6', '#8b5a2b', '#1c1c1c', '#ffffff'];

/** tap = choose the zone; pickTo = the next tap takes the new colour from the photo */
type Mode = 'tap' | 'add' | 'erase' | 'pickTo';
interface RecolorState {
  clipId: string | null;
  /** the new colour; null until chosen (step 2) */
  to: string | null;
  /** the Añadir / Quitar brushes are shown */
  retouch: boolean;
  /** how different a colour may be and still be selected, 0…100 */
  range: number;
  /** 0…100 */
  amount: number;
  whole: boolean;
  mode: Mode;
  /** brush diameter, % of the picture's short side */
  size: number;
  /** the colour picked last (what turns into `to`) */
  from: RGB | null;
  v: number;
}
const useRecolor = create<RecolorState>(() => ({ clipId: null, to: null, retouch: false, range: 35, amount: 100, whole: false, mode: 'tap', size: 6, from: null, v: 0 }));
const bump = () => (useRecolor.setState((s) => ({ v: s.v + 1 })), toolStepsChanged());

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
  if (!mask || !from || !to || mask.empty()) return;
  const target = hexRgb(to);
  await bakeWithMask(clipId, mask.canvas, (src, m) => recolor(src, m, from, target, amount / 100, src), 'color', 'Color cambiado');
}

const toHex = (c: RGB) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

export function RecolorPanel({ clip }: { clip: MediaClip }) {
  const st = useRecolor();
  const [busy, setBusy] = useState(false);
  const old = !!useEditor((s) => (s.clips.find((c) => c.id === clip.id) as MediaClip | undefined)?.adjust?.replace);
  useEffect(() => {
    useRecolor.setState({ clipId: clip.id, from: null, to: null, mode: 'tap', retouch: false });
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
  const zone = !!mask?.canUndo && !!st.from;
  const setMode = (m: Mode) => useRecolor.setState({ mode: st.mode === m ? 'tap' : m });
  const compact = useCompact();
  const [pick, setPick] = useState<'range' | 'amount' | 'size'>('range');
  if (compact) {
    // phones (his choice of the proposal, 23 Dec 2026): «De» (what was tapped) → «A» (big colour circles, live on the
    // photo), ONE slider, tiles for the rest; no «Tomar de la foto», no «Quitar» (↶ does it), no small print
    const slider =
      pick === 'amount'
        ? <ToolSlider label="Intensidad" value={st.amount} min={0} max={100} snaps={[]} onChange={(v) => useRecolor.setState({ amount: v })} />
        : pick === 'size'
          ? <ToolSlider label="Tamaño del pincel" value={st.size} min={1} max={30} snaps={[]} onChange={(v) => useRecolor.setState({ size: v })} />
          : <ToolSlider label="Alcance" value={st.range} min={0} max={100} snaps={[]} onChange={(v) => (useRecolor.setState({ range: v }), refill())} />;
    return (
      <>
        <div className="tool-body m-recolor" data-testid="replace-panel">
          <div className="m-rc-row">
            <div className="m-rc-from">
              <span className={`m-rc-sw ${st.from ? '' : 'empty'}`} style={st.from ? { background: toHex(st.from) } : undefined}>{st.from ? null : '?'}</span>
              <small>De</small>
            </div>
            <ArrowRight className="m-rc-arrow" size={20} />
            <div className={`m-rc-pal ${zone ? '' : 'off'}`}>
              {TARGETS.map((c) => (
                <button key={c} className={`m-rc-c ${st.to === c ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => useRecolor.setState({ to: c, mode: 'tap' })} />
              ))}
              {/* Leo's own picker (spectrum + the colours picked before), not Android's grey dialog (Rafa, 23 Dec 2026) */}
              <CustomColours store="recolor" current={st.to ?? undefined} cls="m-rc-c" swatch={(c) => <span className="m-rc-fill" style={{ background: c }} />} onPick={(c) => useRecolor.setState({ to: c, mode: 'tap' })} />
            </div>
          </div>
          {zone && (
            <>
              {slider}
              <TileRow start>
                <Tile icon={<Target />} label="Alcance" on={pick === 'range'} onClick={() => setPick('range')} />
                <Tile icon={<SlidersHorizontal />} label="Intensidad" on={pick === 'amount'} disabled={!st.to} onClick={() => setPick('amount')} />
                <Tile icon={<Globe />} label="Toda la foto" on={st.whole} onClick={() => (useRecolor.setState({ whole: !st.whole }), refill())} />
                <Tile icon={<BrushIcon />} label="Añadir" on={st.mode === 'add'} onClick={() => (setMode('add'), setPick('size'))} />
                <Tile icon={<Eraser />} label="Quitar zona" on={st.mode === 'erase'} onClick={() => (setMode('erase'), setPick('size'))} />
                <Tile icon={<RotateCcw />} label="De nuevo" onClick={clearMask} />
                {old && <Tile icon={<Undo2 />} label="Cambio antiguo" onClick={() => useEditor.getState().updateClip(clip.id, { adjust: { ...clip.adjust, replace: undefined } })} />}
              </TileRow>
            </>
          )}
        </div>
        <ToolFooter busy={busy} disabled={!zone || !st.to} onApply={() => apply()} />
      </>
    );
  }
  return (
    <>
      <div className="tool-body" data-testid="replace-panel">
        <div className="tool-label">1. ¿Qué quieres cambiar?</div>
        <div className="btn-row">
          {st.from && <span className="te-swatch" style={{ background: toHex(st.from) }} title="Color elegido" />}
          <p className="hint" style={{ margin: 0, flex: 1 }}>
            {st.mode === 'add'
              ? 'Pinta lo que también debe cambiar.'
              : st.mode === 'erase'
                ? 'Pinta lo que no debe cambiar.'
                : st.mode === 'pickTo'
                  ? 'Toca en la foto el color nuevo.'
                  : zone
                    ? 'Marcado en rosa. Toca otra zona para añadirla.'
                    : 'Toca en la foto lo que quieres cambiar. Pellizca con dos dedos para acercar.'}
          </p>
        </div>
        {zone && (
          <>
            <div className="btn-row">
              <button className={`chip ${st.whole ? 'active' : ''}`} title="Ese color en toda la foto, no solo en la zona tocada" onClick={() => (useRecolor.setState({ whole: !st.whole }), refill())}>
                En toda la foto
              </button>
              <button className={`chip ${st.retouch ? 'active' : ''}`} onClick={() => useRecolor.setState({ retouch: !st.retouch, mode: 'tap' })}>
                Retocar zona
              </button>
              <span className="spacer" />
              <button className="icon-btn" title="Empezar de nuevo" onClick={clearMask}>
                <RotateCcw size={16} />
              </button>
            </div>
            <Slider label="Rango" value={st.range} min={0} max={100} onChange={(v) => (useRecolor.setState({ range: v }), refill())} />
            {st.retouch && (
              <>
                <div className="btn-row">
                  <button className={`btn small ${st.mode === 'add' ? 'primary' : ''}`} data-recolor-mode="add" onClick={() => setMode('add')}>
                    <BrushIcon size={13} /> Añadir
                  </button>
                  <button className={`btn small ${st.mode === 'erase' ? 'primary' : ''}`} data-recolor-mode="erase" onClick={() => setMode('erase')}>
                    <Eraser size={13} /> Quitar
                  </button>
                </div>
                <Slider label="Tamaño" value={st.size} min={1} max={30} onChange={(v) => useRecolor.setState({ size: v })} />
              </>
            )}
          </>
        )}
        <div className="tool-label">2. Nuevo color</div>
        <div className="canvas-bg-swatches">
          <button className={`te-swatch canvas-bg-pick ${st.mode === 'pickTo' ? 'active' : ''}`} title="Tomar el color de la foto" data-recolor-mode="pickTo" onClick={() => setMode('pickTo')}>
            <Pipette size={14} />
          </button>
          {TARGETS.map((c) => (
            <button key={c} className={`te-swatch ${st.to === c ? 'active' : ''}`} style={{ background: c }} onClick={() => useRecolor.setState({ to: c, mode: st.mode === 'pickTo' ? 'tap' : st.mode })} />
          ))}
          <ColourButton className="te-swatch canvas-bg-pick" style={st.to && !TARGETS.includes(st.to) ? { background: st.to } : undefined} value={st.to ?? '#ff8fb1'} onChange={(c) => useRecolor.setState({ to: c })} />
        </div>
        {st.to && <Slider label="Intensidad" value={st.amount} min={0} max={100} onChange={(v) => useRecolor.setState({ amount: v })} />}
        {old && (
          <button className="btn small" onClick={() => useEditor.getState().updateClip(clip.id, { adjust: { ...clip.adjust, replace: undefined } })}>
            <Undo2 size={13} /> Quitar el cambio de color anterior
          </button>
        )}
      </div>
      <ToolFooter busy={busy} disabled={!zone || !st.to} onApply={() => apply()} />
    </>
  );
}

/** The photo, zoomable: tap the zone, touch it up, or take the new colour. */
export function RecolorOverlay() {
  const st = useRecolor();
  const compact = useCompact();
  // not ready (or the panel already closed): nothing over the photo — an empty opaque cover left the viewer black
  // for good when the tool stayed «open» without its panel (many effects + undo on the phone, 25 Dec)
  if (!base || !mask) return null;
  const from = st.from, to = st.to ? hexRgb(st.to) : null, amount = st.amount / 100;
  return (
    <MaskStage
      testId="recolor-overlay"
      base={base}
      mask={mask}
      paint={(src, m, out) => (from && to ? recolor(src, m, from, to, amount, out) : out.set(src))}
      ver={`${st.to}|${st.amount}|${from?.join(',')}`}
      mode={st.mode === 'add' || st.mode === 'erase' ? 'paint' : 'tap'}
      size={st.size}
      hard={0.5}
      erase={st.mode === 'erase'}
      tint={!to}
      onTap={(x, y) => {
        const seed = sampleColor(base!.data, mask!.w, mask!.h, x, y);
        if (useRecolor.getState().mode === 'pickTo') return useRecolor.setState({ to: toHex(seed), mode: 'tap' });
        useRecolor.setState({ from: seed });
        fill(x, y, seed, false);
      }}
      onStroke={() => ((lastTap = null), bump())}
    >
      {compact && !st.from && <span className="m-rc-coach">Toca la camiseta, el cielo… · pellizca para acercar</span>}
    </MaskStage>
  );
}
