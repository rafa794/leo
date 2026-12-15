import { create } from 'zustand';
import type { Adjustments, AudioFx, Clip, Ease, MediaClip, MediaItem, ProjectSettings, TextClip, TextStyle, Track, TrackKind, Transform } from '../types';
import { isMediaClip } from '../types';
import { uid } from '../lib/util';
import { isAudioKind, sourceDuration } from '../lib/timeline';
import * as kf from '../lib/keyframes';
import { applyAttributes, type AttrGroup } from '../lib/attributes';
import { attachedTo, followAttached, followMagnet, linkMode, pruneLinks, withLinked } from '../lib/links';

export const MAIN_TRACK = 'main';
const MIN_CLIP = 0.1;
export const MIN_ZOOM = 0.02; // px per second (3 h ≈ 216 px)
export const MAX_ZOOM = 400;

interface Snapshot {
  tracks: Track[];
  clips: Clip[];
  settings: ProjectSettings;
}

interface ExportRequest {
  /** a single clip (normal or compound) */
  clipId?: string;
  /** several selected clips, exported together */
  clipIds?: string[];
}

export interface AddMediaOptions {
  trackId?: string;
  start?: number;
  /** always on an overlay track (stickers), never on the main track */
  overlay?: boolean;
  /** overrides for the new clips (e.g. duration and scale for stickers) */
  patch?: Partial<MediaClip>;
  /** only the sound of a video, on an audio track (Música › Tu audio) — the same clip «Extraer audio» makes */
  audioOnly?: boolean;
}

/** A parent level saved while editing inside a clip combinado. */
export interface CompoundLevel {
  id: string; // the compound clip being edited
  tracks: Track[];
  clips: Clip[];
  past: Snapshot[];
  future: Snapshot[];
  time: number;
  selectedIds: string[];
}

/** Puts the edited inner timeline back into its compound clip. */
function closeLevel(level: CompoundLevel, inner: { tracks: Track[]; clips: Clip[] }): { tracks: Track[]; clips: Clip[] } {
  const c = level.clips.find((x) => x.id === level.id);
  if (!c || c.type !== 'compound' || !c.compound) return { tracks: level.tracks, clips: level.clips };
  const used = new Set(inner.clips.map((x) => x.trackId));
  const tracks = inner.tracks.filter((t) => used.has(t.id));
  const duration = inner.clips.reduce((m, x) => Math.max(m, x.start + x.duration), 0);
  if (!inner.clips.length || duration < MIN_CLIP) return normalizeSnapshot(level.tracks, level.clips.filter((x) => x.id !== c.id));
  const old = c.compound.duration;
  const available = Math.max(MIN_CLIP, (duration - c.trimStart) / c.speed);
  // if the clip showed everything until the end, it grows/shrinks with its content
  const showedAll = c.trimStart + c.duration * c.speed >= old - 1e-3;
  const next: MediaClip = {
    ...c,
    duration: showedAll ? available : Math.min(c.duration, available),
    compound: { ...c.compound, tracks, clips: inner.clips, duration },
  };
  return normalizeSnapshot(level.tracks, level.clips.map((x) => (x.id === c.id ? next : x)));
}

/** The whole project timeline, even while editing inside a clip combinado (for saving / exporting). */
export function getRootTimeline(): { tracks: Track[]; clips: Clip[] } {
  const s = useEditor.getState();
  let cur = { tracks: s.tracks, clips: s.clips };
  for (let i = s.compoundStack.length - 1; i >= 0; i--) cur = closeLevel(s.compoundStack[i], cur);
  return cur;
}

interface EditorState extends Snapshot {
  media: MediaItem[];
  time: number;
  playing: boolean;
  selectedIds: string[];
  clipboard: Clip[];
  /** what ⌘V pastes: timeline clips, or media items copied from the media bin */
  clipboardKind: 'clips' | 'media';
  mediaClipboard: string[];
  /** media bin selection (shared so keyboard shortcuts can use it) */
  mediaSelection: string[];
  /** last area the user clicked, so ⌘C / ⌘A act on the right thing */
  focusArea: 'media' | 'timeline';
  zoom: number; // px per second
  past: Snapshot[];
  future: Snapshot[];
  status: string | null;
  exportRequest: ExportRequest | null;
  /** clip combinado being edited (innermost last); empty = main timeline */
  compoundStack: CompoundLevel[];
  /** "Copiar atributos": the clip whose settings ⌥⌘V pastes */
  attrSource: MediaClip | null;

  // media
  addMedia: (item: MediaItem) => void;
  updateMedia: (id: string, patch: Partial<MediaItem>) => void;
  removeMedia: (id: string) => void;

  // history
  checkpoint: () => void;
  undo: () => void;
  redo: () => void;

  // clips
  addMediaClip: (mediaId: string, opts?: AddMediaOptions) => void;
  addMediaClips: (mediaIds: string[], opts?: AddMediaOptions) => void;
  createCompound: () => void;
  ungroupCompound: (id: string) => void;
  toggleMute: (ids: string[]) => void;
  extractAudio: (ids: string[]) => void;
  setAudioFx: (ids: string[], fx: AudioFx) => void;
  /** `placeholder`: the text is a sample that typing replaces */
  addText: (text?: string, style?: Partial<TextStyle>, anim?: TextClip['anim'], placeholder?: boolean) => void;
  /** `more` = update captions added moments ago (they arrive piece by piece): same track, same undo step */
  addCaptions: (items: { start: number; end: number; text: string; wordColors?: Record<string, string> }[], style?: Partial<TextStyle>, animation?: TextClip['animation'], more?: boolean) => void;
  removeCaptions: () => void;
  updateClip: (id: string, patch: Partial<MediaClip> | Partial<TextClip>, commit?: boolean) => void;
  /** change position/size at the playhead (sets a keyframe if the clip is animated) */
  setTransform: (id: string, patch: Partial<Transform>, commit?: boolean) => void;
  /** set numeric settings at the playhead ('adjust.temp', 'volume'…); keyframed ones get a keyframe */
  setValues: (id: string, values: Record<string, number>, commit?: boolean) => void;
  toggleKeys: (id: string, paths: string[]) => void;
  clearKeys: (id: string, paths?: string[]) => void;
  moveKeys: (id: string, from: number, to: number, commit?: boolean) => void;
  deleteKeysAt: (id: string, s: number) => void;
  /** Curve of the keyframe(s) at source time s, until the next one. */
  setKeyEase: (id: string, s: number, e: Ease | undefined) => void;
  /** replace a media clip by a computed version of it */
  editMedia: (id: string, fn: (c: MediaClip, time: number) => MediaClip, commit?: boolean) => void;
  /** like editMedia, for anything with keyframes (media clips and texts) */
  editKeyed: (id: string, fn: <C extends MediaClip | TextClip>(c: C, time: number) => C, commit?: boolean) => void;
  moveClip: (id: string, start: number, trackId: string) => void;
  /** Main track: puts a clip at position `index` (0 = first) and closes the gaps. One undo step. */
  reorderMain: (id: string, index: number) => void;
  normalize: () => void;
  splitAtPlayhead: () => void;
  /** lays the main track out in this order (one undo step; linked clips follow) */
  setMainOrder: (ids: string[]) => void;
  /** «Borrar lo de antes / después» (Q / W): cuts at the playhead and removes that side of the clip(s) there. Returns where the playhead should go. */
  trimAtPlayhead: (side: 'left' | 'right') => number | null;
  /** «Vincular» / «Desvincular» the selected clips (lib/links.ts) */
  linkSelected: () => void;
  unlinkSelected: () => void;
  /** select every clip that starts before / ends after the playhead (all rows) */
  selectFromPlayhead: (side: 'left' | 'right') => void;
  /** transition between this main-track clip and the next one (null = none); all = every cut of the main track */
  setTransition: (clipId: string, t: { id: string; duration: number } | null, all?: boolean) => void;
  deleteSelected: () => void;
  /** a whole edit of tracks + clips in one undo step (normalized: the main track stays magnetic) */
  applyEdit: (fn: (s: { tracks: Track[]; clips: Clip[] }) => { tracks: Track[]; clips: Clip[] }, select?: string[]) => void;
  copySelected: () => void;
  copyMedia: (ids: string[]) => void;
  paste: () => void;
  duplicateSelected: () => void;

  // tracks
  toggleTrack: (id: string, key: 'muted' | 'hidden' | 'magnet') => void;
  /** put a clip on a brand-new track (dragging it above the top track) */
  moveToNewTrack: (clipIds: string[]) => void;
  /** delete a track and everything on it */
  removeTrack: (id: string) => void;

  // misc
  select: (ids: string[], additive?: boolean) => void;
  setMediaSelection: (ids: string[]) => void;
  setFocusArea: (a: 'media' | 'timeline') => void;
  setTime: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setZoom: (z: number) => void;
  setSettings: (s: Partial<ProjectSettings>) => void;
  setStatus: (s: string | null) => void;
  requestExport: (req: ExportRequest | null) => void;
  enterCompound: (id: string) => void;
  exitCompound: (levels?: number) => void;
  copyAttributes: (id: string) => void;
  pasteAttributes: (ids: string[], groups: AttrGroup[]) => void;
}

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Montserrat',
  fontSize: 0.07,
  color: '#ffffff',
  bold: true,
  italic: false,
  strokeColor: '#000000',
  strokeWidth: 0.12,
  background: '',
  align: 'center',
  x: 0.5,
  y: 0.5,
  shadow: true,
  uppercase: false,
};

/** «Cambiar solo este subtítulo»: style edits on a caption stay on it instead of going to all of them */
export const useCaptionEdit = create<{ onlyThis: boolean }>(() => ({ onlyThis: false }));

const CAPTION_STYLE: Partial<TextStyle> = {
  fontSize: 0.055,
  y: 0.78,
  uppercase: true,
  strokeWidth: 0.16,
};

export const projectDuration = (clips: Clip[]) => clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);

const overlaps = (clips: Clip[], trackId: string, start: number, dur: number, exclude: Set<string>) =>
  clips.some(
    (c) => c.trackId === trackId && !exclude.has(c.id) && start < c.start + c.duration - 1e-6 && start + dur > c.start + 1e-6,
  );

const trackEnd = (clips: Clip[], trackId: string) =>
  clips.filter((c) => c.trackId === trackId).reduce((m, c) => Math.max(m, c.start + c.duration), 0);

/** Inserts a new track at the right place for its kind and returns it. */
function createTrack(tracks: Track[], kind: TrackKind): { tracks: Track[]; track: Track } {
  const track: Track = { id: uid(), kind, muted: false, hidden: false };
  const next = [...tracks];
  if (kind === 'text') next.unshift(track);
  else if (kind === 'audio') next.push(track);
  else {
    // overlay video track: just above the top-most video track
    const firstVideo = next.findIndex((t) => t.kind === 'video');
    next.splice(firstVideo < 0 ? 0 : firstVideo, 0, track);
  }
  return { tracks: next, track };
}

/** Is this clip sound (an audio clip or on an audio track)? Those never ride on main clips (`followAttached`). */
const audioIn = (tracks: Track[]) => (c: Clip) => c.type === 'audio' || tracks.find((t) => t.id === c.trackId)?.kind === 'audio';

/** Finds a track of the kind that is free in [start, start+dur), or creates a new one. */
function findOrCreateFreeTrack(tracks: Track[], clips: Clip[], kind: TrackKind, start: number, dur: number, exclude = new Set<string>()) {
  const candidates = tracks.filter((t) => t.kind === kind && t.id !== MAIN_TRACK);
  // search from the bottom-most (closest to main) for video, top for others
  const ordered = kind === 'video' ? [...candidates].reverse() : candidates;
  for (const t of ordered) if (!overlaps(clips, t.id, start, dur, exclude)) return { tracks, trackId: t.id };
  const { tracks: next, track } = createTrack(tracks, kind);
  return { tracks: next, trackId: track.id };
}

/** The main track's magnet is on unless switched off (`magnet: false`); other tracks are off unless switched on. */
export const mainMagnetic = (tracks: Track[]) => tracks.find((t) => t.id === MAIN_TRACK)?.magnet !== false;

/** Lays out the main track contiguously (magnetic, like CapCut) and removes empty secondary tracks. */
function normalizeSnapshot(tracks: Track[], clips: Clip[]): { tracks: Track[]; clips: Clip[] } {
  const magnetic = mainMagnetic(tracks);
  const main = clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => (magnetic ? a.start + a.duration / 2 - (b.start + b.duration / 2) : a.start - b.start));
  let t = 0;
  const mainMap = new Map<string, number>();
  for (const c of main) {
    // magnet off: gaps are kept, only overlaps are pushed to the right
    const at = magnetic ? t : Math.max(t, c.start);
    mainMap.set(c.id, at);
    t = at + c.duration;
  }
  // other tracks with the magnet on: no gaps between their clips (they start where their first clip is)
  for (const tr of tracks) {
    if (!tr.magnet || tr.id === MAIN_TRACK) continue;
    const list = clips.filter((c) => c.trackId === tr.id).sort((a, b) => a.start + a.duration / 2 - (b.start + b.duration / 2));
    let at = list.length ? Math.min(...list.map((c) => c.start)) : 0;
    for (const c of list) {
      mainMap.set(c.id, at);
      at += c.duration;
    }
  }
  let nextClips = clips.map((c) => (mainMap.has(c.id) && mainMap.get(c.id) !== c.start ? { ...c, start: mainMap.get(c.id)! } : c));
  // phone «textos y stickers siguen al clip»: what rides on a main clip the magnet moved goes with it
  nextClips = followAttached(clips, nextClips, audioIn(tracks));
  // linked clips on free tracks follow the clip the magnet moved (separated audio, sound effects…)
  const before = new Map(clips.filter((c) => mainMap.has(c.id) && c.link).map((c) => [c.id, c.start]));
  const followed = before.size ? followMagnet(nextClips, before) : nextClips;
  if (followed !== nextClips) {
    // a follower that now overlaps another clip on its row goes to a free row
    for (const c of followed) {
      const was = nextClips.find((x) => x.id === c.id)!;
      if (was === c) continue;
      const hit = followed.some((d) => d.id !== c.id && d.trackId === c.trackId && c.start < d.start + d.duration - 1e-6 && c.start + c.duration > d.start + 1e-6);
      if (!hit) continue;
      const kind = tracks.find((t) => t.id === c.trackId)?.kind ?? 'video';
      const r = findOrCreateFreeTrack(tracks, followed.filter((d) => d.id !== c.id), kind, c.start, c.duration);
      tracks = r.tracks;
      c.trackId = r.trackId;
    }
    nextClips = followed;
  }
  nextClips = pruneLinks(nextClips);
  const used = new Set(nextClips.map((c) => c.trackId));
  const nextTracks = tracks.filter((tr) => tr.id === MAIN_TRACK || used.has(tr.id));
  return { tracks: nextTracks, clips: nextClips };
}

/** Start value that makes normalize() insert a clip at position x of the main track. */
function mainInsertStart(clips: Clip[], x: number, dur: number) {
  const under = clips.find((c) => c.trackId === MAIN_TRACK && x >= c.start && x < c.start + c.duration);
  if (!under) return x;
  const center = under.start + under.duration / 2;
  return (x < center ? center - 0.001 : center + 0.001) - dur / 2;
}

function newMediaClip(media: MediaItem, trackId: string, start: number): MediaClip {
  return { ...clipDefaults(), type: media.kind, mediaId: media.id, trackId, start, duration: media.duration };
}

export const defaultAdjust = (): Adjustments => ({ temp: 0, tint: 0, saturation: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, vibrance: 0, fade: 0, vignette: 0, sharpen: 0, blur: 0 });

function clipDefaults(): Omit<MediaClip, 'type' | 'mediaId' | 'trackId' | 'start' | 'duration'> {
  return {
    id: uid(),
    trimStart: 0,
    speed: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    adjust: defaultAdjust(),
    removeBg: false,
  };
}

/** Places a media item on the timeline (pure). Returns the normalized result and the new clip. */
function placeMedia(tracks: Track[], clips: Clip[], m: MediaItem, opts: AddMediaOptions, time: number) {
  const kind: TrackKind = m.kind === 'audio' || opts.audioOnly ? 'audio' : 'video';
  let trackId = tracks.some((t) => t.id === opts.trackId && t.kind === kind) ? opts.trackId : undefined;
  if (opts.overlay && trackId === MAIN_TRACK) trackId = undefined;
  let start = opts.start;
  const mainEmpty = !clips.some((c) => c.trackId === MAIN_TRACK);
  const dur = opts.patch?.duration ?? m.duration;

  if (opts.overlay) {
    if (start === undefined) start = time;
  } else if (kind === 'video' && (start === undefined || mainEmpty) && !trackId) {
    trackId = MAIN_TRACK; // "+" button or first clip: append to the main track
    start = trackEnd(clips, MAIN_TRACK);
  }
  if (start === undefined) start = time;
  if (trackId === MAIN_TRACK) {
    // magnetic main track: dropping over a clip inserts before/after it depending on the side
    start = mainInsertStart(clips, start, dur);
  } else if (!trackId || overlaps(clips, trackId, start, dur, new Set())) {
    const r = findOrCreateFreeTrack(tracks, clips, kind, start, dur);
    tracks = r.tracks;
    trackId = r.trackId;
  }
  const clip: MediaClip = { ...newMediaClip(m, trackId, trackId === MAIN_TRACK ? start : Math.max(0, start)), ...(opts.audioOnly && m.kind === 'video' ? { type: 'audio' as const } : {}), ...opts.patch };
  return { ...normalizeSnapshot(tracks, [...clips, clip]), clipId: clip.id };
}

/** Removes every clip using a media item, also inside compound clips. */
function stripMedia(list: Clip[], mediaId: string): Clip[] {
  return list
    .filter((c) => !(isMediaClip(c) && c.mediaId === mediaId))
    .map((c) => (c.type === 'compound' && c.compound ? { ...c, compound: { ...c.compound, clips: stripMedia(c.compound.clips, mediaId) } } : c));
}

/* ---------- editing several clips at once ---------- */

let linkedIds: string[] | null = null;
let fromInspector = false;
/** While several clips are selected in the inspector, edits made THERE go to all of them. */
export function setLinkedEdit(ids: string[] | null) {
  linkedIds = ids && ids.length > 1 ? ids : null;
}
/** The user is working in the inspector (true) or somewhere else, e.g. the preview or the timeline (false). */
export function setEditingInInspector(on: boolean) {
  fromInspector = on;
}
const linkedNow = () => (fromInspector ? linkedIds : null);

// things that belong to each clip and are never copied
const OWN = new Set(['id', 'trackId', 'start', 'duration', 'trimStart', 'mediaId', 'type', 'compound', 'keyframes', 'reversedFrom', 'caption', 'text']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Settings (as dotted paths) that differ between two versions of a clip. */
function changedPaths(a: Record<string, unknown>, b: Record<string, unknown>, prefix = '', out: string[] = []) {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!prefix && OWN.has(k)) continue;
    const path = prefix + k;
    if (path === 'stab.data') continue;
    const x = a[k];
    const y = b[k];
    if (isObj(x) && isObj(y)) changedPaths(x, y, path + '.', out);
    else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(path);
  }
  return out;
}

/** Copy what changed from `before` → `after` (one clip) onto another clip. */
function copyChange(before: MediaClip, after: MediaClip, other: MediaClip, time: number, media: MediaItem[]): MediaClip {
  let out = other;
  const tRef = Math.min(after.start + after.duration - 1e-3, Math.max(after.start, time));
  // also settings changed through keyframes (e.g. the inspector set a keyframe on the first clip)
  const paths = new Set(changedPaths(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>));
  for (const p of Object.keys({ ...before.keyframes, ...after.keyframes })) if (JSON.stringify(before.keyframes?.[p]) !== JSON.stringify(after.keyframes?.[p])) paths.add(p);
  for (const path of paths) {
    const raw = path.split('.').reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), after);
    if (path === 'speed') {
      // same piece of its own video, at the new speed
      let dur = (out.duration * out.speed) / after.speed;
      const max = sourceDuration(out, media.find((m) => m.id === out.mediaId));
      if (isFinite(max)) dur = Math.min(dur, (max - out.trimStart) / after.speed);
      out = { ...out, speed: after.speed, duration: Math.max(MIN_CLIP, dur) };
    } else if (path === 'stab') {
      // turned on/off: each clip keeps (or gets) its own camera analysis
      out = { ...out, stab: after.stab ? { ...after.stab, data: out.stab?.data } : undefined };
    } else if (typeof raw === 'number' || (raw === undefined && (before.keyframes?.[path] || after.keyframes?.[path]))) {
      const now = kf.valueAt(after, path, tRef);
      const keys = out.keyframes?.[path];
      if (keys?.length) {
        // it's animated there: move its whole animation by the same amount
        const delta = now - kf.valueAt(before, path, tRef);
        out = { ...out, keyframes: { ...out.keyframes, [path]: keys.map((k) => ({ ...k, v: k.v + delta })) } };
      } else out = kf.withPath(out, path, now);
    } else out = kf.withPath(out, path, raw === undefined ? undefined : structuredClone(raw));
  }
  return out;
}

export const useEditor = create<EditorState>((set, get) => {
  const snapshot = (): Snapshot => {
    const { tracks, clips, settings } = get();
    return { tracks, clips, settings };
  };
  const checkpoint = () => set((s) => ({ past: [...s.past.slice(-99), snapshot()], future: [] }));
  const apply = (tracks: Track[], clips: Clip[]) => set(normalizeSnapshot(tracks, clips));

  return {
    media: [],
    tracks: [{ id: MAIN_TRACK, kind: 'video', muted: false, hidden: false }],
    clips: [],
    settings: { width: 1920, height: 1080, fps: 30, background: '#000000' },
    time: 0,
    playing: false,
    selectedIds: [],
    clipboard: [],
    compoundStack: [],
    attrSource: null,
    clipboardKind: 'clips',
    mediaClipboard: [],
    mediaSelection: [],
    focusArea: 'timeline',
    zoom: 60,
    past: [],
    future: [],
    status: null,
    exportRequest: null,

    addMedia: (item) => {
      set((s) => ({ media: [...s.media, item] }));
      // every sound gets its waves, wherever it comes from (import, voice-over, extracted, TTS, music…): one place
      if (item.hasAudio && !item.waveform?.length && item.file)
        void import('../lib/media')
          .then(({ loadWaveform }) => loadWaveform(item))
          .then((w) => w?.length && get().media.some((m) => m.id === item.id && !m.waveform?.length) && get().updateMedia(item.id, { waveform: w }))
          .catch(() => undefined);
    },
    updateMedia: (id, patch) => set((s) => ({ media: s.media.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),
    removeMedia: (id) => {
      checkpoint();
      const { tracks, clips } = get();
      apply(tracks, stripMedia(clips, id));
      set((s) => ({ media: s.media.filter((m) => m.id !== id) }));
    },

    checkpoint,
    undo: () => {
      const { past } = get();
      if (!past.length) return;
      const prev = past[past.length - 1];
      set((s) => ({ ...prev, past: s.past.slice(0, -1), future: [snapshot(), ...s.future], selectedIds: [] }));
    },
    redo: () => {
      const { future } = get();
      if (!future.length) return;
      const next = future[0];
      set((s) => ({ ...next, future: s.future.slice(1), past: [...s.past, snapshot()], selectedIds: [] }));
    },

    addMediaClip: (mediaId, opts = {}) => get().addMediaClips([mediaId], opts),

    addMediaClips: (mediaIds, opts = {}) => {
      // photo projects: the picture is the base, everything else is a layer on top of it
      if (get().settings.mode === 'photo' && get().clips.some((c) => c.trackId === MAIN_TRACK)) opts = { ...opts, overlay: true, start: 0 };
      const { media, time } = get();
      const items = mediaIds.map((id) => media.find((m) => m.id === id)).filter((m): m is MediaItem => !!m);
      if (!items.length) return;
      checkpoint();
      let { tracks, clips } = get();
      const added: string[] = [];
      // clips of the same kind are chained one after another, in order
      const chain: Record<string, { start: number; trackId: string } | undefined> = {};
      for (const m of items) {
        const kind = m.kind === 'audio' || opts.audioOnly ? 'audio' : 'video';
        const prev = chain[kind];
        const o = prev ? { ...opts, start: prev.start, trackId: prev.trackId } : opts;
        const r = placeMedia(tracks, clips, m, o, time);
        tracks = r.tracks;
        clips = r.clips;
        added.push(r.clipId);
        let placed = clips.find((c) => c.id === r.clipId)!;
        // photo editor: your own photo added on top lands at 60 % of the canvas, so its corners are easy to reach
        // (drawings from «Pincel» cover the canvas exactly and stay at 100 %; stickers have their own size)
        if (get().settings.mode === 'photo' && opts.overlay && m.kind === 'image' && !m.generated && !m.origin && !m.design && !m.animated && isMediaClip(placed)) {
          placed = { ...placed, transform: { ...placed.transform, scale: placed.transform.scale * 0.6 } };
          clips = clips.map((c) => (c.id === placed.id ? placed : c));
        }
        // "+" on videos keeps appending to the main track by itself
        if (!(kind === 'video' && opts.start === undefined && !opts.trackId && !opts.overlay)) chain[kind] = { start: placed.start + placed.duration, trackId: placed.trackId };
      }
      set({ tracks, clips, selectedIds: added, focusArea: 'timeline' });
      // the computer timeline fits everything after media is ADDED (only then: never after cuts, pastes, texts…)
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('orion:media-added'));
    },

    createCompound: () => {
      const { clips, tracks } = get();
      let { selectedIds } = get();
      let sel = clips.filter((c) => selectedIds.includes(c.id));
      if (!sel.length) return;
      // the main track is magnetic: clips in between the chosen ones go in too (a gap would lengthen the video)
      const mainSel = sel.filter((c) => c.trackId === MAIN_TRACK);
      if (mainSel.length) {
        const a = Math.min(...mainSel.map((c) => c.start));
        const b = Math.max(...mainSel.map((c) => c.start + c.duration));
        const between = clips.filter((c) => c.trackId === MAIN_TRACK && !selectedIds.includes(c.id) && c.start >= a - 1e-6 && c.start + c.duration <= b + 1e-6);
        if (between.length) {
          selectedIds = [...selectedIds, ...between.map((c) => c.id)];
          sel = clips.filter((c) => selectedIds.includes(c.id));
        }
      }
      checkpoint();
      const t0 = Math.min(...sel.map((c) => c.start));
      const t1 = Math.max(...sel.map((c) => c.start + c.duration));
      const used = new Set(sel.map((c) => c.trackId));
      const rest = clips.filter((c) => !selectedIds.includes(c.id));
      const allAudio = sel.every(isAudioKind);
      let destTracks = tracks;
      let trackId: string;
      if (allAudio) {
        const r = findOrCreateFreeTrack(tracks, rest, 'audio', t0, t1 - t0);
        destTracks = r.tracks;
        trackId = r.trackId;
      } else if (used.has(MAIN_TRACK)) {
        trackId = MAIN_TRACK;
      } else {
        const lowest = tracks.filter((t) => used.has(t.id) && t.kind === 'video').at(-1);
        if (lowest && !overlaps(rest, lowest.id, t0, t1 - t0, new Set())) trackId = lowest.id;
        else {
          const r = findOrCreateFreeTrack(tracks, rest, 'video', t0, t1 - t0);
          destTracks = r.tracks;
          trackId = r.trackId;
        }
      }
      const compound: MediaClip = {
        ...clipDefaults(),
        type: 'compound',
        mediaId: '',
        trackId,
        start: t0,
        duration: t1 - t0,
        compound: {
          kind: allAudio ? 'audio' : 'video',
          tracks: tracks.filter((t) => used.has(t.id)).map((t) => ({ ...t })),
          clips: sel.map((c) => ({ ...c, start: c.start - t0 })),
          duration: t1 - t0,
        },
      };
      apply(destTracks, [...rest, compound]);
      set({ selectedIds: [compound.id], status: 'Clip combinado creado' });
    },

    ungroupCompound: (id) => {
      const { clips } = get();
      const c = clips.find((x) => x.id === id);
      if (!c || c.type !== 'compound' || !c.compound) return;
      if (Math.abs(c.speed - 1) > 1e-6) {
        set({ status: 'Pon la velocidad a 1x para deshacer el clip combinado' });
        return;
      }
      checkpoint();
      let tracks = get().tracks;
      let rest = clips.filter((x) => x.id !== id);
      const offset = c.start - c.trimStart;
      const end = c.start + c.duration;
      const newIds: string[] = [];
      for (const ic of [...c.compound.clips].sort((a, b) => a.start - b.start)) {
        const s0 = ic.start + offset;
        const a = Math.max(s0, c.start);
        const b = Math.min(s0 + ic.duration, end);
        if (b - a < MIN_CLIP / 2) continue;
        const piece = { ...structuredClone(ic), id: uid(), start: a, duration: b - a } as Clip;
        if (isMediaClip(piece) && isMediaClip(ic)) {
          piece.trimStart = ic.trimStart + (a - s0) * ic.speed;
          piece.volume = ic.volume * c.volume;
          piece.muted = ic.muted || c.muted;
        }
        const innerKind = c.compound.tracks.find((t) => t.id === ic.trackId)?.kind ?? 'video';
        if (ic.trackId === MAIN_TRACK && c.trackId === MAIN_TRACK) piece.trackId = MAIN_TRACK;
        else {
          const r = findOrCreateFreeTrack(tracks, rest, innerKind, a, b - a);
          tracks = r.tracks;
          piece.trackId = r.trackId;
        }
        rest = [...rest, piece];
        newIds.push(piece.id);
      }
      apply(tracks, rest);
      set({ selectedIds: newIds });
    },

    toggleMute: (ids) => {
      const linked = linkedNow();
      if (linked && ids.some((i) => linked.includes(i))) ids = [...new Set([...ids, ...linked])];
      const { clips, tracks } = get();
      const targets = clips.filter((c): c is MediaClip => ids.includes(c.id) && isMediaClip(c));
      if (!targets.length) return;
      checkpoint();
      const mute = !targets.every((c) => c.muted);
      apply(
        tracks,
        clips.map((c) => (ids.includes(c.id) && isMediaClip(c) ? { ...c, muted: mute } : c)),
      );
      set({ status: mute ? 'Audio quitado' : 'Audio activado' });
    },

    extractAudio: (ids) => {
      let { clips, tracks } = get();
      const targets = clips.filter((c): c is MediaClip => ids.includes(c.id) && isMediaClip(c) && (c.type === 'video' || c.type === 'compound'));
      if (!targets.length) return;
      checkpoint();
      const added: string[] = [];
      for (const c of targets) {
        const r = findOrCreateFreeTrack(tracks, clips, 'audio', c.start, c.duration);
        tracks = r.tracks;
        const link = c.link ?? uid();
        const audio: MediaClip = {
          ...structuredClone(c),
          link,
          id: uid(),
          trackId: r.trackId,
          type: c.type === 'compound' ? 'compound' : 'audio',
          muted: false,
          removeBg: false,
        };
        if (audio.compound) audio.compound.kind = 'audio';
        clips = [...clips.map((x) => (x.id === c.id ? { ...x, muted: true, link } : x)), audio];
        added.push(audio.id);
      }
      apply(tracks, clips);
      set({ selectedIds: added, status: added.length > 1 ? `Audio de ${added.length} clips separado` : 'Audio separado en su propia pista (vinculado al vídeo)' });
    },

    setAudioFx: (ids, fx) => {
      const linked = linkedNow();
      if (linked && ids.some((i) => linked.includes(i))) ids = [...new Set([...ids, ...linked])];
      const { clips, tracks } = get();
      checkpoint();
      apply(
        tracks,
        clips.map((c) => (ids.includes(c.id) && isMediaClip(c) ? { ...c, audioFx: fx } : c)),
      );
    },

    addText: (text, style, anim, placeholder = text === undefined) => {
      const words = text ?? 'Escribe aquí';
      const { clips, time } = get();
      checkpoint();
      const dur = 3;
      const r = findOrCreateFreeTrack(get().tracks, clips, 'text', time, dur);
      const clip: TextClip = {
        id: uid(),
        type: 'text',
        trackId: r.trackId,
        start: time,
        duration: dur,
        text: words,
        style: { ...DEFAULT_TEXT_STYLE, ...style },
        animation: 'none',
        anim: anim ?? {}, // a plain text arrives still (you see it while you type); animations are in "Animaciones"
        ...(placeholder ? { placeholder: true } : {}),
      };
      apply(r.tracks, [...clips, clip]);
      set({ selectedIds: [clip.id] });
    },

    addCaptions: (items, style, animation = 'pop', more = false) => {
      if (!items.length) return;
      const { clips } = get();
      const prev = more ? clips.find((c) => c.type === 'text' && c.caption)?.trackId : undefined;
      if (!prev) checkpoint();
      const kept = clips.filter((c) => !(c.type === 'text' && c.caption));
      const { tracks, track } = prev ? { tracks: get().tracks, track: { id: prev } } : createTrack(get().tracks, 'text');
      const caps: TextClip[] = items.map((it) => ({
        id: uid(),
        type: 'text',
        trackId: track.id,
        start: it.start,
        duration: Math.max(MIN_CLIP, it.end - it.start),
        text: it.text,
        caption: true,
        style: { ...DEFAULT_TEXT_STYLE, ...CAPTION_STYLE, ...style, ...(it.wordColors ? { wordColors: it.wordColors } : {}) },
        animation,
      }));
      apply(tracks, [...kept, ...caps]);
    },

    removeCaptions: () => {
      checkpoint();
      const { tracks, clips } = get();
      apply(
        tracks,
        clips.filter((c) => !(c.type === 'text' && c.caption)),
      );
    },

    updateClip: (id, patch, commit = true) => {
      if (commit) checkpoint();
      const { tracks, clips } = get();
      const target = clips.find((c) => c.id === id);
      // Caption style edits apply to all captions so they stay consistent
      const applyToAll = target?.type === 'text' && target.caption && ('style' in patch || 'anim' in patch) && !useCaptionEdit.getState().onlyThis;
      let next = clips.map((c) => {
        if (c.id === id) return { ...c, ...patch } as Clip;
        if (applyToAll && c.type === 'text' && c.caption) {
          const p = patch as Partial<TextClip>;
          // style and animations are shared by all the captions
          // each caption keeps its own position-free extras: its keyword colours
          const shared = p.style ? (({ wordColors: _w, ...rest }) => rest)(p.style) : undefined;
          return { ...c, ...(shared ? { style: { ...c.style, ...shared } } : {}), ...(p.anim ? { anim: p.anim, animation: p.animation ?? c.animation } : {}) };
        }
        return c;
      });
      // several clips selected in the inspector: the same change goes to all of them
      const linked = linkedNow();
      if (linked?.includes(id) && target && isMediaClip(target)) {
        const after = next.find((c) => c.id === id) as MediaClip;
        const { time, media } = get();
        const needAnalysis: string[] = [];
        next = next.map((c) => {
          if (c.id === id || !linked.includes(c.id) || !isMediaClip(c)) return c;
          const out = copyChange(target, after, c, time, media);
          if (out.stab?.on && !out.stab.data && out.type === 'video' && !(c.stab && !c.stab.data)) needAnalysis.push(c.id);
          return out;
        });
        // turning the stabilizer on: measure each clip's own camera shake
        if (needAnalysis.length) queueMicrotask(() => import('../lib/stabilize').then((m) => needAnalysis.forEach((cid) => void m.analyzeClip(cid))));
      }
      apply(tracks, next);
    },

    editMedia: (id, fn, commit = true) => {
      const { clips, time } = get();
      const c = clips.find((x) => x.id === id);
      if (!c || !isMediaClip(c)) return;
      get().updateClip(id, fn(c, time), commit);
    },
    setTransform: (id, patch, commit = true) =>
      get().setValues(id, Object.fromEntries(Object.entries(patch).map(([k, v]) => [`transform.${k}`, v as number])), commit),
    editKeyed: (id, fn, commit = true) => {
      const { clips, time } = get();
      const c = clips.find((x) => x.id === id);
      if (!c || !(isMediaClip(c) || c.type === 'text')) return;
      get().updateClip(id, fn(c, time), commit);
    },
    setValues: (id, values, commit = true) => get().editKeyed(id, (c, t) => kf.setValues(c, t, values), commit),
    toggleKeys: (id, paths) =>
      get().editKeyed(id, (c, t) => (t >= c.start && t < c.start + c.duration ? kf.toggleKeys(c, t, paths) : c)),
    clearKeys: (id, paths) => get().editKeyed(id, (c, t) => kf.clearKeys(c, t >= c.start && t < c.start + c.duration ? t : c.start, paths)),
    moveKeys: (id, from, to, commit = true) => get().editKeyed(id, (c) => kf.moveKeys(c, from, to), commit),
    deleteKeysAt: (id, s) => get().editKeyed(id, (c) => kf.deleteKeysAt(c, s)),
    setKeyEase: (id, s, e) => get().editKeyed(id, (c) => kf.setEaseAt(c, s, e)),

    moveClip: (id, start, trackId) => {
      const { clips } = get();
      set({ clips: clips.map((c) => (c.id === id ? { ...c, start: Math.max(0, start), trackId } : c)) });
    },

    normalize: () => {
      const { tracks, clips } = get();
      apply(tracks, clips);
    },

    reorderMain: (id, index) => {
      const { tracks, clips } = get();
      const main = clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => a.start - b.start);
      const from = main.findIndex((c) => c.id === id);
      if (from < 0) return;
      const to = Math.max(0, Math.min(main.length - 1, index));
      if (to === from) return;
      checkpoint();
      const order = main.filter((c) => c.id !== id);
      order.splice(to, 0, main[from]);
      // lay them out in the new order; normalize() packs them without gaps
      const starts = new Map<string, number>();
      let t = 0;
      for (const c of order) {
        starts.set(c.id, t);
        t += c.duration;
      }
      // linked clips (separated audio…) follow their clip to its new place
      const before = new Map(clips.filter((c) => starts.has(c.id)).map((c) => [c.id, c.start]));
      apply(tracks, followAttached(clips, followMagnet(clips.map((c) => (starts.has(c.id) ? { ...c, start: starts.get(c.id)! } : c)), before), audioIn(tracks)));
    },

    setMainOrder: (ids) => {
      const { tracks, clips } = get();
      checkpoint();
      const byId = new Map(clips.map((c) => [c.id, c]));
      const starts = new Map<string, number>();
      let t = Math.min(...ids.map((id) => byId.get(id)?.start ?? 0));
      if (mainMagnetic(tracks)) t = 0;
      for (const id of ids) {
        const c = byId.get(id);
        if (!c) continue;
        starts.set(id, t);
        t += c.duration;
      }
      const before = new Map(clips.filter((c) => starts.has(c.id)).map((c) => [c.id, c.start]));
      apply(tracks, followAttached(clips, followMagnet(clips.map((c) => (starts.has(c.id) ? { ...c, start: starts.get(c.id)! } : c)), before), audioIn(tracks)));
    },

    splitAtPlayhead: () => {
      const { clips, time, selectedIds } = get();
      const under = clips.filter((c) => time > c.start + MIN_CLIP / 2 && time < c.start + c.duration - MIN_CLIP / 2);
      const selected = under.filter((c) => selectedIds.includes(c.id));
      const onMain = under.filter((c) => c.trackId === MAIN_TRACK);
      const base = selected.length ? selected : onMain.length ? onMain : under;
      const withL = withLinked(clips, base.map((c) => c.id));
      const list = under.filter((c) => withL.includes(c.id));
      if (!list.length) return;
      checkpoint();
      const newIds: string[] = [];
      const newLink = new Map<string, string>();
      let next = [...clips];
      for (const c of list) {
        const left = time - c.start;
        const a = { ...c, duration: left } as Clip;
        const b = { ...c, id: uid(), start: time, duration: c.duration - left } as Clip;
        if (c.link) {
          if (!newLink.has(c.link)) newLink.set(c.link, uid());
          b.link = newLink.get(c.link);
        }
        let pieces: Clip[] = [a, b];
        if (isMediaClip(c)) {
          (a as MediaClip).fadeOut = 0;
          (b as MediaClip).fadeIn = 0;
          delete (a as MediaClip).transition; // the transition stays at the original end (on the right piece)
          (b as MediaClip).trimStart = c.trimStart + left * c.speed;
          // each piece keeps only its own keyframes: the cut ends the animation of the other piece
          pieces = [kf.pruneKeys(a as MediaClip), kf.pruneKeys(b as MediaClip)];
        } else if (c.type === 'text') {
          // texts: the right piece remembers how much of the text came before it (its keyframes stay put)
          (b as TextClip).trimStart = (c.trimStart ?? 0) + left;
          pieces = [kf.pruneKeys(a as TextClip), kf.pruneKeys(b as TextClip)];
        }
        next = next.flatMap((x) => (x.id === c.id ? pieces : [x]));
        newIds.push(b.id);
      }
      apply(get().tracks, next);
      set({ selectedIds: newIds });
    },

    trimAtPlayhead: (side) => {
      const { clips, time, selectedIds, tracks } = get();
      const inside = (c: Clip) => time > c.start + MIN_CLIP / 2 && time < c.start + c.duration - MIN_CLIP / 2;
      const under = clips.filter(inside);
      const selected = under.filter((c) => selectedIds.includes(c.id));
      const onMain = under.filter((c) => c.trackId === MAIN_TRACK);
      const base = selected.length ? selected : onMain.length ? onMain : under;
      const ids = withLinked(clips, base.map((c) => c.id));
      const list = under.filter((c) => ids.includes(c.id));
      if (!list.length) {
        set({ status: 'Pon la aguja dentro de un clip' });
        return null;
      }
      checkpoint();
      let goTo = time;
      const next = clips.map((c) => {
        if (!list.includes(c)) return c;
        const left = time - c.start;
        if (side === 'right') {
          const n = { ...c, duration: left } as Clip;
          if (isMediaClip(n)) {
            n.fadeOut = Math.min(n.fadeOut, left / 2);
            n.fadeIn = Math.min(n.fadeIn, left / 2);
            return kf.pruneKeys(n);
          }
          return kf.pruneKeys(n as TextClip);
        }
        const n = { ...c, start: time, duration: c.duration - left } as Clip;
        if (isMediaClip(n) && isMediaClip(c)) {
          n.trimStart = c.trimStart + left * c.speed;
          n.fadeIn = Math.min(n.fadeIn, n.duration / 2);
          n.fadeOut = Math.min(n.fadeOut, n.duration / 2);
          return kf.pruneKeys(n);
        }
        (n as TextClip).trimStart = ((c as TextClip).trimStart ?? 0) + left;
        return kf.pruneKeys(n as TextClip);
      });
      apply(tracks, next);
      // left on the main track: the magnet closes the gap → the playhead goes to the new start of the clip
      const mainHit = mainMagnetic(tracks) ? list.find((c) => c.trackId === MAIN_TRACK) : undefined;
      if (side === 'left' && mainHit) goTo = get().clips.find((c) => c.id === mainHit.id)?.start ?? time;
      set({ selectedIds: list.filter((c) => base.includes(c)).map((c) => c.id), status: side === 'left' ? 'Borrado lo de antes de la aguja' : 'Borrado lo de después de la aguja' });
      return goTo;
    },

    linkSelected: () => {
      const { selectedIds, clips, tracks } = get();
      if (selectedIds.length < 2) {
        set({ status: 'Selecciona dos o más clips para vincularlos' });
        return;
      }
      checkpoint();
      const id = uid();
      apply(tracks, clips.map((c) => (selectedIds.includes(c.id) ? { ...c, link: id } : c)));
      set({ status: 'Clips vinculados: se mueven, se cortan y se borran juntos' });
    },

    unlinkSelected: () => {
      const { selectedIds, clips, tracks } = get();
      const ids = withLinked(clips, selectedIds);
      if (!clips.some((c) => ids.includes(c.id) && c.link)) return;
      checkpoint();
      apply(
        tracks,
        clips.map((c) => {
          if (!ids.includes(c.id) || !c.link) return c;
          const x = { ...c };
          delete x.link;
          return x;
        }),
      );
      set({ status: 'Clips desvinculados' });
    },

    selectFromPlayhead: (side) => {
      const { clips, time } = get();
      const ids = clips.filter((c) => (side === 'left' ? c.start < time - 1e-6 : c.start + c.duration > time + 1e-6)).map((c) => c.id);
      set({ selectedIds: ids, focusArea: 'timeline', status: ids.length ? `${ids.length} clip${ids.length === 1 ? '' : 's'} seleccionado${ids.length === 1 ? '' : 's'}` : null });
    },

    setTransition: (clipId, t, all = false) => {
      const { clips, tracks } = get();
      const main = clips.filter((c) => c.trackId === MAIN_TRACK).sort((a, b) => a.start - b.start);
      // every clip that has another one after it (the last clip has no cut after it)
      const targets = new Set(all ? main.slice(0, -1).map((c) => c.id) : [clipId]);
      checkpoint();
      apply(
        tracks,
        clips.map((c) => {
          if (!targets.has(c.id) || !isMediaClip(c)) return c;
          const n = { ...c } as MediaClip;
          if (t) n.transition = { ...t };
          else delete n.transition;
          return n;
        }),
      );
    },

    applyEdit: (fn, select) => {
      const { tracks, clips } = get();
      checkpoint();
      const r = fn({ tracks, clips });
      apply(r.tracks, r.clips);
      if (select) set({ selectedIds: select });
    },

    deleteSelected: () => {
      const { selectedIds, clips, tracks } = get();
      if (!selectedIds.length) return;
      const ids = [...withLinked(clips, selectedIds)];
      // phone «textos y stickers siguen al clip»: deleting a main clip deletes what rides on it
      if (linkMode.attach) for (const c of clips) if (c.trackId === MAIN_TRACK && selectedIds.includes(c.id)) ids.push(...attachedTo(clips, c, audioIn(tracks)).map((x) => x.id));
      checkpoint();
      apply(
        tracks,
        clips.filter((c) => !ids.includes(c.id)),
      );
      set({ selectedIds: [] });
    },

    copySelected: () => {
      const { selectedIds, clips } = get();
      const sel = clips.filter((c) => selectedIds.includes(c.id));
      if (sel.length) set({ clipboard: sel.map((c) => structuredClone(c)), clipboardKind: 'clips', status: `${sel.length} clip(s) copiado(s)` });
    },

    copyMedia: (ids) => {
      if (!ids.length) return;
      set({ mediaClipboard: ids, clipboardKind: 'media', status: `${ids.length} archivo(s) copiado(s): pulsa ⌘V para pegarlos en la línea de tiempo` });
    },

    paste: () => {
      const { clipboard, time, clipboardKind, mediaClipboard } = get();
      if (clipboardKind === 'media') {
        // media copied from the bin: insert at the playhead, one after another
        get().addMediaClips(mediaClipboard, { trackId: MAIN_TRACK, start: time });
        return;
      }
      if (!clipboard.length) return;
      checkpoint();
      let { tracks, clips } = get();
      const minStart = Math.min(...clipboard.map((c) => c.start));
      const newIds: string[] = [];
      for (const src of clipboard) {
        const start = time + (src.start - minStart);
        let trackId = tracks.some((t) => t.id === src.trackId) ? src.trackId : MAIN_TRACK;
        if (trackId !== MAIN_TRACK && overlaps(clips, trackId, start, src.duration, new Set())) {
          const kind = tracks.find((t) => t.id === trackId)!.kind;
          const r = findOrCreateFreeTrack(tracks, clips, kind, start, src.duration);
          tracks = r.tracks;
          trackId = r.trackId;
        }
        const c = { ...structuredClone(src), id: uid(), start, trackId } as Clip;
        // on the main track, pasting inserts the clip after the clip under the playhead
        if (trackId === MAIN_TRACK) {
          const under = clips.find((x) => x.trackId === MAIN_TRACK && start >= x.start && start < x.start + x.duration);
          c.start = under ? under.start + under.duration / 2 + 0.001 - c.duration / 2 : start;
        }
        clips = [...clips, c];
        newIds.push(c.id);
      }
      apply(tracks, clips);
      set({ selectedIds: newIds });
    },

    duplicateSelected: () => {
      const { selectedIds, clips } = get();
      const sel = clips.filter((c) => selectedIds.includes(c.id));
      if (!sel.length) return;
      const end = Math.max(...sel.map((c) => c.start + c.duration));
      set({ clipboard: sel.map((c) => structuredClone(c)), clipboardKind: 'clips', time: end });
      get().paste();
    },

    toggleTrack: (id, key) => {
      if (key === 'magnet') checkpoint();
      const { tracks, clips } = get();
      // the main track's magnet is on by default (undefined = on)
      const flip = (t: Track) => (key === 'magnet' && t.id === MAIN_TRACK ? { ...t, magnet: !mainMagnetic(tracks) } : { ...t, [key]: !t[key] });
      apply(tracks.map((t) => (t.id === id ? flip(t) : t)), clips);
    },
    moveToNewTrack: (clipIds) => {
      const { tracks, clips } = get();
      const list = clips.filter((x) => clipIds.includes(x.id));
      if (!list.length) return;
      const kindOf = (c: Clip): TrackKind => (isAudioKind(c) ? 'audio' : c.type === 'text' ? 'text' : 'video');
      const kind = kindOf(list[0]);
      if (list.some((c) => kindOf(c) !== kind)) {
        set({ status: 'Para crear una pista nueva, arrastra clips del mismo tipo (vídeo, audio o texto)' });
        return;
      }
      const sorted = [...list].sort((a, b) => a.start - b.start);
      if (sorted.some((c, i) => i > 0 && c.start < sorted[i - 1].start + sorted[i - 1].duration - 1e-3)) {
        set({ status: 'Esos clips se pisan en el tiempo: no caben juntos en una sola pista' });
        return;
      }
      const r = createTrack(tracks, kind);
      apply(r.tracks, clips.map((x) => (clipIds.includes(x.id) ? { ...x, trackId: r.track.id, start: Math.max(0, x.start) } : x)));
      set({ selectedIds: clipIds, status: 'Pista nueva creada' });
    },
    removeTrack: (id) => {
      if (id === MAIN_TRACK) return;
      checkpoint();
      const { tracks, clips } = get();
      apply(tracks.filter((t) => t.id !== id), clips.filter((c) => c.trackId !== id));
      set({ selectedIds: [] });
    },

    select: (ids, additive = false) =>
      set((s) => ({ selectedIds: additive ? Array.from(new Set([...s.selectedIds, ...ids])) : ids })),
    setMediaSelection: (ids) => set({ mediaSelection: ids }),
    setFocusArea: (focusArea) => {
      if (get().focusArea !== focusArea) set({ focusArea });
    },
    setTime: (t) => set({ time: Math.max(0, t) }),
    setPlaying: (p) => set({ playing: p }),
    setZoom: (z) => set({ zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) }),
    setSettings: (s) => {
      checkpoint();
      set((st) => ({ settings: { ...st.settings, ...s } }));
    },
    setStatus: (status) => set({ status }),
    requestExport: (exportRequest) => set({ exportRequest }),

    enterCompound: (id) => {
      const s = get();
      const c = s.clips.find((x) => x.id === id);
      if (!c || c.type !== 'compound' || !c.compound) return;
      const level: CompoundLevel = { id, tracks: s.tracks, clips: s.clips, past: s.past, future: s.future, time: s.time, selectedIds: s.selectedIds };
      let tracks = c.compound.tracks.map((t) => ({ ...t }));
      if (!tracks.some((t) => t.id === MAIN_TRACK)) tracks = [...tracks, { id: MAIN_TRACK, kind: 'video', muted: false, hidden: false }];
      const inside = s.time >= c.start && s.time < c.start + c.duration ? c.trimStart + (s.time - c.start) * c.speed : c.trimStart;
      set({
        compoundStack: [...s.compoundStack, level],
        ...normalizeSnapshot(tracks, c.compound.clips),
        past: [],
        future: [],
        selectedIds: [],
        time: Math.max(0, inside),
        playing: false,
        status: 'Editando el clip combinado · «Volver» para salir',
      });
    },

    exitCompound: (levels = 1) => {
      for (let i = 0; i < levels; i++) {
        const s = get();
        const level = s.compoundStack.at(-1);
        if (!level) return;
        const changed = s.past.length > 0;
        const back = closeLevel(level, { tracks: s.tracks, clips: s.clips });
        const c = level.clips.find((x) => x.id === level.id) as MediaClip | undefined;
        const local = s.time;
        const time = c ? Math.min(c.start + c.duration, Math.max(c.start, c.start + (local - c.trimStart) / c.speed)) : level.time;
        set({
          compoundStack: s.compoundStack.slice(0, -1),
          ...back,
          // one undo step in the parent brings back the clip as it was before entering
          past: changed ? [...level.past.slice(-99), { tracks: level.tracks, clips: level.clips, settings: s.settings }] : level.past,
          future: changed ? [] : level.future,
          selectedIds: back.clips.some((x) => x.id === level.id) ? [level.id] : [],
          time,
          playing: false,
          status: null,
        });
      }
    },

    copyAttributes: (id) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c || !isMediaClip(c)) return;
      set({ attrSource: structuredClone(c), status: 'Atributos copiados · selecciona otros clips y usa «Pegar atributos» (⌥⌘V)' });
    },

    pasteAttributes: (ids, groups) => {
      const src = get().attrSource;
      if (!src || !groups.length) return;
      checkpoint();
      const { clips, tracks, media } = get();
      let n = 0;
      const next = clips.map((c) => {
        if (!ids.includes(c.id) || !isMediaClip(c) || c.id === src.id) return c;
        n++;
        return applyAttributes(c, src, groups, media);
      });
      apply(tracks, next);
      set({ status: `Atributos pegados en ${n} clip${n === 1 ? '' : 's'}` });
    },
  };
});

export { trackEnd, overlaps, MIN_CLIP };
