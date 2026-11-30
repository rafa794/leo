import { useEffect } from 'react';
import { create } from 'zustand';
import { Ban, X } from 'lucide-react';
import { useEditor } from '../store/editor';
import { isMediaClip, type MediaClip } from '../types';
import { DEFAULT_TRANSITION, MAX_TRANSITION, MIN_TRANSITION } from '../lib/transitions';
import { TransitionGallery } from './TransitionGallery';
import Range from './Range';

/** Which cut's transitions are being chosen (the id of the clip BEFORE the cut). */
export const useTransitionPicker = create<{ clipId: string | null }>(() => ({ clipId: null }));
export const openTransitions = (clipId: string) => useTransitionPicker.setState({ clipId });
const close = () => useTransitionPicker.setState({ clipId: null });

/** "Transiciones": the set to pick from for the cut after a clip, its length, apply to all, remove. */
export default function TransitionPicker() {
  const clipId = useTransitionPicker((s) => s.clipId);
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  useEffect(() => {
    if (!clipId) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clipId]);
  if (!clipId || !clip || !isMediaClip(clip)) return null;

  const cur = clip.transition;
  const st = useEditor.getState();
  const choose = (id: string) => st.setTransition(clip.id, { id, duration: cur?.duration ?? DEFAULT_TRANSITION.duration });
  const preview = () => {
    // show it: jump a little before the cut and play through it
    const cut = clip.start + clip.duration;
    void import('../lib/player').then(({ player }) => {
      player.seek(Math.max(0, cut - Math.max(1, (cur?.duration ?? 0.6) / 2 + 0.6)));
      player.play();
    });
  };

  return (
    <div className="tp-back" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="tp" role="dialog" aria-label="Transiciones">
        <div className="tp-head">
          <b>Transiciones</b>
          <button className="icon-btn" title="Cerrar" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="tp-body">
          <TransitionGallery
            active={cur?.id}
            onPick={(id) => {
              choose(id);
              preview();
            }}
            extra={
              <div className={`tr-item ${!cur ? 'active' : ''}`} data-transition="none">
                <button className="tr-pick" onClick={() => st.setTransition(clip.id, null)}>
                  <span className="tp-none">
                    <Ban size={22} />
                  </span>
                  <span>Ninguna</span>
                </button>
              </div>
            }
          />
        </div>
        <div className="tp-foot">
          <div className="tp-dur" hidden={!cur}>
            <span>Duración</span>
            <Range
              min={MIN_TRANSITION}
              max={MAX_TRANSITION}
              step={0.1}
              value={cur?.duration ?? DEFAULT_TRANSITION.duration}
              onPointerDown={() => st.checkpoint()}
              onChange={(e) => cur && useEditor.getState().updateClip(clip.id, { transition: { ...cur, duration: Number(e.target.value) } }, false)}
            />
            <b>{(cur?.duration ?? DEFAULT_TRANSITION.duration).toFixed(1)} s</b>
          </div>
          <button className="btn" disabled={!cur} data-testid="transition-all" onClick={() => cur && (st.setTransition(clip.id, cur, true), st.setStatus('Transición aplicada a todos los cortes'))}>
            Aplicar a todos
          </button>
        </div>
      </div>
    </div>
  );
}
