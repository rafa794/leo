import { useRef } from 'react';
import { useTrackBox } from '../lib/tracker';
import { clamp } from '../lib/util';

/**
 * The box of "Seguimiento" on the viewer: drag it onto the object, its corners to fit it. Sizes are fractions of the
 * picture, so it follows the viewer's size and zoom.
 */
export default function TrackOverlay() {
  const box = useTrackBox((s) => s.box);
  const ref = useRef<HTMLDivElement>(null);
  if (!box) return null;
  const drag = (e: React.PointerEvent, mode: 'move' | 'nw' | 'ne' | 'sw' | 'se') => {
    e.preventDefault();
    e.stopPropagation();
    const parent = ref.current?.parentElement?.getBoundingClientRect();
    if (!parent) return;
    const b0 = { ...box };
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / parent.width;
      const dy = (ev.clientY - y0) / parent.height;
      let b = { ...b0 };
      if (mode === 'move') b = { ...b0, x: clamp(b0.x + dx, 0, 1), y: clamp(b0.y + dy, 0, 1) };
      else {
        const sx = mode.includes('e') ? 1 : -1;
        const sy = mode.includes('s') ? 1 : -1;
        const w = clamp(b0.w + sx * dx, 0.03, 1);
        const h = clamp(b0.h + sy * dy, 0.03, 1);
        b = { x: b0.x + (sx * (w - b0.w)) / 2, y: b0.y + (sy * (h - b0.h)) / 2, w, h };
      }
      useTrackBox.setState({ box: b });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return (
    <div
      ref={ref}
      className="track-box"
      data-testid="track-box"
      style={{ left: `${(box.x - box.w / 2) * 100}%`, top: `${(box.y - box.h / 2) * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
      onPointerDown={(e) => drag(e, 'move')}
    >
      <span className="track-label">Objeto a seguir</span>
      {(['nw', 'ne', 'sw', 'se'] as const).map((c) => (
        <i key={c} className={`track-h ${c}`} onPointerDown={(e) => drag(e, c)} />
      ))}
    </div>
  );
}
