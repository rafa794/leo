import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import Range from './Range';
import { COLLAGE_RATIOS, layoutsFor, makeCollage, type Layout } from '../lib/collage';
import { useEditor } from '../store/editor';

let openFn: ((files: File[], done?: () => void) => void) | null = null;

/** Asks for photos, then opens the collage maker. `done` runs once the collage project is open. */
export function startCollage(done?: () => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = () => {
    const files = Array.from(input.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length) openFn?.(files.slice(0, 9), done);
  };
  input.click();
}

const COLORS = ['#ffffff', '#000000', '#f5f0e8', '#fde2e4', '#dbeafe', '#dcfce7', '#1f2937'];

export default function CollageDialog() {
  const [open, setOpen] = useState<{ files: File[]; done?: () => void } | null>(null);
  useEffect(() => {
    openFn = (files, done) => setOpen({ files, done });
    return () => {
      openFn = null;
    };
  }, []);
  return open ? <CollageMaker files={open.files} onClose={() => setOpen(null)} onDone={open.done} /> : null;
}

function CollageMaker({ files, onClose, onDone }: { files: File[]; onClose: () => void; onDone?: () => void }) {
  const layouts = layoutsFor(files.length);
  const [layout, setLayout] = useState<Layout>(layouts[0]);
  const [ratio, setRatio] = useState(0);
  const [gap, setGap] = useState(2);
  const [color, setColor] = useState('#ffffff');
  const [busy, setBusy] = useState(false);
  const urls = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  const [, W, H] = COLLAGE_RATIOS[ratio];
  const g = (gap / 100) * 0.1; // slider 0…100 → up to 10 % of the short side

  const create = async () => {
    setBusy(true);
    try {
      await makeCollage(files, layout, W, H, g, color);
      onClose();
      onDone?.();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo hacer el collage');
      setBusy(false);
    }
  };

  // preview: the cells as boxes over the background colour, with the same gap
  const preview = (l: Layout, big: boolean) => (
    <div className={`collage-prev ${big ? 'big' : ''}`} style={{ aspectRatio: `${W} / ${H}`, background: color }}>
      {l.cells.map((c, i) => {
        const gx = (big ? g : 0.02) * Math.min(W, H);
        return (
          <span
            key={i}
            style={{
              left: `${((c.x * (W - gx) + gx) / W) * 100}%`,
              top: `${((c.y * (H - gx) + gx) / H) * 100}%`,
              width: `${((c.w * (W - gx) - gx) / W) * 100}%`,
              height: `${((c.h * (H - gx) - gx) / H) * 100}%`,
              backgroundImage: big && urls[i] ? `url(${urls[i]})` : undefined,
            }}
          />
        );
      })}
    </div>
  );

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal collage-modal" data-testid="collage">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>{`Collage de ${files.length} fotos`}</h3>
          <div style={{ flex: 'none' }}>
            <button className="icon-btn" onClick={onClose} title="Cerrar" disabled={busy}>
              <X size={18} />
            </button>
          </div>
        </div>
        {preview(layout, true)}
        <div className="collage-layouts">
          {layouts.map((l) => (
            <button key={l.id} className={l.id === layout.id ? 'on' : ''} data-layout={l.id} onClick={() => setLayout(l)}>
              {preview(l, false)}
            </button>
          ))}
        </div>
        <div className="chips">
          {COLLAGE_RATIOS.map(([label], i) => (
            <button key={label} className={`chip ${i === ratio ? 'active' : ''}`} onClick={() => setRatio(i)}>
              {label}
            </button>
          ))}
        </div>
        <label className="erase-size" style={{ marginTop: 8 }}>
          <span>Separación</span>
          <Range min={0} max={100} value={gap} onChange={(e) => setGap(Number(e.target.value))} />
        </label>
        <div className="canvas-bg-swatches" style={{ marginTop: 8 }}>
          {COLORS.map((c) => (
            <button key={c} className={`te-swatch sm ${color === c ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => setColor(c)} />
          ))}
          <label className="te-swatch sm canvas-bg-pick" title="Otro color">
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          </label>
        </div>
        <p className="hint">Luego puedes mover, ampliar o retocar cada foto como una capa.</p>
        <button className="btn primary block" data-testid="collage-create" disabled={busy} onClick={() => void create()}>
          {busy ? 'Creando…' : 'Crear collage'}
        </button>
      </div>
    </div>
  );
}
