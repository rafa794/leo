import { ArrowLeft, Image as ImageIcon, Trash2, Type } from 'lucide-react';
import { MAIN_TRACK, useEditor } from '../store/editor';
import { isTextClip, type Clip } from '../types';
import { backToVideo } from '../lib/photoMode';

/**
 * Photo editor's "Capas" bar (instead of the timeline): the picture and everything on top of it, front first.
 * Click = select (its tools appear on the right / in the sheet), trash = remove. "Volver al vídeo" when the photo
 * came from a video frame.
 */
export default function PhotoLayers({ compact = false }: { compact?: boolean }) {
  const clips = useEditor((s) => s.clips);
  const tracks = useEditor((s) => s.tracks);
  const media = useEditor((s) => s.media);
  const selected = useEditor((s) => s.selectedIds);
  const from = useEditor((s) => s.settings.from);
  const order = new Map(tracks.map((t, i) => [t.id, i]));
  const layers = [...clips].filter((c) => c.type !== 'audio').sort((a, b) => (order.get(a.trackId) ?? 0) - (order.get(b.trackId) ?? 0));
  const st = useEditor.getState();
  const label = (c: Clip) => (isTextClip(c) ? c.text : media.find((m) => m.id === c.mediaId)?.name.replace(/\.[a-z0-9]+$/i, '') ?? '');
  const thumb = (c: Clip) => {
    if (isTextClip(c)) return null;
    const m = media.find((x) => x.id === c.mediaId);
    return m?.thumbnails?.[0] ?? (m?.kind === 'image' ? m.url : null);
  };
  return (
    <div className={`photo-layers ${compact ? 'compact' : ''}`} data-testid="photo-layers">
      {from && (
        <button className="btn small photo-back" onClick={() => void backToVideo()} title="Volver al vídeo del que salió esta foto">
          <ArrowLeft size={14} /> Volver al vídeo
        </button>
      )}
      {!compact && <span className="photo-layers-title">Capas</span>}
      <div className="photo-layers-list">
        {layers.map((c) => {
          const base = c.trackId === MAIN_TRACK;
          const src = thumb(c);
          return (
            <div key={c.id} className={`photo-layer ${selected.includes(c.id) ? 'sel' : ''}`} data-layer={base ? 'base' : c.type} onClick={() => st.select([c.id])}>
              <span className="photo-layer-pic">{src ? <img src={src} alt="" /> : isTextClip(c) ? <Type size={16} /> : <ImageIcon size={16} />}</span>
              <span className="photo-layer-name" translate="no">
                {base ? <b>Foto</b> : label(c)}
              </span>
              {!base && (
                <button
                  className="icon-btn sm"
                  title="Quitar esta capa"
                  onClick={(e) => {
                    e.stopPropagation();
                    st.select([c.id]);
                    st.deleteSelected();
                  }}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
