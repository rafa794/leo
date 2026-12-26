import { useEffect, useRef, useState } from "react";
import { ToolSlider } from '../mobile/Tiles';
import { useCompact } from '../store/layout';
import { useLeaveTool } from '../lib/leaveTool';
import { lassoSnap, type LassoSnap } from '../lib/lassoSnap';
import { inMask, lassoMasks, lassoPick, maskPick, tapPick, type Crop, type Pick } from '../lib/eraseSelect';
import { prepPhotoMasks, type ByteMask } from '../lib/nativeVision';
import { useBack } from '../lib/backButton';
import { Brush, Droplets, Grid3x3, Sparkles, Stamp, Wand2, X, Eraser, LassoSelect } from "lucide-react";
import { ToolHead, ToolTiles, type Tile } from "./ToolHead";
import ZoomStage from "./ZoomStage";
import BrushSizePreview from "./BrushSizePreview";
import { JobProgress } from "./AiLoader";
import WorkLoader from "./loaders/WorkLoader";
import QuickLoader from "./loaders/QuickLoader";
import Range from "./Range";
import { useEditor } from "../store/editor";
import type { MediaClip } from "../types";
import {
  cancelErase,
  eraseInVideo,
  eraseJob,
  eraseOnCanvas,
  encodePicture,
  onEraseJobs,
  openFrame,
  pictureSoon,
  replacePicture,
  sourceFrame,
  warmupEraser,
  type EraseQuality,
} from "../lib/objectRemoval";
import { freeHands } from '../lib/hands';
import { useToolMemory } from '../lib/toolMemory';
import { isNative } from '../lib/platform';
import { gpuModelReady, warmEraseNative } from '../lib/nativeAi';
import { PHONE_GPU_MAX_SECONDS, PHONE_MAX_SECONDS, videoEraseAllowed } from '../lib/videoErase';

/** What the dialog does: AI erase, or (photos) clone stamp / mosaic / blur painted by hand. */
type EraseMode = "erase" | "clone" | "mosaic" | "blur";
const MODE_TITLE: Record<EraseMode, string> = { erase: "Borrar", clone: "Clonar", mosaic: "Mosaico", blur: "Desenfoque" };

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

/** the first choice: «Borrar» = LaMa (his choice 23 Dec: «Básico» removed — on the S22 LaMa on the GPU is faster and
 * better, and the quick model's path froze the page on 28 MP photos), then the modes without AI */
const PICKS: Tile[] = [
  {
    id: "high",
    label: "Borrar",
    icon: (
      <span className="erase-adv">
        <Eraser size={26} />
        <Sparkles size={13} />
      </span>
    ),
    data: { "data-quality": "high" },
  },
  { id: "clone", label: "Clonar", icon: <Stamp size={26} />, data: { "data-erase-mode": "clone" } },
  { id: "mosaic", label: "Mosaico", icon: <Grid3x3 size={26} />, data: { "data-erase-mode": "mosaic" } },
  { id: "blur", label: "Desenfoque", icon: <Droplets size={26} />, data: { "data-erase-mode": "blur" } },
];
/** the mask's on-screen copy: at most this many px on its long side */
const SHOW = 2048;
const TOOLS: Tile<Tool>[] = [
  { id: "smart", label: "Tocar objeto", icon: <Wand2 size={26} />, title: "Toca un objeto y se elige solo" },
  { id: "lasso", label: "Lazo", icon: <LassoSelect size={26} />, title: "Lazo: rodea el objeto y la IA ajusta el borde" },
  { id: "brush", label: "Pincel", icon: <Brush size={26} />, sep: true },
  { id: "rub", label: "Goma", icon: <Eraser size={26} />, title: "Goma (quita lo pintado)" },
];

/** the whole picture pixelated / blurred (painting reveals it) */
function makeFx(src: HTMLCanvasElement, mode: "mosaic" | "blur", amount: number, real: { w: number; h: number } = { w: src.width, h: src.height }) {
  const fx = document.createElement("canvas");
  fx.width = src.width;
  fx.height = src.height;
  const ctx = fx.getContext("2d")!;
  const long = Math.max(src.width, src.height);
  if (mode === "mosaic") {
    // (cells of the photo itself, also when `src` is its screen copy)
    const cell = Math.max(
      4,
      Math.round((Math.max(real.w, real.h) / 400) * (0.3 + (amount / 100) * 2.2)),
    );
    const tiny = document.createElement("canvas");
    tiny.width = Math.max(1, Math.round(real.w / cell));
    tiny.height = Math.max(1, Math.round(real.h / cell));
    tiny.getContext("2d")!.drawImage(src, 0, 0, tiny.width, tiny.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tiny, 0, 0, fx.width, fx.height);
  } else {
    ctx.filter = `blur(${Math.round((long / 1000) * (2 + (amount / 100) * 28))}px)`;
    ctx.drawImage(src, 0, 0);
    ctx.filter = "none";
  }
  return fx;
}
/** one piece of a hand stroke (Clonar, Mosaico, Desenfoque), in the picture's pixels; ox, oy: how far it copies from */
interface Seg { ax: number; ay: number; bx: number; by: number; r: number; ox?: number; oy?: number }
/** draws it on `work` (from the untouched `src`, or `fx`); the box it changed. `t`: a canvas to reuse */
function drawSeg(work: CanvasRenderingContext2D, src: HTMLCanvasElement, fx: HTMLCanvasElement | null, s: Seg, t: HTMLCanvasElement): [number, number, number, number] | null {
    const a = { x: s.ax, y: s.ay }, b = { x: s.bx, y: s.by }, r = s.r, offset = s.ox === undefined ? null : { x: s.ox, y: s.oy! };
    // only the stroke's box is drawn. The stroke is ONE thick round-capped line on a small reused canvas, filled with the
    // source (source-in), then laid on the picture: a clip made of dozens of circles per move cost the GPU up to 0.6 s a
    // flush on a Galaxy S22 (3–13 redraws/s); the red Borrar brush, drawn the same way, runs at ~110
    const W = work.canvas.width, H = work.canvas.height;
    const bx = Math.max(0, Math.floor(Math.min(a.x, b.x) - r - 2)), by = Math.max(0, Math.floor(Math.min(a.y, b.y) - r - 2));
    const bw = Math.min(W, Math.ceil(Math.max(a.x, b.x) + r + 2)) - bx, bh = Math.min(H, Math.ceil(Math.max(a.y, b.y) + r + 2)) - by;
    if (bw <= 0 || bh <= 0) return null;
    if (t.width < bw || t.height < bh) (t.width = Math.max(t.width, bw)), (t.height = Math.max(t.height, bh));
    const tx = t.getContext("2d")!;
    tx.globalCompositeOperation = "copy";
    tx.clearRect(0, 0, bw, bh);
    tx.globalCompositeOperation = "source-over";
    tx.strokeStyle = "#000";
    tx.lineCap = "round";
    tx.lineWidth = 2 * r;
    tx.beginPath();
    tx.moveTo(a.x - bx, a.y - by);
    tx.lineTo(b.x - bx + 0.01, b.y - by);
    tx.stroke();
    tx.globalCompositeOperation = "source-in";
    if (offset) {
      // the source box, kept inside the picture (what lies outside it drew nothing before either)
      const sx = Math.max(0, bx - offset.x), sy = Math.max(0, by - offset.y);
      const sw = Math.min(src.width, bx - offset.x + bw) - sx, sh = Math.min(src.height, by - offset.y + bh) - sy;
      if (sw > 0 && sh > 0) tx.drawImage(src, sx, sy, sw, sh, sx + offset.x - bx, sy + offset.y - by, sw, sh);
      else tx.clearRect(0, 0, bw, bh);
    } else if (fx) tx.drawImage(fx, bx, by, bw, bh, 0, 0, bw, bh);
    tx.globalCompositeOperation = "source-over";
    work.drawImage(t, 0, 0, bw, bh, bx, by, bw, bh);
    return [bx, by, bw, bh];
}
/** What was done in the tool, to do it again on the full-size photo when it was opened on its screen copy. */
interface HandStroke { amount: number; segs: Seg[] }
type Done = { mode: "clone" | "mosaic" | "blur"; strokes: HandStroke[] } | { mask: HTMLCanvasElement; quality: EraseQuality };
const sameSize = (c: HTMLCanvasElement) => {
  const o = document.createElement("canvas");
  o.width = c.width;
  o.height = c.height;
  o.getContext("2d")!.drawImage(c, 0, 0);
  return o;
};
/** `steps` (made on a copy `width` px wide) on the full-size `pic`. */
async function redoOn(pic: HTMLCanvasElement, steps: Done[], width: number): Promise<HTMLCanvasElement> {
  const k = pic.width / width, t = document.createElement("canvas");
  for (const d of steps) {
    await freeHands();
    if ("mask" in d) {
      const m = document.createElement("canvas");
      m.width = pic.width;
      m.height = pic.height;
      const g = m.getContext("2d", { willReadFrequently: d.quality !== "high" })!;
      g.imageSmoothingQuality = "high";
      g.drawImage(d.mask, 0, 0, m.width, m.height);
      if (d.quality === "high") {
        await eraseOnCanvas(pic, m, d.quality); // (LaMa: the mask canvas as it is, GPU work)
        m.width = m.height = 0;
        continue;
      }
      const px = g.getImageData(0, 0, m.width, m.height).data, bytes = new Uint8Array(m.width * m.height);
      m.width = m.height = 0;
      for (let i = 0; i < bytes.length; i++) if (px[i * 4 + 3] > 20) bytes[i] = 255;
      await eraseOnCanvas(pic, bytes, d.quality);
      continue;
    }
    const out = sameSize(pic), work = out.getContext("2d")!;
    let fx: HTMLCanvasElement | null = null, amount = -1;
    for (const s of d.strokes) {
      if (d.mode !== "clone" && s.amount !== amount) fx = makeFx(pic, d.mode, (amount = s.amount));
      for (const q of s.segs) drawSeg(work, pic, fx, { ax: q.ax * k, ay: q.ay * k, bx: q.bx * k, by: q.by * k, r: q.r * k, ox: q.ox === undefined ? undefined : q.ox * k, oy: q.oy === undefined ? undefined : q.oy * k }, t);
      await freeHands();
    }
    pic.width = pic.height = 0;
    pic = out;
  }
  t.width = t.height = 0;
  return pic;
}

/**
 * Layout like phone photo editors: first a choice (Básico = quick AI, Avanzado = LaMa, plus Clonar / Mosaico /
 * Desenfoque on photos), then the picture full screen with undo / redo · «Eliminar» · ✕, one size slider and three
 * tools (tap an object, brush, eraser for the red strokes). Each «Eliminar» bakes into the working picture, so you can
 * keep erasing; ✓ on the first screen saves it (one undo step). Two fingers zoom in to paint small things.
 */
/** one undo step: the box a stroke touched, as it was (a small GPU canvas) */
type Patch = { x: number; y: number; c: HTMLCanvasElement };
/** a box of a canvas copied into a new one, on the GPU */
function crop(src: HTMLCanvasElement, x: number, y: number, w: number, h: number) {
  const o = document.createElement("canvas");
  o.width = w;
  o.height = h;
  o.getContext("2d")!.drawImage(src, x, y, w, h, 0, 0, w, h);
  return o;
}

function EraseEditor({
  clipId,
  mode0,
  onClose,
}: {
  clipId: string;
  mode0: EraseMode;
  onClose: () => void;
}) {
  const compact = useCompact();
  const [inside, setInside] = useState(false); // phones: a tile is open, its sliders shown (Rafa 26 dic 2026)
  useToolMemory();
  useEffect(() => void import('../ai/magicTouch').then((m) => m.warmMagicTouch()), []);
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as
    MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const isVideo = media?.kind === "video";
  // phones: «Borrar en vídeo» runs on the GPU (true until it turns out it can't)
  const [gpu, setGpu] = useState(true);
  const [phase, setPhase] = useState<"pick" | "work">(
    isVideo || mode0 !== "erase" ? "work" : "pick",
  );
  const [mode, setMode] = useState<EraseMode>(isVideo ? "erase" : mode0);
  const [tool, setTool] = useState<Tool>("brush");
  const [size, setSize] = useState(40);
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null);
  const [amount, setAmount] = useState(50); // mosaic cell / blur strength
  const [quality, setQuality] = useState<EraseQuality>(
    "high",
  );
  const [dl, setDl] = useState<number | null>(null); // model download 0…1
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const dropped = useRef(false); // Cancelar on «Eliminar»'s loader
  const [error, setError] = useState<string | null>(null);
  const [painted, setPainted] = useState(false);
  const [edited, setEdited] = useState(false); // something baked into the working picture
  const [, setRedoTick] = useState(0); // (redo's button follows refs: a render when they change)
  const [cloneAt, setCloneAt] = useState<{ x: number; y: number } | null>(null); // the copy's source, while painting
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
  // red strokes, full size — NOT on screen: a 28 MP canvas on screen is copied whole by Chromium whenever it is drawn on
  // after being read (each undo tile), the brush fell to 9–20 drawings/s on the S22 (23 Dec). On screen: `showRef`, a
  // ≤ 2048 px copy updated only where something changed (`show`).
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const showRef = useRef<HTMLCanvasElement>(null);
  // undo / redo keep only the touched box of each stroke, as a canvas (a GPU copy: no pixel read, no 112 MB per step)
  const history = useRef<Patch[][]>([]);
  const redoStack = useRef<Patch[][]>([]);
  // the stroke in progress: the tiles kept so far (key = tile index), as they were before it
  const pending = useRef<Map<number, Patch> | null>(null);
  const pictures = useRef<HTMLCanvasElement[]>([]); // pictures before each «Eliminar» (undo goes back through them)
  const drag = useRef<{
    x: number;
    y: number;
    snap?: HTMLCanvasElement;
    offset?: { x: number; y: number };
  } | null>(null);
  const zoom = useRef(1);
  const dabRef = useRef<HTMLCanvasElement | null>(null); // a hand stroke's piece, reused (no new canvas per move)
  const handMode = mode !== "erase";
  /** opened on what is on screen of a photo the tool before is still writing: its real size (null: the real pixels are here) */
  const real = useRef<{ w: number; h: number } | null>(null);
  const done = useRef<Done[]>([]); // one per entry of `pictures`
  const undonePics = useRef<{ pic: HTMLCanvasElement; done?: Done }[]>([]); // «Eliminar»s undone (redo brings them back)
  const segs = useRef<Seg[]>([]); // the hand stroke in progress
  const strokesDone = useRef<HandStroke[]>([]), strokesUndone = useRef<HandStroke[]>([]);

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
    if (isVideo && isNative) void warmEraseNative().then((ok) => alive && setGpu(ok));
    else
      // LaMa gets ready (on the GPU when the phone has it and the model is downloaded)
      void gpuModelReady("lama").then(() => {
        if (alive) void warmupEraser("high").catch(() => {});
      });
    (isVideo ? sourceFrame(clip, media, useEditor.getState().time).then((frame) => ({ frame, width: 0, height: 0, draft: false })) : openFrame(clip, media, useEditor.getState().time))
      .then(({ frame: c, width, height, draft }) => {
        if (!alive) return;
        real.current = draft ? { w: width, h: height } : null;
        frameRef.current = c; // sourceFrame gives a fresh canvas: no copy (28 MP photos: each copy costs)
        const mk = (maskRef.current ??= document.createElement("canvas"));
        for (const el of [viewRef.current!, mk]) {
          el.width = c.width;
          el.height = c.height;
        }
        const sk = Math.min(1, SHOW / Math.max(c.width, c.height));
        showRef.current!.width = Math.max(1, Math.round(c.width * sk));
        showRef.current!.height = Math.max(1, Math.round(c.height * sk));
        if (handMode) workRef.current = copy(c); // erase mode never uses it (switching modes copies it)
        viewRef.current!.getContext("2d")!.drawImage(c, 0, 0);
        prepPhotoMasks(c); // (MagicTouch's small copy, made now: not inside the tap)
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
    fxRef.current = makeFx(frameRef.current!, mode, amount, real.current ?? undefined);
  }, [ready, mode, amount, phase]);

  // brush sizes are on-screen sizes: zoomed in, they cover less of the picture
  const scale = () => maskRef.current!.width / showRef.current!.getBoundingClientRect().width;
  const point = (e: React.PointerEvent) => {
    const r = showRef.current!.getBoundingClientRect();
    const k = scale();
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  // a GPU canvas: strokes, undo patches and the loupe stay on the GPU (it is read only on «Eliminar»)
  const mctx = () => maskRef.current!.getContext("2d")!;
  /** the on-screen copy of the mask, redrawn over a box (picture px) after the mask changed there */
  const show = (x0: number, y0: number, x1: number, y1: number) => {
    const m = maskRef.current!, v = showRef.current!;
    const k = v.width / m.width;
    const ax = Math.max(0, Math.floor(x0 - 2)), ay = Math.max(0, Math.floor(y0 - 2));
    const bx = Math.min(m.width, Math.ceil(x1 + 2)), by = Math.min(m.height, Math.ceil(y1 + 2));
    if (bx <= ax || by <= ay) return;
    // whole destination pixels, the source box that covers them
    const dx = Math.floor(ax * k), dy = Math.floor(ay * k), dw = Math.min(v.width, Math.ceil(bx * k)) - dx, dh = Math.min(v.height, Math.ceil(by * k)) - dy;
    const g = v.getContext("2d")!;
    g.clearRect(dx, dy, dw, dh);
    g.imageSmoothingEnabled = true;
    g.drawImage(m, dx / k, dy / k, dw / k, dh / k, dx, dy, dw, dh);
  };
  const vctx = () => viewRef.current!.getContext("2d")!;
  const showPicture = () =>
    vctx().drawImage(handMode ? workRef.current! : frameRef.current!, 0, 0);
  const clearMask = () => {
    pending.current = null;
    history.current = [];
    redoStack.current = [];
    strokesDone.current = [];
    strokesUndone.current = [];
    mctx().clearRect(0, 0, maskRef.current!.width, maskRef.current!.height);
    showRef.current!.getContext("2d")!.clearRect(0, 0, showRef.current!.width, showRef.current!.height);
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
    // the tiles about to change are kept first (undo)
    touch(Math.min(a.x, b.x) - r, Math.min(a.y, b.y) - r, Math.max(a.x, b.x) + r, Math.max(a.y, b.y) + r);
    const seg: Seg = { ax: a.x, ay: a.y, bx: b.x, by: b.y, r, ox: offset?.x, oy: offset?.y };
    segs.current.push(seg);
    const box = drawSeg(work, frameRef.current!, fxRef.current, seg, (dabRef.current ??= document.createElement("canvas")));
    if (box) vctx().drawImage(workRef.current!, ...box, ...box);
  };

  /* ---- undo / redo: only the tiles a stroke touched, kept as small canvases ----
   * Before anything is drawn, the 512-px tiles it will cover are copied (GPU → GPU, no pixel read). A full copy of the
   * layer per stroke (28 MP: another 112 MB canvas next to five others) pushed the canvases off the GPU on a Galaxy S22. */
  const TILE = 512; // each new canvas is a GPU allocation (~12 ms on a Galaxy S22): few, bigger tiles
  const layer = () => (handMode ? workRef.current! : maskRef.current!);
  /** a stroke starts */
  const begin = (): HTMLCanvasElement | undefined => {
    pending.current = new Map();
    redoStack.current = [];
    undonePics.current = [];
    segs.current = [];
    strokesUndone.current = [];
    return undefined;
  };
  /** the stroke in progress is about to draw over this box (picture pixels): its tiles not kept yet are kept now */
  const touch = (x0: number, y0: number, x1: number, y1: number) => {
    const p = pending.current;
    if (!p) return;
    const L = layer();
    const cols = Math.ceil(L.width / TILE);
    const tx0 = Math.max(0, Math.floor((x0 - 2) / TILE)), ty0 = Math.max(0, Math.floor((y0 - 2) / TILE));
    const tx1 = Math.min(cols - 1, Math.floor((x1 + 2) / TILE)), ty1 = Math.min(Math.ceil(L.height / TILE) - 1, Math.floor((y1 + 2) / TILE));
    for (let ty = ty0; ty <= ty1; ty++)
      for (let tx = tx0; tx <= tx1; tx++) {
        const k = ty * cols + tx;
        if (p.has(k)) continue;
        const x = tx * TILE, y = ty * TILE;
        p.set(k, { x, y, c: crop(L, x, y, Math.min(TILE, L.width - x), Math.min(TILE, L.height - y)) });
      }
  };
  /** a selection is about to land on this box: kept as ONE patch (a whole person = ~100 tiles, ~12 ms each on an S22) */
  const touchRect = (x0: number, y0: number, x1: number, y1: number) => {
    const p = pending.current;
    if (!p) return;
    const L = layer();
    const x = Math.max(0, Math.floor(x0) - 2), y = Math.max(0, Math.floor(y0) - 2);
    const w = Math.min(L.width, Math.ceil(x1) + 2) - x, h = Math.min(L.height, Math.ceil(y1) + 2) - y;
    if (w > 0 && h > 0) p.set(-1 - p.size, { x, y, c: crop(L, x, y, w, h) });
  };
  /** the stroke ends: its tiles, as they were before, go to the undo list (false when nothing was touched) */
  const commit = () => {
    const p = pending.current;
    pending.current = null;
    if (!p || !p.size) return false;
    history.current.push([...p.values()]);
    if (history.current.length > 20) history.current.shift();
    if (handMode) strokesDone.current.push({ amount, segs: segs.current });
    setRedoTick((t) => t + 1); // (undo / redo buttons follow the lists)
    return true;
  };
  /** swaps a step's tiles with what the layer holds there now; returns the step for the other list */
  const swap = (step: Patch[]): Patch[] => {
    const L = layer();
    const ctx = L.getContext("2d")!;
    return step.map((q) => {
      const now = { x: q.x, y: q.y, c: crop(L, q.x, q.y, q.c.width, q.c.height) };
      ctx.clearRect(q.x, q.y, q.c.width, q.c.height);
      ctx.drawImage(q.c, q.x, q.y);
      if (!handMode) show(q.x, q.y, q.x + q.c.width, q.y + q.c.height);
      return now;
    });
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
      const snap = begin();
      const offset =
        mode === "clone" && cloneFrom
          ? { x: p.x - cloneFrom.x, y: p.y - cloneFrom.y }
          : undefined;
      drag.current = { ...p, snap, offset };
      handStroke(p, p, offset);
      setPainted(true);
      return;
    }
    const snap = begin();
    if (tool === "smart") {
      // first tap: the small thing right under the finger (a pen stroke, a sticker, a spot), found by its colour;
      // the same spot again: the whole object / person (MagicTouch)
      if (selecting.current) return;
      selecting.current = true;
      const last = lastTap.current;
      const again = !!last && Math.hypot(last.x - p.x, last.y - p.y) < 0.03 * Math.max(dims.w, dims.h);
      lastTap.current = again ? null : p;
      setError(null);
      try {
        if (!again) {
          const region = await tapPick(frameRef.current!, p.x, p.y).catch(() => null);
          if (region) {
            paintPick(region);
            commit();
            setPainted(true);
            sweep(region.crop);
            setTapHint(true);
            return;
          }
        }
        setTapHint(false);
        setTapAt(p);
        setBusy("select");
        const { selectMaskAt, loadMagicTouch } = await import("../ai/magicTouch");
        await loadMagicTouch((q) => setDl(q < 1 ? q : null));
        setDl(null);
        const sel = maskPick(await selectMaskAt(frameRef.current!, p.x, p.y), frameRef.current!);
        if (!sel) throw new Error("No se encontró nada ahí. Toca en el centro del objeto.");
        paintMask(sel);
        commit();
        setPainted(true);
        sweep(sel.crop);
      } catch (err) {
        pending.current = null;
        setError(err instanceof Error ? err.message : "No se pudo seleccionar");
      } finally {
        selecting.current = false;
        setTapAt(null);
        setBusy(null);
        setDl(null);
      }
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { ...p, snap };
    if (tool === "lasso") {
      lassoPts.current = [p]; // «Lazo»: a loop around the object; everything inside it goes red on release
      return;
    }
    stroke(p, p);
  };
  const lassoPts = useRef<{ x: number; y: number }[] | null>(null);
  const lastTap = useRef<{ x: number; y: number } | null>(null);
  const selecting = useRef(false); // a tap / loop is being looked at (the next one waits)
  // while the AI looks (~0.3 s): a ripple where the finger was; then what was picked shows with a sweep from the bottom
  const [tapAt, setTapAt] = useState<{ x: number; y: number } | null>(null);
  const [swept, setSwept] = useState<{ x0: number; y0: number; x1: number; y1: number; k: number } | null>(null);
  const sweepTimer = useRef(0);
  // «Lazo» (his request 23 Dec, like Samsung's eraser): the hand-drawn loop shrinks onto the object's edge, then a red
  // burst grows inside that edge only, and the red mask shows as it ends (lib/lassoSnap.ts; CSS .lasso-snap)
  const [snapFx, setSnapFx] = useState<(LassoSnap & { k: number }) | null>(null);
  const snapTimer = useRef(0);
  const snapTo = (s: LassoSnap) => {
    clearTimeout(snapTimer.current);
    setSnapFx({ ...s, k: Date.now() });
    snapTimer.current = window.setTimeout(() => setSnapFx(null), 1100);
  };
  const sweep = (c: Crop) => {
    clearTimeout(sweepTimer.current);
    const el = maskRef.current!;
    setSwept({ x0: (c.x / el.width) * 100, y0: (c.y / el.height) * 100, x1: ((c.x + c.w) / el.width) * 100, y1: ((c.y + c.h) / el.height) * 100, k: Date.now() });
    sweepTimer.current = window.setTimeout(() => setSwept(null), 560);
  };
  // the steps' toast («Deshecho · 2 de 5»)
  // the Goma only rubs red away: with nothing red, back to the brush
  useEffect(() => {
    if (!painted && tool === "rub") setTool("brush");
  }, [painted, tool]);
  const [stepNote, setStepNote] = useState<{ t: string; k: number } | null>(null);
  const noteTimer = useRef(0);
  // the loop being drawn (and, closed, while the AI looks inside it): mask pixels, start point, px per screen px
  const [ants, setAnts] = useState<{ pts: string; start: { x: number; y: number }; closed: boolean; k: number } | null>(null);
  const antsRaf = useRef(0);
  const [tapHint, setTapHint] = useState(false);
  /** a pick (a small red picture from the worker) drawn enlarged over its part of the mask: GPU work, no pixel loop */
  const paintPick = ({ bmp, crop }: Pick) => {
    touchRect(crop.x, crop.y, crop.x + crop.w, crop.y + crop.h);
    const ctx = mctx();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bmp, crop.x, crop.y, crop.w, crop.h);
    bmp.close();
    show(crop.x, crop.y, crop.x + crop.w, crop.y + crop.h);
  };
  /** the AI's small mask of the whole picture, drawn enlarged (only its box is kept for undo) */
  const paintMask = ({ canvas, crop }: NonNullable<ReturnType<typeof maskPick>>) => {
    const el = maskRef.current!;
    touchRect(crop.x, crop.y, crop.x + crop.w, crop.y + crop.h);
    const ctx = mctx();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(canvas, 0, 0, el.width, el.height);
    show(crop.x, crop.y, crop.x + crop.w, crop.y + crop.h);
  };
  /**
   * «Lazo» picks whole objects: the AI (the same model as a tap) asked at points inside the loop — a point already
   * inside a kept object is skipped — each answer kept when the object lies mostly inside the loop, clipped to it.
   * If the AI finds nothing there, what stands out from the colours on the loop line (a pen stroke, a sticker; worked
   * out off the page on a small copy, lib/eraseSelect); if not even that, the whole loop, as drawn.
   */
  const snapLasso = async (L: { x: number; y: number }[], snap?: HTMLCanvasElement) => {
    const fillLoop = () => drawLassoPoints(L, snap, true);
    const pic = frameRef.current!;
    selecting.current = true;
    setBusy('select');
    setError(null);
    try {
      const { selectMaskAt, loadMagicTouch } = await import('../ai/magicTouch');
      await loadMagicTouch((q) => setDl(q < 1 ? q : null));
      setDl(null);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cx = 0, cy = 0;
      for (const q of L) (x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y), cx += q.x / L.length, cy += q.y / L.length);
      const path = new Path2D();
      L.forEach((q, i) => (i ? path.lineTo(q.x, q.y) : path.moveTo(q.x, q.y)));
      path.closePath();
      const g = mctx();
      // the middle first, then a 3 × 3 grid over the loop's box (only points inside the loop)
      const probe = [{ x: cx, y: cy }];
      for (const fy of [0.25, 0.5, 0.75]) for (const fx of [0.25, 0.5, 0.75]) probe.push({ x: x0 + (x1 - x0) * fx, y: y0 + (y1 - y0) * fy });
      const masks: ByteMask[] = [];
      for (const q of probe) {
        if (!g.isPointInPath(path, q.x, q.y) || masks.some((m) => inMask(m, pic, q.x, q.y))) continue;
        const m = await selectMaskAt(pic, q.x, q.y).catch(() => null);
        if (m && lassoMasks(L, [m], pic)) masks.push(m); // (an answer spilling out of the loop doesn't block other points)
      }
      const ai = lassoMasks(L, masks, pic);
      const sel = ai && maskPick(ai, pic);
      if (sel) {
        const k = sel.canvas.width / pic.width, c = sel.crop;
        const snapped = lassoSnap(L, sel.canvas, { x: c.x * k, y: c.y * k, w: c.w * k, h: c.h * k }, c);
        paintMask(sel);
        setPainted(true);
        if (snapped) snapTo(snapped);
        else sweep(sel.crop);
      } else {
        const { pick } = await lassoPick(pic, L);
        if (pick) {
          const snapped = lassoSnap(L, pick.bmp, { x: 0, y: 0, w: pick.bmp.width, h: pick.bmp.height }, pick.crop);
          const crop = pick.crop;
          paintPick(pick); // (closes the bitmap: the edge is read before)
          setPainted(true);
          if (snapped) snapTo(snapped);
          else sweep(crop);
        } else fillLoop();
      }
    } catch {
      fillLoop();
    } finally {
      commit();
      selecting.current = false;
      setBusy(null);
      setDl(null);
    }
  };
  const drawLassoPoints = (L: { x: number; y: number }[], snap: HTMLCanvasElement | undefined, fill: boolean) => {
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
    // (the mask is untouched while the loop is drawn: nothing to put back first)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of L) (x0 = Math.min(x0, q.x)), (y0 = Math.min(y0, q.y)), (x1 = Math.max(x1, q.x)), (y1 = Math.max(y1, q.y));
    touch(x0 - 1, y0 - 1, x1 + 1, y1 + 1);
    ctx.save();
    ctx.fillStyle = "rgba(255, 40, 80, 1)";
    ctx.beginPath();
    L.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    show(x0, y0, x1, y1);
  };
  /**
   * Brush / Goma: while the finger moves, the stroke is drawn only on the on-screen copy (≤ 2048 px); on release the
   * whole stroke goes onto the full-size mask in one path, its box kept for undo as one patch. Drawing every segment
   * on the 28 MP mask (and copying its undo tiles) kept the brush at 6–25 drawings/s on the S22 (23 Dec).
   */
  const live = useRef<{ pts: { x: number; y: number }[]; lw: number; rub: boolean } | null>(null);
  const ink = (g: CanvasRenderingContext2D, pts: { x: number; y: number }[], lw: number, rub: boolean, f: number) => {
    g.save();
    g.globalCompositeOperation = rub ? "destination-out" : "source-over";
    g.strokeStyle = "rgba(255, 40, 80, 1)";
    g.lineCap = "round";
    g.lineJoin = "round";
    g.lineWidth = lw * f;
    g.beginPath();
    g.moveTo(pts[0].x * f, pts[0].y * f);
    if (pts.length === 1) g.lineTo((pts[0].x + 0.01) * f, pts[0].y * f);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x * f, pts[i].y * f);
    g.stroke();
    g.restore();
  };
  const stroke = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const v = showRef.current!;
    const L = (live.current ??= { pts: [a], lw: size * scale(), rub: tool === "rub" });
    if (b !== a) L.pts.push(b);
    ink(v.getContext("2d")!, [a, b], L.lw, L.rub, v.width / maskRef.current!.width);
  };
  /** the stroke onto the full-size mask (release) */
  const inkMask = () => {
    const L = live.current;
    live.current = null;
    if (!L) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of L.pts) (x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y));
    const r = L.lw / 2 + 2;
    touchRect(x0 - r, y0 - r, x1 + r, y1 + r);
    ink(mctx(), L.pts, L.lw, L.rub, 1);
    show(x0 - r, y0 - r, x1 + r, y1 + r); // (the copy from the mask itself: the same edge as what will be erased)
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
    if (handMode && d.offset) setCloneAt({ x: p.x - d.offset.x, y: p.y - d.offset.y });
    if (handMode) handStroke(d, p, d.offset);
    else stroke(d, p);
    d.x = p.x;
    d.y = p.y;
  };
  const up = () => {
    if (!drag.current) return;
    setCloneAt(null);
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
        pending.current = null; // nothing was drawn
      }
      return;
    }
    drag.current = null;
    if (!handMode) inkMask();
    commit();
    if (!handMode) setPainted(tool === "rub" ? hasPaint() : true); // (a brush stroke painted for sure: no read)
  };
  // a second finger: it was a pinch, not a stroke
  const cancelStroke = () => {
    if (!drag.current) return;
    const L = live.current;
    live.current = null;
    if (L && !handMode) {
      // the stroke only ever reached the on-screen copy: put it back from the mask
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of L.pts) (x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y));
      show(x0 - L.lw, y0 - L.lw, x1 + L.lw, y1 + L.lw);
    }
    lassoPts.current = null;
    setAnts(null);
    drag.current = null;
    if (commit()) undo();
  };

  /** Is anything painted? Read on a small copy (reading the full-size mask cost ~1 s on a phone for 28 MP). */
  const hasPaint = () => {
    const el = showRef.current!; // (≤ 2048 px, and drawn into a GPU canvas: a CPU one read all of the source back)
    const k = Math.min(1, 512 / Math.max(el.width, el.height)); // (≥ 512: small canvases are CPU ones)
    const w = Math.max(1, Math.round(el.width * k));
    const h = Math.max(1, Math.round(el.height * k));
    const t = new OffscreenCanvas(w, h).getContext("2d")!;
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

  /** steps done / all of them (strokes and selections since the last «Borrar», plus every «Borrar») */
  const steps = () => {
    const done = history.current.length + (handMode ? 0 : pictures.current.length);
    return [done, done + redoStack.current.length + (handMode ? 0 : undonePics.current.length)];
  };
  const note = (what: string) => {
    const [d, all] = steps();
    clearTimeout(noteTimer.current);
    setStepNote({ t: `${what} · ${d} de ${all}`, k: Date.now() });
    noteTimer.current = window.setTimeout(() => setStepNote(null), 1200);
    setRedoTick((t) => t + 1);
  };
  const undo = () => {
    undoStep();
    note("Deshecho");
  };
  const undoStep = () => {
    const prev = history.current.pop();
    if (prev) {
      redoStack.current.push(swap(prev));
      if (handMode) {
        const s = strokesDone.current.pop();
        if (s) strokesUndone.current.push(s);
        vctx().drawImage(workRef.current!, 0, 0);
        setPainted(history.current.length > 0);
      } else {
        setPainted(hasPaint());
      }
      return;
    }
    // no strokes left: step back over the last «Eliminar»
    const pic = !handMode && pictures.current.pop();
    if (pic) {
      undonePics.current.push({ pic: frameRef.current!, done: real.current ? done.current[done.current.length - 1] : undefined });
      frameRef.current = pic;
      done.current.pop();
      showPicture();
      setEdited(pictures.current.length > 0);
    }
  };
  const redo = () => {
    redoStep();
    note("Rehecho");
  };
  const redoStep = () => {
    const next = redoStack.current.pop();
    if (!next) {
      // an «Eliminar» that was undone comes back (only before any new stroke: a stroke starts a new branch)
      const u = !handMode && undonePics.current.pop();
      if (!u) return;
      pictures.current.push(frameRef.current!);
      if (u.done) done.current.push(u.done);
      frameRef.current = u.pic;
      showPicture();
      setEdited(true);
      setRedoTick((t) => t + 1);
      return;
    }
    history.current.push(swap(next));
    if (handMode) {
      const s = strokesUndone.current.pop();
      if (s) strokesDone.current.push(s);
      vctx().drawImage(workRef.current!, 0, 0);
      setPainted(true);
    } else {
      setPainted(hasPaint());
    }
  };

  const progress = (q: number) => setDl(q < 1 ? q : null);

  /** «Eliminar»: the AI fills the painted part; the result becomes the working picture (keep erasing, or ✓). */
  const eliminate = async () => {
    if (!frameRef.current || !clip) return;
    // photos with LaMa: the mask canvas itself (reading it as bytes was a 28 MP pass on the page)
    const m = !isVideo && quality === "high" ? maskRef.current! : maskBytes();
    if (!m) return;
    if (isVideo && m instanceof Uint8Array) {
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
    dropped.current = false;
    try {
      const c = copy(frameRef.current);
      await eraseOnCanvas(c, m, quality, progress);
      if (dropped.current) return; // Cancelar on the loader: the picture stays as it was
      pictures.current.push(frameRef.current);
      undonePics.current = [];
      if (real.current) done.current.push({ mask: copy(maskRef.current!), quality });
      frameRef.current = c;
      prepPhotoMasks(c);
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
      if (real.current) done.current.push({ mode: mode as "clone", strokes: strokesDone.current });
      frameRef.current = copy(workRef.current!);
      prepPhotoMasks(frameRef.current);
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
      const out = handMode && phase === "work" ? workRef.current! : frameRef.current;
      if (real.current) {
        // the same strokes / fills again on the full-size photo, when it is there
        const steps: Done[] = handMode && phase === "work" ? [...done.current, { mode: mode as "clone", strokes: strokesDone.current }] : done.current;
        const type = /\.png$/i.test(media.name) ? "image/png" : "image/jpeg", wide = out.width;
        await pictureSoon(clip.id, media, out, real.current.w, real.current.h, type, label, "Foto retocada", async () =>
          encodePicture(await redoOn(await sourceFrame(clip, media, 0), steps, wide), type, 0.95, true),
        );
      } else await replacePicture(clip.id, media, out, label, "Foto retocada");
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
  const videoOk = !isVideo || videoEraseAllowed(clip.duration * clip.speed, isNative, gpu);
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
        {phase === 'work' && <BrushSizePreview d={size} />}
        {stepNote && <div key={stepNote.k} className="step-note">{stepNote.t}</div>}
        <ZoomStage
          w={dims.w}
          h={dims.h}
          onPinchStart={cancelStroke}
          onZoom={(z) => (zoom.current = z)}
        >
          <canvas ref={viewRef} />
          <canvas
            ref={showRef}
            className={`erase-mask draw-ink ${swept ? "reveal" : ""} ${snapFx ? "lasso-hold" : ""}`}
            data-testid="erase-mask"
            data-loupe
            onPointerDown={(e) => void down(e)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            style={{
              cursor: tool === "smart" && !handMode ? "pointer" : (tool === "lasso" && !handMode) || (mode === "clone" && !cloneFrom) ? "crosshair" : "none",
              opacity: phase === "work" ? 0.55 : 0,
              ...(swept ? { ["--y0" as string]: `${swept.y0}%`, ["--y1" as string]: `${swept.y1}%` } : null),
            }}
          />
          {tapAt && <span className="tap-ripple" style={{ left: `${(tapAt.x / dims.w) * 100}%`, top: `${(tapAt.y / dims.h) * 100}%` }} />}
          {swept && (
            <span key={swept.k} className="sel-sweep" style={{ left: `${swept.x0}%`, top: `${swept.y0}%`, width: `${swept.x1 - swept.x0}%`, height: `${swept.y1 - swept.y0}%` }} />
          )}
          {snapFx && (
            <svg key={snapFx.k} className="lasso-ants lasso-snap" viewBox={`0 0 ${dims.w} ${dims.h}`} preserveAspectRatio="none" aria-hidden>
              <defs>
                <clipPath id={`lsn${snapFx.k}`}>
                  <polygon points={snapFx.to} />
                </clipPath>
                <radialGradient id={`lsg${snapFx.k}`}>
                  <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
                  <stop offset="0.45" stopColor="#ff2850" stopOpacity="0.8" />
                  <stop offset="1" stopColor="#ff2850" stopOpacity="0" />
                </radialGradient>
              </defs>
              <g clipPath={`url(#lsn${snapFx.k})`}>
                <circle cx={snapFx.cx} cy={snapFx.cy} r={snapFx.r * 1.2} fill={`url(#lsg${snapFx.k})`} className="lasso-burst" />
                <circle cx={snapFx.cx} cy={snapFx.cy} r={snapFx.r} className="lasso-wave" />
              </g>
              {(["lasso-base", "lasso-dash"] as const).map((cl) => (
                <polygon key={cl} points={snapFx.to} className={cl}>
                  <animate attributeName="points" values={`${snapFx.from};${snapFx.to}`} keyTimes="0;1" dur="0.42s" calcMode="spline" keySplines="0.3 0.7 0.3 1" fill="freeze" />
                </polygon>
              ))}
            </svg>
          )}
          {ants && !snapFx && (
            // «Lazo» like desktop editors: marching ants (white + dark dashes) around a soft tint, a dot where it began
            <svg className={`lasso-ants ${ants.closed ? 'closed' : ''}`} viewBox={`0 0 ${dims.w} ${dims.h}`} preserveAspectRatio="none" aria-hidden>
              <polygon points={ants.pts} className="lasso-fill" />
              {ants.closed ? <polygon points={ants.pts} className="lasso-base" /> : <polyline points={ants.pts} className="lasso-base" />}
              {ants.closed ? <polygon points={ants.pts} className="lasso-dash" /> : <polyline points={ants.pts} className="lasso-dash" />}
              {!ants.closed && <circle cx={ants.start.x} cy={ants.start.y} r={6 * ants.k} className="lasso-start" />}
            </svg>
          )}
          {mode === "clone" && phase === "work" && cloneFrom && (
            // where it copies from: follows the finger while painting (like desktop editors), back to the start after
            <span
              className="clone-origin"
              style={{
                left: `${((cloneAt ?? cloneFrom).x / dims.w) * 100}%`,
                top: `${((cloneAt ?? cloneFrom).y / dims.h) * 100}%`,
              }}
            />
          )}
          {!ready && !error && <QuickLoader label="Preparando foto" />}
        </ZoomStage>
        {/* the two shared loaders (his choice 23 Dec): «Eliminar» and the AI's first download = loader 2 with
            Cancelar (the result is dropped); the save = loader 1 (≤ ~0.3 s since the draft picture) */}
        {(busy === "erase" || (busy === "select" && dl !== null)) && (
          <WorkLoader
            key={busy}
            label={busy === "erase" ? (dl !== null ? "Preparando la IA…" : "Borrando…") : "Preparando la IA que elige el objeto…"}
            progress={dl ?? undefined}
            onCancel={() => {
              dropped.current = true;
              setBusy(null);
              setDl(null);
            }}
          />
        )}
        {busy === "save" && <QuickLoader key="save" label="Guardando…" onClose={() => {}} />}
      </div>

      {phase === "pick" ? (
        <div className="doodle-panel">
          <ToolHead onClose={() => void save()} closeId="erase-apply" closeDisabled={!!busy} onUndo={undo} canUndo={edited && !busy} onRedo={redo} canRedo={!busy && redoStack.current.length > 0} back={history.current.length} fwd={redoStack.current.length} title="Borrar">
            <span className="icon-btn-space" />
          </ToolHead>
          <ToolTiles className="erase-picks" tiles={PICKS} onPick={(id) => (id === "high" ? open("erase", id) : open(id as EraseMode))} />
          {error && <p className="hint erase-error">{error}</p>}
        </div>
      ) : (
        <div className="doodle-panel">
          <ToolHead onUndo={undo} canUndo={!busy && !job && (history.current.length > 0 || (!handMode && pictures.current.length > 0))} onRedo={redo} canRedo={!busy && !job && (redoStack.current.length > 0 || undonePics.current.length > 0)} back={history.current.length} fwd={redoStack.current.length} title={MODE_TITLE[mode] ?? "Borrar"} layer={compact && inside && !handMode ? { title: TOOLS.find((t) => t.id === tool)?.label ?? "", onBack: () => setInside(false) } : undefined}>
            {handMode ? (
              <span className="spacer" />
            ) : (
              <button
                className="cta"
                data-testid={isVideo ? "erase-apply" : "erase-go"}
                disabled={!ready || !painted || !!busy || !!job || !videoOk}
                onClick={() => void eliminate()}
              >
                Borrar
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
          </ToolHead>
          {compact ? (
            (inside || handMode) && <>
              <ToolSlider label="Tamaño" value={size} min={8} max={160} onChange={setSize} />
              {(mode === "mosaic" || mode === "blur") && <ToolSlider label={mode === "mosaic" ? "Cuadros" : "Intensidad"} value={amount} min={0} max={100} onChange={setAmount} />}
            </>
          ) : <div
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
          </div>}
          {hint && <p className="erase-hint">{hint}</p>}
          {!handMode && !(compact && inside) && (
            <ToolTiles className="erase-tools-row" tiles={TOOLS} active={tool} onPick={(t) => (t !== "rub" || painted) && (setTool(t), setInside(true))} attr="data-erase" />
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
            <p className="hint" data-testid="erase-video-hint">
              {!videoOk
                ? `En el móvil, Borrar en vídeo solo funciona con clips de hasta ${gpu ? PHONE_GPU_MAX_SECONDS : PHONE_MAX_SECONDS} s. Corta el clip y vuelve a intentarlo.`
                : isNative
                  ? gpu
                    ? `Se borra la misma zona en los ${frames} fotogramas, en segundo plano. Con la cámara quieta tarda unos segundos; si se mueve, bastante más. Va mejor con objetos pequeños y quietos.`
                    : `Se borra la misma zona en los ${frames} fotogramas, en segundo plano. En el móvil es lento (puede tardar minutos) y va mejor con objetos pequeños y quietos y la cámara quieta.`
                  : `Se borra la misma zona en los ${frames} fotogramas del clip, en segundo plano. Va mejor con objetos pequeños y quietos (logos, marcas de agua) y la cámara quieta.`}
            </p>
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
              <JobProgress label="Borrando objetos en el vídeo…" progress={job.progress} onCancel={() => cancelErase(clip.id)} />
            </>
          )}
          {error && <p className="hint erase-error">{error}</p>}
        </div>
      )}
    </div>
  );
}
