import { useEffect, useRef, useState } from 'react';
import { useCompact } from '../store/layout';
import GiftBow from './GiftBow';
import { Ban, SplitSquareHorizontal, Droplets, Eraser, Grid3x3, Hand, ImageUpscale, Paintbrush, Palette, ScanFace, Smile, Sparkles, Stamp, Wand2 } from 'lucide-react';
import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { openEraser } from './EraseDialog';
import { openDraw } from './DrawDialog';
import { openRetouch, type RetouchTab } from './RetouchLazy';
import { openLiquify } from './LiquifyDialog';
import { cancelUpscale, onUpscaleJobs, quickEnhanceClip, upscaleJob, upscalePhotoClip, upscaleSize } from '../lib/aiUpscale';
import WorkLoader from './loaders/WorkLoader';
import { MAIN_TRACK } from '../store/editor';

/**
 * Upscale, and in a photo project make the canvas follow (the export is the project's size: without this the bigger
 * picture would be shrunk back on export).
 */
async function upscale(clipId: string, factor: 2 | 4) {
  const before = useEditor.getState();
  const clip = before.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const oldMedia = before.media.find((m) => m.id === clip?.mediaId);
  const { width: W, height: H } = before.settings;
  await upscalePhotoClip(clipId, factor);
  const st = useEditor.getState();
  const now = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = st.media.find((m) => m.id === now?.mediaId);
  if (!clip || !oldMedia || !media || media.id === oldMedia.id || st.settings.mode !== 'photo' || clip.trackId !== MAIN_TRACK) return;
  const k = media.width / oldMedia.width;
  // the canvas grows by the same factor (same shape), as one undo step with the picture change
  useEditor.setState((s) => ({ settings: { ...s.settings, width: Math.round(W * k), height: Math.round(H * k) } }));
}

/**
 * "Retoque" (photos, like Hypic): every tool that changes the picture itself. Face tools and the brushes open their
 * own editor; each result is a new picture inside the project (undoable), so the original is never lost.
 */
export default function PhotoTools({ clip }: { clip: MediaClip }) {
  const face = (tab: RetouchTab) => () => openRetouch(clip.id, tab);
  const tiles: { id: string; label: string; icon: React.ReactNode; run: () => void; hint: string }[] = [
    { id: 'auto', label: 'Retrato IA', icon: <Sparkles size={20} />, run: face('auto'), hint: 'Retoque natural de un toque: piel, ojos y luz' },
    { id: 'face', label: 'Rostro', icon: <ScanFace size={20} />, run: face('face'), hint: 'Afinar la cara, ojos, nariz, boca, barbilla…' },
    { id: 'skin', label: 'Piel', icon: <Smile size={20} />, run: face('skin'), hint: 'Suavizar, arrugas, ojeras, dientes' },
    { id: 'makeup', label: 'Maquillaje', icon: <Palette size={20} />, run: face('makeup'), hint: 'Labios, colorete y cejas' },
    { id: 'liquify', label: 'Remodelar', icon: <Hand size={20} />, run: () => openLiquify(clip.id), hint: 'Deforma con el dedo: empujar, girar, reducir, aumentar' },
    { id: 'erase', label: 'Borrar con IA', icon: <Eraser size={20} />, run: () => openEraser(clip.id, 'erase'), hint: 'Pinta algo y la IA lo hace desaparecer' },
    { id: 'clone', label: 'Clonar', icon: <Stamp size={20} />, run: () => openEraser(clip.id, 'clone'), hint: 'Copia una zona de la foto sobre otra' },
    { id: 'mosaic', label: 'Mosaico', icon: <Grid3x3 size={20} />, run: () => openEraser(clip.id, 'mosaic'), hint: 'Pixela caras, matrículas o datos' },
    { id: 'blur', label: 'Desenfoque', icon: <Droplets size={20} />, run: () => openEraser(clip.id, 'blur'), hint: 'Desenfoca lo que pintes' },
    { id: 'draw', label: 'Pincel', icon: <Paintbrush size={20} />, run: () => openDraw(), hint: 'Dibuja encima: neón, rotulador, emojis, texto' },
  ];
  return (
    <div className="photo-tools" data-testid="photo-tools">
      <div className="photo-tool-grid">
        {tiles.map((t) => (
          <button key={t.id} className="photo-tool" data-photo-tool={t.id} title={t.hint} onClick={t.run}>
            {t.icon}
            <span>{t.label}</span>
            <GiftBow id={t.id} />
          </button>
        ))}
      </div>
      <UpscaleBox clip={clip} />
    </div>
  );
}

/** "Mejorar calidad con IA" ×2 / ×4 (Real-ESRGAN on the CPU, background job). */
export function UpscaleBox({ clip }: { clip: MediaClip }) {
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const [, force] = useState(0);
  useEffect(() => onUpscaleJobs(() => force((n) => n + 1)), []);
  const job = upscaleJob(clip.id);
  const w = media?.width ?? 0;
  const h = media?.height ?? 0;
  // the upscaler runs on the CPU: ~60 µs per source pixel on a fast laptop (one thread) — tell people before
  const minutes = Math.max(1, Math.round((w * h * 60e-6 * 1.4 * 2.5) / 60));
  const can2 = upscaleSize(w, h, 2).scale > 1.05;
  return (
      <div className="group" data-group="upscale">
        <div className="group-head">
          <b>
            <ImageUpscale size={14} /> Mejorar calidad con IA
          </b>
        </div>
        <p className="hint mt0">
          {w && h
            ? `Agranda la foto y recupera detalle (Real-ESRGAN, en tu dispositivo). Ahora: ${w}×${h}. Puede tardar unos ${minutes} min: se hace en segundo plano.`
            : 'Agranda la foto y recupera detalle (Real-ESRGAN, en tu dispositivo).'}
        </p>
        {job ? (
          <>
            <div className="prop-head">
              <span>{job.label}</span>
              <button className="btn small" onClick={() => cancelUpscale(clip.id)}>
                Cancelar
              </button>
            </div>
            {/* the editor-wide loader (busy task) shows the progress */}
            <p className="hint">{Math.round(job.progress * 100)} %</p>
          </>
        ) : (
          <div className="btn-row">
            <button className="btn small" data-upscale="2" disabled={!can2} onClick={() => void upscale(clip.id, 2)}>
              <Wand2 size={13} /> ×2
            </button>
            <button className="btn small" data-upscale="4" disabled={!can2} onClick={() => void upscale(clip.id, 4)}>
              <Wand2 size={13} /> ×4
            </button>
          </div>
        )}
        {!can2 && !!w && <p className="hint">Esta foto ya es muy grande para ampliarla más en este dispositivo.</p>}
      </div>
  );
}

/**
 * "Mejorar" on phones (minimal, like phone editors): Original · Mejorar (HD) · Comparar. The size is chosen by itself
 * (×4 for small photos, ×2 otherwise); a ring fills on the HD icon while it works (tap it again to stop).
 */
export function EnhancePanel({ clip }: { clip: MediaClip }) {
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const [, force] = useState(0);
  useEffect(() => onUpscaleJobs(() => force((n) => n + 1)), []);
  const job = upscaleJob(clip.id);
  const w = media?.width ?? 0;
  const h = media?.height ?? 0;
  const can = w > 0 && h > 0;
  const enhanced = !!clip.orig && clip.orig !== clip.mediaId;
  const compact = useCompact();
  const st = useEditor.getState();
  const original = () => {
    if (!enhanced || !clip.orig) return;
    st.checkpoint();
    st.updateClip(clip.id, { mediaId: clip.orig, orig: undefined }, false);
  };
  // before / after divider: on by itself when a «Mejorar» ends (here or «Más calidad con IA»), off when the panel closes
  const split = useSplit();
  const setSplit = (v: number | null) => void import('../lib/photoEdit').then((m) => m.usePhotoUi.setState({ split: v }));
  const busy = useRef(false);
  useEffect(() => {
    if (busy.current && !job && enhanced) setSplit(0.5);
    busy.current = !!job;
  });
  useEffect(() => () => setSplit(null), []);
  if (compact) {
    // phones (Rafa, 24 Dec 2026): ONE button. Before: «Mejorar» (big, golden); while it runs: «Cancelar»; after:
    // «Comparar» to show / hide the before / after divider (↶ takes the improvement back)
    return (
      <div className="m-enhance">
        {enhanced && !job ? (
          <button className={`cta m-enhance-btn ${split != null ? '' : 'ghost'}`} data-testid="enhance-compare" onClick={() => setSplit(split != null ? null : 0.5)}>
            <SplitSquareHorizontal size={20} /> {split != null ? 'Ocultar antes / después' : 'Ver antes / después'}
          </button>
        ) : (
          <button className={`cta m-enhance-btn ${job ? 'ghost' : ''}`} data-testid="enhance" disabled={!can} onClick={() => (job ? cancelUpscale(clip.id) : void quickEnhanceClip(clip.id))}>
            <ImageUpscale size={20} /> {job ? 'Cancelar' : 'Mejorar'}
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="enhance">
      <button className={`portrait-item ${!enhanced && !job ? 'active' : ''}`} onClick={original}>
        <Ban size={24} />
        <span>Original</span>
      </button>
      {/* the magic loading cover sits on the picture (UpscaleCover); this button cancels while it runs */}
      <button className={`portrait-item ${enhanced || job ? 'active' : ''}`} data-testid="enhance" disabled={!can} onClick={() => (job ? cancelUpscale(clip.id) : void quickEnhanceClip(clip.id))}>
        <ImageUpscale size={24} />
        <span>{job ? 'Cancelar' : 'Mejorar'}</span>
      </button>
      <button className={`portrait-item ${enhanced && split != null ? 'active' : ''}`} data-testid="enhance-compare" disabled={!enhanced} onClick={() => setSplit(split != null ? null : 0.5)}>
        <SplitSquareHorizontal size={24} />
        <span>Comparar</span>
      </button>
    </div>
  );
}

/** The divider's place (photoEdit is loaded late here: it stays out of this file's first load). */
function useSplit() {
  const [v, set] = useState<number | null>(null);
  useEffect(() => {
    let off = () => {};
    void import('../lib/photoEdit').then((m) => {
      set(m.usePhotoUi.getState().split);
      off = m.usePhotoUi.subscribe((s) => set(s.split));
    });
    return () => off();
  }, []);
  return v;
}

/** The AI loading cover over the picture while a quick "Mejorar" runs (phones). */
export function UpscaleCover({ clipId }: { clipId?: string }) {
  const [, force] = useState(0);
  useEffect(() => onUpscaleJobs(() => force((n) => n + 1)), []);
  const job = clipId ? upscaleJob(clipId) : undefined;
  if (!job?.quiet) return null;
  return <WorkLoader key={clipId} label="Mejorando la calidad…" progress={job.progress} onCancel={() => cancelUpscale(job.clipId)} />;
}
