import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { useBusy } from '../lib/busy';

/**
 * «En marcha»: the background jobs (lib/busy.ts) as a pill in the top bar — how many and their average real progress.
 * A tap opens the list: each job with its real % and Cancelar. An export started meanwhile waits for them
 * (ExportDialog: «Exportaremos cuando termine») and then starts by itself.
 */
export default function JobsPill() {
  const all = useBusy((s) => s.tasks);
  const tasks = all.filter((t) => !t.cover);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', off);
    return () => window.removeEventListener('pointerdown', off);
  }, [open]);
  useEffect(() => {
    if (!tasks.length) setOpen(false);
  }, [tasks.length]);
  if (!tasks.length) return null;
  const known = tasks.filter((t) => t.progress > 0);
  const avg = known.length ? known.reduce((a, t) => a + Math.min(1, t.progress), 0) / known.length : null;
  return (
    <div className="jobs-pill-box" ref={box}>
      <button className="jobs-pill" data-testid="jobs-pill" title="Trabajos en segundo plano" onClick={() => setOpen(!open)}>
        <Loader2 size={14} className="spin" />
        <span>{tasks.length === 1 ? '1 en marcha' : `${tasks.length} en marcha`}</span>
        {avg !== null && <b translate="no">{Math.floor(avg * 100)} %</b>}
      </button>
      {open && (
        <div className="jobs-menu" role="menu">
          {tasks.map((t) => (
            <div key={t.id} className="jobs-row" data-busy={t.id}>
              <span className="name">{t.label}</span>
              {t.progress > 0 && <b translate="no">{Math.floor(Math.min(1, t.progress) * 100)} %</b>}
              {t.cancel && (
                <button className="icon-btn sm" title="Cancelar" onClick={t.cancel}>
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
          <p className="hint">Si exportas ahora, la exportación empieza sola cuando terminen.</p>
        </div>
      )}
    </div>
  );
}
