import { ArrowRightLeft, Blend } from 'lucide-react';
import { isMediaClip, type Clip } from '../types';
import { openTransitions } from './TransitionPicker';

/**
 * The little button on each cut between two clips of the main track ("unión"): tap it to pick a transition.
 * Highlighted when that cut already has one.
 */
export default function Joints({ clips, x, size = 22, className = '' }: { clips: Clip[]; x: (t: number) => number; size?: number; className?: string }) {
  const main = clips.filter((c) => c.trackId === 'main').sort((a, b) => a.start - b.start);
  const cuts: { a: Clip; t: number }[] = [];
  for (let i = 0; i < main.length - 1; i++) {
    const a = main[i];
    const end = a.start + a.duration;
    if (Math.abs(main[i + 1].start - end) < 0.02 && isMediaClip(a) && a.type !== 'audio') cuts.push({ a, t: end });
  }
  return (
    <>
      {cuts.map(({ a, t }) => {
        const has = isMediaClip(a) && !!a.transition;
        return (
          <button
            key={a.id}
            className={`joint ${has ? 'on' : ''} ${className}`}
            data-joint={a.id}
            title={has ? 'Cambiar la transición' : 'Añadir una transición'}
            style={{ left: x(t) - size / 2, width: size, height: size }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openTransitions(a.id);
            }}
          >
            {has ? <Blend size={size * 0.6} /> : <ArrowRightLeft size={size * 0.55} />}
          </button>
        );
      })}
    </>
  );
}
