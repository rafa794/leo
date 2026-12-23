/* The old «magic» orb cover lived here; every blocking wait now uses components/loaders (23 Dec). */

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
