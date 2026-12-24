import { saveFile } from '../lib/platform';
import { JobProgress } from './AiLoader';
import { useEffect, useRef, useState } from 'react';
import { AudioLines, Captions, ChevronDown, ChevronRight, Download, Languages, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEditor } from '../store/editor';
import { useCompact } from '../store/layout';
import { CaptionTemplateGrid, CaptionTemplateStrip, CAPTION_COLOURS } from './CaptionLooks';
import { captionTemplate, emojiFor, keywordIndex } from '../lib/captionStyles';
import { hasNativeWhisper, warmNativeWhisper } from '../lib/nativeWhisper';
import { cancelTranscribe, captionsToSrt, generateCaptions, LANGUAGES, resolveWhisperModel, saveWhisperModel, savedWhisperModel, WHISPER_MODELS, type CaptionProgress } from '../ai/captions';
import type { TextClip, TextStyle } from '../types';
import { formatTime } from '../lib/util';
import { player } from '../lib/player';
import Range from './Range';
import TranscribeFile from './TranscribeFile';


/** one real percentage for the whole job: audio 0–3 %, model download 3–30 % (first time only), listening 30–100 % */
const overall = (p: CaptionProgress) => {
  const v = Math.max(0, Math.min(1, p.progress / 100));
  return p.stage === 'audio' ? v * 0.03 : p.stage === 'download' ? 0.03 + v * 0.27 : p.stage === 'load' ? 0.3 : 0.3 + v * 0.7;
};

const STAGE_LABEL: Record<CaptionProgress['stage'], string> = {
  audio: 'Extrayendo el audio…',
  download: 'Descargando modelo de IA (solo la primera vez)…',
  load: 'Cargando modelo de IA…',
  transcribe: 'Transcribiendo (puede tardar un poco)…',
};

/** phones: the sheet's ✓. Returns true when the sheet may close. */
export let captionsDone: (() => boolean) | null = null;

const RATE_KEY = 'orion.captionRate';
/** listening time per second of audio, learnt per engine on this device (first guess from the S22) */
const rateOf = (engine = '') => {
  try {
    const r = JSON.parse(localStorage.getItem(RATE_KEY) ?? '{}')[engine];
    if (r > 0) return r;
  } catch {
    /* none yet */
  }
  return engine === 'native-gpu' ? 0.6 : engine === 'native-cpu' ? 0.9 : 2.8;
};
const learnRate = (engine: string, r: number) => {
  try {
    const all = JSON.parse(localStorage.getItem(RATE_KEY) ?? '{}');
    all[engine] = all[engine] ? all[engine] * 0.5 + r * 0.5 : r;
    localStorage.setItem(RATE_KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
};

/**
 * Phones: the centred window while captions are made. whisper.cpp reports progress only once per 30 s window, so the
 * shown % moves smoothly by the expected time (learnt from the last runs) and never goes below the real value.
 */
function CaptionBusy({ progress }: { progress: CaptionProgress }) {
  const [shown, setShown] = useState(0);
  const listen = useRef<{ t: number; engine: string; seconds: number } | null>(null);
  const latest = useRef(progress);
  latest.current = progress;
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 120) return;
      last = now;
      const p = latest.current;
      let v = overall(p);
      if (p.stage !== 'transcribe') listen.current = null; // next 10-minute part
      else {
        listen.current ??= { t: now, engine: p.engine ?? '', seconds: p.seconds ?? 0 };
        const l = listen.current;
        if (l.seconds > 0) {
          // eases towards 97 % of the listening part over the expected time, then waits for the real end
          const est = Math.min(0.97, (now - l.t) / 1000 / (l.seconds * rateOf(l.engine)));
          v = Math.max(v, 0.3 + est * 0.7);
        }
      }
      setShown((s) => Math.max(s, v));
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      const l = listen.current;
      if (l && l.seconds > 0 && latest.current.stage === 'transcribe' && latest.current.progress >= 90) learnRate(l.engine, (performance.now() - l.t) / 1000 / l.seconds);
    };
  }, []);
  return (
    <div className="cap-busy">
      <div className="cap-busy-card">
        <div className="cap-wave" aria-hidden>
          {Array.from({ length: 16 }, (_, i) => (
            <i key={i} style={{ animationDelay: `${-((i * 173) % 1400)}ms` }} />
          ))}
        </div>
        <b>{`Generando subtítulos… ${Math.round(shown * 100)} %`}</b>
        <span>
          {STAGE_LABEL[progress.stage]}
          {progress.part}
        </span>
        <button className="btn block" onClick={cancelTranscribe}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

export default function CaptionsPanel() {
  const clips = useEditor((s) => s.clips);
  const addCaptions = useEditor((s) => s.addCaptions);
  const removeCaptions = useEditor((s) => s.removeCaptions);
  const updateClip = useEditor((s) => s.updateClip);
  const [model, setModel] = useState(savedWhisperModel);
  const nativeWhisper = hasNativeWhisper();
  const [language, setLanguage] = useState('spanish');
  const [maxWords, setMaxWords] = useState(4);
  const [look, setLook] = useState('classic');
  const [emojis, setEmojis] = useState(false);
  const [keywords, setKeywords] = useState(false);
  const [progress, setProgress] = useState<CaptionProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<'all' | 'main'>('all');
  const phone = useCompact();
  const [adv, setAdv] = useState(false);
  const [open, setOpen] = useState<'source' | 'lang' | 'looks' | null>(null);

  const captions = clips.filter((c): c is TextClip => c.type === 'text' && !!c.caption).sort((a, b) => a.start - b.start);
  const hasAudio = clips.some((c) => c.type === 'video' || c.type === 'audio');

  const run = async () => {
    setError(null);
    try {
      const tpl = captionTemplate(look) ?? captionTemplate('classic')!;
      const kw = CAPTION_COLOURS[0] === tpl.style.karaoke?.color ? '#22c55e' : CAPTION_COLOURS[0];
      const dress = (items: { start: number; end: number; text: string }[]) =>
        items.map((it) => {
          const e = emojis ? emojiFor(it.text) : null;
          const i = keywords ? keywordIndex(it.text) : -1;
          return { ...it, text: e ? `${it.text} ${e}` : it.text, ...(i >= 0 ? { wordColors: { [i]: kw } } : {}) };
        });
      // Android: captions go on the timeline piece by piece (~every 28 s of audio), the last call replaces them all
      let shown = false;
      const items = await generateCaptions({ model, language, maxWords, source }, setProgress, (so) => {
        addCaptions(dress(so), tpl.style, tpl.animation, shown);
        shown = true;
      });
      if (!items.length) setError('No se ha detectado voz en el audio.');
      addCaptions(dress(items), tpl.style, tpl.animation, shown);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (m !== 'cancelled') setError(m);
    } finally {
      setProgress(null);
    }
  };

  // ✓ on phones: «Generar» is its own button now, so ✓ only closes (not while it runs: the window shows progress)
  captionsDone = () => !progress;
  useEffect(() => () => void (captionsDone = null), []);
  useEffect(() => warmNativeWhisper(), []);

  const downloadSrt = () => {
    const blob = new Blob([captionsToSrt(captions)], { type: 'text/plain' });
    saveFile(blob, 'subtitulos.srt').then((r) => useEditor.getState().setStatus(`Subtítulos guardados en ${r.where}`));
  };

  const generate = progress ? (
    <div className="field">
      <label>{STAGE_LABEL[progress.stage]}{progress.part}</label>
      <JobProgress label="Generando subtítulos…" progress={overall(progress)} />
    </div>
  ) : (
    <button className="btn primary block" disabled={!hasAudio} onClick={run}>
      <Sparkles size={16} /> {captions.length ? 'Volver a generar' : 'Generar subtítulos'}
    </button>
  );
  const extras = (
    <div className="cap-row cap-extras">
      <button className={`chip ${emojis ? 'active' : ''}`} onClick={() => setEmojis(!emojis)}>
        😀 Emojis automáticos
      </button>
      <button className={`chip ${keywords ? 'active' : ''}`} onClick={() => setKeywords(!keywords)}>
        Palabras clave en color
      </button>
    </div>
  );
  const list = captions.length > 0 && (
    <div className="section" style={{ marginTop: 14 }}>
      <div className="row mb6">
        <button className="btn small" onClick={downloadSrt}>
          <Download size={14} /> Descargar .srt
        </button>
        <button className="btn small danger" onClick={removeCaptions}>
          <Trash2 size={14} /> Quitar todos
        </button>
      </div>
      {!phone && <p className="hint">Corrige el texto aquí. Para cambiar el estilo de todos, selecciona uno en la línea de tiempo.</p>}
      <div className="caption-list">
        {captions.map((c) => (
          <div key={c.id} className="caption-row">
            <span onClick={() => player.seek(c.start + 0.01)}>{formatTime(c.start, true)}</span>
            <input className="input" translate="no" defaultValue={c.text} onBlur={(e) => e.target.value !== c.text && updateClip(c.id, { text: e.target.value })} />
          </div>
        ))}
      </div>
    </div>
  );

  // phones (item 20 + 13 Dec, like CapCut): one card per setting (tap to open its choices), a strip of looks,
  // advanced options folded, a big «Generar» at the bottom; while it runs, a centred window with % and «Cancelar»
  if (phone) {
    const langLabel = LANGUAGES.find((l) => l.id === language)?.label ?? '';
    const toggle = (k: typeof open) => setOpen(open === k ? null : k);
    return (
      <div className="panel-body cap-phone">
        <div className="cap-card">
          <button className="cap-card-row" onClick={() => toggle('source')}>
            <AudioLines size={20} />
            <span>Generar desde</span>
            <em>{source === 'all' ? 'Todo el audio' : 'Solo el vídeo'}</em>
            <ChevronRight size={18} className={open === 'source' ? 'open' : ''} />
          </button>
          {open === 'source' && (
            <div className="cap-seg">
              <button className={source === 'all' ? 'active' : ''} onClick={() => (setSource('all'), setOpen(null))}>
                Todo el audio
              </button>
              <button className={source === 'main' ? 'active' : ''} onClick={() => (setSource('main'), setOpen(null))}>
                Solo el vídeo
              </button>
            </div>
          )}
        </div>
        <div className="cap-card">
          <button className="cap-card-row" onClick={() => toggle('lang')}>
            <Languages size={20} />
            <span>Idioma</span>
            <em>{langLabel}</em>
            <ChevronRight size={18} className={open === 'lang' ? 'open' : ''} />
          </button>
          {open === 'lang' && (
            <div className="cap-chips wrap">
              {LANGUAGES.map((l) => (
                <button key={l.id} className={`chip ${language === l.id ? 'active' : ''}`} onClick={() => (setLanguage(l.id), setOpen(null))}>
                  {l.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="cap-card">
          <button className="cap-card-row" onClick={() => toggle('looks')}>
            <Captions size={20} />
            <span>Plantillas</span>
            <em />
            <ChevronRight size={18} className={open === 'looks' ? 'open' : ''} />
          </button>
          {open === 'looks' ? <CaptionTemplateGrid value={look} onPick={(t) => setLook(t.id)} /> : <CaptionTemplateStrip value={look} onPick={(t) => setLook(t.id)} />}
        </div>
        <div className="cap-card">
          <button className="cap-card-row" onClick={() => setAdv(!adv)}>
            <SlidersHorizontal size={20} />
            <span>Opciones avanzadas</span>
            <em />
            <ChevronDown size={18} className={adv ? 'open' : ''} />
          </button>
          {adv && (
            <div className="cap-adv">
              {extras}
              {/* Android app: whisper.cpp picks the model itself (best one the phone runs well), no choice */}
              {!nativeWhisper && (
                <div className="cap-chips">
                  {WHISPER_MODELS.map((m) => (
                    <button key={m.id} className={`chip ${model === m.id ? 'active' : ''}`} onClick={() => (setModel(m.id), saveWhisperModel(m.id))}>
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="cap-row">
                <span>
                  Palabras <b>{maxWords}</b>
                </span>
                <Range min={1} max={10} value={maxWords} onChange={(e) => setMaxWords(Number(e.target.value))} />
              </div>
            </div>
          )}
        </div>
        {!hasAudio && <p className="hint">Añade primero un vídeo o audio.</p>}
        {error && <p className="text-danger">{error}</p>}
        <button className="btn primary block cap-go" disabled={!hasAudio || !!progress} onClick={run}>
          {captions.length ? 'Volver a generar' : 'Generar'}
        </button>
        {list}
        <TranscribeFile />
        {progress && createPortal(<CaptionBusy progress={progress} />, document.body)}
      </div>
    );
  }

  return (
    <>
      <div className="panel-title">
        Subtítulos automáticos <span className="badge">IA</span>
      </div>
      <div className="panel-body">
        <p className="hint mt0">
          Usa Whisper (IA de código abierto) dentro de tu navegador: gratis, sin cuentas y tu vídeo no se sube a ningún sitio.
        </p>
        <div className="field">
          <label>Idioma</label>
          <select className="input wfull" value={language} onChange={(e) => setLanguage(e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field" hidden={nativeWhisper}>
          <label>Modelo</label>
          <select className="input wfull" value={model} onChange={(e) => (setModel(e.target.value), saveWhisperModel(e.target.value))}>
            {WHISPER_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <div className="hint" style={{ marginTop: 4 }}>
            {model === 'auto' ? `Usará «${WHISPER_MODELS.find((m) => m.id === resolveWhisperModel('auto'))?.label}». ` : ''}
            ¿Acento marcado o ruido de fondo? «Máxima calidad» acierta más, pero descarga más y va lenta sin tarjeta gráfica.
          </div>
        </div>
        <div className="field">
          <label>
            Palabras por subtítulo <b>{maxWords}</b>
          </label>
          <Range min={1} max={10} value={maxWords} onChange={(e) => setMaxWords(Number(e.target.value))} />
        </div>
        <div className="field">
          <label>Estilo</label>
          <CaptionTemplateGrid value={look} onPick={(t) => setLook(t.id)} />
        </div>
        {extras}

        {generate}
        {!hasAudio && <p className="hint">Añade primero un vídeo o audio a la línea de tiempo.</p>}
        {error && <p className="text-danger">{error}</p>}
        {list}
        <TranscribeFile />
      </div>
    </>
  );
}
