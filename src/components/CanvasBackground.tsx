import { useEffect, useRef, useState } from 'react';
import { Ban, Check, Pipette, X } from 'lucide-react';
import { MAIN_TRACK, useEditor } from '../store/editor';
import ColorSpectrum from './ColorSpectrum';
import { isPickingColor, onColorPickChange, startColorPick } from './Preview';
import type { ProjectSettings as Settings } from '../types';

/**
 * "Fondo" (like phone photo editors): what fills the canvas around the picture when the format doesn't match it.
 * Desenfoque: the picture itself blurred (5 levels). Color: eyedropper on the picture, a full colour chooser,
 * transparent (photos → PNG) and a strip of colours. Degradado: ready-made gradients. Preview and export match.
 */

const STRIP = [
  '#ffffff', '#cccccc', '#999999', '#666666', '#333333', '#000000',
  '#ffd6dc', '#ff8a80', '#ff5252', '#ff1744', '#b71c1c',
  '#ffe0b2', '#ffcc80', '#ffa726', '#ff6d00',
  '#fff59d', '#ffee58', '#fdd835',
  '#dcedc8', '#9ccc65', '#43a047', '#1b5e20',
  '#b2ebf2', '#4dd0e1', '#00acc1', '#006064',
  '#bbdefb', '#64b5f6', '#1e88e5', '#0d47a1',
  '#e1bee7', '#ba68c8', '#8e24aa', '#4a148c',
  '#f8bbd0', '#f06292', '#d81b60', '#5d4037', '#f5f0e8',
];
export const GRADIENTS: [string, string][] = [
  ['#c9d6ff', '#e2e2e2'],
  ['#e6dada', '#cfd9df'],
  ['#a1c4fd', '#c2e9fb'],
  ['#f093fb', '#c471f5'],
  ['#43e97b', '#38f9d7'],
  ['#d4fc79', '#96e6a1'],
  ['#fbc2eb', '#a6c1ee'],
  ['#ffecd2', '#fcb69f'],
  ['#ff9a9e', '#fecfef'],
  ['#f6d365', '#fda085'],
  ['#84fab0', '#8fd3f4'],
  ['#a18cd1', '#fbc2eb'],
  ['#fa709a', '#fee140'],
  ['#30cfd0', '#330867'],
  ['#667eea', '#764ba2'],
  ['#ff0844', '#ffb199'],
  ['#0f2027', '#2c5364'],
  ['#232526', '#414345'],
  ['#ee0979', '#ff6a00'],
  ['#00c6ff', '#0072ff'],
];
const BLURS = [20, 40, 60, 80, 100];

export default function CanvasBackground() {
  const settings = useEditor((s) => s.settings);
  const set = useEditor((s) => s.setSettings);
  const style = settings.bgStyle ?? 'color';
  const photo = settings.mode === 'photo';
  // the picture shown in the blur circles
  const thumb = useEditor((s) => {
    const base = s.clips.find((c) => c.trackId === MAIN_TRACK && c.type !== 'text' && c.type !== 'audio');
    const m = base && 'mediaId' in base ? s.media.find((x) => x.id === base.mediaId) : undefined;
    return m?.thumbnails?.[0] ?? (m?.kind === 'image' ? m.url : undefined);
  });
  // live changes while dragging the colour chooser: one undo step for the whole drag
  const live = (patch: Partial<Settings>) => useEditor.setState((st) => ({ settings: { ...st.settings, ...patch } }));
  const [chooser, setChooser] = useState<string | null>(null); // colour before opening the chooser (✕ goes back to it)
  const [picking, setPicking] = useState(isPickingColor());
  useEffect(() => onColorPickChange(() => setPicking(isPickingColor())), []);
  useEffect(() => () => startColorPick(null), []);
  const color = /^#[0-9a-f]{6}$/i.test(settings.background) ? settings.background : '#000000';
  const pickedOnce = useRef(false);

  if (chooser !== null)
    return (
      <div className="canvas-bg chooser" data-testid="canvas-bg-chooser">
        <div className="chooser-head">
          <button className="icon-btn" title="Cancelar" onClick={() => (live({ background: chooser }), setChooser(null))}>
            <X size={20} />
          </button>
          <span className="spectrum-hex" translate="no">
            {color.toUpperCase()}
          </span>
          <button className="icon-btn" title="Aplicar" onClick={() => setChooser(null)}>
            <Check size={20} />
          </button>
        </div>
        <ColorSpectrum value={color} onChange={(hex) => live({ background: hex, bgStyle: 'color' })} />
      </div>
    );

  return (
    <div className="canvas-bg" data-testid="canvas-bg">
      <div className="cbg-title">Desenfoque</div>
      <div className="cbg-row">
        <button className="cbg-circle" title="Sin fondo (negro)" onClick={() => set({ bgStyle: 'color', background: '#000000' })}>
          <Ban size={22} />
        </button>
        {BLURS.map((b, i) => (
          <button key={b} className={`cbg-circle pic ${style === 'blur' && (settings.bgBlur ?? 50) === b ? 'active' : ''}`} data-bg="blur" title={`Desenfoque ${i + 1}`} onClick={() => set({ bgStyle: 'blur', bgBlur: b })}>
            {thumb ? <img src={thumb} alt="" style={{ filter: `blur(${1 + i * 1.6}px)` }} draggable={false} /> : <span style={{ filter: `blur(${1 + i * 1.6}px)` }} className="cbg-fake" />}
          </button>
        ))}
      </div>

      <div className="cbg-title">Color</div>
      <div className="cbg-row">
        <button
          className={`cbg-tool ${picking ? 'active' : ''}`}
          title="Cuentagotas: toca la foto para coger un color"
          style={picking || pickedOnce.current ? { background: color } : undefined}
          onClick={() => {
            if (picking) return startColorPick(null);
            useEditor.getState().checkpoint();
            startColorPick((hex) => {
              pickedOnce.current = true;
              live({ background: hex, bgStyle: 'color' });
            });
          }}
        >
          <Pipette size={20} />
        </button>
        <button className="cbg-tool rainbow" title="Elegir cualquier color" onClick={() => (useEditor.getState().checkpoint(), setChooser(color))} />
        {photo && <button className={`cbg-tool checker ${style === 'transparent' ? 'active' : ''}`} data-bg="transparent" title="Transparente (se exporta como PNG)" onClick={() => set({ bgStyle: 'transparent' })} />}
        <div className="cbg-strip">
          {STRIP.map((c) => (
            <button key={c} className={style === 'color' && settings.background === c ? 'active' : ''} style={{ background: c }} title={c} onClick={() => set({ bgStyle: 'color', background: c })} />
          ))}
        </div>
      </div>
      {picking && <p className="hint">Toca la foto para coger ese color.</p>}

      <div className="cbg-title">Degradado</div>
      <div className="cbg-row cbg-grads">
        {GRADIENTS.map((g) => {
          const on = style === 'gradient' && settings.bgGradient?.[0] === g[0] && settings.bgGradient?.[1] === g[1];
          return <button key={g.join()} className={on ? 'active' : ''} style={{ background: `linear-gradient(${g[0]}, ${g[1]})` }} onClick={() => set({ bgStyle: 'gradient', bgGradient: [...g] })} />;
        })}
      </div>
      {style === 'transparent' && <p className="hint">Se exporta como PNG con transparencia (lo de cuadros no sale en la foto).</p>}
    </div>
  );
}
