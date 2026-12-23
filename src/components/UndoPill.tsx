import { Redo2, Undo2 } from 'lucide-react';
import { buzz } from './Preview';

/**
 * The one undo / redo control of the photo editor (main view, Lienzo and every tool): an oval pill with ↶ ↷; each arrow
 * is enabled only while there is a step that way, dark grey otherwise (no number badges: his decision, 23 Dec). Pressing gives a short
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
  /** steps back / forward available (only decide enabled / disabled) */
  back: number;
  fwd: number;
  canUndo?: boolean;
  canRedo?: boolean;
  className?: string;
}) {
  // a short caramel flash of the arrow (~0.3 s), then back to normal: nothing stays marked as «last touched»
  const press = (f?: () => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    el.classList.remove('hit');
    void el.offsetWidth; // (restart on quick repeated taps)
    el.classList.add('hit');
    buzz();
    f?.();
  };
  return (
    <div className={`undo-pill ${className}`} data-testid="undo-pill">
      <button className="undo-pill-btn" title="Deshacer (⌘Z)" disabled={!canUndo} onClick={press(onUndo)} onAnimationEnd={(e) => e.currentTarget.classList.remove('hit')}>
        <Undo2 size={20} />
      </button>
      {onRedo && (
        <button className="undo-pill-btn" title="Rehacer (⇧⌘Z)" disabled={!canRedo} onClick={press(onRedo)} onAnimationEnd={(e) => e.currentTarget.classList.remove('hit')}>
          <Redo2 size={20} />
        </button>
      )}
    </div>
  );
}
