import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Music2, Pause, Play, Upload, VolumeX, X } from 'lucide-react';
import AiLoader from './AiLoader';
import { MONTAGE_FORMATS, MONTAGE_MOODS, MONTAGE_PACES, buildMontage, moodTracks, type MontageMusic } from '../lib/autoEdit';
import { asResult, type Track } from '../lib/music';
import { useEditor } from '../store/editor';

/**
 * «Montaje automático»: your clips (already picked) → a song (a mood of the free library, yours, or none) → shape,
 * pace and length → a new project cut on the beats. Minimal: the clips as a strip on top, a few chips, one button.
 */
export const useAutoEdit = create<{ files: File[] | null; done?: () => void }>(() => ({ files: null }));
export const openAutoEdit = (files: File[], done?: () => void) => {
  const ok = files.filter((f) => f.type.startsWith('video/') || f.type.startsWith('image/'));
  if (ok.length) useAutoEdit.setState({ files: ok, done });
  else useEditor.getState().setStatus('Elige vídeos o fotos para el montaje');
};

const LENGTHS: [number, string][] = [
  [0, 'Canción'],
  [15, '15 s'],
  [30, '30 s'],
  [60, '60 s'],
];

export default function AutoEditDialog() {
  const files = useAutoEdit((s) => s.files);
  return files ? <AutoEdit files={files} /> : null;
}

function AutoEdit({ files }: { files: File[] }) {
  const close = () => {
    audio.current?.pause();
    useAutoEdit.setState({ files: null, done: undefined });
  };
  const [mood, setMood] = useState(MONTAGE_MOODS[0][0]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [music, setMusic] = useState<MontageMusic>({ kind: 'none' });
  const [format, setFormat] = useState(MONTAGE_FORMATS[0].id);
  const [pace, setPace] = useState(2);
  const [length, setLength] = useState(30);
  const [original, setOriginal] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const thumbs = useMemo(() => files.slice(0, 12).map((f) => ({ url: URL.createObjectURL(f), video: f.type.startsWith('video/') })), [files]);
  useEffect(() => () => thumbs.forEach((t) => URL.revokeObjectURL(t.url)), [thumbs]);

  useEffect(() => {
    let live = true;
    void moodTracks(mood).then((l) => {
      if (!live) return;
      setTracks(l);
      // the first song of the mood is picked (unless you chose your own)
      setMusic((m) => (m.kind === 'file' ? m : l[0] ? { kind: 'track', track: l[0] } : { kind: 'none' }));
    });
    return () => {
      live = false;
    };
  }, [mood]);

  const listen = (t: Track) => {
    audio.current ??= new Audio();
    const a = audio.current;
    if (playing === t.id) {
      a.pause();
      return setPlaying(null);
    }
    a.src = asResult(t).url;
    a.onended = () => setPlaying(null);
    a.play().catch(() => setPlaying(null));
    setPlaying(t.id);
  };
  const ownSong = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*';
    input.onchange = () => {
      const f = input.files?.[0];
      if (f) setMusic({ kind: 'file', file: f });
    };
    input.click();
  };

  const create = async () => {
    audio.current?.pause();
    setPlaying(null);
    setProgress(0);
    try {
      await buildMontage(files, { music, format, pace, length, originalSound: original }, (p) => setProgress(p));
      const done = useAutoEdit.getState().done;
      useAutoEdit.setState({ files: null, done: undefined });
      done?.();
      useEditor.getState().setStatus('Montaje listo: cámbialo a tu gusto');
    } catch (e) {
      setProgress(null);
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo hacer el montaje');
    }
  };

  const picked = music.kind === 'track' ? music.track.id : music.kind;
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && progress === null && close()}>
      <div className="modal autoedit-modal" data-testid="autoedit">
        <div className="row" style={{ marginBottom: 2 }}>
          <h3 style={{ margin: 0 }}>Montaje automático</h3>
          <div style={{ flex: 'none' }}>
            <button className="icon-btn" onClick={close} title="Cerrar" disabled={progress !== null}>
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="ae-strip">
          {thumbs.map((t, i) => (t.video ? <video key={i} src={t.url} muted preload="metadata" /> : <img key={i} src={t.url} alt="" />))}
          {files.length > thumbs.length && <span className="ae-more">+{files.length - thumbs.length}</span>}
        </div>

        <div className="ae-h">
          <Music2 size={14} /> Música
        </div>
        <div className="chips">
          {MONTAGE_MOODS.map(([id, label]) => (
            <button key={id} className={`chip ${mood === id && music.kind === 'track' ? 'active' : ''}`} onClick={() => setMood(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="ae-songs">
          {tracks.map((t) => (
            <div key={t.id} className={`ae-song ${picked === t.id ? 'on' : ''}`} onClick={() => setMusic({ kind: 'track', track: t })}>
              <button
                className="icon-btn sm"
                title="Escuchar"
                onClick={(e) => {
                  e.stopPropagation();
                  listen(t);
                }}
              >
                {playing === t.id ? <Pause size={14} /> : <Play size={14} />}
              </button>
              <span className="ae-song-name" translate="no">
                {t.t}
              </span>
              <span className="hint" translate="no">
                {t.a}
              </span>
            </div>
          ))}
          <div className={`ae-song ${picked === 'file' ? 'on' : ''}`} onClick={ownSong}>
            <span className="icon-btn sm">
              <Upload size={14} />
            </span>
            <span className="ae-song-name">{music.kind === 'file' ? <span translate="no">{music.file.name}</span> : 'Mi canción'}</span>
          </div>
          <div className={`ae-song ${picked === 'none' ? 'on' : ''}`} onClick={() => setMusic({ kind: 'none' })}>
            <span className="icon-btn sm">
              <VolumeX size={14} />
            </span>
            <span className="ae-song-name">Sin música</span>
          </div>
        </div>

        <div className="ae-grid">
          <span className="ae-label">Formato</span>
          <div className="chips">
            {MONTAGE_FORMATS.map((f) => (
              <button key={f.id} className={`chip ${format === f.id ? 'active' : ''}`} onClick={() => setFormat(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <span className="ae-label">Ritmo</span>
          <div className="chips">
            {MONTAGE_PACES.map((p) => (
              <button key={p.id} className={`chip ${pace === p.id ? 'active' : ''}`} onClick={() => setPace(p.id)}>
                {p.label}
              </button>
            ))}
          </div>
          <span className="ae-label">Duración</span>
          <div className="chips">
            {LENGTHS.map(([v, label]) => (
              <button key={v} className={`chip ${length === v ? 'active' : ''}`} disabled={v === 0 && music.kind === 'none'} onClick={() => setLength(v)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {music.kind !== 'none' && (
          <label className="ae-check">
            <input type="checkbox" checked={original} onChange={(e) => setOriginal(e.target.checked)} /> Mantener el sonido de los vídeos
          </label>
        )}
        <button className="btn primary block" data-testid="autoedit-create" disabled={progress !== null} onClick={() => void create()}>
          Crear montaje
        </button>
        {progress !== null && <AiLoader progress={progress} />}
      </div>
    </div>
  );
}
