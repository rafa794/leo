import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LOADING_STEPS, loadingTips, type LoadingContext } from '../lib/loadingTips';

const TIPS = loadingTips();

/**
 * The "magic" loading cover for AI jobs (like phone editors): a glowing orb that morphs, a light sweeping over the
 * picture, twinkling sparkles and "Cargando… N %". No talk of downloads or models: one percentage for the whole job.
 * `progress` 0…1 from the job's real source (download bytes, frames done, export…). Undefined = no real number yet:
 * then no percentage is shown (never an invented one). The number only goes up, and eases quickly to the real value.
 */
/** `label`: what is being done (default «Cargando…»); the percentage always shows */
/** `note`: a short line under the percentage (shown together with the tips); `onHide`: «Seguir editando» (the job keeps going) */
export default function AiLoader({ progress, onCancel, label, note, onHide, context = 'general' }: { progress?: number; onCancel?: () => void; label?: string; note?: string; onHide?: () => void; context?: LoadingContext }) {
  const steps = LOADING_STEPS[context];
  // no label given: rotating steps (a new one every ~1.6 s) and a random tip that changes every ~4.5 s
  // blur the app itself (the loader lives outside it): backdrop-filter didn't blur the picture in Android's WebView
  // layout effect: set before the first paint (a plain effect showed one sharp frame first)
  useLayoutEffect(() => {
    document.body.dataset.aiLoading = String(Number(document.body.dataset.aiLoading ?? 0) + 1);
    return () => {
      const v = Number(document.body.dataset.aiLoading ?? 1) - 1;
      if (v > 0) document.body.dataset.aiLoading = String(v);
      else delete document.body.dataset.aiLoading;
    };
  }, []);
  const [n, setN] = useState(0);
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length));
  useEffect(() => {
    const a = setInterval(() => setN((v) => v + 1), 1600);
    const b = setInterval(() => setTip((v) => (v + 1 + Math.floor(Math.random() * (TIPS.length - 1))) % TIPS.length), 4500);
    return () => (clearInterval(a), clearInterval(b));
  }, []);
  const text = label ?? (n === 0 ? 'Cargando…' : steps[Math.min(n - 1, steps.length - 1)]);
  // real progress only: never goes back, and no number at all until the job reports one
  const [shown, setShown] = useState<number | undefined>(progress);
  const target = useRef(progress);
  target.current = progress;
  useEffect(() => {
    const id = setInterval(() => {
      setShown((s) => {
        const t = target.current;
        if (t === undefined || !Number.isFinite(t)) return undefined; // this phase has no real number: hide it
        const v = Math.min(1, Math.max(0, t));
        return s === undefined ? v : Math.max(s, s + (v - s) * 0.5);
      });
    }, 100);
    return () => clearInterval(id);
  }, []);
  // over the WHOLE screen (portal), everything behind blurred: tiles and panels never show on top of it. The blur is
  // set here, inline: the CSS build keeps only `-webkit-backdrop-filter`, which Chromium (Android WebView) ignores, so
  // the photo showed through half-hidden, «floating» (22 Dec)
  return createPortal(
    <div className="ai-loader" data-testid="ai-loader" style={{ backdropFilter: 'blur(28px)' }} onPointerDown={(e) => e.stopPropagation()}>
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
        <span key={text} className="ai-step">{text}</span> {shown !== undefined && <b translate="no">{Math.floor(shown * 100)} %</b>}
      </div>
      {note && <p className="ai-note">{note}</p>}
      {!label && (
        <div key={tip} className="ai-tip">
          <small>Consejo</small>
          {TIPS[tip]}
        </div>
      )}
      {onHide && (
        <button className="ai-cancel" onClick={onHide}>
          Seguir editando
        </button>
      )}
      {onCancel && (
        <button className="ai-cancel" onClick={onCancel}>
          Cancelar
        </button>
      )}
    </div>,
    document.body,
  );
}

/**
 * The same job, NOT blocking: a slim line inside the tool's panel (label · real % · Cancelar) while the work runs in
 * the background and shows in the top bar's jobs pill too. `progress` follows the same rule as AiLoader: real or none.
 */
export function JobProgress({ progress, label = 'En segundo plano…', onCancel }: { progress?: number | null; label?: string; onCancel?: () => void }) {
  const pct = progress !== undefined && progress !== null && Number.isFinite(progress) ? Math.floor(Math.min(1, Math.max(0, progress)) * 100) : null;
  return (
    <div className="job-progress" role="status">
      <span className="jp-label">{label}</span>
      {pct !== null && <b translate="no">{pct} %</b>}
      {onCancel && (
        <button className="btn small" onClick={onCancel}>
          Cancelar
        </button>
      )}
      <small className="hint">Puedes seguir editando: lo verás arriba, en «En marcha».</small>
    </div>
  );
}
