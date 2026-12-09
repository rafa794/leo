import { useState } from 'react';
import { create } from 'zustand';
import { Check, X } from 'lucide-react';
import { MAIN_TRACK, useEditor } from '../store/editor';
import type { MediaClip, MediaItem } from '../types';

/** Phone «Crear clip combinado»: its own full-screen picker (like the cover screen) — tap the main track's clips,
 *  ✕ cancels, ✓ combines (2+). The main track is magnetic, so clips in between the chosen ones go in too. */
export const useCompoundPicker = create<{ open: boolean }>(() => ({ open: false }));
export const openCompoundPicker = () => useCompoundPicker.setState({ open: true });
const close = () => useCompoundPicker.setState({ open: false });

/** the picture at the middle of the clip (like the timeline does); some slots of `thumbnails` can be empty */
const thumbOf = (m: MediaItem | undefined, c: MediaClip) => {
  const t = m?.thumbnails ?? [];
  if (!t.length || !m) return undefined;
  const mid = c.trimStart + (c.duration * c.speed) / 2;
  const i = Math.min(t.length - 1, Math.max(0, Math.floor((mid / Math.max(0.01, m.duration)) * t.length)));
  return t[i] || t.find(Boolean);
};

export default function CompoundPicker() {
  const open = useCompoundPicker((s) => s.open);
  return open ? <Picker /> : null;
}

function Picker() {
  const clips = useEditor((s) => s.clips);
  const media = useEditor((s) => s.media);
  const [picked, setPicked] = useState<string[]>([]);
  const main = clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => a.start - b.start);
  // what the store will actually combine: everything from the first to the last chosen clip
  const span = picked.length ? main.filter((c) => {
    const p = main.filter((m) => picked.includes(m.id));
    return c.start >= Math.min(...p.map((m) => m.start)) - 1e-6 && c.start <= Math.max(...p.map((m) => m.start)) + 1e-6;
  }).map((c) => c.id) : [];
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((i) => i !== id) : [...p, id]));
  const create = () => {
    const st = useEditor.getState();
    st.select(picked);
    st.createCompound();
    close();
  };
  return (
    <div className="cvp-screen" data-testid="compound-picker">
      <header className="cvp-head">
        <button className="icon-btn" title="Cancelar" onClick={close}>
          <X size={22} />
        </button>
        <b>Clip combinado</b>
        <span className="spacer" />
        <button className="icon-btn ccp-ok" title="Crear" data-testid="compound-ok" disabled={picked.length < 2} onClick={create}>
          <Check size={22} />
        </button>
      </header>
      <div className="ccp-strip">
        {main.map((c, i) => {
          const m = c.type !== 'text' ? media.find((x) => x.id === (c as MediaClip).mediaId) : undefined;
          const on = picked.includes(c.id);
          return (
            <button key={c.id} className={'ccp-clip' + (on ? ' on' : span.includes(c.id) ? ' in' : '')} onClick={() => toggle(c.id)}>
              {thumbOf(m, c as MediaClip) ? <img src={thumbOf(m, c as MediaClip)} alt="" /> : <span className="ccp-empty" />}
              <small>{i + 1}</small>
              {on && <Check className="ccp-check" size={14} strokeWidth={3} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
