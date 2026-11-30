import { useEffect } from 'react';
import { Ban, Crosshair, Loader2, X } from 'lucide-react';
import { useEditor } from '../store/editor';
import { cancelTracking, canTrack, clearTracking, trackObject, useTrackBox, useTrackJobs } from '../lib/tracker';
import { textBox } from '../lib/textDraw';
import { animated } from '../lib/keyframes';
import type { KeyClip } from '../types';
import { Tile } from './TextEditor';

/**
 * "Seguimiento": draw a box around something in the video and the text (or sticker) follows it.
 * The box is drawn on the viewer by TrackOverlay; the work happens in lib/tracker.ts.
 */
export default function TrackPanel({ clip }: { clip: KeyClip }) {
  const box = useTrackBox((s) => (s.clipId === clip.id ? s.box : null));
  const scale = useTrackBox((s) => s.scale);
  const ai = useTrackBox((s) => s.ai);
  const progress = useTrackJobs((s) => s.jobs[clip.id]);
  const time = useEditor((s) => s.time);
  const inside = time >= clip.start && time < clip.start + clip.duration;

  // leaving the panel hides the box
  useEffect(() => () => useTrackBox.setState({ clipId: null, box: null }), [clip.id]);

  const start = () => {
    const st = useEditor.getState();
    if (!inside) player_seek(clip.start + Math.min(0.5, clip.duration / 2));
    const t = Math.min(clip.start + clip.duration - 1e-3, Math.max(clip.start, st.time));
    // the first box: around where the clip is now (the user moves it onto the object)
    let b = { x: 0.5, y: 0.5, w: 0.18, h: 0.24 };
    if (clip.type === 'text') {
      const { width: W, height: H } = st.settings;
      const hb = textBox(animated(clip, t), W, H, t);
      b = { x: hb.cx / W, y: hb.cy / H, w: Math.max(0.08, Math.min(0.5, hb.w / W)), h: Math.max(0.08, Math.min(0.5, hb.h / H)) };
    } else {
      const a = animated(clip, t);
      b = { x: a.transform.x + 0.5, y: a.transform.y + 0.5, w: 0.18, h: 0.24 };
    }
    useTrackBox.setState({ clipId: clip.id, box: b });
  };
  if (!canTrack(clip)) return <p className="hint">Solo los textos y los stickers / fotos encima del vídeo pueden seguir un objeto.</p>;

  return (
    <div className="track-panel">
      <div className="te-grid">
        <Tile id="track-none" label="Ninguno" active={!clip.track && !box} onClick={() => (clip.track ? clearTracking(clip.id) : useTrackBox.setState({ clipId: null, box: null }))}>
          <Ban size={22} />
        </Tile>
        <Tile id="track-object" label="Seguir un objeto" active={!!clip.track || !!box} onClick={start}>
          <Crosshair size={26} />
        </Tile>
      </div>
      {progress !== undefined ? (
        <div className="track-run">
          <div className="row" style={{ alignItems: 'center', gap: 8 }}>
            <Loader2 size={14} className="spin" />
            <span>{`Siguiendo el objeto… ${Math.round(progress * 100)} %`}</span>
            <span className="spacer" />
            <button className="icon-btn sm" title="Cancelar" onClick={() => cancelTracking(clip.id)}>
              <X size={14} />
            </button>
          </div>
          <div className="progress">
            <div style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <p className="hint">Sigue en segundo plano: puedes seguir editando.</p>
        </div>
      ) : box ? (
        <>
          <ol className="hint track-steps">
            <li>Pon la aguja donde el objeto se vea bien.</li>
            <li>Arrastra el recuadro del visor encima del objeto y ajusta su tamaño.</li>
            <li>Pulsa «Seguir».</li>
          </ol>
          <label className="te-check">
            <input type="checkbox" checked={ai} data-testid="track-ai" onChange={(e) => useTrackBox.setState({ ai: e.target.checked })} />
            Reconocer personas y objetos con IA (sigue mejor a una persona aunque se gire; se descarga una vez, ~7 MB)
          </label>
          <label className="te-check">
            <input type="checkbox" checked={scale} onChange={(e) => useTrackBox.setState({ scale: e.target.checked })} />
            Seguir también el tamaño (crece y encoge con el objeto)
          </label>
          <div className="btn-row">
            <button className="btn small" onClick={() => useTrackBox.setState({ clipId: null, box: null })}>
              Cancelar
            </button>
            <button
              className="btn small primary"
              data-testid="track-start"
              disabled={!inside}
              title={inside ? '' : 'Pon la aguja sobre el clip'}
              onClick={() => {
                const b = useTrackBox.getState().box;
                useTrackBox.setState({ clipId: null, box: null });
                if (b) void trackObject(clip.id, b, useEditor.getState().time, scale, ai);
              }}
            >
              <Crosshair size={13} /> Seguir
            </button>
          </div>
        </>
      ) : clip.track ? (
        <>
          <p className="hint">Va pegado a un objeto del vídeo (sus fotogramas clave de posición los puso el seguimiento: puedes retocarlos).</p>
          <div className="btn-row">
            <button className="btn small" onClick={() => clearTracking(clip.id)}>
              Quitar seguimiento
            </button>
            <button className="btn small primary" onClick={start}>
              Volver a seguir
            </button>
          </div>
        </>
      ) : (
        <p className="hint">El texto o el sticker se mueve solo con algo del vídeo (una persona, un balón, un coche…). Todo se calcula en tu dispositivo.</p>
      )}
    </div>
  );
}

const player_seek = (t: number) => void import('../lib/player').then((m) => m.player.seek(t));
