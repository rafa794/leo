import { useEffect, useRef, useState } from 'react';
import { Feather, Sparkles, Zap, Activity, AudioWaveform, Bot, Cloud, Mic, Mountain, Phone, Radio, Rat, Repeat, Square, Trash2, Ban, Ghost, Waves } from 'lucide-react';
import Range from './Range';
import { JobProgress } from './AiLoader';
import { useEditor } from '../store/editor';
import type { AudioFx, MediaClip } from '../types';
import { player } from '../lib/player';
import { useFxStatus } from '../ai/voice';
import { useBusy } from '../lib/busy';
import { getLang } from '../i18n';
import { prefs } from '../store/prefs';
import {
  REFRAME_FORMATS,
  silencePreset,
  quickRemoveSilences,
  type SilenceLevel,
  SPEED_CURVES,
  curvePath,
  cancelReframe,
  findClipSilences,
  markBeats,
  reframe,
  removeRanges,
  setSpeedCurve,
  toggleBeatAt,
  transcribeClip,
  type Phrase,
} from '../lib/videoTools';
import { cancelRecording, startRecording, stopRecording, useRecorder } from '../lib/recordVoice';
import { cancelFollow, clearFollow, clipFrame, followSubject, useFollowJobs, type FollowMode } from '../lib/cameraFollow';

/**
 * Panels of the video editor's new tools, minimal like the photo editor (icons, one or two sliders, one action),
 * docked under the video on phones and in the right panel on computers.
 */

const fmt = (s: number) => `${s.toFixed(1)} s`;

/* ---------- Quitar silencios ---------- */
export function SilencePanel({ clip }: { clip: MediaClip }) {
  const [o, setO] = useState(() => silencePreset('normal', { sensitivity: prefs().silenceSensitivity, minPause: prefs().silenceMinPause, pad: prefs().silencePad }));
  const [found, setFound] = useState<[number, number][] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (opts = o) => {
    setBusy(true);
    setErr(null);
    try {
      setFound(await findClipSilences(clip.id, opts));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setFound(null);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);
  const total = (found ?? []).reduce((a, [x, y]) => a + y - x, 0);
  const slider = (key: keyof typeof o, label: string, min: number, max: number, step: number, show: (v: number) => string) => (
    <label className="vt-row" title={label}>
      <span>{label}</span>
      <Range min={min} max={max} step={step} value={o[key]} onChange={(e) => setO({ ...o, [key]: Number(e.target.value) })} onPointerUp={() => void run()} onKeyUp={() => void run()} />
      <b translate="no">{show(o[key])}</b>
    </label>
  );
  return (
    <div className="vt" data-testid="vt-silence">
      {slider('sensitivity', 'Sensibilidad', 0, 1, 0.05, (v) => `${Math.round(v * 100)} %`)}
      {slider('minPause', 'Pausa mínima', 0.2, 2, 0.1, fmt)}
      {slider('pad', 'Margen', 0, 0.4, 0.02, fmt)}
      {err && <p className="vt-note">{err}</p>}
      <button className="cta" data-testid="vt-silence-go" disabled={busy || !found?.length} onClick={() => found && (removeRanges(clip.id, found), setFound([]))}>
        {busy ? 'Buscando…' : found?.length === 1 ? `Quitar 1 pausa · ${fmt(total)}` : found?.length ? `Quitar ${found.length} pausas · ${fmt(total)}` : 'Sin pausas'}
      </button>
    </div>
  );
}

/**
 * Phone «Quitar silencios»: one tap, automatic. Only Suave / Normal / Agresivo; the fine settings live in
 * Configuración (desktop keeps the sliders in `SilencePanel`).
 */
const LEVELS: { id: SilenceLevel; label: string; hint: string; icon: React.ReactNode }[] = [
  { id: 'suave', label: 'Suave', hint: 'Solo quita las pausas largas y deja aire entre frases.', icon: <Feather size={26} /> },
  { id: 'normal', label: 'Normal', hint: 'Quita las pausas que sobran sin que se note el corte.', icon: <Sparkles size={26} /> },
  { id: 'agresivo', label: 'Rápido', hint: 'Corta hasta las respiraciones: ritmo de TikTok.', icon: <Zap size={26} /> },
];
export function SilenceQuickPanel() {
  const [level, setLevel] = useState<SilenceLevel | null>(null);
  const [p, setP] = useState<number | null>(null);
  const busy = p !== null;
  const [msg, setMsg] = useState<string | null>(null);
  const pick = async (l: SilenceLevel) => {
    setLevel(l);
    setP(0);
    setMsg(null);
    try {
      const r = await quickRemoveSilences(undefined, l, setP);
      if (!r.count) setMsg('No hay pausas que quitar');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setP(null);
    }
  };
  return (
    <div className="vt sq" data-testid="vt-silence">
      {busy && (
        <div className="vt-loader">
          <JobProgress progress={p} label="Buscando pausas…" />
        </div>
      )}
      <div className="sq-chips" role="radiogroup">
        {LEVELS.map((l) => (
          <button key={l.id} role="radio" aria-checked={level === l.id} className={level === l.id ? 'active' : ''} disabled={busy} onClick={() => void pick(l.id)}>
            <span className="sq-dot">{l.icon}</span>
            <span>{l.label}</span>
          </button>
        ))}
      </div>
      <p className="sq-hint">{msg ?? (level ? LEVELS.find((l) => l.id === level)!.hint : 'Toca uno: se cortan las pausas de todo el vídeo.')}</p>
    </div>
  );
}

/* ---------- Editar por transcripción ---------- */
export function TranscriptPanel({ clip }: { clip: MediaClip }) {
  const [phrases, setPhrases] = useState<Phrase[] | null>(null);
  const [cut, setCut] = useState<Set<number>>(new Set());
  const [p, setP] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setErr(null);
    setP(0);
    try {
      setPhrases(await transcribeClip(clip.id, getLang(), setP));
      setCut(new Set());
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setP(null);
    }
  };
  const apply = () => {
    if (!phrases) return;
    removeRanges(
      clip.id,
      phrases.filter((_, i) => cut.has(i)).map((x) => [x.start, x.end]),
    );
    setPhrases(null);
    setCut(new Set());
  };
  return (
    <div className="vt" data-testid="vt-transcript">
      {p !== null && (
        <div className="vt-loader">
          <JobProgress progress={p} label="Transcribiendo…" />
        </div>
      )}
      {!phrases ? (
        <>
          <button className="cta" data-testid="vt-transcript-go" disabled={p !== null} onClick={() => void go()}>
            Transcribir
          </button>
          <p className="vt-note">Toca las frases que sobran y se cortan del vídeo.</p>
        </>
      ) : (
        <>
          <div className="vt-phrases">
            {phrases.map((x, i) => (
              <button key={i} className={cut.has(i) ? 'cut' : ''} translate="no" onClick={() => setCut((s) => (s.has(i) ? (s.delete(i), new Set(s)) : new Set(s.add(i))))} onDoubleClick={() => player.seek(x.start)}>
                {x.text || '…'}
              </button>
            ))}
          </div>
          <button className="cta" disabled={!cut.size} onClick={apply}>
            <Trash2 size={16} /> {cut.size ? `Quitar ${cut.size}` : 'Toca frases para quitarlas'}
          </button>
        </>
      )}
      {err && <p className="vt-note">{err}</p>}
    </div>
  );
}

/* ---------- Ritmo ---------- */
export function BeatsPanel({ clip }: { clip: MediaClip }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const n = clip.beats?.length ?? 0;
  return (
    <div className="vt" data-testid="vt-beats">
      <div className="vt-tiles">
        <button
          data-testid="vt-beats-auto"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMsg(null);
            try {
              const bpm = await markBeats(clip.id);
              setMsg(bpm ? `${bpm} BPM` : null);
            } catch (e) {
              setMsg(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Activity size={24} />
          <span>{busy ? '…' : 'Automático'}</span>
        </button>
        <button onClick={() => toggleBeatAt(clip.id, useEditor.getState().time)}>
          <Square size={24} />
          <span>Marca aquí</span>
        </button>
        <button disabled={!n} onClick={() => useEditor.getState().updateClip(clip.id, { beats: undefined })}>
          <Trash2 size={24} />
          <span>Borrar</span>
        </button>
      </div>
      <p className="vt-note" translate="no">
        {msg ?? (n ? `${n} marcas: los cortes se pegan a ellas` : 'Marca el ritmo y los cortes se pegarán a cada golpe')}
      </p>
    </div>
  );
}

/* ---------- Efectos de voz ---------- */
const VOICES: [AudioFx, string, React.ReactNode][] = [
  ['none', 'Original', <Ban size={22} key="n" />],
  ['robot', 'Robot', <Bot size={22} key="r" />],
  ['chipmunk', 'Ardilla', <Rat size={22} key="c" />],
  ['deep', 'Grave', <AudioWaveform size={22} key="d" />],
  ['monster', 'Monstruo', <Ghost size={22} key="m" />],
  ['echo', 'Eco', <Repeat size={22} key="e" />],
  ['cave', 'Cueva', <Mountain size={22} key="v" />],
  ['radio', 'Radio', <Radio size={22} key="a" />],
  ['phone', 'Teléfono', <Phone size={22} key="p" />],
  ['isolate', 'Aislar voz', <Waves size={22} key="i" />],
  ['remove-voice', 'Quitar voz', <Cloud size={22} key="q" />],
];
export function VoicePanel({ clip }: { clip: MediaClip }) {
  const fx = clip.audioFx ?? 'none';
  const st = useFxStatus(clip.mediaId, fx);
  const pct = st?.status === 'processing' ? Math.round(st.progress * 100) : null;
  return (
    <div className="vt" data-testid="vt-voice">
      <div className="vt-tiles scroll">
        {VOICES.map(([id, label, icon]) => (
          <button key={id} className={fx === id ? 'active' : ''} data-voice={id} onClick={() => useEditor.getState().setAudioFx([clip.id], id)}>
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </div>
      <p className="vt-note">{pct !== null ? `Preparando… ${pct} %` : st?.status === 'error' ? 'No se pudo procesar el audio' : fx === 'none' ? 'Elige una voz: se oye al momento' : ' '}</p>
    </div>
  );
}

/* ---------- Mejorar voz ---------- */
const ENHANCE: [AudioFx, string, string, React.ReactNode][] = [
  ['none', 'Original', 'El audio tal cual', <Ban size={22} key="n" />],
  ['enhance', 'Normal', 'Rápido: menos ruido y eco, voz más clara, volumen igualado', <Mic size={22} key="e" />],
  ['enhance-pro', 'Potente', 'Con IA: limpia mejor los ruidos difíciles (va un poco más lenta)', <Sparkles size={22} key="p" />],
];
/** «Mejorar voz»: studio voice, non-destructive (it is the clip's voice effect; preview and export use it). */
export function VoiceEnhancePanel({ clip }: { clip: MediaClip }) {
  const fx = clip.audioFx ?? 'none';
  const on = fx === 'enhance' || fx === 'enhance-pro';
  const st = useFxStatus(clip.mediaId, on ? fx : undefined);
  const [hidden, setHidden] = useState(false);
  useEffect(() => setHidden(false), [fx]);
  const cancel = () => {
    const t = useBusy.getState().tasks.find((x) => x.id.startsWith(`enhance:${clip.mediaId}|${fx}|`));
    t?.cancel?.();
  };
  const pick = (id: AudioFx) => useEditor.getState().setAudioFx([clip.id], id);
  const other = !on && fx !== 'none';
  return (
    <div className="vt" data-testid="vt-enhance">
      <div className="vt-tiles scroll">
        {ENHANCE.map(([id, label, , icon]) => (
          <button key={id} className={(id === 'none' ? !on : fx === id) ? 'active' : ''} data-enhance={id} onClick={() => pick(id === 'none' && other ? fx : id)}>
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </div>
      <p className="vt-note">
        {st?.status === 'processing'
          ? `Mejorando la voz… ${Math.round(st.progress * 100)} %`
          : st?.status === 'error'
            ? 'No se pudo procesar el audio (máximo 30 min por clip)'
            : on
              ? `✓ ${ENHANCE.find((e) => e[0] === fx)?.[2] ?? ''}`
              : other
                ? 'Este clip ya tiene un efecto de voz: al mejorar la voz se quita'
                : 'Voz de estudio: elige Normal o Potente'}
      </p>
      {st?.status === 'processing' && !hidden && (
        <JobProgress label="Mejorando la voz…" progress={st.progress} onCancel={cancel} />
      )}
    </div>
  );
}

/* ---------- Curva de velocidad ---------- */
/** A speed curve as a smooth line (how it really eases between points) over dashed guides: 1× in the middle. */
export function CurveIcon({ pts, w = 56, h = 40 }: { pts: [number, number][]; w?: number; h?: number }) {
  const pad = 5;
  const x = (u: number) => pad + u * (w - 2 * pad);
  // log scale, 1/3×…3× over the height (faster = up)
  const y = (v: number) => h / 2 - Math.max(-1, Math.min(1, Math.log(v) / Math.log(3))) * (h / 2 - pad);
  return (
    <svg className="curve-ico" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {[pad, h / 2, h - pad].map((yy, i) => (
        <line key={i} x1={pad} x2={w - pad} y1={yy} y2={yy} stroke="currentColor" strokeOpacity={i === 1 ? 0.35 : 0.15} strokeDasharray="2 3" />
      ))}
      <path d={curvePath(pts, x, y)} fill="none" stroke="var(--key)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
export function CurvePanel({ clip }: { clip: MediaClip }) {
  const cur = clip.speedCurve?.id ?? null;
  return (
    <div className="vt" data-testid="vt-curve">
      <div className="vt-tiles scroll">
        <button className={!cur ? 'active' : ''} onClick={() => setSpeedCurve(clip.id, null)}>
          <Ban size={22} />
          <span>Ninguna</span>
        </button>
        {SPEED_CURVES.map((c) => (
          <button key={c.id} className={cur === c.id ? 'active' : ''} data-curve={c.id} onClick={() => setSpeedCurve(clip.id, c.id)}>
            <CurveIcon pts={c.pts} />
            <span>{c.label}</span>
          </button>
        ))}
      </div>
      <p className="vt-note">Rápido y a cámara lenta en el mismo clip, como en los edits.</p>
    </div>
  );
}

/* ---------- Grabar voz ---------- */
export function RecordPanel() {
  const { rec, t0, level, error, saved, count } = useRecorder();
  const [, tick] = useState(0);
  const raf = useRef(0);
  useEffect(() => {
    if (!rec) return;
    const f = () => {
      tick((n) => n + 1);
      raf.current = requestAnimationFrame(f);
    };
    raf.current = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf.current);
  }, [rec]);
  useEffect(() => () => cancelRecording(), []);
  const secs = rec ? (performance.now() - t0) / 1000 : 0;
  return (
    <div className="vt vt-record" data-testid="vt-record">
      <div className="vt-meter">
        <i style={{ transform: `scaleX(${level})` }} />
      </div>
      <button className={`vt-rec ${rec ? 'on' : ''}`} data-testid="vt-rec" onClick={() => void (count ? cancelRecording() : rec ? stopRecording() : startRecording())} title={rec ? 'Parar' : 'Grabar'}>
        {count ? <b className="vt-count">{count}</b> : rec ? <Square size={26} fill="currentColor" /> : <Mic size={30} />}
      </button>
      <p className="vt-note" translate="no">
        {error ?? (rec ? `● ${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}` : saved ?? ' ')}
      </p>
    </div>
  );
}

/* ---------- Reencuadre ---------- */
export function ReframePanel() {
  const [p, setP] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const settings = useEditor((s) => s.settings);
  const go = async (id: string) => {
    setErr(null);
    setP(0);
    try {
      await reframe(id, setP);
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setP(null);
    }
  };
  return (
    <div className="vt" data-testid="vt-reframe">
      {p !== null && (
        <div className="vt-loader">
          {/* the editor-wide loader (busy task) shows progress + cancel */}
          <p className="hint">Reencuadrando… {Math.round((p ?? 0) * 100)} %</p>
        </div>
      )}
      <div className="vt-formats">
        {REFRAME_FORMATS.map((f) => (
          <button key={f.id} className={settings.width === f.w && settings.height === f.h ? 'active' : ''} data-reframe={f.id} disabled={p !== null} onClick={() => void go(f.id)}>
            <span className="vt-box">
              <i style={f.w >= f.h ? { width: '100%', aspectRatio: `${f.w} / ${f.h}` } : { height: '100%', aspectRatio: `${f.w} / ${f.h}` }} />
            </span>
            <b>{f.label}</b>
            <small>{f.hint}</small>
          </button>
        ))}
      </div>
      <p className="vt-note">{err ?? 'Elige un formato: la cámara sigue a las personas y se mueve sola.'}</p>
    </div>
  );
}


/* ---------- Seguimiento de cámara ---------- */
const FOLLOW_MODES: [FollowMode, string, string][] = [
  ['face', 'Cara', 'Sigue la cara más grande'],
  ['body', 'Cuerpo', 'Sigue a la persona más grande'],
  ['box', 'Recuadro', 'Dibuja un recuadro sobre lo que quieres seguir'],
];
export function CameraFollowPanel({ clip }: { clip: MediaClip }) {
  const [mode, setMode] = useState<FollowMode>('face');
  const [zoom, setZoom] = useState(1.6);
  const [smooth, setSmooth] = useState(0.6);
  const [keepSize, setKeepSize] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [frame, setFrame] = useState<{ url: string; at: number; ar: number } | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const p = useFollowJobs((s) => s.jobs[clip.id]);
  const busy = p !== undefined;
  const has = !!(clip.keyframes?.['transform.x'] || clip.keyframes?.['transform.y']);
  useEffect(() => {
    if (mode !== 'box') return;
    let alive = true;
    const at = Math.max(0, Math.min(clip.duration - 0.05, useEditor.getState().time - clip.start));
    void clipFrame(clip, at).then((c) => alive && c && setFrame({ url: c.toDataURL('image/jpeg', 0.8), at, ar: c.width / c.height }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, clip.id]);
  const pt = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
  };
  const go = async () => {
    setErr(null);
    const b = box && { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, w: Math.abs(box.x1 - box.x0), h: Math.abs(box.y1 - box.y0) };
    try {
      await followSubject(clip.id, { mode, zoom, smooth, keepSize, box: b && b.w > 0.01 && b.h > 0.01 ? b : undefined, boxAt: frame?.at });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const slider = (label: string, v: number, set: (n: number) => void, min: number, max: number, step: number, show: string) => (
    <label className="vt-row" title={label}>
      <span>{label}</span>
      <Range min={min} max={max} step={step} value={v} onChange={(e) => set(Number(e.target.value))} />
      <b translate="no">{show}</b>
    </label>
  );
  return (
    <div className="vt" data-testid="vt-follow">
      {busy && (
        <div className="vt-loader">
          {/* the editor-wide loader (busy task) shows progress + cancel */}
          <p className="hint">Siguiendo… {Math.round((p ?? 0) * 100)} %</p>
        </div>
      )}
      <div className="vt-formats vt-follow-modes">
        {FOLLOW_MODES.map(([id, label, hint]) => (
          <button key={id} className={mode === id ? 'active' : ''} data-follow={id} title={hint} disabled={busy} onClick={() => setMode(id)}>
            <b>{label}</b>
          </button>
        ))}
      </div>
      {mode === 'box' && (
        <div
          className="vt-follow-frame"
          style={frame ? { backgroundImage: `url(${frame.url})`, aspectRatio: String(frame.ar), width: `min(100%, ${(30 * frame.ar).toFixed(1)}vh)` } : undefined}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const q = pt(e);
            drag.current = q;
            setBox({ x0: q.x, y0: q.y, x1: q.x, y1: q.y });
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            const q = pt(e);
            setBox({ x0: drag.current.x, y0: drag.current.y, x1: q.x, y1: q.y });
          }}
          onPointerUp={() => (drag.current = null)}
        >
          {box && (
            <i
              style={{ left: `${Math.min(box.x0, box.x1) * 100}%`, top: `${Math.min(box.y0, box.y1) * 100}%`, width: `${Math.abs(box.x1 - box.x0) * 100}%`, height: `${Math.abs(box.y1 - box.y0) * 100}%` }}
            />
          )}
        </div>
      )}
      {slider('Zoom', zoom, setZoom, 1, 3, 0.05, `${Math.round(zoom * 100)} %`)}
      {slider('Suavidad', smooth, setSmooth, 0, 1, 0.05, `${Math.round(smooth * 100)} %`)}
      <label className="vt-check">
        <input type="checkbox" checked={keepSize} onChange={(e) => setKeepSize(e.target.checked)} /> Mantener su tamaño (acerca y aleja)
      </label>
      <div className="btn-row">
        <button className="btn small primary" data-testid="follow-go" disabled={busy || (mode === 'box' && !box)} onClick={() => void go()}>
          Seguir
        </button>
        {has && (
          <button className="btn small" disabled={busy} onClick={() => clearFollow(clip.id)}>
            Quitar
          </button>
        )}
      </div>
      <p className="vt-note">{err ?? (mode === 'box' ? 'Dibuja un recuadro sobre lo que quieres seguir.' : 'La cámara se acerca y sigue al sujeto; luego puedes retocar los ◆.')}</p>
    </div>
  );
}
