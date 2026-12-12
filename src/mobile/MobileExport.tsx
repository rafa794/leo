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
const maxSide = () => {
  const s = useEditor.getState().settings;
  return Math.max(720, Math.min(s.width, s.height));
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
  const root = getRootTimeline();
  let src: number | null = null;
  try {
    const f = await sourceFps(root.clips, st.media);
    src = f ? nearestFps(f) : null;
  } catch {
    /* no videos: pictures only */
  }
  const r = resolve(useExportChoice.getState(), src);
  const build = () => {
    const s = useEditor.getState();
    return { media: s.media, settings: s.settings, ...getRootTimeline() };
  };
  const name = (currentProject()?.name ?? 'mi-video').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'mi-video';
  enqueueExport(build(), { width: r.width, height: r.height, fps: r.fps, quality: 'high', bitrate: r.mbps * 1e6 }, name, blockingTasks().length ? build : undefined);
}

/** cover of the project, else the first video's first thumbnail */
function coverPicture() {
  const s = useEditor.getState();
  if (s.settings.coverImage) return s.settings.coverImage;
  const m = s.media.find((x) => x.thumbnails?.length);
  return m?.thumbnails[0] ?? null;
}

/** The frame around the cover, drawn in real pixels: it starts at the top centre and fills clockwise. */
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
  const i = 3; // half the stroke
  const w = Math.max(0, box.w - 2 * i);
  const h = Math.max(0, box.h - 2 * i);
  const len = 2 * (w + h);
  const d = `M ${i + w / 2} ${i} H ${i + w} V ${i + h} H ${i} V ${i} Z`;
  return (
    <svg ref={ref} className="mx-frame">
      {len > 0 && (
        <>
          <path d={d} className="mx-track" />
          <path d={d} className="mx-fill" style={{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len * (1 - p) }} />
        </>
      )}
    </svg>
  );
}

/** Full-screen export page on phones: the cover inside a frame that fills up with the real percentage. */
export function PhoneExportScreen() {
  const tasks = useExports((s) => s.tasks);
  const t = tasks.find((x) => x.state === 'running' || x.state === 'saving' || x.state === 'queued') ?? [...tasks].reverse().find((x) => x.state === 'done' || x.state === 'error');
  const [pic] = useState(coverPicture);
  if (!t) return null;
  const s = useEditor.getState().settings;
  const ratio = s.width / s.height;
  const p = t.state === 'done' ? 1 : Math.max(0, Math.min(1, t.progress));
  const pct = (Math.floor(p * 1000) / 10).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const done = t.state === 'done';
  const failed = t.state === 'error';
  const label = `${Math.min(t.opts.width, t.opts.height)}p`;
  return (
    <div className="mx-screen" role="status" data-testid="phone-export">
      <button className="icon-btn mx-close" title={done || failed ? 'Cerrar' : 'Cancelar'} onClick={() => (done || failed ? dismissExport(t.id) : cancelExport(t.id))}>
        <X size={22} />
      </button>
      <h2>{done ? '¡Listo!' : failed ? 'No se pudo exportar' : t.state === 'queued' ? 'En cola…' : `Exportando en ${label}…`}</h2>
      <p className="hint">{done ? `${(t.result!.size / 1048576).toFixed(1)} MB · en ${t.result!.where}` : failed ? t.error : 'No cierres Leo mientras exporta.'}</p>
      <div className="mx-cover" style={{ aspectRatio: String(ratio), width: `min(70vw, ${(50 * ratio).toFixed(2)}vh)` }}>
        {pic ? <img src={pic} alt="" /> : <div className="mx-blank" />}
        <Frame p={p} />
        {done ? <Check className="mx-pct" size={64} /> : !failed && <b className="mx-pct">{`${pct}%`}</b>}
      </div>
      {!done && !failed && <p className="hint mx-label">{t.label}</p>}
      {done && t.result?.uri && (
        <button className="btn primary mx-share" onClick={() => shareFile(t.result!.uri!, t.name).catch(() => {})}>
          <Share2 size={18} /> Compartir
        </button>
      )}
    </div>
  );
}
