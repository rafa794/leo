import { Fragment, type ReactNode, type Ref } from 'react';
import { Eye, Redo2, Undo2, X } from 'lucide-react';
import { buzz } from './Preview';

/** Undo / redo were pressed without any sign (the picture can change little): a quick press animation + a tiny buzz. */
function pressed(el: HTMLElement) {
  el.classList.remove('pressed');
  void el.offsetWidth; // (restart the animation on quick repeated taps)
  el.classList.add('pressed');
  buzz();
}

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
  title,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  onClose?: () => void;
  closeId?: string;
  closeDisabled?: boolean;
  onUndo: () => void;
  canUndo: boolean;
  onRedo?: () => void;
  canRedo?: boolean;
  title?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="tool-bar" ref={ref}>
      {onClose && (
        <button className="icon-btn" title="Cerrar (se guarda)" data-testid={closeId} onClick={onClose} disabled={closeDisabled}>
          <X size={22} />
        </button>
      )}
      <button className="icon-btn" title="Deshacer (⌘Z)" onClick={(e) => (pressed(e.currentTarget), onUndo())} onAnimationEnd={(e) => e.currentTarget.classList.remove('pressed')} disabled={!canUndo}>
        <Undo2 size={20} />
      </button>
      {onRedo && (
        <button className="icon-btn" title="Rehacer (⇧⌘Z)" onClick={(e) => (pressed(e.currentTarget), onRedo())} onAnimationEnd={(e) => e.currentTarget.classList.remove('pressed')} disabled={!canRedo}>
          <Redo2 size={20} />
        </button>
      )}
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
            onClick={() => onPick(t.id)}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}
