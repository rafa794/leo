import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Check, ChevronDown, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react';
import type { MediaClip } from '../types';
import Range from '../components/Range';
import { CurveIcon } from '../components/VideoTools';
import { useEditor, MIN_CLIP } from '../store/editor';
import { sourceDuration } from '../lib/timeline';
import { clamp } from '../lib/util';
import { FLAT_CURVE, SPEED_CURVES, SPEED_EFFECTS, curvePath, curvePoints, setSpeedCurve } from '../lib/videoTools';
import { warmSmoothNative } from '../lib/nativeAi';
import { canSmooth, cancelSmooth, modeFactor, onSmoothJobs, removeSmooth, smoothableCompound, smoothJob, smoothSlowMotion } from '../lib/smoothSlow';

/**
 * Phone «Velocidad» (like phone editors): Normal (duration, log slider 0.1×–10×, «Cámara lenta fluida» Mayor
 * velocidad / Mejor calidad, pitch), Curva (presets + «Personalizar» point editor) and Efectos de velocidad
 * (a speed change with a look where it happens). The smooth job shows a modal with its own progress bar.
 */
export type SpeedTabId = 'normal' | 'curve' | 'fx';

export default function SpeedSheet({ clip, tab: tab0 = 'normal' }: { clip: MediaClip; tab?: SpeedTabId }) {
  const [tab, setTab] = useState<SpeedTabId>(tab0);
  const canCurve = clip.type === 'video' || !!clip.speedCurve;
  return (
    <div className="spd">
      {canCurve && (
        <div className="spd-tabs" role="tablist">
          {(
            [
              ['normal', 'Normal'],
              ['curve', 'Curva'],
              ['fx', 'Efectos de velocidad'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} role="tab" className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {(tab === 'normal' || !canCurve) && <NormalTab clip={clip} />}
      {tab === 'curve' && canCurve && <CurveTab clip={clip} />}
      {tab === 'fx' && canCurve && <EffectsTab clip={clip} />}
    </div>
  );
}

const fmt = (s: number) => `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
/** the footage the clip covers (before any speed) → how long it lasts now */
function Duration({ clip }: { clip: MediaClip }) {
  const src = clip.speedCurve ? clip.speedCurve.from.duration * clip.speedCurve.from.speed : clip.duration * clip.speed;
  return (
    <div className="spd-dur">
      Duración: <span>{fmt(src)}</span> <i>→</i> <b>{fmt(clip.duration)}</b>
    </div>
  );
}

/* ---------- Normal ---------- */

const TICKS = [0.1, 0.5, 1, 2, 5, 10];
const L0 = Math.log(0.1);
const L1 = Math.log(10);

function NormalTab({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  // Android: the smooth-motion models load while the sheet is open (the GPU's first open takes seconds)
  const portrait = !!media && (media.height ?? 0) > (media.width ?? 0);
  useEffect(() => {
    if (clip.type === 'video' && clip.speed < 1) warmSmoothNative(portrait);
  }, [clip.type, clip.speed < 1, portrait]);
  const hasAudio = clip.type === 'audio' || !!media?.hasAudio || clip.type === 'compound';
  const setSpeed = (speed: number, commit = true) => {
    speed = clamp(Math.round(speed * 100) / 100, 0.1, 10);
    const srcLen = clip.duration * clip.speed; // the same piece of footage
    let duration = srcLen / speed;
    const max = sourceDuration(clip, media);
    if (isFinite(max)) duration = Math.min(duration, (max - clip.trimStart) / speed);
    store.updateClip(clip.id, { speed, duration: Math.max(MIN_CLIP, duration) }, commit);
  };
  return (
    <>
      <Duration clip={clip} />
      <div className="spd-slider">
        <b className="spd-val">{`${clip.speed.toFixed(clip.speed < 1 ? 2 : 1)}×`}</b>
        <Range
          min={L0}
          max={L1}
          step={0.001}
          value={Math.log(clip.speed)}
          onPointerDown={() => store.checkpoint()}
          onChange={(e) => {
            let v = Math.exp(Number(e.target.value));
            const near = TICKS.find((t) => Math.abs(Math.log(v / t)) < 0.06); // sticks to the marked speeds
            if (near) v = near;
            setSpeed(v, false);
          }}
        />
        <div className="spd-ticks">
          {TICKS.map((t) => (
            <button key={t} style={{ left: `${((Math.log(t) - L0) / (L1 - L0)) * 100}%` }} className={Math.abs(clip.speed - t) < 0.001 ? 'on' : ''} onClick={() => setSpeed(t)}>
              {`${t}×`}
            </button>
          ))}
        </div>
      </div>
      {(clip.type === 'video' || smoothableCompound(clip)) && <SmoothPick clip={clip} />}
      {hasAudio && (
        <button className={`spd-check ${clip.changePitch ? 'on' : ''}`} onClick={() => store.updateClip(clip.id, { changePitch: !clip.changePitch })}>
          <span className="spd-box">{clip.changePitch && <Check size={14} strokeWidth={3} />}</span>
          Cambiar tono del audio
        </button>
      )}
    </>
  );
}

/* ---------- Cámara lenta fluida ---------- */

function useSmoothJobs() {
  const [, force] = useState(0);
  useEffect(() => onSmoothJobs(() => force((n) => n + 1)), []);
}

function SmoothPick({ clip }: { clip: MediaClip }) {
  useSmoothJobs();
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState<string | null>(null);
  const job = smoothJob(clip.id);
  const sf = clip.smoothFrom;
  const slow = clip.speed < 0.99;
  const mode = sf ? (sf.fast ? 'fast' : 'best') : 'none';
  const pick = (m: 'none' | 'fast' | 'best') => {
    setOpen(false);
    if (m === 'none') return job ? cancelSmooth(clip.id) : removeSmooth(clip.id);
    if (job) return;
    setHidden(null);
    if (canSmooth(clip, m === 'fast')) void smoothSlowMotion(clip.id, m === 'fast');
  };
  const label = job ? 'Aplicando…' : mode === 'fast' ? 'Fluida · Mayor velocidad' : mode === 'best' ? 'Fluida · Mejor calidad' : 'Cámara lenta fluida';
  const stale = sf && canSmooth(clip); // slowed down further: more frames are needed
  return (
    <div className="spd-smooth">
      <div className="spd-menu-wrap">
        {open && (
          <div className="spd-menu" role="menu">
            {(
              [
                ['none', 'Ninguna', 'Sin fotogramas inventados'],
                ['fast', 'Mayor velocidad', `Hasta ×${modeFactor(clip.speed, true)} fotogramas: tarda menos`],
                ['best', 'Mejor calidad', `×${modeFactor(clip.speed, false)} fotogramas: lo más fluido`],
              ] as const
            ).map(([id, t, h]) => (
              <button key={id} role="menuitem" className={mode === id ? 'on' : ''} onClick={() => pick(id)}>
                <span>
                  {t}
                  <small>{h}</small>
                </span>
                {mode === id && <Check size={16} />}
              </button>
            ))}
          </div>
        )}
        <button className={`spd-pill ${sf || job ? 'on' : ''}`} disabled={!slow && !sf && !job} onClick={() => setOpen((o) => !o)}>
          {label} <span className="badge">IA</span>
          <ChevronDown size={16} className={open ? 'open' : ''} />
        </button>
      </div>
      <p className="spd-hint">
        {!slow && !sf ? 'Baja la velocidad a menos de 1× para usarla.' : stale ? 'Has bajado más la velocidad: vuelve a elegir un modo para inventar más fotogramas.' : 'Inventa fotogramas intermedios para que la cámara lenta no dé saltos.'}
      </p>
      {job && hidden !== clip.id && createPortal(<SmoothBusy clipId={clip.id} onHide={() => setHidden(clip.id)} />, document.body)}
    </div>
  );
}

/** the «Aplicando cámara lenta fluida» window: big percentage, a glowing bar, keep editing or cancel */
function SmoothBusy({ clipId, onHide }: { clipId: string; onHide: () => void }) {
  useSmoothJobs();
  const job = smoothJob(clipId);
  const t0 = useRef(performance.now());
  if (!job) return null;
  const p = Math.max(0, Math.min(1, job.progress));
  const el = (performance.now() - t0.current) / 1000;
  const left = p > 0.08 && el > 4 ? (el / p) * (1 - p) : null;
  return (
    <div className="cap-busy">
      <div className="cap-busy-card spd-busy">
        <div className="spd-busy-pct">
          {Math.round(p * 100)}
          <small>%</small>
        </div>
        <b>Aplicando cámara lenta fluida</b>
        <div className="spd-bar" role="progressbar" aria-valuenow={Math.round(p * 100)} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${Math.max(3, p * 100)}%` }} />
        </div>
        <span>{left == null ? job.label : left > 90 ? `Quedan unos ${Math.round(left / 60)} min` : `Quedan unos ${Math.max(5, Math.round(left / 5) * 5)} s`}</span>
        <div className="spd-busy-btns">
          <button className="btn" onClick={() => cancelSmooth(clipId)}>
            Cancelar
          </button>
          <button className="btn primary" onClick={onHide}>
            Seguir editando
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Curva ---------- */

function CurveTab({ clip }: { clip: MediaClip }) {
  const cur = clip.speedCurve?.id ?? null;
  const [edit, setEdit] = useState(cur === 'custom');
  if (edit) return <CurveEditor clip={clip} onBack={() => setEdit(false)} />;
  return (
    <>
      {clip.speedCurve && <Duration clip={clip} />}
      <div className="spd-tiles">
        <button className={!cur ? 'active' : ''} onClick={() => setSpeedCurve(clip.id, null)}>
          <span className="spd-tile">
            <Ban size={24} />
          </span>
          Ninguna
        </button>
        <button className={cur === 'custom' ? 'active' : ''} onClick={() => setEdit(true)}>
          <span className="spd-tile">
            <SlidersHorizontal size={24} />
          </span>
          Personalizar
        </button>
        {SPEED_CURVES.map((c) => (
          <button key={c.id} className={cur === c.id ? 'active' : ''} data-curve={c.id} onClick={() => setSpeedCurve(clip.id, c.id)}>
            <span className="spd-tile">
              <CurveIcon pts={c.pts} />
            </span>
            {c.label}
          </button>
        ))}
      </div>
      <p className="spd-hint">Rápido y a cámara lenta en el mismo clip. Toca «Personalizar» para mover los puntos a mano.</p>
    </>
  );
}

/** «Personalizar»: drag the points (up = faster, down = slower; log scale 0.1×–10×), tap the line to add one */
function CurveEditor({ clip, onBack }: { clip: MediaClip; onBack: () => void }) {
  const W = 320;
  const H = 150;
  const PAD = 12;
  const [pts, setPts] = useState<[number, number][]>(() => (curvePoints(clip) ?? FLAT_CURVE).map((p) => [...p] as [number, number]));
  const [sel, setSel] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const x = (u: number) => PAD + u * (W - 2 * PAD);
  const y = (v: number) => PAD + (1 - (Math.log10(v) + 1) / 2) * (H - 2 * PAD);
  const at = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    const u = clamp(((e.clientX - r.left) / r.width) * W - PAD, 0, W - 2 * PAD) / (W - 2 * PAD);
    const yy = clamp(((e.clientY - r.top) / r.height) * H - PAD, 0, H - 2 * PAD) / (H - 2 * PAD);
    let v = Math.pow(10, (1 - yy) * 2 - 1);
    if (Math.abs(Math.log(v)) < 0.08) v = 1; // sticks to 1×
    return [u, Math.round(v * 100) / 100] as [number, number];
  };
  const apply = (p = pts) => setSpeedCurve(clip.id, 'custom', p);
  const move = (e: RPointerEvent) => {
    const i = drag.current;
    if (i == null) return;
    const [u, v] = at(e);
    setPts((p) => {
      const n = p.slice();
      const lo = i === 0 ? 0 : i === p.length - 1 ? 1 : p[i - 1][0] + 0.03;
      const hi = i === 0 ? 0 : i === p.length - 1 ? 1 : p[i + 1][0] - 0.03;
      n[i] = [clamp(u, lo, hi), v];
      return n;
    });
  };
  const line = curvePath(pts, x, y, 120); // the eased line the clip really plays, not straight segments
  return (
    <>
      <div className="spd-editor-head">
        <button className="btn small" onClick={onBack}>
          ‹ Plantillas
        </button>
        <span className="spacer" />
        {sel != null && sel > 0 && sel < pts.length - 1 && (
          <button
            className="btn small"
            onClick={() => {
              const n = pts.filter((_, i) => i !== sel);
              setPts(n);
              setSel(null);
              apply(n);
            }}
          >
            <Trash2 size={14} /> Quitar punto
          </button>
        )}
        <button
          className="btn small"
          onClick={() => {
            const n = FLAT_CURVE.map((p) => [...p] as [number, number]);
            setPts(n);
            setSel(null);
            apply(n);
          }}
        >
          <RotateCcw size={14} /> Restablecer
        </button>
      </div>
      <svg
        ref={svg}
        className="spd-graph"
        viewBox={`0 0 ${W} ${H}`}
        onPointerMove={move}
        onPointerUp={() => {
          if (drag.current != null) apply();
          drag.current = null;
        }}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget && !(e.target as Element).classList.contains('spd-hit')) return;
          const [u, v] = at(e); // tap on the graph: a new point there
          if (pts.some((p) => Math.abs(p[0] - u) < 0.05)) return;
          const n = [...pts, [u, v] as [number, number]].sort((a, b) => a[0] - b[0]);
          const i = n.findIndex((p) => p[0] === u);
          setPts(n);
          setSel(i);
          drag.current = i;
          (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
        }}
      >
        <rect className="spd-hit" x={0} y={0} width={W} height={H} fill="transparent" />
        {[10, 1, 0.1].map((v) => (
          <g key={v}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} className={v === 1 ? 'mid' : ''} />
            <text x={W - PAD} y={y(v) + (v === 10 ? 11 : -4)} textAnchor="end">{`${v}×`}</text>
          </g>
        ))}
        <path d={line} />
        {pts.map(([u, v], i) => (
          <circle
            key={i}
            cx={x(u)}
            cy={y(v)}
            r={sel === i ? 9 : 7}
            className={sel === i ? 'on' : ''}
            onPointerDown={(e) => {
              e.stopPropagation();
              drag.current = i;
              setSel(i);
              (svg.current as SVGSVGElement).setPointerCapture(e.pointerId);
            }}
          />
        ))}
      </svg>
      <Duration clip={clip} />
      {sel != null && <p className="spd-hint center">{`Punto: ${pts[sel][1]}×`}</p>}
    </>
  );
}

/* ---------- Efectos de velocidad ---------- */

/**
 * A tiny animated scene per speed effect (a ball crossing a pitch at night, the look happening as it slows down), with
 * the effect's speed curve under it. Pure SVG + CSS (mobile.css «.spd-scene»); still when the phone asks for less motion.
 */
function EffectScene({ look, pts }: { look: (typeof SPEED_EFFECTS)[number]['look']; pts: [number, number][] }) {
  return (
    <span className={`spd-scene ${look}`}>
      <svg viewBox="0 0 70 50" aria-hidden="true">
        <g className="spd-scene-world">
          <rect width="70" height="50" className="spd-scene-sky" />
          <circle cx="56" cy="10" r="3.2" className="spd-scene-lamp" />
          <path d="M-5 50 L18 26 H52 L75 50 Z" className="spd-scene-pitch" />
          <path d="M8 40 H62 M35 26 V50" className="spd-scene-lines" />
          <g className="spd-scene-ball">
            {look === 'blur' && <path d="M-14 -1 H-4 M-18 2 H-5 M-12 5 H-4" className="spd-scene-trail" />}
            <circle r="3.6" className="spd-scene-b" />
          </g>
        </g>
        {look === 'flash' && <rect width="70" height="50" className="spd-scene-flash" />}
      </svg>
      <CurveIcon pts={pts} w={70} h={18} />
    </span>
  );
}

function EffectsTab({ clip }: { clip: MediaClip }) {
  const cur = clip.speedCurve?.id ?? null;
  return (
    <>
      {cur?.startsWith('fx-') && <Duration clip={clip} />}
      <div className="spd-tiles">
        <button className={!cur?.startsWith('fx-') ? 'active' : ''} onClick={() => cur?.startsWith('fx-') && setSpeedCurve(clip.id, null)}>
          <span className="spd-tile">
            <Ban size={24} />
          </span>
          Ninguno
        </button>
        {SPEED_EFFECTS.filter((f) => !f.old || f.id === cur).map((f) => (
          <button key={f.id} className={cur === f.id ? 'active' : ''} data-speedfx={f.id} onClick={() => setSpeedCurve(clip.id, f.id)}>
            <span className="spd-tile fx">
              <EffectScene look={f.look} pts={f.pts} />
            </span>
            {f.label}
          </button>
        ))}
      </div>
      <p className="spd-hint">Un cambio de velocidad con un efecto justo donde frena: destello, estela de movimiento, golpe de zoom o temblor.</p>
    </>
  );
}
