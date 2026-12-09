import { useEffect, useState } from 'react';
import AiLoader from './AiLoader';
import { Loader2, X } from 'lucide-react';
import type { MediaClip } from '../types';
import { canSmooth, cancelSmooth, onSmoothJobs, removeSmooth, smoothFactor, smoothJob, smoothSlowMotion } from '../lib/smoothSlow';

/**
 * "Cámara lenta fluida" row for the speed panel: invents in-between frames with AI (lib/smoothSlow.ts) for a
 * slowed-down video clip, in the background (progress + cancel here and in the bottom-right card), "Quitar" to undo.
 */
export default function SmoothSlow({ clip }: { clip: MediaClip }) {
  const [, force] = useState(0);
  useEffect(() => onSmoothJobs(() => force((n) => n + 1)), []);
  if (clip.type !== 'video') return null;
  const job = smoothJob(clip.id);
  const applied = !!clip.smoothFrom;
  const slow = clip.speed < 0.99;
  const redo = applied && canSmooth(clip);

  if (job) {
    const pct = Math.round(job.progress * 100);
    return (
      <div className="fx-progress-box" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ marginBottom: 10 }}>
        <div className="fx-progress-head">
          <Loader2 size={13} className="spin" />
          <span>{job.label}</span>
          <span className="spacer" />
          <button className="btn small" onClick={() => cancelSmooth(clip.id)}>
            <X size={13} /> Cancelar
          </button>
        </div>
        <AiLoader progress={Math.max(2, pct) / 100} onCancel={() => cancelSmooth(clip.id)} />
        <p className="hint" style={{ margin: 0 }}>
          Puedes seguir editando mientras tanto.
        </p>
      </div>
    );
  }

  return (
    <>
      <div
        className={`toggle ${applied ? 'on' : ''}`}
        data-toggle="smooth-slow"
        style={{ marginBottom: 10, opacity: slow || applied ? 1 : 0.6 }}
        onClick={() => {
          if (applied) removeSmooth(clip.id);
          else if (canSmooth(clip)) void smoothSlowMotion(clip.id);
        }}
      >
        <div>
          <div style={{ fontWeight: 600 }}>
            Cámara lenta fluida <span className="badge">IA</span>
          </div>
          <div className="hint">Inventa fotogramas intermedios para que la cámara lenta no dé saltos. Tarda: se hace en segundo plano.</div>
          {!slow && !applied && <div className="hint">Baja la velocidad a menos de 1× para usarla.</div>}
        </div>
        <div className="switch" />
      </div>
      {applied && (
        <div className="btn-row" style={{ marginBottom: 10 }}>
          {redo && (
            <button className="btn small primary" onClick={() => void smoothSlowMotion(clip.id)}>
              {`Rehacer para ${smoothFactor(clip.speed)}× fotogramas`}
            </button>
          )}
          <button className="btn small" onClick={() => removeSmooth(clip.id)}>
            Quitar
          </button>
        </div>
      )}
    </>
  );
}
