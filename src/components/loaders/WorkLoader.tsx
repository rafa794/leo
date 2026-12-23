import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePrefs, setPrefs } from '../../store/prefs';
import { quickCover, type QuickCover } from './quickCover';
import { currentPhoto, dotColors } from './photoDots';
import { pressBack } from '../../lib/backButton';

/** before this, a long job looks like loader 1 (a job done sooner never shows the dots: no flash) */
const QUICK_MS = 3000;
/** after this, the dots dim and Leo comes to play */
const GAME_MS = 8000;
const COLS = 12;

/**
 * Loader 2, «IA o largo» (his choice 23 Dec, after ChatGPT's picture loader): a grid of dots that breathe and, as the
 * work advances, take the colours of the photo itself (each dot its own spot of the picture, so the photo seems to
 * appear). Above, the real step; below, a pill with the real % (none when there is no real number) and Cancelar.
 * The first ~3 s it is loader 1 (`quickCover`); past ~8 s the dots dim and Leo runs at the bottom: a tap makes him
 * jump (its ✕ turns it off for good, Configuración brings it back). The dots breathe with a CSS transform animation
 * (the compositor's, so it stays smooth while the job keeps the page busy).
 *
 * `progress` 0…1 from the job's real source; `label` what is being done now; `onCancel` stops the job (default: back); `onHide`
 * «Seguir editando» (the job goes on in the background); `note` a short line under the percentage; `src` the picture
 * whose colours the dots take (default: the photo being edited).
 */
export default function WorkLoader({ progress, label = 'Trabajando…', onCancel: cancel, onHide, note, src }: { progress?: number; label?: string; onCancel?: () => void; onHide?: () => void; note?: string; src?: string }) {
  // always a way out: without its own Cancelar, it does what the phone's back does (closes the tool)
  const onCancel = cancel ?? (() => void pressBack());
  const [stage, setStage] = useState<'quick' | 'dots'>('quick');
  const [game, setGame] = useState(false);
  const leoOn = usePrefs((s) => s.leoGame);
  const quick = useRef<QuickCover | null>(null);
  const live = useRef({ progress, label, onCancel });
  live.current = { progress, label, onCancel };

  // the first seconds: loader 1, the editor blurred behind (taken over before the first paint)
  useLayoutEffect(() => {
    const q = quickCover(label, { sharpen: false, onClose: () => live.current.onCancel() });
    quick.current = q;
    const a = window.setTimeout(() => {
      quick.current = null;
      q.cancel();
      setStage('dots');
    }, QUICK_MS);
    const b = window.setTimeout(() => setGame(true), GAME_MS);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
      // done within ~3 s: it ends like loader 1 (sharp, «Listo»), the dots never showed
      if (quick.current) void quick.current.done();
      quick.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const p = progress !== undefined && Number.isFinite(progress) ? progress : 0;
    quick.current?.set(p, label);
  }, [progress, label]);

  if (stage === 'quick') return null;
  return <Dots progress={progress} label={label} onCancel={onCancel} onHide={onHide} note={note} src={src} game={game && leoOn} />;
}

function Dots({ progress, label, onCancel, onHide, note, src, game }: { progress?: number; label: string; onCancel?: () => void; onHide?: () => void; note?: string; src?: string; game: boolean }) {
  // the editor blurred behind (CSS `body[data-ai-loading] > #root`); a counter, so two loaders never fight over it
  useLayoutEffect(() => {
    document.body.dataset.aiLoading = String(Number(document.body.dataset.aiLoading ?? 0) + 1);
    return () => {
      const v = Number(document.body.dataset.aiLoading ?? 1) - 1;
      if (v > 0) document.body.dataset.aiLoading = String(v);
      else delete document.body.dataset.aiLoading;
    };
  }, []);
  const photo = useMemo(() => (src ? { src, aspect: 1 } : currentPhoto()), [src]);
  const rows = Math.max(6, Math.min(18, Math.round(COLS / (photo?.aspect || 1))));
  const n = COLS * rows;
  // each dot: when it takes its colour (a random order) and its breathing delay (a wave from the centre)
  const dots = useMemo(() => {
    const cx = (COLS - 1) / 2, cy = (rows - 1) / 2;
    return Array.from({ length: n }, (_, i) => {
      const x = i % COLS, y = Math.floor(i / COLS);
      return { at: Math.random() * 0.92, delay: -(Math.hypot(x - cx, y - cy) * 0.16).toFixed(2) };
    });
  }, [n, rows]);
  const [colors, setColors] = useState<string[] | null>(null);
  useEffect(() => {
    let off = false;
    if (photo) void dotColors(photo.src, COLS, rows).then((c) => !off && setColors(c));
    return () => void (off = true);
  }, [photo, rows]);

  // the % shown: real only, never goes back, eases to the real value; the colours follow it (with no real number,
  // they come slowly with time, never all of them)
  const [shown, setShown] = useState<number | undefined>(progress);
  const [fill, setFill] = useState(0);
  const target = useRef(progress);
  target.current = progress;
  useEffect(() => {
    const t0 = performance.now();
    const id = setInterval(() => {
      const t = target.current;
      const real = t !== undefined && Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : undefined;
      setShown((s) => (real === undefined ? undefined : s === undefined ? real : Math.max(s, s + (real - s) * 0.5)));
      const slow = 0.85 * (1 - Math.exp(-(performance.now() - t0) / 25000));
      setFill((f) => Math.max(f, real ?? 0, slow));
    }, 150);
    return () => clearInterval(id);
  }, []);

  const host = useRef<HTMLDivElement>(null);
  const leo = useRef<{ jump: () => void; destroy: () => void } | null>(null);
  useEffect(() => {
    if (!game || !host.current) return;
    let off = false;
    // its own small module, loaded only when the game shows
    void import('./leoGame').then(({ createLeoGame }) => {
      if (!off && host.current) leo.current = createLeoGame(host.current);
    });
    return () => {
      off = true;
      leo.current?.destroy();
      leo.current = null;
    };
  }, [game]);

  return createPortal(
    <div className={game ? 'wk-loader game' : 'wk-loader'} data-testid="ai-loader" role="status" onPointerDown={(e) => (e.stopPropagation(), game && leo.current?.jump())}>
      <div key={label} className="wk-step">{label}</div>
      <div className="wk-grid" style={{ gridTemplateColumns: `repeat(${COLS}, 1fr)`, aspectRatio: `${COLS} / ${rows}` }}>
        {dots.map((d, i) => {
          const on = fill > d.at;
          const c = colors?.[i];
          return <i key={i} className={on ? 'on' : undefined} style={{ animationDelay: `${d.delay}s`, background: on ? (c ?? `color-mix(in srgb, var(--accent) ${40 + ((i * 37) % 60)}%, var(--text))`) : undefined }} />;
        })}
      </div>
      <div className="wk-pill">{shown !== undefined ? <b translate="no">{Math.floor(shown * 100)} %</b> : <span className="wk-wait">···</span>}</div>
      {note && <p className="wk-note">{note}</p>}
      {game && (
        <div className="wk-game">
          <div ref={host} className="wk-leo" />
          <small>Toca para que Leo salte</small>
          <button
            type="button"
            className="wk-leo-off"
            aria-label="Quitar a Leo"
            title="Quitar a Leo (vuelve en Configuración)"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPrefs({ leoGame: false })}
          >
            <svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
          </button>
        </div>
      )}
      <div className="wk-buttons" onPointerDown={(e) => e.stopPropagation()}>
        {onHide && (
          <button type="button" className="wk-btn" onClick={onHide}>
            Seguir editando
          </button>
        )}
        {onCancel && (
          <button type="button" className="wk-btn" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

// For phone measurements over adb (like the other `__orion*` hooks): loader 2 for `ms` with a steady real %, so its
// own cost (dots, Leo) can be measured with nothing else running. Never called by the app.
(window as unknown as { __orionLoaderTest?: (ms?: number) => Promise<void> }).__orionLoaderTest = async (ms = 16000) => {
  const [{ createRoot }, { createElement }] = await Promise.all([import('react-dom/client'), import('react')]);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const t0 = performance.now();
  await new Promise<void>((done) => {
    const id = window.setInterval(() => {
      const p = (performance.now() - t0) / ms;
      if (p >= 1) return void (clearInterval(id), done());
      root.render(createElement(WorkLoader, { label: 'Prueba del cargador…', progress: p, onCancel: () => (clearInterval(id), done()) }));
    }, 200);
  });
  root.unmount();
  host.remove();
};
