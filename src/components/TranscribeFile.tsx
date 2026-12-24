import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, FileText, Languages, Undo2, X } from 'lucide-react';
import { cancelTranscribe, LANGUAGES, savedWhisperModel, transcribe } from '../ai/captions';
import { decodeAudioRange } from '../lib/media';
import { isNative } from '../lib/platform';

/** Web version (not the Mac / Windows / Linux app, not Android): no native engine, slower. */
const onWeb = !isNative && !(window as unknown as { orionApp?: unknown }).orionApp;
import { translateLines } from '../lib/videoTranslate';
import { TRANSLATE_LANGS, type Lang } from '../ai/translateRoute';

const stamp = (t: number) => {
  const s = Math.max(0, Math.floor(t));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const STAMP = /^\[([\d:]+)\]\s?/;

/** Seconds of any audio / video file the WebView can play (0 when it can't). */
function fileDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (d: number) => (URL.revokeObjectURL(url), resolve(Number.isFinite(d) ? d : 0));
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    el.src = url;
  });
}

/** Whisper wants 16 kHz mono. */
async function to16kMono(b: AudioBuffer): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(b.duration * 16000)), 16000);
  const src = ctx.createBufferSource();
  src.buffer = b;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0).slice();
}

const WINDOW = 600; // 10 minutes at a time, like the captions

/** «Transcribir archivo»: any audio / video file → plain text to copy. Nothing goes on the timeline. */
export default function TranscribeFile() {
  const [open, setOpen] = useState(false);
  // Spanish by default: «detect» on the web engine used to come out in English
  const [language, setLanguage] = useState('spanish');
  const [history, setHistory] = useState<string[]>([]);
  const [target, setTarget] = useState<Lang>('en');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const run = async (file: File) => {
    setName(file.name);
    setText('');
    setError('');
    try {
      setStatus('Leyendo el archivo…');
      const total = await fileDuration(file);
      if (!total) throw new Error('No se puede leer el sonido de este archivo.');
      setHistory([]);
      const lines: string[] = [];
      for (let from = 0; from < total; from += WINDOW) {
        const to = Math.min(total, from + WINDOW);
        const part = total > WINDOW ? ` (${Math.floor(from / 60)}–${Math.ceil(to / 60)} min)` : '';
        setStatus(`Leyendo el sonido${part}…`);
        const buf = await decodeAudioRange(file, from, to);
        if (!buf) throw new Error('No se puede leer el sonido de este archivo.');
        const chunks = await transcribe(await to16kMono(buf), { model: savedWhisperModel(), language }, (p) =>
          setStatus(`${p.stage === 'download' ? 'Descargando el modelo' : p.stage === 'load' ? 'Preparando la IA' : 'Transcribiendo'}${part}… ${Math.floor(p.progress)} %`),
        );
        for (const c of chunks) {
          const t = c.text.trim();
          if (t) lines.push(`[${stamp(from + c.timestamp[0])}] ${t}`);
        }
        setText(lines.join('\n'));
      }
      if (!lines.length) setError('No se ha oído ninguna voz.');
    } catch (e) {
      const m = (e as Error).message;
      if (m !== 'cancelled') setError(m);
    } finally {
      setStatus(null);
    }
  };

  /** Keeps the text as it was, for «Deshacer». */
  const change = (next: string) => {
    setHistory((h) => [...h.slice(-30), text]);
    setText(next);
  };

  const undo = () => {
    if (!history.length) return;
    setText(history[history.length - 1]);
    setHistory((h) => h.slice(0, -1));
  };

  const from = (TRANSLATE_LANGS.find((l) => l.whisper === language)?.id ?? 'es') as Lang;
  const translate = async () => {
    const rows = text.split('\n');
    const times = rows.map((r) => r.match(STAMP)?.[0] ?? '');
    setError('');
    try {
      setStatus('Traduciendo…');
      const out = await translateLines(rows.map((r) => r.replace(STAMP, '')), from, target, (label, p) => setStatus(`${label}… ${Math.floor(p * 100)} %`));
      change(out.map((t, i) => times[i] + t.trim()).join('\n'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStatus(null);
    }
  };

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const close = () => {
    if (status) cancelTranscribe();
    setOpen(false);
  };

  return (
    <>
      <button className="btn block" style={{ marginTop: 10 }} onClick={() => setOpen(true)}>
        <FileText size={14} /> Transcribir un archivo a texto
      </button>
      {open &&
        createPortal(
          <div className="modal-back" onClick={(e) => e.target === e.currentTarget && close()}>
            <div className="modal">
              <div className="modal-head">
                <h3>Transcribir a texto</h3>
                <button className="btn icon" onClick={close} title="Cerrar">
                  <X size={16} />
                </button>
              </div>
              <p className="hint mt0">Elige un vídeo o audio: te doy todo lo que se dice, en texto, para copiar. No se añade al proyecto ni se sube a ningún sitio.</p>
              {onWeb && <p className="hint">En la web va más lenta: úsala para archivos cortos. La app de ordenador o Android lo hace mejor.</p>}
              <div className="row mb6" style={{ gap: 8 }}>
                <select className="input" value={language} disabled={!!status} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <button className="btn primary" disabled={!!status} onClick={() => input.current?.click()}>
                  Elegir archivo
                </button>
                <input
                  ref={input}
                  type="file"
                  accept="audio/*,video/*"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void run(f);
                  }}
                />
              </div>
              {name && (
                <p className="hint" translate="no">
                  {name}
                </p>
              )}
              {status && (
                <div className="row mb6" style={{ gap: 8 }}>
                  <span className="hint">{status}</span>
                  <button className="btn small" onClick={cancelTranscribe}>
                    Cancelar
                  </button>
                </div>
              )}
              {error && <p className="text-danger">{error}</p>}
              <textarea className="input wfull" translate="no" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="Aquí saldrá el texto." />
              <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="btn" disabled={!history.length || !!status} onClick={undo} title="Volver al texto de antes de traducir">
                  <Undo2 size={14} /> Deshacer
                </button>
                <select className="input" value={target} disabled={!!status} onChange={(e) => setTarget(e.target.value as Lang)}>
                  {TRANSLATE_LANGS.filter((l) => l.id !== from).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <button className="btn" disabled={!text || !!status || target === from} onClick={translate}>
                  <Languages size={14} /> Traducir
                </button>
                <button className="btn primary" style={{ marginLeft: 'auto' }} disabled={!text} onClick={copy}>
                  <Copy size={14} /> {copied ? 'Copiado' : 'Copiar todo'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
