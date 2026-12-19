import { useEffect, useState } from 'react';
import { Lightbulb } from 'lucide-react';
import Range from './Range';
import { useEditor } from '../store/editor';
import type { MediaClip, Relight } from '../types';
import { RELIGHT_DEFAULT, RELIGHT_PRESETS, analyzeRelight, onRelightJobs, relightCovers, relightJob } from '../lib/relight';
import { relightThumb } from '../lib/relightThumbs';

/** «Iluminación» of a video clip (lib/relight.ts): desktop inspector group and phone «Luz» panel. */
export default function RelightPanel({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [, force] = useState(0);
  useEffect(() => onRelightJobs(() => force((n) => n + 1)), []);
  // Android: the native face model gets ready while a style is being picked (its first run takes ~3 s)
  useEffect(() => {
    if (!clip.relight?.data) void Promise.all([import('../lib/nativeVision'), import('../lib/faceRetouch')]).then(([v, f]) => v.warmNativeFaces(f.FACE_MODEL_URL));
  }, [clip.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const job = relightJob(clip.id);
  const r = clip.relight;
  const set = (patch: Partial<Relight>, commit = true) => store.updateClip(clip.id, { relight: { ...(r ?? RELIGHT_DEFAULT), ...patch } }, commit);
  const pick = (id: Relight['preset'], angle: number) => {
    set({ preset: id, angle, on: true });
    if (!r?.data && !job) void analyzeRelight(clip.id);
  };

  return (
    <div className="relight">
      <div className="look-grid">
        {RELIGHT_PRESETS.map((p) => (
          <button key={p.id} title={p.hint} className={`look ${r?.on && r.preset === p.id ? 'active' : ''}`} onClick={() => pick(p.id, p.angle)}>
            <span className="look-img">
              <img src={relightThumb(p.id, p.angle)} alt="" draggable={false} />
            </span>
            {p.label}
          </button>
        ))}
        {r && (
          <button className={`look ${!r.on ? 'active' : ''}`} title="Sin luz (se guardan las caras encontradas)" onClick={() => set({ on: false })}>
            <span className="look-img">
              <img src={relightThumb('none')} alt="" draggable={false} />
            </span>
            Ninguna
          </button>
        )}
      </div>
      {job && !job.error ? (
        <>
          <p className="hint mb0">Buscando caras… solo una vez por clip.</p>
        </>
      ) : !r?.data ? (
        <>
          {job?.error && <p className="hint text-danger mt0">{job.error}</p>}
          {job?.error && (
            <button className="btn small primary" onClick={() => void analyzeRelight(clip.id)}>
              <Lightbulb size={14} /> Reintentar
            </button>
          )}
          <p className="hint mb0" title="Leo busca las caras del clip una vez, en tu dispositivo, y las ilumina en cada fotograma">Elige una luz para las caras.</p>
        </>
      ) : (
        <>
          {job?.error && <p className="hint text-danger mt0">{job.error}</p>}
          <div className="prop">
            <div className="prop-head">
              <span>Intensidad</span>
              <b>{r.strength}</b>
            </div>
            <Range min={0} max={100} value={r.strength} onPointerDown={() => store.checkpoint()} onChange={(e) => set({ strength: Number(e.target.value) }, false)} />
          </div>
          <div className="prop">
            <div className="prop-head">
              <span title="De dónde viene la luz: izquierda, arriba o derecha">Dirección</span>
              <b>{r.angle}°</b>
            </div>
            <Range min={-120} max={120} value={r.angle} onPointerDown={() => store.checkpoint()} onChange={(e) => set({ angle: Number(e.target.value) }, false)} />
          </div>
          {!relightCovers(clip) && (
            <p className="hint" style={{ color: '#fbbf24', margin: '0 0 8px' }}>
              Has alargado el clip más allá de lo analizado: vuelve a buscar las caras.
            </p>
          )}
          <div className="btn-row mb0">
            <button className="btn small" onClick={() => void analyzeRelight(clip.id)} title="Volver a buscar las caras (por ejemplo, tras alargar el clip)">
              Volver a analizar
            </button>
            <button className="btn small" onClick={() => store.updateClip(clip.id, { relight: undefined })}>
              Quitar
            </button>
          </div>
        </>
      )}
    </div>
  );
}
