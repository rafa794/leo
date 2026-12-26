import { UndoPill } from './UndoPill';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Brush, Check, Columns2, SlidersHorizontal, LifeBuoy, ClipboardCopy, ChevronRight, Circle, Droplet, Droplets, Eraser, Eye, EyeOff, FlipHorizontal2, Fingerprint, GraduationCap, Hand, Map as MapIcon,
  Paintbrush, Palette, PenLine, PenTool, Pencil, Redo2, Search, SkipForward, SunMedium, Trash2, Triangle, Undo2, WandSparkles, X,
  ChevronLeft, Gem, SprayCan, PaintRoller,
} from 'lucide-react';
import { ART_ALPHA, ART_BLUR, ART_WIDTH, LOOK_CATEGORIES, MAKEUP_LOOKS, eyeGeo, eyeSpace, mouthGeo, type ArtKind, type EyeStroke, type FaceStroke, type LipArtKind, type LipStroke, type FaceTool, type LookCategory } from '../lib/makeup';
import { drawNewHandArt, handLight, handLipLayer, type MakeupParams } from '../lib/makeup';
import { lipLiveGL } from '../lib/lipLiveGL';
import { browColourOf, drawFaceArt, type FaceArtMemo, type SkinHint } from '../lib/faceArt';
import { ART_STYLES, FACE_TOOL_LOOK, TOOL_SIZE, TOOL_ZONES, ZONE_LABEL, artPartStrokes, faceBlueprint, faceSpace, lidMiddle, lookSteps, zoneAreas, zonePaths, ZONE_LINE_W, type StudioTool, type TutorialStep, type Zone } from '../lib/faceArt';
import type { RetouchParams } from '../lib/faceRetouch';
import type { Face, Vec } from '../lib/faceMesh';
import { colorName } from '../lib/colorNames';
import Range from './Range';
import ZoomStage from './ZoomStage';
import CustomColours from './ColourPicker';
import { useBack } from '../lib/backButton';
import { exportMakeupReport } from '../lib/makeupReport';
import { useToolMemory } from '../lib/toolMemory';
import { useCompact } from '../store/layout';
import { ToolTiles } from './ToolHead';
import { cloneElement, type ReactElement } from 'react';

type Change = (fn: (o: RetouchParams) => RetouchParams, record?: boolean) => void;

/** Her face cut from the full picture (made by the dialog), redrawn live with everything applied. */
export interface FacePad {
  /** where the photo itself is on the pad (px): near an edge the crop goes past it */
  inside?: { x: number; y: number; w: number; h: number };
  url: string;
  /** the studio's picture as a canvas (no JPEG); `url` is then only a change token */
  pic?: HTMLCanvasElement;
  /** her face as it was before any makeup (the «antes» of the compare button) */
  orig?: HTMLCanvasElement;
  w: number;
  h: number;
  /** the face's landmarks in pad pixels */
  face: Face;
  /** a product colour as the photo shows it (lit like the face) */
  colour: (hex: string) => string;
  /** her skin's own tone (the sponge's first colour) */
  skinHex: string;
  /** the hair map for «Solo en la piel», mapped onto this pad */
  hint?: SkinHint | null;
}

type Group = [string, [StudioTool, string, string, React.ReactNode][]];
/** [tool, short name, full name, icon] by area, in the order makeup is put on */
const STUDIO_GROUPS: Group[] = [
  ['Base', [
    ['sponge', 'Base', 'Esponja (base y corrector)', <Droplet size={18} />],
    ['blush', 'Colorete', 'Brocha de colorete (redonda)', <Circle size={18} />],
    ['angled', 'Contorno', 'Brocha angular (contorno)', <Triangle size={18} />],
    ['fan', 'Iluminador', 'Brocha abanico (iluminador)', <SunMedium size={18} />],
  ]],
  ['Ojos', [
    ['shadow', 'Sombras', 'Brocha de sombras (plana / de difuminar)', <Palette size={18} />],
    ['liquid', 'Delineador', 'Delineador líquido', <PenLine size={18} />],
    ['kohl', 'Kohl', 'Lápiz kohl', <Pencil size={18} />],
    ['gelLiner', 'Gel', 'Delineador en gel', <Paintbrush size={18} />],
  ]],
  ['Cejas', [
    ['browPencil', 'Lápiz', 'Lápiz de cejas (pelo a pelo)', <Pencil size={18} />],
    ['browPomade', 'Pomada', 'Pomada de cejas (relleno suave)', <Brush size={18} />],
  ]],
  ['Labios', [
    ['lipstick', 'Barra', 'Barra de labios', <Brush size={18} />],
    ['lipBrush', 'Pincel', 'Pincel de labios', <Paintbrush size={18} />],
    ['lipLiner', 'Perfilador', 'Perfilador de labios', <PenTool size={18} />],
    ['gloss', 'Gloss', 'Gloss', <Droplets size={18} />],
  ]],
  ['Arte', [
    ['splatter', 'Salpicado', 'Salpicado: motas de pigmento de colores', <SprayCan size={18} />],
    ['paint', 'Pintura', 'Pintura de color opaca (degradado con varios colores)', <PaintRoller size={18} />],
    ['gems', 'Cristales', 'Cristales y brillos (también en el pelo)', <Gem size={18} />],
  ]],
  ['Mezclar', [
    ['finger', 'Difuminar', 'Dedo: difumina lo pintado', <Fingerprint size={18} />],
    ['remover', 'Quitar', 'Desmaquillante: lo quita poco a poco', <Eraser size={18} />],
  ]],
];
/** a swatch's background: a list of colours shows as their gradient */
const chipBg = (c: string) => (c.includes(',') ? `linear-gradient(135deg, ${c})` : c);
const nameOf = (c: string, t?: StudioTool) => (c.includes(',') ? (t === 'paint' ? 'Degradado' : 'Varios colores') : colorName(c));
const TOOL_INFO = new Map(STUDIO_GROUPS.flatMap(([, l]) => l.map((t) => [t[0], t] as const)));
const EYE_KIND: Partial<Record<StudioTool, ArtKind>> = { liquid: 'liquid', kohl: 'pencil', gelLiner: 'gel' };
const LIP_KIND: Partial<Record<StudioTool, LipArtKind>> = { lipstick: 'lipstick', lipBrush: 'matte', lipLiner: 'liner', gloss: 'gloss' };
const isFace = (t: StudioTool): t is FaceTool => !EYE_KIND[t] && !LIP_KIND[t];
/** how the live stroke mixes with the photo (close to what the pixel pass does) */
const BLEND: Partial<Record<StudioTool, string>> = { angled: 'multiply', shadow: 'multiply', browPencil: 'multiply', browPomade: 'multiply', fan: 'screen', kohl: 'multiply' };

interface Helpers {
  skin: boolean;
  mirror: boolean;
  zones: boolean;
  loupe: boolean;
}
// v2: the mirror starts off (it used to start on and people didn't know why both sides got paint)
const HELPERS_KEY = 'orion.faceStudio.helpers.v2';
function loadHelpers(): Helpers {
  const d = { skin: true, mirror: false, zones: true, loupe: true };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(HELPERS_KEY) || '{}') };
  } catch {
    return d;
  }
}
// the tool, its colours and sizes stay as they were when the studio opens again
const memory: { tool: StudioTool; colour: Partial<Record<StudioTool, string>>; size: Partial<Record<StudioTool, number>>; load: Partial<Record<StudioTool, number>>; steady: number } = {
  tool: 'sponge', colour: {}, size: {}, load: {}, steady: 0.2,
};

/** One action in the studio: how many strokes it added to each list (undo takes them back together). */
type Step = { face: FaceStroke[]; eye: EyeStroke[]; lip: LipStroke[] };

/**
 * The full-face makeup studio: her whole face big (zoom for detail), every tool painting like the real one, helpers
 * (only on skin, mirror, zone guides, loupe) and an interactive step-by-step tutorial made from any look.
 */
export default function FaceStudio({
  pad, p, change, onClose, palettes, startTool, startTutorial, lookThumbs = {},
}: {
  pad: FacePad;
  p: RetouchParams;
  change: Change;
  onClose: () => void;
  palettes: Record<StudioTool, string[]>;
  startTool?: StudioTool;
  startTutorial?: boolean;
  lookThumbs?: Record<string, string>;
}) {
  useToolMemory();
  const [tool, setToolState] = useState<StudioTool>(startTool ?? memory.tool);
  const [colours, setColours] = useState(memory.colour);
  const [sizes, setSizes] = useState(memory.size);
  const [loads, setLoads] = useState(memory.load);
  const [steady, setSteady] = useState(memory.steady);
  const [help, setHelp] = useState<Helpers>(loadHelpers);
  // her own brow colour (measured on the face before makeup): the brow pencil / pomade's first colour
  const browHex = useMemo(() => {
    const c = pad.orig ?? pad.pic;
    const x = c?.getContext('2d', { willReadFrequently: true });
    return x ? browColourOf(x, pad.face) : '#4a3020';
  }, [pad.orig, pad.face]); // eslint-disable-line react-hooks/exhaustive-deps
  const palette =
    tool === 'sponge' ? [pad.skinHex, ...palettes.sponge.filter((c) => c !== pad.skinHex)]
    : tool === 'browPencil' || tool === 'browPomade' ? [browHex, ...palettes[tool].filter((c) => c !== browHex)]
    : palettes[tool];
  const colour = colours[tool] ?? palette[0] ?? '#c25563';
  const size = sizes[tool] ?? TOOL_SIZE[tool];
  const load = loads[tool] ?? 0.7;
  useEffect(() => {
    memory.tool = tool;
    memory.colour = colours;
    memory.size = sizes;
    memory.load = loads;
    memory.steady = steady;
  }, [tool, colours, sizes, loads, steady]);
  const setHelper = (k: keyof Helpers) => {
    const n = { ...help, [k]: !help[k] };
    setHelp(n);
    try {
      localStorage.setItem(HELPERS_KEY, JSON.stringify(n));
    } catch {
      /* private mode */
    }
  };
  const fs = useMemo(() => faceSpace(pad.face), [pad.face]);
  const eyes = useMemo(() => [eyeGeo(pad.face, 'right'), eyeGeo(pad.face, 'left')], [pad.face]);
  const mouth = useMemo(() => mouthGeo(pad.face), [pad.face]);
  const mirrorOf = (q: Vec): Vec => {
    const [a, b] = fs.to(q);
    return fs.from(-a, b);
  };

  // ── undo / redo of the studio's own actions
  const [hist, setHist] = useState<Step[]>([]);
  const [redo, setRedo] = useState<Step[]>([]);
  const put = (o: RetouchParams, s: Step, sign: 1 | -1): RetouchParams => {
    const cut = <T,>(list: T[] | undefined, add: T[]) => (sign > 0 ? [...(list ?? []), ...add] : (list ?? []).slice(0, Math.max(0, (list?.length ?? 0) - add.length)));
    const n = { ...o };
    if (s.face.length) Object.assign(n, { faceArt: sign > 0 ? o.faceArt || 1 : o.faceArt, faceArtStrokes: cut(o.faceArtStrokes, s.face) });
    if (s.eye.length) Object.assign(n, { eyeArt: sign > 0 ? o.eyeArt || 1 : o.eyeArt, eyeArtStrokes: cut(o.eyeArtStrokes, s.eye) });
    if (s.lip.length) Object.assign(n, { lipArt: sign > 0 ? o.lipArt || 1 : o.lipArt, lipArtStrokes: cut(o.lipArtStrokes, s.lip) });
    return n;
  };
  const apply = (s: Step) => {
    if (!s.face.length && !s.eye.length && !s.lip.length) return;
    setHist((h) => [...h, s]);
    setRedo([]);
    change((o) => put(o, s, 1));
  };
  const anything = !!(p.faceArtStrokes?.length || p.eyeArtStrokes?.length || p.lipArtStrokes?.length);
  const undo = () => {
    const s = hist[hist.length - 1];
    if (s) {
      setHist(hist.slice(0, -1));
      setRedo([...redo, s]);
      change((o) => put(o, s, -1));
    } else if (p.faceArtStrokes?.length) change((o) => ({ ...o, faceArtStrokes: (o.faceArtStrokes ?? []).slice(0, -1) }));
  };
  const redoOne = () => {
    const s = redo[redo.length - 1];
    if (!s) return;
    setRedo(redo.slice(0, -1));
    setHist([...hist, s]);
    change((o) => put(o, s, 1));
  };
  const canUndo = hist.length > 0 || !!p.faceArtStrokes?.length;
  useBack(() => (canUndo ? undo() : onClose()), { can: () => canUndo, run: undo, canRedo: () => redo.length > 0, redo: redoOne });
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

  // ── a stroke (pad px) → what is stored: face space, or the eye / mouth spaces of the liner / lip engine
  const toStep = (pts: Vec[], ws: number[], t: StudioTool, c: string, w: number, o: number, mirror: boolean): Step => {
    const step: Step = { face: [], eye: [], lip: [] };
    const flat = (map: (q: Vec) => [number, number]) => pts.flatMap((q) => map(q).map((v) => Math.round(v * 10000) / 10000));
    const eyeK = EYE_KIND[t], lipK = LIP_KIND[t];
    if (eyeK) {
      const first = pts[0];
      const k = Math.hypot(first.x - eyes[0].I.x, first.y - eyes[0].I.y) + Math.hypot(first.x - eyes[0].O.x, first.y - eyes[0].O.y) <= Math.hypot(first.x - eyes[1].I.x, first.y - eyes[1].I.y) + Math.hypot(first.x - eyes[1].O.x, first.y - eyes[1].O.y) ? 0 : 1;
      const g = eyes[k];
      step.eye.push({ c, w: (w * fs.fw) / g.ew, pts: flat((q) => eyeSpace(g, q)), ws, k: eyeK, side: mirror ? undefined : g.side });
    } else if (lipK) {
      const s: LipStroke = { c, w: (w * fs.fw) / mouth.ew, pts: flat((q) => eyeSpace(mouth, q)), ws, k: lipK };
      step.lip.push(s);
      if (mirror) step.lip.push({ ...s, pts: s.pts.map((v, i) => (i % 2 ? v : Math.round((1 - v) * 10000) / 10000)) });
    } else {
      const k = t as FaceTool;
      step.face.push({ k, c, w, o, pts: flat((q) => fs.to(q)), ws, ...(mirror ? { m: 1 as const } : {}), ...(help.skin ? { s: 1 as const } : {}) });
      // the finger and the remover work on the liner and the lips too, where they pass
      if (k === 'finger' || k === 'remover') {
        const kind = k === 'finger' ? ('smudge' as const) : ('erase' as const);
        const near = (g: typeof mouth, r: number) => pts.some((q) => Math.hypot(q.x - (g.I.x + g.O.x) / 2, q.y - (g.I.y + g.O.y) / 2) < g.ew * r);
        for (const g of eyes)
          if (near(g, 1.1)) step.eye.push({ c: '#000', w: (w * fs.fw) / g.ew / 1.5, pts: flat((q) => eyeSpace(g, q)), ws, k: kind, side: mirror ? undefined : g.side });
        if (near(mouth, 0.9)) step.lip.push({ c: '#000', w: (w * fs.fw) / mouth.ew / 1.5, pts: flat((q) => eyeSpace(mouth, q)), ws, k: kind });
        // with the mirror, the eye strokes are already on both eyes: keep one
        if (mirror && step.eye.length > 1) step.eye.length = 1;
      }
    }
    return step;
  };

  // ── drawing
  const stage = useRef<HTMLDivElement>(null);
  const hand = useRef<{ x: number; y: number; tx: number; ty: number; t: number; f: number } | null>(null);
  const live = useRef<{ pts: Vec[]; ws: number[] } | null>(null);
  const liveCv = useRef<HTMLCanvasElement>(null);
  const lipCv = useRef<HTMLCanvasElement>(null);
  const raf = useRef(0);
  const drawn = useRef(0);
  const waiting = useRef(false);
  const ringEl = useRef<SVGCircleElement>(null);
  const padXY = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * pad.w, y: ((e.clientY - r.top) / r.height) * pad.h };
  };
  const factor = (e: React.PointerEvent, speed: number, prev: number) => {
    const pressured = e.pointerType === 'pen' || (e.pointerType === 'touch' && e.pressure > 0 && e.pressure !== 0.5 && e.pressure !== 1);
    const f = pressured ? 0.35 + e.pressure * 1.1 : Math.max(0.55, Math.min(1.15, 1.15 - speed * 0.25));
    return prev * 0.75 + f * 0.25;
  };
  const radius = (t = tool) => {
    const w = sizes[t] ?? TOOL_SIZE[t];
    const eyeK = EYE_KIND[t], lipK = LIP_KIND[t];
    return Math.max(0.6, ((w * fs.fw) / 2) * (eyeK ? ART_WIDTH[eyeK] : lipK ? ART_WIDTH[lipK] : 1));
  };
  /** the live stroke: the same colour, softness and opacity the photo will get, drawn piece by piece */
  // ── the live preview of the face tools: the render's own product engine (light, relief, coverage) run on a smaller
  // copy of her face while the finger moves, only over the stroke's box — so what you see while painting is what you
  // get, not a flat line that turns into makeup when the finger lifts
  const low = useRef<{ pic: HTMLCanvasElement; base: HTMLCanvasElement; work: HTMLCanvasElement; face: Face; k: number; memo: FaceArtMemo; cr: { x: number; y: number; w: number; h: number }; hint: SkinHint | null } | null>(null);
  const cost = useRef(0), lastT = useRef(0);
  /** the live preview works on the part of the photo on screen,
   *  at the same pixel budget as before: zoomed in, the stroke shows at (almost) full quality (Rafa 25 Dec, brows) */
  const crop = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const cropNow = () => {
    const v = svgEl.current, box = v?.closest('.mk-studio-stage')?.getBoundingClientRect();
    // only what is on screen (+ a margin for strokes that leave it): the skin test takes her skin tone from outside
    let x0 = 0, y0 = 0, x1 = pad.w, y1 = pad.h;
    if (v && box) {
      const sv = v.getBoundingClientRect();
      const tx = (x: number) => ((x - sv.left) / sv.width) * pad.w, ty = (y: number) => ((y - sv.top) / sv.height) * pad.h;
      x0 = tx(Math.max(box.left, sv.left)); y0 = ty(Math.max(box.top, sv.top));
      x1 = tx(Math.min(box.right, sv.right)); y1 = ty(Math.min(box.bottom, sv.bottom));
      const m = 0.12 * Math.max(x1 - x0, y1 - y0);
      x0 -= m; y0 -= m; x1 += m; y1 += m;
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(pad.w, Math.ceil(x1)); y1 = Math.min(pad.h, Math.ceil(y1));
    return { x: x0, y: y0, w: Math.max(2, x1 - x0), h: Math.max(2, y1 - y0) };
  };
  const lowOf = (pic: HTMLCanvasElement) => {
    const L = low.current;
    const cr = crop.current ?? { x: 0, y: 0, w: pad.w, h: pad.h };
    const same = !!L && L.cr.x === cr.x && L.cr.y === cr.y && L.cr.w === cr.w && L.cr.h === cr.h;
    if (L && same && L.pic === pic && L.base.width) return L;
    // a new picture after a stroke: same photo, only its pixels change — the maps, masks and face light stay
    // (another crop: everything is worked out again)
    const memo: FaceArtMemo = L && same ? { ...L.memo, d: undefined } : {};
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const side = coarse ? 540 : 800; // S22 at 800: 9 ms / ~47 renders a second vs 3–5 ms / 80+ at 540: fluidity first
    const k = Math.min(1, Math.sqrt((side * side * (pad.h / pad.w)) / (cr.w * cr.h)));
    const w = Math.max(2, Math.round(cr.w * k)), h = Math.max(2, Math.round(cr.h * k));
    const base = L?.base ?? document.createElement('canvas'), work = L?.work ?? document.createElement('canvas');
    base.width = work.width = w;
    base.height = work.height = h;
    const bx = base.getContext('2d')!;
    bx.imageSmoothingQuality = 'high';
    bx.drawImage(pic, cr.x, cr.y, cr.w, cr.h, 0, 0, w, h);
    const f = pad.face, pts = new Float32Array(f.points.length);
    for (let i = 0; i < pts.length; i++) pts[i] = (f.points[i] - (i % 2 ? cr.y : cr.x)) * k;
    const face: Face = { points: pts, width: w, height: h, box: { x: (f.box.x - cr.x) * k, y: (f.box.y - cr.y) * k, w: f.box.w * k, h: f.box.h * k } };
    // the hair map: the crop's part of what the pad shows
    const hr = pad.hint?.rect ?? { x: 0, y: 0, w: 1, h: 1 };
    const hint: SkinHint | null = pad.hint ? { ...pad.hint, rect: { x: hr.x + (hr.w * cr.x) / pad.w, y: hr.y + (hr.h * cr.y) / pad.h, w: (hr.w * cr.w) / pad.w, h: (hr.h * cr.h) / pad.h } } : null;
    (window as unknown as { __orionFsCrop?: unknown }).__orionFsCrop = { k, cr, w, h }; // perf probe
    return (low.current = { pic, base, work, face, k, memo, cr, hint });
  };
  // the maps made before the first touch, while nothing happens (≈0.4 s on a Galaxy S22, it was the first frame)
  const warmLive = () => {
    const pic = pad.pic;
    if (!pic?.width || hand.current) return;
    crop.current = cropNow();
    const L = lowOf(pic);
    if (L.memo.ll) return;
    const hl = handLight();
    const skin = hl?.skin ?? [0, 2, 4].map((i) => parseInt(pad.skinHex.slice(1 + i, 3 + i), 16) / 255);
    const wx = L.work.getContext('2d', { willReadFrequently: true })!;
    wx.drawImage(L.base, 0, 0);
    // one invisible stroke over the whole face works out every map and the face model's light, once
    const pts: number[] = [];
    for (let b = -0.3; b <= 1.0001; b += 0.1) pts.push(0, b);
    drawFaceArt(wx, L.face, { faceArt: 1, faceArtStrokes: [{ k: 'sponge', c: pad.skinHex, w: 1.4, o: 0.001, pts, s: help.skin ? 1 : undefined }] } as MakeupParams, hl?.light ?? [1, 1, 1], skin, L.hint, L.memo);
  };
  const warmT = useRef(0);
  /** after a zoom / pan settles: the live preview's crop follows what is on screen, its maps made while nothing happens */
  const warmSoon = (ms = 400) => {
    clearTimeout(warmT.current);
    warmT.current = window.setTimeout(warmLive, ms);
  };
  useEffect(() => {
    if (!low.current?.memo.ll) warmSoon(350);
    return () => clearTimeout(warmT.current);
  }, [pad.pic]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    const L = low.current;
    if (L) L.base.width = L.work.width = 0;
  }, []);
  const realLive = (c: HTMLCanvasElement, s: { pts: Vec[]; ws: number[] }, force = false) => {
    const t0 = performance.now();
    // the finger first: a frame that took 30 ms waits ~25 ms before the next one (never a queue of renders)
    if (!force && t0 - lastT.current < cost.current * 0.8) {
      schedule();
      return;
    }
    const L = lowOf(pad.pic!);
    const st = toStep(s.pts, s.ws, tool, colour, size, load, help.mirror);
    const wx = L.work.getContext('2d', { willReadFrequently: true })!;
    wx.drawImage(L.base, 0, 0);
    const hl = handLight();
    const skin = hl?.skin ?? [0, 2, 4].map((i) => parseInt(pad.skinHex.slice(1 + i, 3 + i), 16) / 255);
    drawFaceArt(wx, L.face, { faceArt: 1, faceArtStrokes: st.face } as MakeupParams, hl?.light ?? [1, 1, 1], skin, L.hint, L.memo);
    // the stroke's box (its soft edge and blur too), mirrored side included
    const r = radius() * Math.max(1, ...s.ws) * 2.7 + 4;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (q: Vec) => {
      x0 = Math.min(x0, q.x - r);
      y0 = Math.min(y0, q.y - r);
      x1 = Math.max(x1, q.x + r);
      y1 = Math.max(y1, q.y + r);
    };
    for (const q of s.pts) {
      grow(q);
      if (help.mirror) grow(mirrorOf(q));
    }
    x0 = Math.max(0, Math.floor(x0));
    y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(pad.w, Math.ceil(x1));
    y1 = Math.min(pad.h, Math.ceil(y1));
    if (c.width !== pad.w) (c.width = pad.w), (c.height = pad.h);
    const x = c.getContext('2d')!;
    x.clearRect(0, 0, c.width, c.height);
    c.style.opacity = '1';
    c.style.filter = 'none';
    c.style.mixBlendMode = 'normal';
    x0 = Math.max(x0, L.cr.x); y0 = Math.max(y0, L.cr.y);
    x1 = Math.min(x1, L.cr.x + L.cr.w); y1 = Math.min(y1, L.cr.y + L.cr.h);
    if (x1 > x0 && y1 > y0) {
      x.imageSmoothingQuality = 'high';
      x.drawImage(L.work, (x0 - L.cr.x) * L.k, (y0 - L.cr.y) * L.k, (x1 - x0) * L.k, (y1 - y0) * L.k, x0, y0, x1 - x0, y1 - y0);
    }
    drawn.current = 0;
    lastT.current = performance.now();
    cost.current = lastT.current - t0;
    // perf probe (scripts / CDP): the last frames' cost in ms
    const w = window as unknown as { __orionFsLive?: number[] };
    (w.__orionFsLive ??= []).push(Math.round(cost.current));
    if (w.__orionFsLive.length > 400) w.__orionFsLive.splice(0, 200);
  };
  // lips: while drawing, the same lipstick engine as on lifting (relief, shine, finish), not flat paint — what she sees
  // while painting is what stays (Rafa 26 Dec, the editor's rule)
  const lipLive = (c: HTMLCanvasElement, s: { pts: Vec[]; ws: number[] }) => {
    const t0 = performance.now();
    const hl = handLight();
    if (c.width !== pad.w) (c.width = pad.w), (c.height = pad.h);
    const x = c.getContext('2d', { willReadFrequently: true })!;
    c.style.opacity = '1';
    c.style.filter = 'none';
    c.style.mixBlendMode = 'normal';
    const st = toStep(s.pts, s.ws, tool, colour, size, load, help.mirror);
    // the GPU first (WebGL2, the same lipstick maths as the native lift): ~1 ms a frame instead of ~85 ms in JS
    const g = lipCv.current, l = hl && st.lip.length ? handLipLayer(pad.face, st.lip, hl.light) : null;
    if (g && l && lipLiveGL(g, pad.pic!, pad.w, pad.h, l, 1)) {
      g.style.display = '';
      c.style.opacity = '0';
      return probe(t0);
    }
    const b = pad.face.box, m = b.w * 0.15;
    const bx = Math.max(0, Math.floor(b.x - m)), by = Math.max(0, Math.floor(b.y + b.h * 0.45)), bw = Math.min(pad.w - bx, Math.ceil(b.w + 2 * m)), bh = Math.min(pad.h - by, Math.ceil(b.h * 0.7));
    x.clearRect(0, 0, c.width, c.height);
    x.drawImage(pad.pic!, bx, by, bw, bh, bx, by, bw, bh);
    if (hl) drawNewHandArt(x, pad.face, { lipArt: 1 } as MakeupParams, [], st.lip, hl.light);
    probe(t0);
  };
  const probe = (t0: number) => {
    drawn.current = 0;
    lastT.current = performance.now();
    cost.current = lastT.current - t0;
    const w = window as unknown as { __orionFsLive?: number[] };
    (w.__orionFsLive ??= []).push(Math.round(cost.current));
    if (w.__orionFsLive.length > 400) w.__orionFsLive.splice(0, 200);
  };
  const realOk = () => isFace(tool) && tool !== 'finger' && tool !== 'remover' && !!pad.pic?.width;
  const paintLive = (force?: unknown) => {
    raf.current = 0;
    const c = liveCv.current, s = live.current;
    if (!c) return;
    if (s && realOk()) return realLive(c, s, force === true);
    if (s && LIP_KIND[tool] && pad.pic?.width) return lipLive(c, s);
    if (c.width !== pad.w) (c.width = pad.w), (c.height = pad.h);
    const x = c.getContext('2d')!;
    if (lipCv.current) lipCv.current.style.display = 'none';
    if (!s) {
      x.clearRect(0, 0, c.width, c.height);
      drawn.current = 0;
      return;
    }
    const r0 = radius();
    if (drawn.current === 0) {
      x.clearRect(0, 0, c.width, c.height);
      const k = c.clientWidth ? c.clientWidth / c.width : 1;
      const eyeK = EYE_KIND[tool] ?? LIP_KIND[tool];
      const look = isFace(tool) ? FACE_TOOL_LOOK[tool] : null;
      const op = tool === 'finger' ? 0.35 : tool === 'remover' ? 0.4 : look ? look.a * load * Math.max(0, Math.min(1, p.faceArt ?? 1)) : ART_ALPHA[eyeK!];
      c.style.opacity = String(Math.min(1, tool === 'sponge' || tool === 'blush' ? Math.max(0.45, op * 1.4) : op));
      c.style.filter = `blur(${(look ? r0 * look.blur : Math.max(0.3, ART_BLUR[eyeK!] * (EYE_KIND[tool] ? eyes[0].ew : mouth.ew))) * k}px)`;
      c.style.mixBlendMode = BLEND[tool] ?? 'normal';
    }
    x.fillStyle = tool === 'finger' ? '#ffffff' : tool === 'remover' ? '#e8e8e8' : pad.colour(colour.split(',')[0]);
    const seg = (a: Vec | null, ra: number, b: Vec, rb: number) => {
      x.beginPath();
      x.arc(b.x, b.y, rb, 0, Math.PI * 2);
      x.fill();
      if (!a) return;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, nx = -dy / d, ny = dx / d;
      x.beginPath();
      x.moveTo(a.x + nx * ra, a.y + ny * ra);
      x.lineTo(b.x + nx * rb, b.y + ny * rb);
      x.lineTo(b.x - nx * rb, b.y - ny * rb);
      x.lineTo(a.x - nx * ra, a.y - ny * ra);
      x.fill();
    };
    const mir = help.mirror && !LIP_KIND[tool] ? (EYE_KIND[tool] ? 'eye' : 'face') : null;
    for (let i = Math.max(0, drawn.current); i < s.pts.length; i++) {
      const a = i ? s.pts[i - 1] : null, b = s.pts[i];
      const ra = r0 * (i ? s.ws[i - 1] : 1), rb = r0 * s.ws[i];
      seg(a, ra, b, rb);
      if (mir) seg(a && mirrorOf(a), ra, mirrorOf(b), rb);
    }
    drawn.current = s.pts.length;
  };
  const schedule = () => {
    if (!raf.current) raf.current = requestAnimationFrame(paintLive);
  };
  const addPoint = (x: number, y: number, f: number) => {
    const s = live.current;
    if (!s) return;
    const last = s.pts[s.pts.length - 1];
    if (Math.hypot(x - last.x, y - last.y) < Math.max(0.6, radius() * 0.12)) return;
    s.pts.push({ x, y });
    s.ws.push(Math.round(f * 100) / 100);
    schedule();
  };
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || picker) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setGuideOn(false);
    stage.current?.setAttribute('data-painting', ''); // the zone guides step aside while painting
    const q = padXY(e);
    hand.current = { x: q.x, y: q.y, tx: q.x, ty: q.y, t: e.timeStamp, f: 1 };
    lastAt.current = q;
    live.current = { pts: [q], ws: [1] };
    drawn.current = 0;
    schedule();
  };
  const lastAt = useRef<{ x: number; y: number } | null>(null);
  const move = (e: React.PointerEvent) => {
    const q = padXY(e);
    const r = ringEl.current;
    if (r) {
      r.setAttribute('cx', String(q.x));
      r.setAttribute('cy', String(q.y));
      r.style.display = '';
    }
    const h = hand.current;
    if (!h) return;
    lastAt.current = q; // the size ring shows where the brush was last used
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
    const list = evs.length ? evs.map((ev) => ({ ...padXY(ev), t: ev.timeStamp })) : [{ ...q, t: e.timeStamp }];
    for (const pt of list) {
      const dt = Math.max(1, pt.t - h.t);
      h.tx = pt.x;
      h.ty = pt.y;
      const k = 1 - steady;
      const nx = h.x + (pt.x - h.x) * k, ny = h.y + (pt.y - h.y) * k;
      h.f = factor(e, (Math.hypot(nx - h.x, ny - h.y) / dt) * (1000 / pad.w), h.f);
      h.x = nx;
      h.y = ny;
      h.t = pt.t;
      addPoint(nx, ny, h.f);
    }
  };
  const helpTold = useRef(false);
  const upAt = useRef(0);
  const up = () => {
    stage.current?.removeAttribute('data-painting');
    const h = hand.current;
    if (!h) return;
    for (let i = 1; i <= 4 && steady > 0.05; i++) addPoint(h.x + ((h.tx - h.x) * i) / 4, h.y + ((h.ty - h.y) * i) / 4, h.f);
    hand.current = null;
    const s = live.current;
    if (!s) return;
    upAt.current = performance.now();
    if (realOk()) paintLive(true); // the stroke's last points shown at once, not after the render
    apply(toStep(s.pts, s.ws, tool, colour, size, load, help.mirror));
    if (!helpSeen && !helpTold.current) ((helpTold.current = true), setToast({ text: 'Mira «Ayudas»: espejo, solo en la piel, lupa…', d: [] }));
    waiting.current = true; // the live line stays until the photo shows it
  };
  useEffect(() => {
    if (!waiting.current || hand.current) return;
    waiting.current = false;
    live.current = null;
    // CDP probe: lift → final render on screen (ms)
    if (upAt.current) {
      const w = window as unknown as { __orionFsUp?: number[] };
      (w.__orionFsUp ??= []).push(Math.round(performance.now() - upAt.current));
      upAt.current = 0;
    }
    paintLive();
  }, [pad.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── tutorial: a look's recipe as steps, coached on her face
  const [picker, setPicker] = useState(!!startTutorial);
  const [cat, setCat] = useState<LookCategory | 'all'>('all');
  const [tut, setTut] = useState<{ title: string; steps: TutorialStep[]; i: number } | null>(null);
  const step = tut && tut.i < tut.steps.length ? tut.steps[tut.i] : null;
  /** «✓ Base aplicada» after «Hazlo por mí» (with a flash on the zones), and the coach's folded hints */
  const [toast, setToast] = useState<{ text: string; d: string[] } | null>(null);
  const [more, setMore] = useState(false);
  /** phones: which of the tool's panels is open under the photo (sliders, colour, helpers); one at a time */
  const [sheet, setSheet] = useState<'set' | 'colour' | 'help' | null>(null);
  /** the brush's size drawn on her face while its slider moves */
  // a tap anywhere outside the open panel (and its tabs) closes it
  useEffect(() => {
    if (!sheet) return;
    const close = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.('.fs-sec[data-open], .fs-tabs, .zoom-btns')) return;
      setSheet(null);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [sheet]);
  /** «Ayudas» glows until it's opened once (people didn't know it was there) */
  const [helpSeen, setHelpSeen] = useState(() => !!localStorage.getItem('orion.faceStudio.helpSeen'));
  const [sizing, setSizing] = useState(0);
  /** held: the photo without makeup */
  const [before, setBefore] = useState(false);
  // the zone guide: shown when an area / tool is picked, gone after the demo's 3 passes or the first stroke, and a button
  // brings it back / hides it (Rafa 26 Dec: to see what was painted)
  const [guideOn, setGuideOn] = useState(true);
  const guideT = useRef(0);
  useEffect(() => {
    if (!sizing) return;
    const t = setTimeout(() => setSizing(0), 900);
    return () => clearTimeout(t);
  }, [sizing]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1800);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => setMore(false), [tut?.i, tut?.title]);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  /** the last tool used in each category (opening it again picks that one) */
  const lastIn = useRef<Record<string, StudioTool>>({});
  const pickTool = (t: StudioTool) => {
    const g = STUDIO_GROUPS.find(([, l]) => l.some((x) => x[0] === t));
    if (g) lastIn.current[g[0]] = t;
    setToolState(t);
  };
  useEffect(() => {
    if (!step) return;
    setToolState(step.tool);
    if (step.tool !== 'finger' && step.tool !== 'remover') setColours((c) => ({ ...c, [step.tool]: step.colour || browHex }));
    setSizes((s) => ({ ...s, [step.tool]: TOOL_SIZE[step.tool] }));
  }, [tut?.i, tut?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  const startLook = (id: string) => {
    const l = MAKEUP_LOOKS.find((x) => x.id === id);
    if (!l) return;
    setTut({ title: l.label, steps: lookSteps(l.p, pad.skinHex), i: 0 });
    setPicker(false);
  };
  /** «Hazlo por mí»: the step painted along its zones (brows: the natural brow style) */
  const doStep = () => {
    if (!step || !tut) return;
    // say it, flash the zones it painted and go on to the next step (the base is skin-coloured: hard to see)
    setToast({ text: `✓ Hecho: ${step.title}`, d: zonePathsD });
    setTut({ ...tut, i: tut.i + 1 });
    if (step.tool === 'browPencil' || step.tool === 'browPomade') {
      change((o) => ({ ...o, browMakeup: Math.max(o.browMakeup ?? 0, 0.7), browStyle: step.brow ?? o.browStyle ?? 'natural', browColor: step.brow ? step.colour : o.browColor ?? step.colour, browTone: step.brow ? step.browTone : o.browTone }));
      return;
    }
    const part = step.art && ART_STYLES[step.art[0]]?.[step.art[1]];
    if (part) {
      // the look's own art strokes on her face (the same ones the look draws)
      apply({ face: artPartStrokes(pad.face, part), eye: [], lip: [] });
      return;
    }
    const all: Step = { face: [], eye: [], lip: [] };
    for (const z of step.zones)
      for (const path of zonePaths(pad.face, z)) {
        // fill the gaps so the stroke is smooth
        const pts: Vec[] = [];
        path.forEach((q, i) => {
          if (i) {
            const a = path[i - 1], n = Math.max(1, Math.ceil(Math.hypot(q.x - a.x, q.y - a.y) / Math.max(2, radius(step.tool) * 0.4)));
            for (let k = 1; k <= n; k++) pts.push({ x: a.x + ((q.x - a.x) * k) / n, y: a.y + ((q.y - a.y) * k) / n });
          } else pts.push(q);
        });
        const s = toStep(pts, pts.map(() => 1), step.tool, step.tool === 'finger' ? '#000' : step.colour, TOOL_SIZE[step.tool], step.o ?? 0.7, false);
        all.face.push(...s.face);
        all.eye.push(...s.eye);
        all.lip.push(...s.lip);
      }
    apply(all);
  };

  const compact = useCompact();
  // the photo's zoom: guide lines keep the same width on screen at any zoom
  const [zk, setZk] = useState(1);
  const svgEl = useRef<SVGSVGElement>(null);
  const measureZoom = () => (warmSoon(), requestAnimationFrame(() => { const v = svgEl.current, b = v?.closest('.mk-studio-stage')?.getBoundingClientRect(); if (!v || !b?.width) return; const fit = Math.min(b.width, (b.height * pad.w) / pad.h); setZk(v.getBoundingClientRect().width / fit); }));
  useEffect(() => { measureZoom(); }, [pad.w]); // eslint-disable-line react-hooks/exhaustive-deps
  /** where the size ring shows: the last place painted if it is on screen now, else the middle of what is on screen */
  const ringAt = () => {
    const v = svgEl.current;
    const box = v?.closest('.mk-studio-stage')?.getBoundingClientRect();
    if (!v || !box) return lastAt.current ?? { x: pad.w / 2, y: pad.h / 2 };
    const sv = v.getBoundingClientRect();
    const toPad = (x: number, y: number) => ({ x: ((x - sv.left) / sv.width) * pad.w, y: ((y - sv.top) / sv.height) * pad.h });
    // what is visible of the photo, in pad px
    const a = toPad(Math.max(box.left, sv.left), Math.max(box.top, sv.top));
    const b = toPad(Math.min(box.right, sv.right), Math.min(box.bottom, sv.bottom));
    const q = lastAt.current;
    if (q && q.x >= a.x && q.x <= b.x && q.y >= a.y && q.y <= b.y) return q;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  // ── guides on her face: the zones of the tool (or of the tutorial's step), in pad px
  // phones: no lines on the areas screen, only once an area is open (Rafa 25 Dec)
  const zones: Zone[] = step ? step.zones : help.zones && (!compact || openGroup) ? TOOL_ZONES[tool] : [];
  // only the outline of what is being made up: blueprint parts = [face, right eye, left eye, lips, brow, brow, nose ×2, centre ×2]
  const groupOf = STUDIO_GROUPS.find(([, l]) => l.some((t) => t[0] === (step ? step.tool : tool)))?.[0];
  const BP_PARTS: Record<string, number[]> = { Base: [0, 6, 7, 8, 9], Ojos: [1, 2], Cejas: [4, 5], Labios: [3], Arte: [0], Mezclar: [0] };
  const zonePathsD = useMemo(
    () => zones.flatMap((z) => zonePaths(pad.face, z)).map((path) => path.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join('')),
    [zones.join(), pad.face], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const zoneW = Math.max(3, size * fs.fw);
  const dOf = (path: { x: number; y: number }[], close = false) => path.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join('') + (close ? 'Z' : '');
  // a closed outline through the midpoints, rounded at each landmark (no corners)
  const smoothD = (q: Vec[]) => {
    const m = (a: Vec, b: Vec) => `${((a.x + b.x) / 2).toFixed(1)},${((a.y + b.y) / 2).toFixed(1)}`;
    return `M${m(q[q.length - 1], q[0])}` + q.map((p, i) => `Q${p.x.toFixed(1)},${p.y.toFixed(1)} ${m(p, q[(i + 1) % q.length])}`).join('') + 'Z';
  };
  // the guides: fixed areas (the whole lid, the brows, the lips, the face) or lines of a fixed width, never the brush's size
  // (Rafa 26 Dec); shadow's lid + crease are one area
  const guide = useMemo(() => {
    const zs = zones.filter((z) => !(z === 'crease' && zones.includes('lid')));
    const areas: { d: string; soft?: 'x' | 'r' }[] = [], lines: { d: string; w: number }[] = [];
    const boxes: Vec[][] = [];
    for (const z of zs) {
      const a = zoneAreas(pad.face, z);
      // no clear end (the lid's sides, the cheeks, under the eyes): it fades out instead of a closed edge (Rafa 26 Dec)
      const soft = z === 'lid' || z === 'crease' ? 'x' : z === 'cheeks' || z === 'under' ? 'r' : undefined;
      if (a) (soft ? a.forEach((q) => areas.push({ d: smoothD(q), soft })) : areas.push({ d: a.map(smoothD).join('') }), boxes.push(...(z === 'base' ? a.slice(0, 1) : a)));
      else {
        const w = Math.max(2, (ZONE_LINE_W[z] ?? 0.04) * fs.fw);
        for (const q of zonePaths(pad.face, z)) (lines.push({ d: dOf(q), w }), boxes.push(q));
      }
    }
    // what the demo «paints» first: the middle of the lid / brows / lips, swept with a brush as tall as the area
    const reveal = zs.flatMap((z) => (z === 'lid' || z === 'crease' ? [lidMiddle(pad.face, 'right'), lidMiddle(pad.face, 'left')] : z === 'brows' || z === 'lips' ? zonePaths(pad.face, z) : [])).map((q) => dOf(q));
    return { areas, lines, boxes, reveal, lineW: Math.max(0, ...lines.map((l) => l.w)) };
  }, [zones.join(), pad.face]); // eslint-disable-line react-hooks/exhaustive-deps
  // phones: one side of the face for eyes / brows (the zoom goes there, the demo runs there)
  const sidePaths = useMemo(() => {
    // the lid: the demo goes along the middle of its area
    // Base: one tour of the face (forehead, a cheek, the nose, the chin, the other cheek), not the forehead alone (Rafa 26 Dec)
    if (zones.includes('base')) {
      const b = zonePaths(pad.face, 'base');
      return [[...b[0], ...b[3], ...b[1], ...b[2], ...[...b[5]].reverse()]];
    }
    const all = (zones.includes('lid') ? [lidMiddle(pad.face, 'right'), lidMiddle(pad.face, 'left')] : zones.flatMap((z) => zonePaths(pad.face, z))).filter((q) => q.length > 1);
    const cx = pad.face.box.x + pad.face.box.w / 2;
    const oneSide = groupOf === 'Ojos' || groupOf === 'Cejas';
    const mean = (q: Vec[]) => q.reduce((a, p) => a + p.x, 0) / q.length;
    const own = oneSide ? all.filter((q) => mean(q) > cx) : all;
    return own.length ? own : all;
  }, [zones.join(), pad.face, groupOf]); // eslint-disable-line react-hooks/exhaustive-deps
  /** auto-zoom (phones): picking an area / tool brings its part of the face to the front, smoothly */
  const focusBox = useMemo(() => {
    if (!compact) return undefined;
    if (!openGroup && !step) return null;
    const g = step ? groupOf : openGroup;
    if (g === 'Base' || g === 'Arte' || g === 'Mezclar' || !sidePaths.length) {
      const b = pad.face.box;
      return { x: b.x + b.w * 0.12, y: b.y + b.h * 0.05, w: b.w * 0.76, h: b.h * 0.8 }; // the face fills the stage
    }
    const cx = pad.face.box.x + pad.face.box.w / 2;
    const mean = (q: Vec[]) => q.reduce((a, p) => a + p.x, 0) / q.length;
    const own = g === 'Ojos' || g === 'Cejas' ? guide.boxes.filter((q) => mean(q) > cx) : guide.boxes;
    const pts = (own.length ? own : sidePaths).flat();
    const x0 = Math.min(...pts.map((q) => q.x)), x1 = Math.max(...pts.map((q) => q.x));
    const y0 = Math.min(...pts.map((q) => q.y)), y1 = Math.max(...pts.map((q) => q.y));
    const m = Math.max(x1 - x0, y1 - y0) * 0.1 + guide.lineW * 0.5; // one eye / brow / the mouth fills the stage
    return { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
  }, [compact, openGroup, step, groupOf, sidePaths, guide]); // eslint-disable-line react-hooks/exhaustive-deps
  const guideKey = `${zones.join()}|${step ? step.title : ''}`;
  // the demo at a calm, real hand's pace (~0.55 face widths a second; Rafa 26 Dec: the base flew round the face)
  const demo = useMemo(() => {
    const p = sidePaths[0] ?? [];
    let L = 0;
    for (let i = 1; i < p.length; i++) L += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
    const dur = Math.round(Math.min(5200, Math.max(1600, (L / fs.fw / 0.55) * 1000)));
    return { dur, n: dur > 3000 ? 2 : 3 };
  }, [sidePaths, fs.fw]);
  const showGuide = (on: boolean) => {
    clearTimeout(guideT.current);
    setGuideOn(on);
    if (on) guideT.current = window.setTimeout(() => setGuideOn(false), (compact ? 550 : 150) + demo.n * demo.dur + 400);
  };
  useEffect(() => (zones.length ? showGuide(true) : clearTimeout(guideT.current), () => clearTimeout(guideT.current)), [guideKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [autoZoom, setAutoZoom] = useState(false);
  useEffect(() => {
    if (focusBox === undefined) return;
    setAutoZoom(true);
    const t = setTimeout(() => setAutoZoom(false), 600);
    return () => clearTimeout(t);
  }, [focusBox && Math.round(focusBox.x + focusBox.y * 7 + focusBox.w * 13), focusBox === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // the blueprint: a fine wireframe of her face, each zone as a soft band the brush's width, nodes and a small label
  const blueprint = useMemo(() => {
    const b = faceBlueprint(pad.face);
    return [...b.closed.map((q) => dOf(q, true)), ...b.open.map((q) => dOf(q))];
  }, [pad.face]); // eslint-disable-line react-hooks/exhaustive-deps
  const zoneMarks = useMemo(
    () =>
      zones.map((z) => {
        const paths = zonePaths(pad.face, z).filter((q) => q.length);
        const ends = paths.flatMap((q) => [q[0], q[q.length - 1]]);
        // the label beside the highest piece of the zone
        const top = paths.flat().reduce((a, q) => (q.y < a.y ? q : a), { x: pad.w / 2, y: Infinity });
        return { z, ends, at: top };
      }),
    [zones.join(), pad.face], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const labelPx = Math.max(9, fs.fw * 0.032);
  const info = TOOL_INFO.get(tool)!;
  const [knob, setKnob] = useState<'size' | 'load' | 'steady'>('size');
  const big = (n: React.ReactNode) => cloneElement(n as ReactElement<{ size?: number }>, { size: 22 });
  const fullName = (t: StudioTool) => TOOL_INFO.get(t)?.[2] ?? t;

  return createPortal(
    <div className={`mk-studio fs-studio ${compact ? 'fs-v2' : ''}`} data-testid="face-studio">
      <header className="mk-studio-top">
        <button className="mk-studio-close" onClick={onClose} title="Cerrar (se guarda)">
          <X size={18} />
        </button>
        <b>Maquillar a mano</b>
        <span className="mk-studio-grow" />
        <span className="fs-top-group">
        </span>
        <span className="fs-top-group">
        <button onClick={() => change((o) => ({ ...o, faceArtStrokes: [], eyeArtStrokes: [], lipArtStrokes: [] }))} disabled={!anything} title="Quitar todo lo pintado a mano">
          <Trash2 size={17} />
        </button>
        </span>
        <button className={`fs-tut-btn ${picker || tut ? 'active' : ''}`} onClick={() => (tut ? setTut(null) : setPicker(!picker))} title="Tutorial paso a paso: Leo te guía sobre su cara">
          <GraduationCap size={17} /> <span>Tutorial</span>
        </button>
        <button className="cta sm" onClick={onClose} title="Listo: se queda en la foto">
          <Check size={17} /> <span className="cta-word">Listo</span>
        </button>
      </header>
      <div className="mk-studio-stage" data-autozoom={autoZoom ? '' : undefined}>
        <ZoomStage
          anchor={typeof matchMedia === 'function' && matchMedia('(max-width: 820px)').matches ? 'bottom' : undefined}
          w={pad.w}
          h={pad.h}
          onZoom={measureZoom}
          focus={focusBox}
          onPinchStart={() => {
            // the first finger of a pinch began a stroke: drop it
            if (!hand.current) return;
            hand.current = null;
            live.current = null;
            paintLive();
          }}
        >
          <div
            ref={stage}
            className="mk-studio-pad"
            style={{ width: '100%', height: '100%' }}
            data-loupe={help.loupe ? '' : 'off'}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onPointerLeave={() => ringEl.current && (ringEl.current.style.display = 'none')}
          >
            {pad.pic ? <PadCanvas pic={pad.pic} /> : pad.url && <img src={pad.url} alt="" draggable={false} />}
            <canvas ref={liveCv} className="overlay-fill" />
            <canvas ref={lipCv} className="fs-lipgl" style={{ display: 'none' }} />
            <svg ref={svgEl} viewBox={`0 0 ${pad.w} ${pad.h}`} className="overlay-fill">
              {zones.length > 0 && guideOn && (
                // where to paint: a soft filled band the brush's width with a fine edge (Rafa 25 Dec: no path lines, no words)
                <g className="fs-zfill" key={zones.join()} clipPath={pad.inside ? 'url(#fs-bp-clip)' : undefined}>
                  {pad.inside && (
                    <clipPath id="fs-bp-clip">
                      <rect x={pad.inside.x} y={pad.inside.y} width={pad.inside.w} height={pad.inside.h} />
                    </clipPath>
                  )}
                  <linearGradient id="fs-soft-xg" x1={0} x2={1} y1={0} y2={0}>
                    <stop offset={0} stopColor="#fff" stopOpacity={0} />
                    <stop offset={0.22} stopColor="#fff" stopOpacity={1} />
                    <stop offset={0.78} stopColor="#fff" stopOpacity={1} />
                    <stop offset={1} stopColor="#fff" stopOpacity={0} />
                  </linearGradient>
                  <radialGradient id="fs-soft-rg">
                    <stop offset={0.45} stopColor="#fff" stopOpacity={1} />
                    <stop offset={1} stopColor="#fff" stopOpacity={0} />
                  </radialGradient>
                  <mask id="fs-soft-x" maskContentUnits="objectBoundingBox"><rect width={1} height={1} fill="url(#fs-soft-xg)" /></mask>
                  <mask id="fs-soft-r" maskContentUnits="objectBoundingBox"><rect width={1} height={1} fill="url(#fs-soft-rg)" /></mask>
                  {guide.reveal.length > 0 && (
                    <mask id="fs-paint" maskUnits="userSpaceOnUse" x={0} y={0} width={pad.w} height={pad.h}>
                      {guide.reveal.map((d, i) => (
                        <path key={i} d={d} pathLength={1} className="fs-paint-reveal" style={{ strokeWidth: fs.fw * 0.3, animationDelay: `${compact ? 550 : 150}ms`, animationDuration: `${demo.dur}ms` }} />
                      ))}
                    </mask>
                  )}
                  <g mask={guide.reveal.length ? 'url(#fs-paint)' : undefined}>
                    {guide.areas.map((a, i) => <path key={`a${i}`} d={a.d} fillRule="evenodd" className="fs-zarea" mask={a.soft ? `url(#fs-soft-${a.soft})` : undefined} style={{ strokeWidth: 1.6 / zk }} />)}
                  </g>
                  {guide.lines.length > 0 && (
                    <>
                      <mask id="fs-zmask" maskUnits="userSpaceOnUse" x={0} y={0} width={pad.w} height={pad.h}>
                        <rect x={0} y={0} width={pad.w} height={pad.h} fill="#fff" />
                        {guide.lines.map((l, i) => <path key={i} d={l.d} className="fs-zband" style={{ stroke: '#000', strokeWidth: l.w }} />)}
                      </mask>
                      <g mask="url(#fs-zmask)">
                        {guide.lines.map((l, i) => <path key={`u${i}`} d={l.d} className="fs-zband" style={{ stroke: 'rgba(0,0,0,.35)', strokeWidth: l.w + 4.6 / zk }} />)}
                        {guide.lines.map((l, i) => <path key={`e${i}`} d={l.d} className="fs-zband" style={{ stroke: '#fff', strokeWidth: l.w + 2.4 / zk }} />)}
                      </g>
                      {guide.lines.map((l, i) => <path key={`f${i}`} d={l.d} className="fs-zband fs-zband-fill" style={{ strokeWidth: l.w }} />)}
                    </>
                  )}
                </g>
              )}
              {toast?.d.map((d, i) => <path key={`f${i}`} d={d} className="fs-zone-flash" style={{ strokeWidth: zoneW * 1.4 }} />)}
              {(sizing > 0 || sheet === 'set') && <circle cx={ringAt().x} cy={ringAt().y} r={radius()} className="fs-size-ring" style={{ fillOpacity: isFace(tool) ? 0.08 + load * 0.62 : 0.2 }} />}
              <circle ref={ringEl} cx={-99} cy={-99} r={radius()} className="mk-studio-ring" style={{ display: 'none' }} />
            </svg>
            {zones.length > 0 && guideOn && sidePaths[0] && (
              <ToolDemo key={`demo${tool}${zones.join()}${step ? step.title : ''}`} pts={sidePaths[0]} padW={pad.w} size={90 / Math.max(0.01, zk)} kind={demoKind(tool)} colour={colour.split(',')[0]} dur={demo.dur} n={demo.n} delay={compact ? 550 : 150} />
            )}
            {before && pad.orig && <div className="fs-before"><PadCanvas pic={pad.orig} /><span>Antes</span></div>}
          </div>
        </ZoomStage>
        {/* undo / redo down by the thumb, over the photo (Rafa 26 Dec) */}
        <UndoPill className="fs-undo-float" onUndo={undo} onRedo={redoOne} back={hist.length || (canUndo ? 1 : 0)} fwd={redo.length} canUndo={canUndo} canRedo={redo.length > 0} />
        {zones.length > 0 && (
          <button className={`fs-compare fs-guide-btn ${guideOn ? 'on' : ''}`} title={guideOn ? 'Ocultar la zona' : 'Ver dónde pintar'} onClick={() => showGuide(!guideOn)}>
            {guideOn ? <EyeOff size={19} /> : <Eye size={19} />}
          </button>
        )}
        {pad.orig && (
          <button
            className="fs-compare"
            title="Mantén pulsado para ver la foto sin maquillaje"
            onPointerDown={(e) => { e.preventDefault(); setBefore(true); }}
            onPointerUp={() => setBefore(false)}
            onPointerCancel={() => setBefore(false)}
            onPointerLeave={() => setBefore(false)}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Columns2 size={19} />
          </button>
        )}
        {step && tut && (
          <div className="fs-coach" data-testid="fs-coach">
            <div className="fs-coach-head">
              <small>{`${tut.title} · Paso ${tut.i + 1} de ${tut.steps.length}`}</small>
              <button onClick={() => setTut(null)} title="Salir del tutorial">
                <X size={15} />
              </button>
            </div>
            <div className="fs-coach-bar">
              <i style={{ width: `${((tut.i + 1) / tut.steps.length) * 100}%` }} />
            </div>
            <b>{step.title}</b>
            <div className="fs-coach-tool">
              {TOOL_INFO.get(step.tool)?.[3]} <span>{`Coge: ${fullName(step.tool)}`}</span>
              {step.tool !== 'finger' && step.tool !== 'remover' && <i className="mk-chip" style={{ ['--c' as string]: chipBg(step.colour || browHex) }} title={step.colour ? nameOf(step.colour, step.tool) : 'Su color de cejas'} />}
            </div>
            <p>{step.text}</p>
            <div className="fs-coach-more" data-open={more ? '' : undefined}>
              {step.tip && <p className="fs-coach-tip">{step.tip}</p>}
              {help.mirror && step.tool !== 'lipstick' && step.tool !== 'gloss' && step.tool !== 'lipBrush' && step.tool !== 'lipLiner' && (
                <p className="fs-coach-tip">Con el espejo, pinta un lado: el otro sale solo.</p>
              )}
            </div>
            <button className="fs-coach-moreBtn" onClick={() => setMore(!more)}>
              {more ? 'Menos' : 'Más consejos'}
            </button>
            <div className="fs-coach-btns">
              <button onClick={doStep} title="Leo lo pinta en las zonas marcadas (luego puedes retocarlo)">
                <WandSparkles size={15} /> Hazlo por mí
              </button>
              <button onClick={() => setTut({ ...tut, i: tut.i + 1 })} title="Saltar este paso">
                <SkipForward size={15} />
              </button>
              <button className="fs-coach-next" onClick={() => setTut({ ...tut, i: tut.i + 1 })}>
                Hecho <ChevronRight size={15} />
              </button>
            </div>
          </div>
        )}
        {toast && (
          <div className="fs-toast" role="status">
            {toast.text}
          </div>
        )}
        {tut && !step && (
          <div className="fs-coach fs-coach-end" data-testid="fs-coach-end">
            <b>¡Look terminado!</b>
            <p>{`Has hecho «${tut.title}» a mano. Puedes seguir retocando con cualquier herramienta.`}</p>
            <div className="fs-coach-btns">
              <button onClick={() => setTut({ ...tut, i: 0 })}>Repetir</button>
              <button className="fs-coach-next" onClick={() => setTut(null)}>
                Cerrar tutorial
              </button>
            </div>
          </div>
        )}
        {picker && (
          <div className="fs-picker" data-testid="fs-picker">
            <div className="fs-coach-head">
              <b>Escoge un look</b>
              <button onClick={() => setPicker(false)} title="Cerrar">
                <X size={15} />
              </button>
            </div>
            <p className="fs-coach-tip">Te diremos qué herramienta coger y te marcaremos en su cara por dónde pasarla.</p>
            <div className="mk-chips fs-cats">
              <button className={cat === 'all' ? 'active' : ''} onClick={() => setCat('all')}>
                Todos
              </button>
              {LOOK_CATEGORIES.map(([id, l]) => (
                <button key={id} className={cat === id ? 'active' : ''} onClick={() => setCat(id)}>
                  {l}
                </button>
              ))}
            </div>
            <div className="mk-tiles fs-looks">
              {MAKEUP_LOOKS.filter((l) => cat === 'all' || l.cat === cat).map((l) => (
                <button key={l.id} className="mk-tile" onClick={() => startLook(l.id)} title={l.label}>
                  {lookThumbs[l.id] ? <img src={lookThumbs[l.id]} alt="" draggable={false} /> : <span className="mk-tile-ph" style={{ background: l.dot }} />}
                  <span>{l.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {compact ? (
      <aside className="mk-studio-tools fs-dock">
        {!openGroup ? (
          <>
            <ToolTiles
              items
              tiles={STUDIO_GROUPS.map(([g, list]) => ({ id: g, label: g, icon: big((list.find((t) => t[0] === lastIn.current[g]) ?? list[0])[3]), on: list.some((t) => t[0] === tool) }))}
              onPick={(g) => {
                const list = STUDIO_GROUPS.find((x) => x[0] === g)![1];
                setOpenGroup(g);
                if (!list.some((t) => t[0] === tool)) pickTool((list.find((t) => t[0] === lastIn.current[g]) ?? list[0])[0]);
              }}
            />
            <div className="mk-chips fs-help-chips">
              {(
                [
                  ['skin', <Hand size={14} />, 'Solo piel', 'No se sale al pelo, los ojos ni el fondo'],
                  ['mirror', <FlipHorizontal2 size={14} />, 'Espejo', 'Lo que pintas en un lado sale en el otro'],
                  ['zones', <MapIcon size={14} />, 'Zonas', 'Marca dónde se suele usar cada herramienta'],
                  ['loupe', <Search size={14} />, 'Lupa', 'Ves de cerca lo que hay bajo el dedo'],
                ] as const
              ).map(([k, icon, l, d]) => (
                <button key={k} className={help[k] ? 'active' : ''} onClick={() => setHelper(k)} role="switch" aria-checked={help[k]} title={d}>
                  {icon} {l}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="portrait-sechead">
              <button className="icon-btn" title="Volver a las áreas" onClick={() => setOpenGroup(null)}>
                <ChevronLeft size={22} />
              </button>
              <b>
                {openGroup}
                {zones.some((z) => ZONE_LABEL[z] !== openGroup) && <small className="fs-zone-names">{zones.map((z) => ZONE_LABEL[z]).join(' · ')}</small>}
              </b>
              <span className="icon-btn" />
            </div>
            <div className="mk-chips fs-knobs">
              {([['size', 'Tamaño'], ...(isFace(tool) ? [['load', tool === 'finger' || tool === 'remover' ? 'Fuerza' : 'Producto']] : []), ['steady', 'Estabilizador']] as [typeof knob, string][]).map(([k, l]) => (
                <button key={k} className={knob === k || (k === 'size' && knob === 'load' && !isFace(tool)) ? 'active' : ''} onClick={() => setKnob(k)}>
                  {l}
                </button>
              ))}
            </div>
            <label className="portrait-slider">
              {knob === 'steady' ? (
                <Range min={0} max={90} value={Math.round(steady * 100)} onChange={(e) => setSteady(Number(e.target.value) / 100)} />
              ) : knob === 'load' && isFace(tool) ? (
                <Range min={5} max={100} value={Math.round(load * 100)} onChange={(e) => { setLoads({ ...loads, [tool]: Number(e.target.value) / 100 }); setSizing(Date.now()); }} />
              ) : (
                <Range min={40} max={460} value={Math.round(Math.sqrt(size) * 1000)} onChange={(e) => { setSizes({ ...sizes, [tool]: (Number(e.target.value) / 1000) ** 2 }); setSizing(Date.now()); }} />
              )}
            </label>
            {tool !== 'finger' && tool !== 'remover' && (
              <div className="retouch-colors fs-colour-row">
                {palette.map((c, i) => (
                  <button key={c + i} title={tool === 'sponge' && i === 0 ? 'Su tono de piel' : nameOf(c, tool)} className={`mk-swatch ${colour?.toLowerCase() === c.toLowerCase() ? 'active' : ''}`} onClick={() => setColours({ ...colours, [tool]: c })}>
                    <span className="mk-chip" style={{ ['--c' as string]: chipBg(c) }} />
                  </button>
                ))}
                <CustomColours store={`mk.studio.${tool}`} current={colour} onPick={(c) => setColours({ ...colours, [tool]: c })} cls="mk-swatch" swatch={(c) => <span className="mk-chip" style={{ ['--c' as string]: c }} />} />
              </div>
            )}
            <ToolTiles
              items
              tiles={STUDIO_GROUPS.find((x) => x[0] === openGroup)![1].map(([id, l, full, icon]) => ({ id, label: l, title: full, icon: big(icon) }))}
              active={tool}
              onPick={(t) => pickTool(t)}
              attr="data-tool"
            />
          </>
        )}
      </aside>
      ) : (
      <aside className="mk-studio-tools fs-tools" data-open={openGroup ?? undefined}>
        {/* phones: the categories first (Cara, Ojos, Cejas…), their tools when one is open */}
        {!openGroup && (
          <div className="fs-cats mk-kinds">
            {STUDIO_GROUPS.map(([g, list]) => {
              const cur = list.find((t) => t[0] === tool) ?? list.find((t) => t[0] === lastIn.current[g]) ?? list[0];
              return (
                <button
                  key={g}
                  className={`mk-kind ${list.some((t) => t[0] === tool) ? 'active' : ''}`}
                  onClick={() => {
                    setOpenGroup(g);
                    if (!list.some((t) => t[0] === tool)) pickTool(cur[0]);
                  }}
                  title={g}
                >
                  {cur[3]}
                  <span>{g}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="fs-groups">
        {STUDIO_GROUPS.map(([g, list]) => (
          <div key={g} className={`fs-group ${openGroup === g ? 'open' : ''}`}>
            <div className="mk-label">{g}</div>
            <div className="mk-kinds">
              {openGroup === g && (
                <button className="mk-kind fs-cat-back" onClick={() => setOpenGroup(null)} title="Volver a las categorías">
              <ChevronLeft size={18} />
              <span>{openGroup}</span>
            </button>
              )}
              {list.map(([id, l, full, icon]) => (
                <button key={id} className={`mk-kind ${tool === id ? 'active' : ''}`} data-tool={id} onClick={() => pickTool(id)} title={full}>
                  {icon}
                  <span>{l}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        </div>
        <div className="fs-tabs">
          {([['set', 'Brocha'], ['colour', 'Color'], ['help', 'Ayudas']] as const)
            .filter(([k]) => k !== 'colour' || (tool !== 'finger' && tool !== 'remover'))
            .map(([k, l]) => (
              <button
                key={k}
                className={`${sheet === k ? 'active' : ''} ${k === 'help' && !helpSeen ? 'fs-new' : ''}`}
                onClick={() => {
                  setSheet(sheet === k ? null : k);
                  if (k === 'help' && !helpSeen) (setHelpSeen(true), localStorage.setItem('orion.faceStudio.helpSeen', '1'));
                }}
              >
                {k === 'set' && <SlidersHorizontal size={15} />}
                {k === 'colour' && <i className="mk-chip" style={{ ['--c' as string]: chipBg(colour) }} />}
                {k === 'help' && <LifeBuoy size={15} />}
                {l}
              </button>
            ))}
        </div>
        <div className="fs-sec" data-open={sheet === 'set' ? '' : undefined}>
        <div className="mk-label fs-now">
          {info[3]} <b>{info[2]}</b>
        </div>
        <label className="mk-spread">
          <span>Tamaño</span>
          <Range min={40} max={460} value={Math.round(Math.sqrt(size) * 1000)} onChange={(e) => { setSizes({ ...sizes, [tool]: (Number(e.target.value) / 1000) ** 2 }); setSizing(Date.now()); }} />
        </label>
        {isFace(tool) && (
          <label className="mk-spread" title={tool === 'finger' ? 'Cuánto difumina cada pasada' : tool === 'remover' ? 'Cuánto quita cada pasada' : 'Cuánto producto lleva la brocha: se va sumando con cada pasada'}>
            <span>{tool === 'finger' || tool === 'remover' ? 'Fuerza' : 'Producto'}</span>
            <Range min={5} max={100} value={Math.round(load * 100)} onChange={(e) => { setLoads({ ...loads, [tool]: Number(e.target.value) / 100 }); setSizing(Date.now()); }} />
          </label>
        )}
        <label className="mk-spread" title="Suaviza el temblor del ratón o del dedo">
          <span>Estabilizador</span>
          <Range min={0} max={90} value={Math.round(steady * 100)} onChange={(e) => setSteady(Number(e.target.value) / 100)} />
        </label>
        </div>
        <div className="fs-sec" data-open={sheet === 'help' ? '' : undefined}>
        <div className="mk-label">Ayudas</div>
        <div className="fs-helpers">
          {(
            [
              ['skin', <Hand size={18} />, 'Solo en la piel', 'No se sale al pelo, los ojos ni el fondo'],
              ['mirror', <FlipHorizontal2 size={18} />, 'Espejo', 'Lo que pintas en un lado sale en el otro'],
              ['zones', <MapIcon size={18} />, 'Zonas', 'Marca dónde se suele usar cada herramienta'],
              ['loupe', <Search size={18} />, 'Lupa', 'Ves de cerca lo que hay bajo el dedo'],
            ] as const
          ).map(([k, icon, l, d]) => (
            <button key={k} className={`fs-helper ${help[k] ? 'active' : ''}`} onClick={() => setHelper(k)} role="switch" aria-checked={help[k]}>
              <span className="fs-helper-ic">{icon}</span>
              <span className="fs-helper-tx">
                <b>{l}</b>
                <small>{d}</small>
              </span>
              <i className="fs-switch" />
            </button>
          ))}
        </div>
        </div>
        {tool !== 'finger' && tool !== 'remover' && (
          <div className="fs-sec" data-open={sheet === 'colour' ? '' : undefined}>
            <div className="mk-label mk-colour-name">
              <span>Color</span> <b>{tool === 'sponge' && colour === pad.skinHex ? 'Su tono de piel' : nameOf(colour, tool)}</b>
            </div>
            <div className="retouch-colors">
              {palette.map((c, i) => (
                <button key={c + i} title={tool === 'sponge' && i === 0 ? 'Su tono de piel' : nameOf(c, tool)} className={`mk-swatch ${colour?.toLowerCase() === c.toLowerCase() ? 'active' : ''}`} onClick={() => setColours({ ...colours, [tool]: c })}>
                  <span className="mk-chip" style={{ ['--c' as string]: chipBg(c) }} />
                </button>
              ))}
              <CustomColours store={`mk.studio.${tool}`} current={colour} onPick={(c) => setColours({ ...colours, [tool]: c })} cls="mk-swatch" swatch={(c) => <span className="mk-chip" style={{ ['--c' as string]: c }} />} />
            </div>
          </div>
        )}
        {!isFace(tool) && <span className="mk-hint fs-eye-hint">{EYE_KIND[tool] ? <><Eye size={13} /> {help.mirror ? 'Dibuja en un ojo: sale en los dos.' : 'Solo en el ojo donde dibujas.'}</> : 'Pinta sobre los labios: el color toma su relieve y su luz.'}</span>}
      </aside>
      )}
    </div>,
    document.body,
  );
}

/** how to paint: the tool's icon goes slowly along the zone, 3 passes, each fading in and out (Rafa 25 Dec) */
type DemoKind = 'sponge' | 'lipstick' | 'brush' | 'pencil' | 'liner' | 'wand' | 'finger';
const demoKind = (t: string): DemoKind =>
  t === 'sponge' ? 'sponge' : t === 'lipstick' ? 'lipstick' : t === 'gloss' ? 'wand' : t === 'finger' ? 'finger' : /kohl|Pencil|lipLiner/.test(t) ? 'pencil' : t === 'liquid' || t === 'gelLiner' ? 'liner' : 'brush';
/** each tool drawn as the real thing (Rafa 26 Dec: not one palette icon), its tip at (0,0) pointing down-left, about its
 *  real size against the face (k = box ÷ face width) */
const DEMO_TOOL: Record<DemoKind, { k: number; draw: (c: string) => React.ReactNode }> = {
  sponge: { k: 0, draw: (c) => <><path d="M0 0C6-16 50-27 64 0C50 27 6 16 0 0Z" fill="currentColor" /><path d="M0 0C6-16 50-27 64 0C50 10 12 8 0 0Z" fill="currentColor" /><path d="M0 0C3-3 8-4 12-3C9 2 4 3 0 0Z" fill="currentColor" opacity=".55" /></> },
  lipstick: { k: 0, draw: (c) => <><path d="M0-7L18-9L18 9L5 9Z" fill="currentColor" opacity=".6" /><rect x="18" y="-10" width="12" height="20" rx="1.5" fill="currentColor" /><rect x="30" y="-12" width="62" height="24" rx="3" fill="currentColor" /><rect x="34" y="-9" width="54" height="5" rx="2" fill="currentColor" /></> },
  brush: { k: 0, draw: (c) => <><path d="M0 0C4-10 18-11 28-6L28 6C18 11 4 10 0 0Z" fill="currentColor" /><path d="M0 0C3-5 8-6 12-5L12 5C8 6 3 5 0 0Z" fill="currentColor" opacity=".6" /><rect x="28" y="-6.5" width="16" height="13" rx="1.5" fill="currentColor" /><path d="M44-5L108-3L108 3L44 5Z" fill="currentColor" /></> },
  pencil: { k: 0, draw: (c) => <><path d="M0 0L8-2.6L8 2.6Z" fill="currentColor" opacity=".6" /><path d="M8-2.6L22-6L22 6L8 2.6Z" fill="currentColor" /><rect x="22" y="-6" width="80" height="12" fill="currentColor" opacity=".6" /><rect x="22" y="-6" width="80" height="4" fill="currentColor" opacity=".18" /></> },
  liner: { k: 0, draw: (c) => <><path d="M0 0L12-2L12 2Z" fill="currentColor" opacity=".6" /><rect x="12" y="-5" width="18" height="10" rx="2" fill="currentColor" /><rect x="30" y="-6" width="72" height="12" rx="3" fill="currentColor" /></> },
  wand: { k: 0, draw: (c) => <><path d="M0 0C2-6 12-7 16-3L16 3C12 7 2 6 0 0Z" fill="currentColor" opacity=".6" /><rect x="16" y="-1.5" width="34" height="3" fill="currentColor" /><rect x="50" y="-8" width="52" height="16" rx="4" fill="currentColor" /></> },
  finger: { k: 0, draw: () => <path d="M0 0C0-9 9-11 20-11L70-11L70 11L20 11C9 11 0 9 0 0Z" fill="currentColor" /> },
};
function ToolDemo({ pts, padW, size, kind, colour, dur, n, delay }: { pts: Vec[]; padW: number; size: number; kind: DemoKind; colour: string; dur: number; n: number; delay: number }) {
  // an HTML element moved by a transform animation: the compositor runs it, so it stays smooth while the page works (the
  // SVG animateMotion it replaces jumped on the first pass, Rafa 26 Dec)
  const el = useRef<HTMLDivElement>(null);
  const [px, setPx] = useState(0);
  useEffect(() => {
    let anim: Animation | undefined;
    const t = setTimeout(() => {
      const d = el.current, host = d?.parentElement;
      if (!d || !host || pts.length < 2) return;
      const k = host.offsetWidth / padW; // pad px → the pad's own CSS px (before the zoom's transform)
      setPx(size); // css px before the zoom's transform: ~90 px on screen at any zoom
      const at = [0];
      for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      const L = at[at.length - 1] || 1;
      const frames = pts.map((q, i) => ({ offset: at[i] / L, transform: `translate(${q.x * k}px, ${q.y * k}px)` }));
      anim = d.animate(frames, { duration: dur, iterations: n, easing: 'cubic-bezier(.4, 0, .3, 1)', fill: 'forwards' });
      d.firstElementChild?.animate([{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.88 }, { opacity: 0 }], { duration: dur, iterations: n, fill: 'forwards' });
    }, delay);
    return () => (clearTimeout(t), anim?.cancel());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={el} className="fs-tooldemo">
      {/* the tool's tip (the box's lower left corner) on the path */}
      <div style={{ opacity: 0, transform: `translate(${-px * 0.12}px, ${-px * 0.88}px)` }}>
        {px > 0 && (
          <svg width={px} height={px} viewBox="0 0 100 100" opacity={0.85}>
            <g transform="translate(12 88) rotate(-45)">{DEMO_TOOL[kind].draw(colour)}</g>
          </svg>
        )}
      </div>
    </div>
  );
}

/** the studio's picture: the rendered canvas copied in as it is (no JPEG encode / decode) */
function PadCanvas({ pic }: { pic: HTMLCanvasElement }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    if (c.width !== pic.width) c.width = pic.width;
    if (c.height !== pic.height) c.height = pic.height;
    c.getContext('2d')!.drawImage(pic, 0, 0);
  }, [pic]);
  return <canvas ref={ref} className="mk-studio-pic" />;
}
