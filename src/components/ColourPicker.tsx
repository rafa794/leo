import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, X } from 'lucide-react';
import { followPointer, unitPos } from '../lib/pointer';

/** Colours the user picked by hand, kept per palette (localStorage `orion.colours.<key>`), newest first. */
const KEY = (k: string) => `orion.colours.${k}`;
function savedColours(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(key)) ?? '[]');
    return Array.isArray(v) ? v.filter((c) => typeof c === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}
function saveColour(key: string, c: string) {
  try {
    const all = [c, ...savedColours(key).filter((x) => x !== c)].slice(0, 12);
    localStorage.setItem(KEY(key), JSON.stringify(all));
  } catch {
    /* private window: the colour is used, just not remembered */
  }
}

// colour maths: HSV ↔ hex
function hsvToHex(h: number, s: number, v: number) {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}
function hexToHsv(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx];
}

/** The «any colour» picker: a saturation / brightness square, a rainbow bar and the hex code (our own, no native box). */
function Picker({ start, onChange, onDone, onClose }: { start: string; onChange: (c: string) => void; onDone: (c: string) => void; onClose: () => void }) {
  const [hsv, setHsv] = useState(() => hexToHsv(start));
  const [hex, setHex] = useState(start);
  const set = (h: number, s: number, v: number) => {
    setHsv([h, s, v]);
    const c = hsvToHex(h, s, v);
    setHex(c);
    onChange(c);
  };
  const drag = (el: HTMLElement, e: React.PointerEvent, f: (x: number, y: number) => void) => {
    el.setPointerCapture?.(e.pointerId);
    const at = (ev: { clientX: number; clientY: number }) => {
      const q = unitPos(el, ev);
      f(q.x, q.y);
    };
    at(e);
    followPointer(at, undefined, { on: el });
  };
  return createPortal(
    <div className="cp-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cp" role="dialog">
        <div className="cp-top">
          <b>Elige un color</b>
          <button onClick={onClose} title="Cerrar">
            <X size={16} />
          </button>
        </div>
        <div className="cp-sv" style={{ background: `hsl(${hsv[0]}, 100%, 50%)` }} onPointerDown={(e) => drag(e.currentTarget, e, (x, y) => set(hsv[0], x, 1 - y))}>
          <i style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`, background: hex }} />
        </div>
        <div className="cp-hue" onPointerDown={(e) => drag(e.currentTarget, e, (x) => set(x * 359.9, hsv[1], hsv[2]))}>
          <i style={{ left: `${(hsv[0] / 360) * 100}%` }} />
        </div>
        <div className="cp-row">
          <span className="cp-now" style={{ background: hex }} />
          <input
            translate="no"
            value={hex}
            maxLength={7}
            onChange={(e) => {
              const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
              setHex(v);
              if (/^#[0-9a-f]{6}$/i.test(v)) {
                setHsv(hexToHsv(v));
                onChange(v.toLowerCase());
              }
            }}
          />
          <button className="cta sm" onClick={() => /^#[0-9a-f]{6}$/i.test(hex) && onDone(hex.toLowerCase())}>
            Usar
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * After a palette's own colours: the ones the user picked by hand before (per palette) and a rainbow «+» that opens
 * the picker. `onPick(colour, record)`: record = one undo step (a saved colour tapped); the picker calls `onStart` once
 * when it opens (the caller records the undo step there) and then `onPick(c, false)` while dragging and on «Usar».
 */
export default function CustomColours({
  store, current, onPick, onStart, cls, swatch,
}: {
  onStart?: () => void;
  store: string;
  current?: string;
  onPick: (c: string, record: boolean) => void;
  /** the palette's swatch button class (`active` is added) and what goes inside it */
  cls: string;
  swatch: (c: string) => React.ReactNode;
}) {
  const [saved, setSaved] = useState(() => savedColours(store));
  const [open, setOpen] = useState(false);
  const before = useRef(current);
  useEffect(() => setSaved(savedColours(store)), [store]);
  return (
    <>
      {saved.map((c) => (
        <button key={`s${c}`} type="button" className={`${cls} ${current === c ? 'active' : ''}`} onClick={() => onPick(c, true)} title={c}>
          {swatch(c)}
        </button>
      ))}
      <button
        className="cp-plus"
        title="Otro color"
        onClick={() => {
          before.current = current;
          onStart?.();
          setOpen(true);
        }}
      >
        <Plus size={16} />
      </button>
      {open && (
        <Picker
          start={current && /^#[0-9a-f]{6}$/i.test(current) ? current : '#c25563'}
          onChange={(c) => onPick(c, false)}
          onDone={(c) => {
            saveColour(store, c);
            setSaved(savedColours(store));
            onPick(c, false);
            setOpen(false);
          }}
          onClose={() => {
            // closed without «Usar»: back to the colour it had
            if (before.current) onPick(before.current, false);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/**
 * Drop-in for `<label><input type="color"/></label>`: a button (with the caller's class and content) that opens Leo's
 * own picker — never Android's grey dialog (Rafa, 23 Dec 2026). `onStart` runs once when it opens (an undo step).
 */
export function ColourButton({ value, onChange, onStart, className, title = 'Otro color', style, children }: {
  value: string;
  onChange: (c: string) => void;
  onStart?: () => void;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const before = useRef(value);
  return (
    <>
      <button type="button" className={className} title={title} style={style} onClick={() => ((before.current = value), onStart?.(), setOpen(true))}>
        {children}
      </button>
      {open && (
        <Picker
          start={/^#[0-9a-f]{6}$/i.test(value) ? value : '#c25563'}
          onChange={onChange}
          onDone={(c) => (onChange(c), setOpen(false))}
          onClose={() => (onChange(before.current), setOpen(false))}
        />
      )}
    </>
  );
}
