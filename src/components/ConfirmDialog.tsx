import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';

/**
 * Leo's own "are you sure?" (instead of the browser's / Android's confirm box): `await askConfirm({...})` → true / false.
 * Mounted once in App (both layouts).
 */
interface Ask {
  title: string;
  message?: string;
  ok?: string;
  danger?: boolean;
  resolve: (v: boolean) => void;
}
const useAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

export function askConfirm(o: Omit<Ask, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    useAsk.getState().ask?.resolve(false);
    useAsk.setState({ ask: { ...o, resolve } });
  });
}

export default function ConfirmDialog() {
  const ask = useAsk((s) => s.ask);
  const okRef = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState(false);
  const done = (v: boolean) => {
    if (!ask) return;
    ask.resolve(v);
    setLeaving(true);
    setTimeout(() => {
      setLeaving(false);
      useAsk.setState({ ask: null });
    }, 120);
  };
  useEffect(() => {
    if (!ask) return;
    okRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ask) return null;
  return (
    <div className={`confirm-back ${leaving ? 'leaving' : ''}`} onPointerDown={(e) => e.target === e.currentTarget && done(false)}>
      <div className="confirm" role="alertdialog" aria-modal="true" data-testid="confirm">
        <b>{ask.title}</b>
        {ask.message && <p>{ask.message}</p>}
        <div className="confirm-btns">
          <button className="btn" onClick={() => done(false)}>
            Cancelar
          </button>
          <button ref={okRef} className={`btn ${ask.danger ? 'danger' : 'primary'}`} data-testid="confirm-ok" onClick={() => done(true)}>
            {ask.ok ?? 'Aceptar'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Selecting several projects (like phone galleries): a long press starts it, then taps add / remove.
 * `bind(id, open)` gives the card's handlers.
 */
export function useMultiSelect() {
  const [sel, setSel] = useState<Set<string> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longFired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s ?? []);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n.size ? n : null;
    });
  const bind = (id: string, open: () => void) => ({
    onPointerDown: (e: React.PointerEvent) => {
      longFired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        longFired.current = true;
        navigator.vibrate?.(15);
        toggle(id);
      }, 450);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10 && timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    },
    onPointerUp: () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    onPointerCancel: () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onClick: (e: React.MouseEvent) => {
      if (longFired.current) return;
      if (sel || e.metaKey || e.ctrlKey) toggle(id);
      else open();
    },
  });
  return { sel, setSel, toggle, bind, active: !!sel };
}
