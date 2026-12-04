import { useEffect, useMemo, useRef, useState } from 'react';
import { Aperture, Search, Sparkles, Wrench, X } from 'lucide-react';
import { searchEntries, type SearchEntry } from '../lib/toolSearch';
import { t } from '../i18n';

/** The search box + results of the photo editor's 🔍 (computers: left panel, phones: a sheet). */
export default function ToolSearch({ entries, onPicked }: { entries: SearchEntry[]; onPicked?: () => void }) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const results = useMemo(() => searchEntries(entries, q, t), [entries, q]);
  const icon = (e: SearchEntry) => (e.kind === 'tool' ? <Wrench size={15} /> : e.kind === 'effect' ? <Sparkles size={15} /> : <Aperture size={15} />);
  return (
    <div className="tool-search">
      <label className="tool-search-box">
        <Search size={16} />
        <input ref={input} value={q} placeholder="Busca una herramienta, efecto o filtro" onChange={(e) => setQ(e.target.value)} data-testid="tool-search" />
        {q && (
          <button className="icon-btn sm" title="Borrar" onClick={() => setQ('')}>
            <X size={14} />
          </button>
        )}
      </label>
      {!q && <p className="hint">Por ejemplo: pelo, borrar persona, acuarela, letras, niveles…</p>}
      {q && !results.length && <p className="hint">No hay nada con ese nombre.</p>}
      <div className="tool-search-results">
        {results.map((e) => (
          <button
            key={e.id}
            className="tool-item"
            data-search-result={e.id}
            onClick={() => {
              e.run();
              onPicked?.();
            }}
          >
            <span className="tool-item-icon">{icon(e)}</span>
            <span className="tool-item-label">
              {e.label}
              <span className="tool-search-where" translate="no">{e.group.split(' · ').map((x) => t(x)).join(' · ')}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
