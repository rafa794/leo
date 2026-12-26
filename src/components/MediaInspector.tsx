import { ColourButton } from './ColourPicker';
import WorkLoader from './loaders/WorkLoader';
import { prefs } from '../store/prefs';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import DesignEditor from './DesignEditor';
import AvatarPanel from './AvatarPanel';
import MotionPanel from './MotionPanel';
import SmoothSlow from './SmoothSlow';
import CanvasBackground from './CanvasBackground';
import PhotoTools from './PhotoTools';
import {
  Check, Eraser, Sparkles,
  Loader2,
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical,
  ChevronLeft, ChevronRight, Diamond, Download, Combine, FolderInput, Waves, Snowflake, Rewind, FlipHorizontal2, FlipVertical2, Pipette, RotateCcw, RotateCw, Undo2, Ungroup, Upload,
  Crop,
  CloudDownload, Ban, Contrast,
  Thermometer, Palette, Droplet, Droplets, Aperture, Sun, Gem, CloudFog, SunMedium, Moon, CircleDot, Disc, Blend, Focus, Crosshair, Grip, Rainbow, Wand2, Zap, SunDim,
} from 'lucide-react';
import { openPhotoTool } from '../lib/photoEdit';
import { useCompact } from '../store/layout';
import { LayerHead, Tile, TileRow } from '../mobile/Tiles';
import { BeatsPanel, CameraFollowPanel, CurvePanel, SilencePanel, VoiceEnhancePanel, TranscriptPanel, VoicePanel } from './VideoTools';
import { useEditor, MIN_CLIP, MAIN_TRACK, defaultAdjust } from '../store/editor';
import type { AnimName, BlendMode, ClipAnimation, ClipEffect, KeyClip, Lut, Mask, MaskShape, MediaClip, Stabilization } from '../types';
import { cancelReverse, freezeFrame, onReverseJobs, reverseClip, reverseJob } from '../lib/clipTools';
import { openEraser } from './EraseDialog';
import { STAB_DEFAULT, analyzeClip, cancelAnalysis, onStabJobs, stabCovers, stabJob, stabPath } from '../lib/stabilize';
import { onSegmenterChange, segmenterState, segmenterProgress, ensurePeople, ensureSegmenter, segmenterDownloaded, warmPeople, lastPersonCoverage, photoPersonMask, cutout } from '../ai/segmenter';
import { clipHasAudio, sourceDuration } from '../lib/timeline';
import { useFxStatus } from '../ai/voice';
import { isMediaClip, type AudioFx } from '../types';
import { TRANSFORM_KEYS, hasKeyAt, keyTimes, srcTime, timelineTime, valueAt } from '../lib/keyframes';
import { BUILTIN_LUTS, FILTER_GROUPS, GALLERY_LUTS, HSL_BANDS, importCube, importedLuts, onLutsChange } from '../lib/gl';
import { QUICK_ADJUSTS, pictureStats, quickAdjust, type QuickAdjust } from '../lib/autoAdjust';
import { EFFECTS, EFFECT_GROUPS, HIDDEN_EFFECTS, effectDef } from '../lib/effects';
import { matchStats, matchTransfer, sampleClip } from '../lib/colorMatch';
import { dropFrames, loadSharpBase, lookFrames, lookThumb, peekThumb } from '../lib/lookPreview';
import AnimatedThumb from './AnimatedThumb';
import { AI_FX, AI_FX_COLORS, AI_FX_GROUPS, aiFxDef, aiFxThumb, aiFxThumbReady, isFaceFx, aiFxPhotoTile, aiFxPhotoThumbReady, photoTileBase, photoTiles, setPhotoTileCut } from '../lib/aiEffects';
import { faceFxState, lastFaceCount, onFacesChange, warmFaces, facesFor, photoFaces } from '../lib/faceFx';
import { player } from '../lib/player';
import { useTilesCover } from './loaders/useTilesCover';
import { jpegUrl, lastInput, renderTiles } from '../lib/tileMaker';
import { clamp } from '../lib/util';
import { isObjectCut, masksCover, masksLoading, masksOf, onObjectMasks } from '../lib/objectMask';
import { objectError, objectJob, objectModeHere, onObjectJobs, trackObject } from '../lib/objectTrack';
import { buzz, isPickingColor, MAX_CLIP_SCALE, MAX_SCALE_SLIDER, isPickingPoint, onColorPickChange, startColorPick, startPointPick } from './Preview';
import Range from './Range';
import RelightPanel from './RelightPanel';
import { setMaskEdit } from './MaskOverlay';
import TrackPanel from './TrackPanel';
import { canTrack } from '../lib/tracker';

/* =================== small building blocks =================== */

/** ‹ ◆ › — keyframes of one or more properties (CapCut style). */
export function KeyBtns({ clip, paths }: { clip: KeyClip; paths: string[] }) {
  const photo = useEditor((s) => s.settings.mode === 'photo'); // a photo has no time: no keyframes
  const time = useEditor((s) => s.time);
  const store = useEditor.getState();
  const inside = time >= clip.start && time < clip.start + clip.duration;
  const times = keyTimes(clip, paths).map((t) => timelineTime(clip, t));
  const s = srcTime(clip, time);
  const on = inside && paths.every((p) => hasKeyAt(clip, p, s));
  const some = inside && !on && paths.some((p) => hasKeyAt(clip, p, s));
  const prev = [...times].reverse().find((t) => t < time - 1e-3);
  const next = times.find((t) => t > time + 1e-3);
  const go = (t?: number) => t !== undefined && player.seek(t + 1e-4);
  if (photo) return null;
  return (
    <span className="kbtns">
      <button className="kb-nav" disabled={prev === undefined} title="Fotograma clave anterior" onClick={() => go(prev)}>
        <ChevronLeft size={13} />
      </button>
      <button
        className={`kb ${on ? 'on' : some ? 'some' : ''} ${times.length ? 'has' : ''}`}
        disabled={!inside}
        title={!inside ? 'Pon la aguja sobre este clip' : on ? 'Quitar fotograma clave' : 'Añadir fotograma clave aquí'}
        onClick={() => store.toggleKeys(clip.id, paths)}
      >
        <Diamond size={12} fill={on ? 'currentColor' : 'none'} />
      </button>
      <button className="kb-nav" disabled={next === undefined} title="Fotograma clave siguiente" onClick={() => go(next)}>
        <ChevronRight size={13} />
      </button>
    </span>
  );
}

/** Value of a (possibly keyframed) property, re-rendering while the playhead moves only if needed. */
function useValue(clip: KeyClip, path: string) {
  const time = useEditor((s) => (clip.keyframes?.[path]?.length ? s.time : 0));
  return valueAt(clip, path, time);
}

interface PropProps {
  clip: KeyClip;
  path: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  /** shown number = value * scale (e.g. 100 for %) */
  scale?: number;
  unit?: string;
  decimals?: number;
  keys?: boolean;
  /** slider uses a log scale (speed, scale) */
  log?: boolean;
  /** typing in the box may go up to this (value units), past the slider's own end; the slider then stretches to it */
  typeMax?: number;
}

/** Label · slider · number box · ‹◆›. Changes at the playhead become keyframes when the property is animated. */
export function Prop({ clip, path, label, min, max, step, scale = 1, unit = '', decimals = 0, keys = true, log, typeMax }: PropProps) {
  const v = useValue(clip, path);
  const store = useEditor.getState();
  const shown = v * scale;
  // min / max come in the value's own units (volume 0–2, mask −1…1); the slider and the box work in shown units (%)
  const lo = min * scale;
  const top = Math.max(max, typeMax ?? max) * scale;
  // a typed value past the slider's end (e.g. 1500 % on a 1200 % slider) stretches the slider to it, so a small
  // move down goes to 1490 %, never back to 1200 %
  const hi = Math.min(top, Math.max(max * scale, shown));
  const set = (n: number, commit = false) => store.setValues(clip.id, { [path]: clamp(n, lo, top) / scale }, commit);
  const toSlider = (x: number) => (log ? Math.log(Math.max(x, 1e-6)) : x);
  const fromSlider = (x: number) => (log ? Math.exp(x) : x);
  const [text, setText] = useState<string | null>(null);
  // magnet: the slider sticks to 0 (centred / straight / neutral), 100 % size and right angles while it's dragged
  // near them (within 2 % of the slider's length), with a tiny buzz on phones
  const snaps = path === 'transform.rotation' ? [-180, -90, 0, 90, 180] : path === 'transform.scale' ? [100] : lo < 0 && hi > 0 ? [0] : [];
  const stuck = useRef<number | null>(null);
  const dragging = useRef(false); // only a drag sticks: arrow keys must be able to step off 0
  const magnet = (x: number) => {
    if (!dragging.current || !prefs().magnet) return fromSlider(x);
    const span = toSlider(hi) - toSlider(lo);
    const near = snaps.find((p) => p >= lo && p <= hi && Math.abs(toSlider(p) - x) < span * 0.02);
    if (near === undefined) {
      stuck.current = null;
      return fromSlider(x);
    }
    if (stuck.current !== near) buzz();
    stuck.current = near;
    return near;
  };
  return (
    <div className="prop">
      <div className="prop-head">
        <span>{label}</span>
        {keys && <KeyBtns clip={clip} paths={[path]} />}
      </div>
      <div className="prop-body hrow">
        <Range
          snaps={[]}
          tone={path === 'adjust.temp' ? 'temp' : path === 'adjust.tint' ? 'tint' : path === 'adjust.saturation' ? 'saturation' : undefined} min={toSlider(lo)}
          max={toSlider(hi)}
          step={log ? 0.001 : (step ?? 1)}
          value={toSlider(shown)}
          onPointerDown={() => {
            store.checkpoint();
            dragging.current = true;
          }}
          onPointerUp={() => (dragging.current = false)}
          onPointerCancel={() => (dragging.current = false)}
          onKeyDown={() => {
            dragging.current = false;
            store.checkpoint();
          }}
          onChange={(e) => {
            // the ends are exact (a log slider's steps don't fall exactly on 1200 %)
            const x = Number(e.target.value);
            if (log && x >= toSlider(hi) - 0.0015) set(hi);
            else if (log && x <= toSlider(lo) + 0.0015) set(lo);
            else set(magnet(x));
          }}
          onDoubleClick={() => set(path.startsWith('adjust.') ? 0 : shown, true)}
        />
        <span className="num">
          <input
            value={text ?? shown.toFixed(decimals)}
            onFocus={(e) => {
              setText(shown.toFixed(decimals));
              e.target.select();
            }}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              const n = Number(String(text).replace(',', '.'));
              if (text !== null && isFinite(n)) set(n, true);
              setText(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                const d = (step ?? 1) * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
                set(shown + d, true);
                setText(null);
              }
            }}
          />
          {unit && <i>{unit}</i>}
          <span className="num-step">
            {[1, -1].map((dir) => (
              <button
                key={dir}
                type="button"
                tabIndex={-1}
                title={dir > 0 ? 'Subir un paso (⇧ = ×10)' : 'Bajar un paso (⇧ = ×10)'}
                onPointerDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  set(shown + (step ?? 1) * (e.shiftKey ? 10 : 1) * dir, true);
                  setText(null);
                }}
              >
                <svg viewBox="0 0 8 5" width="8" height="5" aria-hidden>
                  <path d={dir > 0 ? 'M0 5 4 0 8 5Z' : 'M0 0 4 5 8 0Z'} fill="currentColor" />
                </svg>
              </button>
            ))}
          </span>
        </span>
      </div>
    </div>
  );
}

/** «Avatar que habla»: its look and voice (only for avatars). */
function AvatarGroup({ clip }: { clip: MediaClip }) {
  const isAvatar = useEditor((s) => !!s.media.find((m) => m.id === clip.mediaId)?.avatar);
  if (!isAvatar) return null;
  return (
    <Group title="Avatar">
      <AvatarPanel key={clip.id} clip={clip} />
    </Group>
  );
}

export function Group({
  title,
  clip,
  paths,
  onReset,
  children,
  right,
  toggle,
  id,
}: {
  title: string;
  clip?: KeyClip;
  paths?: string[];
  onReset?: () => void;
  children: ReactNode;
  right?: ReactNode;
  /** a checkbox before the title (Trazo, Fondo…): off = the group is folded and its effect is off */
  toggle?: { on: boolean; set: (on: boolean) => void };
  id?: string;
}) {
  return (
    <div className={`group ${toggle && !toggle.on ? 'off' : ''}`} data-group={id}>
      <div className="group-head">
        {toggle && <input type="checkbox" className="group-check" checked={toggle.on} onChange={(e) => toggle.set(e.target.checked)} />}
        <b>{title}</b>
        <span className="spacer" />
        {right}
        {onReset && (
          <button className="kb-nav" title="Restablecer" onClick={onReset}>
            <Undo2 size={13} />
          </button>
        )}
        {clip && paths && (!toggle || toggle.on) && <KeyBtns clip={clip} paths={paths} />}
      </div>
      {(!toggle || toggle.on) && children}
    </div>
  );
}

function Toggle({ id, on, title, hint, onClick, badge }: { id?: string; on: boolean; title: string; hint?: string; onClick: () => void; badge?: string }) {
  return (
    <div className={`toggle ${on ? 'on' : ''} mb10`} data-toggle={id} onClick={onClick}>
      <div>
        <div style={{ fontWeight: 600 }}>
          {title} {badge && <span className="badge">{badge}</span>}
        </div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      <div className="switch" />
    </div>
  );
}

function SubTabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="subtabs">
      {tabs.map(([id, label]) => (
        <button key={id} className={value === id ? 'active' : ''} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/* =================== Vídeo =================== */

export const BLENDS: [BlendMode, string][] = [
  ['source-over', 'Normal'],
  ['multiply', 'Multiplicar'],
  ['screen', 'Trama'],
  ['overlay', 'Superponer'],
  ['soft-light', 'Luz suave'],
  ['hard-light', 'Luz fuerte'],
  ['darken', 'Oscurecer'],
  ['lighten', 'Aclarar'],
  ['color-dodge', 'Sobreexponer color'],
  ['color-burn', 'Subexponer color'],
  ['difference', 'Diferencia'],
  ['exclusion', 'Exclusión'],
  ['luminosity', 'Luminosidad'],
];

/** Size of the clip's picture relative to the canvas when scale = 1 (contain fit). */
function baseBox(clip: MediaClip) {
  const st = useEditor.getState();
  const m = st.media.find((x) => x.id === clip.mediaId);
  const W = st.settings.width;
  const H = st.settings.height;
  if (!m?.width || !m?.height) return { w: 1, h: 1, mw: W, mh: H };
  const fit = Math.min(W / m.width, H / m.height);
  return { w: (m.width * fit) / W, h: (m.height * fit) / H, mw: m.width, mh: m.height };
}

function VideoBasic({ clip, multi = false }: { clip: MediaClip; multi?: boolean }) {
  const photoMode = useEditor((s) => s.settings.mode === 'photo');
  const store = useEditor.getState();
  const time = useEditor((s) => s.time);
  const rot = valueAt(clip, 'transform.rotation', time);
  const scale = valueAt(clip, 'transform.scale', time);
  const turn = (d: number) => {
    let r = Math.round(rot / 90) * 90 + d;
    r = ((((r + 180) % 360) + 360) % 360) - 180;
    store.setTransform(clip.id, { rotation: r });
  };
  // align the picture's edge with the frame's edge
  const align = (axis: 'x' | 'y', side: -1 | 0 | 1) => {
    const b = baseBox(clip);
    const rad = (rot * Math.PI) / 180;
    // size of the rotated picture
    const ww = Math.abs(b.w * Math.cos(rad)) * 1 + Math.abs(b.h * Math.sin(rad)) * (useEditor.getState().settings.height / useEditor.getState().settings.width);
    const hh = Math.abs(b.h * Math.cos(rad)) + Math.abs(b.w * Math.sin(rad)) * (useEditor.getState().settings.width / useEditor.getState().settings.height);
    const half = ((axis === 'x' ? ww : hh) * scale) / 2;
    store.setTransform(clip.id, { [axis]: side === 0 ? 0 : side * (0.5 - half) });
  };
  const cover = () => {
    const b = baseBox(clip);
    store.setTransform(clip.id, { scale: Math.max(1 / b.w, 1 / b.h), x: 0, y: 0 });
  };

  return (
    <>
      <Group
        title="Transformación"
        clip={clip}
        paths={TRANSFORM_KEYS}
        onReset={() => {
          store.checkpoint();
          store.editMedia(clip.id, (c) => ({ ...c, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, flipX: false, flipY: false, keyframes: stripKeys(c, TRANSFORM_KEYS) }), false);
        }}
      >
        <Prop clip={clip} path="transform.scale" label="Escala" min={0.05} max={MAX_SCALE_SLIDER} typeMax={MAX_CLIP_SCALE} scale={100} unit="%" log />
        <Prop clip={clip} path="transform.x" label="Posición X" min={-2} max={2} step={0.5} scale={100} decimals={1} />
        <Prop clip={clip} path="transform.y" label="Posición Y" min={-2} max={2} step={0.5} scale={100} decimals={1} />
        <Prop clip={clip} path="transform.rotation" label="Girar" min={-180} max={180} unit="°" decimals={1} />
        <div className="btn-row">
          <button className="icon-btn" title="Girar 90° a la izquierda" onClick={() => turn(-90)}>
            <RotateCcw size={16} />
          </button>
          <button className="icon-btn" title="Girar 90° a la derecha" onClick={() => turn(90)}>
            <RotateCw size={16} />
          </button>
          <button className={`icon-btn ${clip.flipX ? 'active' : ''}`} title="Voltear en horizontal (espejo)" onClick={() => store.updateClip(clip.id, { flipX: !clip.flipX })}>
            <FlipHorizontal2 size={16} />
          </button>
          <button className={`icon-btn ${clip.flipY ? 'active' : ''}`} title="Voltear en vertical" onClick={() => store.updateClip(clip.id, { flipY: !clip.flipY })}>
            <FlipVertical2 size={16} />
          </button>
          <span className="spacer" />
          {clip.type !== 'compound' && (
            <button className="btn small" title="Rellenar toda la pantalla (horizontal → vertical)" onClick={cover}>
              Rellenar
            </button>
          )}
        </div>
        <div className="btn-row align">
          <button className="icon-btn" title="Alinear a la izquierda" onClick={() => align('x', -1)}>
            <AlignStartVertical size={16} />
          </button>
          <button className="icon-btn" title="Centrar en horizontal" onClick={() => align('x', 0)}>
            <AlignCenterVertical size={16} />
          </button>
          <button className="icon-btn" title="Alinear a la derecha" onClick={() => align('x', 1)}>
            <AlignEndVertical size={16} />
          </button>
          <button className="icon-btn" title="Alinear arriba" onClick={() => align('y', -1)}>
            <AlignStartHorizontal size={16} />
          </button>
          <button className="icon-btn" title="Centrar en vertical" onClick={() => align('y', 0)}>
            <AlignCenterHorizontal size={16} />
          </button>
          <button className="icon-btn" title="Alinear abajo" onClick={() => align('y', 1)}>
            <AlignEndHorizontal size={16} />
          </button>
        </div>
        <p className="hint" style={{ margin: '4px 0 0' }}>
          {photoMode
            ? 'En el visor: arrastra para mover, esquinas para el tamaño y el círculo de arriba para girar.'
            : 'En el visor: arrastra para mover, esquinas para el tamaño y el círculo de arriba para girar. Dale a ▶ y arrastra para grabar el movimiento (seguir a un jugador).'}
        </p>
      </Group>

      {photoMode ? (
        <Group title="Recortar" id="photo-crop">
          <button
            className="btn small block"
            data-testid="open-crop"
            onClick={() => {
              useEditor.getState().select([clip.id]);
              openPhotoTool('crop', 'edit');
            }}
          >
            <Crop size={13} /> Recortar en el visor
          </button>
        </Group>
      ) : (
        <CropGroup clip={clip} />
      )}
      {clip.trackId === MAIN_TRACK && !multi && (
        <Group title="Fondo del lienzo" id="canvas-bg">
          <CanvasBackground />
        </Group>
      )}
      {clip.type === 'video' && !multi && <ClipToolsGroup clip={clip} />}
      {clip.type === 'image' && !multi && <DesignEditor clip={clip} />}
      {clip.type === 'image' && !multi && <AvatarGroup clip={clip} />}
      {clip.type === 'image' && !multi && (
        <Group title="Herramientas">
          <div className="btn-row">
            <button className="btn small" data-tool="erase" title="Pinta lo que quieres quitar y la IA lo borra (beta)" onClick={() => openEraser(clip.id)}>
              <Eraser size={13} /> Borrar objetos <span className="beta">beta</span>
            </button>
          </div>
        </Group>
      )}
      {clip.type === 'video' && <StabilizeGroup clip={clip} />}
      {clip.type === 'video' && !multi && (
        <Group title="Seguimiento de cámara">
          <CameraFollowPanel key={clip.id} clip={clip} />
        </Group>
      )}
      {clip.type === 'video' && !multi && (
        <Group title="Iluminación" id="relight">
          <RelightPanel clip={clip} />
        </Group>
      )}

      <Group title="Mezcla" clip={clip} paths={['opacity']} onReset={() => store.updateClip(clip.id, { opacity: 1, blend: undefined, keyframes: stripKeys(clip, ['opacity']) })}>
        <Prop clip={clip} path="opacity" label="Opacidad" min={0} max={1} scale={100} unit="%" keys={false} />
        <div className="prop">
          <div className="prop-head">
            <span>Modo</span>
          </div>
          <select className="input wfull" value={clip.blend ?? 'source-over'} onChange={(e) => store.updateClip(clip.id, { blend: e.target.value as BlendMode })}>
            {BLENDS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </Group>
    </>
  );
}

/** Recortar (crop): keep part of the picture. */
function CropGroup({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const cr = clip.crop ?? { l: 0, t: 0, r: 0, b: 0 };
  const set = (patch: Partial<typeof cr>, commit = false) => {
    const next = { ...cr, ...patch };
    // never cut more than 90% in total on one axis
    next.l = clamp(next.l, 0, 0.9 - next.r);
    next.r = clamp(next.r, 0, 0.9 - next.l);
    next.t = clamp(next.t, 0, 0.9 - next.b);
    next.b = clamp(next.b, 0, 0.9 - next.t);
    const none = !next.l && !next.r && !next.t && !next.b;
    store.updateClip(clip.id, { crop: none ? undefined : next }, commit);
  };
  // centered crop to an aspect ratio
  const ratio = (rw: number, rh: number) => {
    const A = media?.width && media?.height ? media.width / media.height : 16 / 9;
    const R = rw / rh;
    if (R < A) {
      const cut = (1 - R / A) / 2;
      set({ l: cut, r: cut, t: 0, b: 0 }, true);
    } else {
      const cut = (1 - A / R) / 2;
      set({ l: 0, r: 0, t: cut, b: cut }, true);
    }
  };
  const side = (key: 'l' | 'r' | 't' | 'b', label: string) => (
    <div className="prop">
      <div className="prop-head">
        <span>{label}</span>
        <b>{Math.round(cr[key] * 100)}%</b>
      </div>
      <Range min={0} max={90} value={Math.round(cr[key] * 100)} onPointerDown={() => store.checkpoint()} onChange={(e) => set({ [key]: Number(e.target.value) / 100 })} />
    </div>
  );
  return (
    <Group title="Recortar" onReset={clip.crop ? () => store.updateClip(clip.id, { crop: undefined }) : undefined}>
      <div className="chips mb10">
        {(
          [
            ['16:9', 16, 9],
            ['9:16', 9, 16],
            ['1:1', 1, 1],
            ['4:5', 4, 5],
            ['4:3', 4, 3],
          ] as const
        ).map(([label, a, b]) => (
          <button key={label} className="chip" onClick={() => ratio(a, b)} title={`Recortar al centro en ${label}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="row">
        {side('l', 'Izquierda')}
        {side('r', 'Derecha')}
      </div>
      <div className="row">
        {side('t', 'Arriba')}
        {side('b', 'Abajo')}
      </div>
    </Group>
  );
}

/** Congelar fotograma / Revertir. */
function ClipToolsGroup({ clip }: { clip: MediaClip }) {
  const [, force] = useState(0);
  useEffect(() => onReverseJobs(() => force((n) => n + 1)), []);
  const job = reverseJob(clip.id);
  const inside = useEditor((s) => s.time >= clip.start && s.time < clip.start + clip.duration);
  return (
    <Group title="Herramientas">
      <div className="btn-row" style={{ marginBottom: job ? 8 : 0 }}>
        <button className="btn small" disabled={!inside} title={inside ? 'Congela la imagen de la aguja 3 segundos' : 'Pon la aguja sobre este clip'} onClick={() => void freezeFrame(3)}>
          <Snowflake size={13} /> Congelar fotograma
        </button>
        <button
          className={`btn small ${clip.reversedFrom ? 'primary' : ''}`}
          disabled={!!job}
          title={clip.reversedFrom ? 'Volver a reproducirlo hacia delante' : 'Reproducir el clip hacia atrás'}
          onClick={() => void reverseClip(clip.id)}
        >
          <Rewind size={13} /> {clip.reversedFrom ? 'Revertido · deshacer' : 'Revertir'}
        </button>
        <button className="btn small" data-tool="erase" title="Pinta lo que quieres quitar y la IA lo borra (beta)" onClick={() => openEraser(clip.id)}>
          <Eraser size={13} /> Borrar objetos <span className="beta">beta</span>
        </button>
      </div>
      {job && (
        <>
          <div className="prop-head">
            <span>{job.label}</span>
            <button className="btn small" onClick={() => cancelReverse(clip.id)}>
              Cancelar
            </button>
          </div>
          <p className="hint">{Math.round(job.progress * 100)} %</p>
        </>
      )}
    </Group>
  );
}

/** Estabilización: analyze the camera shake once, then smooth / lock the camera. */
function StabilizeGroup({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [, force] = useState(0);
  useEffect(() => onStabJobs(() => force((n) => n + 1)), []);
  const job = stabJob(clip.id);
  const st = clip.stab;
  const path = st?.data ? stabPath(st) : null;
  const set = (patch: Partial<Stabilization>, commit = true) => store.updateClip(clip.id, { stab: { ...(st ?? STAB_DEFAULT), ...patch } }, commit);
  const start = () => {
    if (!st) set({ ...STAB_DEFAULT });
    void analyzeClip(clip.id);
  };
  const MODES: [string, string, Partial<Stabilization>][] = [
    ['Suave', 'Quita el temblor y sigue los movimientos de la cámara', { mode: 'smooth', strength: 35 }],
    ['Fuerte', 'Movimientos de cámara muy suaves', { mode: 'smooth', strength: 80 }],
    ['Cámara fija', 'Como si estuviera en un trípode (ideal para la cámara fija del campo)', { mode: 'tripod' }],
  ];
  const active = (m: Partial<Stabilization>) => st?.mode === m.mode && (m.mode === 'tripod' || Math.abs((st?.strength ?? 0) - (m.strength ?? 0)) < 1);

  return (
    <Group
      title="Estabilización"
      right={
        st?.data && !job ? (
          <label className="check" title="Desactívalo un momento para comparar">
            <input type="checkbox" checked={st.on} onChange={() => set({ on: !st.on })} /> Activada
          </label>
        ) : undefined
      }
    >
      {job && !job.error ? (
        <>
          <div className="prop-head">
            <span>Analizando el movimiento de la cámara…</span>
            <b>{Math.round(job.progress * 100)}%</b>
          </div>
          <div className="btn-row">
            <button className="btn small" onClick={() => cancelAnalysis(clip.id)}>
              Cancelar
            </button>
            <span className="hint">Solo se hace una vez por clip. Puedes seguir editando mientras tanto.</span>
          </div>
        </>
      ) : !st?.data ? (
        <>
          {job?.error && <p className="hint text-danger mt0">{job.error}</p>}
          <button className="btn small primary" onClick={start}>
            <Waves size={14} /> {job?.error ? 'Reintentar' : 'Estabilizar'}
          </button>
          <p className="hint mb0">
            Quita el temblor de la cámara (viento, manos, golpes en el soporte). Sigue los puntos del fondo y no se deja engañar por los jugadores ni el balón.
          </p>
        </>
      ) : (
        <>
          <div className="chips mb10">
            {MODES.map(([label, hint, m]) => (
              <button key={label} title={hint} className={`chip ${active(m) ? 'active' : ''}`} onClick={() => set({ ...m, on: true })}>
                {label}
              </button>
            ))}
          </div>
          {st.mode === 'smooth' && (
            <div className="prop">
              <div className="prop-head">
                <span>Suavidad</span>
                <b>{st.strength}</b>
              </div>
              <Range min={0} max={100} value={st.strength} onPointerDown={() => store.checkpoint()} onChange={(e) => set({ strength: Number(e.target.value) }, false)} />
            </div>
          )}
          <div className="prop">
            <div className="prop-head">
              <span title="Zoom para que no se vean los bordes al corregir. Más recorte = puede corregir temblores más grandes">Recorte (zoom)</span>
              <b>{st.crop}%</b>
            </div>
            <Range min={0} max={30} value={st.crop} onPointerDown={() => store.checkpoint()} onChange={(e) => set({ crop: Number(e.target.value) }, false)} />
          </div>
          {path && (
            <p className="hint" style={{ margin: '0 0 8px' }}>
              Elimina ~{Math.round(path.removed * 100)}% del temblor medido.{path.removed < 0.5 && st.crop < 15 ? ' Sube el recorte para corregir más.' : ''}
            </p>
          )}
          {!stabCovers(clip) && (
            <p className="hint" style={{ color: '#fbbf24', margin: '0 0 8px' }}>
              Has alargado el clip más allá de lo analizado: vuelve a analizarlo.
            </p>
          )}
          <div className="btn-row mb0">
            <button className="btn small" onClick={() => void analyzeClip(clip.id)} title="Volver a medir el movimiento (por ejemplo, tras alargar el clip)">
              Volver a analizar
            </button>
            <button className="btn small" onClick={() => store.updateClip(clip.id, { stab: undefined })}>
              Quitar
            </button>
          </div>
        </>
      )}
    </Group>
  );
}

export function stripKeys(c: MediaClip, paths: string[]) {
  if (!c.keyframes) return undefined;
  const kf = { ...c.keyframes };
  paths.forEach((p) => delete kf[p]);
  return Object.keys(kf).length ? kf : undefined;
}
const prefixed = (c: MediaClip, prefix: string) => Object.keys(c.keyframes ?? {}).filter((p) => p.startsWith(prefix));

/** «Quitar fondo» on a video: keep the person, or an animal / object tapped in the viewer (lib/objectTrack.ts). */
function CutTarget({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [, force] = useState(0);
  const [web, setWeb] = useState(false);
  useEffect(() => {
    const again = () => force((n) => n + 1);
    const off = [onObjectJobs(again), onObjectMasks(again), onColorPickChange(again)];
    return () => off.forEach((f) => f());
  }, []);
  useEffect(() => () => startPointPick(null), [clip.id]);
  const o = clip.cutObject;
  const object = isObjectCut(clip);
  const mine = !!o?.key && o.media === clip.mediaId;
  const job = objectJob(o?.key);
  const error = objectError(o?.key);
  const masks = object && mine ? masksOf(clip) : null;
  const picking = isPickingPoint();
  const pick = () => {
    const s = useEditor.getState();
    // the clip has to be on screen
    if (s.time < clip.start || s.time >= clip.start + clip.duration) s.setTime(clip.start + Math.min(0.05, clip.duration / 2));
    startPointPick(clip.id, (x, y) => {
      const st = useEditor.getState();
      const c = st.clips.find((q) => q.id === clip.id);
      if (c && isMediaClip(c)) void trackObject(c.id, x, y, srcTime(c, st.time));
    });
  };
  const toObject = () => {
    if (!objectModeHere) return setWeb(true);
    if (object) return mine ? undefined : pick();
    store.updateClip(clip.id, { cutObject: mine ? { ...o!, off: undefined } : { key: '', media: clip.mediaId, x: 0, y: 0, t: 0, rev: 0 } });
    if (!mine) pick();
  };
  const toPerson = () => {
    startPointPick(null);
    setWeb(false);
    if (object) store.updateClip(clip.id, { cutObject: { ...o!, off: true } });
    ensureSegmenter().catch(() => {});
  };
  return (
    <div className="mb10" data-testid="cut-target">
      <div className="seg">
        <button className={object ? '' : 'on'} onClick={toPerson}>
          Persona
        </button>
        <button className={object ? 'on' : ''} onClick={toObject}>
          Animal u objeto
        </button>
      </div>
      {web && <p className="hint mb0">Este modo está en las versiones de Leo para ordenador y Android: en la web sería muy lento.</p>}
      {object && (
        <>
          {picking ? (
            <p className="hint">Toca el animal u objeto en la imagen.</p>
          ) : job ? (
            <p className="hint">{job.progress > 0 && masks?.rev ? 'Ya puedes usarlo: el recorte se está afinando.' : 'Leo lo está siguiendo por todo el clip, solo una vez. Puedes seguir editando.'}</p>
          ) : error ? (
            <p className="hint text-danger">{error}</p>
          ) : masks ? (
            masksCover(clip, masks) ? (
              <p className="hint">Listo: solo queda lo que has tocado, en el visor y al exportar.</p>
            ) : (
              <p className="hint text-danger">Has alargado el clip: vuelve a tocar el objeto para seguirlo entero.</p>
            )
          ) : !mine || !masksLoading(clip) ? (
            <p className="hint">Elige en la imagen qué quieres dejar.</p>
          ) : null}
          {(masks || job) && !picking && (
            <div className="seg mb10">
              {[false, true].map((part) => (
                <button key={String(part)} className={!!o!.part === part ? 'on' : ''} onClick={() => !!o!.part !== part && void trackObject(clip.id, o!.x, o!.y, o!.t, part)}>
                  {part ? 'Solo esa parte' : 'Entero'}
                </button>
              ))}
            </div>
          )}
          <button className={`btn small ${picking || masks || job ? '' : 'primary'}`} onClick={() => (picking ? startPointPick(null) : pick())}>
            {picking ? 'Cancelar' : masks || job ? 'Tocar otro' : 'Tocar en la imagen'}
          </button>
        </>
      )}
    </div>
  );
}

export function VideoBackground({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const video = clip.type === 'video';
  const object = isObjectCut(clip);
  const [segState, setSegState] = useState(segmenterState());
  const [segPct, setSegPct] = useState(segmenterProgress());
  useEffect(
    () =>
      onSegmenterChange(() => {
        setSegState(segmenterState());
        setSegPct(segmenterProgress());
      }),
    [],
  );
  // turned on in an earlier session: load the model now so the progress shows here
  useEffect(() => {
    if (clip.removeBg && !object && segmenterState() === 'idle') ensurePeople(clip.type !== 'video').catch(() => {});
  }, [clip.removeBg, object]);
  const [picking, setPicking] = useState(isPickingColor());
  useEffect(() => onColorPickChange(() => setPicking(isPickingColor())), []);
  useEffect(() => () => startColorPick(null), []);
  const ch = clip.chroma ?? { on: false, color: '#00b140', intensity: 30, shadow: 20 };
  const setCh = (patch: Partial<typeof ch>) => store.updateClip(clip.id, { chroma: { ...ch, ...patch } });
  const chromaPaths = ['chroma.intensity', 'chroma.shadow'];
  return (
    <>
      <Toggle
        on={clip.removeBg}
        title="Quitar fondo automático"
        badge="IA"
        hint={video ? 'Deja solo a la persona, o el animal u objeto que toques (gratis, en tu equipo)' : 'Detecta a las personas y elimina lo que hay detrás (gratis, en tu equipo)'}
        onClick={() => {
          if (!clip.removeBg && (!clip.cutObject || clip.cutObject.off)) ensurePeople(clip.type !== 'video').catch(() => {});
          store.updateClip(clip.id, { removeBg: !clip.removeBg });
        }}
      />
      {clip.removeBg && video && <CutTarget clip={clip} />}
      {clip.removeBg && !object && segState === 'loading' && (
        <div className="seg-loading" data-testid="bg-loading">
          {/* loader 2 (his choice 23 Dec); Cancelar = the switch off again */}
          <WorkLoader label={segPct > 0 && segPct < 1 ? 'Preparando la IA que encuentra a la persona…' : 'Buscando a la persona…'} progress={segPct > 0 && segPct < 1 ? segPct : undefined} onCancel={() => store.updateClip(clip.id, { removeBg: false })} />
        </div>
      )}
      {clip.removeBg && !object && segState === 'ready' && <p className="hint">Listo: el fondo se quita en el visor y al exportar.</p>}
      {clip.removeBg && !object && segState === 'error' && (
        <p className="hint text-danger">
          No se pudo cargar el modelo (¿sin conexión?).{' '}
          <button className="btn small" onClick={() => ensurePeople(clip.type !== 'video').catch(() => {})}>
            Reintentar
          </button>
        </p>
      )}

      <Group
        title="Chroma key"
        clip={ch.on ? clip : undefined}
        paths={chromaPaths}
        right={
          <label className="check">
            <input type="checkbox" checked={ch.on} onChange={() => setCh({ on: !ch.on })} /> Activar
          </label>
        }
      >
        <p className="hint mt0">
          Quita un color de fondo (pantalla verde o azul) para poner otra cosa debajo.
        </p>
        <div className="btn-row">
          <ColourButton className="te-swatch" style={{ background: ch.color, flex: 'none' }} value={ch.color} onChange={(c) => setCh({ color: c, on: true })} />
          <button
            className={`btn small ${picking ? 'primary' : ''}`}
            onClick={() => startColorPick(picking ? null : (hex) => store.updateClip(clip.id, { chroma: { ...(useEditorClip(clip.id)?.chroma ?? ch), color: hex, on: true } }))}
          >
            <Pipette size={13} /> {picking ? 'Haz clic en el visor…' : 'Elegir color del visor'}
          </button>
        </div>
        {ch.on && (
          <>
            <Prop clip={clip} path="chroma.intensity" label="Intensidad" min={0} max={100} keys={false} />
            <Prop clip={clip} path="chroma.shadow" label="Suavizar bordes" min={0} max={100} keys={false} />
          </>
        )}
      </Group>
    </>
  );
}

const useEditorClip = (id: string) => useEditor.getState().clips.find((c) => c.id === id) as MediaClip | undefined;

const MASKS: [MaskShape | 'none', string, string][] = [
  ['none', 'Ninguna', '∅'],
  ['linear', 'Dividir', '◧'],
  ['mirror', 'Franja', '▤'],
  ['circle', 'Círculo', '●'],
  ['rect', 'Rectángulo', '■'],
  ['star', 'Estrella', '★'],
  ['heart', 'Corazón', '♥'],
];
const MASK_PATHS = ['mask.x', 'mask.y', 'mask.w', 'mask.h', 'mask.rotation', 'mask.feather', 'mask.round'];

export function VideoMask({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const compact = useCompact();
  const m = clip.mask;
  // while this panel is open, the viewer edits the mask (drag, resize, turn) instead of the clip
  useEffect(() => {
    setMaskEdit(clip.id);
    return () => setMaskEdit(null);
  }, [clip.id]);
  const choose = (shape: MaskShape | 'none') => {
    if (shape === 'none') {
      store.updateClip(clip.id, { mask: undefined, keyframes: stripKeys(clip, MASK_PATHS) });
      return;
    }
    const b = baseBox(clip);
    const ar = b.mw / b.mh; // picture aspect: make round shapes round
    const h = shape === 'mirror' ? 0.4 : 0.6;
    const w = shape === 'linear' || shape === 'mirror' ? 1 : Math.min(1, h / ar);
    const next: Mask = { shape, x: m?.x ?? 0, y: m?.y ?? 0, w, h, rotation: m?.rotation ?? 0, feather: m?.feather ?? 5, round: m?.round ?? 20, invert: m?.invert ?? false };
    store.updateClip(clip.id, { mask: next });
  };
  if (compact)
    // phones (minimal, like phone editors): one row of shapes; move / size / turn it on the picture; feather + invert here
    return (
      <div className="m-mask">
        <div className="m-mask-shapes">
          {MASKS.map(([id, label, glyph]) => (
            <button key={id} className={(m?.shape ?? 'none') === id ? 'active' : ''} title={label} data-mask={id} onClick={() => choose(id)}>
              {id === 'none' ? <Ban size={24} /> : <span>{glyph}</span>}
            </button>
          ))}
        </div>
        {m && (
          <div className="m-mask-opts hrow">
            <button className={`icon-btn ${m.invert ? 'active' : ''}`} title="Invertir" onClick={() => store.updateClip(clip.id, { mask: { ...m, invert: !m.invert } })}>
              <Contrast size={20} />
            </button>
            <div className="m-mask-sliders">
              <Prop clip={clip} path="mask.feather" label="Difuminar borde" min={0} max={100} keys={false} />
              {m.shape === 'rect' && <Prop clip={clip} path="mask.round" label="Esquinas redondeadas" min={0} max={100} keys={false} />}
            </div>
          </div>
        )}
      </div>
    );
  return (
    <>
      <div className="shape-grid">
        {MASKS.map(([id, label, glyph]) => (
          <button key={id} className={`shape ${(m?.shape ?? 'none') === id ? 'active' : ''}`} onClick={() => choose(id)}>
            <span>{glyph}</span>
            {label}
          </button>
        ))}
      </div>
      {m && (
        <Group
          title="Máscara"
          clip={clip}
          paths={MASK_PATHS}
          right={
            <label className="check">
              <input type="checkbox" checked={m.invert} onChange={() => store.updateClip(clip.id, { mask: { ...m, invert: !m.invert } })} /> Invertir
            </label>
          }
        >
          <Prop clip={clip} path="mask.x" label="Posición X" min={-1} max={1} scale={100} keys={false} />
          <Prop clip={clip} path="mask.y" label="Posición Y" min={-1} max={1} scale={100} keys={false} />
          {m.shape !== 'linear' && m.shape !== 'mirror' && <Prop clip={clip} path="mask.w" label="Ancho" min={0.01} max={2} scale={100} unit="%" keys={false} />}
          {m.shape !== 'linear' && <Prop clip={clip} path="mask.h" label={m.shape === 'mirror' ? 'Grosor' : 'Alto'} min={0.01} max={2} scale={100} unit="%" keys={false} />}
          <Prop clip={clip} path="mask.rotation" label="Girar" min={-180} max={180} unit="°" keys={false} />
          <Prop clip={clip} path="mask.feather" label="Difuminar borde" min={0} max={100} keys={false} />
          {m.shape === 'rect' && <Prop clip={clip} path="mask.round" label="Esquinas redondeadas" min={0} max={100} keys={false} />}
          <p className="hint m0">
            Truco: un círculo con borde difuminado sobre el jugador y ◆ para que le siga.
          </p>
        </Group>
      )}
    </>
  );
}

/* =================== Audio =================== */

const FX_OPTIONS: [AudioFx, string, string][] = [
  ['none', 'Original', 'Audio tal cual'],
  ['isolate', 'Aislar voz', 'Quita el ruido de fondo y deja la voz'],
  ['remove-voice', 'Quitar voz', 'Quita la voz y deja el ambiente (beta)'],
];

/** Real progress of "Aislar voz" / "Quitar voz" (the AI goes through the audio once, then it's instant). */
function VoiceFxStatus({ status, hasAudio, hint }: { status: ReturnType<typeof useFxStatus>; hasAudio: boolean; hint: string }) {
  if (!hasAudio) return <p className="hint">Este clip no tiene audio.</p>;
  if (status?.status === 'ready')
    return (
      <p className="hint fx-done">
        <Check size={13} /> Listo. {hint}
      </p>
    );
  if (status?.status === 'error') return <p className="hint text-danger">No se pudo procesar el audio (máximo 30 min por clip).</p>;
  const pct = status ? Math.round(status.progress * 100) : null;
  return (
    <div className="fx-progress-box" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
      <div className="fx-progress-head">
        <Loader2 size={13} className="spin" />
        <span>{pct === null ? 'Preparando…' : 'Procesando el audio con IA…'}</span>
        <span className="spacer" />
        {pct !== null && <b className="pct">{pct} %</b>}
      </div>
      <div className={`progress ${pct === null ? 'indeterminate' : ''}`}>
        <div style={{ width: `${pct ?? 30}%` }} />
      </div>
      <p className="hint m0">
        Mientras tanto suena el audio original.
      </p>
    </div>
  );
}

function AudioTab({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const compact = useCompact(); // phones open these tools from their own buttons
  const fx = clip.audioFx ?? 'none';
  const hasAudio = useEditor((s) => !!s.media.find((m) => m.id === clip.mediaId)?.hasAudio);
  const vfx = useFxStatus(clip.mediaId, fx);
  return (
    <>
      <Group title="Básico" clip={clip} paths={['volume']} onReset={() => store.updateClip(clip.id, { volume: 1, fadeIn: 0, fadeOut: 0, keyframes: stripKeys(clip, ['volume']) })}>
        <Toggle on={!!clip.muted} title="Quitar audio" hint="Silencia este clip (M)" onClick={() => store.toggleMute([clip.id])} />
        <Prop clip={clip} path="volume" label="Volumen" min={0} max={2} scale={100} unit="%" keys={false} />
        <Prop clip={clip} path="fadeIn" label="Aparición progresiva" min={0} max={Math.min(10, clip.duration / 2)} step={0.1} decimals={1} unit="s" keys={false} />
        <Prop clip={clip} path="fadeOut" label="Desaparición progresiva" min={0} max={Math.min(10, clip.duration / 2)} step={0.1} decimals={1} unit="s" keys={false} />
        <p className="hint m0">
          Con ◆ puedes bajar la música en un momento (cuando habla alguien) y volver a subirla.
        </p>
      </Group>
      <Group title="Mejorar voz">
        <VoiceEnhancePanel clip={clip} />
      </Group>
      <Group title="Voz">
        <VoicePanel clip={clip} />
        {(fx === 'isolate' || fx === 'remove-voice') && <VoiceFxStatus status={vfx} hasAudio={hasAudio || clip.type === 'compound'} hint={FX_OPTIONS.find((f) => f[0] === fx)?.[2] ?? ''} />}
      </Group>
      {(hasAudio || clip.type === 'audio') && !compact && (
        <>
          <Group title="Quitar silencios">
            <SilencePanel key={clip.id} clip={clip} />
          </Group>
          <Group title="Editar por transcripción">
            <TranscriptPanel key={clip.id} clip={clip} />
          </Group>
          <Group title="Ritmo">
            <BeatsPanel clip={clip} />
          </Group>
        </>
      )}
    </>
  );
}

/* =================== Velocidad =================== */

const SPEEDS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10];

function SpeedTab({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const compact = useCompact();
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const setSpeed = (speed: number, commit = true) => {
    speed = clamp(Math.round(speed * 100) / 100, 0.1, 10);
    // keep the same piece of the source; clamp to the source length
    const srcLen = clip.duration * clip.speed;
    let duration = srcLen / speed;
    const max = sourceDuration(clip, media);
    if (isFinite(max)) duration = Math.min(duration, (max - clip.trimStart) / speed);
    store.updateClip(clip.id, { speed, duration: Math.max(MIN_CLIP, duration) }, commit);
  };
  return (
    <>
      <Group title="Estándar" onReset={() => setSpeed(1)}>
        <div className="prop">
          <div className="prop-head">
            <span>Velocidad</span>
            <b>{clip.speed.toFixed(2)}x</b>
          </div>
          <Range min={Math.log(0.1)}
            max={Math.log(10)}
            step={0.001}
            value={Math.log(clip.speed)}
            onPointerDown={() => store.checkpoint()}
            onChange={(e) => setSpeed(Math.exp(Number(e.target.value)), false)}
          />
        </div>
        <div className="chips mb10">
          {SPEEDS.map((s) => (
            <button key={s} className={`chip ${Math.abs(clip.speed - s) < 0.001 ? 'active' : ''}`} onClick={() => setSpeed(s)}>
              {s}x
            </button>
          ))}
        </div>
        <div className="prop-head">
          <span>Duración</span>
          <b>
            {(clip.duration * clip.speed).toFixed(1)}s → {clip.duration.toFixed(1)}s
          </b>
        </div>
        <p className="hint">0.5x o 0.25x = cámara lenta para repetir el gol. 2x–10x para resumir jugadas largas.</p>
        {(clip.type === 'audio' || media?.hasAudio) && (
          <Toggle
            id="changePitch"
            on={!!clip.changePitch}
            title="Cambiar tono del audio"
            hint={clip.changePitch ? 'La voz sube o baja de tono con la velocidad (más rápido = más aguda).' : 'Apagado: la voz mantiene su tono al acelerar o ralentizar.'}
            onClick={() => store.updateClip(clip.id, { changePitch: !clip.changePitch })}
          />
        )}
        {(clip.type === 'video' || clip.type === 'compound') && <SmoothSlow clip={clip} />}
      </Group>
      {(clip.type === 'video' || clip.speedCurve) && !compact && (
        <Group title="Curva de velocidad">
          <CurvePanel clip={clip} />
        </Group>
      )}
    </>
  );
}

/* =================== Animación =================== */

const IN_OUT: [AnimName, string, string][] = [
  ['fade', 'Fundido', '◐'],
  ['zoom-in', 'Acercar', '⊕'],
  ['zoom-out', 'Alejar', '⊖'],
  ['zoom-blur', 'Zoom borroso', '◎'],
  ['shrink', 'Encoger', '⤡'],
  ['pop', 'Rebote', '✦'],
  ['elastic', 'Elástico', '❋'],
  ['slide-left', 'Deslizar ←', '←'],
  ['slide-right', 'Deslizar →', '→'],
  ['slide-up', 'Deslizar ↑', '↑'],
  ['slide-down', 'Deslizar ↓', '↓'],
  ['rise', 'Subir suave', '⇡'],
  ['drop', 'Caída', '⤓'],
  ['wipe-left', 'Barrido ←', '◧'],
  ['wipe-right', 'Barrido →', '◨'],
  ['wipe-up', 'Barrido ↑', '⬒'],
  ['wipe-down', 'Barrido ↓', '⬓'],
  ['iris', 'Círculo', '◯'],
  ['flip-x', 'Voltear', '⇋'],
  ['flip-y', 'Voltear vertical', '⇵'],
  ['squeeze', 'Aplastar', '⇔'],
  ['spin', 'Girar', '↻'],
  ['rotate-in', 'Rotar 90°', '⟲'],
  ['tilt', 'Inclinar', '⟋'],
  ['swing', 'Balanceo', '〰'],
  ['blur', 'Desenfoque', '◌'],
  ['flash', 'Destello', '✸'],
  ['glitch', 'Glitch', '▚'],
];
const LOOPS: [AnimName, string, string][] = [
  ['ken-burns', 'Zoom lento', '⊕'],
  ['zoom-out', 'Alejar lento', '⊖'],
  ['pan-lr', 'Paneo', '⇄'],
  ['shake', 'Temblor', '≋'],
  ['pulse', 'Latido suave', '◉'],
  ['heartbeat', 'Corazón', '♥'],
  ['float', 'Flotar', '☁'],
  ['sway', 'Vaivén', '〰'],
  ['wiggle', 'Bailar', '♪'],
  ['jelly', 'Gelatina', '◍'],
  ['spin', 'Girar', '↻'],
  ['spin3d', 'Giro 3D', '⟳'],
  ['blink', 'Parpadeo', '◑'],
  ['glitch-loop', 'Glitch', '▚'],
];

let lastAnimTab: 'in' | 'out' | 'loop' | 'motion' = 'in';

function AnimTab({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [tab, setTab] = useState(lastAnimTab);
  lastAnimTab = tab;
  const key = tab === 'in' ? 'animIn' : tab === 'out' ? 'animOut' : 'animLoop';
  const cur = clip[key] as ClipAnimation | undefined;
  const list = tab === 'loop' ? LOOPS : IN_OUT;
  const maxDur = Math.max(0.1, Math.min(5, clip.duration));
  const preview = (a: ClipAnimation | undefined) => {
    if (!a) return;
    const from = tab === 'out' ? Math.max(clip.start, clip.start + clip.duration - a.duration - 0.4) : clip.start;
    const len = tab === 'loop' ? Math.min(clip.duration, 3) : a.duration + 0.4;
    player.seek(from);
    player.play();
    setTimeout(() => useEditor.getState().playing && player.pause(), len * 1000);
  };
  const choose = (name: AnimName | null) => {
    const a = name ? { name, duration: cur?.duration ?? (tab === 'loop' ? 1 : Math.min(0.6, maxDur)) } : undefined;
    store.updateClip(clip.id, { [key]: a } as Partial<MediaClip>);
    preview(a);
  };
  return (
    <>
      <SubTabs
        tabs={[
          ['in', 'Entrada'],
          ['out', 'Salida'],
          ['loop', 'Combinado'],
          ['motion', 'Movimiento IA'],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'motion' ? <MotionPanel clip={clip} /> : <>
      <div className="shape-grid">
        <button className={`shape ${!cur ? 'active' : ''}`} onClick={() => choose(null)}>
          <span>∅</span>
          Ninguna
        </button>
        {list.map(([id, label, glyph]) => (
          <button key={id} className={`shape ${cur?.name === id ? 'active' : ''}`} onClick={() => choose(id)}>
            <span>{glyph}</span>
            {label}
          </button>
        ))}
      </div>
      {cur && (
        <div className="prop">
          <div className="prop-head">
            <span>{tab === 'loop' ? 'Ritmo (segundos por ciclo)' : 'Duración'}</span>
            <b>{cur.duration.toFixed(1)}s</b>
          </div>
          <Range min={0.1}
            max={tab === 'loop' ? 5 : maxDur}
            step={0.1}
            value={cur.duration}
            onPointerDown={() => store.checkpoint()}
            onChange={(e) => store.updateClip(clip.id, { [key]: { ...cur, duration: Number(e.target.value) } } as Partial<MediaClip>, false)}
            onPointerUp={() => preview(useEditorClip(clip.id)?.[key] as ClipAnimation | undefined)}
          />
        </div>
      )}
      <p className="hint">Al elegir una animación se reproduce para que la veas. «Combinado» dura todo el clip.</p>
      </>}
    </>
  );
}

/* =================== Ajustar =================== */

const ADJ: [keyof MediaClip['adjust'], string, number, number][] = [
  ['temp', 'Temperatura', -100, 100],
  ['tint', 'Tinte', -100, 100],
  ['saturation', 'Saturación', -100, 100],
  ['vibrance', 'Intensidad', -100, 100],
  ['exposure', 'Exposición', -100, 100],
  ['brightness', 'Brillo', -100, 100],
  ['contrast', 'Contraste', -100, 100],
  ['clarity', 'Claridad', -100, 100],
  ['dehaze', 'Borrar neblina', -100, 100],
  ['highlights', 'Resaltados', -100, 100],
  ['shadows', 'Sombras', -100, 100],
  ['whites', 'Blancos', -100, 100],
  ['blacks', 'Negros', -100, 100],
  ['fade', 'Atenuar', 0, 100],
  ['vignette', 'Viñeta', 0, 100],
  ['sharpen', 'Nitidez', 0, 100],
  ['grain', 'Grano', 0, 100],
  ['blur', 'Desenfoque', 0, 30],
];
const ADJ_ICONS: Record<string, ReactNode> = {
  temp: <Thermometer />, tint: <Palette />, saturation: <Droplet />, vibrance: <Droplets />, exposure: <Aperture />,
  brightness: <Sun />, contrast: <Contrast />, clarity: <Gem />, dehaze: <CloudFog />, highlights: <SunMedium />,
  shadows: <Moon />, whites: <CircleDot />, blacks: <Disc />, fade: <Blend />, vignette: <Focus />,
  sharpen: <Crosshair />, grain: <Grip />, blur: <Waves />,
};
const HSL_COLORS: [string, string, string][] = [
  ['red', 'Rojos', '#e5484d'],
  ['orange', 'Naranjas', '#f76b15'],
  ['yellow', 'Amarillos', '#ffd60a'],
  ['green', 'Verdes', '#30a46c'],
  ['aqua', 'Aguamarinas', '#12a594'],
  ['blue', 'Azules', '#0090ff'],
  ['purple', 'Morados', '#8e4ec6'],
  ['magenta', 'Magentas', '#d6409f'],
];
const HSL_PATHS = HSL_BANDS.flatMap((b) => ['H', 'S', 'L'].map((x) => `adjust.hsl.${b}${x}`));
const ADJ_PATHS = ADJ.map(([k]) => `adjust.${k}`);

export function AdjustTab({ clip, extra }: { clip: MediaClip; extra?: ReactNode }) {
  const store = useEditor.getState();
  const applyToAll = () => {
    const st = useEditor.getState();
    st.checkpoint();
    const tracksVisual = new Set(st.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
    st.clips.forEach((c) => {
      if (c.id === clip.id || c.type === 'text' || c.type === 'audio' || !tracksVisual.has(c.trackId)) return;
      st.updateClip(c.id, { adjust: { ...clip.adjust }, lut: clip.lut ? { ...clip.lut } : undefined }, false);
    });
    st.setStatus('Color aplicado a todos los clips de vídeo');
  };
  const base = useLookBase(clip);
  const [band, setBand] = useState(3);
  const [lastQuick, setLastQuick] = useState<QuickAdjust | null>(null);
  const quick = (id: QuickAdjust) => {
    const c = base?.canvas;
    const stats = c ? pictureStats(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data) : null;
    store.checkpoint();
    const cur = (useEditor.getState().clips.find((x) => x.id === clip.id) as MediaClip | undefined) ?? clip;
    if (!lastQuick) beforeQuick.current = { ...cur.adjust };
    store.updateClip(clip.id, { adjust: { ...cur.adjust, ...quickAdjust(id, stats) } }, false);
    setLastQuick(id);
  };
  // «Ninguno» (Rafa 26 dic 2026): back to the values before the first quick look
  const beforeQuick = useRef<MediaClip['adjust'] | null>(null);
  const noQuick = () => {
    if (!lastQuick || !beforeQuick.current) return;
    store.checkpoint();
    store.updateClip(clip.id, { adjust: { ...beforeQuick.current } }, false);
    beforeQuick.current = null;
    setLastQuick(null);
  };
  const hslBand = HSL_COLORS[band];
  const photoMode = useEditor((s) => s.settings.mode === 'photo');
  const compact = useCompact();
  const [pick, setPick] = useState<string | null>(null);
  const [hslIn, setHslIn] = useState(false);
  // each quick look its own icon (they all had ✨: Rafa, 23 Dec 2026)
  const QUICK_ICONS: Record<string, ReactNode> = { auto: <Wand2 />, enhance: <Sparkles />, color: <Palette />, dehaze: <CloudFog />, flash: <Zap />, hdr: <SunDim /> };
  const quickTiles = (
    <TileRow start>
      <Tile icon={<Ban />} label="Ninguno" on={!lastQuick} onClick={noQuick} />
      {QUICK_ADJUSTS.map((q) => (
        <span key={q.id} data-quick={q.id}>
          <Tile icon={QUICK_ICONS[q.id]} label={q.label} on={lastQuick === q.id} onClick={() => quick(q.id)} />
        </span>
      ))}
    </TileRow>
  );
  const quickRow = (
    <div className="quick-adjust" data-testid="quick-adjust">
      {QUICK_ADJUSTS.map((q) => (
        <button key={q.id} className={`quick-adj ${lastQuick === q.id ? 'on' : ''}`} data-quick={q.id} title={q.hint} onClick={() => quick(q.id)}>
          <Sparkles size={16} />
          <span>{q.label}</span>
        </button>
      ))}
    </div>
  );
  const hslBody = (
    <>
      <div className="hsl-bands">
        {HSL_COLORS.map(([id, name, col], i) => (
          <button key={id} className={`hsl-dot ${i === band ? 'on' : ''}`} style={{ background: col }} title={name} data-band={id} onClick={() => setBand(i)} />
        ))}
      </div>
      <Prop key={`${hslBand[0]}H`} clip={clip} path={`adjust.hsl.${hslBand[0]}H`} label="Tono" min={-100} max={100} />
      <Prop key={`${hslBand[0]}S`} clip={clip} path={`adjust.hsl.${hslBand[0]}S`} label="Saturación" min={-100} max={100} />
      <Prop key={`${hslBand[0]}L`} clip={clip} path={`adjust.hsl.${hslBand[0]}L`} label="Luminosidad" min={-100} max={100} />
    </>
  );
  if (compact && photoMode) {
    // phones: one tile per adjustment and ONE slider above for the picked one; «Auto» = the quick looks, «HSL» = per colour
    const adj = ADJ.find(([k]) => k === pick);
    const changed = (k: string) => !!(clip.adjust as unknown as Record<string, number | undefined>)[k];
    // one row of tiles; a tile opens its panel (Rafa 26 dic 2026): Retoques → its looks, a value → its slider,
    // HSL → the colours → that colour's three sliders
    if (pick === 'hsl') {
      if (hslIn)
        return (
          <div className="m-adjust">
            <LayerHead title={hslBand[1]} onBack={() => setHslIn(false)} />
            <Prop key={`${hslBand[0]}H`} clip={clip} path={`adjust.hsl.${hslBand[0]}H`} label="Tono" min={-100} max={100} />
            <Prop key={`${hslBand[0]}S`} clip={clip} path={`adjust.hsl.${hslBand[0]}S`} label="Saturación" min={-100} max={100} />
            <Prop key={`${hslBand[0]}L`} clip={clip} path={`adjust.hsl.${hslBand[0]}L`} label="Luminosidad" min={-100} max={100} />
          </div>
        );
      return (
        <div className="m-adjust">
          <LayerHead title="HSL" onBack={() => setPick(null)} />
          <div className="hsl-bands">
            {HSL_COLORS.map(([id, name, col], i) => (
              <button key={id} className={`hsl-dot ${i === band ? 'on' : ''}`} style={{ background: col }} title={name} data-band={id} onClick={() => (setBand(i), setHslIn(true))} />
            ))}
          </div>
        </div>
      );
    }
    if (pick)
      return (
        <div className="m-adjust">
          <LayerHead title={pick === 'quick' ? 'Retoques' : (adj?.[1] ?? '')} onBack={() => setPick(null)} />
          {pick === 'quick' ? quickTiles : adj && <Prop key={adj[0]} clip={clip} path={`adjust.${adj[0]}`} label={adj[1]} min={adj[2]} max={adj[3]} />}
        </div>
      );
    return (
      <div className="m-adjust">
        <TileRow start>
          <Tile icon={<Wand2 />} label="Retoques" on={!!lastQuick} onClick={() => setPick('quick')} />
          {ADJ.map(([k, label]) => (
            <span key={k} className={`m-tile-wrap ${changed(k) ? 'changed' : ''}`}>
              <Tile icon={ADJ_ICONS[k]} label={label} onClick={() => setPick(k)} />
            </span>
          ))}
          <Tile icon={<Rainbow />} label="HSL" onClick={() => setPick('hsl')} />
        </TileRow>
      </div>
    );
  }
  return (
    <>
      <div className="quick-adjust" data-testid="quick-adjust">
        {QUICK_ADJUSTS.map((q) => (
          <button key={q.id} className={`quick-adj ${lastQuick === q.id ? 'on' : ''}`} data-quick={q.id} title={q.hint} onClick={() => quick(q.id)}>
            <Sparkles size={16} />
            <span>{q.label}</span>
          </button>
        ))}
      </div>
      <ColorMatchGroup clip={clip} />
      <Group title="Ajustar" clip={clip} paths={ADJ_PATHS} onReset={() => (setLastQuick(null), store.updateClip(clip.id, { adjust: defaultAdjust(), keyframes: stripKeys(clip, prefixed(clip, 'adjust.')) }))}>
        {ADJ.map(([k, label, min, max]) => (
          <Prop key={k} clip={clip} path={`adjust.${k}`} label={label} min={min} max={max} />
        ))}
        <p className="hint m0">
          {photoMode ? 'Doble clic en un control lo devuelve a 0.' : 'Doble clic en un control lo devuelve a 0. Cada uno tiene su ◆ para cambiar el color a lo largo del clip (por ejemplo, cuando se pone el sol).'}
        </p>
      </Group>
      <Group
        title="HSL (cada color)"
        id="hsl"
        clip={clip}
        paths={HSL_PATHS}
        onReset={() => store.updateClip(clip.id, { adjust: { ...clip.adjust, hsl: undefined }, keyframes: stripKeys(clip, prefixed(clip, 'adjust.hsl.')) })}
      >
        <div className="hsl-bands">
          {HSL_COLORS.map(([id, name, col], i) => (
            <button key={id} className={`hsl-dot ${i === band ? 'on' : ''}`} style={{ background: col }} title={name} data-band={id} onClick={() => setBand(i)} />
          ))}
        </div>
        <p className="hint m0">{hslBand[1]}</p>
        <Prop key={`${hslBand[0]}H`} clip={clip} path={`adjust.hsl.${hslBand[0]}H`} label="Tono" min={-100} max={100} />
        <Prop key={`${hslBand[0]}S`} clip={clip} path={`adjust.hsl.${hslBand[0]}S`} label="Saturación" min={-100} max={100} />
        <Prop key={`${hslBand[0]}L`} clip={clip} path={`adjust.hsl.${hslBand[0]}L`} label="Luminosidad" min={-100} max={100} />
      </Group>
      {extra}
      {!photoMode && (
        <div className="btn-row">
          <button className="btn small" onClick={applyToAll} title="Copia este color (ajustes y filtro) a todos los clips de vídeo">
            Aplicar a todo
          </button>
        </div>
      )}
    </>
  );
}

/* =================== Filtros / Efectos =================== */

/** The picture the gallery tiles are made from: this clip at the playhead (or its middle). */
/* ---- «Igualar color» + «Copiar / Pegar ajustes» (item 14 of docs/feedback/2026-12-ai) ---- */
let matchRef: string | null = null;
let copiedLook: { adjust: MediaClip['adjust']; lut?: MediaClip['lut'] } | null = null;

/** The clips to act on: the selection if this clip is in it, else just this clip (visual clips only). */
function targetsOf(clip: MediaClip) {
  const st = useEditor.getState();
  const ids = st.selectedIds.includes(clip.id) ? st.selectedIds : [clip.id];
  return st.clips.filter((c) => ids.includes(c.id) && (c.type === 'video' || c.type === 'image')) as MediaClip[];
}

function ColorMatchGroup({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [ref, setRef] = useState(matchRef);
  const [busy, setBusy] = useState(false);
  const refClip = useEditor((s) => s.clips.find((c) => c.id === ref)) as MediaClip | undefined;
  const refName = useEditor((s) => s.media.find((x) => x.id === refClip?.mediaId)?.name) ?? 'clip';
  const loader = (c: MediaClip) => {
    const media = useEditor.getState().media.find((m) => m.id === c.mediaId);
    const url = media && !media.missing ? media.url : undefined;
    return (t: number) => loadSharpBase(url, media?.kind, t, media?.thumbnails?.[0]);
  };
  const stats = (c: MediaClip) => sampleClip(loader(c), c.trimStart, c.duration * c.speed, c.type === 'image' ? 1 : 5).then(matchStats);
  const run = async () => {
    if (!refClip) return;
    const targets = targetsOf(clip).filter((c) => c.id !== refClip.id);
    if (!targets.length) return;
    setBusy(true);
    try {
      const r = await stats(refClip);
      const st = useEditor.getState();
      st.checkpoint();
      for (const c of targets) {
        const m = { ...matchTransfer(await stats(c), r, c.adjust.match?.amount ?? 100), ref: refName };
        const cur = useEditor.getState().clips.find((x) => x.id === c.id) as MediaClip | undefined;
        if (cur) st.updateClip(c.id, { adjust: { ...cur.adjust, match: m } }, false);
      }
      st.setStatus(targets.length > 1 ? `Color igualado en ${targets.length} clips` : 'Color igualado');
    } finally {
      setBusy(false);
    }
  };
  const m = clip.adjust.match;
  const copy = () => {
    copiedLook = { adjust: structuredClone(clip.adjust), lut: clip.lut ? { ...clip.lut } : undefined };
    store.setStatus('Ajustes copiados');
  };
  const paste = () => {
    if (!copiedLook) return;
    store.checkpoint();
    const ts = targetsOf(clip);
    ts.forEach((c) => store.updateClip(c.id, { adjust: structuredClone(copiedLook!.adjust), lut: copiedLook!.lut ? { ...copiedLook!.lut } : undefined }, false));
    store.setStatus(ts.length > 1 ? `Ajustes pegados en ${ts.length} clips` : 'Ajustes pegados');
  };
  return (
    <div className="color-match" data-testid="color-match">
      <div className="row gap">
        <button className="btn sm" onClick={copy} title="Copia color, ajustes y filtro de este clip">Copiar ajustes</button>
        <button className="btn sm" onClick={paste} disabled={!copiedLook} title="Pega los ajustes copiados en este clip (o en todos los seleccionados)">Pegar ajustes</button>
      </div>
      <p className="label m0">Igualar color</p>
      <div className="row gap">
        <button className={`btn sm ${ref === clip.id ? 'on' : ''}`} onClick={() => setRef((matchRef = clip.id))} title="El color de este clip será el modelo a imitar">
          Usar como referencia
        </button>
        <button className="btn sm" disabled={!refClip || ref === clip.id || busy} onClick={() => void run()} title="Analiza varios fotogramas y ajusta este clip (o los seleccionados) para que se parezca a la referencia">
          {busy ? 'Analizando…' : 'Igualar a la referencia'}
        </button>
      </div>
      <p className="hint m0">
        {refClip ? <>Referencia: <span translate="no">{refName}</span></> : 'Elige un clip con el color que te gusta y pulsa «Usar como referencia»; después selecciona los otros clips y pulsa «Igualar».'}
      </p>
      {m && (
        <>
          <label className="label m0">Intensidad {Math.round(m.amount)} %</label>
          <Range
            min={0}
            max={100}
            value={m.amount}
            onPointerDown={() => store.checkpoint()}
            onDoubleClick={() => store.updateClip(clip.id, { adjust: { ...clip.adjust, match: { ...m, amount: 100 } } }, false)}
            onChange={(e) => store.updateClip(clip.id, { adjust: { ...clip.adjust, match: { ...m, amount: Number(e.target.value) } } }, false)}
          />
          <button className="btn sm" onClick={() => store.updateClip(clip.id, { adjust: { ...clip.adjust, match: undefined } })}>Quitar igualado</button>
        </>
      )}
    </div>
  );
}

function useLookBase(clip: MediaClip) {
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  // one moment per clip (feedback 2026-12-android 2–4): the playhead's frame if it's on this clip when the gallery
  // opens, else its middle, to the half second. Never followed while playing: that redid every tile twice a second
  // and dropped the new base before it arrived, so tiles never showed during playback.
  const at = useMemo(() => {
    const time = useEditor.getState().time;
    const inside = time >= clip.start && time < clip.start + clip.duration;
    return Math.round((inside ? srcTime(clip, time) : clip.trimStart + (clip.duration * clip.speed) / 2) * 2) / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id, clip.mediaId, clip.trimStart, clip.duration, clip.speed]);
  const thumbs = media?.thumbnails ?? [];
  const src = thumbs.length
    ? thumbs[clip.type === 'image' ? 0 : Math.min(thumbs.length - 1, Math.max(0, Math.floor((at / Math.max(0.01, media!.duration)) * thumbs.length)))]
    : undefined;
  const [base, setBase] = useState<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const url = media && !media.missing ? media.url : undefined;
  useEffect(() => {
    let alive = true;
    // sharp tiles (item 15): the original photo / the real video frame, not the small timeline thumbnail
    loadSharpBase(url, media?.kind, at, src).then((canvas) => alive && setBase({ key: url ? `${clip.mediaId}:hq:${at}` : src ? `${clip.mediaId}:${src.length}:${src.slice(-24)}` : 'sample', canvas }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, at, clip.mediaId]);
  return base;
}

/**
 * Makes a gallery's tiles in short slices (≤8 ms, then yields) instead of all of them inside one React render, which
 * froze the phone ~750 ms when Filtros opened. Ready tiles come from the cache; the rest fill in a few per frame.
 */
function useLazyThumbs(base: { key: string; canvas: HTMLCanvasElement } | null, ids: string[], look: (id: string) => { lut?: Lut; effect?: ClipEffect }) {
  const [, bump] = useState(0);
  const lookRef = useRef(look);
  lookRef.current = look;
  const list = ids.join(',');
  useEffect(() => {
    if (!base) return;
    let alive = true;
    let i = 0;
    let timer = 0;
    let missed = 0;
    let tries = 0;
    const step = () => {
      if (!alive) return;
      const t0 = performance.now();
      let made = 0;
      while (i < ids.length && performance.now() - t0 < 8) {
        const l = lookRef.current(ids[i++]);
        if (peekThumb(base.key, l) === undefined) {
          if (lookThumb(base.canvas, base.key, l)) made++;
          else missed++;
        }
      }
      if (made) bump((n) => n + 1);
      if (i < ids.length) timer = window.setTimeout(step, 0);
      else if (missed && tries++ < 5) {
        // the colour pass wasn't available (WebGL context lost / not ready): try the missing tiles again
        i = missed = 0;
        timer = window.setTimeout(step, 1000);
      }
    };
    timer = window.setTimeout(step, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, list]);
  return (id: string) => (base ? peekThumb(base.key, look(id)) : undefined);
}

function LookTile({ id, name, thumb, active, onClick, badge, anim }: { id: string; name: string; thumb?: string; active: boolean; onClick: () => void; badge?: ReactNode; anim?: { make: () => string[]; drop: () => void } }) {
  return (
    <button className={`look ${active ? 'active' : ''}`} data-look={id || 'none'} onClick={onClick} title={name}>
      <span className="look-img">
        {anim ? <AnimatedThumb still={thumb} make={anim.make} drop={anim.drop} /> : thumb ? <img className="fit-cover" src={thumb} alt="" draggable={false} /> : <span className="look-none">∅</span>}
        {badge}
      </span>
      <span className="ellipsis">{name}</span>
    </button>
  );
}

/** «Desenfoque de movimiento» (lib/frameEcho.ts): Mezcla, Dirección and Veces. */
function EchoControls({ clip, fx }: { clip: MediaClip; fx: ClipEffect }) {
  const set = (p: Partial<ClipEffect>) => {
    const s = useEditor.getState();
    s.checkpoint();
    s.updateClip(clip.id, { effect: { ...fx, ...p } }, false);
  };
  const dir = fx.dir ?? 'back';
  const times = fx.times ?? 2;
  return (
    <>
      <Prop clip={clip} path="effect.mix" label="Mezcla" min={0} max={100} keys={false} />
      <div className="prop-head"><span>Dirección</span></div>
      <div className="chips mb10">
        {([['both', 'Ambas'], ['fwd', 'Hacia delante'], ['back', 'Hacia atrás']] as const).map(([v, l]) => (
          <button key={v} className={`chip ${dir === v ? 'active' : ''}`} onClick={() => set({ dir: v })}>
            {l}
          </button>
        ))}
      </div>
      <div className="prop-head"><span>Veces</span></div>
      <div className="chips mb10">
        {([[1, 'Una'], [2, 'Dos'], [3, 'Tres'], [4, 'Cuatro']] as const).map(([v, l]) => (
          <button key={v} className={`chip ${times === v ? 'active' : ''}`} onClick={() => set({ times: v })}>
            {l}
          </button>
        ))}
      </div>
      <p className="hint">Mezcla los fotogramas vecinos al reproducir y al exportar. Tras saltar a otro punto, el rastro aparece en cuanto el vídeo avanza unos fotogramas.</p>
    </>
  );
}

/** Copies this clip's filter or effect to every video / photo clip. */
function applyLookToAll(clip: MediaClip, what: 'lut' | 'effect') {
  const st = useEditor.getState();
  st.checkpoint();
  const visualTracks = new Set(st.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
  st.clips.forEach((c) => {
    if (c.id === clip.id || c.type === 'text' || c.type === 'audio' || !visualTracks.has(c.trackId)) return;
    const v = clip[what];
    st.updateClip(c.id, { [what]: v ? { ...v } : undefined } as Partial<MediaClip>, false);
  });
  st.setStatus(what === 'lut' ? 'Filtro aplicado a todos los clips de vídeo' : 'Efecto aplicado a todos los clips de vídeo');
}

let lastFilterCat = 0;
export function FiltersTab({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [, force] = useState(0);
  useEffect(() => onLutsChange(() => force((n) => n + 1)), []);
  const [cat, setCat] = useState(lastFilterCat);
  lastFilterCat = cat;
  const fileRef = useRef<HTMLInputElement>(null);
  const base = useLookBase(clip);
  const lut = clip.lut;
  const nameOf = (id: string) => BUILTIN_LUTS.find((l) => l[0] === id)?.[1] ?? importedLuts.get(id) ?? id;
  const setLut = (id: string) => {
    if (!id) return store.updateClip(clip.id, { lut: undefined, keyframes: stripKeys(clip, ['lut.intensity']) });
    store.updateClip(clip.id, { lut: { id, name: nameOf(id), intensity: lut?.intensity ?? 100 } });
  };
  const groups: [string, string[]][] = [...FILTER_GROUPS, ['Todos', GALLERY_LUTS]];
  if (importedLuts.size) groups.push(['Importados', [...importedLuts.keys()]]);
  const c = Math.min(cat, groups.length - 1);
  const thumb = useLazyThumbs(base, groups[c][1], (id) => ({ lut: { id, name: '', intensity: 100 } as Lut }));
  return (
    <>
      <div className="chips look-cats">
        {groups.map(([label], i) => (
          <button key={label} className={`chip ${i === c ? 'active' : ''}`} onClick={() => setCat(i)}>
            {label}
          </button>
        ))}
      </div>
      <div className="look-grid">
        <LookTile id="" name="Ninguno" active={!lut} onClick={() => setLut('')} />
        {groups[c][1].map((id) => (
          <LookTile key={id} id={id} name={nameOf(id)} thumb={thumb(id)} active={lut?.id === id} onClick={() => setLut(id)} />
        ))}
      </div>
      {lut && (
        <Group title={`Filtro: ${lut.name}`} clip={clip} paths={['lut.intensity']} onReset={() => setLut('')}>
          <Prop clip={clip} path="lut.intensity" label="Intensidad" min={0} max={100} keys={false} />
        </Group>
      )}
      <div className="btn-row">
        <button className="btn small" title="Importar un LUT .cube (hay muchos gratis en internet)" onClick={() => fileRef.current?.click()}>
          <Upload size={13} /> Importar .cube
        </button>
        {lut && (
          <button className="btn small" onClick={() => applyLookToAll(clip, 'lut')} title="Pone este filtro en todos los clips de vídeo">
            Aplicar a todo
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".cube"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              setLut(await importCube(f));
            } catch (err) {
              store.setStatus(err instanceof Error ? err.message : 'LUT no válido');
            }
          }}
        />
      </div>
    </>
  );
}

let lastEffectCat = 0;
export function EffectsTab({ clip, only, skip }: { clip: MediaClip; only?: string; skip?: string }) {
  const store = useEditor.getState();
  const [cat, setCat] = useState(lastEffectCat);
  lastEffectCat = cat;
  const base = useLookBase(clip);
  const fx = clip.effect;
  const def = effectDef(fx?.id);
  // a photo doesn't move: effects that only make sense in motion (shakes, beats, flashes) are not offered
  const photoMode = useEditor((s) => s.settings.mode === 'photo');
  const fits = (id: string) => !photoMode || !effectDef(id)?.motion;
  // the photo editor may show one group on its own (only) and the rest without it (skip)
  const groups: [string, string[]][] = (
    only
      ? EFFECT_GROUPS.filter(([g]) => g === only)
      : [...EFFECT_GROUPS.filter(([g]) => g !== skip), ['Todos', EFFECTS.map((e) => e.id).filter((id) => !HIDDEN_EFFECTS.includes(id)).filter((id) => !skip || !EFFECT_GROUPS.find(([g]) => g === skip)?.[1].includes(id))] as [string, string[]]]
  )
    .map(([g, ids]) => [g, ids.filter(fits)] as [string, string[]])
    .filter(([, ids]) => ids.length);
  const c = Math.min(cat, groups.length - 1);
  // stills come in short slices (no freeze when the panel opens); animated effects move while on screen (item 16)
  const fxOf = (id: string): ClipEffect => ({ id, intensity: effectDef(id)!.intensity, speed: 1 });
  const thumb = useLazyThumbs(base, groups[c][1], (id) => ({ effect: fxOf(id) }));
  const animOf = (id: string) =>
    base && effectDef(id)?.animated && !photoMode
      ? { make: () => lookFrames(base.canvas, base.key, { effect: fxOf(id) }), drop: () => dropFrames(base.key, { effect: fxOf(id) }) }
      : undefined;
  // play a bit of the clip so the effect is seen moving
  const preview = () => {
    const t = useEditor.getState().time;
    const from = t >= clip.start && t < clip.start + clip.duration - 0.3 ? t : clip.start;
    player.seek(from);
    player.play();
    const len = Math.min(2.5, clip.start + clip.duration - from);
    setTimeout(() => useEditor.getState().playing && player.pause(), len * 1000);
  };
  const choose = (id: string) => {
    if (!id) return store.updateClip(clip.id, { effect: undefined, keyframes: stripKeys(clip, ['effect.intensity', 'effect.speed']) });
    const d = effectDef(id)!;
    const e: ClipEffect = { id, intensity: fx?.id === id ? fx.intensity : d.intensity, speed: fx?.speed ?? 1, ...(d.echo ? { mix: fx?.mix ?? 60, dir: fx?.dir ?? 'back', times: fx?.times ?? 2 } : {}) };
    store.updateClip(clip.id, { effect: e });
    if (d.animated && !photoMode) preview();
  };
  return (
    <>
      <div className="chips look-cats" hidden={groups.length < 2}>
        {groups.map(([label], i) => (
          <button key={label} className={`chip ${i === c ? 'active' : ''}`} onClick={() => setCat(i)}>
            {label}
          </button>
        ))}
      </div>
      <div className="look-grid">
        <LookTile id="" name="Ninguno" active={!fx} onClick={() => choose('')} />
        {groups[c][1].map((id) => (
          <LookTile key={id} id={id} name={effectDef(id)!.name} thumb={thumb(id)} anim={animOf(id)} active={fx?.id === id} onClick={() => choose(id)} />
        ))}
      </div>
      {fx && def && (
        <Group title={`Efecto: ${def.name}`} clip={clip} paths={['effect.intensity']} onReset={() => choose('')}>
          <Prop clip={clip} path="effect.intensity" label={def.echo ? 'Desenfoque' : 'Intensidad'} min={0} max={100} />
          {def.animated && !photoMode && <Prop clip={clip} path="effect.speed" label="Velocidad" min={0.25} max={3} step={0.05} decimals={2} unit="x" keys={false} />}
          {def.echo && <EchoControls clip={clip} fx={fx} />}
        </Group>
      )}
      {fx && (
        <div className="btn-row">
          <button className="btn small" onClick={() => applyLookToAll(clip, 'effect')} title="Pone este efecto en todos los clips de vídeo">
            Aplicar a todo
          </button>
        </div>
      )}
      <p className="hint">Los efectos se ven en el visor y salen en el vídeo exportado. La intensidad tiene su ◆ para cambiarla a lo largo del clip.</p>
    </>
  );
}

let lastAiCat = 0;
/** "Efectos IA": outline, clones, sparkles or a new background around the person (lib/aiEffects.ts). */
export function AiEffectsTab({ clip }: { clip: MediaClip }) {
  const store = useEditor.getState();
  const [cat, setCat] = useState(lastAiCat);
  lastAiCat = cat;
  const [segState, setSegState] = useState(segmenterState());
  const [segPct, setSegPct] = useState(segmenterProgress());
  useEffect(
    () =>
      onSegmenterChange(() => {
        setSegState(segmenterState());
        setSegPct(segmenterProgress());
      }),
    [],
  );
  useEffect(() => {
    if (clip.aiFx && segmenterState() === 'idle') ensurePeople(clip.type !== 'video').catch(() => {});
  }, [clip.aiFx]);
  // a photo: the people model gets ready while she looks at the effects (Android, only if it's on the phone already)
  useEffect(() => {
    if (clip.type !== 'video') warmPeople();
  }, []);
  // waiting for the model after tapping an effect: said so, only when it isn't there within half a second
  const [slow, setSlow] = useState(false);
  const fxOn = !!clip.aiFx;
  useEffect(() => {
    if (!fxOn || segState !== 'loading') return setSlow(false);
    const t = setTimeout(() => setSlow(true), 500);
    return () => clearTimeout(t);
  }, [fxOn, segState]);
  // the model downloads once: until then every tile shows the usual cloud; the tapped one fills a ring
  const [onDevice, setOnDevice] = useState(segmenterState() === 'ready');
  useEffect(() => {
    let alive = true;
    void segmenterDownloaded().then((y) => alive && y && setOnDevice(true));
    return () => {
      alive = false;
    };
  }, [segState]);
  // nobody in the picture: say so (the effects need a person)
  const [person, setPerson] = useState(lastPersonCoverage());
  useEffect(() => {
    if (!clip.aiFx) return;
    const id = setInterval(() => setPerson(lastPersonCoverage()), 600);
    return () => clearInterval(id);
  }, [clip.aiFx]);
  // «Cara»: the face model's state and how many faces the last picture had
  const [faceInfo, setFaceInfo] = useState({ st: faceFxState(), n: lastFaceCount() });
  useEffect(() => {
    const up = () => setFaceInfo({ st: faceFxState(), n: lastFaceCount() });
    const off = onFacesChange(up);
    const id = setInterval(up, 600);
    return () => (off(), clearInterval(id));
  }, []);
  const faceFx = isFaceFx(clip.aiFx?.id);
  const fx = clip.aiFx;
  const def = aiFxDef(fx?.id);
  const group = AI_FX_GROUPS[Math.min(cat, AI_FX_GROUPS.length - 1)][0];
  // the tiles one per frame after the panel shows (all at once in the render stopped the page ~0.26 s on opening, Galaxy
  // S22, Dec 2026); each is cached, so the next time they are there at once
  const [, tileTick] = useState(0);
  // a photo: the tiles show HER photo with each effect (like Maquillaje): drawn on a 160 px copy once its person map /
  // faces are found, under one loading cover when the panel opens (the drawn sample then the photo flashed, his report
  // 24 Dec); the other groups are made behind it. The drawn sample only where the model isn't on the device yet.
  const photo = clip.type === 'image' ? player.shownPhoto(clip.id) : null;
  const photoKey = photo ? `${clip.mediaId}:${photo.src.length}:${photo.naturalWidth}` : '';
  const [found, setFound] = useState(0);
  const [faceHere, setFaceHere] = useState<boolean | null>(null);
  useEffect(() => {
    if (!photo) return;
    warmFaces();
    let alive = true;
    void import('../lib/faceRetouch').then((m) => m.isFaceModelCached()).then((y) => alive && setFaceHere(!!y));
    const a = onFacesChange(() => setFound((x) => x + 1));
    const b = onSegmenterChange(() => setFound((x) => x + 1));
    return () => ((alive = false), a(), b());
  }, [photo]);
  const askedCut = useRef('');
  const photoBase = () => {
    if (!photo) return null;
    const base = photoTileBase(photo, photo.naturalWidth, photo.naturalHeight);
    if (!base.cut) {
      let m: CanvasImageSource | null = photoPersonMask(photo);
      // asked once per photo (it was asked again every 1.5 s, a full person search each time)
      if (!m && onDevice && askedCut.current !== photoKey) {
        askedCut.current = photoKey;
        m = cutout(photo, base.small.width, base.small.height, '');
      }
      if (m) setPhotoTileCut(base, m);
    }
    return base;
  };
  const askedFaces = useRef('');
  const photoFacesNow = () => {
    if (!photo) return null;
    const base = photoTileBase(photo, photo.naturalWidth, photo.naturalHeight);
    const f = photoFaces(photo, base.small.width, base.small.height);
    if (!f && faceHere && faceFxState() !== 'error' && askedFaces.current !== photoKey) (askedFaces.current = photoKey), facesFor(photo, base.small.width, base.small.height, '', 0);
    return f;
  };
  // can this group be drawn on her photo (its model is on the device)?
  const mine = (g: string) => !!photo && (g === 'Cara' || g === 'Adornos' ? faceHere === true && faceFxState() !== 'error' : onDevice);
  const tileOf = (id: string, g: string) => (mine(g) ? aiFxPhotoThumbReady(photoKey, id) : aiFxThumb(id));
  // the drawn samples (no model on the device): one per frame, as before
  useEffect(() => {
    if (mine(group)) return;
    const ids = AI_FX.filter((d) => d.group === group && !aiFxThumbReady(d.id)).map((d) => d.id);
    let i = 0, t = 0;
    const step = () => {
      if (i >= ids.length) return;
      aiFxThumb(ids[i++]);
      tileTick((x) => x + 1);
      t = window.setTimeout(step, 16);
    };
    t = window.setTimeout(step, 30);
    return () => clearTimeout(t);
  }, [group, photoKey, faceHere, onDevice]); // eslint-disable-line react-hooks/exhaustive-deps
  // her photo: Maquillaje's tile maker (lib/tileMaker.ts): the first 5 of the shown group together (then the cover
  // goes), the rest of it and the other groups only while nobody touches the screen
  useEffect(() => {
    if (!photo) return;
    const base = photoBase();
    const faces = photoFacesNow();
    const order = [group, ...AI_FX_GROUPS.map((x) => x[0]).filter((g) => g !== group)].filter(mine);
    const can = (g: string) => (g === 'Cara' || g === 'Adornos' ? !!faces?.length : !!base?.cut);
    const jobs = order.filter(can).flatMap((g) =>
      AI_FX.filter((d) => d.group === g).map((d) => ({ key: d.id, cache: `${photoKey}|${d.id}`, make: () => {
        const c = base && aiFxPhotoTile(d.id, base, faces);
        return c ? jpegUrl(c, 0.85) : '';
      } })),
    );
    if (!jobs.length) return;
    let alive = true;
    const shown = AI_FX.filter((d) => d.group === group).length;
    const head = order[0] === group && can(group) ? Math.min(5, shown) : 0;
    void renderTiles(jobs, photoTiles, () => alive, () => (performance.now() - openAt.current < 1500 ? 0 : lastInput() + 700), () => alive && tileTick((x) => x + 1), head ? { n: head, done: () => {} } : undefined);
    return () => {
      alive = false;
    };
  }, [group, photoKey, found, faceHere, onDevice]); // eslint-disable-line react-hooks/exhaustive-deps
  // the loading cover: up at once over the editor and open until every tile of the shown group is her photo
  const openAt = useRef(performance.now());
  const shownIds = AI_FX.filter((d) => d.group === group);
  const faceG = group === 'Cara' || group === 'Adornos';
  const noFace = faceG && !!photo && photoFaces(photo, 1, 1)?.length === 0; // looked: nobody in it
  const noPerson = !faceG && !!photo && segmenterState() === 'error';
  useTilesCover('Preparando los efectos', !photo || noFace || noPerson ? false : faceG && faceHere === null ? null : mine(group), shownIds.filter((d) => aiFxPhotoThumbReady(photoKey, d.id)).length, shownIds.length);
  const choose = (id: string) => {
    if (!id) return store.updateClip(clip.id, { aiFx: undefined, keyframes: stripKeys(clip, ['aiFx.intensity']) });
    const d = aiFxDef(id)!;
    if (isFaceFx(id)) warmFaces();
    else ensurePeople(clip.type !== 'video').catch(() => {});
    store.updateClip(clip.id, { aiFx: { id, intensity: fx?.id === id ? fx.intensity : d.intensity, color: d.color } });
  };
  return (
    <>
      <div className="chips look-cats">
        {AI_FX_GROUPS.map(([id, label], i) => (
          <button key={id} className={`chip ${id === group ? 'active' : ''}`} onClick={() => setCat(i)}>
            {label}
          </button>
        ))}
      </div>
      <div className="look-grid ai-grid">
        <LookTile id="" name="Ninguno" active={!fx} onClick={() => choose('')} />
        {AI_FX.filter((d) => d.group === group).map((d) => (
          <LookTile
            key={d.id}
            id={d.id}
            name={d.name}
            thumb={tileOf(d.id, d.group)}
            active={fx?.id === d.id}
            onClick={() => choose(d.id)}
            badge={
              onDevice || isFaceFx(d.id) ? undefined : fx?.id === d.id && segState === 'loading' ? (
                <span className="look-dl ring" style={{ ['--p' as string]: `${Math.round(segPct * 100)}%` }} title="Descargando…" />
              ) : (
                <span className="look-dl" title="Se descarga una vez (gratis)">
                  <CloudDownload size={14} />
                </span>
              )
            }
          />
        ))}
      </div>
      {fx && faceFx && faceInfo.st === 'loading' && <p className="hint">Preparando la IA que encuentra las caras…</p>}
      {fx && faceFx && faceInfo.st === 'error' && <p className="hint text-danger">No se pudo cargar la IA de caras (¿sin conexión?).</p>}
      {fx && !faceFx && slow && segState === 'loading' && (
        <WorkLoader label={segPct > 0 && segPct < 1 ? 'Preparando la IA que encuentra a la persona…' : 'Buscando a la persona…'} progress={segPct > 0 && segPct < 1 ? segPct : undefined} onCancel={() => choose('')} />
      )}
      {fx && !faceFx && segState === 'error' && (
        <p className="hint text-danger">
          No se pudo cargar el modelo (¿sin conexión?).{' '}
          <button className="link" onClick={() => ensurePeople(clip.type !== 'video').catch(() => {})}>
            Reintentar
          </button>
        </p>
      )}
      {fx && def && (
        <Group title={`Efecto IA: ${def.name}`} clip={clip} paths={['aiFx.intensity']} onReset={() => choose('')}>
          <Prop clip={clip} path="aiFx.intensity" label="Intensidad" min={0} max={100} />
          {def.color && (
            <div className="ai-colors">
              {AI_FX_COLORS.map((c) => (
                <button key={c} className={`ai-color ${(fx.color ?? def.color) === c ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => store.updateClip(clip.id, { aiFx: { ...fx, color: c } })} />
              ))}
              <ColourButton className="ai-color custom" value={fx.color ?? def.color} onChange={(c) => store.updateClip(clip.id, { aiFx: { ...fx, color: c } })} />
            </div>
          )}
        </Group>
      )}
      <p className="hint">La IA encuentra a la persona en tu equipo (gratis y sin internet tras la primera descarga). En los vídeos lo hace en cada fotograma, en el visor y al exportar.</p>
    </>
  );
}

/* =================== shell =================== */

export type MainTab = 'video' | 'audio' | 'speed' | 'anim' | 'adjust' | 'filters' | 'effects' | 'aifx' | 'track' | 'retouch';
export type VideoTab = 'basic' | 'bg' | 'mask';
let lastMain: MainTab = 'video';
let lastVideo: VideoTab = 'basic';

/**
 * Properties of a video / photo / audio clip. On phones a tool can open just one part of it:
 * `only` shows a single tab (no tab bar) and `videoSub` picks Básico / Quitar fondo / Máscara.
 */
export default function MediaInspector({ clip, multi, only, videoSub }: { clip: MediaClip; multi?: number; only?: MainTab; videoSub?: VideoTab }) {
  const hasAudio = useEditor((s) => clipHasAudio(clip, s.media));
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId));
  const visual = clip.type !== 'audio';
  const tabs: [MainTab, string][] = [];
  if (visual) tabs.push(['video', clip.type === 'image' ? 'Imagen' : 'Vídeo']);
  if (hasAudio || clip.type === 'audio') tabs.push(['audio', 'Audio']);
  if (clip.type !== 'image') tabs.push(['speed', 'Velocidad']);
  // a photo has no time: no animation or tracking
  const photoMode = useEditor((s) => s.settings.mode === 'photo');
  if (visual) tabs.push(['filters', 'Filtros'], ['effects', 'Efectos'], ['aifx', 'Efectos IA'], ...(photoMode ? [] : ([['anim', 'Animación']] as [MainTab, string][])), ['adjust', 'Ajustar']);
  if (clip.type === 'image' && !multi) tabs.push(['retouch', 'Retoque']); // face, brushes, AI erase, upscale (pictures)
  if (canTrack(clip) && !photoMode) tabs.push(['track', 'Seguimiento']); // stickers / photos above the video can follow an object
  const [main, setMain] = useState<MainTab>(tabs.some((t) => t[0] === lastMain) ? lastMain : tabs[0][0]);
  const [vt0, setVt] = useState<VideoTab>(lastVideo);
  // several clips: only what makes sense for all of them (no background removal, mask or tools)
  const vt: VideoTab = multi ? 'basic' : (videoSub ?? vt0);
  const active = only ?? (tabs.some((t) => t[0] === main) ? main : tabs[0][0]);
  if (!only) lastMain = active;
  if (!multi && !videoSub) lastVideo = vt;
  const store = useEditor.getState();
  const keyCount = keyTimes(clip).length;

  return (
    <>
      <div className="main-tabs" hidden={!!only}>
        {tabs.map(([id, label]) => (
          <button key={id} className={active === id ? 'active' : ''} data-main-tab={id} onClick={() => setMain(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className={`panel-body insp-body ${multi ? 'multi' : ''}`}>
        {multi ? (
          <div className="multi-note">
            <b>{multi} clips seleccionados</b>
            <span className="hint">Lo que cambies aquí se aplica a todos. Se muestran los valores del primero.</span>
          </div>
        ) : clip.type !== 'compound' && keyCount === 0 ? null : (
        // the clip's name is already in the header above: here only what adds something
        <div className="hint insp-name">
          {clip.type === 'compound' ? ((clip.compound?.clips.length ?? 0) === 1 ? '1 clip dentro' : `${clip.compound?.clips.length ?? 0} clips dentro`) : `${keyCount} fotogramas clave`}
          {keyCount > 0 && (
            <button className="link" title="Quitar todos los fotogramas clave de este clip" onClick={() => store.clearKeys(clip.id)}>
              <Diamond size={11} /> quitar todos
            </button>
          )}
        </div>
        )}
        {clip.type === 'compound' && !multi && (
          <div className="btn-row mb10">
            <button className="btn small primary" onClick={() => store.enterCompound(clip.id)} title="Abre su propia línea de tiempo (también con doble clic en el clip)">
              <FolderInput size={13} /> Editar contenido
            </button>
            <button className="btn small" onClick={() => store.ungroupCompound(clip.id)} title="Separar de nuevo en los clips originales">
              <Ungroup size={13} /> Deshacer combinado
            </button>
          </div>
        )}

        {active === 'video' && (
          <>
            {!multi && !videoSub && (
              <SubTabs
                tabs={[
                  ['basic', 'Básico'],
                  ['bg', 'Quitar fondo'],
                  ['mask', 'Máscara'],
                ]}
                value={vt}
                onChange={setVt}
              />
            )}
            {vt === 'basic' && <VideoBasic clip={clip} multi={!!multi} />}
            {vt === 'bg' && <VideoBackground clip={clip} />}
            {vt === 'mask' && <VideoMask clip={clip} />}
          </>
        )}
        {active === 'audio' && <AudioTab clip={clip} />}
        {active === 'speed' && <SpeedTab clip={clip} />}
        {active === 'anim' && <AnimTab clip={clip} />}
        {active === 'adjust' && <AdjustTab clip={clip} />}
        {active === 'filters' && <FiltersTab clip={clip} />}
        {active === 'effects' && <EffectsTab clip={clip} />}
        {active === 'aifx' && <AiEffectsTab clip={clip} />}
        {active === 'track' && <TrackPanel clip={clip} />}
        {active === 'retouch' && <PhotoTools clip={clip} />}

        <div className="section" hidden={!!only}>
          {multi ? (
            <div className="btn-row">
              <button className="btn small" onClick={() => store.createCompound()} title="Juntarlos en un solo clip">
                <Combine size={13} /> Crear clip combinado
              </button>
              <button className="btn small" onClick={() => store.requestExport({ clipIds: store.selectedIds })}>
                <Download size={13} /> Exportar los {multi}
              </button>
            </div>
          ) : (
            <button className="btn small block" onClick={() => store.requestExport({ clipId: clip.id })}>
              <Download size={13} /> Exportar solo este clip
            </button>
          )}
        </div>
      </div>
    </>
  );
}

