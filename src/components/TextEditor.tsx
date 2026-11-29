import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Ban, Bold, Italic, Pipette, Underline } from 'lucide-react';
import { DEFAULT_TEXT_STYLE, useEditor } from '../store/editor';
import { player } from '../lib/player';
import { FONT_CATS, FONTS, loadFont } from '../lib/fonts';
import { ANIM_DEFAULT_DUR, ANIMS, BUBBLES, isLight, QUICK_STYLES, SWATCHES, TEXT_EFFECTS, TEXT_TEMPLATES, textAnims, type AnimKind } from '../lib/textStyles';
import type { TextClip, TextStyle } from '../types';
import { textThumb, useFontTick } from './textThumbs';
import { drawText, sampleClip } from '../lib/textDraw';
import Range from './Range';
import { t as tr } from '../i18n';

/**
 * Text editor (desktop inspector and the phone's text sheet), laid out like mobile editors: the text on top, then
 * Plantillas · Fuentes · Estilos · Efectos · Animaciones · Burbujas. Everything free, drawn by lib/textDraw.ts.
 */

type Tab = 'templates' | 'fonts' | 'style' | 'effects' | 'anim' | 'bubbles';
type StyleSub = 'text' | 'stroke' | 'glow' | 'bg' | 'shadow' | 'format' | 'spacing' | 'curve' | 'place';
let lastTab: Tab = 'style';
let lastSub: StyleSub = 'text';
let lastAnim: AnimKind = 'in';
let lastFontCat = FONT_CATS[0];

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

/** A row of colour swatches + any colour; `none` adds a "Ninguno" first. */
function Colors({ value, onPick, none, id }: { value: string | undefined; onPick: (c: string | undefined, commit: boolean) => void; none?: boolean; id?: string }) {
  const checkpoint = useEditor((s) => s.checkpoint);
  const v = value?.toLowerCase();
  return (
    <div className="te-colors" data-colors={id}>
      {none && (
        <button className={`te-swatch none ${!value ? 'active' : ''}`} title="Ninguno" onClick={() => onPick(undefined, true)}>
          <Ban size={16} />
        </button>
      )}
      <label className="te-swatch picker" title="Elegir otro color">
        <Pipette size={15} />
        <input type="color" value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'} onFocus={checkpoint} onChange={(e) => onPick(e.target.value, false)} />
      </label>
      {SWATCHES.map((c) => (
        <button key={c} className={`te-swatch ${v === c ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => onPick(c, true)} />
      ))}
    </div>
  );
}

function Tile({ img, label, active, onClick, id, children }: { img?: string; label?: string; active: boolean; onClick: () => void; id?: string; children?: ReactNode }) {
  return (
    <button className={`te-tile ${active ? 'active' : ''}`} data-tile={id} onClick={onClick} title={label}>
      <span className="te-tile-pic">{img ? <img src={img} alt="" draggable={false} /> : children}</span>
      {label && <span className="te-tile-name">{label}</span>}
    </button>
  );
}

export type TextTab = Tab;

export default function TextEditor({ clip, initialTab }: { clip: TextClip; initialTab?: Tab }) {
  useFontTick();
  const updateClip = useEditor((s) => s.updateClip);
  const checkpoint = useEditor((s) => s.checkpoint);
  const [tab, setTab0] = useState<Tab>(initialTab ?? lastTab);
  const setTab = (t: Tab) => setTab0((lastTab = t));
  const s = clip.style;
  const st = (patch: Partial<TextStyle>, commit = false) => updateClip(clip.id, { style: { ...clip.style, ...patch } }, commit);
  const anims = textAnims(clip);

  const tabs: [Tab, string][] = [
    ['templates', 'Plantillas'],
    ['fonts', 'Fuentes'],
    ['style', 'Estilos'],
    ['effects', 'Efectos'],
    ['anim', 'Animaciones'],
    ['bubbles', 'Burbujas'],
  ];

  return (
    <div className="text-editor">
      {clip.caption && <p className="hint">Subtítulo automático: los cambios de estilo se aplican a todos los subtítulos.</p>}
      <textarea className="input te-input" rows={2} translate="no" value={clip.text} onFocus={checkpoint} onChange={(e) => updateClip(clip.id, { text: e.target.value }, false)} placeholder="Escribe aquí" />
      <div className="main-tabs te-tabs">
        {tabs.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} data-text-tab={id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="te-body">
        {tab === 'templates' && <Templates clip={clip} />}
        {tab === 'fonts' && <Fonts clip={clip} st={st} />}
        {tab === 'style' && <Styles clip={clip} st={st} />}
        {tab === 'effects' && (
          <>
            <div className="te-grid">
              <Tile id="none" label="Ninguno" active={!s.effect} onClick={() => st({ effect: undefined }, true)}>
                <Ban size={22} />
              </Tile>
              {TEXT_EFFECTS.map((e) => (
                <Tile key={e.id} id={e.id} label={e.name} img={textThumb('Abc', { ...DEFAULT_TEXT_STYLE, ...e.patch, fontFamily: s.fontFamily, effect: e.id })} active={s.effect === e.id} onClick={() => st({ ...e.patch, effect: e.id }, true)} />
              ))}
            </div>
            {TEXT_EFFECTS.find((e) => e.id === s.effect)?.color && (
              <div className="field">
                <label>Color del efecto</label>
                <Colors id="effect" value={s.effectColor} onPick={(c, commit) => st({ effectColor: c ?? '#ffffff' }, commit)} />
              </div>
            )}
          </>
        )}
        {tab === 'anim' && <Anims clip={clip} anims={anims} />}
        {tab === 'bubbles' && (
          <>
            <div className="te-grid">
              <Tile id="none" label="Ninguna" active={!s.bubble} onClick={() => st({ bubble: undefined }, true)}>
                <Ban size={22} />
              </Tile>
              {BUBBLES.map((b) => (
                <Tile
                  key={b.id}
                  id={b.id}
                  label={b.name}
                  img={textThumb('Abc', { ...DEFAULT_TEXT_STYLE, fontFamily: s.fontFamily, strokeWidth: 0, shadow: false, color: isLight(b.color) && b.id !== 'frame' ? '#111111' : '#ffffff', bubble: b.id, bubbleColor: b.color })}
                  active={s.bubble === b.id}
                  onClick={() => {
                    const col = s.bubble === b.id ? (s.bubbleColor ?? b.color) : b.color;
                    // white text on a white bubble can't be read: dark text on light shapes, light on dark ones
                    const readable = b.id !== 'frame' && isLight(col) === isLight(s.color) ? { color: isLight(col) ? '#111111' : '#ffffff', strokeWidth: 0, shadow: false } : {};
                    st({ bubble: b.id, bubbleColor: col, background: '', effect: s.effect === 'box' || s.effect === 'brush' || s.effect === 'tape' || s.effect === 'highlight' ? undefined : s.effect, ...readable }, true);
                  }}
                />
              ))}
            </div>
            {s.bubble && (
              <div className="field">
                <label>Color de la burbuja</label>
                <Colors id="bubble" value={s.bubbleColor} onPick={(c, commit) => st({ bubbleColor: c ?? '#ffffff' }, commit)} />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------- Plantillas ---------------- */

function Templates({ clip }: { clip: TextClip }) {
  const updateClip = useEditor((s) => s.updateClip);
  return (
    <>
      <p className="hint">Cambia el aspecto de tu texto (se queda lo que has escrito).</p>
      <div className="te-grid wide">
        {TEXT_TEMPLATES.map((t) => (
          <Tile
            key={t.name}
            id={t.name}
            img={textThumb(tr(t.text), t.style, 180, 96)}
            label={t.name}
            active={false}
            onClick={() => {
              const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...t.style, x: clip.style.x, y: t.style.y ?? clip.style.y };
              updateClip(clip.id, { style, anim: t.anim ?? {} }, true);
              if (t.anim?.in) previewAnim(clip, 'in', t.anim.in.dur);
            }}
          />
        ))}
      </div>
    </>
  );
}

/* ---------------- Fuentes ---------------- */

function Fonts({ clip, st }: { clip: TextClip; st: (p: Partial<TextStyle>, commit?: boolean) => void }) {
  const [cat, setCat0] = useState(lastFontCat);
  const setCat = (c: string) => setCat0((lastFontCat = c));
  const s = clip.style;
  // the fonts of the shown category load together, so their names appear in their own letters
  useEffect(() => {
    for (const f of FONTS) if (f.cat === cat) void loadFont(f.family, false, f.family);
  }, [cat]);
  return (
    <>
      <FormatRow s={s} st={st} />
      <div className="chips look-cats">
        {FONT_CATS.map((c) => (
          <button key={c} className={`chip ${c === cat ? 'active' : ''}`} data-font-cat={c} onClick={() => setCat(c)}>
            {c}
          </button>
        ))}
      </div>
      <div className="te-fonts">
        {FONTS.filter((f) => f.cat === cat).map((f) => (
          <button
            key={f.id}
            className={`te-font ${s.fontFamily === f.family ? 'active' : ''}`}
            data-font={f.family}
            style={{ fontFamily: `"${f.family}", sans-serif` }}
            translate="no"
            onClick={() => {
              void loadFont(f.family, s.bold, clip.text);
              st({ fontFamily: f.family }, true);
            }}
          >
            {f.family}
          </button>
        ))}
      </div>
    </>
  );
}

function FormatRow({ s, st }: { s: TextStyle; st: (p: Partial<TextStyle>, commit?: boolean) => void }) {
  return (
    <div className="te-format">
      <button className={`icon-btn ${s.bold ? 'active' : ''}`} data-format="bold" title="Negrita" onClick={() => st({ bold: !s.bold }, true)}>
        <Bold size={17} />
      </button>
      <button className={`icon-btn ${s.italic ? 'active' : ''}`} data-format="italic" title="Cursiva" onClick={() => st({ italic: !s.italic }, true)}>
        <Italic size={17} />
      </button>
      <button className={`icon-btn ${s.underline ? 'active' : ''}`} data-format="underline" title="Subrayado" onClick={() => st({ underline: !s.underline }, true)}>
        <Underline size={17} />
      </button>
      <button className={`icon-btn te-case ${s.uppercase ? 'active' : ''}`} data-format="upper" title="Mayúsculas" onClick={() => st({ uppercase: !s.uppercase }, true)}>
        AA
      </button>
      <span className="te-sep" />
      {(
        [
          ['left', <AlignLeft size={17} key="l" />, 'Alinear a la izquierda'],
          ['center', <AlignCenter size={17} key="c" />, 'Centrar'],
          ['right', <AlignRight size={17} key="r" />, 'Alinear a la derecha'],
        ] as const
      ).map(([a, icon, title]) => (
        <button key={a} className={`icon-btn ${s.align === a ? 'active' : ''}`} title={title} onClick={() => st({ align: a }, true)}>
          {icon}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Estilos ---------------- */

function Styles({ clip, st }: { clip: TextClip; st: (p: Partial<TextStyle>, commit?: boolean) => void }) {
  const [sub, setSub0] = useState<StyleSub>(lastSub);
  const setSub = (v: StyleSub) => setSub0((lastSub = v));
  const s = clip.style;
  const subs: [StyleSub, string][] = [
    ['text', 'Texto'],
    ['stroke', 'Trazo'],
    ['glow', 'Resplandor'],
    ['bg', 'Fondo'],
    ['shadow', 'Sombra'],
    ['format', 'Negrita y cursiva'],
    ['spacing', 'Espaciado'],
    ['curve', 'Curva'],
    ['place', 'Posición'],
  ];
  return (
    <>
      <div className="te-quick">
        {QUICK_STYLES.map((q, i) => (
          <button key={i} className="te-quick-btn" data-quick={i} onClick={() => st(q, true)}>
            <img src={textThumb('Aa', { ...s, ...q, curve: 0, rotation: 0, letterSpacing: 0, fontFamily: 'Montserrat', bold: true, italic: false }, 64, 48)} alt="" draggable={false} />
          </button>
        ))}
      </div>
      <div className="chips look-cats te-subs">
        {subs.map(([id, label]) => (
          <button key={id} className={`chip ${sub === id ? 'active' : ''}`} data-style-sub={id} onClick={() => setSub(id)}>
            {label}
          </button>
        ))}
      </div>
      {sub === 'text' && (
        <>
          <Colors id="text" value={s.color} onPick={(c, commit) => st({ color: c ?? '#ffffff' }, commit)} />
          <Slider id="size" label="Tamaño" value={Math.round(s.fontSize * 1000)} min={10} max={300} onChange={(v) => st({ fontSize: v / 1000 })} />
          <Slider id="opacity" label="Opacidad" unit=" %" value={Math.round((s.opacity ?? 1) * 100)} min={0} max={100} onChange={(v) => st({ opacity: v / 100 })} />
        </>
      )}
      {sub === 'stroke' && (
        <>
          <Colors id="stroke" none value={s.strokeWidth > 0 ? s.strokeColor : undefined} onPick={(c, commit) => st(c ? { strokeColor: c, strokeWidth: s.strokeWidth || 0.12 } : { strokeWidth: 0 }, commit)} />
          <Slider id="strokeWidth" label="Grosor" value={Math.round(s.strokeWidth * 100)} min={0} max={50} onChange={(v) => st({ strokeWidth: v / 100 })} />
        </>
      )}
      {sub === 'glow' && (
        <>
          <Colors id="glow" none value={(s.glow ?? 0) > 0 ? (s.glowColor ?? s.color) : undefined} onPick={(c, commit) => st(c ? { glowColor: c, glow: s.glow || 0.5 } : { glow: 0 }, commit)} />
          <Slider id="glow" label="Intensidad" value={Math.round((s.glow ?? 0) * 100)} min={0} max={150} onChange={(v) => st({ glow: v / 100, glowColor: s.glowColor ?? s.color })} />
        </>
      )}
      {sub === 'bg' && (
        <>
          <Colors id="bg" none value={s.background || undefined} onPick={(c, commit) => st({ background: c ?? '', bgOpacity: s.bgOpacity ?? 1 }, commit)} />
          <Slider id="bgOpacity" label="Opacidad" unit=" %" value={Math.round((s.bgOpacity ?? 1) * 100)} min={0} max={100} onChange={(v) => st({ bgOpacity: v / 100, background: s.background || '#000000' })} />
          <Slider id="bgRadius" label="Redondez" value={Math.round((s.bgRadius ?? 0.4) * 100)} min={0} max={100} onChange={(v) => st({ bgRadius: v / 100, background: s.background || '#000000' })} />
        </>
      )}
      {sub === 'shadow' && (
        <>
          <Colors id="shadow" none value={s.shadow ? (s.shadowColor ?? '#000000') : undefined} onPick={(c, commit) => st(c ? { shadow: true, shadowColor: c } : { shadow: false }, commit)} />
          <Slider id="shadowBlur" label="Desenfoque" value={Math.round((s.shadowBlur ?? 0.15) * 100)} min={0} max={100} onChange={(v) => st({ shadow: true, shadowBlur: v / 100 })} />
          <Slider id="shadowDist" label="Distancia" value={Math.round((s.shadowDist ?? 0.05) * 100)} min={0} max={50} onChange={(v) => st({ shadow: true, shadowDist: v / 100 })} />
          <Slider id="shadowAngle" label="Ángulo" unit="°" value={Math.round(s.shadowAngle ?? 90)} min={0} max={359} onChange={(v) => st({ shadow: true, shadowAngle: v })} />
        </>
      )}
      {sub === 'format' && <FormatRow s={s} st={st} />}
      {sub === 'spacing' && (
        <>
          <Slider id="letterSpacing" label="Entre letras" value={Math.round((s.letterSpacing ?? 0) * 100)} min={-10} max={60} onChange={(v) => st({ letterSpacing: v / 100 })} />
          <Slider id="lineHeight" label="Entre líneas" value={Math.round((s.lineHeight ?? 1.15) * 100)} min={70} max={250} onChange={(v) => st({ lineHeight: v / 100 })} />
        </>
      )}
      {sub === 'curve' && <Slider id="curve" label="Curva" value={Math.round((s.curve ?? 0) * 100)} min={-100} max={100} onChange={(v) => st({ curve: v / 100 })} />}
      {sub === 'place' && (
        <>
          <div className="row">
            <Slider id="x" label="X" value={Math.round(s.x * 100)} min={0} max={100} onChange={(v) => st({ x: v / 100 })} />
            <Slider id="y" label="Y" value={Math.round(s.y * 100)} min={0} max={100} onChange={(v) => st({ y: v / 100 })} />
          </div>
          <Slider id="rotation" label="Giro" unit="°" value={Math.round(s.rotation ?? 0)} min={-180} max={180} onChange={(v) => st({ rotation: v })} />
        </>
      )}
    </>
  );
}

/* ---------------- Animaciones ---------------- */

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

function Anims({ clip, anims }: { clip: TextClip; anims: ReturnType<typeof textAnims> }) {
  const updateClip = useEditor((s) => s.updateClip);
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
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = 72 * dpr;
    cv.height = 44 * dpr;
    const ctx = cv.getContext('2d')!;
    const dur = ANIM_DEFAULT_DUR[kind];
    const len = kind === 'loop' ? 2.4 : 1.6; // one cycle: the animation, then a pause showing the text
    const clip = sampleClip('Abc', { ...DEFAULT_TEXT_STYLE, fontFamily: font, fontSize: 0.42, strokeWidth: 0, shadow: false }, { [kind]: { id, dur } });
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
  }, [kind, id, font, on]);
  return <canvas ref={ref} className="te-anim-pic" onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} />;
}
