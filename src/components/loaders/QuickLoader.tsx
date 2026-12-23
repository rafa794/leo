import { useEffect, useLayoutEffect, useRef } from 'react';
import { quickCover, type QuickCover } from './quickCover';

/**
 * Loader 1 as a component: up while mounted (taken over before the first paint), it ends like `done()` when it
 * unmounts (sharp, «Listo»). `progress` 0…1 only when there is a real number; `onClose` the ✕ (default: back).
 */
export default function QuickLoader({ label, progress, onClose, solid }: { label: string; progress?: number; onClose?: () => void; solid?: boolean }) {
  const cover = useRef<QuickCover | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const c = quickCover(label, { solid, onClose: onClose ? () => close.current?.() : undefined });
    cover.current = c;
    return () => {
      cover.current = null;
      void c.done();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    cover.current?.set(progress !== undefined && Number.isFinite(progress) ? progress : 0, label);
  }, [progress, label]);
  return null;
}
