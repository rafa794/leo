import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import GiftBow from './GiftBow';
import { Ban, Brush, Droplets, Eraser, GraduationCap, Hand, MoveHorizontal, Palette, Shapes, SlidersHorizontal, SunMedium, Trash2, Undo2 } from 'lucide-react';
import type { FacePad } from './FaceStudio';
import type { StudioTool } from '../lib/faceArt';
import CustomColours from './ColourPicker';
import {
  PRODUCT_STYLES,
  productStyleOn,
  LOOK_CATEGORIES,
  MAKEUP_LOOKS,
  type LookCategory,
  drawEyeVectors,
  drawTemplateEye,
  fillShape,
  lookParams,
  shadowBands,
  templateEye,
  type BrowStyle,
  type LashStyle,
  type LipLinerStyle,
  type LinerStyle,
  type LipFinish,
  type MakeupParams,
  type ShadowStyle,
} from '../lib/makeup';
import type { RetouchParams } from '../lib/faceRetouch';
import Range from './Range';
import { useCompact } from '../store/layout';
import { LayerHead, Tile, TileRow, ToolSlider } from '../mobile/Tiles';
import { colorName } from '../lib/colorNames';
import { newCanvas } from '../lib/canvas';

/** The products of the «Maquillaje» section, in the order makeup is put on. */
export type MakeupItem =
  | 'look' | 'faceArt' | 'foundation' | 'concealer' | 'contour' | 'highlight' | 'blush' | 'shadow' | 'liner' | 'lashes'
  | 'lips' | 'lipLiner' | 'lenses' | 'shimmer' | 'browMakeup' | 'brows' | 'paint';

/** The studio tool each product is painted with by hand («A mano» on its page). */
const ITEM_TOOL: Partial<Record<MakeupItem, StudioTool>> = {
  foundation: 'sponge', concealer: 'sponge', contour: 'angled', highlight: 'fan', blush: 'blush', shadow: 'shadow', liner: 'liquid',
  browMakeup: 'browPencil', lips: 'lipstick', lipLiner: 'lipLiner', shimmer: 'gems', // Purpurina by hand = «Cristales y brillos» (Rafa 26 dic 2026)
};

export interface Brush {
  color: string;
  /** 0…100, like every brush size slider (was S / M / L) */
  size: number;
  erase: boolean;
}

type Change = (fn: (o: RetouchParams) => RetouchParams, record?: boolean) => void;

const FOUNDATION = ['', '#f3d9c8', '#ecc8b0', '#e0b393', '#d4a17e', '#c48a65', '#a8704e', '#8a5639', '#6b3f28', '#4a2b1c'];
// real contour shades: cool taupes for light skin, warmer browns, deep ones for dark skin
const CONTOUR = ['#b39a8c', '#a88b7a', '#9a7b6a', '#8f7468', '#8b6a58', '#7d5a4b', '#7a6158', '#6e4b3a', '#5c3d30', '#4a3128', '#3d2a22', '#b08a70'];
// highlighters: champagne, pearl, gold, rose gold, pink, lilac, icy, peach, bronze, copper, opal, moonstone
const HIGHLIGHT = ['#f7e7ce', '#fff8f0', '#ffd98a', '#f4c2b0', '#ffd1dc', '#e9d5ff', '#eaf4ff', '#ffd3b0', '#e0a96d', '#d98c5f', '#f0e6ff', '#e8e4dc'];
const BLUSH = ['#e8767c', '#f19a9a', '#f9a8d4', '#f472b6', '#fda4af', '#fb923c', '#fdba74', '#e11d48', '#c084fc', '#d97757', '#b9785f', '#ff8fab'];
const SHADOW = [
  '#8b5e83', '#b08470', '#a57a64', '#7a4a3a', '#9a5a2a', '#c9a48f', '#e7a9a0', '#c45b8a', '#5b2a4a', '#6d28d9', '#3b5bdb', '#1e3a8a',
  '#0f766e', '#4d7c0f', '#b8860b', '#d4af37', '#3f3f46', '#111111',
];
const LINER = ['#141414', '#3b2416', '#5a3a2a', '#1e3a8a', '#2563eb', '#0ea5e9', '#0f766e', '#16a34a', '#7c3aed', '#db2777', '#dc2626', '#f59e0b', '#d4af37', '#ffffff'];
const LASH = ['#121212', '#3b2416', '#1e3a8a', '#4c1d95'];
/** Lipstick shades by family (like a brand's range): nudes, pinks, reds, berries / plums, corals, browns, bold. */
const LIP_FAMILIES: [string, string, string[]][] = [
  ['nude', 'Nude', ['#e3b5a4', '#d6a38c', '#c99383', '#c08a77', '#b8746a', '#a8705f', '#c98478', '#d4a08a', '#b98b82']],
  ['pink', 'Rosa', ['#f9a8d4', '#f4a6c0', '#f472b6', '#e8949a', '#f4a6a0', '#d9737a', '#e0356a', '#db2777', '#c25563', '#fb7185']],
  ['red', 'Rojo', ['#e11d48', '#dc2626', '#be123c', '#b0122f', '#9f1239', '#c81e3a', '#a3162b', '#7f1d1d']],
  ['berry', 'Frambuesa', ['#b4325a', '#9d2a52', '#8e4b6b', '#6b1a3a', '#5b1a2a', '#7a2048', '#4a1030', '#86325e']],
  ['coral', 'Coral', ['#fb7d6b', '#f0705a', '#ea580c', '#e06b4a', '#d97757', '#c2410c', '#ff8a65', '#f59e7a']],
  ['brown', 'Marrón', ['#9a5a45', '#8e5a4a', '#7c2d12', '#9a3412', '#6e3b2a', '#5a2e22', '#a16207', '#b45309']],
  ['bold', 'Atrevidos', ['#111111', '#2a1a1f', '#6b21a8', '#4c1d95', '#1e3a8a', '#0f766e', '#7c3aed', '#9ca3af', '#c0c0c8']],
];
const LIPS = LIP_FAMILIES.flatMap(([, , c]) => c);
const LIP_LINER = ['', '#111111', '#2a1a1f', '#8b4a3c', '#6b2f2a', '#a0522d', '#5c1a1b', '#7a3b4a', '#9c5a5a', '#c27c6b', '#4a1c24', '#b0485a', '#d08a7a', '#3b1a14'];
export const LIP_LINER_STYLES: [LipLinerStyle, string][] = [['defined', 'Perfilado'], ['overline', 'Por fuera'], ['ombre', 'Degradado'], ['korean', 'Coreano'], ['soft', 'Difuminado']];
// Lentillas: on phones this palette is the only row, so it holds the old styles' colours too (Avellana, Miel, Verde…)
export const LENS = ['#8e6b3e', '#b8860b', '#4d8c57', '#3d8b6d', '#7fb069', '#4f86c6', '#6fa8dc', '#2aa6a6', '#8a9aa8', '#9aa5b1', '#7c6bc4', '#9b7fc8', '#8a6a4a', '#b08850', '#3b2416', '#c25b5b'];
const SHIMMER = ['#fff4d6', '#ffd27a', '#e5e7eb', '#ffd1e8', '#e9d5ff', '#bfdbfe'];
// brows: blonde, light / dark brown, black, grey, taupe, auburn
const BROW = ['#b8925a', '#8a6240', '#4a3020', '#1c1714', '#8a8580', '#6b5a4c', '#7a3b22'];
const BROW_STYLES: [BrowStyle, string][] = [
  ['natural', 'Natural'], ['arched', 'Arqueada'], ['straight', 'Recta'], ['thick', 'Gruesa'], ['thin', 'Fina'], ['laminated', 'Laminada'], ['soft', 'Degradada'], ['defined', 'Definida'],
];
const PAINT = ['#c25563', '#9f1239', '#e8767c', '#f472b6', '#8b5e83', '#7a4a3a', '#d4af37', '#6d28d9', '#1e3a8a', '#0f766e', '#141414', '#ffffff'];

export const SHADOW_STYLES: [ShadowStyle, string][] = [['lid', 'Párpado'], ['gradient', 'Degradado'], ['smoky', 'Ahumado'], ['outer', 'Esquina'], ['wash', 'Suave']];
export const LINER_STYLES: [LinerStyle, string][] = [
  ['thin', 'Fino'], ['classic', 'Clásico'], ['thick', 'Grueso'], ['cat', 'Gatuno'], ['wing', 'Ala'], ['graphic', 'Gráfico'],
  ['smudge', 'Ahumado'], ['both', 'Arriba y abajo'], ['lower', 'Abajo'], ['puppy', 'Caído'], ['double', 'Doble'],
];
export const LASH_STYLES: [LashStyle, string][] = [['natural', 'Natural'], ['volume', 'Volumen'], ['long', 'Largas'], ['false', 'Postizas'], ['doll', 'Muñeca'], ['lower', 'Inferiores']];
const FINISHES: [LipFinish, string][] = [['matte', 'Mate'], ['satin', 'Satinado'], ['gloss', 'Brillo']];
const CONCEALER = ['#f6e2d3', '#f1d5bf', '#ead0b8', '#e2bf9f', '#d8ad88', '#c99a72', '#ffe9d6', '#fbe3c3'];
/** The full-face studio's colours per tool (the sponge gets her own skin tone first). */
export const STUDIO_PALETTES: Record<StudioTool, string[]> = {
  sponge: [...FOUNDATION.filter(Boolean), ...CONCEALER], blush: BLUSH, angled: CONTOUR, fan: HIGHLIGHT, shadow: SHADOW,
  browPencil: BROW, browPomade: BROW, finger: [], remover: [], liquid: LINER, kohl: LINER, gelLiner: LINER,
  lipstick: LIPS, lipBrush: LIPS, lipLiner: [...LIP_LINER.filter(Boolean), ...LIPS], gloss: ['#ffd9e0', '#f4a6c0', '#e8949a', '#ffffff', ...LIPS],
  // art tools: a list of colours = several mixed (splatter, gems) or a gradient along the stroke (paint)
  splatter: [
    '#ff2d95,#ffe600,#1fb6ff,#2ee86b,#ff9f1c,#ffffff', '#ff4fa3,#ffd400,#3ad1ff', '#ff4fa3,#b04dff,#3ad1ff', '#d1122f,#8f0b22,#ff3b3b',
    '#ffffff,#d9e6ff,#c7b8ff', '#ffd27a,#ffb000,#fff1c2', '#b8601e,#9a4a18,#c8783a', '#ff2d95', '#1fb6ff', '#2ee86b', '#ffe600', '#111111',
  ],
  paint: [
    '#ff2d95,#ff9f1c,#ffe600,#2ee86b,#1fb6ff,#8a5cff', '#ffb000,#ff5e3a,#d6246e,#7a2cbf', '#ff2bd6,#8a5cff,#00e5ff', '#1f6bff,#7fd4ff',
    '#2ee86b,#00e5ff', '#111111', '#ffffff', '#ff2bd6', '#00e5ff', '#ffe600', '#ff3b3b', '#8a5cff', '#2ee86b', '#4a2a1e',
  ],
  gems: ['#ffffff', '#e8f4ff,#bfe3ff,#ffffff', '#ffd27a,#fff1c2', '#ffd9a0,#ffffff', '#ffb3d9', '#c7b8ff', '#7fd4ff', '#ff3b5c', '#2ee86b', '#ffffff,#ffe9a8,#cfe8ff'],
};

/** Amount a product gets when a colour / style is picked while it is still at 0. */
const START: Partial<Record<MakeupItem, number>> = {
  foundation: 0.5, contour: 0.5, highlight: 0.5, blush: 0.4, shadow: 0.6, liner: 0.9, lashes: 0.8, lips: 0.6, lenses: 0.6, shimmer: 0.5, browMakeup: 0.7,
};

type ColourKey = 'browColor' | 'lipLinerColor' | 'foundationColor' | 'contourColor' | 'highlightColor' | 'blushColor' | 'shadowColor' | 'linerColor' | 'lashColor' | 'lipsColor' | 'lensColor' | 'shimmerColor';
const COLOURS: Partial<Record<MakeupItem, [ColourKey, string[], string]>> = {
  foundation: ['foundationColor', FOUNDATION, ''],
  contour: ['contourColor', CONTOUR, CONTOUR[0]],
  highlight: ['highlightColor', HIGHLIGHT, HIGHLIGHT[0]],
  blush: ['blushColor', BLUSH, BLUSH[0]],
  shadow: ['shadowColor', SHADOW, SHADOW[0]],
  liner: ['linerColor', LINER, LINER[0]],
  lashes: ['lashColor', LASH, LASH[0]],
  lips: ['lipsColor', LIPS, '#c25563'],
  lipLiner: ['lipLinerColor', LIP_LINER, ''],
  lenses: ['lensColor', LENS, LENS[0]],
  shimmer: ['shimmerColor', SHIMMER, SHIMMER[0]],
  browMakeup: ['browColor', ['', ...BROW], ''], // '' = her own brow colour
};

/** A colour 40 % darker (the lip liner that follows the lipstick). */
const darker = (hex: string) => {
  const n = parseInt(hex.replace('#', ''), 16);
  const f = (v: number) => Math.round(v * 0.6).toString(16).padStart(2, '0');
  return `#${f((n >> 16) & 255)}${f((n >> 8) & 255)}${f(n & 255)}`;
};

/** A lens colour shown on the template eye (cropped round the iris). */
function EyeSwatch({ iris, thumb }: { iris: string; thumb?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (thumb) return;
    const c = ref.current!;
    const W = (c.width = 128), H = (c.height = 128);
    const ctx = c.getContext('2d')!;
    const big = newCanvas(300, 170);
    const bctx = big.getContext('2d')!;
    const g = templateEye(300, 170);
    drawTemplateEye(bctx, g, 300, 170, { iris });
    const ic = { x: (0.52 + 0.25) * (300 / 1.7), y: 170 * 0.66 - 0.03 * (300 / 1.7) };
    const side = 300 / 1.7 * 0.62;
    ctx.drawImage(big, ic.x - side / 2, ic.y - side / 2, side, side, 0, 0, W, H);
  }, [iris, thumb]);
  return thumb ? <img src={thumb} alt="" draggable={false} className="mk-sw mk-eye-sw" /> : <canvas ref={ref} className="mk-sw mk-eye-sw" />;
}

/**
 * A colour as a big rounded square: the colour itself, bright, with a soft light on top (satin for highlighters,
 * shimmer and eyeshadow, a creamy shine for lipstick). Lenses show the template eye with that iris.
 */
function ProductSwatch({ item, color, thumb, finish: lipFinish, auto }: { item: MakeupItem; color: string; thumb?: string; finish?: LipFinish; auto?: string }) {
  if (!color && auto) return <span className="mk-chip mk-chip-a" style={{ ['--c' as string]: auto }}>A</span>; // follows the lipstick
  if (!color) return <span className="mk-chip mk-chip-auto">A</span>; // the skin's own tone
  if (item === 'lenses') return <EyeSwatch iris={color} thumb={thumb} />;
  const finish = item === 'highlight' || item === 'shimmer' || item === 'shadow' ? 'satin' : item === 'lips' ? `lip-${lipFinish ?? 'satin'}` : '';
  return <span className={`mk-chip ${finish}`} style={{ ['--c' as string]: color }} />;
}

/** A small picture of the template eye with one style on it (the tiles of Sombras / Delineado / Pestañas). */
function StyleTile({ make, label, active, onClick, thumb }: { make: MakeupParams & { shadowOnly?: ShadowStyle }; label: string; active: boolean; onClick: () => void; thumb?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (thumb) return;
    const c = ref.current!;
    const W = (c.width = 192), H = (c.height = 108);
    const ctx = c.getContext('2d')!;
    const g = templateEye(W, H);
    drawTemplateEye(ctx, g, W, H, { lashes: !make.lashes });
    if (make.shadowOnly) {
      // blended like the real thing: soft edges, multiplied onto the lid
      ctx.save();
      ctx.fillStyle = '#8b5e83';
      ctx.globalCompositeOperation = 'multiply';
      ctx.filter = `blur(${W * 0.018}px)`;
      for (const b of shadowBands(make.shadowOnly, g)) {
        ctx.globalAlpha = 0.32 * b.v;
        fillShape(ctx, g, b.pts);
      }
      ctx.restore();
      drawTemplateEye(ctx, g, W, H, { lashes: true, eyeOnly: true });
    }
    drawEyeVectors(ctx, g, make);
  }, [thumb]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <button className={`mk-tile ${active ? 'active' : ''}`} onClick={onClick} title={label}>
      {thumb ? <img src={thumb} alt="" draggable={false} /> : <canvas ref={ref} />}
      <span>{label}</span>
    </button>
  );
}

type Props = Parameters<typeof MakeupCustom>[0];
/** Products with ready-made styles get «Estilos | Personalizar» (their own tab each, «Estilos» first). */
export function MakeupOptions(props: Props) {
  const { item, p, change, eyeThumbs = {} } = props;
  const [tabs, setTabs] = useState<Partial<Record<MakeupItem, 'styles' | 'custom'>>>({});
  const compact = useCompact();
  const set = PRODUCT_STYLES[item];
  // the by-hand way of every product: the full-face studio with its tool in hand
  const tool = ITEM_TOOL[item];
  const byHand = tool && props.pad && props.openStudio && (
    <button className="mk-byhand" data-testid="mk-byhand" onClick={() => props.openStudio!(tool)} title="Abre su cara en grande con esta herramienta">
      <Hand size={15} /> Pintar a mano
    <GiftBow id="byhand" /></button>
  );
  const openHand = tool && props.pad && props.openStudio ? () => props.openStudio!(tool) : null;
  if (!set) return compact ? <HandCtx.Provider value={openHand}><MakeupCustom {...props} /></HandCtx.Provider> : <>{byHand}<MakeupCustom {...props} /></>;
  const tab = tabs[item] ?? 'styles';
  if (compact) {
    // phones (Rafa 26 dic 2026): no «Estilos / Personalizar»: row 1 = A mano · Ninguno · its ready-made styles (+ the
    // product's extra settings as tiles), row 2 = colours
    const presets = (
      <>
        <button className={`mk-tile ${!(Number(p[set.amount as keyof RetouchParams]) > 0) ? 'active' : ''}`} title="Sin maquillaje aquí" onClick={() => change((o) => ({ ...o, [set.amount]: 0 }))}>
          <span className="mk-tile-ph mk-tile-none"><Ban size={22} /></span>
          <span>Ninguno</span>
        </button>
        {set.styles.map((st) => (
          <button key={st.id} className={`mk-tile ${productStyleOn(item, st, p) ? 'active' : ''}`} data-style={st.id} title={st.label}
            onClick={() => change((o) => { const n: Record<string, unknown> = { ...o }; for (const k of set.keys) n[k] = undefined; return { ...n, ...st.p } as RetouchParams; })}>
            {eyeThumbs[`ps:${item}:${st.id}`] ? <img src={eyeThumbs[`ps:${item}:${st.id}`]} alt="" draggable={false} /> : <span className="mk-tile-ph" />}
            <span>{st.label}</span>
          </button>
        ))}
      </>
    );
    return <HandCtx.Provider value={openHand}><PresetCtx.Provider value={presets}><MakeupCustom {...props} /></PresetCtx.Provider></HandCtx.Provider>;
  }
  return (
    <>
      {byHand}
      <div className="mk-seg">
        <button className={tab === 'styles' ? 'active' : ''} onClick={() => setTabs({ ...tabs, [item]: 'styles' })}>
          Estilos
        </button>
        <button className={tab === 'custom' ? 'active' : ''} onClick={() => setTabs({ ...tabs, [item]: 'custom' })}>
          Personalizar
        </button>
      </div>
      {tab === 'styles' ? (
        <div className={`mk-tiles mk-lip-styles mk-styles-${item}`} data-testid={`mk-styles-${item}`}>
          {/* nothing at all: the product off */}
          <button className={`mk-tile ${!(Number(p[set.amount as keyof RetouchParams]) > 0) ? 'active' : ''}`} title="Sin maquillaje aquí" onClick={() => change((o) => ({ ...o, [set.amount]: 0 }))}>
            <span className="mk-tile-ph mk-tile-none">
              <Ban size={22} />
            </span>
            <span>Ninguno</span>
          </button>
          {set.styles.map((st) => (
            <button
              key={st.id}
              className={`mk-tile ${productStyleOn(item, st, p) ? 'active' : ''}`}
              data-style={st.id}
              onClick={() =>
                change((o) => {
                  const n: Record<string, unknown> = { ...o };
                  for (const k of set.keys) n[k] = undefined;
                  return { ...n, ...st.p } as RetouchParams;
                })
              }
              title={st.label}
            >
              {eyeThumbs[`ps:${item}:${st.id}`] ? <img src={eyeThumbs[`ps:${item}:${st.id}`]} alt="" draggable={false} /> : <span className="mk-tile-ph" />}
              <span>{st.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <MakeupCustom {...props} />
      )}
    </>
  );
}

function MakeupCustom({
  item, p, change, brush, setBrush, look, setLook, lookAmt, lookThumbs = {}, eyeThumbs = {}, pad, openStudio,
}: {
  item: MakeupItem;
  p: RetouchParams;
  change: Change;
  brush: Brush;
  setBrush: (b: Brush) => void;
  look: string | null;
  setLook: (id: string | null) => void;
  lookAmt: number;
  /** each look drawn on the photo's face (data URLs), when ready */
  lookThumbs?: Record<string, string>;
  /** the photo's own eye with each style / lens colour (`liner:cat`, `lashes:volume`, `shadow:lid`, `lens:#hex`) */
  eyeThumbs?: Record<string, string>;
  /** «Maquillar a mano»: her face, to open the full-face studio on */
  pad?: FacePad | null;
  /** opens the full-face studio (with a tool, or on the tutorial picker) */
  openStudio?: (tool?: StudioTool, tutorial?: boolean) => void;
}) {
  const phone = useCompact();
  const [lookCat, setLookCat] = useState<LookCategory | 'all'>('all');
  const compact = useCompact();
  const [catIn, setCatIn] = useState(false); // phones: the categories first, one opens its looks (Rafa 26 dic 2026)
  const [lipFam, setLipFam] = useState<string>('all');
  const start = (o: RetouchParams) => {
    const k = item as keyof RetouchParams;
    const v = START[item];
    return v && !(o[k] as number) ? { ...o, [k]: v } : o;
  };
  // «Ninguno»: the product off (its amount to 0), first in every list of styles
  const none = (key: keyof RetouchParams, cls = 'mk-tile') => (
    <button className={`${cls} ${!(Number(p[key]) > 0) ? 'active' : ''}`} title="Sin maquillaje aquí" onClick={() => change((o) => ({ ...o, [key]: 0 }))}>
      <span className="mk-tile-ph mk-tile-none">
        <Ban size={22} />
      </span>
      <span>Ninguno</span>
    </button>
  );
  const base = COLOURS[item];
  // lips: only the picked family (all of them by default)
  const colours: typeof base =
    base && item === 'lips' && lipFam !== 'all' ? [base[0], LIP_FAMILIES.find((f) => f[0] === lipFam)?.[2] ?? base[1], base[2]] : base;
  const curColour = colours ? ((p[colours[0]] as string | undefined) ?? colours[2]) : '';
  const swatches = colours && (
    <>
    <div className="mk-label mk-colour-name">
      <span>Color</span> <b>{curColour ? colorName(curColour) : item === 'lipLiner' ? 'Tono del labial' : item === 'browMakeup' ? 'Su color de cejas' : 'Tu tono'}</b>
    </div>
    <div className="retouch-colors" data-testid="mk-colors">
      {/* nothing at all: the product off (its amount back to 0) */}
      <button
        className={`${item === 'lenses' ? 'mk-tile' : 'mk-swatch'} ${!(p[item as keyof RetouchParams] as number) ? 'active' : ''}`}
        data-color="none"
        title="Sin maquillaje aquí"
        onClick={() => change((o) => ({ ...o, [item]: 0 }))}
      >
        {item === 'lenses' ? (
          <>
            <span className="mk-tile-ph mk-tile-none"><Ban size={22} /></span>
            <span>Ninguno</span>
          </>
        ) : (
          <span className="mk-chip mk-chip-none">
            <Ban size={22} />
          </span>
        )}
      </button>
      {colours[1].map((c) => {
        const cur = (p[colours[0]] as string | undefined) ?? colours[2];
        return (
          <button
            key={c || 'auto'}
            className={`${item === 'lenses' ? 'mk-tile' : 'mk-swatch'} ${cur === c && (p[item as keyof RetouchParams] as number) > 0 ? 'active' : ''}`}
            data-color={c || 'auto'}
            title={c ? colorName(c) : item === 'lipLiner' ? 'El tono del labial, más intenso' : item === 'browMakeup' ? 'Su propio color de cejas' : 'Tu tono (iguala la piel)'}
            onClick={() => change((o) => start({ ...o, [colours[0]]: c }))}
          >
            {item === 'lenses' ? (
              // Lentillas: its only row, so each colour is a style tile (the eye + its name), like every product's styles
              <>
                {eyeThumbs[`lens:${c}`] ? <img src={eyeThumbs[`lens:${c}`]} alt="" /> : <span className="mk-tile-ph" />}
                <span>{colorName(c)}</span>
              </>
            ) : (
              <ProductSwatch item={item} color={c} thumb={eyeThumbs[`lens:${c}`]} finish={p.lipFinish} auto={item === 'lipLiner' ? darker(p.lipsColor ?? '#c25563') : undefined} />
            )}
          </button>
        );
      })}
      {/* colours picked by hand before (this product) + «+» for any colour */}
      <CustomColours
        store={`mk.${item}`}
        current={(p[item as keyof RetouchParams] as number) > 0 ? curColour : undefined}
        onStart={() => change((o) => o)}
        onPick={(c, rec) => change((o) => start({ ...o, [colours[0]]: c }), rec)}
        cls="mk-swatch"
        swatch={(c) => <ProductSwatch item={item} color={c} finish={p.lipFinish} />}
      />
    </div>
    </>
  );
  const chips = (list: [LipFinish, string][], key: 'lipFinish', cur: LipFinish) => (
    <div className="mk-chips">
      {list.map(([id, label]) => (
        <button key={id} className={cur === id ? 'active' : ''} onClick={() => change((o) => start({ ...o, [key]: id }))}>
          {label}
        </button>
      ))}
    </div>
  );
  switch (item) {
    case 'look':
      if (compact && !catIn) {
        const thumbOf = (c: LookCategory | 'all') => lookThumbs[MAKEUP_LOOKS.find((l) => c === 'all' || l.cat === c)?.id ?? ''];
        return (
          <TileRow start>
            <Tile icon={<Ban />} label="Ninguno" on={!look} onClick={() => setLook(null)} />
            {([['all', 'Todos'], ...LOOK_CATEGORIES] as [LookCategory | 'all', string][]).map(([id, label]) => (
              <Tile key={id} icon={thumbOf(id) ? <img className="fit-cover m-tile-img" src={thumbOf(id)} alt="" draggable={false} /> : null} label={label} on={!!look && (id === 'all' ? false : MAKEUP_LOOKS.find((l) => l.id === look)?.cat === id)} onClick={() => (setLookCat(id), setCatIn(true))} />
            ))}
          </TileRow>
        );
      }
      return (
        <>
          {compact && <LayerHead title={lookCat === 'all' ? 'Todos' : LOOK_CATEGORIES.find((c) => c[0] === lookCat)?.[1] ?? ''} onBack={() => setCatIn(false)} />}
          <div className="mk-chips mk-cats" hidden={compact}>
            {([['all', 'Todos'], ...LOOK_CATEGORIES] as [LookCategory | 'all', string][]).map(([id, label]) => (
              <button key={id} className={lookCat === id ? 'active' : ''} onClick={() => setLookCat(id)}>
                {label}
              </button>
            ))}
          </div>
          <div className="mk-looks" data-testid="mk-looks">
            <button className={`mk-look ${!look ? 'active' : ''}`} title="Sin look" onClick={() => setLook(null)}>
              <i className="mk-tile-none">
                <Ban size={22} />
              </i>
              <span>Ninguno</span>
            </button>
            {MAKEUP_LOOKS.filter((l) => lookCat === 'all' || l.cat === lookCat).map((l) => (
              <button key={l.id} className={`mk-look ${look === l.id ? 'active' : ''}`} data-look={l.id} onClick={() => setLook(l.id)}>
                {lookThumbs[l.id] ? <img src={lookThumbs[l.id]} alt="" draggable={false} /> : <i style={{ background: l.dot }} />}
                <span>{l.label}</span>
              </button>
            ))}
            {look && lookAmt === 0 && <span className="mk-hint">Sube la intensidad para verlo.</span>}
          </div>
        </>
      );
    case 'shadow':
      return (
        <Drill groups={[
            ['style', 'Estilo', <Shapes />, (<><div className="mk-tiles">
            {none('shadow')}
            {SHADOW_STYLES.map(([id, label]) => (
              <StyleTile key={id} thumb={eyeThumbs[`shadow:${id}`]} make={{ shadowOnly: id }} label={label} active={Number(p.shadow) > 0 && (p.shadowStyle ?? 'lid') === id} onClick={() => change((o) => start({ ...o, shadowStyle: id }))} />
            ))}
          </div>
          </>)],
            ['color', 'Color', <Palette />, (<>{swatches}
        </>)]
          ]} />
      );
    case 'liner':
      return (
        <Drill groups={[
            ['style', 'Estilo', <Shapes />, (<><div className="mk-tiles" data-testid="mk-liner-styles">
            {none('liner')}
            {LINER_STYLES.map(([id, label]) => (
              <StyleTile key={id} thumb={eyeThumbs[`liner:${id}`]} make={{ liner: 1, linerStyle: id }} label={label} active={Number(p.liner) > 0 && (p.linerStyle ?? 'classic') === id} onClick={() => change((o) => start({ ...o, linerStyle: id }))} />
            ))}
          </div>
          </>)],
            ['color', 'Color', <Palette />, (<>{swatches}
        </>)]
          ]} />
      );
    case 'lashes':
      return (
        <Drill groups={[
            ['style', 'Estilo', <Shapes />, (<><div className="mk-tiles">
            {none('lashes')}
            {LASH_STYLES.map(([id, label]) => (
              <StyleTile key={id} thumb={eyeThumbs[`lashes:${id}`]} make={{ lashes: 1, lashStyle: id }} label={label} active={Number(p.lashes) > 0 && (p.lashStyle ?? 'natural') === id} onClick={() => change((o) => start({ ...o, lashStyle: id }))} />
            ))}
          </div>
          </>)],
            ['color', 'Color', <Palette />, (<>{swatches}
        </>)]
          ]} />
      );
    case 'lipLiner':
      return (
        <Drill groups={[
            ['style', 'Estilo', <Shapes />, (<><div className="mk-tiles" data-testid="mk-lipliner-styles">
            {none('lipLiner')}
            {LIP_LINER_STYLES.map(([id, label]) => (
              <button key={id} className={`mk-tile ${Number(p.lipLiner) > 0 && (p.lipLinerStyle ?? 'defined') === id ? 'active' : ''}`} onClick={() => change((o) => ({ ...o, lipLinerStyle: id, lipLiner: o.lipLiner || 0.7 }))} title={label}>
                {eyeThumbs[`lipline:${id}`] ? <img src={eyeThumbs[`lipline:${id}`]} alt="" draggable={false} /> : <span className="mk-tile-ph" />}
                <span>{label}</span>
              </button>
            ))}
          </div>
          </>)],
            ['width', 'Ancho', <MoveHorizontal />, (<><label className="mk-spread">
            <span>Grosor</span>
            <small>Fino</small>
            <Range
              min={0}
              max={100}
              value={Math.round((p.lipLinerWidth ?? 0.5) * 100)}
              onPointerDown={() => change((o) => o)}
              onChange={(e) => change((o) => ({ ...o, lipLinerWidth: Number(e.target.value) / 100 }), false)}
              onDoubleClick={() => change((o) => ({ ...o, lipLinerWidth: 0.5 }))}
            />
            <small>Ancho</small>
          </label>
          </>)],
            ['color', 'Color', <Palette />, (<>{swatches}
        </>)]
          ]} />
      );
    case 'lips':
      return (
          <Drill groups={[
            ['finish', 'Textura', <Droplets />, (<><div className="mk-label">Textura</div>
          {chips(FINISHES, 'lipFinish', p.lipFinish ?? 'satin')}
          </>)],
            ['color', 'Color', <Palette />, (<><div className="mk-label">Colores</div>
          <div className="mk-chips mk-cats mk-fams">
            {[['all', 'Todos'] as [string, string], ...LIP_FAMILIES.map(([id, label]) => [id, label] as [string, string])].map(([id, label]) => (
              <button key={id} className={lipFam === id ? 'active' : ''} onClick={() => setLipFam(id)}>
                {label}
              </button>
            ))}
          </div>
          {swatches}
          </>)],
            ['edge', 'Borde', <MoveHorizontal />, (<>{/* «Borde»: a little inside the lip line ↔ a little over it (overlined, fuller lips) */}
          <label className="mk-spread" title="Doble clic: justo en el borde">
            <span>Borde</span>
            <small>Dentro</small>
            <Range
              min={-100}
              max={100}
              value={Math.round((p.lipSpread ?? 0) * 100)}
              onPointerDown={() => change((o) => o)}
              onChange={(e) => {
                const v = Number(e.target.value);
                change((o) => ({ ...o, lipSpread: Math.abs(v) <= 5 ? 0 : v / 100 }), false);
              }}
              onDoubleClick={() => change((o) => ({ ...o, lipSpread: 0 }))}
            />
            <small>Fuera</small>
          </label>
          </>)]
          ]} />
      );
    case 'faceArt': {
      const n = (p.faceArtStrokes?.length ?? 0) + (p.eyeArtStrokes?.length ?? 0) + (p.lipArtStrokes?.length ?? 0);
      return (
        <div className="mk-art">
          {pad ? (
            <>
              <div className="mk-art-open">
                <button className="cta sm" data-testid="photo-pad" onClick={() => openStudio?.()} title="Su cara en grande: esponja, brochas, delineador, cejas, labios…">
                  <Brush size={16} /> Maquillar a mano
                <GiftBow id="byhand" /></button>
                <button className="mk-tut-open" data-testid="fs-tutorial" onClick={() => openStudio?.(undefined, true)} title="Escoge un look y te guiamos paso a paso sobre su cara">
                  <GraduationCap size={16} /> Tutorial
                </button>
              </div>
            </>
          ) : (
            <p className="hint">Hace falta una cara en la foto.</p>
          )}
          <div className="mk-chips">
            <button title="Quitar el último trazo" disabled={!p.faceArtStrokes?.length} onClick={() => change((o) => ({ ...o, faceArtStrokes: (o.faceArtStrokes ?? []).slice(0, -1) }))}>
              <Undo2 size={15} />
            </button>
            <button title="Quitar todo lo pintado a mano" disabled={!n} onClick={() => change((o) => ({ ...o, faceArtStrokes: [], eyeArtStrokes: [], lipArtStrokes: [] }))}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>
      );
    }
    case 'browMakeup':
      return (
        <Drill groups={[
            ['shape', 'Forma', <Shapes />, (<><div className="mk-label">Forma</div>
          <div className="mk-chips" data-testid="mk-brow-styles">
            {BROW_STYLES.map(([id, label]) => (
              <button key={id} className={(p.browStyle ?? 'natural') === id && (p.browMakeup ?? 0) > 0 ? 'active' : ''} onClick={() => change((o) => start({ ...o, browStyle: id }))}>
                {label}
              </button>
            ))}
          </div>
          </>)],
            ['color', 'Color', <Palette />, (<>{swatches}
          </>)],
            ['tone', 'Tono', <SunMedium />, (<>{!p.browColor && (
            <label className="mk-spread">
              <span>Tono</span>
              <small>Más oscura</small>
              <Range
                min={-100}
                max={100}
                value={Math.round((p.browTone ?? 0) * 100)}
                onPointerDown={() => change((o) => o)}
                onChange={(e) => change((o) => start({ ...o, browTone: Number(e.target.value) / 100 }), false)}
                onDoubleClick={() => change((o) => ({ ...o, browTone: 0 }))}
              />
              <small>Más clara</small>
            </label>
          )}
        </>)]
          ]} />
      );
    case 'paint':
      if (phone)
        // phones (Rafa 26 dic 2026): two rows like every product — the brush tools, then the colours; no help text
        return (
          <>
            <TileRow start>
              <Tile icon={<Brush />} label="Pincel" on={!brush.erase} onClick={() => setBrush({ ...brush, erase: false })} />
              <Tile icon={<Eraser />} label="Borrador" on={!!brush.erase} onClick={() => setBrush({ ...brush, erase: true })} />
              <Tile icon={<Trash2 />} label="Borrar todo" disabled={!p.paintStrokes?.length} onClick={() => change((o) => ({ ...o, paintStrokes: [] }))} />
            </TileRow>
            <ToolSlider label="Tamaño" value={brush.size} min={5} max={100} onChange={(v) => setBrush({ ...brush, size: v })} />
            {!brush.erase && (
              <div className="mk-row mk-paint-colours">
                <div className="retouch-colors">
                  {PAINT.map((c) => (
                    <button key={c} className={`te-swatch sm ${brush.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setBrush({ ...brush, color: c })} />
                  ))}
                  <CustomColours store="mk.paint" current={brush.color} onPick={(c) => setBrush({ ...brush, color: c })} cls="te-swatch sm" swatch={(c) => <i className="cp-fill" style={{ background: c }} />} />
                </div>
              </div>
            )}
          </>
        );
      return (
        <div className="mk-art">
          <div className="mk-chips">
            <button className={!brush.erase ? 'active' : ''} onClick={() => setBrush({ ...brush, erase: false })}>
              <Brush size={15} /> Pincel
            </button>
            <button className={brush.erase ? 'active' : ''} onClick={() => setBrush({ ...brush, erase: true })}>
              <Eraser size={15} /> Borrador
            </button>
            {['S', 'M', 'L'].map((l, i) => (
              <button key={l} className={Math.abs(brush.size - [20, 45, 85][i]) < 13 ? 'active' : ''} onClick={() => setBrush({ ...brush, size: [20, 45, 85][i] })} title="Tamaño">
                {l}
              </button>
            ))}
            <button title="Borrar lo pintado" disabled={!p.paintStrokes?.length} onClick={() => change((o) => ({ ...o, paintStrokes: [] }))}>
              <Trash2 size={15} />
            </button>
          </div>
          {!brush.erase && (
            <div className="retouch-colors">
              {PAINT.map((c) => (
                <button key={c} className={`te-swatch sm ${brush.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setBrush({ ...brush, color: c })} />
              ))}
              <CustomColours store="mk.paint" current={brush.color} onPick={(c) => setBrush({ ...brush, color: c })} cls="te-swatch sm" swatch={(c) => <i className="cp-fill" style={{ background: c }} />} />
            </div>
          )}
        </div>
      );
    default:
      // Lentillas / Purpurina: their styles were only colours, so phones show one row: Ninguno + every colour (Rafa 26 dic 2026).
      // A product with styles and no colours (Corrector): the common row 1 (A mano · Ninguno · styles)
      return swatches ? <Drill groups={[['color', 'Color', <Palette />, swatches]]} oneRow={item === 'lenses' || item === 'shimmer'} /> : <Drill groups={[]} />;
  }
}

export { lookParams };

/**
 * A product's option groups (Estilo, Color, Borde…). Phones (Rafa 26 dic 2026, replaces «Más / Menos»): ONE row of
 * tiles, one per group; a tile opens its own «✕ name ✓» panel with that group alone. Computers: every group, as before.
 * Shared by every Maquillaje category (docs/agents/shared-components.md).
 */
/** «A mano» for products without ready-made styles: Drill adds it as the row's last tile */
const HandCtx = createContext<(() => void) | null>(null);
/** a product's ready-made styles (Ninguno first), shown in row 1 on phones */
const PresetCtx = createContext<ReactNode>(null);

function Drill({ groups, oneRow = false }: { groups: [string, string, ReactNode, ReactNode][]; oneRow?: boolean }) {
  const compact = useCompact();
  const hand = useContext(HandCtx);
  const [open, setOpen] = useState<string | null>(null);
  if (!compact) return <>{groups.map(([id, , , node]) => <Fragment key={id}>{node}</Fragment>)}</>;
  // oneRow: the styles were only colours (Lentillas, Purpurina): no styles row, the colour row (with its Ninguno) alone
  const presetCtx = useContext(PresetCtx);
  const preset = oneRow ? null : presetCtx;
  const g = groups.find((x) => x[0] === open);
  if (g)
    return (
      <div className="mk-drill-open">
        <LayerHead title={g[1]} onBack={() => setOpen(null)} />
        {g[3]}
      </div>
    );
  // phones (Rafa 26 dic 2026): at most two rows — row 1 = A mano · (Ninguno + styles) · extra settings as tiles,
  // row 2 = colours; a product with no styles: A mano starts the colour row
  const colour = groups.find((x) => x[0] === 'color');
  const main = preset ?? (groups[0] && groups[0][0] !== 'color' ? groups[0][3] : null);
  const extras = groups.filter((x) => x !== colour && (preset || x !== groups[0]));
  const handTile = hand && (
    <button className="mk-tile mk-hand" data-testid="mk-byhand" onClick={hand} title="Pinta este producto a mano">
      <span className="mk-tile-ph"><Hand size={22} /></span>
      <span>A mano</span>
    </button>
  );
  const extraTiles = extras.map(([id, label, icon]) => (
    <button key={id} className="mk-tile mk-extra" onClick={() => setOpen(id)} title={label}>
      <span className="mk-tile-ph">{icon}</span>
      <span>{label}</span>
    </button>
  ));
  return (
    <>
      {(main || extraTiles.length > 0) && <div className="mk-row">{handTile}{main}{extraTiles}</div>}
      {/* row 1 already has its «Ninguno»: the colour row doesn't repeat it (Rafa 26 dic 2026) */}
      {colour && <div className={`mk-row${main ? ' mk-row-onenone' : ''}`}>{!main && !extraTiles.length && handTile}{colour[3]}</div>}
    </>
  );
}
