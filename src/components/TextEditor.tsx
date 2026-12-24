import { ColourButton } from './ColourPicker';
import { CaptionStylePanel } from './CaptionLooks';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlignCenter, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignLeft, AlignRight, AlignStartHorizontal,
  AlignStartVertical, Ban, Bold, ChevronDown, Italic, Check, PenLine, Pipette, Search, Star, Trash2, Underline,
} from 'lucide-react';
import { DEFAULT_TEXT_STYLE, useEditor } from '../store/editor';
import { usePrefs } from '../store/prefs';
import { player } from '../lib/player';
import { FONT_CATS, FONTS, loadFont } from '../lib/fonts';
import { MyFonts, MINE_CAT } from './MyFonts';
import { openHandFont } from './HandFontEditor';
import { TEXT_TRANSFORM_KEYS, valueAt } from '../lib/keyframes';
import {
  ANIM_DEFAULT_DUR, ANIMS, BUBBLES, EFFECT_CATS, TEXT_EFFECTS, TEXT_TEMPLATES, effectInfo, effectLabel, effectsIn, isLight, QUICK_STYLES, SWATCHES, TEMPLATE_CATS, templatesIn, textAnims, type AnimKind,
  type TextTemplate,
} from '../lib/textStyles';
import { drawText, sampleClip, textBox } from '../lib/textDraw';
import { deletePreset, toggleFav, useTextFavs, savePreset } from '../lib/textPresets';
import type { TextClip, TextStyle } from '../types';
import { dropTextFrames, textFrames, textThumb, useFontTick } from './textThumbs';
import AnimatedThumb from './AnimatedThumb';
import LiveTextThumb from './LiveTextThumb';
import { Group, KeyBtns, Prop } from './MediaInspector';
import Range from './Range';
import TrackPanel from './TrackPanel';
import TtsPanel from './TtsPanel';
import { t as tr } from '../i18n';
import { CAPS, isLineKind, SHAPES } from '../lib/shapes';
import type { ShapeCap, ShapeStyle } from '../types';

/**
 * The text editor, laid out like CapCut.
 *  - Computers (right panel): Texto · Animación · Seguimiento · Texto a voz; Texto = Básico · Burbuja · Efectos.
 *  - Phones (bottom sheet): the text on top, then Plantillas · Fuentes · Estilos · Efectos · Animaciones · Burbujas ·
 *    Seguimiento · Voz.
 * Every look is drawn by lib/textDraw.ts; numbers and colours have keyframes (◆) like CapCut.
 */

type Main = 'text' | 'anim' | 'track' | 'tts';
type Sub = 'basic' | 'bubble' | 'effects';
export type TextTab = 'captions' | 'templates' | 'mine' | 'fonts' | 'style' | 'effects' | 'anim' | 'bubbles' | 'track' | 'tts';
let lastMain: Main = 'text';
let lastSub: Sub = 'basic';
let lastPhone: TextTab = 'style';
let lastAnim: AnimKind = 'in';
let lastFontCat = FONT_CATS[0];
let lastEffectCat = EFFECT_CATS[0];
let lastTemplateCat = TEMPLATE_CATS[0];

type SetStyle = (patch: Partial<TextStyle>, commit?: boolean) => void;
const useSetStyle = (clip: TextClip): SetStyle => {
  const updateClip = useEditor((s) => s.updateClip);
  return (patch, commit = false) => updateClip(clip.id, { style: { ...clip.style, ...patch } }, commit);
};

/* =================== small pieces =================== */

function Slider(props: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void; id?: string }) {
  const { label, value, min, max, step = 1, unit = '', onChange, id } = props;
  const checkpoint = useEditor((s) => s.checkpoint);
  return (
    <div className="field te-slider" data-slider={id}>
      <label>
        {label} <b>{`${Math.round(value * 10) / 10}${unit}`}</b>
      </label>
      <Range min={min} max={max} step={step} value={value} onPointerDown={checkpoint} onKeyDown={checkpoint} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

const hexNum = (h: string) => parseInt(h.replace('#', ''), 16);

/** A row of colour swatches + any colour. With `path` it's keyframe-aware (a ◆ appears); `none` adds "Ninguno". */
export function Colors({ value, onPick, none, id }: { value: string | undefined; onPick: (c: string | undefined, commit: boolean) => void; none?: boolean; id?: string }) {
  const checkpoint = useEditor((s) => s.checkpoint);
  const v = value?.toLowerCase();
  return (
    <div className="te-colors" data-colors={id}>
      {none && (
        <button className={`te-swatch none ${!value ? 'active' : ''}`} title="Ninguno" onClick={() => onPick(undefined, true)}>
          <Ban size={16} />
        </button>
      )}
      <ColourButton className="te-swatch picker" title="Elegir otro color" value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'} onStart={checkpoint} onChange={(c) => onPick(c, false)}>
        <Pipette size={15} />
      </ColourButton>
      {SWATCHES.map((c) => (
        <button key={c} className={`te-swatch ${v === c ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => onPick(c, true)} />
      ))}
    </div>
  );
}

/** A colour of the text with its ◆ (animated colours change smoothly between keyframes). */
function ColorProp({ clip, path, label, id }: { clip: TextClip; path: string; label?: string; id?: string }) {
  const time = useEditor((s) => (clip.keyframes?.[path]?.length ? s.time : 0));
  const store = useEditor.getState();
  const n = valueAt(clip, path, time);
  const hex = `#${n.toString(16).padStart(6, '0')}`;
  return (
    <div className="te-colorprop">
      {label && (
        <div className="prop-head">
          <span>{label}</span>
          <KeyBtns clip={clip} paths={[path]} />
        </div>
      )}
      <Colors id={id} value={hex} onPick={(c, commit) => c && store.setValues(clip.id, { [path]: hexNum(c) }, commit)} />
    </div>
  );
}

function FavStar({ id }: { id: string }) {
  const on = useTextFavs((s) => s.favs.includes(id));
  return (
    <span
      className={`te-fav ${on ? 'on' : ''}`}
      role="button"
      title={on ? 'Quitar de Tuyos' : 'Guardar en Tuyos'}
      onClick={(e) => {
        e.stopPropagation();
        toggleFav(id);
      }}
    >
      <Star size={12} fill={on ? 'currentColor' : 'none'} />
    </span>
  );
}

/** A text look drawn live on the tile (phones, item 31): square, animated while on screen. */
type LiveLook = { text: string; style: Partial<TextStyle>; anim?: TextClip['anim'] };

export function Tile({ img, lazy, anim, live, label, active, onClick, id, fav, children, wide }: { img?: string; /** drawn only on screen (long galleries) */ lazy?: () => string; /** animated while on screen */ anim?: { make: () => string[]; drop: () => void }; live?: LiveLook; label?: string; active?: boolean; onClick: () => void; id?: string; fav?: string; children?: ReactNode; wide?: boolean }) {
  return (
    <button className={`te-tile ${active ? 'active' : ''} ${wide ? 'wide' : ''}`} data-tile={id} onClick={onClick} title={label}>
      <span className="te-tile-pic">
        {live ? <LiveTextThumb {...live} /> : lazy || anim ? <AnimatedThumb still={img ?? lazy} make={anim?.make} drop={anim?.drop} className="te-at" /> : img ? <img src={img} alt="" draggable={false} /> : children}
        {fav && <FavStar id={fav} />}
      </span>
      {label && <span className="te-tile-name ellipsis">{label}</span>}
    </button>
  );
}

/** The text itself. A text just added shows its sample selected: typing replaces it. */
function TextBox({ clip, rows = 3, focus = true }: { clip: TextClip; rows?: number; /** phones: no keyboard over the templates until you tap the box */ focus?: boolean }) {
  const updateClip = useEditor((s) => s.updateClip);
  const checkpoint = useEditor((s) => s.checkpoint);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!clip.placeholder || !focus) return;
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);
  return (
    <textarea
      ref={ref}
      className="input te-input"
      rows={rows}
      translate="no"
      value={clip.text}
      data-testid="text-input"
      onFocus={(e) => {
        checkpoint();
        if (clip.placeholder) e.target.select();
      }}
      onChange={(e) => updateClip(clip.id, { text: e.target.value, placeholder: undefined }, false)}
      placeholder={tr('Escribe aquí')}
    />
  );
}

/* =================== fonts =================== */

function FontList({ clip, onPicked }: { clip: TextClip; onPicked?: () => void }) {
  const set = useSetStyle(clip);
  const [cat, setCat0] = useState(lastFontCat);
  const setCat = (c: string) => setCat0((lastFontCat = c));
  const [q, setQ] = useState('');
  const shown = q ? FONTS.filter((f) => f.family.toLowerCase().includes(q.toLowerCase())) : FONTS.filter((f) => f.cat === cat);
  // the fonts on show load together, so their names appear in their own letters
  useEffect(() => {
    for (const f of shown) void loadFont(f.family, false, f.family);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat, q]);
  return (
    <>
      <div className="te-search">
        <Search size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Buscar fuentes')} />
      </div>
      {!q && (
        <div className="chips look-cats">
          {[MINE_CAT, ...FONT_CATS].map((c) => (
            <button key={c} className={`chip ${c === cat ? 'active' : ''}`} data-font-cat={c} onClick={() => setCat(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
      {!q && cat === MINE_CAT ? (
        <MyFonts clip={clip} onPick={(family) => (set({ fontFamily: family }, true), onPicked?.())} />
      ) : (
      <div className="te-fonts">
        {shown.map((f) => (
          <button
            key={f.id}
            className={`te-font ${clip.style.fontFamily === f.family ? 'active' : ''}`}
            data-font={f.family}
            style={{ fontFamily: `"${f.family}", sans-serif` }}
            translate="no"
            onClick={() => {
              void loadFont(f.family, clip.style.bold, clip.text);
              set({ fontFamily: f.family }, true);
              onPicked?.();
            }}
          >
            {f.family}
          </button>
        ))}
      </div>
      )}
    </>
  );
}

/** "Fuente": a button showing the font in its own letters; opens the list. */
function FontSelect({ clip }: { clip: TextClip }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', h, true);
    return () => window.removeEventListener('pointerdown', h, true);
  }, [open]);
  return (
    <div className="te-fontselect" ref={wrap}>
      <button className="te-fontbtn" data-testid="font-select" style={{ fontFamily: `"${clip.style.fontFamily}", sans-serif` }} translate="no" onClick={() => setOpen(!open)}>
        <span>{clip.style.fontFamily}</span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="te-fontpop">
          <FontList clip={clip} onPicked={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

/* =================== Básico =================== */

function Row({ label, children, right }: { label: string; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="te-row">
      <span className="te-row-label">{label}</span>
      <div className="te-row-body">{children}</div>
      {right}
    </div>
  );
}

function FormatButtons({ clip }: { clip: TextClip }) {
  const set = useSetStyle(clip);
  const s = clip.style;
  return (
    <div className="te-format">
      <button className={`icon-btn ${s.bold ? 'active' : ''}`} data-format="bold" title="Negrita" onClick={() => set({ bold: !s.bold }, true)}>
        <Bold size={17} />
      </button>
      <button className={`icon-btn ${s.underline ? 'active' : ''}`} data-format="underline" title="Subrayado" onClick={() => set({ underline: !s.underline }, true)}>
        <Underline size={17} />
      </button>
      <button className={`icon-btn ${s.italic ? 'active' : ''}`} data-format="italic" title="Cursiva" onClick={() => set({ italic: !s.italic }, true)}>
        <Italic size={17} />
      </button>
    </div>
  );
}

function CaseButtons({ clip }: { clip: TextClip }) {
  const set = useSetStyle(clip);
  const cur = clip.style.case ?? (clip.style.uppercase ? 'upper' : undefined);
  const pick = (c: TextStyle['case']) => set({ case: cur === c ? undefined : c, uppercase: false }, true);
  return (
    <div className="te-seg">
      {(
        [
          ['upper', 'TT', 'Todo en mayúsculas'],
          ['lower', 'tt', 'Todo en minúsculas'],
          ['title', 'Tt', 'Mayúscula al empezar cada palabra'],
        ] as const
      ).map(([c, label, title]) => (
        <button key={c} className={cur === c ? 'active' : ''} data-case={c} title={title} translate="no" onClick={() => pick(c)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function AlignButtons({ clip }: { clip: TextClip }) {
  const set = useSetStyle(clip);
  return (
    <div className="te-seg">
      {(
        [
          ['left', <AlignLeft size={16} key="l" />, 'Alinear a la izquierda'],
          ['center', <AlignCenter size={16} key="c" />, 'Centrar'],
          ['right', <AlignRight size={16} key="r" />, 'Alinear a la derecha'],
        ] as const
      ).map(([a, icon, title]) => (
        <button key={a} className={clip.style.align === a ? 'active' : ''} title={title} onClick={() => set({ align: a }, true)}>
          {icon}
        </button>
      ))}
    </div>
  );
}

/** Two small number boxes: spacing between letters / lines. */
function NumBox({ value, onChange, title }: { value: number; onChange: (v: number) => void; title: string }) {
  const checkpoint = useEditor((s) => s.checkpoint);
  const [text, setText] = useState<string | null>(null);
  return (
    <span className="num" title={title}>
      <input
        value={text ?? String(Math.round(value))}
        onFocus={(e) => {
          checkpoint();
          setText(String(Math.round(value)));
          e.target.select();
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = Number(String(text).replace(',', '.'));
          if (text !== null && isFinite(n)) onChange(n);
          setText(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(value + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
            setText(null);
          }
        }}
      />
    </span>
  );
}

function QuickStyles({ clip }: { clip: TextClip }) {
  const set = useSetStyle(clip);
  const s = clip.style;
  return (
    <div className="te-quick">
      <button className="te-quick-btn none" title="Sin estilo" onClick={() => set(QUICK_STYLES[0], true)}>
        <Ban size={18} />
      </button>
      {QUICK_STYLES.slice(1).map((q, i) => (
        <button key={i} className="te-quick-btn" data-quick={i + 1} onClick={() => set(q, true)}>
          <img src={textThumb('Aa', { ...s, ...q, curve: 0, rotation: 0, letterSpacing: 0, deco: undefined, fontFamily: 'Montserrat', bold: true, italic: false, scale: 1 }, 64, 48, 0.62)} alt="" draggable={false} />
        </button>
      ))}
    </div>
  );
}

/** Snap the text to an edge / the centre of the picture (like CapCut's align buttons). */
function placeText(clip: TextClip, where: 'l' | 'cx' | 'r' | 't' | 'cy' | 'b') {
  const st = useEditor.getState();
  const { width: W, height: H } = st.settings;
  const box = textBox(clip, W, H, st.time);
  const m = 0.03; // a small margin from the edge
  const v: Record<string, number> = {};
  if (where === 'l') v['style.x'] = box.w / 2 / W + m;
  if (where === 'cx') v['style.x'] = 0.5;
  if (where === 'r') v['style.x'] = 1 - box.w / 2 / W - m;
  if (where === 't') v['style.y'] = box.h / 2 / H + m;
  if (where === 'cy') v['style.y'] = 0.5;
  if (where === 'b') v['style.y'] = 1 - box.h / 2 / H - m;
  st.setValues(clip.id, v);
}

function Basic({ clip, phone = false }: { clip: TextClip; phone?: boolean }) {
  const set = useSetStyle(clip);
  const store = useEditor.getState();
  const s = clip.style;
  const [saving, setSaving] = useState<string | null>(null);
  const time = useEditor((st) => (clip.keyframes ? st.time : 0));
  const live = (path: string) => valueAt(clip, path, time);
  return (
    <div className="te-basic">
      {!phone && <TextBox clip={clip} />}
      {!phone && (
        <Row label="Fuente">
          <FontSelect clip={clip} />
        </Row>
      )}
      <Prop clip={clip} path="style.fontSize" label={tr('Tamaño de la fuente')} min={0.01} max={0.4} scale={1000} />
      <Row label="Diseño">
        <FormatButtons clip={clip} />
      </Row>
      <Row label="May./min.">
        <CaseButtons clip={clip} />
      </Row>
      <ColorProp clip={clip} path="style.color" label={tr('Color')} id="text" />
      <Row label="Carácter" right={<span className="te-row-gap" />}>
        <NumBox title="Espacio entre letras" value={live('style.letterSpacing') * 100} onChange={(v) => store.setValues(clip.id, { 'style.letterSpacing': Math.max(-20, Math.min(100, v)) / 100 })} />
        <span className="te-row-label inline">{tr('Línea')}</span>
        <NumBox title="Espacio entre líneas" value={(live('style.lineHeight') - 1.15) * 100} onChange={(v) => store.setValues(clip.id, { 'style.lineHeight': Math.max(0.6, Math.min(3, 1.15 + v / 100)) })} />
      </Row>
      <Row label="Alineación">
        <AlignButtons clip={clip} />
      </Row>
      <div className="te-sub-title">{tr('Estilo preestablecido')}</div>
      <QuickStyles clip={clip} />

      <Group
        id="transform"
        title={tr('Transformación')}
        clip={clip}
        paths={TEXT_TRANSFORM_KEYS}
        onReset={() => store.updateClip(clip.id, { style: { ...s, scale: 1, rotation: 0, x: 0.5, y: 0.5 }, keyframes: stripKeys(clip, TEXT_TRANSFORM_KEYS) })}
      >
        <Prop clip={clip} path="style.scale" label={tr('Escala')} min={0.05} max={5} scale={100} unit="%" log typeMax={20} />
        <div className="row">
          <Prop clip={clip} path="style.x" label="X" min={-0.5} max={1.5} scale={100} unit="%" />
          <Prop clip={clip} path="style.y" label="Y" min={-0.5} max={1.5} scale={100} unit="%" />
        </div>
        <Prop clip={clip} path="style.rotation" label={tr('Rotación')} min={-180} max={180} unit="°" />
        <div className="te-seg te-place">
          {(
            [
              ['l', AlignStartVertical, 'Pegar a la izquierda'],
              ['cx', AlignCenterVertical, 'Centrar en horizontal'],
              ['r', AlignEndVertical, 'Pegar a la derecha'],
              ['t', AlignStartHorizontal, 'Pegar arriba'],
              ['cy', AlignCenterHorizontal, 'Centrar en vertical'],
              ['b', AlignEndHorizontal, 'Pegar abajo'],
            ] as const
          ).map(([w, Icon, title]) => (
            <button key={w} title={title} data-place={w} onClick={() => placeText(clip, w)}>
              <Icon size={15} />
            </button>
          ))}
        </div>
      </Group>
      <Group id="blend" title={tr('Mezcla')} clip={clip} paths={['style.opacity']}>
        <Prop clip={clip} path="style.opacity" label={tr('Opacidad')} min={0} max={1} scale={100} unit="%" keys={false} />
      </Group>
      <Group
        id="stroke"
        title={tr('Trazo')}
        clip={clip}
        paths={['style.strokeColor', 'style.strokeWidth']}
        toggle={{ on: s.strokeWidth > 0, set: (on) => set({ strokeWidth: on ? 0.12 : 0 }, true) }}
      >
        <ColorProp clip={clip} path="style.strokeColor" id="stroke" />
        <Prop clip={clip} path="style.strokeWidth" label={tr('Grosor')} min={0.01} max={0.5} scale={100} keys={false} />
      </Group>
      <Group
        id="bg"
        title={tr('Fondo')}
        clip={clip}
        paths={['style.background', 'style.bgOpacity']}
        toggle={{ on: !!s.background, set: (on) => set({ background: on ? '#000000' : '', bgOpacity: s.bgOpacity ?? 0.8 }, true) }}
      >
        <ColorProp clip={clip} path="style.background" id="bg" />
        <Prop clip={clip} path="style.bgOpacity" label={tr('Opacidad')} min={0} max={1} scale={100} unit="%" keys={false} />
        <Prop clip={clip} path="style.bgRadius" label={tr('Redondez')} min={0} max={1} scale={100} keys={false} />
      </Group>
      <Group
        id="shadow"
        title={tr('Sombra')}
        clip={clip}
        paths={['style.shadowColor', 'style.shadowBlur', 'style.shadowDist', 'style.shadowAngle']}
        toggle={{ on: !!s.shadow, set: (on) => set({ shadow: on }, true) }}
      >
        <ColorProp clip={clip} path="style.shadowColor" id="shadow" />
        <Prop clip={clip} path="style.shadowBlur" label={tr('Desenfoque')} min={0} max={1} scale={100} keys={false} />
        <Prop clip={clip} path="style.shadowDist" label={tr('Distancia')} min={0} max={0.5} scale={100} keys={false} />
        <Prop clip={clip} path="style.shadowAngle" label={tr('Ángulo')} min={0} max={359} unit="°" keys={false} />
      </Group>
      <Group
        id="glow"
        title={tr('Resplandor')}
        clip={clip}
        paths={['style.glowColor', 'style.glow']}
        toggle={{ on: (s.glow ?? 0) > 0, set: (on) => set({ glow: on ? 0.6 : 0, glowColor: s.glowColor ?? s.color }, true) }}
      >
        <ColorProp clip={clip} path="style.glowColor" id="glow" />
        <Prop clip={clip} path="style.glow" label={tr('Intensidad')} min={0.05} max={1.5} scale={100} keys={false} />
      </Group>
      <Group id="curve" title={tr('Curva')} clip={clip} paths={['style.curve']} toggle={{ on: !!s.curve, set: (on) => set({ curve: on ? 0.4 : 0 }, true) }}>
        <Prop clip={clip} path="style.curve" label={tr('Curva')} min={-1} max={1} scale={100} keys={false} />
      </Group>

      <div className="te-foot">
        <button
          className="btn small"
          title="Vuelve al estilo inicial (el texto y su posición se quedan)"
          onClick={() => store.updateClip(clip.id, { style: { ...DEFAULT_TEXT_STYLE, x: s.x, y: s.y }, keyframes: keepKeys(clip, ['style.x', 'style.y']), anim: {} })}
        >
          {tr('Restablecer')}
        </button>
        {saving === null ? (
          <button className="btn small primary" data-testid="save-preset" onClick={() => setSaving('')}>
            {tr('Guardar como predefinido')}
          </button>
        ) : (
          <form
            className="te-save"
            onSubmit={(e) => {
              e.preventDefault();
              savePreset(saving || tr('Mi estilo'), clip);
              setSaving(null);
              useEditor.getState().setStatus(tr('Guardado en «Tuyos» (panel Texto)'));
            }}
          >
            <input autoFocus className="input" value={saving} placeholder={tr('Nombre del estilo')} onChange={(e) => setSaving(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setSaving(null)} />
            <button className="btn small primary" type="submit">
              {tr('Guardar')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}


/* =================== Formas (vector shapes) =================== */

const SHAPE_TRANSFORM = ['style.shape.w', 'style.shape.h', 'style.scale', 'style.x', 'style.y', 'style.rotation'];
/** "Forma": a vector shape's own panel (size, fill, outline with dashes and line ends, corners, shadow); every number can take keyframes. */
function ShapePanel({ clip }: { clip: TextClip }) {
  const set = useSetStyle(clip);
  const store = useEditor.getState();
  const s = clip.style;
  const sh = s.shape!;
  const line = isLineKind(sh.kind);
  const setShape = (patch: Partial<ShapeStyle>) => set({ shape: { ...sh, ...patch } }, true);
  const seg = <T extends string>(items: [T, string][], value: T, pick: (v: T) => void, id: string) => (
    <div className="te-seg shape-seg" data-shape-seg={id}>
      {items.map(([v, label]) => (
        <button key={v} className={value === v ? 'active' : ''} onClick={() => pick(v)}>
          {tr(label)}
        </button>
      ))}
    </div>
  );
  return (
    <div className="te-basic shape-panel">
      <div className="shape-kinds">
        {SHAPES.map((d) => (
          <button
            key={d.kind}
            className={`chip ${sh.kind === d.kind ? 'active' : ''}`}
            data-shape-kind={d.kind}
            onClick={() => {
              const lineTo = isLineKind(d.kind);
              store.updateClip(clip.id, {
                text: tr(d.name),
                style: { ...s, shape: { ...d.shape, fill: lineTo ? false : sh.fill, stroke: lineTo ? true : sh.stroke, weight: sh.weight, dash: sh.dash, radius: sh.radius, strokeOpacity: sh.strokeOpacity, w: line === lineTo ? sh.w : d.shape.w, h: lineTo ? 0 : line ? d.shape.h : sh.h } },
              }, true);
            }}
          >
            {tr(d.name)}
          </button>
        ))}
      </div>
      <Group
        id="shape-transform"
        title={tr('Transformar')}
        clip={clip}
        paths={SHAPE_TRANSFORM}
        onReset={() => store.updateClip(clip.id, { style: { ...s, scale: 1, rotation: 0, x: 0.5, y: 0.5, shape: { ...sh, w: SHAPES.find((d) => d.kind === sh.kind)!.shape.w, h: SHAPES.find((d) => d.kind === sh.kind)!.shape.h } }, keyframes: stripKeys(clip, SHAPE_TRANSFORM) })}
      >
        <div className="row">
          <Prop clip={clip} path="style.shape.w" label={line ? tr('Largo') : tr('Ancho')} min={0.005} max={2} scale={100} unit="%" />
          {!line && <Prop clip={clip} path="style.shape.h" label={tr('Alto')} min={0.005} max={2} scale={100} unit="%" />}
        </div>
        <Prop clip={clip} path="style.scale" label={tr('Escala')} min={0.05} max={5} scale={100} unit="%" log typeMax={20} />
        <div className="row">
          <Prop clip={clip} path="style.x" label="X" min={-0.5} max={1.5} scale={100} unit="%" />
          <Prop clip={clip} path="style.y" label="Y" min={-0.5} max={1.5} scale={100} unit="%" />
        </div>
        <Prop clip={clip} path="style.rotation" label={tr('Girar')} min={-180} max={180} unit="°" />
        <div className="te-seg te-place">
          {(
            [
              ['l', AlignStartVertical, 'Pegar a la izquierda'],
              ['cx', AlignCenterVertical, 'Centrar en horizontal'],
              ['r', AlignEndVertical, 'Pegar a la derecha'],
              ['t', AlignStartHorizontal, 'Pegar arriba'],
              ['cy', AlignCenterHorizontal, 'Centrar en vertical'],
              ['b', AlignEndHorizontal, 'Pegar abajo'],
            ] as const
          ).map(([w, Icon, title]) => (
            <button key={w} title={title} data-place={w} onClick={() => placeText(clip, w)}>
              <Icon size={15} />
            </button>
          ))}
        </div>
        <Prop clip={clip} path="style.opacity" label={tr('Opacidad')} min={0} max={1} scale={100} unit="%" />
      </Group>
      {!line && (
        <Group id="shape-fill" title={tr('Relleno')} clip={clip} paths={['style.color']} toggle={{ on: sh.fill, set: (on) => setShape({ fill: on }) }}>
          <ColorProp clip={clip} path="style.color" id="shape-fill" />
        </Group>
      )}
      <Group
        id="shape-stroke"
        title={tr('Trazo')}
        clip={clip}
        paths={['style.strokeColor', 'style.shape.weight', 'style.shape.strokeOpacity']}
        toggle={line ? undefined : { on: sh.stroke, set: (on) => setShape({ stroke: on }) }}
      >
        <Row label="Estilo">{seg([['solid', 'Sólido'], ['dash', 'Discontinuo'], ['dot', 'Punteado']], sh.dash ?? 'solid', (v) => setShape({ dash: v }), 'dash')}</Row>
        {line && (
          <>
            <Row label="Inicio">{seg(CAPS.filter(([c]) => c !== 'square'), sh.capStart ?? 'none', (v: ShapeCap) => setShape({ capStart: v }), 'start')}</Row>
            <Row label="Fin">{seg(CAPS.filter(([c]) => c !== 'square'), sh.capEnd ?? 'none', (v: ShapeCap) => setShape({ capEnd: v }), 'end')}</Row>
          </>
        )}
        <ColorProp clip={clip} path="style.strokeColor" label={tr('Color')} id="shape-stroke" />
        <Prop clip={clip} path="style.shape.weight" label={tr('Peso')} min={0.001} max={0.06} scale={1000} />
        <Prop clip={clip} path="style.shape.strokeOpacity" label={tr('Opacidad')} min={0} max={1} scale={100} unit="%" />
      </Group>
      {!line && sh.kind !== 'ellipse' && sh.kind !== 'heart' && (
        <Group id="shape-corners" title={tr('Esquinas')} clip={clip} paths={['style.shape.radius', 'style.shape.slant']}>
          <Prop clip={clip} path="style.shape.radius" label={tr('Redondez')} min={0} max={1} scale={100} unit="%" />
          {(sh.kind === 'parallelogram' || sh.kind === 'trapezoid') && <Prop clip={clip} path="style.shape.slant" label={tr('Inclinación')} min={0} max={0.9} scale={100} unit="%" />}
        </Group>
      )}
      <Group
        id="shape-shadow"
        title={tr('Sombra')}
        clip={clip}
        paths={['style.shadowColor', 'style.shadowBlur', 'style.shadowDist', 'style.shadowAngle']}
        toggle={{ on: !!s.shadow, set: (on) => set({ shadow: on, shadowColor: s.shadowColor ?? '#000000' }, true) }}
      >
        <ColorProp clip={clip} path="style.shadowColor" label={tr('Color')} id="shape-shadow" />
        <Prop clip={clip} path="style.shadowDist" label={tr('Distancia')} min={0} max={0.5} scale={100} />
        <Prop clip={clip} path="style.shadowAngle" label={tr('Ángulo')} min={0} max={359} unit="°" />
        <Prop clip={clip} path="style.shadowBlur" label={tr('Desenfoque')} min={0} max={1} scale={100} />
      </Group>
    </div>
  );
}

const stripKeys = (c: TextClip, paths: string[]) => {
  if (!c.keyframes) return undefined;
  const k = Object.fromEntries(Object.entries(c.keyframes).filter(([p]) => !paths.includes(p)));
  return Object.keys(k).length ? k : undefined;
};
const keepKeys = (c: TextClip, paths: string[]) => {
  if (!c.keyframes) return undefined;
  const k = Object.fromEntries(Object.entries(c.keyframes).filter(([p]) => paths.includes(p)));
  return Object.keys(k).length ? k : undefined;
};

/* =================== Burbuja / Efectos / Plantillas =================== */

/** shapes drawn as an outline only: the text keeps its colour */
const OUTLINE_ONLY = ['frame', 'stamp'];

function applyBubble(clip: TextClip, id: string | undefined) {
  const s = clip.style;
  const st = useEditor.getState();
  if (!id) return st.updateClip(clip.id, { style: { ...s, bubble: undefined } });
  const b = BUBBLES.find((x) => x.id === id)!;
  const col = s.bubble === id ? (s.bubbleColor ?? b.color) : b.color;
  // white text on a white bubble can't be read: dark text on light shapes, light on dark ones
  const readable = !OUTLINE_ONLY.includes(id) && isLight(col) === isLight(s.color) ? { color: isLight(col) ? '#111111' : '#ffffff', strokeWidth: 0, shadow: false } : {};
  const clash = ['box', 'brush', 'tape', 'highlight', 'torn', 'splash', 'halftone', 'burst'].includes(s.effect ?? '');
  st.updateClip(clip.id, { style: { ...s, bubble: id, bubbleColor: col, background: '', effect: clash ? undefined : s.effect, ...readable } });
}

function BubblePanel({ clip }: { clip: TextClip }) {
  const set = useSetStyle(clip);
  const s = clip.style;
  return (
    <>
      <div className="te-grid">
        <Tile id="none" label="Ninguna" active={!s.bubble} onClick={() => applyBubble(clip, undefined)}>
          <Ban size={22} />
        </Tile>
        {BUBBLES.map((b) => (
          <Tile
            key={b.id}
            id={b.id}
            fav={`bubble:${b.id}`}
            label={b.name}
            img={textThumb('Abc', { ...DEFAULT_TEXT_STYLE, fontFamily: s.fontFamily, strokeWidth: 0, shadow: false, color: isLight(b.color) && !OUTLINE_ONLY.includes(b.id) ? '#111111' : '#ffffff', bubble: b.id, bubbleColor: b.color })}
            active={s.bubble === b.id}
            onClick={() => applyBubble(clip, b.id)}
          />
        ))}
      </div>
      {s.bubble && (
        <div className="field">
          <label>Color de la burbuja</label>
          <Colors id="bubble" value={s.bubbleColor} onPick={(c, commit) => set({ bubbleColor: c ?? '#ffffff' }, commit)} />
        </div>
      )}
    </>
  );
}

/** The look an effect gives: drawn on a neutral style, in the text's own font. */
export const effectThumb = (id: string, font = 'Montserrat') => textThumb('Abc', { ...DEFAULT_TEXT_STYLE, ...effectInfo(id)?.patch, fontFamily: font, effect: id });

function EffectPanel({ clip, phone = false }: { clip: TextClip; phone?: boolean }) {
  const set = useSetStyle(clip);
  const s = clip.style;
  const [cat, setCat0] = useState(lastEffectCat);
  const setCat = (c: string) => setCat0((lastEffectCat = c));
  return (
    <>
      <div className="chips look-cats">
        {EFFECT_CATS.map((c) => (
          <button key={c} className={`chip ${c === cat ? 'active' : ''}`} data-effect-cat={c} onClick={() => setCat(c)}>
            {c}
          </button>
        ))}
      </div>
      <div className={`te-grid ${phone ? 'sq' : ''}`}>
        <Tile id="none" label="Ninguno" active={!s.effect} onClick={() => set({ effect: undefined }, true)}>
          <Ban size={22} />
        </Tile>
        {effectsIn(cat).map((e) => (
          <Tile key={e.id} id={e.id} fav={`effect:${e.id}`} label={effectLabel(e, tr)} {...(phone ? { live: effectLook(e.id, s.fontFamily) } : { img: effectThumb(e.id, s.fontFamily) })} active={s.effect === e.id} onClick={() => set({ ...e.patch, effect: e.id }, true)} />
        ))}
      </div>
      {effectInfo(s.effect)?.color && (
        <div className="field">
          <label>Color del efecto</label>
          <Colors id="effect" value={s.effectColor} onPick={(c, commit) => set({ effectColor: c ?? '#ffffff' }, commit)} />
        </div>
      )}
    </>
  );
}

/** Live looks for phone tiles (item 31). */
const effectLook = (id: string, font = 'Montserrat'): LiveLook => ({ text: 'Abc', style: { ...DEFAULT_TEXT_STYLE, ...effectInfo(id)?.patch, fontFamily: font, effect: id } });
const templateLook = (t: TextTemplate): LiveLook => ({ text: tr(t.text), style: t.style, anim: t.anim });

export const templateThumb = (t: TextTemplate) => textThumb(tr(t.text), t.style, 180, 96);
/** A template tile moves (its own entrance / loop) while it's on screen (item 18). */
export const templateAnim = (t: TextTemplate) =>
  t.anim?.in || t.anim?.loop ? { make: () => textFrames(tr(t.text), t.style, t.anim, 180, 96), drop: () => dropTextFrames(tr(t.text), t.style, t.anim, 180, 96) } : undefined;

/** A template on an existing text: its whole look and animations; the words and the place stay. */
function applyTemplate(clip: TextClip, t: TextTemplate) {
  const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...t.style, x: clip.style.x, y: t.style.y ?? clip.style.y };
  useEditor.getState().updateClip(clip.id, { style, anim: t.anim ?? {}, animation: 'none' }, true);
  if (t.anim?.in) previewAnim(clip, 'in', t.anim.in.dur);
}

function TemplatePanel({ clip, phone = false }: { clip: TextClip; phone?: boolean }) {
  const [cat, setCat0] = useState(lastTemplateCat);
  const setCat = (c: string) => setCat0((lastTemplateCat = c));
  const [q, setQ] = useState<string | null>(null);
  const list = q ? TEXT_TEMPLATES.filter((p) => (tr(p.label ?? p.name) + ' ' + tr(p.text)).toLowerCase().includes(q.toLowerCase())) : templatesIn(cat);
  const plain = !clip.style.effect && !clip.style.bubble && !Object.keys(clip.anim ?? {}).length && clip.style.fontFamily === DEFAULT_TEXT_STYLE.fontFamily;
  return (
    <>
      <div className="chips look-cats">
        {phone && (
          <button className={`chip te-cat-search ${q !== null ? 'active' : ''}`} title="Buscar plantillas" onClick={() => setQ(q === null ? '' : null)}>
            <Search size={15} />
          </button>
        )}
        {TEMPLATE_CATS.map((c) => (
          <button key={c} className={`chip ${q === null && c === cat ? 'active' : ''}`} onClick={() => (setQ(null), setCat(c))}>
            {c}
          </button>
        ))}
      </div>
      {q !== null && (
        <div className="te-search">
          <Search size={14} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Buscar plantillas')} />
        </div>
      )}
      <div className={`te-grid ${phone ? 'sq' : 'wide'}`}>
        {phone && !q && (
          <Tile id="default" label="Por defecto" active={plain} onClick={() => applyTemplate(clip, { name: 'default', text: '', style: {} } as unknown as TextTemplate)}>
            <span className="te-default">Por defecto</span>
          </Tile>
        )}
        {list.map((t) =>
          phone ? (
            <Tile key={t.name} id={t.name} fav={`template:${t.name}`} live={templateLook(t)} label={t.label ?? t.name} onClick={() => applyTemplate(clip, t)} />
          ) : (
            <Tile key={t.name} id={t.name} fav={`template:${t.name}`} lazy={() => templateThumb(t)} anim={templateAnim(t)} label={t.label ?? t.name} wide onClick={() => applyTemplate(clip, t)} />
          ),
        )}
      </div>
    </>
  );
}

/** Phones: «Tuyos» on the selected text — your saved looks and what you starred, in one grid (item 27 / 31). */
function MinePanel({ clip }: { clip: TextClip }) {
  const favs = useTextFavs((s) => s.favs);
  const presets = useTextFavs((s) => s.presets);
  const set = useSetStyle(clip);
  const effects = TEXT_EFFECTS.filter((e) => favs.includes(`effect:${e.id}`));
  const templates = TEXT_TEMPLATES.filter((p) => favs.includes(`template:${p.name}`));
  if (!presets.length && !effects.length && !templates.length) return <p className="tp-empty">☆ Aún nada tuyo</p>;
  return (
    <div className="te-grid sq">
      {presets.map((p) => (
        <div key={p.id} className="tp-preset">
          <Tile
            id={p.id}
            label={p.name}
            live={{ text: p.name, style: { ...DEFAULT_TEXT_STYLE, ...p.style }, anim: p.anim }}
            onClick={() => applyTemplate(clip, { name: p.id, text: p.name, style: p.style, anim: p.anim } as unknown as TextTemplate)}
          />
          <button className="icon-btn sm tp-del" title="Borrar este estilo" onClick={() => deletePreset(p.id)}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      {templates.map((t) => (
        <Tile key={t.name} id={t.name} fav={`template:${t.name}`} live={templateLook(t)} label={t.label ?? t.name} onClick={() => applyTemplate(clip, t)} />
      ))}
      {effects.map((e) => (
        <Tile key={e.id} id={e.id} fav={`effect:${e.id}`} live={effectLook(e.id, clip.style.fontFamily)} label={effectLabel(e, tr)} active={clip.style.effect === e.id} onClick={() => set({ ...e.patch, effect: e.id }, true)} />
      ))}
    </div>
  );
}

/* =================== Animaciones =================== */

/** Shows the animation on the viewer: plays the part of the text where it happens. */
export function previewAnim(clip: TextClip, kind: AnimKind, dur = ANIM_DEFAULT_DUR[kind]) {
  const len = Math.min(dur, clip.duration);
  const from = kind === 'out' ? clip.start + clip.duration - len - 0.15 : clip.start;
  const to = kind === 'loop' ? clip.start + Math.min(clip.duration, Math.max(2, dur * 2)) : kind === 'out' ? clip.start + clip.duration - 0.02 : clip.start + len + 0.3;
  player.seek(Math.max(clip.start, from));
  player.play();
  const stop = () => {
    const t = useEditor.getState().time;
    if (!useEditor.getState().playing) return;
    if (t >= to - 0.01) player.pause();
    else requestAnimationFrame(stop);
  };
  requestAnimationFrame(stop);
}

function Anims({ clip }: { clip: TextClip }) {
  const updateClip = useEditor((s) => s.updateClip);
  const anims = textAnims(clip);
  const [kind, setKind0] = useState<AnimKind>(lastAnim);
  const setKind = (k: AnimKind) => setKind0((lastAnim = k));
  const cur = anims[kind];
  const set = (id: string | null, dur?: number, commit = true) => {
    const next = { ...anims, [kind]: id ? { id, dur: dur ?? cur?.dur ?? ANIM_DEFAULT_DUR[kind] } : undefined };
    updateClip(clip.id, { anim: next, animation: 'none' }, commit);
  };
  const list = ANIMS[kind];
  const maxDur = kind === 'loop' ? 4 : Math.max(0.2, Math.min(5, Math.round(clip.duration * 10) / 10));
  return (
    <>
      <div className="subtabs">
        {(
          [
            ['in', 'Entrada'],
            ['out', 'Salida'],
            ['loop', 'Bucle'],
          ] as [AnimKind, string][]
        ).map(([id, label]) => (
          <button key={id} className={kind === id ? 'active' : ''} data-anim-kind={id} onClick={() => setKind(id)}>
            {label}
            {anims[id] ? ' •' : ''}
          </button>
        ))}
      </div>
      <div className="te-grid">
        <Tile id="none" label="Ninguna" active={!cur} onClick={() => set(null)}>
          <Ban size={22} />
        </Tile>
        {list.map((a) => (
          <Tile
            key={a.id}
            id={a.id}
            fav={`anim:${kind}:${a.id}`}
            label={a.name}
            active={cur?.id === a.id}
            onClick={() => {
              set(a.id);
              previewAnim(clip, kind, cur?.dur);
            }}
          >
            <AnimPic kind={kind} id={a.id} font={clip.style.fontFamily} playing={cur?.id === a.id} />
          </Tile>
        ))}
      </div>
      {cur && (
        <Slider
          id="animDur"
          label={kind === 'loop' ? 'Velocidad (segundos por vuelta)' : 'Duración'}
          unit=" s"
          value={Math.min(maxDur, cur.dur)}
          min={0.1}
          max={maxDur}
          step={0.1}
          onChange={(v) => set(cur.id, v, false)}
        />
      )}
    </>
  );
}

/** The animation, playing in its tile while the pointer is over it (or while it's the chosen one). */
function AnimPic({ kind, id, font, playing }: { kind: AnimKind; id: string; font: string; playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState(false);
  const on = hover || playing;
  const theme = usePrefs((p) => p.theme); // redraw in the new colours when the theme changes
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = 72 * dpr;
    cv.height = 44 * dpr;
    const ctx = cv.getContext('2d')!;
    const dur = ANIM_DEFAULT_DUR[kind];
    const len = kind === 'loop' ? 2.4 : 1.6; // one cycle: the animation, then a pause showing the text
    // the theme's own colour on the theme's tile (pink on pastel in "Flores", light on dark themes)
    const css = getComputedStyle(cv);
    const ink = (css.getPropertyValue('--accent-2') || css.getPropertyValue('--accent') || '#ffffff').trim();
    const scheme = css.getPropertyValue('color-scheme').trim();
    const color = scheme === 'light' ? ink : (css.getPropertyValue('--text') || '#ffffff').trim();
    const clip = sampleClip('Abc', { ...DEFAULT_TEXT_STYLE, fontFamily: font, fontSize: 0.42, strokeWidth: 0, shadow: false, color: /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff' }, { [kind]: { id, dur } });
    clip.duration = kind === 'out' ? dur + 0.6 : 100;
    const draw = (t: number) => {
      ctx.clearRect(0, 0, cv.width, cv.height);
      drawText(ctx, cv.width, cv.height, clip, t);
    };
    if (!on) {
      draw(kind === 'out' ? 0.2 : kind === 'in' ? dur * 0.6 : 0.3); // a still in the middle of the movement
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      const t = ((performance.now() - t0) / 1000) % len;
      draw(kind === 'out' ? Math.min(clip.duration - 0.001, t) : t);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [kind, id, font, on, theme]);
  return <canvas ref={ref} className="te-anim-pic" onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} />;
}

/* =================== the two layouts =================== */

/** Computers: the right panel. */
export default function TextInspector({ clip }: { clip: TextClip }) {
  useFontTick();
  const photo = useEditor((s) => s.settings.mode === 'photo');
  const [main0, setMain0] = useState<Main>(lastMain);
  const main: Main = photo ? 'text' : main0;
  const setMain = (m: Main) => setMain0((lastMain = m));
  const [sub, setSub0] = useState<Sub>(lastSub);
  const setSub = (v: Sub) => setSub0((lastSub = v));
  if (clip.style.shape) return <ShapeInspector clip={clip} photo={photo} />;
  return (
    <div className="text-editor">
      {clip.caption && <CaptionStylePanel clip={clip} />}
      <div className="main-tabs te-tabs">
        {(
          [
            ['text', 'Texto'],
            ['anim', 'Animación'],
            ['track', 'Seguimiento'],
            ['tts', 'Texto a voz'],
          ] as [Main, string][]
        )
          .filter(([id]) => !photo || id === 'text') // a photo has no time: no animation, tracking or voice
          .map(([id, label]) => (
          <button key={id} className={main === id ? 'active' : ''} data-text-main={id} onClick={() => setMain(id)}>
            {label}
          </button>
        ))}
      </div>
      {main === 'text' && (
        <>
          <div className="subtabs">
            {(
              [
                ['basic', 'Básico'],
                ['bubble', 'Burbuja'],
                ['effects', 'Efectos'],
              ] as [Sub, string][]
            ).map(([id, label]) => (
              <button key={id} className={sub === id ? 'active' : ''} data-text-sub={id} onClick={() => setSub(id)}>
                {label}
              </button>
            ))}
          </div>
          {sub === 'basic' && <Basic clip={clip} />}
          {sub === 'bubble' && <BubblePanel clip={clip} />}
          {sub === 'effects' && <EffectPanel clip={clip} />}
        </>
      )}
      {main === 'anim' && <Anims clip={clip} />}
      {main === 'track' && <TrackPanel clip={clip} />}
      {main === 'tts' && <TtsPanel clip={clip} />}
    </div>
  );
}

let lastShapeTab: 'shape' | 'anim' | 'track' = 'shape';
/** A shape's inspector: Forma · Animación · Seguimiento (computers and phones). */
function ShapeInspector({ clip, photo, phone = false, initialTab }: { clip: TextClip; photo: boolean; phone?: boolean; initialTab?: TextTab }) {
  const [tab0, setTab0] = useState<typeof lastShapeTab>(initialTab === 'anim' || initialTab === 'track' ? initialTab : phone ? 'shape' : lastShapeTab);
  const tab = photo ? 'shape' : tab0;
  const setTab = (v: typeof tab0) => setTab0((lastShapeTab = v));
  return (
    <div className={`text-editor ${phone ? 'phone' : ''}`}>
      <div className="main-tabs te-tabs">
        {(
          [
            ['shape', 'Forma'],
            ['anim', 'Animación'],
            ['track', 'Seguimiento'],
          ] as [typeof tab0, string][]
        )
          .filter(([id]) => !photo || id === 'shape')
          .map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} data-shape-tab={id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
      </div>
      <div className={phone ? 'te-body' : ''}>
        {tab === 'shape' && <ShapePanel clip={clip} />}
        {tab === 'anim' && <Anims clip={clip} />}
        {tab === 'track' && <TrackPanel clip={clip} />}
      </div>
    </div>
  );
}

/** Phones: the text on top, then every option in tabs. */
export function TextSheet({ clip, initialTab, onDone }: { clip: TextClip; initialTab?: TextTab; onDone?: () => void }) {
  useFontTick();
  const [tab, setTab0] = useState<TextTab>(initialTab ?? (clip.caption ? 'captions' : lastPhone === 'captions' ? 'style' : lastPhone));
  const setTab = (t: TextTab) => setTab0((lastPhone = t));
  const photo = useEditor((s) => s.settings.mode === 'photo');
  const tabs = useMemo<[TextTab, string][]>(
    () => [
      ...(clip.caption ? [['captions', 'Subtítulos']] : []),
      ['templates', 'Plantillas'],
      ['mine', 'Tuyos'],
      ['fonts', 'Fuentes'],
      ['style', 'Estilos'],
      ['effects', 'Efectos'],
      ['anim', 'Animación'],
      ['bubbles', 'Burbujas'],
      ['track', 'Seguimiento'],
      ['tts', 'Voz'],
    ].filter(([id]) => !photo || !['anim', 'track', 'tts'].includes(id)) as [TextTab, string][],
    [photo, clip.caption],
  );
  if (clip.style.shape) return <ShapeInspector clip={clip} photo={photo} phone initialTab={initialTab} />;
  return (
    <div className="text-editor phone">
      <div className="te-top">
        <TextBox clip={clip} rows={1} focus={false} />
        {onDone && (
          <button className="icon-btn" title="Hecho" data-testid="text-done" onClick={onDone}>
            <Check size={24} />
          </button>
        )}
      </div>
      <div className="main-tabs te-tabs">
        {tabs.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} data-text-tab={id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="te-body">
        {tab === 'captions' && clip.caption && <CaptionStylePanel clip={clip} />}
        {tab === 'templates' && <TemplatePanel clip={clip} phone />}
        {tab === 'mine' && <MinePanel clip={clip} />}
        {tab === 'fonts' && (
          <>
            <Row label="Diseño">
              <FormatButtons clip={clip} />
            </Row>
            <button className="te-ownfont hf-new" data-testid="handfont-phone" onClick={() => openHandFont(null)}>
              <PenLine size={18} /> Crear fuente con tu letra
            </button>
            <FontList clip={clip} />
          </>
        )}
        {tab === 'style' && <Basic clip={clip} phone />}
        {tab === 'effects' && <EffectPanel clip={clip} phone />}
        {tab === 'anim' && <Anims clip={clip} />}
        {tab === 'bubbles' && <BubblePanel clip={clip} />}
        {tab === 'track' && <TrackPanel clip={clip} />}
        {tab === 'tts' && <TtsPanel clip={clip} />}
      </div>
    </div>
  );
}
