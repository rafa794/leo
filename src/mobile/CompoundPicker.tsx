import { useEffect } from 'react';
import { create } from 'zustand';
import { Check, X } from 'lucide-react';
import { useEditor } from '../store/editor';

/** Phone «Crear clip combinado»: the real editor (preview + every timeline row) without its tools; tapping any clip
 *  (video, overlay, text, sticker, audio) ticks it. ✕ cancels, ✓ combines (2+). The main track is magnetic, so
 *  main-track clips in between the chosen ones go in too (createCompound). */
export const useCompoundPicker = create<{ open: boolean }>(() => ({ open: false }));
export const openCompoundPicker = () => {
  useEditor.getState().select([]);
  useCompoundPicker.setState({ open: true });
};
const close = () => useCompoundPicker.setState({ open: false });

export default function CompoundPicker() {
  const open = useCompoundPicker((s) => s.open);
  return open ? <Bar /> : null;
}

function Bar() {
  const n = useEditor((s) => s.selectedIds.length);
  useEffect(() => () => void useEditor.getState().select([]), []);
  const create = () => {
    useEditor.getState().createCompound();
    close();
  };
  return (
    <header className="m-top ccp-bar">
      <button className="icon-btn" title="Cancelar" onClick={close}>
        <X size={22} />
      </button>
      <span className="ccp-title">{n ? `${n} seleccionados` : 'Toca los clips'}</span>
      <button className="icon-btn ccp-ok" data-testid="compound-ok" title="Crear clip combinado" disabled={n < 2} onClick={create}>
        <Check size={22} />
      </button>
    </header>
  );
}
