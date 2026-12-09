import { useEffect, useRef, useState } from "react";
import { useLeaveTool } from '../lib/leaveTool';
import { contrastMap, isCoherent, regionPick, thresholdPick } from '../lib/lassoPick';
import { useBack } from '../lib/backButton';
import {
  Brush,
  Check,
  Droplets,
  Grid3x3,
  Redo2,
  Sparkles,
  Stamp,
  Undo2,
  Wand2,
  X,
  Eraser,
  LassoSelect,
} from "lucide-react";
import ZoomStage from "./ZoomStage";
import AiLoader from "./AiLoader";
import Range from "./Range";
import { useEditor } from "../store/editor";
import type { MediaClip } from "../types";
import {
  cancelErase,
  eraseInVideo,
  eraseJob,
  eraseOnCanvas,
  onEraseJobs,
  replacePicture,
  sourceFrame,
  warmupEraser,
  type EraseQuality,
} from "../lib/objectRemoval";
import { useToolMemory } from '../lib/toolMemory';

/** What the dialog does: AI erase, or (photos) clone stamp / mosaic / blur painted by hand. */
export type EraseMode = "erase" | "clone" | "mosaic" | "blur";

let openFn: ((clipId: string, mode: EraseMode) => void) | null = null;
/** Opens "Borrar objetos" (or, for photos, Clonar / Mosaico / Desenfoque) for a photo or video clip. */
export function openEraser(clipId: string, mode: EraseMode = "erase") {
  openFn?.(clipId, mode);
}

type Tool = "brush" | "rub" | "smart" | "lasso";

/**
 * "Borrar / mosaico" (like Hypic): paint over what should disappear (brush, box, or tap an object) and the AI fills it
 * in; on photos also Clonar (copy one place onto another), Mosaico (pixelate) and Desenfoque (blur) with a brush.
 * Photos: the result is a new picture (undoable). Videos: AI erase only, the same area on every frame, in the background.
 */
export default function EraseDialog() {
  const [open, setOpen] = useState<{ clipId: string; mode: EraseMode } | null>(
    null,
  );
  useEffect(() => {
    openFn = (clipId, mode) => setOpen({ clipId, mode });
    return () => {
      openFn = null;
    };
  }, []);
  if (!open) return null;
  return (
    <EraseEditor
      key={open.clipId + open.mode}
      clipId={open.clipId}
      mode0={open.mode}
      onClose={() => setOpen(null)}
    />
  );
}

const MODES: { id: EraseMode; label: string; icon: React.ReactNode }[] = [
  { id: "clone", label: "Clonar", icon: <Stamp size={26} /> },
  { id: "mosaic", label: "Mosaico", icon: <Grid3x3 size={26} /> },
  { id: "blur", label: "Desenfoque", icon: <Droplets size={26} /> },
];

/**
 * Layout like phone photo editors: first a choice (Básico = quick AI, Avanzado = LaMa, plus Clonar / Mosaico /
 * Desenfoque on photos), then the picture full screen with undo / redo · «Eliminar» · ✕, one size slider and three
 * tools (tap an object, brush, eraser for the red strokes). Each «Eliminar» bakes into the working picture, so you can
 * keep erasing; ✓ on the first screen saves it (one undo step). Two fingers zoom in to paint small things.
 */
function EraseEditor({
  clipId,
  mode0,
  onClose,
}: {
  clipId: string;
  mode0: EraseMode;
  onClose: () => void;
}) {
  useToolMemory();
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as
    MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const isVideo = media?.kind === "video";
  const [phase, setPhase] = useState<"pick" | "work">(
    isVideo || mode0 !== "erase" ? "work" : "pick",
  );
  const [mode, setMode] = useState<EraseMode>(isVideo ? "erase" : mode0);
  const [tool, setTool] = useState<Tool>("brush");
  const [size, setSize] = useState(40);
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null);
  const [amount, setAmount] = useState(50); // mosaic cell / blur strength
  const [quality, setQuality] = useState<EraseQuality>(
    isVideo ? "fast" : "high",
  );
  const [dl, setDl] = useState<number | null>(null); // model download 0…1
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [painted, setPainted] = useState(false);
  const [edited, setEdited] = useState(false); // something baked into the working picture
  const [cloneFrom, setCloneFrom] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [dims, setDims] = useState({ w: 1, h: 1 });
  const [, force] = useState(0);
  useEffect(() => onEraseJobs(() => force((n) => n + 1)), []);
  const job = eraseJob(clipId);

  const frameRef = useRef<HTMLCanvasElement | null>(null); // the working picture (every «Eliminar» lands here)
  const workRef = useRef<HTMLCanvasElement | null>(null); // clone / mosaic / blur result so far
  const fxRef = useRef<HTMLCanvasElement | null>(null); // the whole picture pixelated / blurred (revealed by painting)
  const viewRef = useRef<HTMLCanvasElement>(null);
  const maskRef = useRef<HTMLCanvasElement>(null); // red strokes, full size
  const history = useRef<ImageData[]>([]);
  const redoStack = useRef<ImageData[]>([]);
  const pictures = useRef<HTMLCanvasElement[]>([]); // pictures before each «Eliminar» (undo goes back through them)
  const drag = useRef<{
    x: number;
    y: number;
    snap: ImageData;
    offset?: { x: number; y: number };
  } | null>(null);
  const zoom = useRef(1);
  const handMode = mode !== "erase";

  const copy = (c: HTMLCanvasElement) => {
    const o = document.createElement("canvas");
    o.width = c.width;
    o.height = c.height;
    o.getContext("2d")!.drawImage(c, 0, 0);
    return o;
  };

  // load the picture under the playhead (and warm the quick model up)
  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    void warmupEraser("fast").catch(() => {});
    sourceFrame(clip, media, useEditor.getState().time)
      .then((c) => {
        if (!alive) return;
        frameRef.current = c; // sourceFrame gives a fresh canvas: no copy (28 MP photos: each copy costs)
        for (const el of [viewRef.current!, maskRef.current!]) {
          el.width = c.width;
          el.height = c.height;
        }
        if (handMode) workRef.current = copy(c); // erase mode never uses it (switching modes copies it)
        viewRef.current!.getContext("2d")!.drawImage(c, 0, 0);
        setDims({ w: c.width, h: c.height });
        setReady(true);
      })
      .catch((e) =>
        setError(e instanceof Error ? e.message : "No se pudo abrir la imagen"),
      );
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // mosaic / blur: the whole picture made once, painting reveals it
  useEffect(() => {
    if (!ready || phase !== "work" || (mode !== "mosaic" && mode !== "blur"))
      return;
    const src = frameRef.current!;
    const fx = document.createElement("canvas");
    fx.width = src.width;
    fx.height = src.height;
    const ctx = fx.getContext("2d")!;
    const long = Math.max(src.width, src.height);
    if (mode === "mosaic") {
      const cell = Math.max(
        4,
        Math.round((long / 400) * (0.3 + (amount / 100) * 2.2)),
      );
      const tiny = document.createElement("canvas");
      tiny.width = Math.max(1, Math.round(src.width / cell));
      tiny.height = Math.max(1, Math.round(src.height / cell));
      tiny.getContext("2d")!.drawImage(src, 0, 0, tiny.width, tiny.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiny, 0, 0, fx.width, fx.height);
    } else {
      ctx.filter = `blur(${Math.round((long / 1000) * (2 + (amount / 100) * 28))}px)`;
      ctx.drawImage(src, 0, 0);
      ctx.filter = "none";
    }
    fxRef.current = fx;
  }, [ready, mode, amount, phase]);

  // brush sizes are on-screen sizes: zoomed in, they cover less of the picture
  const scale = () => {
    const el = maskRef.current!;
    return el.width / el.getBoundingClientRect().width;
  };
  const point = (e: React.PointerEvent) => {
    const r = maskRef.current!.getBoundingClientRect();
    const k = scale();
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const mctx = () =>
    maskRef.current!.getContext("2d", { willReadFrequently: true })!;
  const vctx = () => viewRef.current!.getContext("2d")!;
  const showPicture = () =>
    vctx().drawImage(handMode ? workRef.current! : frameRef.current!, 0, 0);
  const clearMask = () => {
    history.current = [];
    redoStack.current = [];
    mctx().clearRect(0, 0, maskRef.current!.width, maskRef.current!.height);
    setPainted(false);
  };

  /* ---- hand tools (photos): clone / mosaic / blur painted straight into the work picture ---- */
  const handStroke = (
    a: { x: number; y: number },
    b: { x: number; y: number },
    offset?: { x: number; y: number },
  ) => {
    const work = workRef.current!.getContext("2d")!;
    const r = (size * scale()) / 2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(len / (r / 3)));
    work.save();
    work.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      work.moveTo(x + r, y);
      work.arc(x, y, r, 0, Math.PI * 2);
    }
    work.clip();
    if (mode === "clone" && offset)
      work.drawImage(frameRef.current!, offset.x, offset.y);
    else if (fxRef.current) work.drawImage(fxRef.current, 0, 0);
    work.restore();
    vctx().drawImage(workRef.current!, 0, 0);
  };

  const snapshot = () =>
    handMode
      ? workRef
          .current!.getContext("2d")!
          .getImageData(0, 0, workRef.current!.width, workRef.current!.height)
      : mctx().getImageData(
          0,
          0,
          maskRef.current!.width,
          maskRef.current!.height,
        );
  const pushHistory = () => {
    history.current.push(snapshot());
    if (history.current.length > 20) history.current.shift();
    redoStack.current = [];
  };

  const down = async (e: React.PointerEvent) => {
    if (!ready || busy || job || phase !== "work") return;
    const p = point(e);
    if (handMode) {
      if (mode === "clone" && (!cloneFrom || e.altKey)) {
        setCloneFrom(p); // first tap (or ⌥/Alt + click) = where to copy from
        return;
      }
      (e.target as Element).setPointerCapture(e.pointerId);
      pushHistory();
      const offset =
        mode === "clone" && cloneFrom
          ? { x: p.x - cloneFrom.x, y: p.y - cloneFrom.y }
          : undefined;
      drag.current = {
        ...p,
        snap: history.current[history.current.length - 1],
        offset,
      };
      handStroke(p, p, offset);
      setPainted(true);
      return;
    }
    pushHistory();
    if (tool === "smart") {
      // first tap: the small thing right under the finger (a pen stroke, a sticker, a spot), found by its colour;
      // the same spot again: the whole object / person (MagicTouch)
      const last = lastTap.current;
      const again = !!last && Math.hypot(last.x - p.x, last.y - p.y) < 0.03 * Math.max(dims.w, dims.h);
      lastTap.current = again ? null : p;
      if (!again) {
        const el = maskRef.current!;
        const region = regionAt(frameRef.current!, el.width, el.height, p.x, p.y);
        if (region) {
          paintSel(region);
          setPainted(true);
          setTapHint(true);
          return;
        }
      }
      setTapHint(false);
      setBusy("select");
      setError(null);
      try {
        const { selectAt, loadMagicTouch } = await import("../ai/magicTouch");
        await loadMagicTouch((q) => setDl(q < 1 ? q : null));
        setDl(null);
        const sel = await selectAt(frameRef.current!, p.x, p.y);
        paintSel(sel);
        setPainted(true);
      } catch (err) {
        history.current.pop();
        setError(err instanceof Error ? err.message : "No se pudo seleccionar");
      } finally {
        setBusy(null);
        setDl(null);
      }
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { ...p, snap: history.current[history.current.length - 1] };
    if (tool === "lasso") {
      lassoPts.current = [p]; // «Lazo»: a loop around the object; everything inside it goes red on release
      return;
    }
    stroke(p, p);
  };
  const lassoPts = useRef<{ x: number; y: number }[] | null>(null);
  const lastTap = useRef<{ x: number; y: number } | null>(null);
  // the loop being drawn (and, closed, while the AI looks inside it): mask pixels, start point, px per screen px
  const [ants, setAnts] = useState<{ pts: string; start: { x: number; y: number }; closed: boolean; k: number } | null>(null);
  const antsRaf = useRef(0);
  const [tapHint, setTapHint] = useState(false);
  /** marks a selection (1 = picked, one byte per mask pixel) in red on the mask */
  const paintSel = (sel: ArrayLike<number>) => {
    const el = maskRef.current!;
    const ctx = mctx();
    const img = ctx.getImageData(0, 0, el.width, el.height);
    for (let i = 0; i < sel.length; i++)
      if (sel[i]) {
        img.data[i * 4] = 255;
        img.data[i * 4 + 1] = 40;
        img.data[i * 4 + 2] = 80;
        img.data[i * 4 + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
  };
  /**
   * The small thing under a tap: a flood fill from the tapped colour (and, if that runs away, from a few points around
   * it), kept only when it is a closed, small area — a stroke, a sticker, a spot — never half the picture.
   */
  function regionAt(pic: HTMLCanvasElement, W: number, H: number, tx: number, ty: number): Uint8Array | null {
    const px = pic.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H).data;
    const R = Math.round(0.18 * Math.max(W, H));
    const wx0 = Math.max(0, Math.round(tx) - R), wy0 = Math.max(0, Math.round(ty) - R);
    const wx1 = Math.min(W - 1, Math.round(tx) + R), wy1 = Math.min(H - 1, Math.round(ty) + R);
    const maxArea = 0.03 * W * H;
    const fill = (sx: number, sy: number): Uint8Array | null => {
      const s0 = (sy * W + sx) * 4;
      const sr = px[s0], sg = px[s0 + 1], sb = px[s0 + 2];
      const T = 22 * 22 * 9; // tight: a pen stroke stops where the colour changes, even against darker lashes or hair
      const out = new Uint8Array(W * H);
      const stack = [sy * W + sx];
      out[sy * W + sx] = 1;
      let area = 0;
      while (stack.length) {
        const i = stack.pop()!;
        area++;
        if (area > maxArea) return null;
        const x = i % W, y = (i - x) / W;
        if (x <= wx0 || y <= wy0 || x >= wx1 || y >= wy1) return null; // reached the window's edge: not a small thing
        for (const n of [i - 1, i + 1, i - W, i + W]) {
          if (out[n]) continue;
          const j = n * 4, dr = px[j] - sr, dg = px[j + 1] - sg, db = px[j + 2] - sb;
          if (2 * dr * dr + 4 * dg * dg + 3 * db * db < T) {
            out[n] = 1;
            stack.push(n);
          }
        }
      }
      return area >= 6 ? out : null;
    };
    const r = Math.max(3, Math.round(0.008 * Math.max(W, H)));
    const seeds: [number, number][] = [[Math.round(tx), Math.round(ty)]];
    for (let k = 0; k < 8; k++) seeds.push([Math.round(tx + Math.cos((k * Math.PI) / 4) * r), Math.round(ty + Math.sin((k * Math.PI) / 4) * r)]);
    let best: Uint8Array | null = null, bestArea = Infinity;
    for (const [x, y] of seeds) {
      if (x <= wx0 || y <= wy0 || x >= wx1 || y >= wy1) continue;
      const m = fill(x, y);
      if (!m) continue;
      let a = 0;
      for (let i = 0; i < m.length; i++) a += m[i];
      if (a < bestArea) (best = m, bestArea = a);
      if (x === Math.round(tx) && y === Math.round(ty)) break; // what's right under the finger wins
    }
    if (!best) return null;
    // grow 2 px: the stroke's soft, anti-aliased edge
    const grown = new Uint8Array(best);
    for (let y = 2; y < H - 2; y++)
      for (let x = 2; x < W - 2; x++) {
        if (!best[y * W + x]) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) grown[(y + dy) * W + x + dx] = 1;
      }
    return grown;
  }
  /**
   * «Lazo» snaps to the object: MagicTouch is asked at a few points inside the loop (its middle and halfway to its
   * ends), the answers are joined and kept inside the loop (a little wider, so edges / shadows stay in). If the AI
   * finds nothing sensible, the whole loop is used, as drawn.
   */
  const snapLasso = async (L: { x: number; y: number }[], snap?: ImageData) => {
    const el = maskRef.current!;
    const W = el.width;
    const H = el.height;
    const poly = new OffscreenCanvas(W, H);
    const pg = poly.getContext('2d')!;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cx = 0, cy = 0;
    for (const q of L) {
      x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
      cx += q.x / L.length; cy += q.y / L.length;
    }
    const path = new Path2D();
    L.forEach((q, i) => (i ? path.lineTo(q.x, q.y) : path.moveTo(q.x, q.y)));
    path.closePath();
    pg.fillStyle = '#fff';
    pg.strokeStyle = '#fff';
    pg.lineWidth = Math.max(4, 0.06 * Math.max(x1 - x0, y1 - y0)); // the loop a little wider
    pg.fill(path);
    pg.stroke(path);
    const loop = pg.getImageData(0, 0, W, H).data;
    let loopArea = 0;
    for (let i = 3; i < loop.length; i += 4) if (loop[i]) loopArea++;
    const fillLoop = () => drawLassoPoints(L, snap, true);
    setBusy('select');
    setError(null);
    try {
      // 1) what doesn't belong: pixels inside the loop whose colour is far from every colour ON the loop (the
      //    surroundings) — a pen stroke on a wall, a sticker, a person against a plain background. Precise and instant.
      const count = (m: Uint8Array) => {
        let c = 0;
        for (let i = 0; i < m.length; i++) c += m[i];
        return c;
      };
      const px = frameRef.current!.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H).data;
      const bg: number[][] = [];
      const step = Math.max(1, Math.floor(L.length / 96));
      for (let i = 0; i < L.length; i += step) {
        const j = (Math.round(Math.min(H - 1, Math.max(0, L[i].y))) * W + Math.round(Math.min(W - 1, Math.max(0, L[i].x)))) * 4;
        bg.push([px[j], px[j + 1], px[j + 2]]);
      }
      const box = { x0: Math.max(0, Math.floor(x0)), y0: Math.max(0, Math.floor(y0)), x1: Math.min(W, Math.ceil(x1) + 1), y1: Math.min(H, Math.ceil(y1) + 1) };
      const inside = (i: number) => loop[i * 4 + 3] > 0;
      const map = contrastMap(px, W, H, inside, bg, box);
      // a) strict: what clearly isn't the surroundings, if it is one clean shape (a pen stroke, a sticker); busy
      //    surroundings (hair) raise the distance step by step, a pale stroke on a pale wall lowers it
      let pick: Uint8Array = new Uint8Array(0);
      let n = 0;
      for (const t of [48, 60, 75, 95, 36, 28]) {
        const m = thresholdPick(map, t);
        const c = count(m);
        if (c >= loopArea * 0.003 && c <= loopArea * 0.6 && isCoherent(m, W, box)) {
          pick = grow2(m, W, H);
          n = count(pick);
          break;
        }
      }
      // b) scattered (an eye: white, iris, lashes): the whole region that differs from the surroundings, holes filled
      if (!n) {
        const m = regionPick(map, W, box, inside);
        const c = count(m);
        if (c >= loopArea * 0.02 && c <= loopArea * 0.92) {
          pick = m;
          n = c;
        }
      }
      if (!n) pick = new Uint8Array(W * H);
      // 2) nothing stands out (or almost everything does): ask the AI for the object under the loop
      if (!n) {
        const { selectAt, loadMagicTouch } = await import('../ai/magicTouch');
        await loadMagicTouch((q) => setDl(q < 1 ? q : null));
        setDl(null);
        const probe = [
          { x: cx, y: cy },
          { x: (cx + x0) / 2, y: cy },
          { x: (cx + x1) / 2, y: cy },
          { x: cx, y: (cy + y0) / 2 },
          { x: cx, y: (cy + y1) / 2 },
        ].filter((q) => pg.isPointInPath(path, q.x, q.y));
        pick = new Uint8Array(W * H);
        for (const q of probe) {
          const sel = await selectAt(frameRef.current!, q.x, q.y);
          for (let i = 0; i < sel.length; i++) if (sel[i] && loop[i * 4 + 3]) pick[i] = 1;
        }
        n = 0;
        for (let i = 0; i < pick.length; i++) n += pick[i];
        // the AI's answer is the loop itself (a person all around it): no better than the loop
        if (n < loopArea * 0.08 || n > loopArea * 0.92) return fillLoop();
      }
      const ctx = mctx();
      if (snap) ctx.putImageData(snap, 0, 0);
      const img = ctx.getImageData(0, 0, W, H);
      for (let i = 0; i < pick.length; i++)
        if (pick[i]) {
          img.data[i * 4] = 255;
          img.data[i * 4 + 1] = 40;
          img.data[i * 4 + 2] = 80;
          img.data[i * 4 + 3] = 255;
        }
      ctx.putImageData(img, 0, 0);
      setPainted(true);
    } catch {
      fillLoop();
    } finally {
      setBusy(null);
      setDl(null);
    }
  };
  /** a pick grown 2 px: the soft, anti-aliased edge of a stroke goes too */
  function grow2(m: Uint8Array, W: number, H: number) {
    const out = new Uint8Array(m);
    for (let y = 2; y < H - 2; y++)
      for (let x = 2; x < W - 2; x++) {
        if (!m[y * W + x]) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) out[(y + dy) * W + x + dx] = 1;
      }
    return out;
  }
  const drawLassoPoints = (L: { x: number; y: number }[], snap: ImageData | undefined, fill: boolean) => {
    lassoPts.current = L;
    drag.current = { ...L[0], snap } as typeof drag.current;
    drawLasso(fill);
    lassoPts.current = null;
    drag.current = null;
    if (fill) setPainted(true);
  };
  /** the loop so far (a line), or filled when `fill` (on release), over the mask as it was before */
  const drawLasso = (fill: boolean) => {
    const L = lassoPts.current;
    const snap = drag.current?.snap;
    if (!L) return;
    if (!fill) {
      // while drawing: marching ants on an overlay (the mask itself is untouched until the selection is known)
      if (!antsRaf.current)
        antsRaf.current = requestAnimationFrame(() => {
          antsRaf.current = 0;
          const P = lassoPts.current;
          if (P) setAnts({ pts: P.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' '), start: P[0], closed: false, k: scale() });
        });
      return;
    }
    const ctx = mctx();
    if (snap) ctx.putImageData(snap, 0, 0);
    ctx.save();
    ctx.fillStyle = "rgba(255, 40, 80, 1)";
    ctx.beginPath();
    L.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  const stroke = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const ctx = mctx();
    ctx.save();
    ctx.globalCompositeOperation =
      tool === "rub" ? "destination-out" : "source-over";
    ctx.strokeStyle = "rgba(255, 40, 80, 1)";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = size * scale();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x + 0.01, b.y);
    ctx.stroke();
    ctx.restore();
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    if (lassoPts.current) {
      lassoPts.current.push(p);
      drawLasso(false);
      return;
    }
    if (handMode) handStroke(d, p, d.offset);
    else stroke(d, p);
    d.x = p.x;
    d.y = p.y;
  };
  const up = () => {
    if (!drag.current) return;
    if (lassoPts.current) {
      const L = lassoPts.current;
      const snap = drag.current.snap;
      lassoPts.current = null;
      drag.current = null;
      // a loop too small to mean anything is dropped; otherwise the AI finds the object inside it
      cancelAnimationFrame(antsRaf.current);
      antsRaf.current = 0;
      if (L.length > 4) {
        setAnts({ pts: L.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' '), start: L[0], closed: true, k: scale() });
        void snapLasso(L, snap).finally(() => setAnts(null));
      } else {
        setAnts(null);
        if (snap) mctx().putImageData(snap, 0, 0);
      }
      return;
    }
    drag.current = null;
    if (!handMode) setPainted(hasPaint());
  };
  // a second finger: it was a pinch, not a stroke
  const cancelStroke = () => {
    if (!drag.current) return;
    lassoPts.current = null;
    setAnts(null);
    drag.current = null;
    undo();
  };

  /** Is anything painted? Read on a small copy (reading the full-size mask cost ~1 s on a phone for 28 MP). */
  const hasPaint = () => {
    const el = maskRef.current!;
    const k = Math.min(1, 256 / Math.max(el.width, el.height));
    const w = Math.max(1, Math.round(el.width * k));
    const h = Math.max(1, Math.round(el.height * k));
    const t = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
    t.drawImage(el, 0, 0, w, h);
    const d = t.getImageData(0, 0, w, h).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
    return false;
  };

  /** 255 where painted, the picture's size */
  const maskBytes = () => {
    const el = maskRef.current!;
    const d = mctx().getImageData(0, 0, el.width, el.height).data;
    const m = new Uint8Array(el.width * el.height);
    let any = false;
    for (let i = 0; i < m.length; i++)
      if (d[i * 4 + 3] > 20) {
        m[i] = 255;
        any = true;
      }
    return any ? m : null;
  };

  const undo = () => {
    const prev = history.current.pop();
    if (prev) {
      redoStack.current.push(snapshot());
      if (handMode) {
        workRef.current!.getContext("2d")!.putImageData(prev, 0, 0);
        vctx().drawImage(workRef.current!, 0, 0);
        setPainted(history.current.length > 0);
      } else {
        mctx().putImageData(prev, 0, 0);
        setPainted(hasPaint());
      }
      return;
    }
    // no strokes left: step back over the last «Eliminar»
    const pic = !handMode && pictures.current.pop();
    if (pic) {
      frameRef.current = pic;
      showPicture();
      setEdited(pictures.current.length > 0);
    }
  };
  const redo = () => {
    const next = redoStack.current.pop();
    if (!next) return;
    history.current.push(snapshot());
    if (handMode) {
      workRef.current!.getContext("2d")!.putImageData(next, 0, 0);
      vctx().drawImage(workRef.current!, 0, 0);
      setPainted(true);
    } else {
      mctx().putImageData(next, 0, 0);
      setPainted(hasPaint());
    }
  };

  const progress = (q: number) => setDl(q < 1 ? q : null);

  /** «Eliminar»: the AI fills the painted part; the result becomes the working picture (keep erasing, or ✓). */
  const eliminate = async () => {
    const m = maskBytes();
    if (!m || !frameRef.current || !clip) return;
    if (isVideo) {
      // video: the same area on every frame, in the background (bottom-right card) so you can keep editing
      const el = maskRef.current!;
      void eraseInVideo(clip.id, m, el.width, el.height);
      useEditor
        .getState()
        .setStatus("Borrando objetos en segundo plano: puedes seguir editando");
      onClose();
      return;
    }
    setBusy("erase");
    setError(null);
    try {
      const c = copy(frameRef.current);
      await eraseOnCanvas(c, m, quality, progress);
      pictures.current.push(frameRef.current);
      frameRef.current = c;
      vctx().drawImage(c, 0, 0);
      clearMask();
      setEdited(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo borrar");
    } finally {
      setBusy(null);
      setDl(null);
    }
  };

  const open = (m: EraseMode, q?: EraseQuality) => {
    setMode(m);
    if (q) setQuality(q);
    if (m !== "erase") workRef.current = copy(frameRef.current!);
    setCloneFrom(null);
    clearMask();
    setTool("brush");
    setPhase("work");
  };
  /** leave a tool: hand modes keep (✓) or drop (✕) their strokes; AI erase keeps what was eliminated */
  const leave = (keep: boolean) => {
    if (handMode && keep && painted) {
      pictures.current.push(frameRef.current!);
      frameRef.current = copy(workRef.current!);
      setEdited(true);
    }
    clearMask();
    vctx().drawImage(frameRef.current!, 0, 0);
    if (isVideo || mode0 !== "erase")
      return keep && handMode ? void save() : onClose();
    setPhase("pick");
  };

  const save = async () => {
    if (!clip || !media || !frameRef.current) return;
    if (!edited && !(handMode && painted)) return onClose();
    setBusy("save");
    try {
      const label =
        mode === "clone"
          ? "clonado"
          : mode === "mosaic"
            ? "mosaico"
            : mode === "blur"
              ? "desenfoque"
              : "sin objetos";
      await replacePicture(
        clip.id,
        media,
        handMode && phase === "work" ? workRef.current! : frameRef.current,
        label,
        "Foto retocada",
      );
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar");
      setBusy(null);
    }
  };

  useLeaveTool(() => (busy ? undefined : void save()));
  // the phone's back button: the last stroke / «Eliminar», then back to the first screen, then out
  useBack(() => {
    if (busy) return;
    if (history.current.length || (!handMode && pictures.current.length)) return undo();
    if (phase === 'work' && !isVideo && mode0 === 'erase') return leave(true);
    void save(); // no «Aplicar»: leaving keeps what was done (⌘Z in the project takes it back)
  }, {
    can: () => !busy && (history.current.length > 0 || (!handMode && pictures.current.length > 0)),
    run: () => void undo(),
    canRedo: () => !busy && !job && redoStack.current.length > 0,
    redo: () => void redo(),
  });

  if (!clip || !media) return null;
  const frames = isVideo ? Math.round(clip.duration * clip.speed * 30) : 1;
  const hint =
    phase !== "work"
      ? null
      : mode === "clone"
        ? cloneFrom
          ? "Pinta donde quieras copiarlo"
          : "Toca el sitio que quieres copiar"
        : mode === "erase" && tool === "lasso"
          ? "Rodea el objeto: la IA se ajusta a su borde"
        : mode === "erase" && tool === "smart"
          ? tapHint
            ? "¿Querías algo más grande? Toca otra vez en el mismo sitio"
            : "Toca un objeto para elegirlo (otra vez en el mismo sitio: el objeto entero)"
          : null;

  return (
    <div
      className="doodle erase-full"
      data-mode={mode}
      data-testid="erase-dialog"
    >
      <div
        className="stage-wrap"
        onPointerMove={(e) => {
          // the brush's real size as a ring around the pointer
          const r = e.currentTarget.getBoundingClientRect();
          setRing(e.pointerType === 'touch' && !e.buttons ? null : { x: e.clientX - r.left, y: e.clientY - r.top });
        }}
        onPointerLeave={() => setRing(null)}
      >
        {ring && phase === 'work' && !((tool === 'smart' || tool === 'lasso') && !handMode) && !(mode === 'clone' && !cloneFrom) && (
          <span className="brush-ring cutout-ring" style={{ left: ring.x, top: ring.y, width: size, height: size }} />
        )}
        <ZoomStage
          w={dims.w}
          h={dims.h}
          onPinchStart={cancelStroke}
          onZoom={(z) => (zoom.current = z)}
        >
          <canvas ref={viewRef} />
          <canvas
            ref={maskRef}
            className="erase-mask draw-ink"
            data-testid="erase-mask"
            data-loupe
            onPointerDown={(e) => void down(e)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            style={{
              cursor: tool === "smart" && !handMode ? "pointer" : (tool === "lasso" && !handMode) || (mode === "clone" && !cloneFrom) ? "crosshair" : "none",
              opacity: phase === "work" ? 0.55 : 0,
            }}
          />
          {ants && (
            // «Lazo» like desktop editors: marching ants (white + dark dashes) around a soft tint, a dot where it began
            <svg className={`lasso-ants ${ants.closed ? 'closed' : ''}`} viewBox={`0 0 ${dims.w} ${dims.h}`} preserveAspectRatio="none" aria-hidden>
              <polygon points={ants.pts} className="lasso-fill" />
              {ants.closed ? <polygon points={ants.pts} className="lasso-base" /> : <polyline points={ants.pts} className="lasso-base" />}
              {ants.closed ? <polygon points={ants.pts} className="lasso-dash" /> : <polyline points={ants.pts} className="lasso-dash" />}
              {!ants.closed && <circle cx={ants.start.x} cy={ants.start.y} r={6 * ants.k} className="lasso-start" />}
            </svg>
          )}
          {mode === "clone" && phase === "work" && cloneFrom && (
            <span
              className="clone-origin"
              style={{
                left: `${(cloneFrom.x / dims.w) * 100}%`,
                top: `${(cloneFrom.y / dims.h) * 100}%`,
              }}
            />
          )}
          {!ready && !error && (
            <div className="erase-loading">Cargando imagen…</div>
          )}
        </ZoomStage>
        {(busy === "erase" || busy === "select" || busy === "save") && (
          <AiLoader key={busy} progress={dl !== null ? dl * 0.7 : undefined} />
        )}
      </div>

      {phase === "pick" ? (
        <div className="doodle-panel">
          <div className="doodle-head">
            <button
              className="icon-btn"
              title="Cerrar (se guarda)"
              data-testid="erase-apply"
              onClick={() => void save()}
              disabled={!!busy}
            >
              <X size={22} />
            </button>
            <button
              className="icon-btn"
              title="Deshacer (⌘Z)"
              onClick={undo}
              disabled={!edited || !!busy}
            >
              <Undo2 size={20} />
            </button>
            <b className="doodle-title">Eliminar</b>
            <span className="icon-btn-space" />
          </div>
          <div className="tool-tiles erase-picks">
            <button data-quality="fast" onClick={() => open("erase", "fast")}>
              <Eraser size={26} />
              <span>Básico</span>
            </button>
            <button data-quality="high" onClick={() => open("erase", "high")}>
              <span className="erase-adv">
                <Eraser size={26} />
                <Sparkles size={13} />
              </span>
              <span>Avanzado</span>
            </button>
            {MODES.map((m) => (
              <button
                key={m.id}
                data-erase-mode={m.id}
                onClick={() => open(m.id)}
              >
                {m.icon}
                <span>{m.label}</span>
              </button>
            ))}
          </div>
          {error && <p className="hint erase-error">{error}</p>}
        </div>
      ) : (
        <div className="doodle-panel">
          <div className="doodle-head">
            <button
              className="icon-btn"
              title="Deshacer (⌘Z)"
              onClick={undo}
              disabled={!!busy || !!job}
            >
              <Undo2 size={20} />
            </button>
            <button
              className="icon-btn"
              title="Rehacer (⇧⌘Z)"
              onClick={redo}
              disabled={!!busy || !!job || !redoStack.current.length}
            >
              <Redo2 size={20} />
            </button>
            <span className="spacer" />
            {handMode ? (
              <span className="spacer" />
            ) : (
              <button
                className="erase-go"
                data-testid={isVideo ? "erase-apply" : "erase-go"}
                disabled={!ready || !painted || !!busy || !!job}
                onClick={() => void eliminate()}
              >
                Eliminar
              </button>
            )}
            <span className="spacer" />
            <button
              className="icon-btn"
              title="Volver (se guarda)"
              data-testid="erase-hand-ok"
              onClick={() => leave(true)}
              disabled={!!busy}
            >
              <X size={22} />
            </button>
          </div>
          <div
            className={`doodle-sliders ${mode === "mosaic" || mode === "blur" ? "" : "single"}`}
          >
            <label title="Tamaño">
              <span
                className="doodle-ico size"
                style={{ ["--d" as string]: `${4 + size / 14}px` }}
              />
              <Range
                min={8}
                max={160}
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
              />
            </label>
            {(mode === "mosaic" || mode === "blur") && (
              <label title={mode === "mosaic" ? "Cuadros" : "Intensidad"}>
                {mode === "mosaic" ? (
                  <Grid3x3 size={18} />
                ) : (
                  <Droplets size={18} />
                )}
                <Range
                  min={0}
                  max={100}
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value))}
                />
              </label>
            )}
          </div>
          {hint && <p className="erase-hint">{hint}</p>}
          {!handMode && (
            <div className="tool-tiles erase-tools-row">
              <button
                className={tool === "smart" ? "active" : ""}
                data-erase="smart"
                title="Toca un objeto y se elige solo"
                onClick={() => setTool("smart")}
              >
                <Wand2 size={26} />
                <span className="tile-label">Tocar objeto</span>
              </button>
              <button
                className={tool === "lasso" ? "active" : ""}
                data-erase="lasso"
                title="Lazo: rodea el objeto y la IA ajusta el borde"
                onClick={() => setTool("lasso")}
              >
                <LassoSelect size={26} />
                <span className="tile-label">Lazo</span>
              </button>
              <span className="erase-sep" />
              <button
                className={tool === "brush" ? "active" : ""}
                data-erase="brush"
                title="Pincel"
                onClick={() => setTool("brush")}
              >
                <Brush size={26} />
                <span className="tile-label">Pincel</span>
              </button>
              <button
                className={tool === "rub" ? "active" : ""}
                data-erase="rub"
                title="Goma (quita lo pintado)"
                onClick={() => setTool("rub")}
              >
                <Eraser size={26} />
                <span className="tile-label">Goma</span>
              </button>
            </div>
          )}
          {mode === "clone" && cloneFrom && (
            <button
              className="btn small erase-origin-btn"
              onClick={() => setCloneFrom(null)}
            >
              Elegir origen
            </button>
          )}
          {isVideo && !job && (
            <p className="hint">{`Se borra la misma zona en los ${frames} fotogramas del clip, en segundo plano. Va mejor con la cámara quieta.`}</p>
          )}
          {job && (
            <>
              <div className="prop-head">
                <span>{job.label}</span>
                <button
                  className="btn small"
                  onClick={() => cancelErase(clip.id)}
                >
                  Cancelar
                </button>
              </div>
              <AiLoader progress={job.progress} onCancel={() => cancelErase(clip.id)} />
            </>
          )}
          {error && <p className="hint erase-error">{error}</p>}
        </div>
      )}
    </div>
  );
}
