import BrushSizePreview from './BrushSizePreview';
import { ToolSlider } from '../mobile/Tiles';
import { useCompact } from '../store/layout';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useToolSteps } from '../lib/leaveTool';
import { Eraser, RotateCcw, Type } from 'lucide-react';
import { ToolHead } from './ToolHead';
import Range from './Range';
import { useEditor } from '../store/editor';
import { draftPicture } from '../lib/draftPicture';
import { encodePicture } from '../lib/objectRemoval';
import { useToolMemory } from '../lib/toolMemory';
import { copyCanvas, newCanvas } from '../lib/canvas';
import { followPointer } from '../lib/pointer';

let openFn: (() => void) | null = null;
/** "Pincel" (Doodle): draw on the picture; the drawing becomes its own layer (a transparent picture the canvas' size). */
export function openDraw() {
  openFn?.();
}

/**
 * Layout like phone photo editors: the picture on top, then undo / redo · reset · ✓, size and opacity sliders, a
 * colour bar (white → rainbow → black) and a row of brushes whose tiles are drawn by the same code as the strokes.
 * Strokes are kept as point lists and replayed, so undo AND redo work, and each stroke has its own opacity.
 */
export type Brush = 'pen' | 'taper' | 'dash' | 'arrow' | 'neon' | 'crayon' | 'highlight' | 'stamp' | 'text' | 'eraser';
const BRUSHES: { id: Brush; label: string; color: string }[] = [
  { id: 'pen', label: 'Lápiz', color: '#ffffff' },
  { id: 'taper', label: 'Caligrafía', color: '#ffffff' },
  { id: 'dash', label: 'Discontinuo', color: '#ffffff' },
  { id: 'arrow', label: 'Flecha', color: '#ffd60a' },
  { id: 'neon', label: 'Neón', color: '#ff3bd4' },
  { id: 'crayon', label: 'Cera', color: '#e8ff3a' },
  { id: 'highlight', label: 'Subrayador', color: '#2ec4b6' },
  { id: 'stamp', label: 'Emojis', color: '#ffffff' },
  { id: 'text', label: 'Texto', color: '#ffffff' },
];
const STAMPS = ['❤️', '⭐', '✨', '🌸', '🦋', '🔥', '⚽', '🎉', '💎', '🌈', '👑', '😂'];

interface Pt {
  x: number;
  y: number;
}
export interface Stroke {
  brush: Brush | 'clear';
  color: string;
  /** line width in picture pixels */
  w: number;
  /** 0…1 */
  alpha: number;
  pts: Pt[];
  stamp?: string;
  text?: string;
}

/** The colour bar: white, the rainbow, black. `t` 0…1 → #rrggbb. */
const BAR = ['#ffffff', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#000000'];
export function barColor(t: number) {
  const x = Math.min(1, Math.max(0, t)) * (BAR.length - 1);
  const i = Math.min(BAR.length - 2, Math.floor(x));
  const f = x - i;
  const a = parseInt(BAR[i].slice(1), 16);
  const b = parseInt(BAR[i + 1].slice(1), 16);
  const ch = [16, 8, 0].map((s) => Math.round(((a >> s) & 255) * (1 - f) + ((b >> s) & 255) * f));
  return '#' + ch.map((c) => c.toString(16).padStart(2, '0')).join('');
}

/** Repeatable "random" numbers (crayon grain). */
const rnd = (k: number) => {
  const x = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};

type Ctx = CanvasRenderingContext2D;

function path(ctx: Ctx, pts: Pt[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) ctx.lineTo(pts[0].x + 0.01, pts[0].y);
  // smooth through the midpoints
  for (let i = 1; i < pts.length - 1; i++) ctx.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2);
  if (pts.length > 1) ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
}

/** Things placed along the stroke every `gap` pixels (emojis, letters). */
function along(pts: Pt[], gap: number, f: (p: Pt, ang: number, i: number) => void) {
  let i = 0;
  let need = 0;
  f(pts[0], pts.length > 1 ? Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) : 0, i++);
  need = gap;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    let t = need;
    for (; t <= len; t += gap) f({ x: a.x + Math.cos(ang) * t, y: a.y + Math.sin(ang) * t }, ang, i++);
    need = t - len;
  }
}

/** A stroke in a canvas k times the picture's size. */
const scaled = (s: Stroke, k: number): Stroke => (k === 1 ? s : { ...s, w: s.w * k, pts: s.pts.map((q) => ({ ...q, x: q.x * k, y: q.y * k })) });

/** Draws one stroke (its own layer, so overlapping parts of the same stroke don't get darker). */
function drawStroke(ctx: Ctx, s: Stroke) {
  const { pts, w, color } = s;
  if (s.brush === 'clear') return ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (!pts.length) return;
  if (s.brush === 'eraser') {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = w * 1.6;
    path(ctx, pts);
    ctx.stroke();
    ctx.restore();
    return;
  }
  // the stroke's own layer only as big as the stroke (+ room for its width, glow, arrow head, emojis): a layer of the
  // whole picture on every finger move made Pincel 2 redraws/s on a Galaxy S22
  const m = w * 6 + 8;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) (x0 = Math.min(x0, q.x)), (y0 = Math.min(y0, q.y)), (x1 = Math.max(x1, q.x)), (y1 = Math.max(y1, q.y));
  const CW = ctx.canvas.width, CH = ctx.canvas.height;
  const lx = Math.max(0, Math.floor(x0 - m)), ly = Math.max(0, Math.floor(y0 - m));
  const lw = Math.min(CW, Math.ceil(x1 + m)) - lx, lh = Math.min(CH, Math.ceil(y1 + m)) - ly;
  if (lw <= 0 || lh <= 0) return;
  const layer = newCanvas(lw, lh);
  const g = layer.getContext('2d')!;
  g.translate(-lx, -ly);
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = g.fillStyle = color;
  g.lineWidth = w;
  switch (s.brush) {
    case 'pen':
      path(g, pts);
      g.stroke();
      break;
    case 'taper': {
      // thinner where the hand moved fast, like a brush pen
      let lw = w;
      for (let i = 1; i < pts.length; i++) {
        const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        lw = lw * 0.7 + Math.max(w * 0.25, w * 1.3 - d * 0.06 * (w / 10)) * 0.3;
        g.lineWidth = lw;
        g.beginPath();
        g.moveTo(pts[i - 1].x, pts[i - 1].y);
        g.lineTo(pts[i].x, pts[i].y);
        g.stroke();
      }
      if (pts.length === 1) (path(g, pts), g.stroke());
      break;
    }
    case 'dash':
      g.setLineDash([w * 1.1, w * 1.9]);
      path(g, pts);
      g.stroke();
      break;
    case 'arrow': {
      path(g, pts);
      g.stroke();
      const b = pts[pts.length - 1];
      // direction from a point a little way back
      let a = pts[0];
      for (let i = pts.length - 2; i >= 0; i--)
        if (Math.hypot(b.x - pts[i].x, b.y - pts[i].y) > w * 2.5) {
          a = pts[i];
          break;
        }
      if (a !== b && Math.hypot(b.x - a.x, b.y - a.y) > 1) {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const L = w * 2.6;
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(b.x + Math.cos(ang + 2.5) * L, b.y + Math.sin(ang + 2.5) * L);
        g.lineTo(b.x, b.y);
        g.lineTo(b.x + Math.cos(ang - 2.5) * L, b.y + Math.sin(ang - 2.5) * L);
        g.stroke();
      }
      break;
    }
    case 'neon':
      g.shadowColor = color;
      g.shadowBlur = w * 1.6;
      path(g, pts);
      g.stroke();
      g.stroke();
      g.shadowBlur = 0;
      g.strokeStyle = '#ffffff';
      g.lineWidth = w * 0.38;
      g.stroke();
      break;
    case 'crayon': {
      // grainy wax: a thin base line and many small dabs around it
      g.globalAlpha = 0.45;
      g.lineWidth = w * 0.8;
      path(g, pts);
      g.stroke();
      let k = 1;
      const d = Math.max(1, w * 0.13);
      along(pts, Math.max(1, w * 0.08), (p) => {
        for (let j = 0; j < 7; j++) {
          const r = w * 0.55 * Math.sqrt(rnd(k++));
          const a = rnd(k++) * Math.PI * 2;
          g.globalAlpha = 0.5 + rnd(k++) * 0.5;
          g.fillRect(p.x + Math.cos(a) * r - d / 2, p.y + Math.sin(a) * r - d / 2, d, d);
        }
      });
      g.globalAlpha = 1;
      break;
    }
    case 'highlight':
      g.lineCap = 'butt';
      g.lineWidth = w * 1.8;
      path(g, pts);
      g.stroke();
      g.beginPath();
      g.arc(pts[0].x, pts[0].y, w * 0.9, 0, Math.PI * 2);
      g.fill();
      break;
    case 'stamp':
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `${Math.round(w * 2)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
      along(pts, w * 2.2, (p) => g.fillText(s.stamp || '❤️', p.x, p.y));
      break;
    case 'text': {
      const chars = [...(s.text || 'Leo'), ' '];
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `bold ${Math.round(w * 1.4)}px Montserrat, sans-serif`;
      along(pts, w * 1.15, (p, ang, i) => {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(ang);
        g.fillText(chars[i % chars.length], 0, 0);
        g.restore();
      });
      break;
    }
  }
  ctx.save();
  ctx.globalAlpha = s.brush === 'highlight' ? s.alpha * 0.55 : s.alpha;
  ctx.drawImage(layer, lx, ly);
  layer.width = layer.height = 0;
  ctx.restore();
}

/** The squiggle drawn in each brush tile. */
const SQUIGGLE = (w: number, h: number): Pt[] => {
  const out: Pt[] = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    out.push({ x: w * (0.15 + 0.7 * t), y: h * (0.5 - 0.28 * Math.sin(t * Math.PI * 1.6) + 0.1 * t) });
  }
  return out;
};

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
  const compact = useCompact();
  const [inside, setInside] = useState(false); // phones: a brush is open, its sliders / colour shown (Rafa 26 dic 2026)
  const layers = !compact || inside;
  useToolMemory();
  const settings = useEditor((s) => s.settings);
  const W = settings.width;
  const H = settings.height;
  const [brush, setBrush] = useState<Brush>('pen');
  const [hue, setHue] = useState(0);
  // each brush draws in its tile's colour until the colour bar is touched
  const [pickedColor, setPickedColor] = useState<string | null>('#ffffff');
  const touched = useRef(false);
  const [size, setSize] = useState(16);
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null);
  const [alpha, setAlpha] = useState(100);
  const [stamp, setStamp] = useState(STAMPS[0]);
  const [text, setText] = useState('Leo');
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [redo, setRedo] = useState<Stroke[]>([]);
  const [busy, setBusy] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  // the drawing at the picture's size stays off screen (saved as is); the screen shows a copy at its own size,
  // so lifting the finger doesn't re-show a full-size layer (0.5 s on a Galaxy S22)
  const inkRef = useRef<HTMLCanvasElement>(document.createElement('canvas'));
  const viewRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const cur = useRef<Stroke | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const color = pickedColor ?? barColor(hue);

  // the picture as it is now (the viewer's frame), under the drawing
  useEffect(() => {
    const bg = bgRef.current!;
    for (const c of [bg, inkRef.current!]) {
      c.width = W;
      c.height = H;
    }
    const view = document.querySelector<HTMLCanvasElement>('.canvas-wrap canvas');
    const ctx = bg.getContext('2d')!;
    if (view?.width) ctx.drawImage(view, 0, 0, W, H);
    else {
      ctx.fillStyle = settings.background;
      ctx.fillRect(0, 0, W, H);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the biggest box of the picture's shape that fits the stage
  useLayoutEffect(() => {
    const el = stageRef.current!;
    const fit = () => {
      // inside the stage's padding
      const k = Math.min((el.clientWidth - 24) / W, (el.clientHeight - 24) / H);
      setBox({ w: Math.floor(W * k), h: Math.floor(H * k) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [W, H]);

  // the live layer: the size it is shown at (× pixel ratio), never more than the picture
  useEffect(() => {
    const k = Math.min(1, ((box.w || W) * (window.devicePixelRatio || 1)) / W);
    for (const c of [liveRef.current!, viewRef.current!]) {
      c.width = Math.max(1, Math.round(W * k));
      c.height = Math.max(1, Math.round(H * k));
    }
    viewed.current = [];
  }, [box.w, W, H]);
  const ink = inkRef.current;
  const saving = useRef(false); // (still being written when the tool is gone: freed after)
  useEffect(() => () => void (saving.current || (ink.width = ink.height = 0)), [ink]);

  // replay the strokes: only the new one when a stroke was just added (lifting stays instant), all of them otherwise
  const inked = useRef<Stroke[]>([]);
  const viewed = useRef<Stroke[]>([]);
  const replay = (c: HTMLCanvasElement, done: { current: Stroke[] }, list: Stroke[]) => {
    const ctx = c.getContext('2d')!;
    const prev = done.current;
    const added = list.length === prev.length + 1 && prev.every((s, i) => list[i] === s);
    if (!added) ctx.clearRect(0, 0, c.width, c.height);
    for (const s of added ? list.slice(-1) : list) drawStroke(ctx, scaled(s, c.width / W));
    done.current = list;
  };
  useEffect(() => {
    replay(viewRef.current!, viewed, strokes); // the full-size drawing is made only when saving
  }, [strokes, W, H, box.w]); // eslint-disable-line react-hooks/exhaustive-deps

  const px = () => (size / 400) * Math.max(W, H); // size slider → pixels of the picture
  const point = (e: React.PointerEvent): Pt => {
    const r = liveRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const drawLive = () => {
    const live = liveRef.current!;
    const ctx = live.getContext('2d')!;
    ctx.clearRect(0, 0, live.width, live.height);
    const s = cur.current;
    if (!s) return;
    const k = live.width / W;
    if (s.brush === 'eraser') {
      // show the ink without the erased part: replay + erase on the screen copy
      const view = viewRef.current!;
      const v = view.getContext('2d')!;
      v.clearRect(0, 0, view.width, view.height);
      for (const x of strokes) drawStroke(v, scaled(x, k));
      drawStroke(v, scaled(s, k));
      viewed.current = [];
    } else {
      // the live stroke at the screen's size (the picture's size was re-scaled by the screen on every finger move)
      drawStroke(ctx, scaled(s, k));
    }
  };
  const down = (e: React.PointerEvent) => {
    if (busy) return;
    try {
      (e.target as Element).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    cur.current = { brush, color, w: px(), alpha: alpha / 100, pts: [point(e)], stamp, text };
    drawLive();
  };
  const move = (e: React.PointerEvent) => {
    const s = cur.current;
    if (!s) return;
    const p = point(e);
    const last = s.pts[s.pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) < Math.max(1, W / 800)) return;
    s.pts.push(p);
    drawLive();
  };
  const up = () => {
    const s = cur.current;
    cur.current = null;
    const live = liveRef.current;
    live?.getContext('2d')!.clearRect(0, 0, live.width, live.height);
    if (!s) return;
    setStrokes((x) => [...x, s]);
    setRedo([]);
  };
  const undo = () => {
    const last = strokes[strokes.length - 1];
    if (!last) return;
    setStrokes(strokes.slice(0, -1));
    setRedo([...redo, last]);
  };
  const redoOne = () => {
    const s = redo[redo.length - 1];
    if (!s) return;
    setRedo(redo.slice(0, -1));
    setStrokes([...strokes, s]);
  };
  const clear = () => {
    if (!strokes.length) return;
    setStrokes([...strokes, { brush: 'clear', color: '', w: 0, alpha: 1, pts: [] }]);
    setRedo([]);
  };
  // something visible left? (a "clear" at the end means no)
  const drawn = strokes.length > 0 && strokes[strokes.length - 1].brush !== 'clear';
  // the phone's back button: the last stroke, then out
  const finish = () => (busy ? undefined : apply()); // apply() closes without saving when nothing is drawn
  useToolSteps(() => void finish(), { can: () => strokes.length > 0, run: () => undo(), canRedo: () => redo.length > 0, redo: () => redoOne() });

  const apply = async () => {
    if (!drawn) return onClose();
    setBusy(true);
    try {
      const ink = inkRef.current!;
      saving.current = true;
      // on the photo at once; its full-size PNG is written meanwhile
      const item = await draftPicture({
        shown: copyCanvas(viewRef.current!), width: ink.width, height: ink.height, name: 'Dibujo.png', type: 'image/png',
        make: () => (replay(ink, inked, strokes), encodePicture(ink, 'image/png', 1, true).finally(() => (ink.width = ink.height = 0))),
        failed: (e) => {
          const s = useEditor.getState();
          s.removeMedia(item.id);
          s.setStatus(e instanceof Error ? e.message : 'No se pudo añadir el dibujo');
        },
      });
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

  // brush tiles, drawn once by the stroke code itself
  const tiles = useMemo(() => {
    const out = new Map<Brush, string>();
    for (const b of BRUSHES) {
      if (b.id === 'text') continue;
      const c = newCanvas(96, 72);
      drawStroke(c.getContext('2d')!, { brush: b.id, color: b.color, w: b.id === 'stamp' ? 9 : b.id === 'highlight' ? 7 : 9, alpha: 1, pts: SQUIGGLE(96, 72), stamp: '❤️' });
      out.set(b.id, c.toDataURL());
    }
    return out;
  }, []);

  const pickBar = (el: HTMLElement, e: React.PointerEvent) => {
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    const at = (ev: { clientX: number }) => {
      const r = el.getBoundingClientRect();
      setHue(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)));
      setPickedColor(null);
      touched.current = true;
      if (brush === 'eraser' || brush === 'stamp') setBrush('pen');
    };
    at(e);
    // only while THIS press lasts: a mouse merely passing over the bar later must never pick a colour
    // (a listener left behind made hovering switch the eraser back to the pen)
    const id = e.pointerId;
    const stop = followPointer(
      (ev) => {
        if (ev.pointerId !== id) return;
        if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) return stop();
        at(ev);
      },
      undefined,
      { cancel: true },
    );
  };
  const chooseBrush = (b: Brush) => {
    setBrush(b);
    const def = BRUSHES.find((x) => x.id === b);
    if (def && !touched.current) setPickedColor(def.color);
  };

  return (
    <div className="doodle" data-testid="draw-dialog">
      <div className="doodle-stage" ref={stageRef}>
        <div
          className="doodle-box"
          style={{ width: box.w, height: box.h, position: 'relative', cursor: brush === 'text' ? 'crosshair' : 'none' }}
          onPointerMove={(e) => {
            // the brush's real size as a ring around the pointer (the eraser above all)
            const r = e.currentTarget.getBoundingClientRect();
            setRing(e.pointerType === 'touch' && !e.buttons ? null : { x: e.clientX - r.left, y: e.clientY - r.top });
          }}
          onPointerLeave={() => setRing(null)}
        >
          {brush !== 'text' && <BrushSizePreview d={Math.max(4, px() * (brush === 'eraser' ? 1.6 : 1) * (box.w / (W || 1)))} />}
          {ring && brush !== 'text' && (
            <span className="brush-ring cutout-ring" style={{ left: ring.x, top: ring.y, width: Math.max(4, px() * (brush === 'eraser' ? 1.6 : 1) * (box.w / (W || 1))), height: Math.max(4, px() * (brush === 'eraser' ? 1.6 : 1) * (box.w / (W || 1))) }} />
          )}
          <canvas ref={bgRef} />
          <canvas ref={viewRef} />
          <canvas ref={liveRef} className="draw-ink" data-testid="draw-ink" data-loupe onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        </div>
      </div>
      <div className="doodle-panel">
        <ToolHead onClose={() => void finish()} closeId="draw-apply" closeDisabled={busy} onUndo={undo} canUndo={strokes.length > 0} onRedo={redoOne} canRedo={redo.length > 0} back={strokes.length} fwd={redo.length} title="Pincel" layer={compact && inside ? { title: brush === 'eraser' ? 'Goma' : (BRUSHES.find((b) => b.id === brush)?.label ?? 'Pincel'), onBack: () => setInside(false) } : undefined}>
          <button className="icon-btn" title="Borrar todo lo dibujado" onClick={clear} disabled={!drawn}>
            <RotateCcw size={20} />
          </button>
        </ToolHead>
        {compact ? (
          inside && <>
            <ToolSlider label="Tamaño" value={size} min={2} max={60} onChange={setSize} />
            <ToolSlider label="Opacidad" value={alpha} shown={`${Math.round(alpha)} %`} min={10} max={100} disabled={brush === 'eraser'} onChange={setAlpha} />
          </>
        ) : <div className="doodle-sliders">
          <label title="Tamaño">
            <span className="doodle-ico size" style={{ ['--d' as string]: `${6 + size / 4}px` }} />
            <Range min={2} max={60} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <label title="Opacidad">
            <span className="doodle-ico checker" />
            <Range min={10} max={100} value={alpha} disabled={brush === 'eraser'} onChange={(e) => setAlpha(Number(e.target.value))} />
          </label>
        </div>}
        {layers && (brush === 'stamp' ? (
          <div className="draw-stamps">
            {STAMPS.map((s) => (
              <button key={s} className={stamp === s ? 'on' : ''} onClick={() => setStamp(s)}>
                {s}
              </button>
            ))}
          </div>
        ) : (
          <div className="doodle-bar" data-testid="draw-color" onPointerDown={(e) => pickBar(e.currentTarget, e)}>
            <span className="doodle-knob" style={{ left: `${hue * 100}%`, background: color }} />
          </div>
        ))}
        {layers && brush === 'text' && <input className="draw-text" value={text} maxLength={40} onChange={(e) => setText(e.target.value)} placeholder="Escribe el texto del trazo" translate="no" />}
        {!(compact && inside) && <div className="doodle-brushes">
          <button className={`eraser ${brush === 'eraser' ? 'active' : ''}`} data-brush="eraser" title="Goma" onClick={() => (setBrush('eraser'), setInside(true))}>
            <Eraser size={26} />
          </button>
          {BRUSHES.map((b) => (
            <button key={b.id} className={brush === b.id ? 'active' : ''} data-brush={b.id} title={b.label} onClick={() => (chooseBrush(b.id), setInside(true))}>
              {b.id === 'text' ? <Type size={26} /> : <img src={tiles.get(b.id)} alt="" draggable={false} />}
            </button>
          ))}
        </div>}
      </div>
    </div>
  );
}
