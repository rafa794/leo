import { useOpenCover } from '../lib/openCover';
import TimeReadout from './TimeReadout';
import { prefs, usePrefs } from '../store/prefs';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Camera, Expand, Maximize2, Minimize2, PanelLeft, PanelRight, Pause, Play, Scan, Shrink, SkipBack, StepBack, StepForward, SplitSquareHorizontal, X, ChevronsLeftRight } from 'lucide-react';
import { CropOverlay } from './photo/Crop';
import { BrushOverlay } from './photo/Brush';
import { RecolorOverlay } from './photo/Recolor';
import { photoMenu } from './photo/photoMenu';
import { baseClip, fixedOnViewer, usePhotoUi } from '../lib/photoEdit';
import ContextMenu, { type MenuState } from './ContextMenu';
import { frameToPhoto, usePhotoMode } from '../lib/photoMode';
import { useCompact, useLayout } from '../store/layout';
import { MAIN_TRACK, projectDuration, useEditor } from '../store/editor';
import { player, rotHandlePos } from '../lib/player';
import { clamp } from '../lib/util';
import { isMediaClip, type Clip, type MediaClip, type Transform } from '../types';
import type { HitBox } from '../lib/render';
import MaskOverlay, { useMaskEdit } from './MaskOverlay';
import { IntegrateCover } from './photo/Integrate';
import { UpscaleCover } from './PhotoTools';
import TrackOverlay from './TrackOverlay';
import { useDeviceTier } from '../lib/deviceTier';
import { animated, newRecording, recordValues, valueAt, type Recording } from '../lib/keyframes';
import { followPointer } from '../lib/pointer';

const STAGE_PAD = 14;
const HANDLE_CSS = 12; // corner handle size in screen pixels
// biggest canvas side: computers 8192 (only the on-screen part is drawn while zoomed, so it stays cheap), phones 4096
const MAX_BACKING = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches ? 4096 : 8192;
const MAX_VIEW_ZOOM = 8;
let lastCtrlWheel = 0; // Safari sends a pinch both ways: use one
const TWIST_SNAP = 1; // degrees around 0° / 90° / 180° where the trackpad twist sticks
/** a clip can be made up to 100× bigger (10 000 %); the Escala slider itself goes to 1200 % */
export const MAX_CLIP_SCALE = 100;
export const MAX_SCALE_SLIDER = 12;

type Pt = { x: number; y: number };

/** Phones and narrow windows (the mobile editor). */
const compactPreview = () => window.matchMedia?.('(max-width: 820px), (pointer: coarse)').matches ?? false;

/** A tiny vibration when something snaps into place or a button is touched (phones; ignored elsewhere). */
let lastBuzz = 0;
export const buzz = (ms = 8) => {
  if (!prefs().vibrate) return;
  const now = performance.now();
  if (now - lastBuzz < 60) return; // a tap that also snaps / undoes: one buzz, not two
  lastBuzz = now;
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* not available */
  }
};

/** Corner positions of a (possibly rotated) box. */
function corners(h: HitBox): Pt[] {
  const a = (h.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const dx = (sx * h.w) / 2;
    const dy = (sy * h.h) / 2;
    return { x: h.cx + dx * cos - dy * sin, y: h.cy + dx * sin + dy * cos };
  });
}

function inside(h: HitBox, p: Pt) {
  const a = (-h.rotation * Math.PI) / 180;
  const dx = p.x - h.cx;
  const dy = p.y - h.cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a);
  const ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= h.w / 2 && Math.abs(ly) <= h.h / 2;
}

/** Current "size" of a clip at the playhead: its scale (videos / photos / texts). */
const getSize = (c: Clip) => valueAt(c, isMediaClip(c) ? 'transform.scale' : 'style.scale', useEditor.getState().time);

function setSize(c: Clip, size: number, commit: boolean) {
  const st = useEditor.getState();
  if (isMediaClip(c)) st.setTransform(c.id, { scale: clamp(size, 0.05, MAX_CLIP_SCALE) }, commit);
  else st.setValues(c.id, { 'style.scale': clamp(size, 0.05, 20) }, commit); // "Escala" (keyframed if it has keys)
}

/**
 * While the video plays, dragging a clip RECORDS its movement as keyframes
 * (e.g. to follow a player with the "camera").
 */
function recordKey(clipId: string, patch: Partial<Transform>, rec: Recording) {
  const st = useEditor.getState();
  const c = st.clips.find((x) => x.id === clipId);
  if (!c || !isMediaClip(c) || st.time < c.start || st.time >= c.start + c.duration) return;
  const values = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`transform.${k}`, v as number]));
  st.updateClip(c.id, recordValues(c, st.time, values, rec), false);
}

/** Pick a color from the preview (chroma key): the next click on the viewer calls this. */
let colorPick: ((hex: string) => void) | null = null;
const pickListeners = new Set<() => void>();
export function startColorPick(cb: ((hex: string) => void) | null) {
  colorPick = cb;
  pickListeners.forEach((f) => f());
}
export const isPickingColor = () => !!colorPick;
export const onColorPickChange = (f: () => void) => (pickListeners.add(f), () => void pickListeners.delete(f));

/** Tap something in a clip's picture («Quitar fondo», Animal u objeto): cb gets the place, 0…1 of its whole source picture. */
let pointPick: { clipId: string; cb: (x: number, y: number) => void } | null = null;
export function startPointPick(clipId: string | null, cb?: (x: number, y: number) => void) {
  pointPick = clipId && cb ? { clipId, cb } : null;
  pickListeners.forEach((f) => f());
}
export const isPickingPoint = () => !!pointPick;
function pointIn(h: HitBox, c: MediaClip, p: { x: number; y: number }): [number, number] | null {
  const a = (-h.rotation * Math.PI) / 180;
  const dx = p.x - h.cx, dy = p.y - h.cy;
  let x = (dx * Math.cos(a) - dy * Math.sin(a)) / h.w + 0.5;
  let y = (dx * Math.sin(a) + dy * Math.cos(a)) / h.h + 0.5;
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  if (c.flipX) x = 1 - x;
  if (c.flipY) y = 1 - y;
  const cr = c.crop;
  return cr ? [cr.l + x * (1 - cr.l - cr.r), cr.t + y * (1 - cr.t - cr.b)] : [x, y];
}

/** The viewer. `bare` (phones) leaves out the controls row: the mobile editor has its own. */
export default function Preview({ bare = false }: { bare?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const settings = useEditor((s) => s.settings);
  const playing = useEditor((s) => s.playing);
  const duration = useEditor((s) => projectDuration(s.clips));
  const empty = useEditor((s) => s.clips.length === 0);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const openCover = useOpenCover(); // a photo project opening: its cover until the photo is drawn (lib/openCover.ts)
  const [cursor, setCursor] = useState('default');
  const layout = useLayout();
  const focus = !layout.leftOpen && !layout.rightOpen;
  const touch = useCompact();
  const photo = usePhotoMode();
  const photoTool = usePhotoUi((s) => (photo ? s.tool : null));
  const comparing = usePhotoUi((s) => photo && s.compare);
  const origUrl = useEditor((s) => {
    if (s.settings.mode !== 'photo') return '';
    const b = baseClip(s.clips);
    const m = b && (s.media.find((x) => x.id === b.orig) ?? s.media.find((x) => x.id === b.mediaId));
    return m?.url ?? '';
  });
  // before / after divider (Mejorar): only when the photo has an earlier picture to show
  const split = usePhotoUi((s) => (photo ? s.split : null));
  const hasBefore = useEditor((s) => {
    const b = s.settings.mode === 'photo' ? baseClip(s.clips) : undefined;
    return !!b?.orig && b.orig !== b.mediaId;
  });
  const splitOn = split != null && hasBefore && !comparing;
  // before / after: the two halves are ONE photo (Rafa, 24 Dec 2026) — moving and zooming act on both; nothing turns
  // it while the divider is up (his choice, 24 Dec 2026: no turning in the comparison) and no frame / turn handle shows
  const splitRef = useRef(false);
  splitRef.current = splitOn;
  useEffect(() => {
    if (splitOn) useEditor.getState().select([]);
  }, [splitOn]);
  // the original is placed like the photo itself (position, size, turn, flip: render.ts drawMedia), so both sides match
  // (its values at this moment, as render.ts draws it: a turn mid-gesture shows on both halves at once)
  const baseNow = useEditor((s) => (s.settings.mode === 'photo' ? baseClip(s.clips) : undefined));
  const nowT = useEditor((s) => s.time);
  const baseTr = baseNow && {
    ...baseNow.transform,
    x: valueAt(baseNow, 'transform.x', nowT),
    y: valueAt(baseNow, 'transform.y', nowT),
    scale: valueAt(baseNow, 'transform.scale', nowT),
    rotation: valueAt(baseNow, 'transform.rotation', nowT),
  };
  const baseFlip = useEditor((s) => {
    const b = s.settings.mode === 'photo' ? baseClip(s.clips) : undefined;
    return `${b?.flipX ? -1 : 1} ${b?.flipY ? -1 : 1}`;
  });
  const origAspect = useEditor((s) => {
    const b = s.settings.mode === 'photo' ? baseClip(s.clips) : undefined;
    const m = b && (s.media.find((x) => x.id === b.orig) ?? s.media.find((x) => x.id === b.mediaId));
    return m && m.width && m.height ? m.width / m.height : 0;
  });
  const cinema = layout.cinema && !bare;
  const time = useEditor((s) => s.time);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // "Vista completa": the controls hide after a moment without moving the mouse
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef(0);
  const wake = () => {
    if (!cinema) return;
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), 2200);
  };
  useEffect(() => {
    if (cinema) wake();
    else {
      clearTimeout(idleTimer.current);
      setIdle(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cinema]);
  const toPhoto = () => void frameToPhoto().catch((e) => useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo abrir el fotograma'));
  const openMenu = (e: React.MouseEvent) => {
    if (touch) return;
    e.preventDefault();
    if (photo && photoTool !== 'crop' && photoTool !== 'straighten' && photoTool !== 'brush' && photoTool !== 'replace') {
      // photo editor: what's under the pointer gets picked, with every photo action in the menu
      const canvas = canvasRef.current!;
      const r = canvas.getBoundingClientRect();
      const onCanvas = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      const hit = onCanvas ? boxAt(toCanvas(e)) : undefined;
      if (hit) useEditor.getState().select([hit.clipId]);
      setMenu({ x: e.clientX, y: e.clientY, items: photoMenu(hit?.clipId ?? null) });
      return;
    }
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        ...(!photo && !empty ? [{ label: 'Editar este fotograma como foto', icon: <Camera size={14} />, shortcut: '⇧F', onClick: toPhoto }] : []),
        { label: layout.cinema ? 'Salir de la vista completa' : 'Vista completa', icon: layout.cinema ? <Shrink size={14} /> : <Expand size={14} />, shortcut: 'F', onClick: () => layout.set({ cinema: !layout.cinema }) },
      ],
    });
  };

  // Fit the canvas inside the stage (never overlapping the controls or the timeline)
  useLayoutEffect(() => {
    const el = stageRef.current!;
    // while a phone panel is dragged (html.sheet-drag) the canvas is only scaled by CSS: a new size per pixel made a
    // new backing canvas + full redraw each frame (slow photo, Rafa 25 Dec 2026); the real size is set on release
    let base = { w: el.clientWidth, h: el.clientHeight };
    const measure = () => {
      el.style.removeProperty('--live-scale');
      base = { w: el.clientWidth, h: el.clientHeight };
      setStage(base);
    };
    const ro = new ResizeObserver(() => {
      if (!document.documentElement.classList.contains('sheet-drag')) return measure();
      const s = Math.min(el.clientWidth / Math.max(1, base.w), el.clientHeight / Math.max(1, base.h));
      el.style.setProperty('--live-scale', String(Math.min(1, s)));
    });
    ro.observe(el);
    window.addEventListener('sheet-drag-end', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('sheet-drag-end', measure);
    };
  }, []);
  const ar = settings.width / settings.height;
  const availW = Math.max(1, stage.w - STAGE_PAD * 2);
  const availH = Math.max(1, stage.h - STAGE_PAD * 2);
  const cssW = Math.max(1, Math.floor(Math.min(availW, availH * ar)));
  const cssH = Math.max(1, Math.floor(cssW / ar));
  // High: one canvas pixel per screen pixel (Retina included). Medium / low draw fewer pixels: smoother on modest
  // phones (Configuración → Calidad de la vista previa; "auto" = high on computers, medium on phones)
  const quality = usePrefs((p) => p.previewQuality);
  const tcFrames = usePrefs((p) => p.timecode !== 'seconds'); // Configuración → Código de tiempo
  // Automática: computers draw at full resolution; phones as much as THIS phone can take (measured on itself with
  // your videos, see lib/deviceTier.ts) — a Galaxy S22 gets its full screen resolution, a modest phone less
  const tier = useDeviceTier((s) => s.tier);
  const q = quality === 'auto' ? (!compactPreview() || tier === 'high' ? 'high' : 'medium') : quality;
  const dpr = q === 'high' ? window.devicePixelRatio || 1 : q === 'medium' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  // Zoom of the VIEW (pinch on the trackpad / ⌘ + wheel): a closer look (who has the ball across the pitch?) that
  // changes nothing in the project. The canvas is drawn with more pixels while zoomed (from the original video), so
  // it stays sharp; that size follows the zoom a moment after the gesture, not on every step.
  const [view, setView] = useState({ z: 1, x: 0, y: 0 });
  const [sharpZ, setSharpZ] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => setSharpZ(view.z), 150);
    return () => clearTimeout(t);
  }, [view.z]);
  const k = Math.min(dpr * sharpZ, MAX_BACKING / Math.max(cssW, cssH));
  const cw = Math.round(cssW * k);
  const ch = Math.round(cssH * k);
  /** canvas pixels per screen pixel, zoom included (handles keep the same size on screen) */
  const hk = k / view.z;
  const viewRef = useRef(view);
  const viewPending = useRef(0);
  if (!viewPending.current) viewRef.current = view;
  /** Pinch / pan steps arrive faster than frames: keep the newest in the ref and re-render once per frame. */
  const setViewSoon = (v: { z: number; x: number; y: number }) => {
    viewRef.current = v;
    if (viewPending.current) return;
    viewPending.current = requestAnimationFrame(() => {
      viewPending.current = 0;
      setView(viewRef.current);
    });
  };
  const clampView = (v: { z: number; x: number; y: number }) => {
    const z = clamp(v.z, 1, MAX_VIEW_ZOOM);
    const lx = (cssW * (z - 1)) / 2;
    const ly = (cssH * (z - 1)) / 2;
    return { z, x: clamp(v.x, -lx, lx), y: clamp(v.y, -ly, ly) };
  };
  const fitView = () => setView({ z: 1, x: 0, y: 0 });
  // a new format or window size starts from the whole picture
  useEffect(fitView, [cssW, cssH]);

  useEffect(() => {
    player.attach(canvasRef.current!);
    return () => player.detach();
  }, []);
  useEffect(() => {
    player.handlePx = HANDLE_CSS * hk;
    player.invalidate();
  }, [cw, ch, hk]);
  // zoomed in: only the part of the (big, sharp) canvas that is on screen gets drawn each frame, so playing at any
  // speed while pinching costs about the same as without zoom (it lagged drawing up to 4096 px per frame)
  useEffect(() => {
    if (view.z <= 1) player.visible = null;
    else {
      const sx = cw / cssW;
      const sy = ch / cssH;
      // the stage, seen from the untransformed canvas box (both centred), undoing translate + scale
      const lx = (d: number) => cssW / 2 + (d - view.x) / view.z;
      const ly = (d: number) => cssH / 2 + (d - view.y) / view.z;
      const x0 = Math.max(0, Math.floor(lx(-stage.w / 2) * sx) - 4);
      const x1 = Math.min(cw, Math.ceil(lx(stage.w / 2) * sx) + 4);
      const y0 = Math.max(0, Math.floor(ly(-stage.h / 2) * sy) - 4);
      const y1 = Math.min(ch, Math.ceil(ly(stage.h / 2) * sy) + 4);
      player.visible = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    }
    player.invalidate();
  }, [view, cw, ch, cssW, cssH, stage.w, stage.h]);

  const toCanvas = (ev: { clientX: number; clientY: number }): Pt => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const sx = canvas.width / rect.width;
    return { x: (ev.clientX - rect.left) * sx, y: (ev.clientY - rect.top) * sx };
  };

  /** Which selected box's corner (if any) is under the pointer (fingers get a bigger target). */
  const cornerAt = (p: Pt, finger = false) => {
    const sel = useEditor.getState().selectedIds;
    const r = HANDLE_CSS * hk * (finger ? 2.4 : 1);
    const fx = fixedOnViewer();
    for (const h of [...player.hits].reverse()) {
      if (!sel.includes(h.clipId) || fx.locked.has(h.clipId) || fx.still.has(h.clipId)) continue;
      const i = corners(h).findIndex((c) => Math.hypot(c.x - p.x, c.y - p.y) <= r);
      if (i >= 0) return { hit: h, corner: i };
    }
    return null;
  };
  // locked photo layers can't be picked (the click goes to what's under them)
  const boxAt = (p: Pt) => {
    const fx = fixedOnViewer();
    return [...player.hits].reverse().find((h) => !fx.locked.has(h.clipId) && inside(h, p));
  };
  /** The rotation handle of a selected video/photo under the pointer. */
  const rotAt = (p: Pt, finger = false) => {
    const s = useEditor.getState();
    const r = HANDLE_CSS * hk * (finger ? 2.4 : 1);
    const fx = fixedOnViewer();
    return [...player.hits].reverse().find((h) => {
      if (!s.selectedIds.includes(h.clipId) || fx.locked.has(h.clipId) || fx.still.has(h.clipId) || !s.clips.some((c) => c.id === h.clipId && isMediaClip(c))) return false;
      const q = rotHandlePos(h, player.handlePx, canvasRef.current!.width, canvasRef.current!.height);
      return Math.hypot(q.x - p.x, q.y - p.y) <= r;
    });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (e.buttons) return;
    if (colorPick) {
      if (cursor !== 'crosshair') setCursor('crosshair');
      return;
    }
    const p = toCanvas(e);
    const c = cornerAt(p);
    const b = c ? null : boxAt(p);
    const next = c ? (c.corner % 2 === 0 ? 'nwse-resize' : 'nesw-resize') : rotAt(p) ? 'grab' : b && !fixedOnViewer().still.has(b.clipId) ? 'move' : 'default';
    if (next !== cursor) setCursor(next);
  };

  /* ---- two fingers on the viewer: pinch = bigger / smaller, twist = rotate (phones) ---- */
  const touches = useRef(new Map<number, Pt>());
  const cancelDrag = useRef<(() => void) | null>(null);
  const startPinch = () => {
    const canvas = canvasRef.current!;
    const s = useEditor.getState();
    const [a, b] = [...touches.current.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const id = s.selectedIds.length === 1 ? s.selectedIds[0] : [...player.hits].reverse().find((h) => inside(h, mid))?.clipId;
    const clip = id && s.clips.find((c) => c.id === id);
    if (!clip) return;
    if (!splitRef.current) s.select([clip.id]);
    s.checkpoint();
    const size0 = getSize(clip);
    const rot0 = isMediaClip(clip) ? valueAt(clip, 'transform.rotation', s.time) : 0;
    const d0 = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const ang0 = Math.atan2(b.y - a.y, b.x - a.x);
    let snappedSize = false;
    let snappedRot = false;
    const move = (ev: PointerEvent) => {
      if (!touches.current.has(ev.pointerId)) return;
      touches.current.set(ev.pointerId, toCanvas(ev));
      if (touches.current.size < 2) return;
      const [p1, p2] = [...touches.current.values()];
      let size = (size0 * Math.hypot(p1.x - p2.x, p1.y - p2.y)) / d0;
      // a little magnet at 100 % (videos and photos), with a tap of the phone's vibration
      const atFull = isMediaClip(clip) && Math.abs(size - 1) < 0.04;
      if (atFull) size = 1;
      if (atFull && !snappedSize) buzz();
      snappedSize = atFull;
      const cur = useEditor.getState().clips.find((c) => c.id === clip.id);
      if (!cur) return;
      if (isMediaClip(cur)) {
        let r = rot0 + ((Math.atan2(p2.y - p1.y, p2.x - p1.x) - ang0) * 180) / Math.PI;
        r = ((((r + 180) % 360) + 360) % 360) - 180;
        const near = Math.round(r / 90) * 90;
        const atRight = Math.abs(r - near) < 5;
        if (atRight) r = near;
        if (atRight && !snappedRot) buzz();
        snappedRot = atRight;
        useEditor.getState().setTransform(cur.id, { scale: clamp(size, 0.05, MAX_CLIP_SCALE), rotation: splitRef.current ? rot0 : Math.round(r * 10) / 10 }, false);
      } else setSize(cur, size, false);
    };
    const end = (ev: PointerEvent) => {
      touches.current.delete(ev.pointerId);
      if (touches.current.size >= 2) return;
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', end);
      canvas.removeEventListener('pointercancel', end);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  };

  // Click to select, drag to move; drag a corner to make it bigger/smaller
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 1 && viewRef.current.z > 1) {
      // middle button: move around the zoomed view
      e.preventDefault();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const v0 = viewRef.current;
      followPointer((ev) => setView(clampRef.current({ z: v0.z, x: v0.x + ev.clientX - x0, y: v0.y + ev.clientY - y0 })));
      return;
    }
    if (e.button !== 0) return;
    useEditor.getState().setFocusArea('timeline');
    const canvas = canvasRef.current!;
    const p = toCanvas(e);
    const s = useEditor.getState();
    const finger = e.pointerType === 'touch' || e.pointerType === 'pen';
    if (e.pointerType === 'touch') {
      touches.current.set(e.pointerId, p);
      const forget = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        touches.current.delete(ev.pointerId);
        canvas.removeEventListener('pointerup', forget);
        canvas.removeEventListener('pointercancel', forget);
      };
      canvas.addEventListener('pointerup', forget);
      canvas.addEventListener('pointercancel', forget);
      // second finger: stop moving the clip and pinch it instead
      if (touches.current.size === 2) {
        cancelDrag.current?.();
        cancelDrag.current = null;
        startPinch();
        return;
      }
      if (touches.current.size > 2) return;
    }
    // chroma key color picker: read the pixel under the click (3×3 average)
    if (colorPick) {
      const d = canvas.getContext('2d')!.getImageData(Math.round(p.x) - 1, Math.round(p.y) - 1, 3, 3).data;
      const avg = [0, 1, 2].map((ch) => Math.round((d[ch] + d[ch + 4] + d[ch + 8] + d[ch + 12] + d[ch + 16] + d[ch + 20] + d[ch + 24] + d[ch + 28] + d[ch + 32]) / 9));
      const cb = colorPick;
      startColorPick(null);
      setCursor('default');
      cb('#' + avg.map((v) => v.toString(16).padStart(2, '0')).join(''));
      return;
    }
    if (pointPick) {
      const { clipId, cb } = pointPick;
      const h = player.hits.find((x) => x.clipId === clipId);
      const c = s.clips.find((x) => x.id === clipId);
      const at = h && c && isMediaClip(c) ? pointIn(h, c, p) : null;
      if (at) {
        startPointPick(null);
        setCursor('default');
        buzz();
        cb(at[0], at[1]);
      }
      return;
    }
    // rotation handle: turn around the center (snaps to 0/90/180°, ⇧ = steps of 15°)
    const rh = rotAt(p, finger);
    if (rh) {
      const clip = s.clips.find((c) => c.id === rh.clipId);
      if (!clip || !isMediaClip(clip)) return;
      canvas.setPointerCapture(e.pointerId);
      const a0 = Math.atan2(p.y - rh.cy, p.x - rh.cx);
      const r0 = valueAt(clip, 'transform.rotation', s.time);
      let moved = false;
      setCursor('grabbing');
      const move = (ev: PointerEvent) => {
        const q = toCanvas(ev);
        if (!moved) useEditor.getState().checkpoint();
        moved = true;
        let r = r0 + ((Math.atan2(q.y - rh.cy, q.x - rh.cx) - a0) * 180) / Math.PI;
        r = ((((r + 180) % 360) + 360) % 360) - 180;
        if (ev.shiftKey) r = Math.round(r / 15) * 15;
        else {
          const near = Math.round(r / 90) * 90;
          if (Math.abs(r - near) < 4) r = near;
        }
        useEditor.getState().setTransform(clip.id, { rotation: Math.round(r * 10) / 10 }, false);
      };
      followPointer(move, () => setCursor('grab'), { on: canvas, cancel: true });
      return;
    }
    const corner = cornerAt(p, finger);
    const hit = corner?.hit ?? boxAt(p);
    if (!hit) {
      s.select([]);
      return;
    }
    if (!corner && !splitRef.current) s.select([hit.clipId]);
    // the photo editor's base picture stays put (crop it to frame it)
    if (fixedOnViewer().still.has(hit.clipId)) return;
    const clip = s.clips.find((c) => c.id === hit.clipId)!;
    canvas.setPointerCapture(e.pointerId);
    let moved = false;
    let snapped = false;
    let last: Pt | null = null;
    let raf = 0;
    const rec = newRecording();
    const t0 = isMediaClip(clip) ? animated(clip, s.time).transform : null;

    /** new position/size for the pointer at q */
    const targetAt = (q: Pt): { media?: Partial<Transform>; text?: { x: number; y: number } } => {
      if (corner) {
        let size = (getSize0 * Math.hypot(q.x - hit.cx, q.y - hit.cy)) / d0;
        // magnet at 100 %: it sticks there until you pull a bit further
        const atFull = isMediaClip(clip) && Math.abs(size - 1) < 0.03;
        if (atFull) size = 1;
        if (atFull && !snapped) buzz();
        snapped = atFull;
        return isMediaClip(clip) ? { media: { scale: clamp(size, 0.05, MAX_CLIP_SCALE) } } : { text: undefined };
      }
      const dx = (q.x - p.x) / canvas.width;
      const dy = (q.y - p.y) / canvas.height;
      const start = t0 ? { x: t0.x, y: t0.y } : !isMediaClip(clip) ? { x: valueAt(clip, 'style.x', s.time), y: valueAt(clip, 'style.y', s.time) } : { x: 0, y: 0 };
      let nx = start.x + dx;
      let ny = start.y + dy;
      // snap to center (not while recording a movement: it would make it jumpy)
      if (!useEditor.getState().playing) {
        const center = isMediaClip(clip) ? 0 : 0.5;
        if (Math.abs(nx - center) < 0.01) nx = center;
        if (Math.abs(ny - center) < 0.01) ny = center;
      }
      return isMediaClip(clip) ? { media: { x: nx, y: ny } } : { text: { x: nx, y: ny } };
    };
    const getSize0 = getSize(clip);
    const d0 = Math.max(1, Math.hypot(p.x - hit.cx, p.y - hit.cy));

    const apply = (q: Pt) => {
      const st = useEditor.getState();
      const cur = st.clips.find((c) => c.id === clip.id);
      if (!cur) return;
      const v = targetAt(q);
      if (v.media) {
        if (st.playing) recordKey(cur.id, v.media, rec);
        else st.setTransform(cur.id, v.media, false);
      } else if (!isMediaClip(cur)) {
        if (corner) setSize(cur, (getSize0 * Math.hypot(q.x - hit.cx, q.y - hit.cy)) / d0, false);
        else if (v.text) st.setValues(cur.id, { 'style.x': v.text.x, 'style.y': v.text.y }, false);
      }
    };
    // while playing, keep recording even if the mouse stands still
    const tick = () => {
      if (last && useEditor.getState().playing) apply(last);
      raf = requestAnimationFrame(tick);
    };

    const move = (ev: PointerEvent) => {
      const q = toCanvas(ev);
      if (!moved && !corner && Math.hypot((q.x - p.x) / canvas.width, (q.y - p.y) / canvas.height) < 0.003) return;
      if (!moved) {
        useEditor.getState().checkpoint();
        if (isMediaClip(clip)) raf = requestAnimationFrame(tick);
      }
      moved = true;
      last = q;
      apply(q);
    };
    const done = () => {
      cancelAnimationFrame(raf);
      if (cancelDrag.current === cancel) cancelDrag.current = null;
    };
    const stop = followPointer(move, done, { on: canvas, cancel: true });
    const cancel = () => (stop(), done());
    cancelDrag.current = cancel;
  };

  // Over the preview: pinch on the trackpad / ⌘ (Ctrl) + wheel = zoom the VIEW towards the pointer; two fingers on
  // the trackpad / the wheel = move around while zoomed; ⌥ (Alt) + pinch / wheel = make the selected clip bigger or
  // smaller (that one changes the video).
  const zoomViewAt = (clientX: number, clientY: number, factor: number) => {
    const wrap = stageRef.current?.querySelector('.canvas-wrap') as HTMLElement | null;
    if (!wrap) return;
    const v = viewRef.current;
    const r = wrap.getBoundingClientRect();
    // the pointer, from the centre of the (untransformed) box; keep the point under it in place
    const px = clientX - (r.left + r.width / 2) + v.x;
    const py = clientY - (r.top + r.height / 2) + v.y;
    const z = clamp(v.z * factor, 1, MAX_VIEW_ZOOM);
    const f = z / v.z;
    setViewSoon(clampView({ z, x: px - (px - v.x) * f, y: py - (py - v.y) * f }));
  };
  const zoomRef = useRef(zoomViewAt);
  zoomRef.current = zoomViewAt;
  const clampRef = useRef(clampView);
  clampRef.current = clampView;
  const setViewSoonRef = useRef(setViewSoon);
  setViewSoonRef.current = setViewSoon;
  useEffect(() => {
    const el = stageRef.current!;
    let lastWheel = 0;
    const onWheel = (e: WheelEvent) => {
      if (compactPreview()) {
        if (!e.ctrlKey && !e.metaKey) return; // phones / narrow windows: as before (resizes the clip)
      } else if (!e.altKey) {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          lastCtrlWheel = performance.now();
          const pinch = e.ctrlKey && !e.metaKey;
          zoomRef.current(e.clientX, e.clientY, pinch ? Math.exp(-clamp(e.deltaY, -30, 30) * 0.012) : Math.exp(-clamp(e.deltaY, -50, 50) * 0.004));
        } else if (viewRef.current.z > 1) {
          const v = viewRef.current;
          setViewSoonRef.current(clampRef.current({ z: v.z, x: v.x - e.deltaX, y: v.y - e.deltaY }));
        }
        return;
      }
      e.preventDefault();
      const s = useEditor.getState();
      const canvas = canvasRef.current!;
      const rect = canvas.getBoundingClientRect();
      const sx = canvas.width / rect.width;
      const p = { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sx };
      const under = [...player.hits].reverse().find((h) => inside(h, p));
      let id = under && s.selectedIds.includes(under.clipId) ? under.clipId : player.hits.find((h) => s.selectedIds.includes(h.clipId))?.clipId;
      if (!id && under) {
        id = under.clipId;
        s.select([id]);
      }
      const clip = id && s.clips.find((c) => c.id === id);
      if (!clip) return;
      const now = performance.now();
      if (now - lastWheel > 600) s.checkpoint(); // one undo step per gesture
      lastWheel = now;
      // trackpad pinch (arrives as ctrl+wheel) gives many small deltas; a mouse wheel notch is ~100
      const pinch = e.ctrlKey && !e.metaKey;
      const factor = pinch ? Math.exp(-clamp(e.deltaY, -30, 30) * 0.01) : Math.exp(-clamp(e.deltaY, -50, 50) * 0.004);
      setSize(clip, getSize(clip) * factor, false);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Trackpad twist (two fingers turning): rotates the selected video / photo, sticking at 0°, 90°, 180°… (Mac app:
  // a native gesture; Safari: gesture events, which also bring its pinch). One undo step per gesture.
  useEffect(() => {
    let last = 0;
    let raw = 0;
    let snapped: number | null = null;
    const rotate = (deltaCw: number) => {
      const s = useEditor.getState();
      const clip = s.clips.find((c) => s.selectedIds.includes(c.id) && isMediaClip(c));
      if (!clip || !isMediaClip(clip) || !deltaCw) return;
      const now = performance.now();
      if (now - last > 500) {
        s.checkpoint();
        raw = valueAt(clip, 'transform.rotation', s.time);
        snapped = null;
      }
      last = now;
      raw += deltaCw;
      const k = Math.round(raw / 90) * 90;
      // a small magnet (±1°): it still finds 0° / 90°… but you can leave it to 1° (±4° jumped from 0 to 4.4°)
      let r = Math.abs(raw - k) < TWIST_SNAP ? k : raw;
      if (r === k && snapped !== k) buzz();
      snapped = r === k ? k : null;
      r = ((((r + 180) % 360) + 360) % 360) - 180; // −180…180, like the Girar slider
      s.setTransform(clip.id, { rotation: Math.round(r * 10) / 10 }, false);
    };
    const offNative = (window as unknown as { orionApp?: { onRotateGesture?: (cb: (deg: number) => void) => () => void } }).orionApp?.onRotateGesture?.((deg) => rotate(-deg));
    // Safari (web): gesture events
    const el = stageRef.current!;
    type GE = Event & { rotation: number; scale: number; clientX: number; clientY: number; altKey: boolean };
    let r0 = 0;
    let s0 = 1;
    const start = (e: Event) => {
      e.preventDefault();
      r0 = (e as GE).rotation;
      s0 = (e as GE).scale;
    };
    const change = (e: Event) => {
      e.preventDefault();
      const g = e as GE;
      rotate(g.rotation - r0);
      r0 = g.rotation;
      const f = g.scale / (s0 || 1);
      s0 = g.scale;
      // the pinch, unless the browser already sent it as ⌃ + wheel
      if (performance.now() - lastCtrlWheel > 150 && !compactPreview() && f !== 1) zoomRef.current(g.clientX, g.clientY, f);
    };
    el.addEventListener('gesturestart', start);
    el.addEventListener('gesturechange', change);
    return () => {
      offNative?.();
      el.removeEventListener('gesturestart', start);
      el.removeEventListener('gesturechange', change);
    };
  }, []);

  const step = (d: number) => player.seek(useEditor.getState().time + d / settings.fps);
  const beforeBox = (): React.CSSProperties | undefined => {
    if (!baseTr || !origAspect) return undefined;
    const fit = Math.min(cssW / origAspect, cssH) * baseTr.scale;
    const bw = fit * origAspect;
    const bh = fit;
    return {
      inset: 'auto', left: cssW / 2 + baseTr.x * cssW - bw / 2, top: cssH / 2 + baseTr.y * cssH - bh / 2, width: bw, height: bh, objectFit: 'fill',
      transform: `rotate(${baseTr.rotation}deg) scale(${baseFlip})`,
    };
  };
  // where the divider is: across the part of the (maybe zoomed) photo that is on screen, in stage pixels (sx) and in
  // the unzoomed box's own pixels (lx, for the clip of the original)
  const splitGeo = (() => {
    const z = view.z > 1 ? view.z : 1;
    const cx = stage.w / 2 + (view.z > 1 ? view.x : 0);
    const cy = stage.h / 2 + (view.z > 1 ? view.y : 0);
    const l = Math.max(0, cx - (cssW * z) / 2);
    const r = Math.min(stage.w, cx + (cssW * z) / 2);
    const t = Math.max(0, cy - (cssH * z) / 2);
    const b = Math.min(stage.h, cy + (cssH * z) / 2);
    const sx = l + (split ?? 0.5) * (r - l);
    return { l, r, t, b, sx, lx: (sx - cx) / z + cssW / 2 };
  })();

  return (
    <section className={`preview ${cinema && idle ? 'idle' : ''}`} onPointerMove={wake} onContextMenu={openMenu}>
      <div className="stage" ref={stageRef}>
        <div className={`canvas-wrap ${settings.bgStyle === 'transparent' ? 'see-through' : ''}`} style={{ width: cssW, height: cssH, transform: view.z > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.z})` : undefined }}>
          <canvas
            ref={canvasRef}
            width={cw}
            height={ch}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setCursor('default')}
            style={{ width: cssW, height: cssH, cursor }}
          />
          {openCover && <img className="open-cover" src={openCover} alt="" draggable={false} />}
          {/* the original inside the zoomed box: held «Comparar» and the divider show it with the same zoom and pan */}
          {(comparing || splitOn) && origUrl && (
            <div className="compare-box" style={splitOn ? { clipPath: `inset(0 ${Math.max(0, cssW - splitGeo.lx)}px 0 0)` } : undefined}>
              <img className="compare-img" src={origUrl} alt="" draggable={false} decoding="async" style={beforeBox()} />
            </div>
          )}
          <MaskOverlay k={cw / cssW} />
          <TrackOverlay />
          {(photo || compactPreview()) && <DeleteHandle k={cssW / cw} />}
        </div>
        {(photoTool === 'crop' || photoTool === 'straighten') && <CropOverlay />}
        {photoTool === 'brush' && <BrushOverlay />}
        {photoTool === 'replace' && <RecolorOverlay />}
        {photo && !bare && <IntegrateCover />}
        {photo && !bare && <QuickCover />}
        {splitOn && origUrl && <SplitHandle geo={splitGeo} />}
        {photo && !bare && !photoTool && !empty && (
          <button
            className={`compare-btn ${comparing ? 'on' : ''}`}
            title="Mantén pulsado para ver la foto original"
            data-testid="compare"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              usePhotoUi.setState({ compare: true });
            }}
            onPointerUp={() => usePhotoUi.setState({ compare: false })}
            onPointerCancel={() => usePhotoUi.setState({ compare: false })}
          >
            <SplitSquareHorizontal size={14} /> {comparing ? 'Original' : 'Comparar'}
          </button>
        )}
        {view.z > 1 && (
          <div className="view-zoom">
            <span>{`${Math.round(view.z * 100)} %`}</span>
            <button className="icon-btn" title="Ver el fotograma entero (la escala del vídeo no cambia)" onClick={fitView}>
              <Scan size={14} /> Ajustar
            </button>
          </div>
        )}
        {empty && !openCover && ( /* a new photo project opening: its cover, not the «add your videos» hint */
          <div className="empty-hint">
            <div>
              <div style={{ fontSize: 15, color: 'var(--text)', marginBottom: 6 }}>{touch ? 'Toca + para añadir tus vídeos' : 'Arrastra tus vídeos aquí para empezar'}</div>
              <div>{touch ? 'Elige tus vídeos, música o fotos' : 'Se añadirán a la biblioteca multimedia'}</div>
            </div>
          </div>
        )}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <div className="transport" hidden={bare}>
        {cinema && !photo && (
          <div
            className="cinema-scrub"
            title="Ir a este momento"
            onPointerDown={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const go = (x: number) => player.seek(clamp((x - r.left) / r.width, 0, 1) * duration);
              go(e.clientX);
              followPointer((ev) => go(ev.clientX));
            }}
          >
            <i style={{ width: `${duration ? (time / duration) * 100 : 0}%` }} />
          </div>
        )}
        <div className="left-side timecode">
          <TimeReadout frames={tcFrames} />
        </div>
        <div className="transport-center">
          <button className="icon-btn" title="Ir al inicio (Inicio)" onClick={() => player.seek(0)}>
            <SkipBack size={16} />
          </button>
          <button className="icon-btn" title="Fotograma anterior (←)" onClick={() => step(-1)}>
            <StepBack size={16} />
          </button>
          <button className="play-btn" title="Reproducir / pausa (Espacio)" onClick={() => player.toggle()}>
            {playing ? <Pause size={16} fill="#000" /> : <Play size={16} fill="#000" style={{ marginLeft: 2 }} />}
          </button>
          <button className="icon-btn" title="Fotograma siguiente (→)" onClick={() => step(1)}>
            <StepForward size={16} />
          </button>
          {!photo && !empty && (
            <button className="icon-btn frame-photo" title="Editar este fotograma como foto (⇧F)" data-testid="frame-to-photo" onClick={toPhoto}>
              <Camera size={16} />
            </button>
          )}
        </div>
        <div className="right-side">
          <span className="hint res">
            {settings.width}×{settings.height}
          </span>
          <button className={`icon-btn panel-toggle ${layout.leftOpen ? '' : 'dim'}`} title={layout.leftOpen ? 'Ocultar el panel de multimedia' : 'Mostrar el panel de multimedia'} onClick={() => layout.set({ leftOpen: !layout.leftOpen })}>
            <PanelLeft size={16} />
          </button>
          <button className={`icon-btn panel-toggle ${layout.rightOpen ? '' : 'dim'}`} title={layout.rightOpen ? 'Ocultar propiedades' : 'Mostrar propiedades'} onClick={() => layout.set({ rightOpen: !layout.rightOpen })}>
            <PanelRight size={16} />
          </button>
          {!cinema && (
            <button className="icon-btn" title={focus ? 'Volver a mostrar los paneles' : 'Ampliar el visor: oculta los paneles laterales'} onClick={layout.toggleFocus}>
              {focus ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          )}
          <button className="icon-btn" title={cinema ? 'Salir de la vista completa (F / Esc)' : 'Vista completa: solo el vídeo (F)'} data-testid="cinema" onClick={() => layout.set({ cinema: !layout.cinema })}>
            {cinema ? <Shrink size={16} /> : <Expand size={16} />}
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * The ✕ on the corner of a selected layer (photo above the picture, sticker, text…), like phone editors: one tap
 * deletes it. Follows the layer's box from the last drawn frame (player.hits).
 */
function DeleteHandle({ k }: { k: number }) {
  const sel = useEditor((s) => (s.selectedIds.length === 1 ? s.clips.find((c) => c.id === s.selectedIds[0]) : undefined));
  const playing = useEditor((s) => s.playing);
  const masking = useMaskEdit((s) => !!s.clipId);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const id = sel && sel.trackId !== MAIN_TRACK && sel.type !== 'audio' ? sel.id : null;
  useEffect(() => {
    if (!id) return setPos(null);
    let raf = 0;
    let last = '';
    const tick = () => {
      const h = player.hits.find((x) => x.clipId === id);
      let next: { x: number; y: number } | null = null;
      if (h) {
        const a = (h.rotation * Math.PI) / 180;
        const dx = -h.w / 2;
        const dy = -h.h / 2;
        next = { x: (h.cx + dx * Math.cos(a) - dy * Math.sin(a)) * k, y: (h.cy + dx * Math.sin(a) + dy * Math.cos(a)) * k };
      }
      const key = next ? `${Math.round(next.x)},${Math.round(next.y)}` : '';
      if (key !== last) {
        last = key;
        setPos(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [id, k]);
  if (!id || !pos || playing || masking) return null;
  return (
    <button
      className="layer-del"
      title="Eliminar"
      data-testid="layer-delete"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        useEditor.getState().deleteSelected();
      }}
    >
      <X size={14} />
    </button>
  );
}

/** Computers: the magic loading cover while a quick «Mejorar» runs on the selected picture (or the photo). */
function QuickCover() {
  const id = useEditor((s) => s.selectedIds[0] ?? s.clips.find((c) => c.trackId === MAIN_TRACK)?.id);
  return <UpscaleCover clipId={id} />;
}

/** The before / after divider's handle (drag it across the photo); «Antes» on its left, «Después» on its right. */
function SplitHandle({ geo }: { geo: { l: number; r: number; t: number; b: number; sx: number } }) {
  const g = useRef(geo);
  g.current = geo;
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    const { l, r } = g.current;
    usePhotoUi.setState({ split: clamp((e.clientX - box.left - l) / Math.max(1, r - l), 0, 1) });
  };
  return (
    <div
      className="compare-split"
      data-testid="compare-split"
      style={{ left: geo.sx, top: geo.t, height: Math.max(0, geo.b - geo.t) }}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && move(e)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="compare-split-line" />
      <span className="compare-split-knob">
        <ChevronsLeftRight size={16} />
      </span>
      {/* (a tag with no room beside the divider stays out instead of being cut by the photo's edge) */}
      {geo.sx - geo.l > 76 && <span className="compare-split-tag before">Antes</span>}
      {geo.r - geo.sx > 96 && <span className="compare-split-tag after">Después</span>}
    </div>
  );
}
