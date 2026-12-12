import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Download, Loader2, Share2, TriangleAlert, X } from 'lucide-react';
import { cancelExport, dismissExport, useExports } from '../lib/exportQueue';
import { shareFile } from '../lib/platform';
import { openAbout } from './AboutDialog';
import { NUDGE_AT, markDonated, useSupport } from '../lib/support';
import { useBusy } from '../lib/busy';
import AiLoader from './AiLoader';
import { PhoneExportScreen } from '../mobile/MobileExport';

const compact = () => typeof matchMedia === 'function' && matchMedia('(max-width: 820px), (pointer: coarse)').matches;

/** Phones: a plain card with a progress bar (maintainer's rule, Dec 2026). The orb loader blurs the whole screen and
 * animates blend modes, heavy on a phone that is also encoding a video. */
function BarLoader({ progress, label, note, onCancel }: { progress?: number; label?: string; note?: string; onCancel?: () => void }) {
  const pct = progress === undefined || !Number.isFinite(progress) ? undefined : Math.round(Math.min(1, Math.max(0, progress)) * 100);
  return (
    <div className="bar-loader" data-testid="bar-loader">
      <b>{label ?? 'Cargando…'}</b>
      <div className={`progress ${pct === undefined ? 'indeterminate' : ''}`}>
        <div style={pct === undefined ? undefined : { width: `${pct}%` }} />
      </div>
      <span className="hint">{pct === undefined ? note ?? '' : `${pct} %${note ? ` · ${note}` : ''}`}</span>
      {onCancel && (
        <button className="icon-btn" title="Cancelar" onClick={onCancel}>
          <X size={16} />
        </button>
      )}
    </div>
  );
}

/** Background exports: a small card at the bottom right, so you can keep editing. */
export default function ExportJobs() {
  const tasks = useExports((s) => s.tasks);
  const [small, setSmall] = useState(false);
  const donated = useSupport((s) => s.donated);
  const busy = useBusy((s) => s.tasks);
  if (!tasks.length && !busy.some((b) => b.cover)) return null;
  const active = tasks.filter((t) => t.state === 'running' || t.state === 'queued' || t.state === 'saving').length;
  // maintainer's rule (Dec 2026): every wait uses the makeup loader (orb + tips + percentage), never a progress bar.
  // Optional background jobs (smooth-preview copies) stay quiet in the small card, without a bar.
  // only jobs marked `cover` block the editor (AI analyses that move the picture); everything else runs in the
  // background and shows in the top bar's jobs pill (JobsPill)
  const cover = busy.find((b) => b.cover);
  const exp = tasks.find((t) => t.state === 'running' || t.state === 'saving' || t.state === 'queued');
  if (cover)
    return (
      <div className="busy-cover" role="status">
        {compact() ? <BarLoader progress={cover.progress || undefined} label={cover.label} onCancel={cover.cancel} /> : <AiLoader key={cover.id} progress={cover.progress || undefined} label={cover.label} onCancel={cover.cancel} />}
      </div>
    );
  // phones: a full-screen page with the cover in a frame that fills up (also shows the result until closed)
  if (compact() && (exp || tasks.some((t) => t.state === 'done' || t.state === 'error'))) return <PhoneExportScreen />;
  if (exp)
    return (
      <div className="busy-cover" role="status">
        {compact() ? (
          <BarLoader progress={exp.progress} label={exp.state === 'queued' ? 'En cola…' : 'Exportando'} note={exp.label} onCancel={() => cancelExport(exp.id)} />
        ) : (
          <AiLoader key={exp.id} progress={exp.progress} label={exp.state === 'queued' ? 'En cola…' : 'Exportando'} note={exp.label} onCancel={() => cancelExport(exp.id)} />
        )}
      </div>
    );
  return (
    <div className="export-jobs">
      <div className="ej-head" onClick={() => setSmall(!small)}>
        <b>{active ? `Exportando ${active > 1 ? `(${active})` : ''}` : tasks.length ? 'Exportaciones' : 'En segundo plano'}</b>
        <span className="spacer" />
        {small ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </div>
      {/* background jobs live in the top bar's «En marcha» pill (JobsPill); this card is for exports */}
      {!small &&
        tasks.map((t) => (
          <div key={t.id} className={`ej-row ${t.state}`}>
            <div className="ej-title">
              {t.state === 'done' ? (
                <CheckCircle2 size={14} className="ok" />
              ) : t.state === 'error' ? (
                <TriangleAlert size={14} className="bad" />
              ) : t.state === 'cancelled' ? (
                <X size={14} />
              ) : (
                <Loader2 size={14} className="spin" />
              )}
              <span className="name" title={`${t.name}.mp4`}>
                {t.name}.mp4
              </span>
              <span className="hint">
                {t.opts.height}p · {t.opts.fps} fps
              </span>
              {t.state === 'running' || t.state === 'queued' ? (
                <button className="icon-btn sm" title="Cancelar" onClick={() => cancelExport(t.id)}>
                  <X size={13} />
                </button>
              ) : t.state !== 'saving' ? (
                <button className="icon-btn sm" title="Quitar de la lista" onClick={() => dismissExport(t.id)}>
                  <X size={13} />
                </button>
              ) : null}
            </div>
            {(t.state === 'running' || t.state === 'saving' || t.state === 'queued') && (
              <>
                <div className="hint">{t.label}</div>
              </>
            )}
            {t.state === 'done' && t.result && (
              <div className="ej-done">
                <span className="hint">
                  {(t.result.size / 1024 / 1024).toFixed(1)} MB · {Math.round(t.result.secs)} s · en {t.result.where}
                </span>
                {t.result.uri ? (
                  <button className="btn small primary" onClick={() => shareFile(t.result!.uri!, t.name).catch(() => {})}>
                    <Share2 size={13} /> Compartir
                  </button>
                ) : (
                  <a className="btn small" href={t.result.url} download={`${t.name}.mp4`}>
                    <Download size={13} /> Descargar otra vez
                  </a>
                )}
              </div>
            )}
            {t.state === 'error' && <div className="hint text-danger">{t.error}</div>}
            {t.state === 'done' && t.nudge && !donated && (
              <div className="coffee-nudge">
                <span>{`☕ ¡Ya llevas ${NUDGE_AT} vídeos hechos con Leo! Si te está sirviendo, puedes invitarme a un café. Solo te lo digo esta vez.`}</span>
                <div className="coffee-nudge-actions">
                  <button className="btn small coffee-yes" onClick={() => openAbout()}>
                    Invitar a un café
                  </button>
                  <button className="link coffee-done" onClick={markDonated}>
                    Ya he invitado
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
    </div>
  );
}
