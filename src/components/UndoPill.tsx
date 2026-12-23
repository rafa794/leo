import { Redo2, Undo2 } from 'lucide-react';
import { buzz } from './Preview';

/**
 * The one undo / redo control of the photo editor (main view, Lienzo and every tool): an oval pill with ↶ ↷ and a
 * small badge on each arrow with how many steps back / forward there are (hidden at 0). Pressing gives a short
 * squeeze and a tiny vibration. The steps are the same as ⌘Z / ⇧⌘Z and the phone's back button.
 */
export function UndoPill({
  onUndo,
  onRedo,
  back,
  fwd,
  canUndo = back > 0,
  canRedo = fwd > 0,
  className = '',
}: {
  onUndo: () => void;
  onRedo?: () => void;
  /** steps back / forward available (shown as badges) */
  back: number;
  fwd: number;
  canUndo?: boolean;
  canRedo?: boolean;
  className?: string;
}) {
  const press = (f?: () => void) => () => {
    buzz();
    f?.();
  };
  return (
    <div className={`undo-pill ${className}`} data-testid="undo-pill">
      <button className="undo-pill-btn" title="Deshacer (⌘Z)" disabled={!canUndo} onClick={press(onUndo)}>
        <Undo2 size={20} />
        {back > 0 && <span className="undo-pill-n">{back > 99 ? '99+' : back}</span>}
      </button>
      {onRedo && (
        <button className="undo-pill-btn" title="Rehacer (⇧⌘Z)" disabled={!canRedo} onClick={press(onRedo)}>
          <Redo2 size={20} />
          {fwd > 0 && <span className="undo-pill-n">{fwd > 99 ? '99+' : fwd}</span>}
        </button>
      )}
    </div>
  );
}
