import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Check, ChevronDown, Share2, X } from 'lucide-react';
import Range from '../components/Range';
import { getRootTimeline, useEditor } from '../store/editor';
import { exportDuration } from '../lib/exporter';
import { blockingTasks } from '../lib/busy';
import { cancelExport, dismissExport, enqueueExport, useExports } from '../lib/exportQueue';
import { nearestFps, sourceFps } from '../lib/fps';
import { currentProject } from '../lib/project';
import { shareFile } from '../lib/platform';

/**
 * Phone export (like the phone editors): the top-bar chip opens the settings (resolution, frame rate, bitrate),
 * «Exportar» starts at once with them, and a full-screen page shows the progress: the video's cover with a frame
 * around it that fills up with the real percentage.
 */

const SIDES = [480, 720, 1080, 1440, 2160];
const SIDE_LABEL: Record<number, string> = { 480: '480p', 720: '720p', 1080: '1080p', 1440: '2K', 2160: '4K' };
const FPS = [24, 25, 30, 50, 60];
const MBPS = [5, 8, 10, 12, 16, 20, 30, 50, 80, 100];

interface Choice {
  side: number;
  /** 0 = like the videos */
  fps: number;
  /** 0 = recommended for the size and frame rate */
  mbps: number;
}
const KEY = 'orion.mobileExport';
const load = (): Choice => {
  try {
    return { side: 1080, fps: 0, mbps: 0, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { side: 1080, fps: 0, mbps: 0 };
  }
};
export const useExportChoice = create<Choice>(() => load());
const setChoice = (p: Partial<Choice>) => {
  useExportChoice.setState(p);
  localStorage.setItem(KEY, JSON.stringify(useExportChoice.getState()));
};

const even = (n: number) => Math.round(n / 2) * 2;
/** never above the project's own size (a 720p project can't be exported at 4K) */
/** up to the sharpest footage in the project (a 9:16 canvas of 1080×1920 with 4K clips can export at 4K) */
const maxSide = () => {
  const st = useEditor.getState();
  const s = st.settings;
  // every video of the project (clips inside a clip combinado too)
  const src = st.media.filter((m) => m.kind === 'video' && !m.missing && m.width > 0).map((m) => Math.min(m.width, m.height));
  return Math.max(720, Math.min(s.width, s.height), ...src);
};
const sides = () => SIDES.filter((x) => x <= maxSide());
const pickSide = (want: number) => sides().reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a), 720);
/** what an editor would pick for this size: ~0.2 bits per pixel, rounded to a stop */
const recommended = (w: number, h: number, fps: number) => {
  const v = (w * h * fps * 0.2) / 1e6;
  return MBPS.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), MBPS[0]);
};

function useSourceFps() {
  const [f, setF] = useState<number | null>(null);
  useEffect(() => {
    const s = useEditor.getState();
    const root = getRootTimeline();
    void sourceFps(root.clips, s.media).then((x) => setF(x ? nearestFps(x) : null));
  }, []);
  return f;
}

function resolve(c: Choice, src: number | null) {
  const s = useEditor.getState().settings;
  const side = pickSide(c.side);
  const k = side / Math.min(s.width, s.height);
  const width = even(s.width * k);
  const height = even(s.height * k);
  const fps = c.fps || src || 30;
  const mbps = c.mbps || recommended(width, height, fps);
  return { side, width, height, fps, mbps };
}

/** The top-bar chip: «1080p ▾» */
export function ExportChip({ onOpen }: { onOpen: () => void }) {
  const side = useExportChoice((c) => c.side);
  useEditor((s) => s.settings.width); // follow the project size
  return (
    <button className="m-chip" data-testid="export-settings" onClick={onOpen}>
      {SIDE_LABEL[pickSide(side)]} <ChevronDown size={14} />
    </button>
  );
}

/** The settings sheet opened by the chip. */
export function ExportSettings() {
  const c = useExportChoice();
  const src = useSourceFps();
  const r = resolve(c, src);
  const duration = useEditor(() => {
    const root = getRootTimeline();
    return exportDuration(root.clips, root.tracks);
  });
  const list = sides();
  const mb = Math.round(((r.mbps + 0.128) * duration) / 8);
  const mbpsIdx = MBPS.indexOf(r.mbps);
  return (
    <div className="mx-settings">
      <div className="mx-row">
        <b>Resolución</b>
        <span className="hint">{`${r.width}×${r.height}`}</span>
      </div>
      <Range min={0} max={list.length - 1} step={1} value={list.indexOf(r.side)} onChange={(e) => setChoice({ side: list[+e.target.value] })} />
      <div className="mx-stops">
        {list.map((x) => (
          <span key={x} className={x === r.side ? 'on' : ''}>
            {SIDE_LABEL[x]}
          </span>
        ))}
      </div>

      <div className="mx-row">
        <b>Fotogramas por segundo</b>
        <span className="hint">{src && r.fps === src ? 'como tus vídeos' : r.fps > (src ?? 30) ? 'más fluido' : ''}</span>
      </div>
      <Range min={0} max={FPS.length - 1} step={1} value={Math.max(0, FPS.indexOf(r.fps))} onChange={(e) => setChoice({ fps: FPS[+e.target.value] })} />
      <div className="mx-stops">
        {FPS.map((x) => (
          <span key={x} className={x === r.fps ? 'on' : ''}>
            {x}
          </span>
        ))}
      </div>

      <div className="mx-row">
        <b>Tasa de bits (Mbps)</b>
        <span className="hint">{c.mbps ? `${r.mbps}` : `Recomendada: ${r.mbps}`}</span>
      </div>
      <Range min={0} max={MBPS.length - 1} step={1} value={Math.max(0, mbpsIdx)} onChange={(e) => setChoice({ mbps: MBPS[+e.target.value] })} />
      <div className="mx-stops">
        {MBPS.filter((_, i) => i % 2 === 0 || i === MBPS.length - 1).map((x) => (
          <span key={x} className={x === r.mbps ? 'on' : ''}>
            {x}
          </span>
        ))}
      </div>
      <p className="hint mx-size">{`Tamaño estimado: ${mb} MB`}</p>
    </div>
  );
}

/** «Exportar» on phones: starts straight away with the chosen settings. */
export async function startPhoneExport() {
  const st = useEditor.getState();
  const tTap = performance.now();
  const root = getRootTimeline();
  let src: number | null = null;
  try {
    const f = await sourceFps(root.clips, st.media);
    src = f ? nearestFps(f) : null;
  } catch {
    /* no videos: pictures only */
  }
  const r = resolve(useExportChoice.getState(), src);
  console.info(`[LeoNative] tap → source fps read in ${Math.round(performance.now() - tTap)} ms`);
  const build = () => {
    const s = useEditor.getState();
    return { media: s.media, settings: s.settings, ...getRootTimeline() };
  };
  const name = (currentProject()?.name ?? 'mi-video').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'mi-video';
  enqueueExport(build(), { width: r.width, height: r.height, fps: r.fps, quality: 'high', bitrate: r.mbps * 1e6 }, name, blockingTasks().length ? build : undefined);
}

/* ---- photos (photo editor): same chip, sheet, queue and progress screen as a video (Rafa 25 Dec 2026) ---- */

const PHOTO_SIDES = [1080, 1440, 2160, 0]; // short side; 0 = the photo's own size
interface PhotoChoice {
  side: number;
  format: 'jpeg' | 'png';
}
const PKEY = 'orion.mobilePhotoExport';
export const usePhotoChoice = create<PhotoChoice>(() => {
  try {
    return { side: 0, format: 'jpeg', ...JSON.parse(localStorage.getItem(PKEY) ?? '{}') };
  } catch {
    return { side: 0, format: 'jpeg' };
  }
});
const setPhoto = (p: Partial<PhotoChoice>) => {
  usePhotoChoice.setState(p);
  localStorage.setItem(PKEY, JSON.stringify(usePhotoChoice.getState()));
};
/** sizes smaller than the photo, then «Original» */
const photoSides = () => {
  const s = useEditor.getState().settings;
  return PHOTO_SIDES.filter((x) => x === 0 || x < Math.min(s.width, s.height));
};
const photoSize = (side: number) => {
  const s = useEditor.getState().settings;
  const k = side ? Math.min(1, side / Math.min(s.width, s.height)) : 1;
  return { width: even(s.width * k), height: even(s.height * k) };
};
const photoLabel = (side: number) => (side ? SIDE_LABEL[side] : 'Original');
const photoSide = (want: number) => (photoSides().includes(want) ? want : 0);

export function PhotoExportChip({ onOpen }: { onOpen: () => void }) {
  const side = usePhotoChoice((c) => c.side);
  useEditor((s) => s.settings.width);
  return (
    <button className="m-chip" data-testid="export-settings" onClick={onOpen}>
      {photoLabel(photoSide(side))} <ChevronDown size={14} />
    </button>
  );
}

export function PhotoExportSettings() {
  const c = usePhotoChoice();
  useEditor((s) => s.settings.width);
  const list = photoSides();
  const side = photoSide(c.side);
  const { width, height } = photoSize(side);
  const transparent = useEditor((s) => s.settings.bgStyle === 'transparent');
  // rough size: JPEG ~0.1 bytes / pixel for a photo, PNG ~1.2
  const mb = (width * height * (c.format === 'png' ? 1.2 : 0.1)) / 1048576;
  return (
    <div className="mx-settings">
      <div className="mx-row">
        <b>Tamaño</b>
        <span className="hint">{`${width}×${height}`}</span>
      </div>
      {list.length > 1 && (
        <>
          <Range min={0} max={list.length - 1} step={1} value={list.indexOf(side)} onChange={(e) => setPhoto({ side: list[+e.target.value] })} />
          <div className="mx-stops">
            {list.map((x) => (
              <span key={x} className={x === side ? 'on' : ''}>
                {photoLabel(x)}
              </span>
            ))}
          </div>
        </>
      )}
      <div className="mx-row">
        <b>Formato</b>
        <span className="hint">{c.format === 'png' ? (transparent ? 'con fondo transparente' : 'sin pérdida, más pesado') : 'el de las fotos del móvil'}</span>
      </div>
      <div className="mx-formats">
        <button className={`chip ${c.format === 'jpeg' ? 'active' : ''}`} onClick={() => setPhoto({ format: 'jpeg' })}>
          JPG
        </button>
        <button className={`chip ${c.format === 'png' ? 'active' : ''}`} onClick={() => setPhoto({ format: 'png' })}>
          PNG
        </button>
      </div>
      <p className="hint mx-size">{`Tamaño estimado: ${mb < 1 ? mb.toFixed(1) : Math.round(mb)} MB`}</p>
    </div>
  );
}

/** «Exportar» in the photo editor on phones: the picture at the playhead, with the chosen size and format. */
export function startPhonePhotoExport() {
  const st = useEditor.getState();
  const c = usePhotoChoice.getState();
  const { width, height } = photoSize(photoSide(c.side));
  const build = () => {
    const s = useEditor.getState();
    return { media: s.media, settings: s.settings, ...getRootTimeline() };
  };
  const job = build();
  const time = Math.min(st.time, Math.max(0, exportDuration(job.clips, job.tracks) - 0.001));
  const name = (currentProject()?.name ?? 'foto').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'foto';
  enqueueExport(job, { width, height, fps: 0, quality: 'high' }, name, blockingTasks().length ? build : undefined, { time, format: c.format });
}

/** cover of the project, else the first video's first thumbnail */
function coverPicture() {
  const s = useEditor.getState();
  if (s.settings.coverImage) return s.settings.coverImage;
  const m = s.media.find((x) => x.thumbnails?.length);
  return m?.thumbnails[0] ?? null;
}

/** The frame around the cover, in real pixels with rounded corners: it starts at the top centre and fills
 * clockwise in the accent gradient, with a soft glow at its tip. */
function Frame({ p }: { p: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const i = 2; // half the stroke
  const r = 18;
  const x0 = i;
  const y0 = i;
  const x1 = box.w - i;
  const y1 = box.h - i;
  const ok = x1 - x0 > 2 * r && y1 - y0 > 2 * r;
  const len = ok ? 2 * (x1 - x0 + (y1 - y0)) - 8 * r + 2 * Math.PI * r : 0;
  const cx = (x0 + x1) / 2;
  const d = `M ${cx} ${y0} H ${x1 - r} A ${r} ${r} 0 0 1 ${x1} ${y0 + r} V ${y1 - r} A ${r} ${r} 0 0 1 ${x1 - r} ${y1} H ${x0 + r} A ${r} ${r} 0 0 1 ${x0} ${y1 - r} V ${y0 + r} A ${r} ${r} 0 0 1 ${x0 + r} ${y0} Z`;
  return (
    <svg ref={ref} className="mx-frame">
      <defs>
        <linearGradient id="mx-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--grad-2)" />
        </linearGradient>
      </defs>
      {ok && (
        <>
          <path d={d} className="mx-track" />
          <path d={d} className="mx-fill" stroke="url(#mx-grad)" style={{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len * (1 - p) }} />
        </>
      )}
    </svg>
  );
}

const fmtSecs = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.max(1, Math.round(s))} s`);

/**
 * The percentage shown, moving smoothly between the exporter's reports (the native one reports every 250 ms in steps
 * of ~0.5 %): it runs on at the measured speed, a little ahead of the last report at most, and never goes back.
 * Updates ~30 times a second (not every display frame: redrawing the WebView at 120 Hz slowed Media3 down).
 */
function useSmoothProgress(target: number, running: boolean) {
  const [shown, setShown] = useState(target);
  const st = useRef({ shown: target, target, at: performance.now(), rate: 0 });
  useEffect(() => {
    const s = st.current;
    const now = performance.now();
    if (target < s.target - 0.05) Object.assign(s, { shown: target, rate: 0 }); // a new export
    else if (target > s.target) {
      const r = (target - s.target) / Math.max(0.05, (now - s.at) / 1000);
      s.rate = s.rate ? s.rate * 0.7 + r * 0.3 : r;
    }
    s.target = target;
    s.at = now;
    if (!running) {
      s.shown = target;
      setShown(target);
    }
  }, [target, running]);
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const s = st.current;
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      // where the export probably is now, but no more than 2 % past the last report
      const guess = Math.min(s.target + s.rate * ((now - s.at) / 1000), s.target + 0.02, 0.995);
      const next = Math.max(s.shown, s.shown + (guess - s.shown) * Math.min(1, dt * 6));
      if (Math.abs(next - s.shown) > 1e-5) {
        s.shown = next;
        setShown(next);
      }
    }, 33);
    return () => window.clearInterval(id);
  }, [running]);
  return shown;
}

/** Full-screen export page on phones: the cover inside a frame that fills up with the real percentage. */
export function PhoneExportScreen() {
  const tasks = useExports((s) => s.tasks);
  const t = tasks.find((x) => x.state === 'running' || x.state === 'saving' || x.state === 'queued') ?? [...tasks].reverse().find((x) => x.state === 'done' || x.state === 'error');
  const [pic] = useState(coverPicture);
  const smooth = useSmoothProgress(Math.max(0, Math.min(1, t?.progress ?? 0)), t?.state === 'running');
  if (!t) return null;
  const s = useEditor.getState().settings;
  const ratio = s.width / s.height;
  const done = t.state === 'done';
  const failed = t.state === 'error';
  const p = done ? 1 : smooth;
  const whole = Math.floor(p * 100);
  const tenth = Math.floor(p * 1000) % 10;
  const eta = /quedan ~(.+)$/.exec(t.label)?.[1];
  const phase = t.state === 'queued' ? 'En cola' : t.state === 'saving' ? 'Guardando' : /Mezclando/.test(t.label) ? 'Mezclando el audio' : p > 0 ? 'Renderizando' : 'Preparando';
  const spec = t.photo
    ? `${t.opts.width}×${t.opts.height} · ${t.photo.format === 'png' ? 'PNG' : 'JPG'}`
    : `${Math.min(t.opts.width, t.opts.height)}p · ${t.opts.fps} fps${t.opts.bitrate ? ` · ${Math.round(t.opts.bitrate / 1e6)} Mbps` : ''}`;
  return (
    <div className={`mx-screen ${done ? 'done' : ''}`} role="status" data-testid="phone-export">
      <button className="icon-btn mx-close" title={done || failed ? 'Cerrar' : 'Cancelar'} onClick={() => (done || failed ? dismissExport(t.id) : cancelExport(t.id))}>
        <X size={22} />
      </button>
      <div className="mx-head">
        <h2>{done ? (t.photo ? 'Foto lista' : 'Vídeo listo') : failed ? 'No se pudo exportar' : 'Exportando'}</h2>
        <p>{done ? `${(t.result!.size / 1048576).toFixed(1)} MB · ${t.photo ? `${t.opts.width}×${t.opts.height}` : fmtSecs(t.result!.secs)} · en ${t.result!.where}` : failed ? t.error : spec}</p>
      </div>
      <div className="mx-cover" style={{ aspectRatio: String(ratio), width: `min(66vw, ${(46 * ratio).toFixed(2)}vh)` }}>
        <div className="mx-pic">
          {done && t.photo && t.result?.url ? <img src={t.result.url} alt="" /> : pic ? <img src={pic} alt="" /> : <div className="mx-blank" />}
          {/* the part still to export stays veiled; the finished part shows the picture */}
          <div className="mx-veil" style={{ height: `${(1 - p) * 100}%` }} />
        </div>
        <Frame p={p} />
        {done ? (
          <span className="mx-ok">
            <Check size={34} strokeWidth={2.5} />
          </span>
        ) : (
          !failed && (
            <span className="mx-pct">
              <b>{whole}</b>
              <small>{`,${tenth} %`}</small>
            </span>
          )
        )}
      </div>
      {!done && !failed && (
        <p className="mx-phase">
          <span className="mx-dot" />
          {phase}
          {eta ? <em>{` · quedan ~${eta}`}</em> : null}
        </p>
      )}
      {!done && !failed && <p className="mx-note">No cierres Leo mientras exporta</p>}
      {done && (
        <div className="mx-actions">
          {t.result?.uri && (
            <button className="btn primary mx-share" onClick={() => shareFile(t.result!.uri!, t.name).catch(() => {})}>
              <Share2 size={18} /> Compartir
            </button>
          )}
          <button className="icon-btn mx-done" title="Hecho" onClick={() => dismissExport(t.id)}>
            <Check size={22} />
          </button>
        </div>
      )}
    </div>
  );
}
