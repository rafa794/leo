import { Fragment, type ReactNode, type Ref } from 'react';
import { Check, Eye, X } from 'lucide-react';
import { useCompact } from '../store/layout';
import { DockGrip } from '../mobile/Tiles';
import { UndoPill } from './UndoPill';
import { useEditor } from '../store/editor';
import { buzz } from './Preview';

/**
 * The head of a full-screen photo tool (Borrar, Quitar fondo, Retrato, Dibujar, Licuar): ✕ (closes and keeps the
 * work — there is no «Aplicar»), undo, redo, then the title (or a spacer) and the tool's own buttons (`children`).
 * Undo / redo here are the same steps as ⌘Z / ⇧⌘Z and the phone's back button (`useBack`).
 */
export function ToolHead({
  ref,
  onClose,
  closeId,
  closeDisabled,
  onUndo,
  canUndo,
  onRedo,
  canRedo,
  back,
  fwd,
  title,
  children,
  layer,
}: {
  ref?: Ref<HTMLDivElement>;
  onClose?: () => void;
  closeId?: string;
  closeDisabled?: boolean;
  onUndo: () => void;
  canUndo: boolean;
  onRedo?: () => void;
  canRedo?: boolean;
  /** steps back / forward for the pill's badges (default: 1 / 0 from canUndo / canRedo is not shown) */
  back?: number;
  fwd?: number;
  title?: ReactNode;
  children?: ReactNode;
  /** phones: a tile is open («✕ name ✓», its sliders below); both buttons go back to the tile row */
  layer?: { title: string; onBack: () => void };
}) {
  // ONE undo for the whole photo (Rafa, 23 Dec 2026): once the tool has no steps of its own left, ↶ / ↷ leave the
  // tool (nothing of it to keep) and go on through the photo's history, as outside the tool
  const projBack = useEditor((s) => s.past.length > 0);
  const projFwd = useEditor((s) => s.future.length > 0);
  const outer = (go: 'undo' | 'redo') => {
    onClose?.();
    setTimeout(() => useEditor.getState()[go](), 400); // (after the tool has closed)
  };
  const uUndo = canUndo || !onClose || closeDisabled ? onUndo : () => outer('undo');
  const uRedo = canRedo || !onClose || closeDisabled ? onRedo : () => outer('redo');
  const okUndo = canUndo || (!!onClose && !closeDisabled && projBack);
  const okRedo = !!canRedo || (!!onClose && !closeDisabled && projFwd);
  const compact = useCompact();
  if (compact)
    // phones (Rafa 26 dic 2026): the design canvas' panel head, like «Lienzo» — the tool's own buttons · centred title ·
    // ✓ (leaving keeps the work); ↶ ↷ float over the photo, just above the panel
    return (
      <div className="tool-bar m-dock-head" ref={ref}>
        <DockGrip />
        <div className="tool-undo-float">
          <UndoPill onUndo={uUndo} onRedo={uRedo ?? (onClose ? () => outer('redo') : undefined)} back={back ?? 0} fwd={fwd ?? 0} canUndo={okUndo} canRedo={okRedo} />
        </div>
        <span className="tdh-side">
          {layer ? (
            <button className="icon-btn" title="Volver" onClick={() => (buzz(6), layer.onBack())}>
              <X size={22} />
            </button>
          ) : (
            children
          )}
        </span>
        <b className="tdh-title">{layer ? layer.title : title}</b>
        <span className="tdh-side end">
          {layer ? (
            <button className="icon-btn" title="Hecho" onClick={() => (buzz(6), layer.onBack())}>
              <Check size={22} />
            </button>
          ) : onClose && (
            <button className="icon-btn" title="Hecho (se guarda)" data-testid={closeId} onClick={() => (buzz(6), onClose())} disabled={closeDisabled}>
              <Check size={22} />
            </button>
          )}
        </span>
      </div>
    );
  return (
    <div className="tool-bar" ref={ref}>
      {onClose && (
        <button className="icon-btn" title="Cerrar (se guarda)" data-testid={closeId} onClick={() => (buzz(6), onClose())} disabled={closeDisabled}>
          <X size={22} />
        </button>
      )}
      <UndoPill onUndo={uUndo} onRedo={uRedo ?? (onClose ? () => outer('redo') : undefined)} back={back ?? 0} fwd={fwd ?? 0} canUndo={okUndo} canRedo={okRedo} />
      {title ? <b className="tool-bar-title">{title}</b> : <span className="spacer" />}
      {children}
    </div>
  );
}

/** Press and hold to see the original photo. */
export function HoldCompare({ on, set }: { on: boolean; set: (on: boolean) => void }) {
  return (
    <button className={`icon-btn ${on ? 'active' : ''}`} title="Mantén pulsado para ver la foto original" onPointerDown={() => set(true)} onPointerUp={() => set(false)} onPointerLeave={() => set(false)}>
      <Eye size={20} />
    </button>
  );
}

export interface Tile<K extends string = string> {
  id: K;
  label: string;
  icon: ReactNode;
  title?: string;
  /** a thin line before it: a new group */
  sep?: boolean;
  /** has a value (a dot, `portrait-items` only) */
  on?: boolean;
  /** extra data-* attributes (test hooks) */
  data?: Record<string, string>;
}

/**
 * A row of tool tiles (icon over label), the picked one highlighted. `attr` puts the id in a data-* attribute (test
 * hooks); `items` uses the Retrato / Quitar fondo look (`portrait-items`) instead of `tool-tiles`.
 */
export function ToolTiles<K extends string>({
  tiles,
  active,
  onPick,
  attr,
  className,
  items,
}: {
  tiles: Tile<K>[];
  active?: K;
  onPick: (id: K) => void;
  attr?: string;
  className?: string;
  items?: boolean;
}) {
  const row = items ? 'portrait-items' : 'tool-tiles';
  const compact = useCompact();
  if (compact)
    // phones (Rafa 26 dic 2026): the design canvas' tiles (`mobile/Tiles.tsx` look) in every photo tool
    return (
      <div className={`m-tiles ${tiles.length > 5 ? 'start' : ''} ${className ?? ''}`}>
        {tiles.map((t) => (
          <button
            key={t.id}
            type="button"
            className={['m-tile', t.id === active && 'on active', t.on && 'dot'].filter(Boolean).join(' ')}
            title={t.title ?? t.label}
            aria-pressed={t.id === active}
            {...(attr ? { [attr]: t.id } : null)}
            {...t.data}
            onClick={() => (buzz(6), onPick(t.id))}
          >
            <span className="bx">{t.icon}</span>
            <span>{t.label}</span>
          </button>
        ))}
      </div>
    );
  return (
    <div className={className ? `${row} ${className}` : row}>
      {tiles.map((t) => (
        <Fragment key={t.id}>
          {t.sep && <span className="tile-sep" />}
          <button
            className={[items && 'portrait-item', t.id === active && 'active', t.on && 'on'].filter(Boolean).join(' ')}
            title={t.title ?? t.label}
            {...(attr ? { [attr]: t.id } : null)}
            {...t.data}
            onClick={() => (buzz(6), onPick(t.id))}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}
