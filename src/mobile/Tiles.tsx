import { Check, X } from 'lucide-react';
import { buzz } from '../components/Preview';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Range from '../components/Range';

/**
 * The phone panels' shared pieces (Rafa, 23 dic 2026: «one button, one slider, the same in every tool»):
 *  - `Tile`: THE button of tool panels — a 54 px rounded box with a 24 px icon and its name under it; the picked one
 *    gets a ring in the theme's --hi (white on dark themes), never a colour wash.
 *  - `TileRow`: a row of tiles, centred when they fit, sliding sideways when they don't.
 *  - `ToolSlider`: name on the left, value on the right, the shared `Range` under them.
 * Many-slider tools (Girar, Perspectiva, Ajustar) show tiles + ONE slider for the picked tile.
 */
export function Tile({ icon, label, on, disabled, onClick, title }: { icon: ReactNode; label: string; on?: boolean; disabled?: boolean; onClick?: () => void; title?: string }) {
  return (
    <button type="button" className={`m-tile ${on ? 'on' : ''}`} disabled={disabled} onClick={() => (buzz(6), onClick?.())} title={title} aria-pressed={on}>
      <span className="bx">{icon}</span>
      <span>{label}</span>
    </button>
  );
}

export function TileRow({ children, start }: { children: ReactNode; start?: boolean }) {
  return <div className={`m-tiles ${start ? 'start' : ''}`}>{children}</div>;
}

export function ToolSlider({
  label,
  value,
  shown,
  min,
  max,
  step,
  onStart,
  onChange,
  reset,
  disabled,
  snaps,
}: {
  label: string;
  value: number;
  /** the number as shown (with its unit) */
  shown?: string;
  min: number;
  max: number;
  step?: number;
  onStart?: () => void;
  onChange: (v: number) => void;
  /** value a double tap goes back to (default: 0 for − / + sliders, else min) */
  reset?: number;
  disabled?: boolean;
  /** values the drag sticks to with «Imán» on (default: the reset value when it isn't an end) */
  snaps?: number[];
}) {
  const home = reset ?? (min < 0 ? 0 : min);
  return (
    <div className="m-tslider">
      <div className="m-tslider-h">
        <span>{label}</span>
        <b translate="no">{shown ?? Math.round(value)}</b>
      </div>
      <Range
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        snaps={snaps ?? (home > min && home < max ? [home] : [])}
        onPointerDown={onStart}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        onDoubleClick={() => onChange(home)}
      />
    </div>
  );
}

/**
 * Phones (Rafa 26 dic 2026): ONE row of tiles; a tile opens its own panel («✕ name ✓», this head) with its sliders or a
 * deeper row of tiles, level by level until a slider. Inside a `.m-sheet` it hides the sheet's own head (mobile.css).
 * ✕ and ✓ both go one level back (the work is kept, like everywhere).
 */
export function LayerHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="tool-bar m-dock-head m-layer-head">
      <span className="tdh-side">
        <button type="button" className="icon-btn" title="Volver" onClick={() => (buzz(6), onBack())}>
          <X size={22} />
        </button>
      </span>
      <b className="tdh-title">{title}</b>
      <span className="tdh-side end">
        <button type="button" className="icon-btn" title="Hecho" onClick={() => (buzz(6), onBack())}>
          <Check size={22} />
        </button>
      </span>
    </div>
  );
}

/**
 * The panel grip of full-screen tools (Retrato, Maquillaje, Borrar, Remodelar, Pincel, Quitar fondo), like `.m-sheet`'s
 * (Rafa 26 dic 2026): drag it to grow the panel from its own height up to 70 % of the screen or its whole content, whichever is smaller.
 */
export function DockGrip() {
  // the parent rule (Rafa 26 dic 2026): whatever tool uses it, when its content changes (another level / product) and
  // is shorter than the height the grip left, the panel goes back to its own height — no blank space
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current?.closest<HTMLElement>('.doodle-panel, .portrait-dock');
    if (!el) return;
    const mo = new MutationObserver(() => fitDock(el));
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget.closest<HTMLElement>('.doodle-panel, .portrait-dock');
    if (!el) return;
    e.preventDefault();
    const min = Number(el.dataset.minH) || el.getBoundingClientRect().height;
    el.dataset.minH = String(min);
    const h0 = el.getBoundingClientRect().height;
    const y0 = e.clientY;
    // the top: 70 % of the screen or the panel's whole content, whichever is smaller (no blank space)
    const keep = [el.style.height, el.style.maxHeight];
    el.style.height = 'auto';
    el.style.maxHeight = 'none';
    const content = el.getBoundingClientRect().height;
    [el.style.height, el.style.maxHeight] = keep;
    const max = Math.max(min, Math.min(window.innerHeight * 0.7, content));
    const move = (ev: PointerEvent) => {
      const h = Math.max(min, Math.min(max, h0 + (y0 - ev.clientY)));
      el.style.height = `${h}px`;
      el.style.maxHeight = 'none';
      el.style.overflowY = h > min + 2 ? 'auto' : '';
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      // at its own size (or the whole content): no fixed height, so a shorter level never leaves blank space
      const h = el.getBoundingClientRect().height;
      if (h <= min + 2 || h >= content - 2) resetDock(el);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const need = useGripNeeded(() => ref.current?.closest<HTMLElement>('.doodle-panel, .portrait-dock'));
  return (
    <div ref={ref} hidden={!need} className="m-sheet-grip m-dock-grip" title="Arrastra para cambiar el tamaño del panel" onPointerDown={down}>
      <span />
    </div>
  );
}

/** Back to the panel's own height (after a level change, or when the grip leaves it at its natural size). */
export function resetDock(el: HTMLElement | null | undefined) {
  if (!el) return;
  el.style.height = '';
  el.style.maxHeight = '';
  el.style.overflowY = '';
  delete el.dataset.minH;
}

/** A panel with a height left by its grip: back to its own height when its content no longer fills it. */
export function fitDock(el: HTMLElement) {
  if (!el.style.height) return;
  const h = el.getBoundingClientRect().height;
  const keep = [el.style.height, el.style.maxHeight];
  el.style.height = 'auto';
  el.style.maxHeight = 'none';
  const content = el.getBoundingClientRect().height;
  [el.style.height, el.style.maxHeight] = keep;
  if (content < h - 2) resetDock(el);
}

/**
 * Whether a panel's grip has something to do (Rafa 26 dic 2026): content hidden below (it scrolls) or a height the grip
 * already set. Watches the panel's content and size. `scroller` = the element that scrolls (default: the panel).
 */
export function useGripNeeded(panel: () => HTMLElement | null | undefined, scroller?: string) {
  const [need, setNeed] = useState(false);
  useEffect(() => {
    const el = panel();
    if (!el) return;
    const check = () => {
      const sc = (scroller ? el.querySelector<HTMLElement>(scroller) : el) ?? el;
      setNeed(!!el.style.height || sc.scrollHeight > sc.clientHeight + 2);
    };
    check();
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => (mo.disconnect(), ro.disconnect());
  });
  return need;
}
