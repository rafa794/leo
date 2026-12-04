import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store/editor';
import { designById } from '../lib/stickerDesigns';
import { restyleDesign } from '../lib/stickerStore';
import type { MediaClip } from '../types';
import { Group } from './MediaInspector';
import { Colors } from './TextEditor';

/** "Sticker": the text and colours of a sticker drawn by code (lib/stickerDesigns.ts), redrawn as you change them. */
export default function DesignEditor({ clip }: { clip: MediaClip }) {
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const design = media?.design;
  const d = design ? designById(design.id) : undefined;
  const [text, setText] = useState(design?.text ?? '');
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setText(design?.text ?? '');
  }, [design?.text]);
  const timer = useRef(0);
  const idle = useRef(0);
  const first = useRef(true);
  if (!design || !d) return null;
  const colors = d.colors.map((c, i) => design.colors[i] ?? c);
  // every change makes a new picture: wait until the typing / colour dragging pauses, one undo step per burst
  const apply = (patch: { text?: string; colors?: string[] }) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void restyleDesign(clip.id, { id: design.id, text: design.text, colors, ...patch }, first.current);
      first.current = false;
      typing.current = false;
      clearTimeout(idle.current);
      idle.current = window.setTimeout(() => (first.current = true), 1500);
    }, 280);
  };
  return (
    <Group title="Sticker">
      {d.text !== undefined && (
        <label className="design-text">
          <span>Texto</span>
          <textarea
            rows={Math.min(3, Math.max(1, text.split('\n').length))}
            value={text}
            data-testid="design-text"
            translate="no"
            onChange={(e) => {
              setText(e.target.value);
              typing.current = true;
              apply({ text: e.target.value });
            }}
          />
        </label>
      )}
      {colors.map((c, i) => (
        <div key={i} className="te-colorprop">
          <div className="prop-head">
            <span>{colors.length > 1 ? `Color ${i + 1}` : 'Color'}</span>
          </div>
          <Colors id={`design-${i}`} value={c} onPick={(v) => v && apply({ colors: colors.map((x, j) => (j === i ? v : x)) })} />
        </div>
      ))}
    </Group>
  );
}
