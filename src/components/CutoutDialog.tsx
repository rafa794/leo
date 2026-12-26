import { useEffect, useRef, useState, type PointerEvent as RPE } from 'react';
import { LayerHead } from '../mobile/Tiles';
import { useCompact } from '../store/layout';
import { useToolSteps } from '../lib/leaveTool';
import { Ban, Blend, Check, CloudDownload, Eye, EyeOff, Eraser, LassoSelect, Move, ImagePlus, Paintbrush, Pointer, ScanFace, Sparkles, SquareDashed, UserRound, X, type LucideIcon } from 'lucide-react';
import Modal from './Modal';
import { HoldCompare, ToolHead, ToolTiles } from './ToolHead';
import Range from './Range';
import { MAIN_TRACK, useEditor } from '../store/editor';
import { player } from '../lib/player';
import { exportImage } from '../lib/exporter';
import type { MediaClip } from '../types';
import { encodePicture, openFrame, pictureSoon, sourceFrame } from '../lib/objectRemoval';
import { fetchGpuModel, gpuModelMb } from '../lib/nativeAi';
import { autoMask, composeCutout, cutoutModelReady, maskCoverage, tapMask, type Backdrop, type Outline } from '../lib/cutout';
import { CUTOUT_MODELS, type CutoutModel } from '../lib/aiModels';
import { GRADIENTS } from './CanvasBackground';
import WorkLoader from './loaders/WorkLoader';
import QuickLoader from './loaders/QuickLoader';
import ZoomStage from './ZoomStage';
import { useToolMemory } from '../lib/toolMemory';
import { newCanvas } from '../lib/canvas';
import { followPointer } from '../lib/pointer';

/**
 * "Recorte" for photos (like phone editors): Recorte (people, MODNet) · Preciso (anything, ISNet) · Tocar (tap an
 * object, MagicTouch) | Borrador (erase / restore by hand) · Contorno (outline + shadow) · Fondo (new background).
 * Works on a copy ≤ 1600 px; ✓ bakes the result at full size into a new picture (one undo step).
 */
let openFn: ((clipId: string, tool?: 'eraser') => void) | null = null;
/** `tool: 'eraser'` = straight to the eraser (a layer: rub parts of it away), without the automatic cut. */
export function openCutout(clipId: string, tool?: 'eraser') {
  openFn?.(clipId, tool);
}

type Tool = 'none' | 'modnet' | 'isnet' | 'tap' | 'eraser' | 'outline' | 'bg';
const TOOLS: [Tool, string, LucideIcon][] = [
  ['none', 'Ninguno', Ban],
  ['modnet', 'Recorte', UserRound],
  ['isnet', 'Preciso', Sparkles],
  ['tap', 'Tocar', Pointer],
  ['eraser', 'Borrador', Eraser],
  ['outline', 'Contorno', ScanFace],
  ['bg', 'Fondo', SquareDashed],
];
const OUTLINE_COLORS = ['#ffffff', '#000000', '#ffd23f', '#ff4f7b', '#7b5cff', '#00c2ff', '#3dffb4', '#ff8a3d'];
const BG_COLORS = ['#ffffff', '#000000', '#f5f0e8', '#ffd6dc', '#ffe0b2', '#fff59d', '#c8e6c9', '#b3e5fc', '#d1c4e9', '#ff5252', '#1e88e5', '#43a047'];
const WORK = 1600;

export default function CutoutDialog() {
  const [open, setOpen] = useState<{ id: string; tool?: 'eraser' } | null>(null);
  useEffect(() => {
    openFn = (id, tool) => setOpen({ id, tool });
    return () => {
      openFn = null;
    };
  }, []);
  return open ? <CutoutEditor key={open.id + (open.tool ?? '')} clipId={open.id} tool0={open.tool} onClose={() => setOpen(null)} /> : null;
}

function CutoutEditor({ clipId, tool0, onClose }: { clipId: string; tool0?: 'eraser'; onClose: () => void }) {
  useToolMemory();
  useEffect(() => void import('../ai/magicTouch').then((m) => m.warmMagicTouch()), []);
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  /** the photo: its size, and its pixels unless the tool before is still writing them */
  const fullRef = useRef<{ w: number; h: number; c: HTMLCanvasElement | null } | null>(null);
  const workRef = useRef<HTMLCanvasElement | null>(null); // the picture ≤ WORK px
  const maskRef = useRef<HTMLCanvasElement | null>(null); // alpha = kept, work size
  const viewRef = useRef<HTMLCanvasElement>(null);
  const [tool, setTool] = useState<Tool>(tool0 ?? 'none');
  const compact = useCompact();
  const [inside, setInside] = useState(false); // phones: Borrador / Contorno / Fondo open their own panel (Rafa 26 dic 2026)
  const sub = !compact || inside || tool0 === "eraser";
  const [ready, setReady] = useState<Record<CutoutModel, boolean>>({ modnet: false, isnet: false });
  const [job, setJob] = useState<{ model: CutoutModel; p: number; running: boolean } | null>(null);
  const [status, setStatus] = useState('');
  const [tick, setTick] = useState(0); // redraw
  const [hasCut, setHasCut] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null);
  const [erase, setErase] = useState<'erase' | 'restore' | 'lasso' | 'move'>('erase');
  const [layerAlpha, setLayerAlpha] = useState(100); // how see-through the layer is while you work (view only)
  const lasso = useRef<{ x: number; y: number }[] | null>(null); // the loop being drawn (work pixels)
  const propRef = useRef<HTMLCanvasElement>(null);
  // the lasso's AI: «Rápido» (tap-to-pick model, 6 MB) or «Preciso» (ISNet, downloaded once, much finer edges)
  const [lassoPrecise, setLassoPrecise] = useState(true);
  const [dl, setDl] = useState<number | null>(null);
  const getPrecise = async () => {
    setLassoPrecise(true);
    if (ready.isnet || dl !== null) return;
    setDl(0);
    try {
      // Android with a GPU: only its GPU version (88 MB); the ONNX file (179 MB) only if that can't be used
      if (!(await fetchGpuModel('isnet').catch(() => false))) {
        const { fetchModel } = await import('../lib/modelCache');
        await fetchModel(CUTOUT_MODELS.isnet.url, (l, t) => setDl(t ? l / t : 0));
      }
      setReady((r) => ({ ...r, isnet: true }));
    } catch {
      setStatus('No se pudo descargar. Revisa la conexión e inténtalo otra vez.');
      setLassoPrecise(false);
    } finally {
      setDl(null);
    }
  };
  type Pick = { keep: HTMLCanvasElement; viz: HTMLCanvasElement };
  // what the lasso proposes (AI fit, or the loop itself): shown pulsing until ✓ / ✕
  const [proposal, setProposal] = useState<{ ai: Pick | null; poly: Pick; useAi: boolean } | null>(null);
  const placeStart = useRef<{ cx: number; cy: number; w: number; h: number; rot: number } | null>(null);
  const placeOrig = useRef<{ cx: number; cy: number; w: number; h: number; rot: number } | null>(null);
  const [brush, setBrush] = useState(40);
  const [outline, setOutline] = useState<Outline>({ color: '#ffffff', width: 0, shadow: false });
  const [bg, setBg] = useState<Backdrop>({ kind: 'none' });
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  // a layer above the photo: the photo shows behind it (where it really is), the erased parts as a faint ghost
  const backRef = useRef<ImageBitmap | null>(null);
  const moved = useRef(false); // the layer was moved / turned / resized
  const placeRef = useRef<{ cx: number; cy: number; w: number; h: number; rot: number; fx: number; fy: number } | null>(null);
  const [ghost, setGhost] = useState(true);
  const eraserOnly = tool0 === 'eraser'; // «Borrador»: rub parts away by hand, nothing automatic
  const [dims, setDims] = useState({ w: 1, h: 1 });
  const strokes = useRef<ImageData[]>([]); // mask before each stroke (undo)
  const [canUndo, setCanUndo] = useState(false);
  const redoStrokes = useRef<ImageData[]>([]);
  /** one undo step (a mask snapshot); a new step forgets what was undone */
  const pushStroke = (d: ImageData) => {
    strokes.current.push(d);
    redoStrokes.current = [];
  };
  const abort = useRef<AbortController | null>(null);
  const pre = useRef<{ ctrl: AbortController; p: Promise<HTMLCanvasElement> } | null>(null); // «Recorte» worked out on opening
  const fileRef = useRef<HTMLInputElement>(null);
  const redraw = () => setTick((n) => n + 1);

  useEffect(() => {
    void Promise.all([cutoutModelReady('modnet'), cutoutModelReady('isnet')]).then(([a, b]) => setReady({ modnet: a, isnet: b }));
  }, [job]);

  /** What is under this layer (the tracks below it), drawn like the export, and where the layer sits on it. */
  const loadBackdrop = async () => {
    const s = useEditor.getState();
    const view = document.querySelector<HTMLCanvasElement>('.canvas-wrap canvas');
    const hit = player.hits.find((h) => h.clipId === clipId);
    if (!clip || !view?.width || !hit) return;
    const idx = s.tracks.findIndex((t) => t.id === clip.trackId);
    const below = new Set(s.tracks.slice(idx + 1).map((t) => t.id));
    const W = s.settings.width;
    const H = s.settings.height;
    const k = Math.min(1, WORK / Math.max(W, H));
    const bw = Math.round(W * k);
    const bh = Math.round(H * k);
    const blob = await exportImage(
      { clips: s.clips.filter((c) => below.has(c.trackId)), tracks: s.tracks, media: s.media, settings: { ...s.settings, frame: undefined, frameShape: undefined } },
      { width: bw, height: bh, time: s.time, format: 'png', draft: true },
    );
    backRef.current = await createImageBitmap(blob);
    const f = bw / view.width;
    placeRef.current = { cx: hit.cx * f, cy: hit.cy * f, w: hit.w * f, h: hit.h * f, rot: (hit.rotation * Math.PI) / 180, fx: clip.flipX ? -1 : 1, fy: clip.flipY ? -1 : 1 };
    placeOrig.current = { ...placeRef.current };
  };

  // the picture
  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    void (async () => {
      const { frame: full, width, height, draft } = await openFrame(clip, media, useEditor.getState().time);
      if (!alive) return;
      fullRef.current = { w: width, h: height, c: draft ? null : full };
      const k = Math.min(1, WORK / Math.max(full.width, full.height));
      const work = newCanvas(Math.round(full.width * k), Math.round(full.height * k));
      const g = work.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(full, 0, 0, work.width, work.height);
      workRef.current = work;
      const m = newCanvas(work.width, work.height);
      const mg = m.getContext('2d')!;
      mg.fillStyle = '#fff';
      mg.fillRect(0, 0, m.width, m.height);
      maskRef.current = m;
      if (clip.trackId !== MAIN_TRACK) await loadBackdrop().catch(() => {});
      if (!alive) return;
      redraw();
      // nothing automatic: the photo opens whole, and «Recorte» / «Preciso» / «Tocar» cut it when you pick them.
      // But «Recorte» (~4 s on a phone's single core) is worked out quietly now if its model is downloaded, so it's
      // ready (or nearly) when tapped. Shown only if picked.
      if (!eraserOnly && (await cutoutModelReady('modnet').catch(() => false)) && alive) {
        const ctrl = new AbortController();
        const p = autoMask(work, 'modnet', undefined, ctrl.signal);
        p.catch(() => {});
        pre.current = { ctrl, p };
      }
    })();
    return () => {
      alive = false;
      abort.current?.abort();
      pre.current?.ctrl.abort();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // preview
  useEffect(() => {
    const work = workRef.current;
    const mask = maskRef.current;
    const view = viewRef.current;
    if (!work || !mask || !view) return;
    const back = backRef.current;
    const place = placeRef.current;
    const vw = back && place ? back.width : work.width;
    const vh = back && place ? back.height : work.height;
    if (view.width !== vw || view.height !== vh) {
      view.width = vw;
      view.height = vh;
    }
    if (dims.w !== vw || dims.h !== vh) setDims({ w: vw, h: vh });
    const g = view.getContext('2d')!;
    // a layer: the photo under it, then the layer where it sits (the erased parts faint, to see what's gone)
    const onBack = (pic: CanvasImageSource, ghostPic?: CanvasImageSource) => {
      g.clearRect(0, 0, vw, vh);
      if (!back || !place) {
        g.drawImage(pic, 0, 0);
        return;
      }
      g.drawImage(back, 0, 0);
      g.save();
      g.translate(place.cx, place.cy);
      g.rotate(place.rot);
      g.scale(place.fx, place.fy);
      if (ghostPic) {
        g.globalAlpha = 0.28;
        g.drawImage(ghostPic, -place.w / 2, -place.h / 2, place.w, place.h);
        g.globalAlpha = 1;
      }
      g.globalAlpha = layerAlpha / 100;
      g.drawImage(pic, -place.w / 2, -place.h / 2, place.w, place.h);
      g.globalAlpha = 1;
      g.restore();
    };
    // work-picture pixels → this canvas (through the layer's placement if any)
    const toWork = (c: CanvasRenderingContext2D) => {
      if (!back || !place) return;
      c.translate(place.cx, place.cy);
      c.rotate(place.rot);
      c.scale(place.fx, place.fy);
      c.scale(place.w / work.width, place.h / work.height);
      c.translate(-work.width / 2, -work.height / 2);
    };
    // work pixels per screen (CSS) pixel: line widths that look the same at any size / zoom
    const css = () => (vw / Math.max(1, view.getBoundingClientRect().width)) * (back && place ? work.width / place.w : 1);
    const drawLasso = () => {
      const L = lasso.current;
      if (!L || L.length < 2) return;
      g.save();
      toWork(g);
      g.beginPath();
      L.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
      g.lineJoin = g.lineCap = 'round';
      g.lineWidth = 8 * css();
      g.strokeStyle = 'rgba(0,0,0,.45)';
      g.stroke();
      g.lineWidth = 4.5 * css();
      g.strokeStyle = '#fff';
      g.stroke();
      g.restore();
    };
    // the lasso's proposal, on its own canvas (it pulses by CSS, no redraw)
    const pc = propRef.current;
    if (pc) {
      if (pc.width !== vw || pc.height !== vh) {
        pc.width = vw;
        pc.height = vh;
      }
      const pg = pc.getContext('2d')!;
      pg.clearRect(0, 0, vw, vh);
      if (proposal) {
        pg.save();
        toWork(pg);
        pg.drawImage(proposal.useAi && proposal.ai ? proposal.ai.viz : proposal.poly.viz, 0, 0);
        pg.restore();
      }
    }
    if (compare) return onBack(work);
    const raf = requestAnimationFrame(() => {
      const out = composeCutout(work, mask, outline.width > 0 || outline.shadow ? outline : null, bg);
      onBack(out, ghost && hasCut ? work : undefined);
      drawLasso();
    });
    return () => cancelAnimationFrame(raf);
  }, [tick, outline, bg, compare, ghost, layerAlpha, proposal]);

  const setMask = (m: HTMLCanvasElement | null) => {
    const mask = maskRef.current!;
    const g = mask.getContext('2d')!;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, mask.width, mask.height);
    if (m) g.drawImage(m, 0, 0, mask.width, mask.height);
    else {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, mask.width, mask.height);
    }
    setHasCut(!!m);
    redraw();
  };

  const run = async (model: CutoutModel) => {
    const work = workRef.current;
    if (!work) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setJob({ model, p: 0, running: false });
    setStatus('');
    try {
      const early = model === 'modnet' ? pre.current : null;
      if (early) setJob({ model, p: 1, running: true });
      const m = early ? await early.p.catch(() => autoMask(work, model, (p, running) => setJob({ model, p, running }), ctrl.signal)) : await autoMask(work, model, (p, running) => setJob({ model, p, running }), ctrl.signal);
      if (ctrl.signal.aborted) return;
      // nothing found (MODNet only knows people): say so instead of an empty picture
      if (maskCoverage(m) < 0.003) {
        setStatus(model === 'modnet' ? 'No se ha encontrado ninguna persona. Prueba «Preciso» (cualquier objeto) o «Tocar».' : 'No se ha encontrado nada que recortar. Prueba «Tocar».');
        setMask(null);
      } else setMask(m);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setStatus(e instanceof Error ? e.message : 'No se pudo recortar');
    } finally {
      if (abort.current === ctrl) setJob(null);
    }
  };

  const pick = (t: Tool) => {
    setTool(t);
    if (t === 'none') {
      abort.current?.abort();
      setMask(null);
    } else if (t === 'modnet' || t === 'isnet') void run(t);
    else if (t === 'tap') {
      // «Tocar» starts afresh: the first tap keeps ONLY what you touched (the person cut on opening is dropped)
      tapFresh.current = true;
      setStatus('Toca lo que quieras recortar (puedes tocar varias cosas).');
    }
    if (t !== 'tap' && status.startsWith('Toca')) setStatus('');
  };

  // the stage: tap to pick an object, or paint with the eraser
  /** The pointer in the work picture's pixels (`k` = work px per screen px), through the layer's placement if any. */
  const at = (e: RPE<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const v = viewRef.current!;
    const x = ((e.clientX - r.left) / r.width) * v.width;
    const y = ((e.clientY - r.top) / r.height) * v.height;
    const place = placeRef.current;
    const work = workRef.current!;
    if (!backRef.current || !place) return { x, y, k: v.width / r.width };
    const dx = x - place.cx;
    const dy = y - place.cy;
    const lx = (dx * Math.cos(-place.rot) - dy * Math.sin(-place.rot)) * place.fx;
    const ly = (dx * Math.sin(-place.rot) + dy * Math.cos(-place.rot)) * place.fy;
    const s2 = work.width / place.w;
    return { x: (lx + place.w / 2) * s2, y: (ly + place.h / 2) * (work.height / place.h), k: (v.width / r.width) * s2 };
  };
  const paint = (x: number, y: number, k: number, from?: { x: number; y: number }) => {
    const g = maskRef.current!.getContext('2d')!;
    g.globalCompositeOperation = erase === 'erase' ? 'destination-out' : 'source-over';
    g.strokeStyle = g.fillStyle = '#fff';
    g.lineCap = 'round';
    g.lineWidth = brush * k;
    g.beginPath();
    if (from) {
      g.moveTo(from.x, from.y);
      g.lineTo(x, y);
      g.stroke();
    } else {
      g.arc(x, y, (brush * k) / 2, 0, Math.PI * 2);
      g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    setHasCut(true);
    redraw();
  };
  const last = useRef<{ x: number; y: number } | null>(null);
  const tapFresh = useRef(false);
  const [finding, setFinding] = useState(false);
  const onDown = async (e: RPE<HTMLCanvasElement>) => {
    const p = at(e);
    if (tool === 'eraser' && erase === 'move') {
      // «Mover» (computers): drag the photo on top; you see at once how the erased layer sits
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const x0 = e.clientX;
      const y0 = e.clientY;
      const mv = (ev: PointerEvent) => moveLayer({ dx: ev.clientX - x0, dy: ev.clientY - y0, k: 1, da: 0 });
      followPointer(mv, () => moveLayer({ dx: 0, dy: 0, k: 1, da: 0, done: true }), { on: el });
      return;
    }
    if (tool === 'eraser' && erase === 'lasso') {
      if (proposal) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      lasso.current = [{ x: p.x, y: p.y }];
      return;
    }
    if (tool === 'eraser') {
      e.currentTarget.setPointerCapture(e.pointerId);
      const mk = maskRef.current!;
      pushStroke(mk.getContext('2d')!.getImageData(0, 0, mk.width, mk.height));
      if (strokes.current.length > 20) strokes.current.shift();
      setCanUndo(true);
      last.current = p;
      paint(p.x, p.y, p.k);
    } else if (tool === 'tap' && workRef.current) {
      setStatus('');
      setFinding(true);
      try {
        const m = await tapMask(workRef.current, p.x, p.y);
        const mask = maskRef.current!;
        const g = mask.getContext('2d')!;
        if (!hasCut || tapFresh.current) g.clearRect(0, 0, mask.width, mask.height); // the first tap replaces what was kept
        tapFresh.current = false;
        g.globalCompositeOperation = 'source-over';
        g.drawImage(m, 0, 0, mask.width, mask.height);
        setHasCut(true);
        setStatus('');
        redraw();
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'No se encontró nada ahí');
      } finally {
        setFinding(false);
      }
    }
  };
  const onMove = (e: RPE<HTMLCanvasElement>) => {
    if (lasso.current && e.buttons) {
      const p = at(e);
      lasso.current.push({ x: p.x, y: p.y });
      redraw();
      return;
    }
    if (tool !== 'eraser' || !last.current || !e.buttons) return;
    const p = at(e);
    paint(p.x, p.y, p.k, last.current);
    last.current = p;
  };

  /**
   * «Lazo con IA»: a loop around what you want to keep. The tap-to-pick model looks at that part of the picture (a
   * crop around the loop, so the object fills it) and snaps to the object's real edges; everything outside the loop
   * goes. If the model finds nothing sensible there, the loop itself is used (softened). Manual erasing stays.
   */
  /** The pulsing look of a proposal: tinted inside, a white edge around (work-picture size). */
  const vizOf = (keep: HTMLCanvasElement): Pick => {
    const W = keep.width;
    const H = keep.height;
    const viz = newCanvas(W, H);
    const vg = viz.getContext('2d')!;
    const r = Math.max(2, Math.round(Math.max(W, H) / 300));
    for (let k = 0; k < 12; k++) vg.drawImage(keep, Math.cos((k / 12) * Math.PI * 2) * r, Math.sin((k / 12) * Math.PI * 2) * r);
    vg.globalCompositeOperation = 'source-in';
    vg.fillStyle = '#ffffff';
    vg.fillRect(0, 0, W, H);
    vg.globalCompositeOperation = 'destination-out';
    vg.drawImage(keep, 0, 0);
    const tint = newCanvas(W, H);
    const tg = tint.getContext('2d')!;
    tg.drawImage(keep, 0, 0);
    tg.globalCompositeOperation = 'source-in';
    tg.fillStyle = 'rgba(124, 92, 255, 0.5)';
    tg.fillRect(0, 0, W, H);
    vg.globalCompositeOperation = 'source-over';
    vg.drawImage(tint, 0, 0);
    return { keep, viz };
  };

  /**
   * «Lazo con IA»: a loop around what you want to keep → a PROPOSAL (shown pulsing) that you accept or drop. The AI
   * looks at a crop around the loop: «Preciso» (ISNet) when it's on the device, else the tap-to-pick model asked at
   * several points inside the loop (their union). Kept only inside the loop (a little wider, a shaky line mustn't cut
   * the object). «Mi lazo» = the loop itself.
   */
  const finishLasso = async () => {
    const L = lasso.current;
    lasso.current = null;
    redraw();
    const work = workRef.current;
    if (!L || L.length < 6 || !work) return;
    const W = work.width;
    const H = work.height;
    const poly = newCanvas(W, H);
    const pg = poly.getContext('2d')!;
    pg.fillStyle = '#fff';
    pg.beginPath();
    L.forEach((q, i) => (i ? pg.lineTo(q.x, q.y) : pg.moveTo(q.x, q.y)));
    pg.closePath();
    pg.fill();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cx = 0, cy = 0;
    for (const q of L) {
      x0 = Math.min(x0, q.x);
      y0 = Math.min(y0, q.y);
      x1 = Math.max(x1, q.x);
      y1 = Math.max(y1, q.y);
      cx += q.x / L.length;
      cy += q.y / L.length;
    }
    const m = 0.08 * Math.max(x1 - x0, y1 - y0);
    const bx = Math.max(0, Math.floor(x0 - m));
    const by = Math.max(0, Math.floor(y0 - m));
    const bw = Math.min(W, Math.ceil(x1 + m)) - bx;
    const bh = Math.min(H, Math.ceil(y1 + m)) - by;
    const polyPick = vizOf(poly);
    let aiPick: Pick | null = null;
    if (bw > 8 && bh > 8) {
      setFinding(true);
      try {
        const crop = newCanvas(bw, bh);
        crop.getContext('2d')!.drawImage(work, bx, by, bw, bh, 0, 0, bw, bh);
        const ai = newCanvas(W, H);
        const ag = ai.getContext('2d')!;
        if (lassoPrecise && ready.isnet) {
          const mk = await autoMask(crop, 'isnet');
          ag.drawImage(mk, bx, by);
        } else {
          // several points inside the loop (its middle and half way to four of its edges): their union
          const pts = [{ x: cx, y: cy }];
          for (let k = 0; k < 4; k++) {
            const v = L[Math.floor((k / 4) * L.length)];
            const q = { x: cx + (v.x - cx) * 0.5, y: cy + (v.y - cy) * 0.5 };
            if (pg.isPointInPath(q.x, q.y)) pts.push(q);
          }
          const { selectAt } = await import('../ai/magicTouch');
          const id = ag.createImageData(bw, bh);
          for (const q of pts) {
            try {
              const sel = await selectAt(crop, q.x - bx, q.y - by);
              for (let n = 0; n < sel.length; n++)
                if (sel[n]) {
                  id.data[n * 4] = id.data[n * 4 + 1] = id.data[n * 4 + 2] = 255;
                  id.data[n * 4 + 3] = 255;
                }
            } catch {
              /* nothing at that point */
            }
          }
          ag.putImageData(id, bx, by);
        }
        // only inside the loop, a little wider
        const wide = newCanvas(W, H);
        const wg = wide.getContext('2d')!;
        wg.drawImage(poly, 0, 0);
        wg.strokeStyle = '#fff';
        wg.lineJoin = 'round';
        wg.lineWidth = m * 0.6;
        wg.beginPath();
        L.forEach((q, i) => (i ? wg.lineTo(q.x, q.y) : wg.moveTo(q.x, q.y)));
        wg.closePath();
        wg.stroke();
        ag.globalCompositeOperation = 'destination-in';
        ag.drawImage(wide, 0, 0);
        const a = ag.getImageData(bx, by, bw, bh).data;
        const pd = pg.getImageData(bx, by, bw, bh).data;
        let inAi = 0;
        let inPoly = 0;
        for (let n = 3; n < a.length; n += 16) {
          if (a[n] > 127) inAi++;
          if (pd[n] > 127) inPoly++;
        }
        if (inPoly && inAi / inPoly > 0.12) aiPick = vizOf(ai);
      } catch {
        /* the loop itself */
      } finally {
        setFinding(false);
      }
    }
    if (!aiPick) setStatus('No he encontrado bien el objeto: te propongo tu lazo tal cual.');
    setProposal({ ai: aiPick, poly: polyPick, useAi: !!aiPick });
  };
  const acceptLasso = () => {
    const pr = proposal;
    const mask = maskRef.current;
    if (!pr || !mask) return;
    const keep = pr.useAi && pr.ai ? pr.ai.keep : pr.poly.keep;
    pushStroke(mask.getContext('2d')!.getImageData(0, 0, mask.width, mask.height));
    setCanUndo(true);
    const g = mask.getContext('2d')!;
    g.save();
    g.globalCompositeOperation = 'destination-in';
    g.filter = `blur(${Math.max(1, Math.round(Math.max(mask.width, mask.height) / 700))}px)`;
    g.drawImage(keep, 0, 0);
    g.restore();
    setProposal(null);
    setStatus('');
    setHasCut(true);
    redraw();
  };

  /** two fingers on a layer: move / turn / resize it over the photo (kept when you apply) */
  const moveLayer = (gs: { dx: number; dy: number; k: number; da: number; done?: boolean }) => {
    const place = placeRef.current;
    const v = viewRef.current;
    if (!place || !v) return;
    if (gs.done) return void (placeStart.current = null);
    if (!placeStart.current) {
      placeStart.current = { cx: place.cx, cy: place.cy, w: place.w, h: place.h, rot: place.rot };
      cancelStroke();
    }
    const s0 = placeStart.current;
    const f = v.width / v.getBoundingClientRect().width;
    moved.current = true;
    Object.assign(place, { cx: s0.cx + gs.dx * f, cy: s0.cy + gs.dy * f, w: s0.w * gs.k, h: s0.h * gs.k, rot: s0.rot + gs.da });
    redraw();
  };

  // «Mover»: the wheel resizes the photo on top, ⇧ + wheel turns it (⌘ / Ctrl + wheel still zooms the view)
  const onMoveWheel = (e: React.WheelEvent) => {
    if (!(tool === 'eraser' && erase === 'move') || e.metaKey || e.ctrlKey) return;
    e.stopPropagation();
    const d = e.deltaY || e.deltaX;
    if (e.shiftKey) moveLayer({ dx: 0, dy: 0, k: 1, da: d * 0.1 });
    else moveLayer({ dx: 0, dy: 0, k: Math.exp(-d * 0.0015), da: 0 });
    moveLayer({ dx: 0, dy: 0, k: 1, da: 0, done: true });
  };

  const undoStroke = () => {
    const prev = strokes.current.pop();
    const mk = maskRef.current!;
    if (prev) {
      redoStrokes.current.push(mk.getContext('2d')!.getImageData(0, 0, mk.width, mk.height));
      mk.getContext('2d')!.putImageData(prev, 0, 0);
    }
    setCanUndo(strokes.current.length > 0);
    redraw();
  };
  const redoStroke = () => {
    const next = redoStrokes.current.pop();
    if (!next) return;
    const mk = maskRef.current!;
    strokes.current.push(mk.getContext('2d')!.getImageData(0, 0, mk.width, mk.height));
    mk.getContext('2d')!.putImageData(next, 0, 0);
    setCanUndo(true);
    setHasCut(true);
    redraw();
  };
  // two fingers = zoom: the dab the first finger began is taken back
  const cancelStroke = () => {
    if (!last.current) return;
    last.current = null;
    undoStroke();
  };

  const apply = async () => {
    const full = fullRef.current;
    const mask = maskRef.current;
    if (!clip || !media || !full || !mask) return;
    setBusy(true);
    try {
      const line = outline.width > 0 || outline.shadow ? outline : null;
      const type = (bg.kind === 'none' && hasCut) || /\.png$/i.test(media.name) ? 'image/png' : 'image/jpeg';
      const make = async () => {
        const photo = full.c ?? (await sourceFrame(clip, media, 0));
        const big = newCanvas(photo.width, photo.height);
        const bg2 = big.getContext('2d')!;
        bg2.imageSmoothingQuality = 'high';
        bg2.drawImage(mask, 0, 0, big.width, big.height);
        return encodePicture(composeCutout(photo, big, line, bg), type, 0.95, true);
      };
      // closes with the working copy's result; the full-size one is worked out after
      const work = workRef.current!;
      await pictureSoon(clip.id, media, composeCutout(work, mask, line, bg), full.w, full.h, type, 'recorte', 'Recorte aplicado', make);
      // a layer moved / turned / resized with two fingers: the same change on the canvas (same undo step)
      const pl = placeRef.current;
      const p0 = placeOrig.current;
      const back = backRef.current;
      if (pl && p0 && back && (pl.cx !== p0.cx || pl.cy !== p0.cy || pl.w !== p0.w || pl.rot !== p0.rot)) {
        const c = useEditor.getState().clips.find((x) => x.id === clip.id) as MediaClip | undefined;
        if (c) {
          const t = c.transform;
          useEditor.getState().updateClip(
            clip.id,
            { transform: { ...t, x: t.x + (pl.cx - p0.cx) / back.width, y: t.y + (pl.cy - p0.cy) / back.height, scale: t.scale * (pl.w / p0.w), rotation: t.rotation + ((pl.rot - p0.rot) * 180) / Math.PI } },
            false,
          );
        }
      }
      onClose();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'No se pudo aplicar');
      setBusy(false);
    }
  };

  // the phone's back button: the last stroke, then out
  // no «Aplicar»: leaving keeps the cut / background / outline (⌘Z in the project takes it back)
  const dirty = () => strokes.current.length > 0 || hasCut || bg.kind !== 'none' || outline.width > 0 || outline.shadow || moved.current;
  const finish = () => (busy || job ? undefined : dirty() ? apply() : onClose());
  useToolSteps(
    () => void finish(),
    {
      can: () => !!proposal || strokes.current.length > 0,
      run: () => (proposal ? setProposal(null) : undoStroke()),
      canRedo: () => !proposal && redoStrokes.current.length > 0,
      redo: () => redoStroke(),
    },
    () => busy,
  );

  if (!clip || !media) return null;
  const badge = (t: Tool) => {
    if (t !== 'modnet' && t !== 'isnet') return null;
    return ready[t] || job?.model === t ? null : (
      <span className="look-dl" title={`Se descarga una vez (${gpuModelMb(t) ?? CUTOUT_MODELS[t].mb} MB)`}>
        <CloudDownload size={12} />
      </span>
    );
  };
  return (
    <Modal onClose={onClose} canClose={!busy} className="erase-modal portrait cutout" testId="cutout">
      <ToolHead onClose={() => void finish()} closeId="cutout-apply" closeDisabled={busy || !!job} onUndo={undoStroke} canUndo={canUndo} onRedo={redoStroke} canRedo={redoStrokes.current.length > 0} back={strokes.current.length} fwd={redoStrokes.current.length} title={eraserOnly ? 'Borrador' : 'Quitar fondo'}>
        <HoldCompare on={compare} set={setCompare} />
      </ToolHead>
      <div
        className="portrait-stage cutout-stage"
        ref={stageRef}
        onPointerMove={(e) => {
          // the brush's real size as a ring around the pointer (Borrar / Restaurar)
          const r = stageRef.current!.getBoundingClientRect();
          setRing(e.pointerType === 'touch' && !e.buttons ? null : { x: e.clientX - r.left, y: e.clientY - r.top });
        }}
        onPointerLeave={() => setRing(null)}
      >
        {ring && tool === 'eraser' && (erase === 'erase' || erase === 'restore') && (
          <span className="brush-ring cutout-ring" style={{ left: ring.x, top: ring.y, width: brush, height: brush }} />
        )}
        <ZoomStage w={dims.w} h={dims.h} pad={0} onPinchStart={cancelStroke} onTwoFingers={backRef.current ? moveLayer : undefined}>
          <canvas ref={viewRef} data-loupe onWheel={onMoveWheel} style={{ touchAction: 'none', cursor: tool === 'eraser' && erase === 'move' ? 'move' : tool === 'eraser' && erase !== 'lasso' ? 'none' : tool === 'eraser' ? 'crosshair' : tool === 'tap' ? 'pointer' : 'default' }} onPointerDown={(e) => void onDown(e)} onPointerMove={onMove} onPointerUp={() => (lasso.current ? void finishLasso() : (last.current = null))} onPointerCancel={() => ((last.current = null), (lasso.current = null))} />
          <canvas ref={propRef} className="lasso-prop" style={{ pointerEvents: 'none' }} />
        </ZoomStage>
        {proposal && (
          <div className="lasso-ask">
            <button className="icon-btn" title="Descartar" onClick={() => (setProposal(null), setStatus(''))}>
              <X size={20} />
            </button>
            {proposal.ai && (
              <button className={`chip ${!proposal.useAi ? 'active' : ''}`} onClick={() => setProposal({ ...proposal, useAi: !proposal.useAi })}>
                {proposal.useAi ? 'Mi lazo' : 'Ajuste IA'}
              </button>
            )}
            <button className="cta sm" data-testid="lasso-ok" onClick={acceptLasso}>
              <Check size={18} /> Aplicar
            </button>
          </div>
        )}
        {job && (
          <WorkLoader
            key={job.model}
            progress={job.running || job.p >= 1 ? undefined : job.p}
            label={!job.running && job.p < 1 ? 'Preparando la IA…' : job.model === 'modnet' ? 'Buscando a la persona…' : 'Buscando lo que destaca…'}
            onCancel={() => {
              abort.current?.abort();
              setJob(null);
            }}
          />
        )}
        {finding && !job && <QuickLoader key="tap" label="Buscando lo que tocaste…" />}
        {!job && busy && <QuickLoader key="apply" label="Aplicando…" />}
        {!job && !busy && status && <div className="erase-loading retouch-status">{status}</div>}
      </div>
      {sub && tool === 'eraser' && (
        <div className="cutout-sub">
          {compact && inside && <LayerHead title="Borrador" onBack={() => setInside(false)} />}
          <div className="seg">
            <button className={erase === 'erase' ? 'active' : ''} onClick={() => setErase('erase')}>
              <Eraser size={15} /> Borrar
            </button>
            <button className={erase === 'restore' ? 'active' : ''} onClick={() => setErase('restore')}>
              <Paintbrush size={15} /> Restaurar
            </button>
            <button className={erase === 'lasso' ? 'active' : ''} title="Rodea lo que quieres dejar: la IA ajusta el borde" data-erase="lasso" onClick={() => setErase('lasso')}>
              <LassoSelect size={15} /> Lazo
            </button>
            {backRef.current && (
              <button className={erase === 'move' ? 'active' : ''} title="Arrastra la foto de arriba; rueda: tamaño, ⇧ + rueda: girar" data-erase="move" onClick={() => setErase('move')}>
                <Move size={15} /> Mover
              </button>
            )}
            {backRef.current && (
              <button className={ghost ? 'active' : ''} title="Ver en transparente lo que has borrado" onClick={() => setGhost(!ghost)}>
                {ghost ? <Eye size={15} /> : <EyeOff size={15} />}
              </button>
            )}
          </div>
          {erase !== 'lasso' && erase !== 'move' && <Range min={8} max={140} value={brush} onChange={(e) => setBrush(Number(e.target.value))} title="Tamaño del pincel" />}
          {erase === 'lasso' && (
            <div className="seg lasso-quality">
              <button className={!lassoPrecise || !ready.isnet ? (dl === null ? 'active' : '') : ''} onClick={() => setLassoPrecise(false)}>
                Rápido
              </button>
              <button className={lassoPrecise && ready.isnet ? 'active' : ''} data-testid="lasso-precise" title={ready.isnet ? 'Bordes finos (pelo, dedos…)' : `Se descarga una vez (${gpuModelMb('isnet') ?? CUTOUT_MODELS.isnet.mb} MB)`} onClick={() => void getPrecise()}>
                Preciso{' '}
                {dl !== null ? <b translate="no">{Math.round(dl * 100)} %</b> : !ready.isnet && <CloudDownload size={14} />}
              </button>
            </div>
          )}
          {backRef.current && (
            <label className="cutout-alpha" title="Transparencia de la foto de arriba mientras borras (no cambia el resultado)">
              <Blend size={16} />
              <Range min={15} max={100} value={layerAlpha} onChange={(e) => setLayerAlpha(Number(e.target.value))} />
            </label>
          )}
          {backRef.current && <p className="cutout-tip">{erase === 'move' ? 'Arrastra para mover. Rueda: tamaño · ⇧ + rueda: girar.' : 'Dos dedos o «Mover»: mover, girar y cambiar el tamaño de la foto de arriba.'}</p>}
        </div>
      )}
      {sub && tool === 'outline' && (
        <div className="cutout-sub">
          {compact && inside && <LayerHead title="Contorno" onBack={() => setInside(false)} />}
          <div className="cbg-row">
            <button className={`cbg-circle ${outline.width === 0 ? 'active' : ''}`} title="Sin contorno" onClick={() => setOutline((o) => ({ ...o, width: 0 }))}>
              <Ban size={18} />
            </button>
            {OUTLINE_COLORS.map((c) => (
              <button key={c} className={`cbg-circle ${outline.width > 0 && outline.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setOutline((o) => ({ ...o, color: c, width: o.width || 0.15 }))} />
            ))}
            <button className={`chip ${outline.shadow ? 'active' : ''}`} onClick={() => setOutline((o) => ({ ...o, shadow: !o.shadow }))}>
              Sombra
            </button>
          </div>
          <Range min={0} max={100} value={Math.round(outline.width * 100)} onChange={(e) => setOutline((o) => ({ ...o, width: Number(e.target.value) / 100 }))} title="Grosor del contorno" />
        </div>
      )}
      {sub && tool === 'bg' && (
        <div className="cutout-sub">
          {compact && inside && <LayerHead title="Fondo" onBack={() => setInside(false)} />}
          <div className="cbg-row">
            <button className={`cbg-tool checker ${bg.kind === 'none' ? 'active' : ''}`} title="Transparente" onClick={() => setBg({ kind: 'none' })} />
            <button className={`cbg-tool ${bg.kind === 'blur' ? 'active' : ''}`} title="Tu foto desenfocada" onClick={() => setBg({ kind: 'blur' })}>
              {workRef.current && <img src={workRef.current.toDataURL('image/jpeg', 0.5)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', filter: 'blur(3px)', borderRadius: 7 }} />}
            </button>
            <button className={`cbg-tool ${bg.kind === 'image' ? 'active' : ''}`} title="Otra foto" onClick={() => fileRef.current?.click()}>
              <ImagePlus size={18} />
            </button>
            <div className="cbg-strip">
              {BG_COLORS.map((c) => (
                <button key={c} className={bg.kind === 'color' && bg.color === c ? 'active' : ''} style={{ background: c }} onClick={() => setBg({ kind: 'color', color: c })} />
              ))}
            </div>
          </div>
          <div className="cbg-row cbg-grads">
            {GRADIENTS.map((gr) => (
              <button key={gr.join()} className={bg.kind === 'gradient' && bg.gradient?.[0] === gr[0] ? 'active' : ''} style={{ background: `linear-gradient(${gr[0]}, ${gr[1]})` }} onClick={() => setBg({ kind: 'gradient', gradient: gr })} />
            ))}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const img = new Image();
              img.onload = () => setBg({ kind: 'image', image: img });
              img.src = URL.createObjectURL(f);
            }}
          />
        </div>
      )}
      {!eraserOnly && !(compact && inside) && (
        <ToolTiles
          items
          tiles={TOOLS.map(([id, label, Icon], i) => ({ id, label, sep: i === 4, icon: <span className="cutout-ico"><Icon size={24} />{badge(id)}</span> }))}
          active={tool}
          onPick={(t) => (pick(t), (t === 'eraser' || t === 'outline' || t === 'bg') && setInside(true))}
          attr="data-tool"
        />
      )}
    </Modal>
  );
}
