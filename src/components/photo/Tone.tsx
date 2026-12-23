import { useEffect, useRef, useState } from 'react';
import { Pipette, Undo2 } from 'lucide-react';
import { useEditor } from '../../store/editor';
import type { Curves, Levels, MediaClip, ReplaceColor } from '../../types';
import { DEFAULT_CURVE, DEFAULT_LEVELS, applyLevels, curveFn } from '../../lib/tone';
import { loadPicture, smallPicture } from '../../lib/photoEdit';
import { isPickingColor, onColorPickChange, startColorPick } from '../Preview';
import { Slider } from './Crop';
import { newCanvas } from '../../lib/canvas';

/** Live clip value (re-renders on change). */
const useClip = (id: string) => useEditor((s) => s.clips.find((c) => c.id === id) as MediaClip | undefined);

/** Brightness histogram per channel of the clip's picture (256 bins each, normalised). */
function useHistogram(clip: MediaClip) {
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const [h, setH] = useState<{ l: Float32Array; r: Float32Array; g: Float32Array; b: Float32Array } | null>(null);
  useEffect(() => {
    let alive = true;
    if (!media) return;
    (async () => {
      const k = Math.min(1, 320 / Math.max(media.width || 1, media.height || 1));
      // decoded and shrunk off the main thread (drawing the full photo here froze the panel's opening ~160 ms on the S22)
      const small = media.width && media.height ? await smallPicture(media.url, media.width * k, media.height * k) : null;
      return small ?? (await loadPicture(media.url));
    })()
      .then(async (img) => {
        const iw = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
        const ih = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
        const k = Math.min(1, 320 / Math.max(iw, ih));
        const c = newCanvas(Math.max(1, Math.round(iw * k)), Math.max(1, Math.round(ih * k)));
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        if (!(img instanceof HTMLImageElement)) img.close();
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const l = new Float32Array(256);
        const r = new Float32Array(256);
        const g = new Float32Array(256);
        const b = new Float32Array(256);
        for (let i = 0; i < d.length; i += 4) {
          r[d[i]]++;
          g[d[i + 1]]++;
          b[d[i + 2]]++;
          l[Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])]++;
        }
        for (const a of [l, r, g, b]) {
          // a soft cap so one huge peak doesn't flatten the rest
          const sorted = [...a].sort((x, y) => x - y);
          const top = Math.max(1, sorted[Math.floor(sorted.length * 0.98)]);
          for (let i = 0; i < 256; i++) a[i] = Math.min(1, a[i] / top);
        }
        if (alive) setH({ l, r, g, b });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [media]);
  return h;
}

function histPath(a: Float32Array, W: number, H: number) {
  let d = `M0 ${H}`;
  for (let i = 0; i < 256; i++) d += ` L${(i / 255) * W} ${H - a[i] * H * 0.95}`;
  return `${d} L${W} ${H} Z`;
}

/* ---------- Niveles ---------- */

export function LevelsPanel({ clip: c0 }: { clip: MediaClip }) {
  const clip = useClip(c0.id) ?? c0;
  const hist = useHistogram(clip);
  const lv = clip.adjust.levels ?? DEFAULT_LEVELS;
  const st = useEditor.getState();
  const set = (patch: Partial<Levels>) => st.updateClip(clip.id, { adjust: { ...clip.adjust, levels: { ...lv, ...patch } } }, false);
  const auto = () => {
    if (!hist) return;
    // clip 0.5 % at each end of the brightness histogram
    const total = hist.l.reduce((a, b) => a + b, 0);
    let acc = 0;
    let lo = 0;
    let hi = 255;
    for (let i = 0; i < 256; i++) if ((acc += hist.l[i]) > total * 0.005) (lo = i), (i = 256);
    acc = 0;
    for (let i = 255; i >= 0; i--) if ((acc += hist.l[i]) > total * 0.005) (hi = i), (i = -1);
    st.checkpoint();
    set({ inB: lo / 255, inW: Math.max(lo + 10, hi) / 255 });
  };
  const W = 260;
  const H = 90;
  return (
    <div className="tool-body" data-testid="levels-panel">
      <svg className="histo" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {hist && <path d={histPath(hist.l, W, H)} className="histo-l" />}
        <line x1={lv.inB * W} x2={lv.inB * W} y1={0} y2={H} className="histo-mark" />
        <line x1={lv.inW * W} x2={lv.inW * W} y1={0} y2={H} className="histo-mark" />
        <path d={`M${lv.inB * W} ${H} ${Array.from({ length: 33 }, (_, i) => {
          const x = lv.inB + ((lv.inW - lv.inB) * i) / 32;
          return `L${x * W} ${H - applyLevels(x, lv) * H}`;
        }).join(' ')}`} className="histo-curve" />
      </svg>
      <div className="btn-row" style={{ marginBottom: 8 }}>
        <button className="btn small" onClick={auto} disabled={!hist} title="Ajusta el negro y el blanco a la foto">
          Automático
        </button>
        <span className="spacer" />
        <button className="btn small" onClick={() => st.updateClip(clip.id, { adjust: { ...clip.adjust, levels: undefined } })}>
          <Undo2 size={13} /> Restablecer
        </button>
      </div>
      <div className="tool-label">Entrada</div>
      <Slider label="Negro" value={Math.round(lv.inB * 255)} min={0} max={250} onStart={st.checkpoint} onChange={(v) => set({ inB: Math.min(v, lv.inW * 255 - 5) / 255 })} />
      <Slider label="Medios (gamma)" value={lv.gamma} min={0.2} max={3} step={0.01} decimals={2} onStart={st.checkpoint} reset={1} onChange={(v) => set({ gamma: v })} />
      <Slider label="Blanco" value={Math.round(lv.inW * 255)} min={5} max={255} reset={255} onStart={st.checkpoint} onChange={(v) => set({ inW: Math.max(v, lv.inB * 255 + 5) / 255 })} />
      <div className="tool-label">Salida</div>
      <Slider label="Negro" value={Math.round(lv.outB * 255)} min={0} max={255} onStart={st.checkpoint} onChange={(v) => set({ outB: v / 255 })} />
      <Slider label="Blanco" value={Math.round(lv.outW * 255)} min={0} max={255} reset={255} onStart={st.checkpoint} onChange={(v) => set({ outW: v / 255 })} />
    </div>
  );
}

/* ---------- Curvas ---------- */

const CHANNELS: [keyof Curves, string, string][] = [
  ['m', 'RGB', 'var(--text)'],
  ['r', 'Rojo', '#ff5a5a'],
  ['g', 'Verde', '#3ecf6e'],
  ['b', 'Azul', '#4d8dff'],
];
const CURVE_PRESETS: [string, number[]][] = [
  ['Lineal', DEFAULT_CURVE],
  ['Contraste suave', [0, 0, 0.25, 0.2, 0.75, 0.8, 1, 1]],
  ['Contraste fuerte', [0, 0, 0.25, 0.15, 0.75, 0.86, 1, 1]],
  ['Aclarar', [0, 0, 0.5, 0.62, 1, 1]],
  ['Oscurecer', [0, 0, 0.5, 0.38, 1, 1]],
  ['Mate', [0, 0.1, 0.25, 0.27, 0.75, 0.78, 1, 0.94]],
];

export function CurvesPanel({ clip: c0 }: { clip: MediaClip }) {
  const clip = useClip(c0.id) ?? c0;
  const hist = useHistogram(clip);
  const [ch, setCh] = useState<keyof Curves>('m');
  const st = useEditor.getState();
  const curves = clip.adjust.curves ?? {};
  const pts = curves[ch] ?? DEFAULT_CURVE;
  const box = useRef<SVGSVGElement>(null);
  const dragging = useRef<number | null>(null);
  const S = 256;
  const setPts = (p: number[], commit = false) => st.updateClip(clip.id, { adjust: { ...clip.adjust, curves: { ...curves, [ch]: p } } }, commit);
  const toUnit = (e: React.PointerEvent) => {
    const b = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, 1 - (e.clientY - b.top) / b.height)) };
  };
  const pairs = () => Array.from({ length: pts.length / 2 }, (_, i) => [pts[i * 2], pts[i * 2 + 1]] as [number, number]);
  const onDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const u = toUnit(e);
    const list = pairs();
    let i = list.findIndex(([x, y]) => Math.hypot((x - u.x) * S, (y - u.y) * S) < 12);
    st.checkpoint();
    if (i < 0) {
      // a new point on the curve where you clicked
      list.push([u.x, curveFn(pts)(u.x)]);
      list.sort((a, b) => a[0] - b[0]);
      i = list.findIndex(([x]) => x === u.x);
      setPts(list.flat());
    }
    dragging.current = i;
  };
  const onMove = (e: React.PointerEvent) => {
    const i = dragging.current;
    if (i === null) return;
    const u = toUnit(e);
    const list = pairs();
    const last = list.length - 1;
    let x = u.x;
    if (i === 0) x = Math.min(x, list[1][0] - 0.02);
    else if (i === last) x = Math.max(x, list[last - 1][0] + 0.02);
    else x = Math.min(list[i + 1][0] - 0.02, Math.max(list[i - 1][0] + 0.02, x));
    list[i] = [x, u.y];
    setPts(list.flat());
  };
  const onUp = (e: React.PointerEvent) => {
    const i = dragging.current;
    dragging.current = null;
    if (i === null) return;
    // dragged far out of the box sideways: remove the point (never the ends)
    const b = box.current!.getBoundingClientRect();
    const list = pairs();
    if (i > 0 && i < list.length - 1 && (e.clientX < b.left - 24 || e.clientX > b.right + 24)) setPts(list.filter((_, k) => k !== i).flat());
  };
  const f = curveFn(pts);
  const path = Array.from({ length: 65 }, (_, i) => `${i ? 'L' : 'M'}${(i / 64) * S} ${S - f(i / 64) * S}`).join(' ');
  const histArr = hist ? (ch === 'm' ? hist.l : hist[ch]) : null;
  const color = CHANNELS.find(([id]) => id === ch)![2];
  return (
    <div className="tool-body" data-testid="curves-panel">
      <div className="chips">
        {CHANNELS.map(([id, label, col]) => (
          <button key={id} className={`chip ${ch === id ? 'active' : ''}`} onClick={() => setCh(id)}>
            <i className="dot" style={{ background: col }} /> {label}
          </button>
        ))}
      </div>
      <svg
        ref={box}
        className="curve-box"
        viewBox={`0 0 ${S} ${S}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onDoubleClick={(e) => {
          const u = toUnit(e as unknown as React.PointerEvent);
          const list = pairs();
          const i = list.findIndex(([x, y]) => Math.hypot((x - u.x) * S, (y - u.y) * S) < 12);
          if (i > 0 && i < list.length - 1) setPts(list.filter((_, k) => k !== i).flat(), true);
        }}
      >
        {histArr && <path d={histPath(histArr, S, S)} className="histo-l" />}
        {[1, 2, 3].map((k) => (
          <g key={k} className="curve-grid">
            <line x1={(k * S) / 4} x2={(k * S) / 4} y1={0} y2={S} />
            <line y1={(k * S) / 4} y2={(k * S) / 4} x1={0} x2={S} />
          </g>
        ))}
        <line x1={0} y1={S} x2={S} y2={0} className="curve-diag" />
        <path d={path} className="curve-line" style={{ stroke: color }} />
        {pairs().map(([x, y], i) => (
          <circle key={i} cx={x * S} cy={S - y * S} r={6} className="curve-pt" />
        ))}
      </svg>
      <p className="hint desk-only">Clic en la curva para añadir un punto, arrástralo; doble clic (o sácalo del recuadro) para quitarlo.</p>
      <div className="chips">
        {CURVE_PRESETS.map(([label, p]) => (
          <button key={label} className="chip" onClick={() => setPts(p, true)}>
            {label}
          </button>
        ))}
      </div>
      <div className="btn-row">
        <span className="spacer" />
        <button className="btn small" onClick={() => st.updateClip(clip.id, { adjust: { ...clip.adjust, curves: undefined } })}>
          <Undo2 size={13} /> Restablecer todo
        </button>
      </div>
    </div>
  );
}

/* ---------- Sustituir color ---------- */

const TARGETS = ['#e5484d', '#f76b15', '#ffd60a', '#30a46c', '#12a594', '#0090ff', '#8e4ec6', '#d6409f', '#8b5a2b', '#ffffff'];

export function ReplacePanel({ clip: c0 }: { clip: MediaClip }) {
  const clip = useClip(c0.id) ?? c0;
  const st = useEditor.getState();
  const rp: ReplaceColor = clip.adjust.replace ?? { from: '#30a46c', to: '#0090ff', range: 35, soft: 40 };
  const on = !!clip.adjust.replace;
  const [picking, setPicking] = useState(isPickingColor());
  useEffect(() => onColorPickChange(() => setPicking(isPickingColor())), []);
  useEffect(() => () => startColorPick(null), []);
  const set = (patch: Partial<ReplaceColor>, commit = true) => st.updateClip(clip.id, { adjust: { ...clip.adjust, replace: { ...rp, ...patch } } }, commit);
  return (
    <div className="tool-body" data-testid="replace-panel">
      <div className="tool-label">Color que quieres cambiar</div>
      <div className="btn-row">
        <label className="te-swatch big" style={{ background: rp.from }} title="Elegir el color">
          <input type="color" value={rp.from} onChange={(e) => set({ from: e.target.value })} />
        </label>
        <button className={`btn small ${picking ? 'primary' : ''}`} onClick={() => startColorPick(picking ? null : (hex) => set({ from: hex }))}>
          <Pipette size={13} /> {picking ? 'Haz clic en la foto…' : 'Tomar de la foto'}
        </button>
      </div>
      <div className="tool-label">Nuevo color</div>
      <div className="canvas-bg-swatches">
        {TARGETS.map((c) => (
          <button key={c} className={`te-swatch ${rp.to === c ? 'active' : ''}`} style={{ background: c }} onClick={() => set({ to: c })} />
        ))}
        <label className="te-swatch canvas-bg-pick" title="Otro color">
          <input type="color" value={rp.to} onChange={(e) => set({ to: e.target.value })} />
        </label>
      </div>
      <Slider label="Rango" value={rp.range} min={0} max={100} onStart={st.checkpoint} onChange={(v) => set({ range: v }, false)} />
      <Slider label="Suavidad" value={rp.soft} min={0} max={100} onStart={st.checkpoint} onChange={(v) => set({ soft: v }, false)} />
      <div className="btn-row">
        {!on && (
          <button className="btn small primary" onClick={() => set({})}>
            Aplicar
          </button>
        )}
        <span className="spacer" />
        {on && (
          <button className="btn small" onClick={() => st.updateClip(clip.id, { adjust: { ...clip.adjust, replace: undefined } })}>
            <Undo2 size={13} /> Quitar
          </button>
        )}
      </div>
      <p className="hint">Cambia un color de la foto por otro (por ejemplo, una camiseta o el cielo) sin tocar el resto.</p>
    </div>
  );
}
