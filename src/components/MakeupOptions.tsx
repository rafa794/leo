import { useEffect, useRef, useState } from 'react';
import { Ban, Brush, Eraser, Paintbrush, PenTool, Trash2, Undo2 } from 'lucide-react';
import EyeArtStudio, { type ArtTool } from './EyeArtStudio';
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
  type EyeGeo,
  type LashStyle,
  type LipLinerStyle,
  type LinerStyle,
  type LipFinish,
  type MakeupParams,
  type ShadowStyle,
} from '../lib/makeup';
import type { RetouchParams } from '../lib/faceRetouch';
import Range from './Range';
import { colorName } from '../lib/colorNames';

/** The products of the «Maquillaje» section, in the order makeup is put on. */
export type MakeupItem =
  | 'look' | 'foundation' | 'concealer' | 'contour' | 'highlight' | 'blush' | 'shadow' | 'liner' | 'eyeArt' | 'lashes'
  | 'lips' | 'lipLiner' | 'lipArt' | 'lenses' | 'shimmer' | 'brows' | 'paint';

/** The photo's own eye / mouth, zoomed, to draw on (made by the dialog): the picture and crop px → stroke space. */
export interface DrawPad {
  url: string;
  w: number;
  h: number;
  toSpace: (x: number, y: number) => [number, number];
  /** which eye it shows (strokes for «only this eye») */
  side?: 'right' | 'left';
  /** that eye's geometry in pad pixels (the guides are drawn with it) */
  geo?: EyeGeo;
  /** the other eye, live (the mirror of what you draw) */
  otherUrl?: string;
  /** draw on the other eye instead */
  swap?: () => void;
  /** a liner colour as the photo shows it (lit like the face: the live stroke = the photo's) */
  colour?: (hex: string) => string;
  /** «Nitidez IA»: the eye enlarged by the AI upscaler (off by default) */
  sharp?: boolean;
  setSharp?: (on: boolean) => void;
}

export interface Brush {
  color: string;
  size: 0 | 1 | 2;
  erase: boolean;
}

type Change = (fn: (o: RetouchParams) => RetouchParams, record?: boolean) => void;

const FOUNDATION = ['', '#f3d9c8', '#ecc8b0', '#e0b393', '#d4a17e', '#c48a65', '#a8704e', '#8a5639', '#6b3f28', '#4a2b1c'];
// real contour shades: cool taupes for light skin, warmer browns, deep ones for dark skin
const CONTOUR = ['#b39a8c', '#a88b7a', '#9a7b6a', '#8f7468', '#8b6a58', '#7d5a4b', '#7a6158', '#6e4b3a', '#5c3d30', '#4a3128', '#3d2a22', '#b08a70'];
// highlighters: champagne, pearl, gold, rose gold, pink, lilac, icy, peach, bronze, copper, opal, moonstone
const HIGHLIGHT = ['#f7e7ce', '#fff8f0', '#ffd98a', '#f4c2b0', '#ffd1dc', '#e9d5ff', '#eaf4ff', '#ffd3b0', '#e0a96d', '#d98c5f', '#f0e6ff', '#e8e4dc'];
export const BLUSH = ['#e8767c', '#f19a9a', '#f9a8d4', '#f472b6', '#fda4af', '#fb923c', '#fdba74', '#e11d48', '#c084fc', '#d97757', '#b9785f', '#ff8fab'];
const SHADOW = [
  '#8b5e83', '#b08470', '#a57a64', '#7a4a3a', '#9a5a2a', '#c9a48f', '#e7a9a0', '#c45b8a', '#5b2a4a', '#6d28d9', '#3b5bdb', '#1e3a8a',
  '#0f766e', '#4d7c0f', '#b8860b', '#d4af37', '#3f3f46', '#111111',
];
const LINER = ['#141414', '#3b2416', '#5a3a2a', '#1e3a8a', '#2563eb', '#0ea5e9', '#0f766e', '#16a34a', '#7c3aed', '#db2777', '#dc2626', '#f59e0b', '#d4af37', '#ffffff'];
const LASH = ['#121212', '#3b2416', '#1e3a8a', '#4c1d95'];
/** Lipstick shades by family (like a brand's range): nudes, pinks, reds, berries / plums, corals, browns, bold. */
export const LIP_FAMILIES: [string, string, string[]][] = [
  ['nude', 'Nude', ['#e3b5a4', '#d6a38c', '#c99383', '#c08a77', '#b8746a', '#a8705f', '#c98478', '#d4a08a', '#b98b82']],
  ['pink', 'Rosa', ['#f9a8d4', '#f4a6c0', '#f472b6', '#e8949a', '#f4a6a0', '#d9737a', '#e0356a', '#db2777', '#c25563', '#fb7185']],
  ['red', 'Rojo', ['#e11d48', '#dc2626', '#be123c', '#b0122f', '#9f1239', '#c81e3a', '#a3162b', '#7f1d1d']],
  ['berry', 'Frambuesa', ['#b4325a', '#9d2a52', '#8e4b6b', '#6b1a3a', '#5b1a2a', '#7a2048', '#4a1030', '#86325e']],
  ['coral', 'Coral', ['#fb7d6b', '#f0705a', '#ea580c', '#e06b4a', '#d97757', '#c2410c', '#ff8a65', '#f59e7a']],
  ['brown', 'Marrón', ['#9a5a45', '#8e5a4a', '#7c2d12', '#9a3412', '#6e3b2a', '#5a2e22', '#a16207', '#b45309']],
  ['bold', 'Atrevidos', ['#111111', '#2a1a1f', '#6b21a8', '#4c1d95', '#1e3a8a', '#0f766e', '#7c3aed', '#9ca3af', '#c0c0c8']],
];
export const LIPS = LIP_FAMILIES.flatMap(([, , c]) => c);
const LIP_LINER = ['', '#111111', '#2a1a1f', '#8b4a3c', '#6b2f2a', '#a0522d', '#5c1a1b', '#7a3b4a', '#9c5a5a', '#c27c6b', '#4a1c24', '#b0485a', '#d08a7a', '#3b1a14'];
export const LIP_LINER_STYLES: [LipLinerStyle, string][] = [['defined', 'Perfilado'], ['overline', 'Por fuera'], ['ombre', 'Degradado'], ['korean', 'Coreano'], ['soft', 'Difuminado']];
export const LENS = ['#4f86c6', '#6fa8dc', '#3d8b6d', '#7fb069', '#8a6a4a', '#b08850', '#9b7fc8', '#9aa5b1', '#c25b5b'];
const SHIMMER = ['#fff4d6', '#ffd27a', '#e5e7eb', '#ffd1e8', '#e9d5ff', '#bfdbfe'];
const PAINT = ['#c25563', '#9f1239', '#e8767c', '#f472b6', '#8b5e83', '#7a4a3a', '#d4af37', '#6d28d9', '#1e3a8a', '#0f766e', '#141414', '#ffffff'];

export const SHADOW_STYLES: [ShadowStyle, string][] = [['lid', 'Párpado'], ['gradient', 'Degradado'], ['smoky', 'Ahumado'], ['outer', 'Esquina'], ['wash', 'Suave']];
export const LINER_STYLES: [LinerStyle, string][] = [
  ['thin', 'Fino'], ['classic', 'Clásico'], ['thick', 'Grueso'], ['cat', 'Gatuno'], ['wing', 'Ala'], ['graphic', 'Gráfico'],
  ['smudge', 'Ahumado'], ['both', 'Arriba y abajo'], ['lower', 'Abajo'], ['puppy', 'Caído'], ['double', 'Doble'],
];
export const LASH_STYLES: [LashStyle, string][] = [['natural', 'Natural'], ['volume', 'Volumen'], ['long', 'Largas'], ['false', 'Postizas'], ['doll', 'Muñeca'], ['lower', 'Inferiores']];
const FINISHES: [LipFinish, string][] = [['matte', 'Mate'], ['satin', 'Satinado'], ['gloss', 'Brillo']];
const ART_WIDTHS = [0.012, 0.025, 0.045];

/** Amount a product gets when a colour / style is picked while it is still at 0. */
const START: Partial<Record<MakeupItem, number>> = {
  foundation: 0.5, contour: 0.5, highlight: 0.5, blush: 0.4, shadow: 0.6, liner: 0.9, lashes: 0.8, lips: 0.6, lenses: 0.6, shimmer: 0.5,
};

type ColourKey = 'lipLinerColor' | 'foundationColor' | 'contourColor' | 'highlightColor' | 'blushColor' | 'shadowColor' | 'linerColor' | 'lashColor' | 'lipsColor' | 'lensColor' | 'shimmerColor';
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
    const big = document.createElement('canvas');
    big.width = 300;
    big.height = 170;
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

/** «Dibujar delineado»: draw on the template eye; Leo puts the same lines on both eyes of the photo. */
function EyeArtPad({ p, change, color, width }: { p: RetouchParams; change: Change; color: string; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const strokes = p.eyeArtStrokes ?? [];
  useEffect(() => {
    const c = ref.current!;
    const W = (c.width = 560), H = (c.height = 300);
    const ctx = c.getContext('2d')!;
    const g = templateEye(W, H);
    drawTemplateEye(ctx, g, W, H, { lashes: !p.lashes });
    drawEyeVectors(ctx, g, { eyeArt: 1, eyeArtStrokes: strokes, lashes: p.lashes ? 0.6 : 0, lashStyle: p.lashStyle });
  }, [strokes, p.lashes, p.lashStyle]);
  const at = (e: React.PointerEvent) => {
    const c = ref.current!, r = c.getBoundingClientRect();
    const g = templateEye(c.width, c.height);
    return g.toEye(((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height);
  };
  return (
    <canvas
      ref={ref}
      className="mk-pad"
      data-testid="eye-art-pad"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drawing.current = true;
        const [u, y] = at(e);
        change((o) => ({ ...o, eyeArt: o.eyeArt || 1, eyeArtStrokes: [...(o.eyeArtStrokes ?? []), { c: color, w: width, pts: [u, y] }] }));
      }}
      onPointerMove={(e) => {
        if (!drawing.current) return;
        const [u, y] = at(e);
        change((o) => {
          const all = [...(o.eyeArtStrokes ?? [])];
          const last = all[all.length - 1];
          if (!last) return o;
          const n = last.pts.length;
          if (Math.hypot(u - last.pts[n - 2], y - last.pts[n - 1]) < 0.006) return o;
          all[all.length - 1] = { ...last, pts: [...last.pts, u, y] };
          return { ...o, eyeArtStrokes: all };
        }, false);
      }}
      onPointerUp={() => (drawing.current = false)}
      onPointerCancel={() => (drawing.current = false)}
    />
  );
}

type Props = Parameters<typeof MakeupCustom>[0];
/** Products with ready-made styles get «Estilos | Personalizar» (their own tab each, «Estilos» first). */
export function MakeupOptions(props: Props) {
  const { item, p, change, eyeThumbs = {} } = props;
  const [tabs, setTabs] = useState<Partial<Record<MakeupItem, 'styles' | 'custom'>>>({});
  const set = PRODUCT_STYLES[item];
  if (!set) return <MakeupCustom {...props} />;
  const tab = tabs[item] ?? 'styles';
  return (
    <>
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
  item, p, change, brush, setBrush, look, setLook, lookAmt, lookThumbs = {}, eyeThumbs = {}, pad,
}: {
  item: MakeupItem;
  p: RetouchParams;
  change: Change;
  brush: Brush;
  setBrush: (b: Brush) => void;
  look: string | null;
  setLook: (id: string) => void;
  lookAmt: number;
  /** each look drawn on the photo's face (data URLs), when ready */
  lookThumbs?: Record<string, string>;
  /** the photo's own eye with each style / lens colour (`liner:cat`, `lashes:volume`, `shadow:lid`, `lens:#hex`) */
  eyeThumbs?: Record<string, string>;
  /** «Dibujar delineado» / «Dibujar labios»: her eye / mouth to draw on */
  pad?: DrawPad | null;
}) {
  const [tool, setTool] = useState<ArtTool>({ kind: 'liquid', color: '#141414', width: 0.025, bothEyes: true, steady: 0.15, guide: null });
  const [studio, setStudio] = useState(false);
  const [lipTool, setLipTool] = useState<ArtTool>({ kind: 'lipstick', color: '#be123c', width: 0.06, bothEyes: true, steady: 0.15, guide: null });
  const [lookCat, setLookCat] = useState<LookCategory | 'all'>('all');
  const [lipFam, setLipFam] = useState<string>('all');
  const [artColor, setArtColor] = useState(LINER[0]);
  const [artWidth, setArtWidth] = useState(1);
  const start = (o: RetouchParams) => {
    const k = item as keyof RetouchParams;
    const v = START[item];
    return v && !(o[k] as number) ? { ...o, [k]: v } : o;
  };
  const base = COLOURS[item];
  // lips: only the picked family (all of them by default)
  const colours: typeof base =
    base && item === 'lips' && lipFam !== 'all' ? [base[0], LIP_FAMILIES.find((f) => f[0] === lipFam)?.[2] ?? base[1], base[2]] : base;
  const curColour = colours ? ((p[colours[0]] as string | undefined) ?? colours[2]) : '';
  const swatches = colours && (
    <>
    <div className="mk-label mk-colour-name">
      <span>Color</span> <b>{curColour ? colorName(curColour) : item === 'lipLiner' ? 'Tono del labial' : 'Tu tono'}</b>
    </div>
    <div className="retouch-colors" data-testid="mk-colors">
      {/* nothing at all: the product off (its amount back to 0) */}
      <button
        className={`mk-swatch ${!(p[item as keyof RetouchParams] as number) ? 'active' : ''}`}
        data-color="none"
        title="Sin maquillaje aquí"
        onClick={() => change((o) => ({ ...o, [item]: 0 }))}
      >
        <span className="mk-chip mk-chip-none">
          <Ban size={22} />
        </span>
      </button>
      {colours[1].map((c) => {
        const cur = (p[colours[0]] as string | undefined) ?? colours[2];
        return (
          <button
            key={c || 'auto'}
            className={`mk-swatch ${cur === c && (p[item as keyof RetouchParams] as number) > 0 ? 'active' : ''}`}
            data-color={c || 'auto'}
            title={c ? colorName(c) : item === 'lipLiner' ? 'El tono del labial, más intenso' : 'Tu tono (iguala la piel)'}
            onClick={() => change((o) => start({ ...o, [colours[0]]: c }))}
          >
            <ProductSwatch item={item} color={c} thumb={eyeThumbs[`lens:${c}`]} finish={p.lipFinish} auto={item === 'lipLiner' ? darker(p.lipsColor ?? '#c25563') : undefined} />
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
      return (
        <>
          <div className="mk-chips mk-cats">
            {([['all', 'Todos'], ...LOOK_CATEGORIES] as [LookCategory | 'all', string][]).map(([id, label]) => (
              <button key={id} className={lookCat === id ? 'active' : ''} onClick={() => setLookCat(id)}>
                {label}
              </button>
            ))}
          </div>
          <div className="mk-looks" data-testid="mk-looks">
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
        <>
          <div className="mk-tiles">
            {SHADOW_STYLES.map(([id, label]) => (
              <StyleTile key={id} thumb={eyeThumbs[`shadow:${id}`]} make={{ shadowOnly: id }} label={label} active={(p.shadowStyle ?? 'lid') === id} onClick={() => change((o) => start({ ...o, shadowStyle: id }))} />
            ))}
          </div>
          {swatches}
        </>
      );
    case 'liner':
      return (
        <>
          <div className="mk-tiles" data-testid="mk-liner-styles">
            {LINER_STYLES.map(([id, label]) => (
              <StyleTile key={id} thumb={eyeThumbs[`liner:${id}`]} make={{ liner: 1, linerStyle: id }} label={label} active={(p.linerStyle ?? 'classic') === id} onClick={() => change((o) => start({ ...o, linerStyle: id }))} />
            ))}
          </div>
          {swatches}
        </>
      );
    case 'lashes':
      return (
        <>
          <div className="mk-tiles">
            {LASH_STYLES.map(([id, label]) => (
              <StyleTile key={id} thumb={eyeThumbs[`lashes:${id}`]} make={{ lashes: 1, lashStyle: id }} label={label} active={(p.lashStyle ?? 'natural') === id} onClick={() => change((o) => start({ ...o, lashStyle: id }))} />
            ))}
          </div>
          {swatches}
        </>
      );
    case 'lipLiner':
      return (
        <>
          <div className="mk-tiles" data-testid="mk-lipliner-styles">
            {LIP_LINER_STYLES.map(([id, label]) => (
              <button key={id} className={`mk-tile ${(p.lipLinerStyle ?? 'defined') === id ? 'active' : ''}`} onClick={() => change((o) => ({ ...o, lipLinerStyle: id, lipLiner: o.lipLiner || 0.7 }))} title={label}>
                {eyeThumbs[`lipline:${id}`] ? <img src={eyeThumbs[`lipline:${id}`]} alt="" draggable={false} /> : <span className="mk-tile-ph" />}
                <span>{label}</span>
              </button>
            ))}
          </div>
          <label className="mk-spread">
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
          {swatches}
        </>
      );
    case 'lips':
      return (
          <>
          <div className="mk-label">Textura</div>
          {chips(FINISHES, 'lipFinish', p.lipFinish ?? 'satin')}
          <div className="mk-label">Colores</div>
          <div className="mk-chips mk-cats mk-fams">
            {[['all', 'Todos'] as [string, string], ...LIP_FAMILIES.map(([id, label]) => [id, label] as [string, string])].map(([id, label]) => (
              <button key={id} className={lipFam === id ? 'active' : ''} onClick={() => setLipFam(id)}>
                {label}
              </button>
            ))}
          </div>
          {/* «Borde»: a little inside the lip line ↔ a little over it (overlined, fuller lips) */}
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
          {swatches}
          </>
      );
    case 'eyeArt':
      return (
        <div className="mk-art">
          {pad ? (
            <>
              <span className="mk-hint">{tool.bothEyes ? 'Toca su ojo para dibujar en grande: Leo pone lo mismo en el otro, como en un espejo.' : 'Toca su ojo para dibujar en grande: solo en este ojo.'}</span>
              <button className="mk-pad mk-photo-pad mk-pad-open" data-testid="photo-pad" style={{ aspectRatio: `${pad.w} / ${pad.h}` }} onClick={() => setStudio(true)} title="Dibujar en grande">
                {pad.url && <img src={pad.url} alt="" draggable={false} />}
                <span className="mk-pad-cta">
                  <PenTool size={15} /> Dibujar
                </span>
              </button>
              {studio && <EyeArtStudio pad={pad} p={p} change={change} tool={tool} setTool={setTool} colors={LINER} guides={LINER_STYLES} onClose={() => setStudio(false)} />}
            </>
          ) : (
            <>
              <span className="mk-hint">Dibuja sobre el ojo: Leo pone las mismas líneas en los dos ojos de la foto.</span>
              <EyeArtPad p={p} change={change} color={tool.color} width={tool.width} />
            </>
          )}
          <div className="mk-chips">
            <button title="Quitar el último trazo" disabled={!p.eyeArtStrokes?.length} onClick={() => change((o) => ({ ...o, eyeArtStrokes: (o.eyeArtStrokes ?? []).slice(0, -1) }))}>
              <Undo2 size={15} />
            </button>
            <button title="Borrar el dibujo" disabled={!p.eyeArtStrokes?.length} onClick={() => change((o) => ({ ...o, eyeArtStrokes: [] }))}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>
      );
    case 'lipArt':
      return (
        <div className="mk-art">
          {pad ? (
            <>
              <span className="mk-hint">Toca su boca para pintarla en grande: pintalabios, gloss, perfilador…</span>
              <button className="mk-pad mk-photo-pad mk-pad-open" data-testid="photo-pad" style={{ aspectRatio: `${pad.w} / ${pad.h}` }} onClick={() => setStudio(true)} title="Pintar en grande">
                {pad.url && <img src={pad.url} alt="" draggable={false} />}
                <span className="mk-pad-cta">
                  <Paintbrush size={15} /> Pintar
                </span>
              </button>
              {studio && <EyeArtStudio lips pad={pad} p={p} change={change} tool={lipTool} setTool={setLipTool} colors={[...LIP_LINER.filter(Boolean), ...LIPS]} guides={[]} onClose={() => setStudio(false)} />}
            </>
          ) : (
            <p className="hint">Hace falta una cara en la foto.</p>
          )}
          <div className="mk-chips">
            <button title="Quitar el último trazo" disabled={!p.lipArtStrokes?.length} onClick={() => change((o) => ({ ...o, lipArtStrokes: (o.lipArtStrokes ?? []).slice(0, -1) }))}>
              <Undo2 size={15} />
            </button>
            <button title="Borrar el dibujo" disabled={!p.lipArtStrokes?.length} onClick={() => change((o) => ({ ...o, lipArtStrokes: [] }))}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>
      );
    case 'paint':
      return (
        <div className="mk-art">
          <span className="mk-hint">
            {brush.erase ? 'Pasa el borrador por donde sobre maquillaje.' : 'Pinta sobre la foto: el color toma la luz y la textura de la piel.'}
          </span>
          <div className="mk-chips">
            <button className={!brush.erase ? 'active' : ''} onClick={() => setBrush({ ...brush, erase: false })}>
              <Brush size={15} /> Pincel
            </button>
            <button className={brush.erase ? 'active' : ''} onClick={() => setBrush({ ...brush, erase: true })}>
              <Eraser size={15} /> Borrador
            </button>
            {['S', 'M', 'L'].map((l, i) => (
              <button key={l} className={brush.size === i ? 'active' : ''} onClick={() => setBrush({ ...brush, size: i as 0 | 1 | 2 })} title="Tamaño">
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
      return swatches || null;
  }
}

export { lookParams };
