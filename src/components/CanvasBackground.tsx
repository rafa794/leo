import { useEditor } from '../store/editor';
import Range from './Range';

const SWATCHES = ['#000000', '#ffffff', '#f5f0e8', '#fde2e4', '#e8dff5', '#dbeafe', '#dcfce7', '#fef3c7', '#1f2937', '#7c3aed', '#db2777', '#0ea5e9'];

/**
 * "Fondo" (like phone photo editors): what fills the canvas around the picture when the format doesn't match it —
 * a colour, the picture itself blurred, or transparent (photos export as PNG then). Preview and export match.
 */
export default function CanvasBackground() {
  const settings = useEditor((s) => s.settings);
  const set = useEditor((s) => s.setSettings);
  const style = settings.bgStyle ?? 'color';
  // sliders / the colour picker: one undo step per drag, not one per pixel
  const live = (patch: Partial<typeof settings>) => useEditor.setState((st) => ({ settings: { ...st.settings, ...patch } }));
  const once = () => useEditor.getState().checkpoint();
  const photo = settings.mode === 'photo';
  return (
    <div className="canvas-bg" data-testid="canvas-bg">
      <div className="chips">
        <button className={`chip ${style === 'color' ? 'active' : ''}`} data-bg="color" onClick={() => set({ bgStyle: 'color' })}>
          Color
        </button>
        <button className={`chip ${style === 'blur' ? 'active' : ''}`} data-bg="blur" onClick={() => set({ bgStyle: 'blur' })}>
          Desenfocado
        </button>
        {photo && (
          <button className={`chip ${style === 'transparent' ? 'active' : ''}`} data-bg="transparent" onClick={() => set({ bgStyle: 'transparent' })}>
            Transparente
          </button>
        )}
      </div>
      {style === 'color' && (
        <div className="canvas-bg-swatches">
          {SWATCHES.map((c) => (
            <button key={c} className={`te-swatch ${settings.background === c ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => set({ background: c })} />
          ))}
          <label className="te-swatch canvas-bg-pick" title="Otro color">
            <input type="color" value={/^#[0-9a-f]{6}$/i.test(settings.background) ? settings.background : '#000000'} onFocus={once} onChange={(e) => live({ background: e.target.value })} />
          </label>
        </div>
      )}
      {style === 'blur' && (
        <label className="erase-size">
          <span>Desenfoque</span>
          <Range min={0} max={100} value={settings.bgBlur ?? 50} onPointerDown={once} onChange={(e) => live({ bgBlur: Number(e.target.value) })} />
        </label>
      )}
      {style === 'transparent' && <p className="hint">Se exporta como PNG con transparencia (lo de cuadros no sale en la foto).</p>}
    </div>
  );
}
