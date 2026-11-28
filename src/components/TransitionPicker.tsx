import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { Ban, X } from 'lucide-react';
import { useEditor } from '../store/editor';
import { isMediaClip, type MediaClip } from '../types';
import { beginSide, DEFAULT_TRANSITION, endSide, MAX_TRANSITION, MIN_TRANSITION, TRANSITIONS } from '../lib/transitions';
import Range from './Range';

/** Which cut's transitions are being chosen (the id of the clip BEFORE the cut). */
export const useTransitionPicker = create<{ clipId: string | null }>(() => ({ clipId: null }));
export const openTransitions = (clipId: string) => useTransitionPicker.setState({ clipId });
const close = () => useTransitionPicker.setState({ clipId: null });

/** A tiny looping preview of a transition (A → B), drawn with the same code as the video. */
export function Tile({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    const W = c.width;
    const H = c.height;
    const face = (bg: string, fg: string, letter: string) => {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = fg;
      ctx.font = `700 ${H * 0.5}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(letter, W / 2, H / 2 + 1);
    };
    let raf = 0;
    const t0 = performance.now();
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const cyc = ((performance.now() - t0) / 1000) % 2.2; // hold A, transition 1.2 s, hold B
      const p = Math.max(0, Math.min(1, (cyc - 0.4) / 1.2));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      for (const role of ['out', 'in'] as const) {
        ctx.save();
        const a = beginSide(ctx, W, H, id, role, p);
        if (a > 0) {
          ctx.globalAlpha = a;
          if (role === 'out') face('#2563eb', '#bfdbfe', 'A');
          else face('#f59e0b', '#451a03', 'B');
        }
        ctx.restore();
        endSide(ctx, W, H, id, role, p);
      }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [id]);
  return <canvas ref={ref} width={96} height={56} />;
}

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
        <div className="tp-grid">
          <button className={`tp-item ${!cur ? 'active' : ''}`} data-transition="none" onClick={() => st.setTransition(clip.id, null)}>
            <span className="tp-none">
              <Ban size={22} />
            </span>
            <span>Ninguna</span>
          </button>
          {TRANSITIONS.map((t) => (
            <button
              key={t.id}
              className={`tp-item ${cur?.id === t.id ? 'active' : ''}`}
              data-transition={t.id}
              onClick={() => {
                choose(t.id);
                preview();
              }}
            >
              <Tile id={t.id} />
              <span>{t.name}</span>
            </button>
          ))}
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
