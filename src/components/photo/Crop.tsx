import { screenOfUrl } from '../../lib/draftPicture';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { Check, FlipHorizontal2, FlipVertical2, Maximize2, Pencil, RotateCcw, RotateCw, Undo2 } from 'lucide-react';
import { useEditor, MAIN_TRACK } from '../../store/editor';
import type { Geo, MediaClip } from '../../types';
import { fitInside, maxRect, orientedCanvas, orientedSize, towards, warpCanvas, type Rect } from '../../lib/geometry';
import { applyGeometry, closePhotoTool, cropStart, loadPicture } from '../../lib/photoEdit';
import Range from '../Range';
import { useBack } from '../../lib/backButton';
import { ToolFooter } from './PhotoRail';
import { useCompact } from '../../store/layout';
import { LayerHead, Tile, TileRow, ToolSlider } from '../../mobile/Tiles';

/**
 * "Recortar" (photos): the whole picture on the viewer with a crop grid — drag a corner to resize diagonally, a side
 * (or the top / bottom) to cut only that side, inside to move. No sliders: the panel only has shapes and turn /
 * mirror buttons. "Enderezar y perspectiva" is its own tool (same viewer, sliders in its panel). ✓ bakes it
 * (lib/photoEdit.ts applyGeometry): the photo's canvas takes the new shape. Phones use MobileCropBar.
 */

interface CropState {
  clipId: string | null;
  url: string;
  sw: number;
  sh: number;
  geo: Geo;
  /** chosen shape (w / h), null = free */
  aspect: number | null;
  ratio: string;
  /** the box was moved by hand: straightening keeps it (else it follows the biggest box) */
  manual: boolean;
}

const useCrop = create<CropState>(() => ({
  clipId: null,
  url: '',
  sw: 1,
  sh: 1,
  geo: { rot90: 0, flipX: false, flipY: false, angle: 0, pv: 0, ph: 0, rect: { cx: 0, cy: 0, w: 1, h: 1 } },
  aspect: null,
  ratio: 'free',
  manual: false,
}));

const RATIOS: [string, string, number | null][] = [
  ['free', 'Libre', null],
  ['orig', 'Original', -1],
  ['1:1', '1:1', 1],
  ['4:5', '4:5', 4 / 5],
  ['5:4', '5:4', 5 / 4],
  ['3:4', '3:4', 3 / 4],
  ['4:3', '4:3', 4 / 3],
  ['2:3', '2:3', 2 / 3],
  ['3:2', '3:2', 3 / 2],
  ['9:16', '9:16', 9 / 16],
  ['16:9', '16:9', 16 / 9],
];

const osize = (s: CropState) => orientedSize(s.sw, s.sh, s.geo.rot90);

let startKey = '';
/** the box / angle / turn differ from how the tool opened */
const cropChanged = () => JSON.stringify(useCrop.getState().geo) !== startKey;
function startCrop(clip: MediaClip) {
  const start = cropStart(clip);
  if (!start) return false;
  useCrop.setState({ clipId: clip.id, url: start.media.url, sw: start.media.width, sh: start.media.height, geo: start.geo, aspect: null, ratio: 'free', manual: !!clip.cropFrom });
  startKey = JSON.stringify(start.geo);
  return true;
}

const setGeo = (patch: Partial<Geo>, keepRect = false) =>
  useCrop.setState((s) => {
    const geo = { ...s.geo, ...patch };
    const o = orientedSize(s.sw, s.sh, geo.rot90);
    if (!keepRect) geo.rect = s.manual ? fitInside(geo.rect, geo.angle, o.w, o.h) : maxRect(s.aspect ?? geo.rect.w / geo.rect.h, geo.angle, o.w, o.h);
    return { geo };
  });

function chooseRatio(id: string, value: number | null) {
  const s = useCrop.getState();
  const o = osize(s);
  const aspect = value === -1 ? o.w / o.h : value;
  const rect = aspect ? maxRect(aspect, s.geo.angle, o.w, o.h) : maxRect(null, s.geo.angle, o.w, o.h);
  useCrop.setState({ ratio: id, aspect, manual: false, geo: { ...s.geo, rect } });
}

export function turn(dir: 1 | -1) {
  const s = useCrop.getState();
  const r = s.geo.rect;
  const geo = { ...s.geo, rot90: (((s.geo.rot90 + dir) % 4) + 4) % 4, rect: dir === 1 ? { cx: -r.cy, cy: r.cx, w: r.h, h: r.w } : { cx: r.cy, cy: -r.cx, w: r.h, h: r.w } };
  useCrop.setState({ geo, aspect: s.aspect ? 1 / s.aspect : null });
}

export function flip(axis: 'x' | 'y') {
  const s = useCrop.getState();
  const g = { ...s.geo, rect: { ...s.geo.rect } };
  const flipSrcX = (axis === 'x') !== (g.rot90 % 2 === 1);
  if (flipSrcX) g.flipX = !g.flipX;
  else g.flipY = !g.flipY;
  if (axis === 'x') g.rect.cx = -g.rect.cx;
  else g.rect.cy = -g.rect.cy;
  g.angle = -g.angle;
  g.pv = axis === 'y' ? -g.pv : g.pv;
  g.ph = axis === 'x' ? -g.ph : g.ph;
  useCrop.setState({ geo: g });
}

export function reset() {
  const s = useCrop.getState();
  const o = orientedSize(s.sw, s.sh, 0);
  useCrop.setState({ geo: { rot90: 0, flipX: false, flipY: false, angle: 0, pv: 0, ph: 0, rect: { cx: 0, cy: 0, w: o.w, h: o.h } }, aspect: null, ratio: 'free', manual: false });
}

/** Bakes the crop box into the picture and closes the tool. */
async function applyCrop(clipId: string) {
  await applyGeometry(clipId, useCrop.getState().geo);
  closePhotoTool();
}

function useCropFor(clip: MediaClip) {
  useEffect(() => {
    if (useCrop.getState().clipId !== clip.id) startCrop(clip);
    return () => useCrop.setState({ clipId: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);
}

function useApply(clip: MediaClip) {
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    try {
      await applyCrop(clip.id);
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo recortar');
    } finally {
      setBusy(false);
    }
  };
  return { busy, apply };
}

/** The left panel of "Recortar": shapes and turn / mirror buttons, no sliders (the box is dragged on the viewer). */
export function CropPanel({ clip }: { clip: MediaClip }) {
  const st = useCrop();
  useCropFor(clip);
  const { busy, apply } = useApply(clip);
  const isBase = clip.trackId === MAIN_TRACK;
  const g = st.geo;
  const outW = Math.round(g.rect.w);
  const outH = Math.round(g.rect.h);
  return (
    <>
      <div className="tool-body" data-testid="crop-panel">
        <div className="tool-label">Forma</div>
        <div className="ratio-grid">
          {RATIOS.map(([id, label, v]) => (
            <button key={id} className={`ratio ${st.ratio === id ? 'active' : ''}`} data-ratio={id} onClick={() => chooseRatio(id, v)}>
              <i style={ratioIcon(v, osize(st))} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="tool-label">Girar y voltear</div>
        <div className="btn-row">
          <button className="icon-btn" title="Girar 90° a la izquierda" data-crop="left" onClick={() => turn(-1)}>
            <RotateCcw size={17} />
          </button>
          <button className="icon-btn" title="Girar 90° a la derecha" data-crop="right" onClick={() => turn(1)}>
            <RotateCw size={17} />
          </button>
          <button className="icon-btn" title="Voltear en horizontal (espejo)" data-crop="flip-x" onClick={() => flip('x')}>
            <FlipHorizontal2 size={17} />
          </button>
          <button className="icon-btn" title="Voltear en vertical" data-crop="flip-y" onClick={() => flip('y')}>
            <FlipVertical2 size={17} />
          </button>
          <span className="spacer" />
          <button className="btn small" title="Volver a la foto entera, sin girar" onClick={reset}>
            <Undo2 size={13} /> Restablecer
          </button>
        </div>
        <p className="hint">
          {isBase
            ? `Arrastra una esquina para cambiar el tamaño, un lado para recortar solo ese lado, o por dentro para moverlo. La foto quedará de ${outW} × ${outH}.`
            : `Arrastra una esquina para cambiar el tamaño, un lado para recortar solo ese lado, o por dentro para moverlo. Quedará de ${outW} × ${outH}.`}
        </p>
      </div>
      <ToolFooter busy={busy} onApply={() => (cropChanged() ? apply() : undefined)} />
    </>
  );
}

/** Phones (like phone photo editors): ✕ · reset · ✓ and a row of shape tiles; the size is on the box itself. */
const PHONE_RATIOS = ['free', 'orig', '1:1', '4:5', '9:16', '16:9', '3:4', '4:3', '2:3', '3:2', '5:4'];
export function MobileCropBar({ clip }: { clip: MediaClip }) {
  const st = useCrop();
  useCropFor(clip);
  const { busy, apply } = useApply(clip);
  const leave = () => void (cropChanged() ? apply() : closePhotoTool()); // no «Aplicar»: leaving keeps the crop
  useBack(leave);
  return (
    <div className="m-crop-bar" data-testid="m-crop-bar">
      <div className="tool-bar m-dock-head">
        <span className="tdh-side">
          <button className="icon-btn" title="Volver a la foto entera, sin girar" onClick={reset}>
            <RotateCcw size={20} />
          </button>
        </span>
        <b className="tdh-title">Recortar</b>
        <span className="tdh-side end">
          <button className="icon-btn" title="Listo (se guarda)" data-testid="m-crop-cancel" onClick={leave} disabled={busy}>
            <Check size={22} />
          </button>
        </span>
      </div>
      <div className="m-tiles start m-crop-tiles">
        {PHONE_RATIOS.map((id) => {
          const [, label, v] = RATIOS.find((r) => r[0] === id)!;
          return (
            <button key={id} type="button" className={`m-tile ${st.ratio === id ? 'on active' : ''}`} data-ratio={id} onClick={() => chooseRatio(id, v)}>
              <span className="bx"><RatioGlyph id={id} /></span>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** "Enderezar y perspectiva": the same viewer (the box follows the biggest one that fits) with the sliders here. */
const svg = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const PERSPECTIVE = [
  { id: 'angle', label: 'Enderezar', icon: svg(<><path d="M3 16 21 8" /><path d="M3 12h3M10 12h4M18 12h3" /></>) },
  { id: 'pv', label: 'Vertical', icon: svg(<path d="M7 4h10l3 16H4z" />) },
  { id: 'ph', label: 'Horizontal', icon: svg(<path d="M4 7l16-3v16L4 17z" />) },
] as const;

export function StraightenPanel({ clip }: { clip: MediaClip }) {
  const st = useCrop();
  useCropFor(clip);
  const { busy, apply } = useApply(clip);
  const g = st.geo;
  const compact = useCompact();
  const [pick, setPick] = useState<'angle' | 'pv' | 'ph' | null>(null);
  if (compact)
    // phones (Rafa 23 dic 2026): three tiles and ONE slider for the picked one, like «Girar»
    return (
      <div data-testid="straighten-panel">
        {/* one row; a tile opens its own panel with the slider (Rafa 26 dic 2026) */}
        {pick && <LayerHead title={PERSPECTIVE.find((p) => p.id === pick)!.label} onBack={() => setPick(null)} />}
        {!pick ? null : pick === 'angle' ? (
          <ToolSlider label="Enderezar" value={g.angle} shown={`${g.angle.toFixed(1)}°`} min={-45} max={45} step={0.1} onChange={(v) => setGeo({ angle: v })} />
        ) : (
          <ToolSlider
            label={pick === 'pv' ? 'Vertical' : 'Horizontal'}
            value={(pick === 'pv' ? g.pv : g.ph) * 100}
            min={-100}
            max={100}
            onChange={(v) => setGeo(pick === 'pv' ? { pv: v / 100 } : { ph: v / 100 }, true)}
          />
        )}
        {!pick && <TileRow>
          {PERSPECTIVE.map((p) => (
            <Tile key={p.id} icon={p.icon} label={p.label} onClick={() => setPick(p.id)} />
          ))}
          <Tile icon={<RotateCcw />} label="Restablecer" disabled={!g.angle && !g.pv && !g.ph} onClick={() => setGeo({ angle: 0, pv: 0, ph: 0 })} />
        </TileRow>}
        <ToolFooter busy={busy} onApply={() => (cropChanged() ? apply() : undefined)} />
      </div>
    );
  return (
    <>
      <div className="tool-body" data-testid="straighten-panel">
        <Slider label="Enderezar" value={g.angle} min={-45} max={45} step={0.1} unit="°" decimals={1} onChange={(v) => setGeo({ angle: v })} />
        <div className="tool-label">Perspectiva</div>
        <Slider label="Vertical" value={g.pv * 100} min={-100} max={100} onChange={(v) => setGeo({ pv: v / 100 }, true)} />
        <Slider label="Horizontal" value={g.ph * 100} min={-100} max={100} onChange={(v) => setGeo({ ph: v / 100 }, true)} />
        <p className="hint">Doble clic en una barra la vuelve a 0. El recuadro se ajusta solo para que no queden bordes vacíos; luego puedes recortar más con «Recortar».</p>
      </div>
      <ToolFooter busy={busy} onApply={() => (cropChanged() ? apply() : undefined)} />
    </>
  );
}

function ratioIcon(v: number | null, o: { w: number; h: number }) {
  const a = v === -1 ? o.w / o.h : v;
  if (!a) return { width: 16, height: 16, borderStyle: 'dashed' } as const;
  const w = a >= 1 ? 18 : Math.round(18 * a);
  const h = a >= 1 ? Math.round(18 / a) : 18;
  return { width: w, height: h };
}

/** A labelled slider with its number (double click = 0). */
export function Slider({ label, value, min, max, step = 1, unit = '', decimals = 0, onChange, onStart, reset }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; decimals?: number; onChange: (v: number) => void; onStart?: () => void; reset?: number }) {
  return (
    <div className="prop">
      <div className="prop-head">
        <span>{label}</span>
        <b>
          {value.toFixed(decimals)}
          {unit}
        </b>
      </div>
      <Range min={min} max={max} step={step} value={value} snaps={reset !== undefined && reset > min && reset < max ? [reset] : undefined} onPointerDown={onStart} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => onChange(reset ?? (min < 0 ? 0 : min))} />
    </div>
  );
}

/* ---------- the box on the viewer ---------- */

type Drag = { kind: 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'; x0: number; y0: number; r0: Rect };

/** Over the whole viewer while the crop tool is open. */
export function CropOverlay() {
  const st = useCrop();
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const drag = useRef<Drag | null>(null);
  const [cursor, setCursor] = useState('default');

  useEffect(() => {
    let alive = true;
    const screen = st.url ? screenOfUrl(st.url) : null; // (the tool before is still writing it: what is on screen)
    if (screen) setImg(screen);
    else if (st.url) loadPicture(st.url).then((i) => alive && setImg(i)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [st.url]);
  useLayoutEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // the oriented (and warped) picture at screen size: rebuilt when the turn / mirror / perspective change
  const orientedRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const g = st.geo;
  const o = orientedSize(st.sw, st.sh, g.rot90);
  // view: the turned picture fits in the viewer
  const t = (Math.abs(g.angle) * Math.PI) / 180;
  const bbw = o.w * Math.cos(t) + o.h * Math.sin(t);
  const bbh = o.w * Math.sin(t) + o.h * Math.cos(t);
  const pad = 28;
  const scale = size.w && size.h ? Math.min((size.w - pad * 2) / bbw, (size.h - pad * 2) / bbh) : 1;

  useEffect(() => {
    const c = cv.current;
    if (!c || !img || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const key = `${st.url}|${g.rot90}|${g.flipX}|${g.flipY}|${g.pv.toFixed(3)}|${g.ph.toFixed(3)}|${Math.round(scale * 100)}`;
    if (orientedRef.current?.key !== key) {
      const k = Math.min(1, scale * dpr, 1400 / Math.max(st.sw, st.sh));
      orientedRef.current = { key, canvas: warpCanvas(orientedCanvas(img, st.sw, st.sh, g, k), g.pv, g.ph) };
    }
    const oc = orientedRef.current.canvas;
    const cx = size.w / 2;
    const cy = size.h / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((g.angle * Math.PI) / 180);
    ctx.drawImage(oc, (-o.w * scale) / 2, (-o.h * scale) / 2, o.w * scale, o.h * scale);
    ctx.restore();
    // darken everything outside the box
    const r = g.rect;
    const x = cx + (r.cx - r.w / 2) * scale;
    const y = cy + (r.cy - r.h / 2) * scale;
    const w = r.w * scale;
    const h = r.h * scale;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.beginPath();
    ctx.rect(0, 0, size.w, size.h);
    ctx.rect(x, y, w, h);
    ctx.fill('evenodd');
    // grid (thirds; finer while straightening)
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1;
    const n = Math.abs(g.angle) > 0.05 ? 6 : 3;
    ctx.beginPath();
    for (let i = 1; i < n; i++) {
      ctx.moveTo(x + (w * i) / n, y);
      ctx.lineTo(x + (w * i) / n, y + h);
      ctx.moveTo(x, y + (h * i) / n);
      ctx.lineTo(x + w, y + (h * i) / n);
    }
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, y, w, h);
    // corner brackets and side bars
    ctx.lineWidth = 4;
    const L = Math.min(22, w / 3, h / 3);
    ctx.beginPath();
    for (const [px, py, dx, dy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x + w, y + h, -1, -1], [x, y + h, 1, -1]]) {
      ctx.moveTo(px, py + dy * L);
      ctx.lineTo(px, py);
      ctx.lineTo(px + dx * L, py);
    }
    const sb = Math.min(18, w / 4, h / 4);
    ctx.moveTo(x + w / 2 - sb, y);
    ctx.lineTo(x + w / 2 + sb, y);
    ctx.moveTo(x + w / 2 - sb, y + h);
    ctx.lineTo(x + w / 2 + sb, y + h);
    ctx.moveTo(x, y + h / 2 - sb);
    ctx.lineTo(x, y + h / 2 + sb);
    ctx.moveTo(x + w, y + h / 2 - sb);
    ctx.lineTo(x + w, y + h / 2 + sb);
    ctx.stroke();
  }, [img, size, st.url, g, scale, o.w, o.h, st.sw, st.sh]);

  /** which part of the box is under the pointer (screen px) */
  const partAt = (px: number, py: number): Drag['kind'] | null => {
    const r = g.rect;
    const x0 = size.w / 2 + (r.cx - r.w / 2) * scale;
    const y0 = size.h / 2 + (r.cy - r.h / 2) * scale;
    const x1 = x0 + r.w * scale;
    const y1 = y0 + r.h * scale;
    const T = window.matchMedia?.('(pointer: coarse)').matches ? 26 : 14;
    const nearL = Math.abs(px - x0) < T;
    const nearR = Math.abs(px - x1) < T;
    const nearT = Math.abs(py - y0) < T;
    const nearB = Math.abs(py - y1) < T;
    const inX = px > x0 - T && px < x1 + T;
    const inY = py > y0 - T && py < y1 + T;
    if (nearT && nearL) return 'nw';
    if (nearT && nearR) return 'ne';
    if (nearB && nearL) return 'sw';
    if (nearB && nearR) return 'se';
    if (nearT && inX) return 'n';
    if (nearB && inX) return 's';
    if (nearL && inY) return 'w';
    if (nearR && inY) return 'e';
    if (px > x0 && px < x1 && py > y0 && py < y1) return 'move';
    return null;
  };
  const CURSORS: Record<Drag['kind'], string> = { move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };
  const local = (e: React.PointerEvent) => {
    const b = wrap.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const p = local(e);
    const kind = partAt(p.x, p.y);
    if (!kind) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind, x0: p.x, y0: p.y, r0: { ...g.rect } };
  };
  const onMove = (e: React.PointerEvent) => {
    const p = local(e);
    const d = drag.current;
    if (!d) {
      const k = partAt(p.x, p.y);
      setCursor(k ? CURSORS[k] : 'default');
      return;
    }
    const s = useCrop.getState();
    const ow = orientedSize(s.sw, s.sh, s.geo.rot90);
    const dx = (p.x - d.x0) / scale;
    const dy = (p.y - d.y0) / scale;
    const r0 = d.r0;
    let L = r0.cx - r0.w / 2;
    let R = r0.cx + r0.w / 2;
    let T = r0.cy - r0.h / 2;
    let B = r0.cy + r0.h / 2;
    const min = Math.max(16, Math.min(ow.w, ow.h) * 0.03);
    let want: Rect;
    if (d.kind === 'move') want = { ...r0, cx: r0.cx + dx, cy: r0.cy + dy };
    else {
      if (d.kind.includes('w')) L = Math.min(R - min, L + dx);
      if (d.kind.includes('e')) R = Math.max(L + min, R + dx);
      if (d.kind.includes('n')) T = Math.min(B - min, T + dy);
      if (d.kind.includes('s')) B = Math.max(T + min, B + dy);
      const a = s.aspect;
      if (a) {
        // keep the shape: the side being dragged leads, the opposite corner / side stays put
        let w = R - L;
        let h = B - T;
        if (d.kind === 'n' || d.kind === 's') w = h * a;
        else if (d.kind === 'e' || d.kind === 'w') h = w / a;
        else if (w / h > a) h = w / a;
        else w = h * a;
        if (d.kind.includes('w')) L = R - w;
        else if (d.kind.includes('e')) R = L + w;
        else {
          const c = (L + R) / 2;
          L = c - w / 2;
          R = c + w / 2;
        }
        if (d.kind.includes('n')) T = B - h;
        else if (d.kind.includes('s')) B = T + h;
        else {
          const c = (T + B) / 2;
          T = c - h / 2;
          B = c + h / 2;
        }
      }
      want = { cx: (L + R) / 2, cy: (T + B) / 2, w: R - L, h: B - T };
    }
    const rect = towards(s.geo.rect, want, s.geo.angle, ow.w, ow.h);
    useCrop.setState({ geo: { ...s.geo, rect }, manual: true, ...(s.aspect ? {} : { ratio: 'free' }) });
  };
  const onUp = () => (drag.current = null);

  // keyboard: arrows move the box a little (⇧ = more), Enter applies, Esc cancels
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea')) return;
      if (e.key === 'Escape') closePhotoTool();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div ref={wrap} className="photo-overlay crop-overlay" data-testid="crop-overlay" style={{ cursor }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <canvas ref={cv} style={{ width: size.w, height: size.h }} />
      {size.w > 0 && <SizeLabel x={size.w / 2 + g.rect.cx * scale} y={size.h / 2 + g.rect.cy * scale} />}
    </div>
  );
}

/** The crop's size in pixels in the middle of the box; tap it to type an exact size. */
function SizeLabel({ x, y }: { x: number; y: number }) {
  const r = useCrop((s) => s.geo.rect);
  const [edit, setEdit] = useState<{ w: string; h: string } | null>(null);
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  const apply = () => {
    if (!edit) return;
    const w = Math.max(16, Math.round(Number(edit.w) || r.w));
    const h = Math.max(16, Math.round(Number(edit.h) || r.h));
    setExactSize(w, h);
    setEdit(null);
  };
  return (
    <div className="crop-size" style={{ left: x, top: y }} onPointerDown={stop} onPointerMove={stop}>
      {edit ? (
        <form
          className="crop-size-edit"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <input inputMode="numeric" value={edit.w} autoFocus onChange={(e) => setEdit({ ...edit, w: e.target.value.replace(/\D/g, '') })} />
          <span>×</span>
          <input inputMode="numeric" value={edit.h} onChange={(e) => setEdit({ ...edit, h: e.target.value.replace(/\D/g, '') })} />
          <button type="submit" className="icon-btn" title="Aplicar">
            <Check size={16} />
          </button>
        </form>
      ) : (
        <button className="crop-size-btn" title="Escribir el tamaño exacto" onClick={() => setEdit({ w: String(Math.round(r.w)), h: String(Math.round(r.h)) })}>
          <span translate="no">
            {Math.round(r.w)}×{Math.round(r.h)}
          </span>
          <Pencil size={14} />
        </button>
      )}
    </div>
  );
}

/** An exact crop size in the picture's pixels (kept inside the picture, centred where the box is). */
function setExactSize(w: number, h: number) {
  const s = useCrop.getState();
  const o = osize(s);
  const rect = fitInside({ ...s.geo.rect, w: Math.min(w, o.w), h: Math.min(h, o.h) }, s.geo.angle, o.w, o.h);
  useCrop.setState({ geo: { ...s.geo, rect }, aspect: null, ratio: 'free', manual: true });
}

/** Shape tiles for phones: a social network's glyph where the shape is that network's. */
function RatioGlyph({ id }: { id: string }) {
  const p = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (id === 'free') return <Maximize2 size={20} />;
  if (id === 'orig')
    return (
      <svg {...p}>
        <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
      </svg>
    );
  if (id === '1:1' || id === '4:5')
    return (
      <svg {...p}>
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" />
      </svg>
    );
  if (id === '9:16')
    return (
      <svg {...p}>
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <path d="M3 8.5h18M8 3l3 5.5M14 3l3 5.5" />
        <path d="M10 12.5v5l4.5-2.5z" fill="currentColor" stroke="none" />
      </svg>
    );
  if (id === '16:9')
    return (
      <svg {...p}>
        <rect x="2" y="5" width="20" height="14" rx="4" />
        <path d="M10 9v6l5-3z" fill="currentColor" stroke="none" />
      </svg>
    );
  const [a, b] = id.split(':').map(Number);
  const k = 16 / Math.max(a, b);
  return (
    <svg {...p}>
      <rect x={12 - (a * k) / 2} y={12 - (b * k) / 2} width={a * k} height={b * k} rx="2" />
    </svg>
  );
}
