import type { CSSProperties, ReactNode } from 'react';
import { X } from 'lucide-react';

/**
 * The one dialog shell: a dimmed backdrop (a press on it closes, unless `canClose` is false) and the card. With a
 * `title`, the card starts with a head: the title and ✕ (disabled while it can't close).
 */
export default function Modal({
  onClose,
  canClose = true,
  title,
  className,
  backClass,
  testId,
  style,
  role,
  label,
  children,
}: {
  onClose: () => void;
  canClose?: boolean;
  title?: ReactNode;
  className?: string;
  backClass?: string;
  testId?: string;
  style?: CSSProperties;
  role?: string;
  label?: string;
  children: ReactNode;
}) {
  return (
    <div className={backClass ? `modal-back ${backClass}` : 'modal-back'} onPointerDown={(e) => e.target === e.currentTarget && canClose && onClose()}>
      <div className={className ? `modal ${className}` : 'modal'} data-testid={testId} style={style} role={role} aria-label={label}>
        {title !== undefined && (
          <div className="modal-head">
            <h3>{title}</h3>
            <button className="icon-btn" title="Cerrar" onClick={onClose} disabled={!canClose}>
              <X size={18} />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
