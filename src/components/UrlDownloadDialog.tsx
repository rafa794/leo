import { useEffect, useState } from 'react';
import { Download, Link, Music, RefreshCw } from 'lucide-react';
import Modal from './Modal';
import { isNative } from '../lib/platform';
import { useEditor } from '../store/editor';
import { defaultOption, downloadOptions, downloadToLibrary, fmtSize, ytBridge, type DownloadOption, type YtInfo } from '../lib/urlDownload';

let openFn: (() => void) | null = null;
/** Opens «Descargar desde URL» (Multimedia → next to Importar). */
export function openUrlDownload() {
  openFn?.();
}

/** Whether downloading from a link works here (the desktop app only: browsers block other sites, Android has no yt-dlp). */
export const canDownloadUrl = () => !!ytBridge();

export default function UrlDownloadDialog() {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [info, setInfo] = useState<YtInfo | null>(null);
  const [opts, setOpts] = useState<DownloadOption[]>([]);
  const [pick, setPick] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'updating'>('idle');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const settings = useEditor((s) => s.settings);

  useEffect(() => {
    openFn = () => {
      setOpen(true);
      setError('');
      setNote('');
      // a link already copied is the usual case
      navigator.clipboard
        ?.readText()
        .then((t) => /^https?:\/\/\S+$/.test(t.trim()) && !url && setUrl(t.trim()))
        .catch(() => {});
    };
    return () => {
      openFn = null;
    };
  }, [url]);

  if (!open) return null;
  const yt = ytBridge();
  const close = () => setOpen(false);

  const look = async () => {
    if (!yt || !url.trim()) return;
    setState('loading');
    setError('');
    setInfo(null);
    try {
      const i = await yt.info(url.trim());
      const o = downloadOptions(i);
      if (!o.length) throw new Error('No hay ningún vídeo ni audio descargable en ese enlace');
      setInfo(i);
      setOpts(o);
      setPick(defaultOption(o, Math.min(settings.width, settings.height))?.key ?? o[0].key);
    } catch (e) {
      setError(friendly(String((e as Error).message ?? e)));
    } finally {
      setState('idle');
    }
  };

  const start = () => {
    const opt = opts.find((o) => o.key === pick);
    if (!info || !opt) return;
    const link = url.trim();
    // runs in the background (top-bar pill); the dialog closes so the user keeps editing
    downloadToLibrary(link, info, opt).catch((e) => {
      if ((e as Error).message !== 'cancelled') alert(`No se pudo descargar: ${friendly(String((e as Error).message))}`);
    });
    setInfo(null);
    setUrl('');
    close();
  };

  const update = async () => {
    if (!yt) return;
    setState('updating');
    setError('');
    try {
      setNote(`yt-dlp actualizado (${await yt.update()})`);
    } catch (e) {
      setError(`No se pudo actualizar: ${String((e as Error).message)}`);
    } finally {
      setState('idle');
    }
  };

  return (
    <Modal title="Descargar desde URL" onClose={close} className="url-dl" testId="url-download">
      {!yt ? (
        <p className="hint">
          Esta opción está en las apps de Leo (Mac, Windows, Linux y Android). En la web el navegador no deja descargar de
          otras páginas.
        </p>
      ) : (
        <>
          <div className="url-dl-row">
            <Link size={16} />
            <input
              autoFocus
              type="url"
              placeholder="Pega el enlace (YouTube, TikTok, Instagram, X, Vimeo…)"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setInfo(null);
              }}
              onKeyDown={(e) => e.key === 'Enter' && look()}
            />
            <button className="btn" disabled={!url.trim() || state !== 'idle'} onClick={look}>
              {state === 'loading' ? 'Buscando…' : 'Buscar'}
            </button>
          </div>
          {state === 'loading' && <p className="hint">{isNative ? 'La primera vez se descarga el descargador (unos 15 MB); tarda un poco.' : 'La primera vez se descarga el descargador (yt-dlp, unos 35 MB).'}</p>}
          {error && <p className="url-dl-error">{error}</p>}
          {note && <p className="hint">{note}</p>}
          {info && (
            <>
              <div className="url-dl-head">
                {info.thumbnail && <img src={info.thumbnail} alt="" referrerPolicy="no-referrer" />}
                <div>
                  <b translate="no">{info.title}</b>
                  <span className="hint">
                    {info.site}
                    {info.duration ? ` · ${Math.floor(info.duration / 60)}:${String(Math.round(info.duration % 60)).padStart(2, '0')}` : ''}
                  </span>
                </div>
              </div>
              <div className="url-dl-list" role="radiogroup" aria-label="Calidad">
                {opts.map((o) => (
                  <button key={o.key} role="radio" aria-checked={pick === o.key} className={`url-dl-opt ${pick === o.key ? 'active' : ''}`} onClick={() => setPick(o.key)}>
                    {o.audioOnly ? <Music size={15} /> : <span className="url-dl-dot" />}
                    <b>{o.label}</b>
                    <span className="hint">{o.detail}</span>
                    <span className="hint url-dl-size">{fmtSize(o.size)}</span>
                  </button>
                ))}
              </div>
              <button className="cta" onClick={start}>
                <Download size={16} /> Descargar y añadir a Multimedia
              </button>
            </>
          )}
          <p className="hint url-dl-legal">
            Descarga solo lo que tengas derecho a usar (tu contenido, con permiso o con licencia libre). No funciona con
            plataformas de pago ni contenido protegido.
          </p>
          <button className="btn small ghost url-dl-update" disabled={state !== 'idle'} onClick={update} title="Las webs cambian a menudo: si una deja de funcionar, actualiza">
            <RefreshCw size={13} /> {state === 'updating' ? 'Actualizando…' : 'Actualizar yt-dlp'}
          </button>
        </>
      )}
    </Modal>
  );
}

function friendly(m: string) {
  if (/DRM/i.test(m)) return 'Este vídeo está protegido (DRM) y no se puede descargar.';
  if (/Private|login|sign in|cookies/i.test(m)) return 'Este vídeo es privado o pide iniciar sesión.';
  if (/Unsupported URL/i.test(m)) return 'Esa página no tiene un vídeo compatible.';
  if (/HTTP|network|resolve|getaddrinfo/i.test(m)) return 'No hay conexión o la página no responde.';
  return m;
}
