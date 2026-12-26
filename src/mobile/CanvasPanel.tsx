import { useState, type ReactNode } from 'react';
import { AlignEndHorizontal, Move, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, Expand, Shrink, Smartphone } from 'lucide-react';
import { LayerHead, Tile, TileRow, ToolSlider } from './Tiles';
import { MAIN_TRACK, useEditor } from '../store/editor';
import { markFormatChosen, originalSize } from '../lib/autoFormat';
import type { MediaClip } from '../types';

/**
 * "Lienzo" in the phone photo editor (like phone photo editors): the canvas shape as tiles drawn in their own
 * proportion, with the network each one is for; then the picture's size inside the canvas, fit / fill and align.
 * The picture keeps all its pixels: only the canvas (settings.width / height) and the photo's transform change.
 */

const ig = (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="3" y="3" width="18" height="18" rx="5" />
    <circle cx="12" cy="12" r="4" />
    <circle cx="17.3" cy="6.7" r="1" fill="currentColor" stroke="none" />
  </svg>
);
const reel = (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="5" y="2" width="14" height="20" rx="4" />
    <path d="M10.5 9.2v5.6l4.6-2.8z" fill="currentColor" stroke="none" />
  </svg>
);
const yt = (
  <svg viewBox="0 0 24 24" width="20" height="18" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="2" y="5" width="20" height="14" rx="4" />
    <path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor" stroke="none" />
  </svg>
);

const SHAPES: { id: string; label: string; rw: number; rh: number; icon?: ReactNode; hint?: string }[] = [
  { id: '1:1', label: '1:1', rw: 1, rh: 1, icon: ig, hint: 'Instagram' },
  { id: '4:5', label: '4:5', rw: 4, rh: 5, icon: ig, hint: 'Instagram' },
  { id: '9:16', label: '9:16', rw: 9, rh: 16, icon: reel, hint: 'TikTok · Reels · Shorts' },
  { id: 'phone', label: 'Pantalla', rw: 9, rh: 19.5, icon: <Smartphone size={18} />, hint: 'Fondo de pantalla del móvil' },
  { id: '16:9', label: '16:9', rw: 16, rh: 9, icon: yt, hint: 'YouTube' },
  { id: '3:4', label: '3:4', rw: 3, rh: 4 },
  { id: '4:3', label: '4:3', rw: 4, rh: 3 },
  { id: '2:3', label: '2:3', rw: 2, rh: 3 },
  { id: '3:2', label: '3:2', rw: 3, rh: 2 },
  { id: '21:9', label: '21:9', rw: 21, rh: 9 },
];

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** canvas size for a shape: as big as the photo's long side, so nothing is lost */
function sizeFor(rw: number, rh: number) {
  const o = originalSize();
  const long = o ? Math.max(o.width, o.height) : 2160;
  return rw >= rh ? { width: even(long), height: even((long * rh) / rw) } : { width: even((long * rw) / rh), height: even(long) };
}

export default function CanvasPanel() {
  const settings = useEditor((s) => s.settings);
  const [inPhoto, setInPhoto] = useState(false); // one row; «Foto» opens size / fit / align (Rafa 26 dic 2026)
  const base = useEditor((s) => s.clips.find((c) => c.trackId === MAIN_TRACK && c.type !== 'text' && c.type !== 'audio')) as MediaClip | undefined;
  const media = useEditor((s) => (base ? s.media.find((m) => m.id === base.mediaId) : undefined));
  const st = useEditor.getState();
  const orig = originalSize();
  const isOrig = !!orig && orig.width === settings.width && orig.height === settings.height;
  const ratio = settings.width / settings.height;
  const active = isOrig ? 'orig' : SHAPES.find((s) => Math.abs(s.rw / s.rh - ratio) < 0.01)?.id;

  // the picture inside the canvas (crop-aware): how much of each side it covers at scale 1
  const cr = base?.crop;
  const pw = (media?.width ?? 1) * (cr ? 1 - cr.l - cr.r : 1);
  const ph = (media?.height ?? 1) * (cr ? 1 - cr.t - cr.b : 1);
  const fit = Math.min(settings.width / pw, settings.height / ph);
  const cover = Math.max(settings.width / pw, settings.height / ph) / fit; // scale that fills the canvas
  const tr = base?.transform;
  const scale = tr?.scale ?? 1;
  const filled = scale >= cover - 0.005;
  // which way the picture can slide: up / down when it is wider than the canvas shape, else left / right
  const vertical = (pw * fit * scale) / settings.width >= (ph * fit * scale) / settings.height;

  const setShape = (w: number, h: number) => {
    markFormatChosen();
    st.setSettings({ width: w, height: h });
    if (base) st.updateClip(base.id, { transform: { ...base.transform, scale: 1, x: 0, y: 0 } }, false);
  };
  const setTr = (patch: Partial<NonNullable<typeof tr>>, commit = true) => base && st.updateClip(base.id, { transform: { ...base.transform, ...patch } }, commit);
  const align = (end: -1 | 1) => {
    if (!base) return;
    if (vertical) {
      const hf = (ph * fit * scale) / settings.height;
      setTr({ y: (end * (1 - hf)) / 2 });
    } else {
      const wf = (pw * fit * scale) / settings.width;
      setTr({ x: (end * (1 - wf)) / 2 });
    }
  };

  // a shape's tile: its own proportion drawn as an outline, all tiles the same size (Rafa 23 dic 2026)
  const glyph = (rw: number, rh: number, dashed?: boolean) => {
    const k = 22 / Math.max(rw, rh);
    return <i className="m-ratio" style={{ width: Math.max(10, rw * k), height: Math.max(10, rh * k), borderStyle: dashed ? 'dashed' : 'solid' }} />;
  };
  if (inPhoto)
    return (
    <div className="m-canvas">
      <LayerHead title="Foto" onBack={() => setInPhoto(false)} />
      <div className="m-canvas-row">
        <button className="icon-btn m-ib" title={vertical ? 'Arriba' : 'Izquierda'} disabled={!base} onClick={() => align(-1)}>
          {vertical ? <AlignStartHorizontal size={22} /> : <AlignStartVertical size={22} />}
        </button>
        <button className="icon-btn m-ib" title={vertical ? 'Abajo' : 'Derecha'} disabled={!base} onClick={() => align(1)}>
          {vertical ? <AlignEndHorizontal size={22} /> : <AlignEndVertical size={22} />}
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <ToolSlider
            label="Tamaño"
            value={scale}
            shown={`${Math.round(scale * 100)} %`}
            min={0.2}
            max={Math.max(2, cover * 1.5)}
            step={0.01}
            reset={1}
            disabled={!base}
            onStart={() => st.checkpoint()}
            onChange={(v) => setTr({ scale: v }, false)}
          />
        </div>
        <button className="icon-btn m-ib" title={filled ? 'Encajar: la foto entera' : 'Rellenar el lienzo'} disabled={!base} onClick={() => setTr({ scale: filled ? 1 : cover, x: 0, y: 0 })}>
          {filled ? <Shrink size={22} /> : <Expand size={22} />}
        </button>
      </div>
    </div>
    );
  return (
    <div className="m-canvas">
      <TileRow start>
        <Tile icon={<Move />} label="Foto" title="Tamaño y posición de la foto en el lienzo" disabled={!base} onClick={() => setInPhoto(true)} />
        {orig && <Tile icon={glyph(orig.width, orig.height, true)} label="Original" title="El tamaño de tu foto" on={active === 'orig'} onClick={() => setShape(orig.width, orig.height)} />}
        {SHAPES.map((s) => (
          <Tile key={s.id} icon={glyph(s.rw, s.rh)} label={s.label} title={s.hint} on={active === s.id} onClick={() => setShape(sizeFor(s.rw, s.rh).width, sizeFor(s.rw, s.rh).height)} />
        ))}
      </TileRow>
    </div>
  );
}
