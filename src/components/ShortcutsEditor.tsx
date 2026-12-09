import { useEffect, useState } from 'react';
import { Plus, RotateCcw, X } from 'lucide-react';
import { ACTION_GROUPS, ACTION_LABEL, activeKeys, comboLabel, comboOf, PRESETS, presetKeys, resetAction, setActionKeys, setPreset, useKeymap, type ActionId } from '../lib/keymap';

let waiting = false;
/** True while the screen waits for a key (the editor's shortcuts stay quiet meanwhile). */
export const capturing = () => waiting;

/** Configuración → Atajos: a preset (Leo / Premiere / DaVinci) and each action's keys, changeable one by one. */
export default function ShortcutsEditor() {
  const km = useKeymap();
  const keys = activeKeys(km);
  const preset = presetKeys(km.preset);
  const [capture, setCapture] = useState<ActionId | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    waiting = !!capture;
    if (!capture) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        setCapture(null);
        return;
      }
      const c = comboOf(e);
      if (!c) return;
      const owner = (Object.keys(keys) as ActionId[]).find((id) => id !== capture && keys[id].includes(c));
      setActionKeys(capture, [...keys[capture].filter((k) => k !== c), c]);
      setNote(owner ? `${comboLabel(c)} era de «${ACTION_LABEL[owner]}»: ahora es de «${ACTION_LABEL[capture]}».` : null);
      setCapture(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      waiting = false;
    };
  }, [capture, keys]);

  const q = filter.trim().toLowerCase();
  return (
    <div className="keys-editor">
      <div className="set-row">
        <div className="set-label">Teclas de partida</div>
        <div className="set-ctl">
          <div className="set-seg" data-pref="keymap">
            {PRESETS.map(([id, label]) => (
              <button key={id} type="button" className={km.preset === id ? 'active' : ''} onClick={() => (setPreset(id), setNote(null))}>
                {label}
              </button>
            ))}
          </div>
          <div className="set-hint">Elige las de tu editor de siempre y cambia las que quieras: clic en + y pulsa la combinación. Esc cancela.</div>
        </div>
      </div>
      <input className="input keys-filter" placeholder="Buscar acción…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      {note && <p className="hint set-note">{note}</p>}
      {ACTION_GROUPS.map((g) => {
        const list = g.actions.filter(([, label]) => !q || label.toLowerCase().includes(q));
        if (!list.length) return null;
        return (
          <div key={g.name} className="keys-group">
            <h4>{g.name}</h4>
            {list.map(([id, label]) => {
              const changed = JSON.stringify(keys[id]) !== JSON.stringify(preset[id]);
              return (
                <div key={id} className="keys-row" data-action={id}>
                  <span className="keys-label">{label}</span>
                  <span className="keys-chips">
                    {keys[id].map((k) => (
                      <span key={k} className="kbd-chip">
                        <kbd translate="no">{comboLabel(k)}</kbd>
                        <button className="kbd-x" title="Quitar esta tecla" onClick={() => setActionKeys(id, keys[id].filter((x) => x !== k))}>
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                    <button className={`kbd-add ${capture === id ? 'active' : ''}`} title="Añadir una tecla" onClick={() => setCapture(capture === id ? null : id)}>
                      {capture === id ? 'Pulsa una tecla…' : <Plus size={13} />}
                    </button>
                    {changed && (
                      <button className="kbd-add" title="Volver a las teclas de partida" onClick={() => resetAction(id)}>
                        <RotateCcw size={12} />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
