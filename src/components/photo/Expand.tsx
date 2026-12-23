import { useEffect, useState } from 'react';
import { Expand as ExpandIcon } from 'lucide-react';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { EXPAND_RATIOS, cancelExpand, expandJob, expandLayout, expandPhotoClip, onExpandJobs, type ExpandRatio } from '../../lib/aiExpand';
import Range from '../Range';
import WorkLoader from '../loaders/WorkLoader';

/** «Ampliar con IA»: new shape (or more room) for the photo, the new borders filled by LaMa. */
export function ExpandPanel({ clip }: { clip: MediaClip }) {
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const [ratio, setRatio] = useState<ExpandRatio>('free');
  const [extra, setExtra] = useState(0.25);
  const [, force] = useState(0);
  useEffect(() => onExpandJobs(() => force((n) => n + 1)), []);
  const job = expandJob(clip.id);
  const w = media?.width ?? 0;
  const h = media?.height ?? 0;
  const r = EXPAND_RATIOS.find(([id]) => id === ratio)![2];
  const L = w && h ? expandLayout(w, h, r, extra) : null;
  const same = !L || (L.W === w && L.H === h);
  return (
    <div className="tool-body" data-testid="expand-panel">
      <p className="hint mt0">
        Hace la foto más grande y la IA inventa lo que falta por los lados, en tu dispositivo. Funciona mejor con fondos
        sencillos (cielo, pared, césped, arena); con personas u objetos cortados en el borde puede quedar raro.
      </p>
      <div className="tool-label">Forma</div>
      <div className="ratio-grid">
        {EXPAND_RATIOS.map(([id, label]) => (
          <button key={id} className={`ratio ${ratio === id ? 'active' : ''}`} data-expand-ratio={id} disabled={!!job} onClick={() => setRatio(id)}>
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="tool-label">Más espacio alrededor: {Math.round(extra * 100)} %</div>
      <Range min={0} max={1} step={0.05} value={extra} onChange={(e) => setExtra(+e.currentTarget.value)} disabled={!!job} />
      {L && <p className="hint">{`${w}×${h} → ${L.W}×${L.H}`}</p>}
      {job ? (
        // loader 2 over the editor (his choice 23 Dec), with the real % and Cancelar
        <>
          <p className="hint">Ampliando… {Math.round(job.progress * 100)} %</p>
          <WorkLoader label="Ampliando la foto con IA…" progress={job.progress} onCancel={() => cancelExpand(clip.id)} />
        </>
      ) : (
        <div className="btn-row">
          <button className="btn small primary" data-expand="go" disabled={same} onClick={() => void expandPhotoClip(clip.id, r, extra)}>
            <ExpandIcon size={13} /> Ampliar
          </button>
        </div>
      )}
    </div>
  );
}
