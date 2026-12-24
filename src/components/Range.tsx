import { useRef, type CSSProperties, type InputHTMLAttributes } from 'react';
import { prefs } from '../store/prefs';
import { buzz } from './Preview';

/**
 * Slider with a professional look (instead of the browser's blue one):
 * thin neutral track, colored fill and a white knob.
 *  - bipolar sliders (min < 0 < max) fill from the center, like color adjustments in pro editors
 *  - `tone` paints the track with what it changes (temperature, tint, saturation)
 */
type RangeTone = 'temp' | 'tint' | 'saturation';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'min' | 'max' | 'value'> & {
  min: number;
  max: number;
  value: number;
  tone?: RangeTone;
  /**
   * Values a drag sticks to (within 2 % of the length), with a tiny buzz, when «Imán» is on in Configuración: the
   * neutral value of every slider (0 on − / + sliders by default; 100 % size, 1.0 for mid-tones… passed by the tool).
   * Arrow keys and typing never stick. `[]` = none (Prop in MediaInspector does its own).
   */
  snaps?: number[];
};

export default function Range({ min, max, value, tone, className, style, snaps, onChange, onPointerDown, onPointerUp, onPointerCancel, ...rest }: Props) {
  const dragging = useRef(false);
  const stuck = useRef<number | null>(null);
  const points = snaps ?? (min < 0 && max > 0 ? [0] : []);
  const span = max - min || 1;
  const pct = (v: number) => Math.min(100, Math.max(0, ((v - min) / span) * 100));
  const zero = min < 0 && max > 0 ? pct(0) : 0;
  const at = pct(value);
  const vars = { '--a': `${Math.min(zero, at)}%`, '--b': `${Math.max(zero, at)}%`, '--z': `${zero}%` } as CSSProperties;
  return (
    <input
      type="range"
      min={min}
      max={max}
      value={value}
      className={`range ${tone ? `tone-${tone}` : ''} ${min < 0 && max > 0 ? 'bipolar' : ''} ${className ?? ''}`}
      style={{ ...vars, ...style }}
      {...rest}
      onPointerDown={(e) => ((dragging.current = true), (stuck.current = null), onPointerDown?.(e))}
      onPointerUp={(e) => ((dragging.current = false), onPointerUp?.(e))}
      onPointerCancel={(e) => ((dragging.current = false), onPointerCancel?.(e))}
      onChange={(e) => {
        if (dragging.current && points.length && prefs().magnet) {
          const x = Number(e.currentTarget.value);
          const near = points.find((q) => q >= min && q <= max && Math.abs(q - x) < span * 0.02);
          if (near === undefined) stuck.current = null;
          else {
            if (stuck.current !== near) buzz();
            stuck.current = near;
            e.currentTarget.value = String(near); // (the handler reads the stuck value)
          }
        }
        onChange?.(e);
      }}
    />
  );
}
