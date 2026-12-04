import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Brush, Check, Cloud, Droplet, Droplets, Eraser, Fingerprint, Paintbrush, PenLine, Pencil, Redo2, Repeat, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { ART_ALPHA, ART_BLUR, ART_SHINE, ART_TAPER, ART_WIDTH, artGrain, artLayerOrigin, artShineColour, eyePoint, glitterSeed, grainTile, linerShapes, shade, type ArtKind, type EyeArtKind, type EyeStroke, type LinerStyle } from '../lib/makeup';
import type { RetouchParams } from '../lib/faceRetouch';
import { colorName } from '../lib/colorNames';
import type { DrawPad } from './MakeupOptions';
import Range from './Range';
import ZoomStage from './ZoomStage';
import CustomColours from './ColourPicker';
import { useBack } from '../lib/backButton';

type Change = (fn: (o: RetouchParams) => RetouchParams, record?: boolean) => void;

export const ART_KINDS: [EyeArtKind, string][] = [
  ['liquid', 'Líquido'],
  ['pencil', 'Lápiz'],
  ['gel', 'Gel'],
  ['smoky', 'Ahumado'],
  ['glitter', 'Purpurina'],
  ['smudge', 'Difuminar'],
  ['erase', 'Borrador'],
];
/** «Dibujar labios» products */
export const LIP_ART_KINDS: [ArtKind, string][] = [
  ['lipstick', 'Pintalabios'],
  ['matte', 'Labial mate'],
  ['gloss', 'Gloss'],
  ['liner', 'Perfilador'],
  ['tint', 'Tinte'],
  ['glitter', 'Purpurina'],
  ['smudge', 'Difuminar'],
  ['erase', 'Borrador'],
];

export interface ArtTool {
  kind: ArtKind;
  color: string;
  /** stroke width in eye widths */
  width: number;
  bothEyes: boolean;
  /** 0 … 0.9: how much the hand's shake is smoothed */
  steady: number;
  guide: LinerStyle | null;
}

/** Eye-space points of a guide style (the hard shapes only) — what the user traces. */
function guidePolys(style: LinerStyle) {
  return linerShapes(style)
    .filter((s) => !s.soft)
    .map((s) => s.shape);
}

function inside(poly: number[][], u: number, y: number) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ui, yi] = poly[i], [uj, yj] = poly[j];
    if (yi > y !== yj > y && u < ((uj - ui) * (y - yi)) / (yj - yi) + ui) c = !c;
  }
  return c;
}

/** How well the strokes follow the guide, 0 … 100: how much of it they cover and how little they stray. */
export function traceScore(style: LinerStyle, strokes: EyeStroke[]): number | null {
  const polys = guidePolys(style);
  const g: [number, number][] = [];
  for (let u = -0.6; u <= 1.8; u += 0.015) for (let y = -0.8; y <= 0.8; y += 0.008) if (polys.some((p) => inside(p, u, y))) g.push([u, y]);
  const s: [number, number, number][] = [];
  for (const st of strokes) {
    if (st.k === 'erase' || st.k === 'smudge') continue;
    for (let i = 0; i + 1 < st.pts.length; i += 2) s.push([st.pts[i], st.pts[i + 1], (st.w / 2) * (st.ws?.[i / 2] ?? 1)]);
  }
  if (!g.length || s.length < 3) return null;
  const covered = g.filter(([u, y]) => s.some(([a, b, r]) => Math.hypot(u - a, y - b) <= r + 0.006)).length / g.length;
  const onIt = s.filter(([a, b]) => g.some(([u, y]) => Math.hypot(u - a, y - b) <= 0.02)).length / s.length;
  return Math.round(100 * (0.55 * covered + 0.45 * onIt));
}

let maskData = '';
/** The engine's grain tile turned into a CSS mask (kept = opaque): the pencil looks the same live and on the photo. */
function grainMask() {
  if (maskData) return maskData;
  const t = grainTile();
  const c = document.createElement('canvas');
  c.width = t.width;
  c.height = t.height;
  const x = c.getContext('2d')!;
  x.fillStyle = '#000';
  x.fillRect(0, 0, c.width, c.height);
  x.globalCompositeOperation = 'destination-out';
  x.drawImage(t, 0, 0);
  return (maskData = c.toDataURL());
}

/** A guide style as an SVG path on the pad. */
function pathOf(g: NonNullable<DrawPad['geo']>, style: LinerStyle) {
  return guidePolys(style)
    .map((poly) => poly.map(([u, y], i) => {
      const q = eyePoint(g, u, y);
      return `${i ? 'L' : 'M'}${q.x.toFixed(1)},${q.y.toFixed(1)}`;
    }).join('') + 'Z')
    .join('');
}

const KIND_ICONS: Record<ArtKind, React.ReactNode> = {
  lipstick: <Brush size={18} />,
  matte: <Droplet size={18} />,
  gloss: <Droplets size={18} />,
  liner: <Pencil size={18} />,
  tint: <Cloud size={18} />,
  liquid: <PenLine size={18} />,
  pencil: <Pencil size={18} />,
  gel: <Paintbrush size={18} />,
  smoky: <Cloud size={18} />,
  glitter: <Sparkles size={18} />,
  smudge: <Fingerprint size={18} />,
  erase: <Eraser size={18} />,
};

/** «Dibujar delineado» full screen: her eye big in the middle, the tools round it, the other eye live in a corner. */
export default function EyeArtStudio({
  pad, p, change, tool, setTool, colors, guides, onClose, lips = false,
}: {
  pad: DrawPad;
  p: RetouchParams;
  change: Change;
  tool: ArtTool;
  setTool: (t: ArtTool) => void;
  colors: string[];
  guides: [LinerStyle, string][];
  onClose: () => void;
  /** «Dibujar labios»: the mouth (mouth-geo space), lip products, no eye options / guides */
  lips?: boolean;
}) {
  const SK = lips ? 'lipArtStrokes' : 'eyeArtStrokes', AK = lips ? 'lipArt' : 'eyeArt';
  const get = (o: RetouchParams) => (o[SK] ?? []) as EyeStroke[];
  const put = (o: RetouchParams, list: EyeStroke[], on = true) => ({ ...o, ...(on ? { [AK]: o[AK] || 1 } : {}), [SK]: list }) as RetouchParams;
  const strokes = get(p);
  const [redo, setRedo] = useState<EyeStroke[]>([]);
  const stage = useRef<HTMLDivElement>(null);
  // the hand: smoothed position (stabiliser), last time, width factor
  const hand = useRef<{ x: number; y: number; tx: number; ty: number; t: number; f: number } | null>(null);
  const guideFrom = useRef(0); // the score counts the strokes drawn since the guide was picked
  const set = (o: Partial<ArtTool>) => setTool({ ...tool, ...o });

  const undo = () => {
    if (!strokes.length) return;
    setRedo([...redo, strokes[strokes.length - 1]]);
    change((o) => put(o, get(o).slice(0, -1), false));
  };
  const redoOne = () => {
    const s = redo[redo.length - 1];
    if (!s) return;
    setRedo(redo.slice(0, -1));
    change((o) => put(o, [...get(o), s]));
  };
  // ⌘Z / ⇧⌘Z go step by step here (never the project behind); the phone's back button: last stroke, then close
  useBack(() => (strokes.length ? undo() : onClose()), { can: () => strokes.length > 0, run: undo, canRedo: () => redo.length > 0, redo: redoOne });
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, []);

  /** pointer → pad px */
  const padXY = (e: React.PointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * pad.w, y: ((e.clientY - r.top) / r.height) * pad.h };
  };
  /** the width factor from the pen's pressure, or else from the speed (fast = thinner, like a real brush) */
  const factor = (e: React.PointerEvent, speed: number, prev: number) => {
    const pressured = e.pointerType === 'pen' || (e.pointerType === 'touch' && e.pressure > 0 && e.pressure !== 0.5 && e.pressure !== 1);
    const f = pressured ? 0.35 + e.pressure * 1.1 : Math.max(0.5, Math.min(1.15, 1.15 - speed * 0.25));
    return prev * 0.75 + f * 0.25;
  };
  // The stroke being drawn lives HERE (and on a canvas over the eye) until the finger lifts: re-rendering the whole
  // retouch on every move made the line lag behind a fast hand. Smudge / erase change what is under them, so those
  // still go to the photo as they are drawn.
  const live = useRef<EyeStroke | null>(null);
  const liveCv = useRef<HTMLCanvasElement>(null);
  const fxCv = useRef<HTMLCanvasElement>(null); // gel's shine / glitter's sparkles, drawn bit by bit too
  const raf = useRef(0);
  // drawn bit by bit: only the new piece of the line each frame (redrawing the whole stroke with blur filters every
  // frame made long strokes slower and slower). The look while drawing is simplified; the photo gets the real one.
  const drawn = useRef({ n: 0, len: 0, seed: 0 });
  const paintLive = () => {
    raf.current = 0;
    const c = liveCv.current, fc = fxCv.current, s = live.current;
    if (!c || !fc || !g) return;
    for (const cv of [c, fc]) if (cv.width !== pad.w) (cv.width = pad.w), (cv.height = pad.h);
    const x = c.getContext('2d')!, fx = fc.getContext('2d')!;
    if (!s) {
      x.clearRect(0, 0, c.width, c.height);
      fx.clearRect(0, 0, fc.width, fc.height);
      drawn.current = { n: 0, len: 0, seed: 0 };
      return;
    }
    // the SAME maths as the engine (drawEyeArt): widths, start taper, lit colour, blur, opacity, grain, gel shine and
    // glitter sparkles (same seed); only the new piece is drawn each frame, the rest is CSS on the canvases
    const kind = s.k ?? 'liquid';
    const base = Math.max(0.35, (s.w * g.ew) / 2) * ART_WIDTH[kind];
    const col = pad.colour ? pad.colour(s.c) : s.c;
    const art = Math.max(0, Math.min(1, p[AK] ?? 1));
    if (drawn.current.n === 0) {
      x.clearRect(0, 0, c.width, c.height);
      fx.clearRect(0, 0, fc.width, fc.height);
      drawn.current.seed = glitterSeed(s);
      const k = c.clientWidth ? c.clientWidth / c.width : 1; // canvas px → element px (CSS blur / mask sizes)
      c.style.opacity = String(ART_ALPHA[kind] * art);
      c.style.filter = `blur(${Math.max(0.3, g.ew * ART_BLUR[kind]) * k}px)`;
      const grain = artGrain(kind) ? `url(${grainMask()})` : 'none';
      const [ox, oy] = artLayerOrigin(g);
      for (const st of [c.style as CSSStyleDeclaration & { webkitMaskImage?: string; webkitMaskSize?: string; webkitMaskPosition?: string }]) {
        st.maskImage = st.webkitMaskImage = grain;
        st.maskSize = st.webkitMaskSize = `${64 * k}px ${64 * k}px`;
        st.maskPosition = st.webkitMaskPosition = `${ox * k}px ${oy * k}px`;
      }
      fc.style.filter = ART_SHINE[kind] ? `blur(${Math.max(0.4, base * 0.25) * k}px)` : 'none';
      fc.style.opacity = String((ART_SHINE[kind] ?? 1) * art);
    }
    const taper = g.ew * ART_TAPER[kind];
    const P = (i: number) => eyePoint(g, s.pts[i * 2], s.pts[i * 2 + 1]);
    const R = (i: number, len: number) => Math.max(0.3, base * (s.ws?.[i] ?? 1) * (taper ? 0.25 + 0.75 * Math.sqrt(Math.min(1, len / taper)) : 1));
    const seg = (cx: CanvasRenderingContext2D, a: { x: number; y: number }, ra: number, b: { x: number; y: number }, rb: number) => {
      cx.beginPath();
      cx.arc(b.x, b.y, rb, 0, Math.PI * 2);
      cx.fill();
      if (!a) return;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, nx = -dy / d, ny = dx / d;
      cx.beginPath();
      cx.moveTo(a.x + nx * ra, a.y + ny * ra);
      cx.lineTo(b.x + nx * rb, b.y + ny * rb);
      cx.lineTo(b.x - nx * rb, b.y - ny * rb);
      cx.lineTo(a.x - nx * ra, a.y - ny * ra);
      cx.fill();
    };
    x.fillStyle = col;
    const total = s.pts.length / 2;
    let { n, len, seed } = drawn.current;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let prev = n ? P(n - 1) : null, rp = n ? R(n - 1, len) : 0;
    const up = { x: g.upDir.x * base * 0.35, y: g.upDir.y * base * 0.35 };
    for (let i = n; i < total; i++) {
      const q = P(i);
      if (prev) len += Math.hypot(q.x - prev.x, q.y - prev.y);
      const r = R(i, len);
      const shown = kind === 'glitter' ? 0.9 : 1;
      seg(x, prev!, rp * shown, q, r * shown);
      if (ART_SHINE[kind]) {
        fx.fillStyle = artShineColour(kind, col);
        seg(fx, prev ? { x: prev.x + up.x, y: prev.y + up.y } : prev!, rp * 0.28, { x: q.x + up.x, y: q.y + up.y }, r * 0.28);
      }
      if (prev && kind === 'glitter') {
        const d = Math.hypot(q.x - prev.x, q.y - prev.y);
        const m = Math.ceil((d * r) / Math.max(1, base * base * 0.35));
        for (let j = 0; j < m; j++) {
          const t = rnd(), ang = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * r;
          const px = prev.x + (q.x - prev.x) * t + Math.cos(ang) * rr, py = prev.y + (q.y - prev.y) * t + Math.sin(ang) * rr;
          const big = rnd();
          fx.globalAlpha = 0.5 + 0.5 * rnd();
          fx.fillStyle = big > 0.85 ? '#ffffff' : shade(col, 0.3 + rnd() * 0.5);
          const sz = Math.max(0.5, base * (big > 0.85 ? 0.32 : 0.16));
          fx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
        }
        fx.globalAlpha = 1;
      }
      prev = q;
      rp = r;
    }
    drawn.current = { n: total, len, seed };
  };
  const schedule = () => {
    if (!raf.current) raf.current = requestAnimationFrame(paintLive);
  };
  const direct = (k: ArtKind) => k === 'smudge' || k === 'erase';
  const addPoint = (x: number, y: number, f: number) => {
    const s = live.current;
    if (!s) return;
    const [u, v] = pad.toSpace(x, y);
    const n = s.pts.length;
    if (Math.hypot(u - s.pts[n - 2], v - s.pts[n - 1]) < 0.003) return;
    s.pts.push(u, v);
    s.ws!.push(Math.round(f * 100) / 100);
    if (direct(s.k!)) {
      const copy = { ...s, pts: [...s.pts], ws: [...s.ws!] };
      change((o) => {
        const all = [...get(o)];
        all[all.length - 1] = copy;
        return put(o, all, false);
      }, false);
    } else schedule();
  };
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const q = padXY(e);
    hand.current = { x: q.x, y: q.y, tx: q.x, ty: q.y, t: e.timeStamp, f: 1 };
    const [u, v] = pad.toSpace(q.x, q.y);
    setRedo([]);
    const s: EyeStroke = { c: tool.color, w: tool.width, pts: [u, v], ws: [1], k: tool.kind, side: tool.bothEyes || lips ? undefined : pad.side };
    live.current = s;
    drawn.current = { n: 0, len: 0, seed: 0 };
    if (direct(tool.kind)) change((o) => put(o, [...get(o), { ...s, pts: [...s.pts], ws: [1] }]));
    else schedule();
  };
  const ringEl = useRef<SVGCircleElement>(null);
  const move = (e: React.PointerEvent) => {
    const q = padXY(e);
    // the brush ring: moved directly (no React render per move)
    const r = ringEl.current;
    if (r) {
      r.setAttribute('cx', String(q.x));
      r.setAttribute('cy', String(q.y));
      r.style.display = '';
    }
    const h = hand.current;
    if (!h) return;
    // every point the hand passed since the last event (fast strokes stay smooth), not only the last one
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
    const rect = stage.current!.getBoundingClientRect();
    const list = evs.length ? evs.map((ev) => ({ x: ((ev.clientX - rect.left) / rect.width) * pad.w, y: ((ev.clientY - rect.top) / rect.height) * pad.h, t: ev.timeStamp })) : [{ ...q, t: e.timeStamp }];
    for (const pt of list) {
      const dt = Math.max(1, pt.t - h.t);
      h.tx = pt.x;
      h.ty = pt.y;
      // stabiliser: the pen follows the finger on a string (more steady = a longer string)
      const k = 1 - tool.steady;
      const nx = h.x + (pt.x - h.x) * k, ny = h.y + (pt.y - h.y) * k;
      const speed = (Math.hypot(nx - h.x, ny - h.y) / dt) * (1000 / pad.w); // pad widths per second
      h.f = factor(e, speed, h.f);
      h.x = nx;
      h.y = ny;
      h.t = pt.t;
      addPoint(nx, ny, h.f);
    }
  };
  const up = () => {
    const h = hand.current;
    if (!h) return;
    // the string catches up with the finger, the line ending thin
    for (let i = 1; i <= 4 && tool.steady > 0.05; i++) addPoint(h.x + ((h.tx - h.x) * i) / 4, h.y + ((h.ty - h.y) * i) / 4, h.f);
    hand.current = null;
    const s = live.current;
    if (s && !direct(s.k!)) {
      const done = { ...s };
      change((o) => put(o, [...get(o), done])); // one undo step
      waiting.current = true; // the live line stays until the photo shows it
    } else live.current = null;
  };
  const waiting = useRef(false);
  useEffect(() => {
    if (!waiting.current || hand.current) return;
    waiting.current = false;
    live.current = null;
    paintLive();
  }, [pad.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // the guide drawn on her eye (pad px), and how well it is traced
  const g = pad.geo;
  const guidePath = useMemo(() => (g && tool.guide && !lips ? pathOf(g, tool.guide) : ''), [g, tool.guide]);
  const traced = strokes.slice(guideFrom.current).filter((s) => !s.side || s.side === pad.side);
  const score = useMemo(() => (tool.guide && !lips ? traceScore(tool.guide, traced) : null), [tool.guide, traced.length, traced[traced.length - 1]?.pts.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const ringR = g ? ((tool.width * g.ew) / 2) * ART_WIDTH[tool.kind] : 4;

  return createPortal(
    <div className="mk-studio" data-testid={lips ? 'lip-art-studio' : 'eye-art-studio'}>
      <header className="mk-studio-top">
        <button className="mk-studio-close" onClick={onClose} title="Cerrar (se guarda)">
          <X size={18} />
        </button>
        <b>{lips ? 'Dibujar labios' : 'Dibujar delineado'}</b>
        <span className="mk-studio-grow" />
        <button onClick={undo} disabled={!strokes.length} title="Deshacer (⌘Z)">
          <Undo2 size={17} />
        </button>
        <button onClick={redoOne} disabled={!redo.length} title="Rehacer (⇧⌘Z)">
          <Redo2 size={17} />
        </button>
        <button onClick={() => change((o) => put(o, [], false))} disabled={!strokes.length} title="Borrar el dibujo">
          <Trash2 size={17} />
        </button>
        {pad.setSharp && (
          <button className={`mk-studio-sharp ${pad.sharp ? 'active' : ''}`} onClick={() => pad.setSharp!(!pad.sharp)} title={`Ver ${lips ? 'su boca' : 'su ojo'} más nítid${lips ? 'a' : 'o'} con IA (solo esta vista; tarda unos segundos)`}>
            <Sparkles size={15} /> Nitidez IA
          </button>
        )}
        <button className="mk-studio-done" onClick={onClose} title="Listo: se queda en la foto">
          <Check size={17} /> Listo
        </button>
      </header>
      <div className="mk-studio-stage">
        <ZoomStage w={pad.w} h={pad.h} onPinchStart={() => {
            // the first finger of a pinch began a stroke: drop it
            if (!hand.current) return;
            hand.current = null;
            change((o) => put(o, get(o).slice(0, -1), false), false);
          }}>
          <div
            ref={stage}
            className="mk-studio-pad"
            style={{ width: '100%', height: '100%' }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onPointerLeave={() => ringEl.current && (ringEl.current.style.display = 'none')}
          >
            {pad.url && <img src={pad.url} alt="" draggable={false} />}
            <canvas ref={liveCv} className="mk-studio-live" />
            <canvas ref={fxCv} className="mk-studio-live" />
            <svg viewBox={`0 0 ${pad.w} ${pad.h}`} className="mk-studio-svg">
              {guidePath && <path d={guidePath} className="mk-guide" />}
              <circle ref={ringEl} cx={-99} cy={-99} r={Math.max(2, ringR)} className="mk-studio-ring" style={{ display: 'none' }} />
            </svg>
          </div>
        </ZoomStage>
        {pad.otherUrl && (
          <div className="mk-studio-other" title={tool.bothEyes ? 'El otro ojo: lo mismo, como en un espejo' : 'El otro ojo'}>
            <img src={pad.otherUrl} alt="" draggable={false} />
            <span>{tool.bothEyes ? 'Otro ojo (espejo)' : 'Otro ojo'}</span>
          </div>
        )}
        {score != null && (
          <div className="mk-studio-score">
            {`Calco: ${score} %`} <small>{score >= 85 ? '¡Perfecto!' : score >= 65 ? 'Muy bien' : 'Sigue la línea'}</small>
          </div>
        )}
      </div>
      <aside className="mk-studio-tools">
        <div className="mk-label">Herramienta</div>
        <div className="mk-kinds">
          {(lips ? LIP_ART_KINDS : ART_KINDS).map(([id, l]) => (
            <button key={id} className={`mk-kind ${tool.kind === id ? 'active' : ''}`} onClick={() => set({ kind: id })} title={l}>
              {KIND_ICONS[id]}
              <span>{l}</span>
            </button>
          ))}
        </div>
        <label className="mk-spread">
          <span>Grosor</span>
          <Range min={4} max={lips ? 200 : 80} value={Math.round(tool.width * 1000)} onChange={(e) => set({ width: Number(e.target.value) / 1000 })} />
        </label>
        <label className="mk-spread" title="Suaviza el temblor del ratón o del dedo">
          <span>Estabilizador</span>
          <Range min={0} max={90} value={Math.round(tool.steady * 100)} onChange={(e) => set({ steady: Number(e.target.value) / 100 })} />
        </label>
        {!lips && (<>
        <div className="mk-label">Ojos</div>
        <div className="mk-chips">
          <button className={tool.bothEyes ? 'active' : ''} onClick={() => set({ bothEyes: true })} title="Lo que dibujas, también en el otro ojo">
            Los dos (espejo)
          </button>
          <button className={!tool.bothEyes ? 'active' : ''} onClick={() => set({ bothEyes: false })} title="Cada ojo con su propio dibujo">
            Cada ojo por separado
          </button>
          {!tool.bothEyes && pad.swap && (
            <button onClick={pad.swap} title="Dibujar en el otro ojo">
              <Repeat size={15} /> Cambiar de ojo
            </button>
          )}
        </div>
        <div className="mk-label">Guía para calcar</div>
        <div className="mk-tiles mk-guides">
          <button className={`mk-tile ${!tool.guide ? 'active' : ''}`} onClick={() => set({ guide: null })} title="Sin guía">
            <span className="mk-tile-ph mk-tile-none">
              <Ban size={20} />
            </span>
            <span>Ninguna</span>
          </button>
          {guides.map(([id, l]) => (
            <button
              key={id}
              className={`mk-tile ${tool.guide === id ? 'active' : ''}`}
              title={l}
              onClick={() => {
                guideFrom.current = strokes.length;
                set({ guide: id });
              }}
            >
              <span className="mk-guide-tile">
                {pad.url && <img src={pad.url} alt="" draggable={false} />}
                {g && (
                  <svg viewBox={`0 0 ${pad.w} ${pad.h}`}>
                    <path d={pathOf(g, id)} className="mk-guide still" />
                  </svg>
                )}
              </span>
              <span>{l}</span>
            </button>
          ))}
        </div>
        </>)}
        {tool.kind !== 'erase' && tool.kind !== 'smudge' && (
          <>
            <div className="mk-label mk-colour-name">
              <span>Color</span> <b>{colorName(tool.color)}</b>
            </div>
            <div className="retouch-colors">
              {colors.map((c) => (
                <button key={c} title={colorName(c)} className={`mk-swatch ${tool.color === c ? 'active' : ''}`} onClick={() => set({ color: c })}>
                  <span className="mk-chip" style={{ ['--c' as string]: c }} />
                </button>
              ))}
              <CustomColours store={lips ? 'mk.lipArt' : 'mk.eyeArt'} current={tool.color} onPick={(c) => set({ color: c })} cls="mk-swatch" swatch={(c) => <span className="mk-chip" style={{ ['--c' as string]: c }} />} />
            </div>
          </>
        )}
      </aside>
    </div>,
    document.body,
  );
}
