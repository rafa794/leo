import { useEffect, useMemo, useRef, useState } from 'react';
import { useLeaveTool } from '../lib/leaveTool';
import {
  ArrowUpDown, Check, ChevronsUp, Circle, CircleDot, Diamond, Droplet, Expand, Eye, Lightbulb, Maximize2, Minimize2, Minus, MoveHorizontal, MoveVertical,
  RotateCw, ScanFace, Undo2, Redo2, Shrink, Smile, Sparkle, Sparkles, Sun, Triangle, UserRound, Users, Waves, WandSparkles, X, Zap, type LucideIcon,
  Brush, Feather, Gem, Palette, Paintbrush, PenLine, PenTool, ScanEye, SunMedium,
} from 'lucide-react';
import { LASH_STYLES, LENS, LINER_STYLES, LIP_LINER_STYLES, MakeupOptions, type DrawPad, SHADOW_STYLES, type Brush as MkBrush, type MakeupItem } from './MakeupOptions';
import { MAKEUP_LOOKS, PRODUCT_STYLES, faceLightOn, litCss, eyeGeo, eyeSpace, lookParams, mouthFrame, mouthGeo, type MakeupParams } from '../lib/makeup';
import Range from './Range';
import { useBack } from '../lib/backButton';
import ZoomStage from './ZoomStage';
import { openLiquify } from './LiquifyDialog';
import { upscaleCanvas } from '../lib/aiUpscale';
import AiLoader from './AiLoader';
import { useEditor } from '../store/editor';
import { useCompact } from '../store/layout';
import { ChevronLeft } from 'lucide-react';
import type { MediaClip } from '../types';
import { replacePicture, sourceFrame } from '../lib/objectRemoval';
import { scaleFace, RETOUCH_PRESET_AUTO, detectFaces, renderRetouch, type Face, type RetouchParams } from '../lib/faceRetouch';
import { applyLight, hasLight, type Hair } from '../lib/portraitLight';
import { portraitMasks } from '../ai/segmenter';

export type RetouchTab = 'auto' | 'face' | 'skin' | 'makeup' | 'light';

let openFn: ((clipId: string, tab: RetouchTab) => void) | null = null;
/** Face retouch (Retrato IA, Rostro, Piel, Maquillaje) for a photo clip. */
export function openRetouch(clipId: string, tab: RetouchTab = 'auto') {
  openFn?.(clipId, tab);
}

/** The settings that are amounts (sliders), not colours / styles / strokes. */
type Num = { [K in keyof RetouchParams]-?: NonNullable<RetouchParams[K]> extends number ? K : never }[keyof RetouchParams];
type Key = Num | 'auto' | 'look' | 'paint' | 'eyeArt' | 'lipArt';
type Section = 'retouch' | 'face' | 'light' | 'makeup';
type FacePart = 'head' | 'face' | 'brows' | 'eyes' | 'nose' | 'lips';
// [param, label, bipolar (−100…100), icon]
type Item = [Key, string, boolean, LucideIcon];
const ITEMS: Record<Exclude<Section, 'face'>, Item[]> = {
  retouch: [
    ['auto', 'Automático', false, WandSparkles],
    ['acne', 'Granos', false, CircleDot],
    ['smooth', 'Suavizar', false, Droplet],
    ['wrinkles', 'Arrugas', false, Waves],
    ['brighten', 'Iluminar', true, Sun],
    ['darkCircles', 'Ojeras', false, Eye],
    ['doubleChin', 'Papada', false, ChevronsUp],
    ['whiten', 'Blanquear dientes', false, Sparkle],
  ],
  light: [
    ['flash', 'Luz de cara', false, Zap],
    ['backlight', 'Contraluz', false, Lightbulb],
    ['hairGlow', 'Brillo del pelo', false, Sparkles],
  ],
  // in the order makeup is put on
  makeup: [
    ['look', 'Looks', false, Sparkles],
    ['foundation', 'Base', false, Droplet],
    ['concealer', 'Corrector', false, ScanEye],
    ['contour', 'Contorno', false, Triangle],
    ['highlight', 'Iluminador', false, SunMedium],
    ['blush', 'Colorete', false, Circle],
    ['shadow', 'Sombras', false, Palette],
    ['liner', 'Delineado', false, PenLine],
    ['eyeArt', 'Dibujar delineado', false, PenTool],
    ['lashes', 'Pestañas', false, Feather],
    ['lips', 'Labios', false, Smile],
    ['lipLiner', 'Perfilador', false, Diamond],
    ['lipArt', 'Dibujar labios', false, Paintbrush],
    ['lenses', 'Lentillas', false, CircleDot],
    ['shimmer', 'Purpurina', false, Gem],
    ['brows', 'Cejas', false, Minus],
    ['paint', 'Pincel', false, Brush],
  ],
};
const FACE: Record<FacePart, Item[]> = {
  head: [['head', 'Tamaño', true, UserRound]],
  face: [
    ['faceSize', 'Tamaño', true, ScanFace],
    ['slimFace', 'Afinar', true, Shrink],
    ['faceWidth', 'Anchura', true, MoveHorizontal],
    ['forehead', 'Línea del pelo', true, ArrowUpDown],
    ['cheekbones', 'Pómulos', true, Triangle],
    ['temples', 'Sienes', true, Expand],
    ['jaw', 'Mandíbula', true, Diamond],
    ['chin', 'Barbilla', true, MoveVertical],
  ],
  brows: [
    ['browHeight', 'Altura', true, MoveVertical],
    ['browTilt', 'Inclinación', true, RotateCw],
    ['browDistance', 'Separación', true, MoveHorizontal],
    ['brows', 'Definir', false, Minus],
  ],
  eyes: [
    ['eyes', 'Tamaño', true, Eye],
    ['eyeDistance', 'Separación', true, MoveHorizontal],
    ['eyeHeight', 'Altura', true, MoveVertical],
    ['eyeTilt', 'Inclinación', true, RotateCw],
  ],
  nose: [
    ['noseSize', 'Tamaño', true, Maximize2],
    ['nose', 'Anchura', true, MoveHorizontal],
    ['noseLength', 'Largo', true, MoveVertical],
    ['noseBridge', 'Tabique', true, Minimize2],
    ['noseTip', 'Punta', true, Circle],
  ],
  lips: [
    ['mouth', 'Tamaño', true, Maximize2],
    ['lipThick', 'Grosor', true, ArrowUpDown],
    ['lipWidth', 'Ancho', true, MoveHorizontal],
    ['lipHeight', 'Altura', true, MoveVertical],
    ['smile', 'Sonrisa', true, Smile],
  ],
};
const SECTIONS: [Section, string][] = [
  ['retouch', 'Retoque IA'],
  ['face', 'Rostro'],
  ['light', 'Luz'],
  ['makeup', 'Maquillaje'],
];
const PARTS: [FacePart, string][] = [
  ['head', 'Cabeza'],
  ['face', 'Cara'],
  ['brows', 'Cejas'],
  ['eyes', 'Ojos'],
  ['nose', 'Nariz'],
  ['lips', 'Labios'],
];
const fromTab = (t: RetouchTab): Section => (t === 'face' ? 'face' : t === 'makeup' ? 'makeup' : t === 'light' ? 'light' : 'retouch');
export default function RetouchDialog() {
  const [open, setOpen] = useState<{ clipId: string; tab: RetouchTab } | null>(null);
  useEffect(() => {
    openFn = (clipId, tab) => setOpen({ clipId, tab });
    return () => {
      openFn = null;
    };
  }, []);
  return open ? <RetouchEditor key={open.clipId} clipId={open.clipId} tab0={open.tab} onClose={() => setOpen(null)} /> : null;
}

function RetouchEditor({ clipId, tab0, onClose }: { clipId: string; tab0: RetouchTab; onClose: () => void }) {
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const [sec, setSec] = useState<Section>(fromTab(tab0));
  const [part, setPart] = useState<FacePart>('face');
  const [p, setP] = useState<RetouchParams>({}); // the photo as it came: nothing until you touch something
  const [auto, setAuto] = useState(0); // "Automático": the preset, scaled
  const items = sec === 'face' ? FACE[part] : ITEMS[sec];
  const [pick, setPick] = useState<Record<string, Key>>({});
  const compact = useCompact();
  // computers: the makeup products are a grid; one opens into its own page (slider, styles, colours)
  const [openItem, setOpenItem] = useState<Key | null>(null);
  const [brush, setBrush] = useState<MkBrush>({ color: '#c25563', size: 1, erase: false });
  const [look, setLookId] = useState<string | null>(null);
  const [lookAmt, setLookAmt] = useState(0);
  const painting = useRef<number | null>(null); // pointer drawing a Pincel stroke
  const [ring, setRing] = useState<{ x: number; y: number; d: number } | null>(null);
  const key = sec === 'face' ? `face:${part}` : sec;
  const cur = pick[key] && items.some((i) => i[0] === pick[key]) ? items.find((i) => i[0] === pick[key])! : items[sec === 'retouch' && tab0 !== 'auto' ? 2 : 0];
  const hairRef = useRef<{ small: Hair | null; person: Hair | null } | null>(null);
  const [hairTick, setHairTick] = useState(0);
  const [faces, setFaces] = useState<Face[] | null>(null);
  // which face to work on and look at closely (null = all of them, whole photo); one face → it at once
  const [only, setOnly] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const used = faces && only !== null && faces[only] ? [faces[only]] : faces;
  // each look drawn on this photo's own face (a small square crop), so you see what you get before picking
  const [lookThumbs, setLookThumbs] = useState<Record<string, string>>({});
  // and the eye's styles (liner, lashes, eyeshadow, lenses) on the photo's own eye
  const [eyeThumbs, setEyeThumbs] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('Buscando caras…');
  const [dl, setDl] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  const fullRef = useRef<HTMLCanvasElement | null>(null); // the photo, full size
  const smallRef = useRef<HTMLCanvasElement | null>(null); // a ≤ 1280 px copy for the live preview
  const viewRef = useRef<HTMLCanvasElement>(null);
  const thumbs = useMemo(() => {
    const small = smallRef.current;
    if (!faces || !small) return [] as string[];
    return faces.map((f) => {
      const k = small.width / f.width;
      const b = f.box;
      const side = Math.max(b.w, b.h) * 1.3 * k;
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      c.getContext('2d')!.drawImage(small, (b.x + b.w / 2) * k - side / 2, (b.y + b.h / 2) * k - side / 2, side, side, 0, 0, 64, 64);
      return c.toDataURL('image/jpeg', 0.8);
    });
  }, [faces]);

  // the photo + its faces
  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    (async () => {
      try {
        const full = await sourceFrame(clip, media, useEditor.getState().time);
        if (!alive) return;
        fullRef.current = full;
        const k = Math.min(1, 1280 / Math.max(full.width, full.height));
        const small = document.createElement('canvas');
        small.width = Math.round(full.width * k);
        small.height = Math.round(full.height * k);
        const sctx = small.getContext('2d')!;
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(full, 0, 0, small.width, small.height);
        smallRef.current = small;
        viewRef.current!.width = small.width;
        viewRef.current!.height = small.height;
        viewRef.current!.getContext('2d')!.drawImage(small, 0, 0);
        const found = await detectFaces(full, (l, t) => setDl(t && l < t ? l / t : null));
        if (!alive) return;
        setDl(null);
        setFaces(found);
        // one face: it is the one retouched; the photo opens whole and centred (tap the face to look closely)
        if (found.length === 1) setOnly(0);
        setStatus(found.length ? '' : 'No se ha encontrado ninguna cara en esta foto. La Luz sí funciona; el resto necesita una cara visible.');
      } catch (e) {
        if (alive) setStatus(e instanceof Error ? e.message : 'No se pudo analizar la foto');
      }
    })();
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // live preview on the small copy
  useEffect(() => {
    const small = smallRef.current;
    const view = viewRef.current;
    if (!small || !view || !used) return;
    const ctx = view.getContext('2d')!;
    if (compare || !used.length) {
      ctx.drawImage(small, 0, 0);
      return;
    }
    const raf = requestAnimationFrame(() => {
      const out = used.length ? renderRetouch(small, used, p) : small;
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.drawImage(out, 0, 0);
      if (hasLight(p)) applyLight(view, used, p, hairRef.current?.small ?? null, hairRef.current?.person ?? null);
    });
    return () => cancelAnimationFrame(raf);
  }, [p, faces, only, compare, hairTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const small = smallRef.current;
    const f0 = used?.[0];
    if (sec !== 'makeup' || !small || !f0) return;
    let alive = true;
    void (async () => {
      const f = scaleFace(f0, small.width, small.height);
      const b = f.box;
      // eyebrows to chin: where the makeup is (a whole head is too small to see it)
      const side = 0.78 * Math.max(b.w, b.h);
      const x0 = b.x + b.w / 2 - side / 2, y0 = b.y + b.h * 0.6 - side / 2;
      const T = 160, k = T / side;
      const crop = document.createElement('canvas');
      crop.width = crop.height = T;
      const cctx = crop.getContext('2d')!;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(small, x0, y0, side, side, 0, 0, T, T);
      const points = new Float32Array(f.points.length);
      for (let i = 0; i < points.length; i++) points[i] = (f.points[i] - (i % 2 ? y0 : x0)) * k;
      const face: Face = { points, width: T, height: T, box: { x: (b.x - x0) * k, y: (b.y - y0) * k, w: b.w * k, h: b.h * k } };
      const out: Record<string, string> = {};
      for (const l of MAKEUP_LOOKS) {
        if (!alive) return;
        out[l.id] = renderRetouch(crop, [face], lookParams(l, 1), document.createElement('canvas')).toDataURL('image/jpeg', 0.85);
        setLookThumbs({ ...out });
        await new Promise((r) => setTimeout(r, 0)); // keep the dialog responsive
      }
    })();
    return () => {
      alive = false;
    };
  }, [sec, faces, only]); // eslint-disable-line react-hooks/exhaustive-deps
  const eyeItem = sec === 'makeup' ? (compact ? (pick.makeup ?? null) : openItem) : null;
  const eyeKey =
    eyeItem === 'liner' ? p.linerColor : eyeItem === 'lashes' ? p.lashColor : eyeItem === 'shadow' ? p.shadowColor : eyeItem === 'lipLiner' ? `${p.lipLinerColor}|${p.lipsColor}|${p.lipLinerWidth}` : '';
  useEffect(() => {
    const small = smallRef.current;
    const f0 = used?.[0];
    if (!small || !f0 || !eyeItem || !['liner', 'lashes', 'shadow', 'lenses', 'lipLiner', 'lips', 'foundation', 'concealer', 'contour', 'highlight', 'blush', 'shimmer'].includes(eyeItem as string)) return;
    const faceItem = ['foundation', 'contour', 'highlight', 'blush'].includes(eyeItem as string);
    let alive = true;
    void (async () => {
      const f = scaleFace(f0, small.width, small.height);
      const eyes = [eyeGeo(f, 'right'), eyeGeo(f, 'left')];
      const g = eyes[0].ew >= eyes[1].ew ? eyes[0] : eyes[1];
      let cw: number, ch: number, x0: number, y0: number;
      if (faceItem) {
        // the whole face, forehead to chin (square tiles): base, concealer, contour… are judged on all of it
        const b = f.box;
        cw = ch = Math.max(b.w, b.h) * 1.08;
        x0 = b.x + b.w / 2 - cw / 2;
        y0 = b.y + b.h * 0.5 - ch / 2;
      } else if (eyeItem === 'concealer') {
        // both eyes and the under-eye area, where concealer shows
        const cx = (eyes[0].I.x + eyes[0].O.x + eyes[1].I.x + eyes[1].O.x) / 4, cy = (eyes[0].I.y + eyes[0].O.y + eyes[1].I.y + eyes[1].O.y) / 4;
        cw = Math.hypot(eyes[0].O.x - eyes[1].O.x, eyes[0].O.y - eyes[1].O.y) * 1.35;
        ch = cw * 0.5625;
        x0 = cx - cw / 2;
        y0 = cy - ch * 0.4;
      } else if (eyeItem === 'lipLiner' || eyeItem === 'lips') {
        // the mouth, with a little room round it
        const a = { x: f.points[61 * 2], y: f.points[61 * 2 + 1] }, b2 = { x: f.points[291 * 2], y: f.points[291 * 2 + 1] };
        const mw = Math.hypot(b2.x - a.x, b2.y - a.y);
        cw = mw * 1.9;
        ch = cw * 0.5625;
        x0 = (a.x + b2.x) / 2 - cw / 2;
        y0 = (a.y + b2.y) / 2 - ch / 2;
      } else {
        // a 16:9 crop round the bigger eye, a little room above for the eyeshadow
        cw = g.ew * 2.2;
        ch = cw * 0.5625;
        x0 = (g.I.x + g.O.x) / 2 - cw / 2;
        y0 = (g.I.y + g.O.y) / 2 - ch * 0.58;
      }
      const TW = 240, TH = Math.round((TW * ch) / cw), k = TW / cw;
      const crop = document.createElement('canvas');
      crop.width = TW;
      crop.height = TH;
      const cctx = crop.getContext('2d')!;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(small, x0, y0, cw, ch, 0, 0, TW, TH);
      const points = new Float32Array(f.points.length);
      for (let i = 0; i < points.length; i++) points[i] = (f.points[i] - (i % 2 ? y0 : x0)) * k;
      const b = f.box;
      const face: Face = { points, width: TW, height: TH, box: { x: (b.x - x0) * k, y: (b.y - y0) * k, w: b.w * k, h: b.h * k } };
      const styles = PRODUCT_STYLES[eyeItem as string]?.styles ?? [];
      const variants: [string, MakeupParams][] = [
        ...styles.map((st) => [`ps:${eyeItem}:${st.id}`, st.p] as [string, MakeupParams]),
        ...((faceItem || eyeItem === 'lips' || eyeItem === 'shimmer'
          ? []
          : eyeItem === 'liner'
          ? LINER_STYLES.map(([id]) => [`liner:${id}`, { liner: 1, linerStyle: id, linerColor: p.linerColor }])
          : eyeItem === 'lashes'
            ? LASH_STYLES.map(([id]) => [`lashes:${id}`, { lashes: 1, lashStyle: id, lashColor: p.lashColor }])
            : eyeItem === 'shadow'
              ? SHADOW_STYLES.map(([id]) => [`shadow:${id}`, { shadow: 0.8, shadowStyle: id, shadowColor: p.shadowColor ?? '#8b5e83' }])
                : eyeItem === 'lipLiner'
                ? LIP_LINER_STYLES.map(([id]) => [
                    `lipline:${id}`,
                    { lips: 0.55, lipsColor: p.lipsColor ?? '#c25563', lipLiner: 1, lipLinerStyle: id, lipLinerColor: p.lipLinerColor, lipLinerWidth: p.lipLinerWidth },
                  ])
                : LENS.map((c) => [`lens:${c}`, { lenses: 0.9, lensColor: c }])) as [string, MakeupParams][]),
      ];
      const out: Record<string, string> = {};
      for (const [key, params] of variants) {
        if (!alive) return;
        out[key] = renderRetouch(crop, [face], params, document.createElement('canvas')).toDataURL('image/jpeg', 0.88);
        setEyeThumbs((o) => ({ ...o, ...out }));
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
    return () => {
      alive = false;
    };
  }, [eyeItem, eyeKey, faces, only]); // eslint-disable-line react-hooks/exhaustive-deps
  // «Dibujar delineado» / «Dibujar labios»: her eye / mouth zoomed, redrawn live with everything applied
  const [pad, setPad] = useState<DrawPad | null>(null);
  const [padTick, setPadTick] = useState(0);
  const [artEye, setArtEye] = useState<0 | 1>(0);
  const [artSharp, setArtSharp] = useState(false);
  const padBase = useRef<{ crop: HTMLCanvasElement; face: Face; other?: { crop: HTMLCanvasElement; face: Face }; key: string } | null>(null);
  useEffect(() => {
    const small = smallRef.current;
    const f0 = used?.[0];
    if (!small || !f0 || (eyeItem !== 'eyeArt' && eyeItem !== 'lipArt')) {
      setPad(null);
      padBase.current = null; // or coming back finds the same key, skips setPad and shows the drawn eye
      return;
    }
    const src = fullRef.current ?? small; // the full picture: the big drawing view must stay sharp
    const key = `${eyeItem}|${faces?.indexOf(f0)}|${src.width}|${artEye}|${artSharp}`;
    const cut = (f: Face, x0: number, y0: number, cw: number, TW: number) => {
      const TH = Math.round(TW * 0.5625), k = TW / cw;
      const crop = document.createElement('canvas');
      crop.width = TW;
      crop.height = TH;
      const cctx = crop.getContext('2d')!;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(src, x0, y0, cw, cw * 0.5625, 0, 0, TW, TH);
      const points = new Float32Array(f.points.length);
      for (let i = 0; i < points.length; i++) points[i] = (f.points[i] - (i % 2 ? y0 : x0)) * k;
      const b = f.box;
      const face: Face = { points, width: TW, height: TH, box: { x: (b.x - x0) * k, y: (b.y - y0) * k, w: b.w * k, h: b.h * k } };
      return { crop, face, sharpen: { x: x0, y: y0, w: cw } };
    };
    if (padBase.current?.key !== key) {
      const f = scaleFace(f0, src.width, src.height);
      let side: 'right' | 'left' | undefined;
      let main: ReturnType<typeof cut>, other: ReturnType<typeof cut> | undefined;
      if (eyeItem === 'eyeArt') {
        const eyes = [eyeGeo(f, 'right'), eyeGeo(f, 'left')];
        const big = (eyes[0].ew >= eyes[1].ew ? 0 : 1) ^ artEye; // the bigger eye first; «Cambiar de ojo» flips it
        const at = (g: (typeof eyes)[number], TW: number) => {
          const cw = g.ew * 2.3;
          return cut(f, (g.I.x + g.O.x) / 2 - cw / 2, (g.I.y + g.O.y) / 2 - cw * 0.5625 * 0.6, cw, TW);
        };
        side = eyes[big].side;
        main = at(eyes[big], 1120);
        other = at(eyes[1 - big], 400); // the other eye, small: the mirror, live
      } else {
        const mf = mouthFrame(f);
        const cw = mf.mw * 1.9;
        main = cut(f, mf.c.x - cw / 2, mf.c.y - (cw * 0.5625) / 2, cw, 1120);
      }
      padBase.current = { ...main, other, key };
      // the eye / mouth is often small in the photo (blurry when enlarged): sharpen it once with the AI upscaler
      // (Real-ESRGAN, a tiny crop: a second or two on the CPU), then the big view redraws with it
      const sharp = main.sharpen;
      void (async () => {
        try {
          if (!artSharp || sharp.w >= main.crop.width * 0.8) return; // optional («Nitidez IA»), and only when it lacks pixels
          const raw = document.createElement('canvas');
          raw.width = Math.max(8, Math.round(sharp.w));
          raw.height = Math.max(8, Math.round(sharp.w * 0.5625));
          raw.getContext('2d')!.drawImage(src, sharp.x, sharp.y, sharp.w, sharp.w * 0.5625, 0, 0, raw.width, raw.height);
          const big = await upscaleCanvas(raw, sharp.w * 2 >= main.crop.width ? 2 : 4, { budgetMs: 30000 });
          if (padBase.current?.key !== key) return;
          const c = padBase.current.crop.getContext('2d')!;
          c.imageSmoothingQuality = 'high';
          c.drawImage(big, 0, 0, padBase.current.crop.width, padBase.current.crop.height);
          setPadTick((n) => n + 1);
        } catch {
          /* no model / offline / too slow: the plain enlargement stays */
        }
      })();
      // the mouth is an «eye» for the drawing engine (mouthGeo): studio lip strokes live in its space
      const g = side ? eyeGeo(main.face, side) : mouthGeo(main.face);
      const toSpace = (x: number, y: number): [number, number] => eyeSpace(g, { x, y });
      const L = faceLightOn(main.crop, main.face);
      setPad({ url: '', w: main.crop.width, h: main.crop.height, toSpace, side, geo: g, colour: (hex: string) => litCss(hex, L), swap: eyeItem === 'eyeArt' ? () => setArtEye((e) => (e ? 0 : 1)) : undefined, sharp: artSharp, setSharp: setArtSharp });
    }
    const raf = requestAnimationFrame(() => {
      const base = padBase.current;
      if (!base) return;
      const url = renderRetouch(base.crop, [base.face], p, document.createElement('canvas')).toDataURL('image/jpeg', 0.9);
      const otherUrl = base.other ? renderRetouch(base.other.crop, [base.other.face], p, document.createElement('canvas')).toDataURL('image/jpeg', 0.85) : undefined;
      setPad((o) => (o ? { ...o, url, otherUrl } : o));
    });
    return () => cancelAnimationFrame(raf);
  }, [eyeItem, p, faces, only, padTick, artEye, artSharp]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Brillo del pelo": the hair map, found once (the selfie model of "Quitar fondo")
  useEffect(() => {
    if (!((p.hairGlow ?? 0) || (p.backlight ?? 0)) || hairRef.current || !smallRef.current) return;
    hairRef.current = { small: null, person: null };
    void portraitMasks(smallRef.current).then((m) => {
      hairRef.current = { small: m?.hair ?? null, person: m?.person ?? null };
      setHairTick((n) => n + 1);
      if (!m && p.hairGlow) setStatus('No se ha encontrado pelo en esta foto.');
    });
  }, [p.hairGlow, p.backlight]);

  const set = (k: Num, v: number) => setP((o) => ({ ...o, [k]: v }));
  // undo (↶ and the phone's back button): one step per slider drag / colour
  const hist = useRef<{ p: RetouchParams; auto: number; look: string | null; lookAmt: number }[]>([]);
  const [, setHistN] = useState(0);
  const future = useRef<{ p: RetouchParams; auto: number; look: string | null; lookAmt: number }[]>([]);
  const remember = () => {
    future.current = [];
    hist.current.push({ p: { ...p }, auto, look, lookAmt });
    if (hist.current.length > 30) hist.current.shift();
    setHistN(hist.current.length);
  };
  const undoStep = () => {
    const h = hist.current.pop();
    if (!h) return;
    future.current.push({ p: { ...p }, auto, look, lookAmt });
    setP(h.p);
    setAuto(h.auto);
    setLookId(h.look);
    setLookAmt(h.lookAmt);
    setHistN(hist.current.length);
  };
  const redoStep = () => {
    const f = future.current.pop();
    if (!f) return;
    hist.current.push({ p: { ...p }, auto, look, lookAmt });
    setP(f.p);
    setAuto(f.auto);
    setLookId(f.look);
    setLookAmt(f.lookAmt);
    setHistN(hist.current.length);
  };
  useBack(() => (hist.current.length ? undoStep() : busy ? undefined : void finish()), {
    can: () => hist.current.length > 0,
    run: () => undoStep(),
    canRedo: () => future.current.length > 0,
    redo: () => redoStep(),
  });
  // "Automático": every preset value times the amount (other settings stay)
  const setAutoAmt = (amt: number) => {
    setAuto(amt);
    setP((o) => {
      const n = { ...o };
      for (const [k, val] of Object.entries(RETOUCH_PRESET_AUTO)) (n as Record<string, unknown>)[k] = typeof val === 'number' ? (val * amt) / 100 : val;
      return n;
    });
  };
  const valueOf = (k: Key) =>
    k === 'auto'
      ? auto
      : k === 'look'
        ? look ? lookAmt : 0
        : k === 'paint' || k === 'eyeArt' || k === 'lipArt'
          ? (p[k === 'paint' ? 'paintStrokes' : k === 'eyeArt' ? 'eyeArtStrokes' : 'lipArtStrokes']?.length ? Math.round((p[k] ?? 1) * 100) : 0)
          : Math.round(((p[k] as number | undefined) ?? 0) * 100);
  // a look: its products at `amt` %, the rest of the kit cleared (Rostro / Piel / Luz untouched)
  const applyLook = (id: string, amt: number) => {
    const l = MAKEUP_LOOKS.find((x) => x.id === id);
    if (!l) return;
    setLookId(id);
    setLookAmt(amt);
    setP((o) => ({ ...o, ...lookParams(l, amt / 100) }));
  };
  const change = (fn: (o: RetouchParams) => RetouchParams, record = true) => {
    if (record) remember();
    setP(fn);
  };
  // Pincel: strokes in picture units (0…1), radius from the face size
  const brushR = () => {
    const f = used?.[0];
    const rel = f ? f.box.w / f.width : 0.3;
    return [0.018, 0.035, 0.07][brush.size] * rel;
  };
  const paintAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))];
  };
  const paintRing = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setRing({ x: e.clientX, y: e.clientY, d: brushR() * 2 * r.width });
  };
  // no «Aplicar»: leaving (✕, back, another tool) keeps what was done; ⌘Z in the project takes it back
  const finish = () => (hist.current.length && !busy ? apply() : busy ? undefined : onClose());
  useLeaveTool(() => void finish());
  const apply = async () => {
    if (!clip || !media || !fullRef.current || !used || (!used.length && !hasLight(p))) return;
    setBusy(true);
    try {
      let out = used.length ? renderRetouch(fullRef.current, used, p, document.createElement('canvas')) : fullRef.current;
      if (hasLight(p)) {
        const c = document.createElement('canvas');
        c.width = out.width;
        c.height = out.height;
        c.getContext('2d')!.drawImage(out, 0, 0);
        out = applyLight(c, used, p, hairRef.current?.small ?? null, hairRef.current?.person ?? null);
      }
      await replacePicture(clip.id, media, out, 'retocada', 'Retoque aplicado');
      onClose();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'No se pudo aplicar el retoque');
      setBusy(false);
    }
  };

  if (!clip || !media) return null;
  const [ck, , bi] = cur;
  const paintMode = sec === 'makeup' && ck === 'paint' && (compact || openItem === 'paint');
  /** one slider's new value (−100…100 / 0…100): the 0 pulls a little, easy to go back to "untouched" */
  const setValue = (k: Key, raw: number) => {
    let v = raw;
    if (Math.abs(v) <= 4) {
      if (valueOf(k) !== 0) navigator.vibrate?.(8);
      v = 0;
    }
    if (k === 'auto') setAutoAmt(v);
    else if (k === 'look') applyLook(look ?? MAKEUP_LOOKS[0].id, v);
    else set(k, v / 100);
  };
  const sliderOf = (k: Key, bipolar: boolean) => (
    <Range
      min={bipolar ? -100 : 0}
      max={100}
      value={valueOf(k)}
      onPointerDown={remember}
      onChange={(e) => setValue(k, Number(e.target.value))}
      onDoubleClick={() => setValue(k, 0)}
    />
  );
  const openDetail = (k: Key) => {
    setPick((o) => ({ ...o, [key]: k }));
    setOpenItem(k);
    if (k === 'auto' && auto === 0) setAutoAmt(100);
  };
  const detail = !compact && sec === 'makeup' && openItem ? items.find((i) => i[0] === openItem) : undefined;
  // the picked face, with some room around it, in the small copy's pixels
  const small = smallRef.current;
  const pf = faces && only !== null ? faces[only] : null;
  const focusBox =
    !small || !pf || !zoomed
      ? null
      : (() => {
          const k = small.width / pf.width;
          const b = pf.box;
          const m = 0.25;
          return { x: (b.x - b.w * m) * k, y: (b.y - b.h * m) * k, w: b.w * (1 + 2 * m) * k, h: b.h * (1 + 2 * m) * k };
        })();
  const val = valueOf(ck);
  const makeupOptions = (
    <MakeupOptions
      item={ck as MakeupItem}
      p={p}
      change={change}
      brush={brush}
      setBrush={setBrush}
      look={look}
      lookAmt={lookAmt}
      lookThumbs={lookThumbs}
      eyeThumbs={eyeThumbs}
      pad={pad}
      setLook={(id) => (remember(), applyLook(id, lookAmt || 70))}
    />
  );
  const canApply = !!faces && (faces.length > 0 || hasLight(p)) && !busy;
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal erase-modal retouch-modal portrait" data-testid="retouch">
        <div className="portrait-head">
          <button className="icon-btn" onClick={() => void finish()} title="Cerrar (se guarda)" data-testid="retouch-close" disabled={busy}>
            <X size={20} />
          </button>
          <button className="icon-btn" title="Deshacer (⌘Z)" disabled={!hist.current.length} onClick={undoStep}>
            <Undo2 size={20} />
          </button>
          <button className="icon-btn" title="Rehacer (⇧⌘Z)" disabled={!future.current.length} onClick={redoStep}>
            <Redo2 size={20} />
          </button>
          <b>Retrato</b>
          <button
            className={`icon-btn ${compare ? 'active' : ''}`}
            title="Mantén pulsado para ver la foto original"
            onPointerDown={() => setCompare(true)}
            onPointerUp={() => setCompare(false)}
            onPointerLeave={() => setCompare(false)}
          >
            <Eye size={20} />
          </button>

        </div>
        <div className="portrait-stage">
          <ZoomStage
            w={smallRef.current?.width ?? 1}
            h={smallRef.current?.height ?? 1}
            pad={0}
            focus={focusBox}
            dragPan={!paintMode}
            extra={
              <button
                title="Mantén pulsado para ver la foto original"
                onPointerDown={() => setCompare(true)}
                onPointerUp={() => setCompare(false)}
                onPointerLeave={() => setCompare(false)}
              >
                <Eye size={16} />
              </button>
            }
            onPinchStart={() => {
              // the first finger of a pinch began a stroke: drop it
              if (painting.current === null) return;
              painting.current = null;
              setP((o) => ({ ...o, paintStrokes: (o.paintStrokes ?? []).slice(0, -1) }));
            }}
          >
            <canvas
              ref={viewRef}
              className={paintMode ? 'mk-paint' : ''}
              onPointerDown={(e) => {
                if (!paintMode || e.button !== 0 || !faces?.length) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                painting.current = e.pointerId;
                const [x, y] = paintAt(e);
                change((o) => ({
                  ...o,
                  paint: o.paintStrokes?.length ? o.paint : 1,
                  paintStrokes: [...(o.paintStrokes ?? []), { c: brush.color, r: brushR(), o: 0.55, pts: [x, y], e: brush.erase || undefined }],
                }));
              }}
              onPointerMove={(e) => {
                if (!paintMode) return;
                paintRing(e);
                if (painting.current !== e.pointerId) return;
                const [x, y] = paintAt(e);
                setP((o) => {
                  const all = [...(o.paintStrokes ?? [])];
                  const last = all[all.length - 1];
                  if (!last) return o;
                  const n = last.pts.length;
                  if (Math.hypot(x - last.pts[n - 2], y - last.pts[n - 1]) < last.r * 0.3) return o;
                  all[all.length - 1] = { ...last, pts: [...last.pts, x, y] };
                  return { ...o, paintStrokes: all };
                });
              }}
              onPointerUp={() => (painting.current = null)}
              onPointerCancel={() => (painting.current = null)}
              onPointerLeave={() => setRing(null)}
            />
          </ZoomStage>
          {paintMode && ring && <span className="brush-ring cutout-ring" style={{ position: 'fixed', left: ring.x, top: ring.y, width: ring.d, height: ring.d }} />}
          {faces && faces.length > 0 && !busy && (
            // the faces found: pick one to retouch it alone and see it up close (or all of them)
            <div className="face-pick" data-testid="face-pick">
              {faces.length > 1 && (
                <button className={only === null ? 'active' : ''} title="Todas las caras, foto entera" onClick={() => (setOnly(null), setZoomed(false))}>
                  <Users size={16} />
                </button>
              )}
              {faces.map((f, i) => (
                <button
                  key={i}
                  className={only === i ? 'active' : ''}
                  data-face={i}
                  title={only === i && zoomed ? 'Ver la foto entera' : faces.length > 1 ? 'Retocar solo esta cara y verla de cerca' : 'Ver la cara de cerca'}
                  onClick={() => (only === i ? setZoomed(!zoomed) : (setOnly(i), setZoomed(true)))}
                >
                  {thumbs[i] ? <img src={thumbs[i]} alt="" draggable={false} /> : i + 1}
                </button>
              ))}
            </div>
          )}
          {(!faces || busy) && <AiLoader key={busy ? 'apply' : 'faces'} progress={busy ? undefined : dl !== null ? dl * 0.9 : undefined} />}
          {faces && !busy && status && <div className="erase-loading retouch-status">{status}</div>}
        </div>
        <div className="portrait-sections">
          {SECTIONS.map(([id, label]) => (
            <button key={id} className={sec === id ? 'active' : ''} data-retouch-tab={id} onClick={() => (setSec(id), setOpenItem(null))}>
              {label}
            </button>
          ))}
          {/* «Remodelar» (body / any shape) is its own tool: what was done here is kept, then it opens */}
          <button
            data-retouch-tab="liquify"
            title="Deforma con el dedo o el ratón: empujar, girar, reducir, aumentar"
            onClick={() =>
              void (async () => {
                if (busy) return;
                if (hist.current.length) await apply();
                else onClose();
                openLiquify(clipId);
              })()
            }
          >
            Remodelar
          </button>
        </div>
        {sec === 'face' && (
          <div className="portrait-parts">
            {PARTS.map(([id, label]) => (
              <button key={id} className={part === id ? 'active' : ''} onClick={() => setPart(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        {compact ? (
          <>
            {/* phones: one slider for the picked item, the items in a row, its options under them */}
            <label className="portrait-slider">
              <b className="num">{val}</b>
              {sliderOf(ck, bi)}
            </label>
            <div className="portrait-items">
              {items.map(([k, label, , Icon]) => (
                <button key={k} className={`portrait-item ${k === ck ? 'active' : ''} ${valueOf(k) !== 0 ? 'on' : ''}`} data-item={k} onClick={() => (setPick((o) => ({ ...o, [key]: k })), k === 'auto' && auto === 0 && setAutoAmt(100))}>
                  <Icon size={24} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            {sec === 'makeup' && makeupOptions}
          </>
        ) : sec !== 'makeup' ? (
          // computers: every setting is a row with its own slider
          <div className="portrait-rows">
            {items.map(([k, label, b2, Icon]) => (
              <label key={k} className={`portrait-row ${valueOf(k) !== 0 ? 'on' : ''}`} data-item={k}>
                <span className="portrait-row-head">
                  <Icon size={16} />
                  <span>{label}</span>
                  <b className="num">{valueOf(k)}</b>
                </span>
                {sliderOf(k, b2)}
              </label>
            ))}
          </div>
        ) : detail ? (
          // a makeup product's own page
          <div className="mk-detail" data-testid="mk-detail">
            <button className="mk-back" onClick={() => (setOpenItem(null), detail[0] === 'paint' && setRing(null))}>
              <ChevronLeft size={18} /> <span>{detail[1]}</span>
            </button>
            <label className="portrait-slider mk-intensity">
              <span>Intensidad</span>
              {sliderOf(detail[0], detail[2])}
              <b className="num">{valueOf(detail[0])}</b>
            </label>
            {makeupOptions}
          </div>
        ) : (
          <div className="portrait-grid">
            {items.map(([k, label, , Icon]) => (
              <button key={k} className={`portrait-item ${valueOf(k) !== 0 ? 'on' : ''}`} data-item={k} onClick={() => openDetail(k)}>
                <Icon size={24} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
