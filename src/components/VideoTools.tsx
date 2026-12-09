import { useEffect, useRef, useState } from 'react';
import { Feather, Sparkles, Zap, Activity, AudioWaveform, Bot, Cloud, Mic, Mountain, Phone, Radio, Rat, Repeat, Square, Trash2, Ban, Ghost, Waves } from 'lucide-react';
import Range from './Range';
import AiLoader from './AiLoader';
import { MAIN_TRACK, useEditor } from '../store/editor';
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
          <AiLoader progress={p} label="Buscando pausas" />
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
          <AiLoader progress={p} />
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
        <AiLoader
          progress={st.progress}
          note={fx === 'enhance-pro' ? 'Esta IA funciona en tu móvil, sin internet: va un poco más lenta.' : undefined}
          onHide={() => setHidden(true)}
          onCancel={cancel}
        />
      )}
    </div>
  );
}

/* ---------- Curva de velocidad ---------- */
function CurveIcon({ pts }: { pts: [number, number][] }) {
  const d = pts.map(([u, v], i) => `${i ? 'L' : 'M'}${(u * 44 + 2).toFixed(1)},${(26 - (Math.log(v) / Math.log(3)) * 11 - 2).toFixed(1)}`).join(' ');
  return (
    <svg width="48" height="30" viewBox="0 0 48 30">
      <line x1="2" x2="46" y1="13" y2="13" stroke="currentColor" strokeOpacity=".25" strokeDasharray="2 3" />
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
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
        {error ?? (rec ? `● ${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}` : saved ?? 'Cuenta atrás 3-2-1; el vídeo avanza en silencio mientras hablas')}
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
          <AiLoader progress={p} onCancel={cancelReframe} />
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

/** Which clip a panel works on when nothing is selected: the main clip under the playhead. */
export function clipUnderPlayhead(): MediaClip | undefined {
  const s = useEditor.getState();
  return (s.clips.find((c) => c.trackId === MAIN_TRACK && s.time >= c.start && s.time < c.start + c.duration) ?? s.clips.find((c) => c.trackId === MAIN_TRACK)) as MediaClip | undefined;
}

