import { useEffect, useRef, useState } from 'react';
import { Eye, X } from 'lucide-react';
import Range from './Range';
import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { replacePicture, sourceFrame } from '../lib/objectRemoval';
import { DEFAULT_BLUSH_COLOR, DEFAULT_LIPS_COLOR, RETOUCH_PRESET_AUTO, detectFaces, renderRetouch, type Face, type RetouchParams } from '../lib/faceRetouch';

export type RetouchTab = 'auto' | 'face' | 'skin' | 'makeup';

let openFn: ((clipId: string, tab: RetouchTab) => void) | null = null;
/** Face retouch (Retrato IA, Rostro, Piel, Maquillaje) for a photo clip. */
export function openRetouch(clipId: string, tab: RetouchTab = 'auto') {
  openFn?.(clipId, tab);
}

type Num = Exclude<keyof RetouchParams, 'lipsColor' | 'blushColor'>;
const SLIDERS: Record<Exclude<RetouchTab, 'auto'>, [Num, string, boolean][]> = {
  // [param, label, bipolar (−100…100)]
  face: [
    ['slimFace', 'Afinar cara', true],
    ['eyes', 'Ojos', true],
    ['nose', 'Nariz', true],
    ['mouth', 'Boca', true],
    ['smile', 'Sonrisa', true],
    ['chin', 'Barbilla', true],
    ['forehead', 'Frente', true],
  ],
  skin: [
    ['smooth', 'Suavizar', false],
    ['wrinkles', 'Arrugas', false],
    ['darkCircles', 'Ojeras', false],
    ['whiten', 'Blanquear dientes', false],
    ['brighten', 'Iluminar piel', true],
  ],
  makeup: [
    ['lips', 'Labios', false],
    ['blush', 'Colorete', false],
    ['brows', 'Cejas', false],
  ],
};
const TABS: [RetouchTab, string][] = [
  ['auto', 'Retrato IA'],
  ['face', 'Rostro'],
  ['skin', 'Piel'],
  ['makeup', 'Maquillaje'],
];
const LIPS = ['#c25563', '#e11d48', '#9f1239', '#f472b6', '#b45309', '#7c2d12'];
const BLUSH = ['#e8767c', '#f9a8d4', '#fb923c', '#e11d48'];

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
  const [tab, setTab] = useState<RetouchTab>(tab0);
  const [p, setP] = useState<RetouchParams>(tab0 === 'auto' ? { ...RETOUCH_PRESET_AUTO } : {});
  const [faces, setFaces] = useState<Face[] | null>(null);
  const [status, setStatus] = useState('Buscando caras…');
  const [dl, setDl] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  const fullRef = useRef<HTMLCanvasElement | null>(null); // the photo, full size
  const smallRef = useRef<HTMLCanvasElement | null>(null); // a ≤ 1280 px copy for the live preview
  const viewRef = useRef<HTMLCanvasElement>(null);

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
        setStatus(found.length ? '' : 'No se ha encontrado ninguna cara en esta foto. Prueba con una en la que se vea bien la cara.');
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
    if (!small || !view || !faces) return;
    const ctx = view.getContext('2d')!;
    if (compare || !faces.length) {
      ctx.drawImage(small, 0, 0);
      return;
    }
    const raf = requestAnimationFrame(() => {
      const out = renderRetouch(small, faces, p);
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.drawImage(out, 0, 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [p, faces, compare]);

  const set = (k: Num, v: number) => setP((o) => ({ ...o, [k]: v }));
  const apply = async () => {
    if (!clip || !media || !fullRef.current || !faces?.length) return;
    setBusy(true);
    try {
      const out = renderRetouch(fullRef.current, faces, p, document.createElement('canvas'));
      await replacePicture(clip.id, media, out, 'retocada', 'Retoque aplicado');
      onClose();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'No se pudo aplicar el retoque');
      setBusy(false);
    }
  };

  if (!clip || !media) return null;
  const sliders = tab === 'auto' ? null : SLIDERS[tab];
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal erase-modal retouch-modal" data-testid="retouch">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>Retoque</h3>
          <div style={{ flex: 'none', display: 'flex', gap: 4 }}>
            <button
              className={`icon-btn ${compare ? 'active' : ''}`}
              title="Mantén pulsado para ver la foto original"
              onPointerDown={() => setCompare(true)}
              onPointerUp={() => setCompare(false)}
              onPointerLeave={() => setCompare(false)}
            >
              <Eye size={18} />
            </button>
            <button className="icon-btn" onClick={onClose} title="Cerrar" disabled={busy}>
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="chips erase-modes">
          {TABS.map(([id, label]) => (
            <button key={id} className={`chip ${tab === id ? 'active' : ''}`} data-retouch-tab={id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="erase-stage">
          <canvas ref={viewRef} className="erase-view" />
          {(status || dl !== null) && <div className="erase-loading retouch-status">{dl !== null ? `Descargando el detector de caras… ${Math.round(dl * 100)} %` : status}</div>}
        </div>
        <div className="retouch-controls">
          {tab === 'auto' && (
            <>
              <p className="hint" style={{ margin: 0 }}>Un retoque natural de un toque: piel más lisa, menos ojeras, ojos y sonrisa un poco más vivos.</p>
              <div className="btn-row">
                <button className="btn small primary" onClick={() => setP({ ...RETOUCH_PRESET_AUTO })}>
                  Aplicar Retrato IA
                </button>
                <button className="btn small" onClick={() => setP({})}>
                  Quitar todo
                </button>
              </div>
            </>
          )}
          {sliders?.map(([k, label, bi]) => (
            <label key={k} className="erase-size retouch-row">
              <span>{label}</span>
              <Range min={bi ? -100 : 0} max={100} value={Math.round(((p[k] as number | undefined) ?? 0) * 100)} onChange={(e) => set(k, Number(e.target.value) / 100)} onDoubleClick={() => set(k, 0)} />
              <b className="num">{Math.round(((p[k] as number | undefined) ?? 0) * 100)}</b>
            </label>
          ))}
          {tab === 'makeup' && (
            <>
              <div className="retouch-colors">
                <span>Color de labios</span>
                {LIPS.map((c) => (
                  <button key={c} className={`te-swatch sm ${(p.lipsColor ?? DEFAULT_LIPS_COLOR) === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setP((o) => ({ ...o, lipsColor: c, lips: o.lips || 0.5 }))} />
                ))}
              </div>
              <div className="retouch-colors">
                <span>Color de colorete</span>
                {BLUSH.map((c) => (
                  <button key={c} className={`te-swatch sm ${(p.blushColor ?? DEFAULT_BLUSH_COLOR) === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setP((o) => ({ ...o, blushColor: c, blush: o.blush || 0.4 }))} />
                ))}
              </div>
            </>
          )}
        </div>
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <button className="btn block" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button className="btn primary block" data-testid="retouch-apply" disabled={!faces?.length || busy} onClick={() => void apply()}>
            {busy ? 'Aplicando…' : 'Aplicar'}
          </button>
        </div>
      </div>
    </div>
  );
}
