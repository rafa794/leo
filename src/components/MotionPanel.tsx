import { useState } from 'react';
import Range from './Range';
import { useEditor } from '../store/editor';
import { isMediaClip, type MediaClip } from '../types';
import { MOTION_PRESETS, type ClipMotion, type MotionPreset } from '../lib/motionMath';
import { beatTimes, markBeats } from '../lib/videoTools';
import { clipHasAudio } from '../lib/timeline';
import { player } from '../lib/player';

/** Beats of the project's music (timeline seconds); finds them on the first sound clip if none are marked yet. */
async function musicBeats(clip: MediaClip): Promise<number[]> {
  const st = useEditor.getState();
  let b = beatTimes(st.clips);
  if (b.length) return b.sort((x, y) => x - y);
  const sounds = st.clips.filter((c) => isMediaClip(c) && clipHasAudio(c, st.media)) as MediaClip[];
  // music first (audio-only clips), then this clip's own sound
  const pick = sounds.find((c) => c.type === 'audio') ?? sounds.find((c) => c.id === clip.id) ?? sounds[0];
  if (!pick) throw new Error('No hay música en el proyecto');
  await markBeats(pick.id);
  b = beatTimes(useEditor.getState().clips);
  if (!b.length) throw new Error('No he encontrado un ritmo claro');
  return b.sort((x, y) => x - y);
}

/** «Movimiento IA»: one-tap camera moves for the selected clip (desktop Animación tab and phone toolbar). */
export default function MotionPanel({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const cur = clip.motion;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (m: ClipMotion | undefined, commit = true) => store.updateClip(clip.id, { motion: m }, commit);
  const preview = () => {
    player.seek(clip.start);
    player.play();
    setTimeout(() => useEditor.getState().playing && player.pause(), Math.min(clip.duration, 3) * 1000);
  };
  const choose = (preset: MotionPreset | null) => {
    set(preset ? { preset, intensity: cur?.intensity ?? 0.6, beats: cur?.beats } : undefined);
    if (preset) preview();
  };
  const toggleBeat = async () => {
    if (!cur) return;
    if (cur.beats) return set({ ...cur, beats: undefined });
    setBusy(true);
    setMsg(null);
    try {
      const beats = await musicBeats(clip);
      const c = useEditor.getState().clips.find((x) => x.id === clip.id) as MediaClip | undefined;
      if (c?.motion) store.updateClip(clip.id, { motion: { ...c.motion, beats } });
      setMsg(`${beats.length} golpes`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="motion-panel">
      <div className="shape-grid">
        <button className={`shape ${!cur ? 'active' : ''}`} onClick={() => choose(null)}>
          <span>∅</span>
          Ninguno
        </button>
        {MOTION_PRESETS.map(([id, label, glyph]) => (
          <button key={id} data-testid={`motion-${id}`} className={`shape ${cur?.preset === id ? 'active' : ''}`} onClick={() => choose(id)}>
            <span>{glyph}</span>
            {label}
          </button>
        ))}
      </div>
      {cur && (
        <>
          <div className="prop">
            <div className="prop-head">
              <span>Intensidad</span>
              <b>{Math.round(cur.intensity * 100)}%</b>
            </div>
            <Range min={0} max={1} step={0.01} value={cur.intensity}
              onPointerDown={() => store.checkpoint()}
              onChange={(e) => set({ ...cur, intensity: Number(e.target.value) }, false)}
            />
          </div>
          <label className="check">
            <input type="checkbox" checked={!!cur.beats} disabled={busy} onChange={toggleBeat} />
            {busy ? 'Buscando el ritmo…' : 'Al ritmo de la música'}
          </label>
        </>
      )}
      <p className="hint">{msg ?? 'Un movimiento de cámara con un toque. Se ve igual al exportar.'}</p>
    </div>
  );
}
