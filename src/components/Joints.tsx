import { ArrowRightLeft, Blend } from 'lucide-react';
import { isMediaClip, type Clip, type MediaClip } from '../types';
import { useEffect } from 'react';
import { openTransitions } from './TransitionPicker';
import { preloadTransitionThumbs } from './TransitionGallery';

/**
 * The little button on each cut between two clips of the main track ("unión"): tap it to pick a transition.
 * Highlighted when that cut already has one.
 */
/** The cuts between two touching clips of the main track (where a transition can go), by the clip before each. */
export function mainCuts(clips: Clip[]): { a: MediaClip; t: number }[] {
  const main = clips.filter((c) => c.trackId === 'main').sort((a, b) => a.start - b.start);
  const cuts: { a: MediaClip; t: number }[] = [];
  for (let i = 0; i < main.length - 1; i++) {
    const a = main[i];
    const end = a.start + a.duration;
    if (Math.abs(main[i + 1].start - end) < 0.02 && isMediaClip(a) && a.type !== 'audio') cuts.push({ a, t: end });
  }
  return cuts;
}

/** Phone only: a button on each cut ("unión"). On computers transitions are dragged from the Transiciones panel. */
export default function Joints({ clips, x, size = 22, from = -Infinity, to = Infinity, className = '' }: { clips: Clip[]; x: (t: number) => number; size?: number; /** only the cuts in this stretch */ from?: number; to?: number; className?: string }) {
  const cuts = mainCuts(clips);
  const any = cuts.length > 0;
  // cuts closer together than a button: zoom in to get theirs (they'd pile up, hundreds of them)
  let last = -Infinity;
  const shown = cuts.filter(({ t }) => {
    const fits = x(t) - last >= size;
    if (fits) last = x(t);
    return fits && t >= from && t <= to;
  });
  // a cut on screen: warm up the transitions catalog + stills while idle (first open was the slowest tap on the S22)
  useEffect(() => {
    if (!any) return;
    const h = window.setTimeout(preloadTransitionThumbs, 1500);
    return () => clearTimeout(h);
  }, [any]);
  return (
    <>
      {shown.map(({ a, t }) => {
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
