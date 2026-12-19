import Joints from '../components/Joints';
import { partnersOf, setLinkMode } from '../lib/links';
import { beatTimes } from '../lib/videoTools';
import { BeatDots, Waveform } from '../components/Timeline';
import { openCoverPicker } from '../lib/cover';
import { useCompoundPicker } from './CompoundPicker';
import { compoundThumbAt } from '../lib/timeline';
import TimeReadout from '../components/TimeReadout';
import { prefs, setPrefs, usePrefs } from '../store/prefs';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';

/** The links sheet (audio, texts, selection mode), opened from the button next to Rehacer (MobileApp). */
export const useLinkSheet = create<{ open: boolean }>(() => ({ open: false }));
import { AudioWaveform, Check, Music, Paperclip, PenLine, Plus, Type, Volume2, VolumeX } from 'lucide-react';
import { MAIN_TRACK, projectDuration, useEditor } from '../store/editor';
import { player } from '../lib/player';
import { followPointer, tapTarget } from '../lib/pointer';
import { formatTime } from '../lib/util';
import { isMediaClip, type Clip, type KeyClip, type MediaClip, type Track } from '../types';
import { buzz } from '../components/Preview';
import ContextMenu, { type MenuState } from '../components/ContextMenu';
import { keyMenuItems } from '../components/keyMenu';
import { easeAt, srcTime, timelineTime, visibleKeyTimes } from '../lib/keyframes';

/**
 * Phone timeline (like the mobile editors people know): the playhead stays in the middle and the
 * timeline slides under it. Swipe = move through the video, pinch = zoom, tap = select,
 * the white handles of the selected clip = trim.
 */

const MIN_ZOOM = 8; // px per second
const MAX_ZOOM = 600;
const MIN_CLIP = 0.1;
const SNAP_PX = 12; // how close (on screen) an edge must get to stick to the playhead or another clip
const ROW_H = { main: 56, other: 34 };
const LONG_PRESS = 300; // ms holding a clip before it can be dragged (420 felt slow)
const TILE = 52; // reorder mode: one square per main-track clip
const TILE_GAP = 8;

/** The kinds of rows under the main track (phones): one row each, unfolded into real tracks when used. */
export type Cat = 'overlay' | 'audio' | 'text';
const CATS: Cat[] = ['overlay', 'text', 'audio'];

type Drag =
  | { kind: 'main'; id: string; x: number; rowLeft: number; index: number; order: Clip[] }
  | { kind: 'move'; id: string };

export default function MobileTimeline({ onAdd, onAddAudio, onAddText, onNatural, onSilence, focus }: { onAdd: () => void; onAddAudio: () => void; onAddText: () => void; onNatural?: (h: number) => void; onSilence?: () => void; focus?: Cat | null }) {
  const catOfDrag = useRef<Cat | null>(null); // the kind kept unfolded while a clip is dragged
  const clips = useEditor((s) => s.clips);
  const tracks = useEditor((s) => s.tracks);
  const media = useEditor((s) => s.media);
  const selectedIds = useEditor((s) => s.selectedIds);
  const playing = useEditor((s) => s.playing);
  const fps = useEditor((s) => s.settings.fps);
  const [zoom, setZoom] = useState(36);
  const [width, setWidth] = useState(360);
  const zoomSet = useRef(false); // the first zoom shows about 10 s (once the width is known)
  // the two switches above the timeline (persisted): audio follows its video · texts / stickers follow the main clip
  const audioLink = usePrefs((p) => p.audioLink);
  const attach = usePrefs((p) => p.attachToMain);
  useEffect(() => {
    // no cleanup: when the timeline remounts, an old instance's cleanup ran AFTER the new one's effect and turned the
    // switches off (texts stayed when deleting their clip). Computers set their own mode (components/Timeline.tsx).
    setLinkMode({ audio: audioLink, attach });
  });
  // selection mode: taps add / remove clips (holding a clip still drags it) → «Crear clip combinado»
  const multi = useCompoundPicker((s) => s.open);
  const links = useLinkSheet((s) => s.open);
  const setLinks = (open: boolean) => useLinkSheet.setState({ open });
  const scroller = useRef<HTMLDivElement>(null);
  const userScroll = useRef(false);
  const settle = useRef<number | null>(null);
  // pinch: the moment under the fingers stays under them while zooming (like on computers)
  const pinch = useRef<{ d0: number; z0: number; t: number } | null>(null);
  const zoomAt = useRef<{ t: number; vx: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const wrap = useRef<HTMLDivElement>(null);
  const tcFrames = usePrefs((p) => p.timecode === 'frames'); // phones: mm:ss unless Configuración asks for frames
  const press = useRef<{ timer: number; x: number; y: number; off: () => void } | null>(null);
  const swallowClick = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [keyMenu, setKeyMenu] = useState<MenuState | null>(null);

  // tell the editor how tall the rows are, so the timeline takes only that (and the preview gets the rest)
  const content = useRef<HTMLDivElement>(null);
  const extraH = useRef(0);
  const [up, setUp] = useState<{ h: number; base: number; bottom: number } | null>(null);
  useLayoutEffect(() => {
    const el = content.current;
    if (!el || !onNatural) return;
    const measure = () => onNatural([...el.children].reduce((m, c) => Math.max(m, (c as HTMLElement).offsetTop + (c as HTMLElement).offsetHeight), 0) + 14 - extraH.current);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  });

  /* ---- only what's near the screen exists (a video cut into hundreds of pieces) ---- */
  const [viewT, setViewT] = useState(0); // the moment it was drawn around; moves when the playhead gets far from it
  const viewTRef = useRef(0);
  const moveView = (t: number, z: number) => {
    if (Math.abs(t - viewTRef.current) * z < width * 0.75) return;
    viewTRef.current = t;
    setViewT(t);
  };
  const viewFrom = viewT - (width * 2) / zoom;
  const viewTo = viewT + (width * 2) / zoom;

  const pad = width / 2;
  const duration = projectDuration(clips);
  const total = Math.max(duration, 1);
  const mediaById = new Map(media.map((m) => [m.id, m]));
  // zoom out until the whole project fits in a quarter of the screen (hours included); short ones can get tiny
  const minZoom = Math.max(0.001, Math.min(MIN_ZOOM, (width * 0.25) / total));
  const mainTrack = tracks.find((t) => t.id === MAIN_TRACK);
  // «Portada» shows the cover made for this video, else the first picture of the video
  const coverImage = useEditor((s) => s.settings.coverImage);
  const firstMain = clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => a.start - b.start)[0];
  const coverThumb = firstMain && isMediaClip(firstMain) ? mediaById.get(firstMain.mediaId)?.thumbnails[0] : undefined;

  // keep the playhead (middle of the screen) on the current time while playing / after edits
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      if (!zoomSet.current && el.clientWidth > 0) {
        zoomSet.current = true;
        setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, el.clientWidth / 10)));
      }
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  // (outside React: while playing this runs on every frame, and re-rendering the whole timeline each time was slow)
  useLayoutEffect(() => {
    const follow = (t: number) => {
      const el = scroller.current;
      if (!el || userScroll.current) return;
      const target = t * zoom;
      if (Math.abs(el.scrollLeft - target) > 0.5) el.scrollLeft = target;
    };
    follow(useEditor.getState().time);
    return useEditor.subscribe((s, prev) => s.time !== prev.time && follow(s.time));
  }, [zoom, width]);

  /* ---- swipe = scrub ---- */
  // While a finger is on the timeline, it is scrubbing even when it rests a moment (it used to "let go" after 160 ms
  // still, and the preview stopped following when the finger moved again).
  const fingerDown = useRef(false);
  const settleLater = () => {
    if (settle.current) clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      if (fingerDown.current) return;
      userScroll.current = false;
      player.endScrub();
    }, 160);
  };
  const onScroll = () => {
    const el = scroller.current!;
    moveView(el.scrollLeft / zoom, zoom);
    if (press.current && userScroll.current) cancelPress();
    if (!userScroll.current) {
      if (!fingerDown.current) return;
      player.beginScrub();
      userScroll.current = true;
    }
    const t = Math.max(0, Math.min(total, el.scrollLeft / zoom));
    player.seek(t);
    // the momentum of a fling keeps scrolling after the finger leaves: stop "owning" the scroll when it settles
    settleLater();
  };
  const wheelStart = () => {
    if (useEditor.getState().playing) player.pause();
    if (!userScroll.current) player.beginScrub();
    userScroll.current = true;
  };
  const touchStart = (ev: React.TouchEvent) => {
    wheelStart(); // touching the timeline pauses, like other editors
    fingerDown.current = true;
    // the clip under the finger may leave the screen (and the page) while swiping: its touchend never reaches window
    const target = ev.target;
    const up = (e: TouchEvent) => {
      if (e.touches.length) return;
      fingerDown.current = false;
      window.removeEventListener('touchend', up);
      window.removeEventListener('touchcancel', up);
      target.removeEventListener('touchend', up as EventListener);
      target.removeEventListener('touchcancel', up as EventListener);
      if (userScroll.current) settleLater();
    };
    window.addEventListener('touchend', up);
    window.addEventListener('touchcancel', up);
    target.addEventListener('touchend', up as EventListener);
    target.addEventListener('touchcancel', up as EventListener);
  };

  /* ---- pinch = zoom (two fingers) · ctrl + wheel on a computer ---- */
  // The moment under the fingers (or the mouse) stays under them, and the playhead in the middle shows whatever lands
  // there. Before, the scroll offset stayed put in pixels while zooming, so the zoom seemed to come from anywhere.
  const viewX = (clientX: number) => clientX - scroller.current!.getBoundingClientRect().left;
  const timeAtView = (vx: number, z: number) => {
    const el = scroller.current!;
    return (el.scrollLeft + vx - el.clientWidth / 2) / z; // the content starts half a screen in (pad)
  };
  const wheelAnchor = useRef<{ t: number; vx: number; at: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d0: Math.hypot(a.x - b.x, a.y - b.y), z0: zoom, t: timeAtView(viewX((a.x + b.x) / 2), zoom) };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      zoomAt.current = { t: pinch.current.t, vx: viewX((a.x + b.x) / 2) }; // two fingers moving together also pan
      setZoom(Math.min(MAX_ZOOM, Math.max(minZoom, pinch.current.z0 * (d / Math.max(1, pinch.current.d0)))));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) {
      pinch.current = null;
      zoomAt.current = null;
    }
  };
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const minZoomRef = useRef(minZoom);
  minZoomRef.current = minZoom;
  useEffect(() => {
    const el = scroller.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      wheelStart();
      const vx = viewX(e.clientX);
      const w = wheelAnchor.current; // fast wheel events keep the first moment (no drift from rounding)
      const t = w && Math.abs(w.vx - vx) < 2 && performance.now() - w.at < 300 ? w.t : timeAtView(vx, zoomRef.current);
      wheelAnchor.current = { t, vx, at: performance.now() };
      zoomAt.current = { t, vx };
      setZoom((z) => Math.min(MAX_ZOOM, Math.max(minZoomRef.current, z * Math.exp(-e.deltaY * 0.01))));
      settleLater();
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  // after the new zoom is laid out: put the anchored moment back under the fingers (the playhead follows by scrolling)
  useLayoutEffect(() => {
    const a = zoomAt.current;
    const el = scroller.current;
    if (!a || !el) return;
    if (!pinch.current) zoomAt.current = null;
    el.scrollLeft = Math.max(0, pad + a.t * zoom - a.vx);
    const t = Math.max(0, Math.min(total, el.scrollLeft / zoom));
    if (userScroll.current) player.seek(t);
  }, [zoom]);
  useLayoutEffect(() => moveView(scroller.current!.scrollLeft / zoom, zoom), [zoom, width, clips]);

  /* ---- trim with the handles of the selected clip ---- */
  const startTrim = (e: React.PointerEvent, clip: Clip, side: 'l' | 'r') => {
    e.stopPropagation();
    e.preventDefault();
    const st = useEditor.getState();
    if (st.playing) player.pause();
    st.checkpoint();
    const o = { ...clip } as Clip;
    const x0 = e.clientX;
    const m = isMediaClip(o) ? mediaById.get(o.mediaId) : undefined;
    const maxSrc = isMediaClip(o) && o.type !== 'image' && m ? m.duration : Infinity;
    const main = o.trackId === MAIN_TRACK;
    const speed = isMediaClip(o) ? o.speed : 1;
    // magnets: the playhead always wins; then the start / end of what's on OTHER rows (texts, stickers,
    // audio, overlays…) and 0 s. Never the neighbour on the same row: its edge is where this clip already is.
    const playhead = st.time;
    const others = [0, ...st.clips.filter((c) => c.id !== o.id && c.trackId !== o.trackId).flatMap((c) => [c.start, c.start + c.duration]), ...beatTimes(st.clips.filter((c) => c.trackId !== o.trackId))];
    let stuck: number | null = null;
    const magnet = (t: number) => {
      let to: number | null = null;
      if (!prefs().magnet) return t;
      if (Math.abs(playhead - t) * zoom < SNAP_PX) to = playhead;
      else {
        const near = others.reduce((best, x) => (Math.abs(x - t) < Math.abs(best - t) ? x : best), Infinity);
        if (Math.abs(near - t) * zoom < SNAP_PX * 0.75) to = near;
      }
      if (to !== null && to !== stuck) buzz();
      stuck = to;
      return to ?? t;
    };
    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / zoom;
      const s = useEditor.getState();
      if (side === 'r') {
        const maxDur = isMediaClip(o) ? (maxSrc - o.trimStart) / speed : Infinity;
        const end = magnet(o.start + o.duration + dt);
        const dur = Math.min(maxDur, Math.max(MIN_CLIP, end - o.start));
        s.updateClip(o.id, { duration: dur }, false);
        player.showAt(o.start + dur - 1 / fps / 2); // the preview shows the frame where it ends
      } else {
        const trim = isMediaClip(o) ? o.trimStart : Infinity;
        let d = magnet(o.start + dt) - o.start;
        d = Math.max(d, -trim / speed, main ? -Infinity : -o.start);
        d = Math.min(d, o.duration - MIN_CLIP);
        // the left edge follows the finger; the main track closes any gap when you let go
        const patch: Record<string, number> = { duration: o.duration - d, start: o.start + d };
        if (isMediaClip(o)) patch.trimStart = o.trimStart + d * speed;
        else if (o.type === 'text') patch.trimStart = (o.trimStart ?? 0) + d; // its keyframes stay on the same moments
        useEditor.setState({ clips: s.clips.map((c) => (c.id === o.id ? ({ ...c, ...patch } as Clip) : c)) });
        player.showAt(o.start + d + 1e-4); // the preview shows the frame where it starts
      }
    };
    followPointer(move, () => {
      player.showAt(null);
      if (side === 'l' && main) {
        // back to its slot so it keeps its order; the magnet puts it right after the clip before it
        const cur = useEditor.getState().clips;
        useEditor.setState({ clips: cur.map((c) => (c.id === o.id ? { ...c, start: o.start } : c)) });
      }
      useEditor.getState().normalize();
    }, { cancel: true });
  };

  /* ---- keyframe diamonds of the selected clip: tap = go there + its menu (curve, delete), drag = move it ---- */
  const startKey = (e: React.PointerEvent, clip: KeyClip, t: number) => {
    e.stopPropagation(); // not a press on the clip, not a swipe of the timeline
    e.preventDefault();
    const st = useEditor.getState();
    if (st.playing) player.pause();
    const x0 = e.clientX;
    const target = e.currentTarget as HTMLElement;
    let from = t;
    let moved = false;
    const lo = clip.trimStart ?? 0;
    const hi = (clip.trimStart ?? 0) + clip.duration * ((clip as MediaClip).speed ?? 1) - 1e-3;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 6) return;
      if (!moved) useEditor.getState().checkpoint();
      moved = true;
      const cur = useEditor.getState().clips.find((c) => c.id === clip.id) as KeyClip | undefined;
      if (!cur) return;
      let tl = timelineTime(cur, t) + (ev.clientX - x0) / zoom;
      tl = Math.round(tl * fps) / fps; // whole frames
      const to = Math.min(hi, Math.max(lo, srcTime(cur, tl)));
      if (Math.abs(to - from) < 1e-6) return;
      useEditor.getState().moveKeys(clip.id, from, to, false);
      from = to;
      player.showAt(timelineTime(cur, to) + 1e-4); // the preview shows that moment while the timeline stays put
    };
    followPointer(move, () => {
      player.showAt(null);
      const cur = useEditor.getState().clips.find((c) => c.id === clip.id) as KeyClip | undefined;
      if (!cur) return;
      player.seek(timelineTime(cur, from) + 1e-4); // the playhead goes to the diamond
      if (moved) return;
      const r = target.getBoundingClientRect();
      setKeyMenu({ x: window.innerWidth / 2 - 130, y: r.bottom + 10, items: keyMenuItems(cur, from) });
    }, { cancel: true });
  };
  const keyMarks = (clip: KeyClip, sel: boolean) => {
    const times = visibleKeyTimes(clip);
    const out: React.ReactNode[] = [];
    let lastX = -Infinity;
    for (const t of times) {
      const x = (timelineTime(clip, t) - clip.start) * zoom;
      if (x - lastX < 8) continue; // recorded movements have many keys: skip the ones that would overlap
      lastX = x;
      out.push(
        <div
          key={t}
          className={`mt-kf ${easeAt(clip, t) ? 'eased' : ''}`}
          data-key-time={t}
          style={{ left: x }}
          onPointerDown={sel ? (e) => startKey(e, clip, t) : undefined}
          onClick={sel ? (e) => e.stopPropagation() : undefined}
          onTouchStart={sel ? (e) => e.stopPropagation() : undefined}
        />,
      );
    }
    return out;
  };

  /* ---- hold a clip = drag it: main track → reorder (squares, like other mobile editors); other rows → move in time ---- */
  const cancelPress = () => {
    if (!press.current) return;
    clearTimeout(press.current.timer);
    press.current.off();
    press.current = null;
  };
  const pressStart = (e: React.PointerEvent, clip: Clip) => {
    if (e.button > 0 || pointers.current.size > 1) return;
    cancelPress();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const touch = e.pointerType === 'touch';
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) cancelPress(); // it's a swipe, not a hold
    };
    const off = followPointer(move, cancelPress, { cancel: true });
    const timer = window.setTimeout(() => {
      off();
      press.current = null;
      startDrag(clip, x0, touch);
    }, LONG_PRESS);
    press.current = { timer, x: x0, y: y0, off };
  };

  const startDrag = (clip: Clip, x0: number, touch: boolean) => {
    const st = useEditor.getState();
    if (st.playing) player.pause();
    if (userScroll.current) player.endScrub();
    userScroll.current = false;
    buzz();
    swallowClick.current = true; // the finger lifting must not toggle the selection
    st.select([clip.id]);
    // while dragging, the finger must not scroll the timeline
    const block = (ev: TouchEvent) => ev.cancelable && ev.preventDefault();
    window.addEventListener('touchmove', block, { passive: false });

    let onMove: (x: number) => void;
    let onEnd: () => void;
    let raf = 0;
    if (clip.trackId === MAIN_TRACK) {
      const order = st.clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => a.start - b.start);
      const from = order.findIndex((c) => c.id === clip.id);
      let rowLeft = x0 - (from * (TILE + TILE_GAP) + TILE / 2);
      let x = x0;
      const indexAt = () => Math.max(0, Math.min(order.length - 1, Math.round((x - rowLeft - TILE / 2) / (TILE + TILE_GAP))));
      const show = () => setDrag({ kind: 'main', id: clip.id, x, rowLeft, index: indexAt(), order });
      show();
      // near the screen edges the row slides, so far-away positions can be reached
      const tick = () => {
        const r = wrap.current?.getBoundingClientRect();
        if (r) {
          const edge = 44;
          const first = rowLeft;
          const last = rowLeft + (order.length - 1) * (TILE + TILE_GAP) + TILE;
          if (x < r.left + edge && first < r.left + 16) rowLeft += 6;
          else if (x > r.right - edge && last > r.right - 16) rowLeft -= 6;
          show();
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      onMove = (nx) => {
        x = nx;
      };
      onEnd = () => {
        const to = indexAt();
        if (to !== from) {
          useEditor.getState().reorderMain(clip.id, to);
          buzz();
        }
      };
    } else {
      st.checkpoint();
      const o = { ...clip };
      const mates = partnersOf(st.clips, clip).filter((c) => c.trackId !== MAIN_TRACK);
      const playhead = st.time;
      const edges = [0, playhead, ...st.clips.filter((c) => c.id !== o.id).flatMap((c) => [c.start, c.start + c.duration]), ...beatTimes(st.clips.filter((c) => c.id !== o.id))];
      let stuck: number | null = null;
      setDrag({ kind: 'move', id: clip.id });
      onMove = (nx) => {
        let start = Math.max(0, o.start + (nx - x0) / zoom);
        // magnets: its start or its end sticks to the playhead / other clips' edges / 0 s
        let best: number | null = null;
        if (prefs().magnet) for (const t of edges) {
          for (const d of [t - start, t - (start + o.duration)]) if (Math.abs(d) * zoom < SNAP_PX && (best === null || Math.abs(d) < Math.abs(best))) best = d;
        }
        if (best !== null) start = Math.max(0, start + best);
        const key = best === null ? null : Math.round(start * 1000);
        if (key !== null && key !== stuck) buzz();
        stuck = key;
        useEditor.getState().moveClip(o.id, start, o.trackId);
        // linked clips (separated audio…) come along
        if (mates.length) {
          const d = start - o.start;
          useEditor.setState({ clips: useEditor.getState().clips.map((c) => (mates.some((m) => m.id === c.id) ? { ...c, start: Math.max(0, mates.find((m) => m.id === c.id)!.start + d) } : c)) });
        }
      };
      onEnd = () => useEditor.getState().normalize();
    }

    const pm = (ev: PointerEvent) => onMove(ev.clientX);
    const tm = (ev: TouchEvent) => ev.touches[0] && onMove(ev.touches[0].clientX);
    let stopPointer = () => {};
    const end = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('touchmove', block);
      window.removeEventListener('touchmove', tm);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', end);
      stopPointer();
      onEnd();
      setDrag(null);
      setTimeout(() => (swallowClick.current = false), 0);
    };
    if (touch) {
      window.addEventListener('touchmove', tm, { passive: false });
      window.addEventListener('touchend', end);
      window.addEventListener('touchcancel', end);
    } else stopPointer = followPointer(pm, end);
  };

  const select = (e: React.MouseEvent, clip: Clip) => {
    e.stopPropagation();
    if (swallowClick.current) return;
    const st = useEditor.getState();
    if (multi) return st.select(st.selectedIds.includes(clip.id) ? st.selectedIds.filter((i) => i !== clip.id) : [...st.selectedIds, clip.id]);
    st.select(st.selectedIds.length === 1 && st.selectedIds[0] === clip.id ? [] : [clip.id]);
  };

  /* ---- rows, like phone editors (Rafa, 16 dic 2026): the main track on top, then ONE row per kind (Superposición,
     Audio, Texto — stickers count as texts) holding all its clips. Selecting a clip of a kind (or opening its panel)
     unfolds that kind into its real tracks, front-most first; the other kinds become thin lines above the main track
     («here are texts you can't see right now»). Phones only: computers keep one row per track. ---- */
  const used = (t: Track) => t.id === MAIN_TRACK || clips.some((c) => c.trackId === t.id);
  const isSticker = (c: Clip) => {
    if (c.type !== 'image') return false;
    const m = mediaById.get((c as MediaClip).mediaId);
    return !!m && (!!m.origin || !!m.animated || !!m.design);
  };
  const catOf = (t: Track): Cat => {
    if (t.kind === 'audio') return 'audio';
    if (t.kind === 'text') return 'text';
    const own = clips.filter((c) => c.trackId === t.id);
    return own.length && own.every(isSticker) ? 'text' : 'overlay';
  };
  const others = tracks.filter((t) => t.id !== MAIN_TRACK && used(t)); // already front → back
  const byCat = (k: Cat) => others.filter((t) => catOf(t) === k);
  const selClip = selectedIds.length && !multi ? clips.find((c) => c.id === selectedIds[0]) : undefined;
  const selTrack = selClip && selClip.trackId !== MAIN_TRACK ? tracks.find((t) => t.id === selClip.trackId) : undefined;
  const open: Cat | null = drag?.kind === 'move' ? (catOfDrag.current ?? null) : selTrack ? catOf(selTrack) : (focus ?? null);
  // unfolded tracks beyond the first don't grow the timeline (it scrolls vertically instead of pushing the preview up)
  extraH.current = open ? Math.max(0, byCat(open).length - 1) * (ROW_H.other + 6) : 0;
  if (!open && up) setUp(null); // back to the main view: normal height again
  catOfDrag.current = open;
  const hints = open ? CATS.filter((k) => k !== open && byCat(k).length) : [];
  const HINT_H = 4;
  const HINT_GAP = 3;
  const mainTop = 28 + hints.length * (HINT_H + HINT_GAP) + 6; // where the main row starts (reorder squares, «+»)
  const hasAudio = byCat('audio').length > 0;
  const hasText = byCat('text').length > 0;

  /** The clips of a row to draw: near the screen, and when zoomed far out not two on the same few pixels. */
  const rowClips = (trackId: string | string[]) => {
    const ids = new Set(Array.isArray(trackId) ? trackId : [trackId]);
    let lastX = -Infinity;
    return clips.filter((c) => {
      if (!ids.has(c.trackId)) return false;
      if (selectedIds.includes(c.id) || drag?.id === c.id) return true;
      if (c.start > viewTo || c.start + c.duration < viewFrom) return false;
      const x = c.start * zoom;
      const w = c.duration * zoom;
      if (w < 3 && x >= lastX && x - lastX < 3) return false;
      lastX = x;
      return true;
    });
  };

  const clipBox = (clip: Clip, h: number) => {
    const sel = selectedIds.includes(clip.id);
    const left = pad + clip.start * zoom;
    const w = Math.max(4, clip.duration * zoom);
    const m = isMediaClip(clip) ? mediaById.get(clip.mediaId) : undefined;
    let body: React.ReactNode = null;
    if (w < 8) body = null; // too thin for a picture
    else if (clip.type === 'text') body = <span className="mt-label" translate="no">{clip.text}</span>;
    else if (m && (clip.type === 'video' || clip.type === 'image') && m.thumbnails.length) {
      const tw = h * (16 / 10);
      const n = Math.max(1, Math.ceil(w / tw));
      body = (
        <div className="mt-thumbs">
          {Array.from({ length: Math.min(n, 60) }, (_, i) => {
            const c = clip as MediaClip;
            const srcT = c.trimStart + ((i * tw) / zoom) * c.speed;
            const idx = clip.type === 'image' ? 0 : Math.min(m.thumbnails.length - 1, Math.max(0, Math.floor((srcT / Math.max(0.01, m.duration)) * m.thumbnails.length)));
            return <img key={i} src={m.thumbnails[idx]} style={{ width: tw }} alt="" draggable={false} />;
          })}
        </div>
      );
    } else if (clip.type === 'compound' && clip.compound && clip.compound.kind !== 'audio') {
      // a clip combinado: the pictures of what's inside it along its own time
      const tw = h * (16 / 10);
      const n = Math.max(1, Math.ceil(w / tw));
      const c = clip as MediaClip;
      body = (
        <div className="mt-thumbs">
          {Array.from({ length: Math.min(n, 60) }, (_, i) => {
            const src = compoundThumbAt(c.compound!, c.trimStart + ((i * tw) / zoom) * c.speed, mediaById);
            return src ? <img key={i} src={src} style={{ width: tw }} alt="" draggable={false} /> : <span key={i} className="thumb-gap" style={{ width: tw }} />;
          })}
        </div>
      );
    } else if (m && clip.type === 'audio') {
      // waveform + volume % in the label (no volume line: it can't be dragged on phones), extracted audio included
      const c = clip as MediaClip;
      const vol = c.muted ? 0 : c.volume;
      body = (
        <>
          {m.waveform?.length ? (
            <Waveform peaks={m.waveform} from={c.trimStart / Math.max(0.01, m.duration)} to={(c.trimStart + c.duration * c.speed) / Math.max(0.01, m.duration)} width={Math.min(w, 4000)} height={h * 2} gain={vol} />
          ) : null}
          <span className="mt-label" translate="no">
            {m.name}
            {Math.abs(vol - 1) > 0.005 ? ` · ${Math.round(vol * 100)} %` : ''}
          </span>
        </>
      );
    } else if (m) body = <span className="mt-label" translate="no">{m.name}</span>;
    return (
      <div
        key={clip.id}
        className={`mt-clip ${clip.type} ${sel ? (multi ? 'picked' : 'sel') : ''} ${drag?.id === clip.id ? 'lifted' : ''}`}
        data-clip={clip.id}
        style={{ left, width: w, height: h }}
        onClick={(e) => select(e, clip)}
        onPointerDown={(e) => pressStart(e, clip)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {body}
        {isMediaClip(clip) && clip.beats?.length ? <BeatDots clip={clip} px={zoom} /> : null}
        {clip.type !== 'text' && h >= ROW_H.main && (sel || w >= 24) && <span className="mt-dur">{clip.duration.toFixed(1)}s</span>}
        {(isMediaClip(clip) || clip.type === 'text') && clip.keyframes ? <div className={`mt-kfs ${sel ? 'on' : ''}`}>{keyMarks(clip as KeyClip, sel)}</div> : null}
        {sel && multi && <Check className="mt-check" size={14} strokeWidth={3} />}
        {sel && !multi && (
          <>
            <div className="mt-handle l" onPointerDown={(e) => startTrim(e, clip, 'l')} />
            <div className="mt-handle r" onPointerDown={(e) => startTrim(e, clip, 'r')} />
          </>
        )}
      </div>
    );
  };

  const ticks: number[] = [];
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 14400].find((s) => s * zoom >= 90) ?? 14400;
  ticks.push(0);
  for (let i = Math.max(1, Math.floor(viewFrom / step)); i * step <= Math.min(total + step, viewTo); i++) ticks.push(i * step);
  // a kind's own tracks (not the main view) can be pulled up over the preview without shrinking it; snaps to normal / up
  const upMax = () => Math.round(window.innerHeight * 0.75);
  const upOn = !!open && !!up;
  const startUp = (e: React.PointerEvent) => {
    const el = wrap.current;
    if (!el) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const y0 = e.clientY;
    const h0 = up ? up.h : r.height;
    const base = up ? up.base : r.height;
    const bottom = up ? up.bottom : window.innerHeight - r.bottom;
    const h = (ev: PointerEvent) => Math.max(base, Math.min(upMax() - bottom, h0 + (y0 - ev.clientY)));
    followPointer(
      (ev) => setUp({ h: h(ev), base, bottom }),
      (ev) => setUp(h(ev) > base + 40 && h(ev) > h0 - 40 ? { h: upMax() - bottom, base, bottom } : null),
      { cancel: true },
    );
  };
  const contentW = pad * 2 + total * zoom;
  const laneW = Math.max(160, total * zoom); // the add-lanes run to the end of the timeline (the clip that ends last)

  return (
    <div
      className={`mt-wrap ${drag?.kind === 'main' ? 'reordering' : ''} ${upOn ? 'up' : ''}`}
      ref={wrap}
      style={upOn && up ? { height: up.h, bottom: up.bottom } : undefined}
    >
      {open && (
        <div className="mt-grip" ref={tapTarget} title="Arrastra arriba para ver más pistas" onPointerDown={startUp}>
          <span />
        </div>
      )}
      <div className="mt-time">
        <TimeReadout frames={tcFrames} />
      </div>
      {links && (
        <>
          <div className="mt-sheet-bg" onClick={() => setLinks(false)} />
          <div className="mt-sheet">
            <button className="mt-sheet-row" onClick={() => setPrefs({ audioLink: !audioLink })}>
              <Music size={18} />
              <span>
                <b>Audio unido al vídeo</b>
                <small>{audioLink ? 'El audio separado se mueve y se borra con su vídeo' : 'El audio va libre'}</small>
              </span>
              <i className={`mt-toggle ${audioLink ? 'on' : ''}`} />
            </button>
            <button className="mt-sheet-row" onClick={() => setPrefs({ attachToMain: !attach })}>
              <Paperclip size={18} />
              <span>
                <b>Textos y stickers siguen al clip</b>
                <small>{attach ? 'Se mueven y se borran con el clip de abajo' : 'Se quedan donde están'}</small>
              </span>
              <i className={`mt-toggle ${attach ? 'on' : ''}`} />
            </button>
          </div>
        </>
      )}
      <div
        className="mt"
        ref={scroller}
        onScroll={onScroll}
        onTouchStart={touchStart}
        onWheel={(e) => !e.ctrlKey && wheelStart()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={() => !multi && useEditor.getState().select([])}
      >
        <div className="mt-content" ref={content} style={{ width: contentW }}>
          <div className="mt-ruler">
            {ticks.map((t) => (
              <span key={t} style={{ left: pad + t * zoom }}>
                {formatTime(t)}
              </span>
            ))}
          </div>
          {/* the kinds not unfolded right now: a thin line each, with a mark where their clips are */}
          {hints.map((k) => (
            <div key={k} className={`mt-hint ${k}`} style={{ height: HINT_H, marginTop: HINT_GAP }}>
              {rowClips(byCat(k).map((t) => t.id)).map((c) => (
                <i key={c.id} style={{ left: pad + c.start * zoom, width: Math.max(2, c.duration * zoom) }} />
              ))}
            </div>
          ))}
          {/* main track, with its mute button before 0 s */}
          <div className="mt-row main" style={{ height: ROW_H.main }}>
            {/* like other phone editors: plain mute · «Silencios» tool chip · «Portada» showing the cover frame */}
            <button
              className={`mt-side plain ${mainTrack?.muted ? 'on' : ''}`}
              style={{ left: pad - 174 }}
              onClick={(e) => {
                e.stopPropagation();
                useEditor.getState().toggleTrack(MAIN_TRACK, 'muted');
              }}
            >
              {mainTrack?.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
              <span>{mainTrack?.muted ? 'Activar sonido' : 'Silenciar'}</span>
            </button>
            {onSilence && (
              <button className="mt-side tool" style={{ left: pad - 116 }} title="Quitar silencios" onClick={(e) => (e.stopPropagation(), onSilence())}>
                <AudioWaveform size={18} />
                <span>Silencios</span>
              </button>
            )}
            <button
              className="mt-side cover"
              style={{ left: pad - 58, backgroundImage: coverImage || coverThumb ? `url(${coverImage ?? coverThumb})` : undefined }}
              title="Portada: elige cualquier fotograma o una foto, y añade texto y stickers"
              onClick={(e) => (e.stopPropagation(), openCoverPicker())}
            >
              <PenLine size={16} />
              <span>Portada</span>
            </button>
            {rowClips(MAIN_TRACK).map((c) => clipBox(c, ROW_H.main))}
            {/* the transition buttons only when nothing is selected: they'd sit on the selected clip's grips */}
            {!drag && !selectedIds.length && <Joints clips={clips} x={(t) => pad + t * zoom} size={26} from={viewFrom} to={viewTo} className="m" />}
            {!clips.some((c) => c.trackId === MAIN_TRACK) && (
              <button className="mt-empty" style={{ left: pad }} onClick={(e) => (e.stopPropagation(), onAdd())}>
                <Plus size={16} /> Añadir vídeos o fotos
              </button>
            )}
          </div>
          {CATS.filter((k) => byCat(k).length && (!open || open === k)).flatMap((k) =>
            open === k
              ? byCat(k).map((t) => (
                  <div key={t.id} className={`mt-row ${k} ${t.hidden ? 'hidden' : ''}`} style={{ height: ROW_H.other }}>
                    {rowClips(t.id).map((c) => clipBox(c, ROW_H.other))}
                  </div>
                ))
              : [
                  <div key={k} className={`mt-row ${k} ${byCat(k).every((t) => t.hidden) ? 'hidden' : ''}`} style={{ height: ROW_H.other }}>
                    {rowClips(byCat(k).map((t) => t.id)).map((c) => clipBox(c, ROW_H.other))}
                  </div>,
                ],
          )}
          {!hasAudio && (
            <div className="mt-row add" style={{ height: ROW_H.other }}>
              {/* the icon sits in a square before 0 s (outside the timeline), like other phone editors */}
              <button className="mt-lane-icon" style={{ left: pad - 46 }} title="Añadir audio" onClick={(e) => (e.stopPropagation(), onAddAudio())}>
                <Music size={16} />
              </button>
              <button className="mt-lane" style={{ left: pad, width: laneW }} onClick={(e) => (e.stopPropagation(), onAddAudio())}>
                <span className="lane-label">Añadir audio</span>
              </button>
            </div>
          )}
          {!hasText && (
            <div className="mt-row add" style={{ height: ROW_H.other }}>
              {/* the icon sits in a square before 0 s (outside the timeline), like other phone editors */}
              <button className="mt-lane-icon" style={{ left: pad - 46 }} title="Añadir texto" onClick={(e) => (e.stopPropagation(), onAddText())}>
                <Type size={16} />
              </button>
              <button className="mt-lane" style={{ left: pad, width: laneW }} onClick={(e) => (e.stopPropagation(), onAddText())}>
                <span className="lane-label">Añadir texto</span>
              </button>
            </div>
          )}
        </div>
      </div>
      {drag?.kind === 'main' && (
        <div className="mt-reorder" style={{ top: mainTop - 6, height: ROW_H.main + 12 }}>
          {(() => {
            const r = wrap.current?.getBoundingClientRect();
            const ox = r?.left ?? 0;
            const others = drag.order.filter((c) => c.id !== drag.id);
            return (
              <>
                {others.map((c, i) => {
                  const slot = i < drag.index ? i : i + 1; // room for the dragged clip at drag.index
                  const x = drag.rowLeft - ox + slot * (TILE + TILE_GAP);
                  if (x < -width || x > width * 2) return null;
                  const m = isMediaClip(c) ? mediaById.get(c.mediaId) : undefined;
                  return (
                    <div key={c.id} className="mt-tile" style={{ left: x, width: TILE, height: TILE }}>
                      {m?.thumbnails[0] && <img src={m.thumbnails[0]} alt="" draggable={false} />}
                    </div>
                  );
                })}
                {(() => {
                  const c = drag.order.find((x) => x.id === drag.id)!;
                  const m = isMediaClip(c) ? mediaById.get(c.mediaId) : undefined;
                  return (
                    <div className="mt-tile dragging" data-index={drag.index} style={{ left: drag.x - ox - TILE / 2, width: TILE, height: TILE }}>
                      {m?.thumbnails[0] && <img src={m.thumbnails[0]} alt="" draggable={false} />}
                    </div>
                  );
                })()}
              </>
            );
          })()}
        </div>
      )}
      <div className={`mt-playhead ${playing ? 'playing' : ''}`} />
      {keyMenu && <ContextMenu menu={keyMenu} onClose={() => setKeyMenu(null)} />}
      <button className="mt-plus" style={{ top: mainTop + (ROW_H.main - 40) / 2 }} title="Añadir vídeos o fotos al final" onClick={onAdd}>
        <Plus size={22} />
      </button>
    </div>
  );
}
