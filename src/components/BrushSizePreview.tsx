import { useEffect, useRef, useState } from 'react';

/**
 * Every brush tool: while its size slider moves, a ring of the brush's real on-screen size in the middle of the
 * picture (like Snapseed / PicsArt), gone ~0.7 s after the last change. On a phone there is no pointer to show it on.
 * `d` = diameter in CSS px; `at` = the centre in viewport px (fixed), else the middle of the positioned parent.
 */
export default function BrushSizePreview({ d, at }: { d: number; at?: { x: number; y: number } | null }) {
  const [on, setOn] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setOn(true);
    const t = setTimeout(() => setOn(false), 700);
    return () => clearTimeout(t);
  }, [d]);
  if (!(d > 0)) return null;
  const pos = at ? { position: 'fixed' as const, left: at.x, top: at.y } : {};
  return <span className={`brush-size-preview ${on ? 'on' : ''}`} style={{ width: d, height: d, ...pos }} aria-hidden />;
}
