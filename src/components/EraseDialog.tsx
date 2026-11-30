import { useEffect, useRef, useState } from 'react';
import { Brush, Droplets, Eye, Grid3x3, MousePointerClick, RotateCcw, Square, Stamp, Trash2, X, Eraser } from 'lucide-react';
import Range from './Range';
import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import {
  cancelErase,
  eraseInImage,
  eraseInVideo,
  eraseJob,
  eraseOnCanvas,
  highQualityReady,
  onEraseJobs,
  replacePicture,
  sourceFrame,
  warmupEraser,
  type EraseQuality,
} from '../lib/objectRemoval';
import { LAMA_MB } from '../lib/aiModels';

/** What the dialog does: AI erase, or (photos) clone stamp / mosaic / blur painted by hand. */
export type EraseMode = 'erase' | 'clone' | 'mosaic' | 'blur';

let openFn: ((clipId: string, mode: EraseMode) => void) | null = null;
/** Opens "Borrar objetos" (or, for photos, Clonar / Mosaico / Desenfoque) for a photo or video clip. */
export function openEraser(clipId: string, mode: EraseMode = 'erase') {
  openFn?.(clipId, mode);
}

type Tool = 'brush' | 'box' | 'smart';

/**
 * "Borrar / mosaico" (like Hypic): paint over what should disappear (brush, box, or tap an object) and the AI fills it
 * in; on photos also Clonar (copy one place onto another), Mosaico (pixelate) and Desenfoque (blur) with a brush.
 * Photos: the result is a new picture (undoable). Videos: AI erase only, the same area on every frame, in the background.
 */
export default function EraseDialog() {
  const [open, setOpen] = useState<{ clipId: string; mode: EraseMode } | null>(null);
  useEffect(() => {
    openFn = (clipId, mode) => setOpen({ clipId, mode });
    return () => {
      openFn = null;
    };
  }, []);
  if (!open) return null;
  return <EraseEditor key={open.clipId + open.mode} clipId={open.clipId} mode0={open.mode} onClose={() => setOpen(null)} />;
}

const MODES: { id: EraseMode; label: string; icon: React.ReactNode }[] = [
  { id: 'erase', label: 'Borrar con IA', icon: <Eraser size={14} /> },
  { id: 'clone', label: 'Clonar', icon: <Stamp size={14} /> },
  { id: 'mosaic', label: 'Mosaico', icon: <Grid3x3 size={14} /> },
  { id: 'blur', label: 'Desenfoque', icon: <Droplets size={14} /> },
];

function EraseEditor({ clipId, mode0, onClose }: { clipId: string; mode0: EraseMode; onClose: () => void }) {
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const isVideo = media?.kind === 'video';
  const [mode, setMode] = useState<EraseMode>(isVideo ? 'erase' : mode0);
  const [tool, setTool] = useState<Tool>('brush');
  const [size, setSize] = useState(40);
  const [amount, setAmount] = useState(50); // mosaic cell / blur strength
  const [quality, setQuality] = useState<EraseQuality>(isVideo ? 'fast' : 'high');
  const [hqReady, setHqReady] = useState<boolean | null>(null);
  const [dl, setDl] = useState<number | null>(null); // model download 0…1
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [painted, setPainted] = useState(false);
  const [cloneFrom, setCloneFrom] = useState<{ x: number; y: number } | null>(null);
  const [, force] = useState(0);
  useEffect(() => onEraseJobs(() => force((n) => n + 1)), []);
  const job = eraseJob(clipId);

  const frameRef = useRef<HTMLCanvasElement | null>(null); // the clip's picture, full size
  const workRef = useRef<HTMLCanvasElement | null>(null); // clone / mosaic / blur result so far (photos)
  const fxRef = useRef<HTMLCanvasElement | null>(null); // the whole picture pixelated / blurred (revealed by painting)
  const viewRef = useRef<HTMLCanvasElement>(null); // what's shown (picture or preview)
  const maskRef = useRef<HTMLCanvasElement>(null); // red strokes, full size
  const history = useRef<ImageData[]>([]);
  const drag = useRef<{ x: number; y: number; snap: ImageData; offset?: { x: number; y: number } } | null>(null);
  const handMode = mode !== 'erase';

  // load the picture under the playhead (and warm the fast model up)
  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    void warmupEraser('fast').catch(() => {});
    void highQualityReady().then(setHqReady);
    sourceFrame(clip, media, useEditor.getState().time)
      .then((c) => {
        if (!alive) return;
        frameRef.current = c;
        for (const el of [viewRef.current!, maskRef.current!]) {
          el.width = c.width;
          el.height = c.height;
        }
        const work = document.createElement('canvas');
        work.width = c.width;
        work.height = c.height;
        work.getContext('2d')!.drawImage(c, 0, 0);
        workRef.current = work;
        viewRef.current!.getContext('2d')!.drawImage(c, 0, 0);
        setReady(true);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'No se pudo abrir la imagen'));
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // mosaic / blur: the whole picture made once, painting reveals it
  useEffect(() => {
    if (!ready || (mode !== 'mosaic' && mode !== 'blur')) return;
    const src = workRef.current!;
    const fx = document.createElement('canvas');
    fx.width = src.width;
    fx.height = src.height;
    const ctx = fx.getContext('2d')!;
    const long = Math.max(src.width, src.height);
    if (mode === 'mosaic') {
      const cell = Math.max(4, Math.round((long / 400) * (0.3 + (amount / 100) * 2.2)));
      const tiny = document.createElement('canvas');
      tiny.width = Math.max(1, Math.round(src.width / cell));
      tiny.height = Math.max(1, Math.round(src.height / cell));
      tiny.getContext('2d')!.drawImage(src, 0, 0, tiny.width, tiny.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiny, 0, 0, fx.width, fx.height);
    } else {
      ctx.filter = `blur(${Math.round((long / 1000) * (2 + (amount / 100) * 28))}px)`;
      ctx.drawImage(src, 0, 0);
      ctx.filter = 'none';
    }
    fxRef.current = fx;
  }, [ready, mode, amount]);

  const scale = () => {
    const el = maskRef.current!;
    return el.width / el.getBoundingClientRect().width;
  };
  const point = (e: React.PointerEvent) => {
    const r = maskRef.current!.getBoundingClientRect();
    const k = scale();
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const mctx = () => maskRef.current!.getContext('2d', { willReadFrequently: true })!;
  const vctx = () => viewRef.current!.getContext('2d')!;

  const showPicture = () => {
    setPreview(false);
    vctx().drawImage(handMode ? workRef.current! : frameRef.current!, 0, 0);
  };

  /* ---- hand tools (photos): clone / mosaic / blur painted straight into the work picture ---- */
  const handStroke = (a: { x: number; y: number }, b: { x: number; y: number }, offset?: { x: number; y: number }) => {
    const work = workRef.current!.getContext('2d')!;
    const r = (size * scale()) / 2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(len / (r / 3)));
    work.save();
    work.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      work.moveTo(x + r, y);
      work.arc(x, y, r, 0, Math.PI * 2);
    }
    work.clip();
    if (mode === 'clone' && offset) work.drawImage(frameRef.current!, offset.x, offset.y);
    else if (fxRef.current) work.drawImage(fxRef.current, 0, 0);
    work.restore();
    vctx().drawImage(workRef.current!, 0, 0);
  };

  const down = async (e: React.PointerEvent) => {
    if (!ready || busy || job) return;
    const p = point(e);
    if (handMode) {
      if (mode === 'clone' && (!cloneFrom || e.altKey)) {
        setCloneFrom(p); // first tap (or ⌥/Alt + click) = where to copy from
        return;
      }
      (e.target as Element).setPointerCapture(e.pointerId);
      const work = workRef.current!;
      history.current.push(work.getContext('2d')!.getImageData(0, 0, work.width, work.height));
      if (history.current.length > 12) history.current.shift();
      const offset = mode === 'clone' && cloneFrom ? { x: p.x - cloneFrom.x, y: p.y - cloneFrom.y } : undefined;
      drag.current = { ...p, snap: history.current[history.current.length - 1], offset };
      handStroke(p, p, offset);
      setPainted(true);
      return;
    }
    if (preview) showPicture();
    const ctx = mctx();
    const snap = ctx.getImageData(0, 0, maskRef.current!.width, maskRef.current!.height);
    history.current.push(snap);
    if (history.current.length > 20) history.current.shift();
    if (tool === 'smart') {
      setBusy('Buscando el objeto…');
      setError(null);
      try {
        const { selectAt, loadMagicTouch } = await import('../ai/magicTouch');
        await loadMagicTouch((p) => setDl(p < 1 ? p : null));
        setDl(null);
        const sel = await selectAt(frameRef.current!, p.x, p.y);
        const el = maskRef.current!;
        const img = ctx.getImageData(0, 0, el.width, el.height);
        for (let i = 0; i < sel.length; i++)
          if (sel[i]) {
            img.data[i * 4] = 255;
            img.data[i * 4 + 1] = 40;
            img.data[i * 4 + 2] = 80;
            img.data[i * 4 + 3] = 255;
          }
        ctx.putImageData(img, 0, 0);
        setPainted(true);
      } catch (err) {
        history.current.pop();
        setError(err instanceof Error ? err.message : 'No se pudo seleccionar');
      } finally {
        setBusy(null);
        setDl(null);
      }
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { ...p, snap };
    if (tool === 'brush') stroke(p, p);
  };
  const stroke = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const ctx = mctx();
    ctx.strokeStyle = ctx.fillStyle = 'rgba(255, 40, 80, 1)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = size * scale();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x + 0.01, b.y);
    ctx.stroke();
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    if (handMode) {
      handStroke(d, p, d.offset);
      d.x = p.x;
      d.y = p.y;
      return;
    }
    if (tool === 'brush') {
      stroke(d, p);
      d.x = p.x;
      d.y = p.y;
    } else if (tool === 'box') {
      const ctx = mctx();
      ctx.putImageData(d.snap, 0, 0);
      ctx.fillStyle = 'rgba(255, 40, 80, 1)';
      ctx.fillRect(Math.min(d.x, p.x), Math.min(d.y, p.y), Math.abs(p.x - d.x), Math.abs(p.y - d.y));
    }
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    if (!handMode) setPainted(true);
  };

  /** 255 where painted, the picture's size */
  const maskBytes = () => {
    const el = maskRef.current!;
    const d = mctx().getImageData(0, 0, el.width, el.height).data;
    const m = new Uint8Array(el.width * el.height);
    let any = false;
    for (let i = 0; i < m.length; i++)
      if (d[i * 4 + 3] > 20) {
        m[i] = 255;
        any = true;
      }
    return any ? m : null;
  };

  const undo = () => {
    const prev = history.current.pop();
    if (handMode) {
      if (prev) workRef.current!.getContext('2d')!.putImageData(prev, 0, 0);
      vctx().drawImage(workRef.current!, 0, 0);
      setPainted(history.current.length > 0);
      return;
    }
    if (prev) mctx().putImageData(prev, 0, 0);
    if (preview) showPicture();
    setPainted(!!maskBytes());
  };
  const clear = () => {
    if (handMode) {
      const work = workRef.current!.getContext('2d')!;
      history.current.push(work.getImageData(0, 0, workRef.current!.width, workRef.current!.height));
      work.drawImage(frameRef.current!, 0, 0);
      vctx().drawImage(workRef.current!, 0, 0);
      setPainted(false);
      return;
    }
    history.current.push(mctx().getImageData(0, 0, maskRef.current!.width, maskRef.current!.height));
    mctx().clearRect(0, 0, maskRef.current!.width, maskRef.current!.height);
    if (preview) showPicture();
    setPainted(false);
  };
  const switchMode = (m: EraseMode) => {
    if (m === mode) return;
    history.current = [];
    mctx().clearRect(0, 0, maskRef.current!.width, maskRef.current!.height);
    workRef.current?.getContext('2d')!.drawImage(frameRef.current!, 0, 0);
    if (frameRef.current) vctx().drawImage(frameRef.current, 0, 0);
    setPreview(false);
    setPainted(false);
    setCloneFrom(null);
    setMode(m);
  };

  const progress = (p: number) => setDl(p < 1 ? p : null);

  const doPreview = async () => {
    const m = maskBytes();
    if (!m || !frameRef.current) return;
    setBusy('Borrando…');
    setError(null);
    try {
      const c = document.createElement('canvas');
      c.width = frameRef.current.width;
      c.height = frameRef.current.height;
      c.getContext('2d')!.drawImage(frameRef.current, 0, 0);
      await eraseOnCanvas(c, m, quality, progress);
      vctx().drawImage(c, 0, 0);
      setPreview(true);
      if (quality === 'high') setHqReady(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo borrar');
    } finally {
      setBusy(null);
      setDl(null);
    }
  };

  const apply = async () => {
    if (!clip || !media) return;
    setError(null);
    if (handMode) {
      setBusy('Guardando…');
      try {
        const label = mode === 'clone' ? 'clonado' : mode === 'mosaic' ? 'mosaico' : 'desenfoque';
        await replacePicture(clip.id, media, workRef.current!, label, 'Foto retocada');
        onClose();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo guardar');
      } finally {
        setBusy(null);
      }
      return;
    }
    const m = maskBytes();
    if (!m) return;
    if (!isVideo) {
      setBusy('Borrando…');
      try {
        // already previewed: keep exactly that picture
        if (preview) await replacePicture(clip.id, media, viewRef.current!, 'sin objetos', 'Objeto borrado');
        else await eraseInImage(clip.id, m, quality, progress);
        onClose();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo borrar');
      } finally {
        setBusy(null);
        setDl(null);
      }
      return;
    }
    // video: it runs in the background (progress in the bottom-right card) so you can keep editing
    const el = maskRef.current!;
    void eraseInVideo(clip.id, m, el.width, el.height);
    useEditor.getState().setStatus('Borrando objetos en segundo plano: puedes seguir editando');
    onClose();
  };

  if (!clip || !media) return null;
  const frames = isVideo ? Math.round(clip.duration * clip.speed * 30) : 1;

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !job && !busy && onClose()}>
      <div className="modal erase-modal" data-mode={mode}>
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>{isVideo ? 'Borrar objetos' : 'Borrar / mosaico'}</h3>
          <div style={{ flex: 'none' }}>
            <button className="icon-btn" disabled={!!job || !!busy} onClick={onClose} title="Cerrar">
              <X size={18} />
            </button>
          </div>
        </div>
        {!isVideo && (
          <div className="chips erase-modes">
            {MODES.map((m) => (
              <button key={m.id} className={`chip ${mode === m.id ? 'active' : ''}`} data-erase-mode={m.id} onClick={() => switchMode(m.id)}>
                {m.icon} {m.label}
              </button>
            ))}
          </div>
        )}
        <p className="hint" style={{ marginTop: 4 }}>
          {mode === 'erase'
            ? 'Pinta encima de lo que quieres quitar, o toca un objeto con «Selección inteligente». La IA rellena el hueco con lo que debería haber detrás, en tu dispositivo.'
            : mode === 'clone'
              ? cloneFrom
                ? 'Ahora pinta donde quieras copiarlo. (Para elegir otro origen, mantén Alt al hacer clic o pulsa «Elegir origen».)'
                : 'Toca primero el sitio que quieres copiar (el origen).'
              : mode === 'mosaic'
                ? 'Pinta encima de lo que quieres pixelar (caras, matrículas, datos…).'
                : 'Pinta encima de lo que quieres desenfocar.'}
        </p>

        <div className="erase-stage">
          <canvas ref={viewRef} className="erase-view" />
          <canvas
            ref={maskRef}
            className={`erase-mask ${preview ? 'hidden-strokes' : ''}`}
            data-testid="erase-mask"
            onPointerDown={(e) => void down(e)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            style={{ cursor: tool === 'smart' && !handMode ? 'pointer' : tool === 'box' && !handMode ? 'cell' : 'crosshair' }}
          />
          {mode === 'clone' && cloneFrom && maskRef.current && (
            <span
              className="clone-origin"
              style={{ left: `${(cloneFrom.x / maskRef.current.width) * 100}%`, top: `${(cloneFrom.y / maskRef.current.height) * 100}%` }}
            />
          )}
          {!ready && !error && <div className="erase-loading">Cargando imagen…</div>}
          {busy && <div className="erase-loading">{busy}</div>}
        </div>

        <div className="erase-tools">
          {!handMode && (
            <div className="chips">
              <button className={`chip ${tool === 'brush' ? 'active' : ''}`} data-erase="brush" onClick={() => setTool('brush')}>
                <Brush size={13} /> Pincel
              </button>
              <button className={`chip ${tool === 'box' ? 'active' : ''}`} data-erase="box" onClick={() => setTool('box')}>
                <Square size={13} /> Recuadro
              </button>
              <button className={`chip ${tool === 'smart' ? 'active' : ''}`} data-erase="smart" onClick={() => setTool('smart')} title="Toca un objeto y se selecciona solo">
                <MousePointerClick size={13} /> Selección inteligente
              </button>
            </div>
          )}
          {mode === 'clone' && cloneFrom && (
            <button className="btn small" onClick={() => setCloneFrom(null)}>
              Elegir origen
            </button>
          )}
          {(handMode || tool === 'brush') && (
            <label className="erase-size">
              <span>Tamaño</span>
              <Range min={8} max={160} value={size} onChange={(e) => setSize(Number(e.target.value))} />
            </label>
          )}
          {(mode === 'mosaic' || mode === 'blur') && (
            <label className="erase-size">
              <span>{mode === 'mosaic' ? 'Cuadros' : 'Intensidad'}</span>
              <Range min={0} max={100} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
            </label>
          )}
          <button className="icon-btn" title="Deshacer trazo" onClick={undo} disabled={!!job || !!busy}>
            <RotateCcw size={16} />
          </button>
          <button className="icon-btn" title="Empezar de nuevo" onClick={clear} disabled={!!job || !!busy}>
            <Trash2 size={16} />
          </button>
        </div>

        {mode === 'erase' && !isVideo && (
          <div className="erase-quality">
            <span>Calidad</span>
            <div className="seg">
              <button className={quality === 'high' ? 'on' : ''} data-quality="high" onClick={() => setQuality('high')}>
                Alta (IA LaMa)
              </button>
              <button className={quality === 'fast' ? 'on' : ''} data-quality="fast" onClick={() => setQuality('fast')}>
                Rápida
              </button>
            </div>
            {quality === 'high' && hqReady === false && (
              <span className="hint">{`La primera vez se descarga el modelo (unos ${LAMA_MB} MB) y se guarda en tu dispositivo.`}</span>
            )}
          </div>
        )}
        {dl !== null && (
          <>
            <p className="hint">{`Descargando el modelo de IA… ${Math.round(dl * 100)} %`}</p>
            <div className="progress">
              <div style={{ width: `${Math.round(dl * 100)}%` }} />
            </div>
          </>
        )}

        {isVideo && !job && (
          <p className="hint">
            {`En vídeo se borra la misma zona en los ${frames} fotogramas del clip (unos ${Math.max(1, Math.ceil(frames / 60))} min, en segundo plano mientras sigues editando): va mejor con la cámara quieta y cosas que no se mueven (un logo, una persona parada…).`}
          </p>
        )}
        {job && (
          <>
            <div className="prop-head">
              <span>{job.label}</span>
              <button className="btn small" onClick={() => cancelErase(clip.id)}>
                Cancelar
              </button>
            </div>
            <div className="progress">
              <div style={{ width: `${Math.round(job.progress * 100)}%` }} />
            </div>
          </>
        )}
        {error && <p className="hint" style={{ color: 'var(--danger)' }}>{error}</p>}

        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          {!handMode && (
            <button className="btn block" disabled={!ready || !painted || !!busy || !!job} onClick={() => (preview ? showPicture() : void doPreview())}>
              <Eye size={15} /> {preview ? 'Ver original' : 'Vista previa'}
            </button>
          )}
          <button className="btn primary block" data-testid="erase-apply" disabled={!ready || !painted || !!busy || !!job} onClick={() => void apply()}>
            {busy ?? (isVideo ? 'Borrar en todo el clip' : handMode ? 'Aplicar' : 'Borrar')}
          </button>
        </div>
      </div>
    </div>
  );
}
