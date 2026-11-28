import { useEditor } from '../store/editor';
import { DEFAULT_TRANSITION, TRANSITIONS } from '../lib/transitions';
import { mainCuts } from './Joints';
import { Tile } from './TransitionPicker';

/** dataTransfer type for a transition dragged from this panel onto a cut of the timeline */
export const TRANSITION_DRAG_TYPE = 'application/x-orion-transition';

/** Puts a transition on the cut after this clip (keeping the length it had, if it had one). */
export function applyTransition(clipId: string, id: string) {
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.id === clipId) as { transition?: { duration: number } } | undefined;
  s.setTransition(clipId, { id, duration: clip?.transition?.duration ?? DEFAULT_TRANSITION.duration });
}

/**
 * "Transiciones" (computers, left panel): drag one onto the cut between two clips, like other desktop editors.
 * A click puts it on the cut nearest the playhead.
 */
export default function TransitionsPanel() {
  const clickApply = (id: string) => {
    const s = useEditor.getState();
    const cuts = mainCuts(s.clips);
    if (!cuts.length) return s.setStatus('Pon dos clips seguidos en la pista principal para añadir una transición');
    const near = cuts.reduce((b, c) => (Math.abs(c.t - s.time) < Math.abs(b.t - s.time) ? c : b));
    applyTransition(near.a.id, id);
    s.setStatus('Transición añadida en el corte más cercano a la aguja');
  };
  return (
    <>
      <div className="panel-title">Transiciones</div>
      <div className="panel-body">
        <p className="hint" style={{ marginTop: 0 }}>
          Arrastra una transición a la unión entre dos clips de la línea de tiempo (o haz clic para ponerla en el corte más cercano a la aguja). Haz clic en ella en la línea de tiempo para cambiar su duración o quitarla.
        </p>
        <div className="tr-grid">
          {TRANSITIONS.map((t) => (
            <button
              key={t.id}
              className="tr-item"
              data-transition-tile={t.id}
              draggable
              title={t.name}
              onDragStart={(e) => {
                e.dataTransfer.setData(TRANSITION_DRAG_TYPE, t.id);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => clickApply(t.id)}
            >
              <Tile id={t.id} />
              <span>{t.name}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
