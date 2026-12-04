import { useRef, type PointerEvent } from 'react';

/**
 * A colour chooser like the ones in phone editors: a square (white → colour across, light → dark down) and a hue
 * bar under it. Works with fingers and the mouse; `onChange` fires while dragging.
 */
export function hexToHsv(hex: string): [number, number, number] {
  const n = parseInt((/^#[0-9a-f]{6}$/i.test(hex) ? hex : '#ff0000').slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h * 60 + 360) % 360) / 360, max ? d / max : 0, max];
}
export function hsvToHex(h: number, s: number, v: number) {
  const f = (k: number) => {
    const x = (k + h * 6) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(1, Math.min(x, 4 - x)))) * 255);
  };
  return '#' + [f(5), f(3), f(1)].map((c) => c.toString(16).padStart(2, '0')).join('');
}

export default function ColorSpectrum({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const [h, s, v] = hexToHsv(value);
  const hueRef = useRef(h);
  if (s > 0.02 && v > 0.02) hueRef.current = h; // greys have no hue: keep the last one
  const hue = hueRef.current;
  const drag = (el: HTMLElement, e: PointerEvent, f: (x: number, y: number) => void) => {
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* not a live pointer */
    }
    const at = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      f(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
    };
    at(e);
    const move = (ev: globalThis.PointerEvent) => at(ev);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div className="spectrum">
      <div
        className="spectrum-sv"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hsvToHex(hue, 1, 1)})` }}
        onPointerDown={(e) => drag(e.currentTarget, e, (x, y) => onChange(hsvToHex(hue, x, 1 - y)))}
      >
        <span className="spectrum-knob" style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: value }} />
      </div>
      <div className="spectrum-hue" onPointerDown={(e) => drag(e.currentTarget, e, (x) => ((hueRef.current = Math.min(0.999, x)), onChange(hsvToHex(Math.min(0.999, x), Math.max(s, 0.6), Math.max(v, 0.6)))))}>
        <span className="spectrum-knob" style={{ left: `${hue * 100}%`, top: '50%', background: hsvToHex(hue, 1, 1) }} />
      </div>
    </div>
  );
}
