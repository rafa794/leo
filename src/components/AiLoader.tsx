import { useEffect, useRef, useState } from 'react';

/**
 * The "magic" loading cover for AI jobs (like phone editors): a glowing orb that morphs, a light sweeping over the
 * picture, twinkling sparkles and "Cargando… N %". No talk of downloads or models: one percentage for the whole job.
 * `progress` 0…1 when known; undefined = still working (the number creeps on towards 97 % and never goes back).
 */
export default function AiLoader({ progress, onCancel }: { progress?: number; onCancel?: () => void }) {
  const [shown, setShown] = useState(progress ?? 0);
  const target = useRef(progress);
  target.current = progress;
  useEffect(() => {
    const id = setInterval(() => {
      setShown((s) => {
        const t = target.current;
        if (t !== undefined) return Math.max(s, Math.min(0.99, t));
        return Math.max(s, s + (0.97 - s) * 0.025);
      });
    }, 120);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="ai-loader" data-testid="ai-loader" onPointerDown={(e) => e.stopPropagation()}>
      <div className="ai-sweep" />
      <div className="ai-orb">
        <span />
        <span />
        <span />
      </div>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={`ai-spark s${i}`}>
          ✦
        </i>
      ))}
      <div className="ai-text">
        Cargando… <b translate="no">{Math.round(shown * 100)} %</b>
      </div>
      {onCancel && (
        <button className="ai-cancel" onClick={onCancel}>
          Cancelar
        </button>
      )}
    </div>
  );
}
