import { transitionWindows } from './transitions';
import type { AudioFx, Clip, MediaClip, MediaItem, Track } from '../types';
import { isMediaClip } from '../types';
import { valueAt } from './keyframes';

/** Volume envelope of one clip level, expressed in outer (timeline) time. */
interface Envelope {
  start: number;
  end: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  /** volume keyframes, as a function of outer (timeline) time */
  vol?: (t: number) => number;
}

/**
 * A playable leaf (a real video/audio/image clip) after resolving every compound clip
 * it lives in. Source time at timeline time t is `src0 + (t - t0) * rate`.
 */
export interface Leaf {
  key: string; // unique path, e.g. "compoundId/clipId"
  clip: MediaClip;
  t0: number;
  t1: number;
  /** when its picture is on screen: t0–t1 plus transitions at either end (the sound stays t0–t1) */
  v0: number;
  v1: number;
  src0: number;
  rate: number;
  envelopes: Envelope[];
  muted: boolean;
  hidden: boolean;
  fx: AudioFx;
}

interface Mapping {
  A: number; // outer time of local time B
  B: number;
  r: number; // local seconds per outer second
  w0: number; // visible window in outer time
  w1: number;
}

const toOuter = (m: Mapping, u: number) => m.A + (u - m.B) / m.r;

export function envelopeGain(e: Envelope, t: number) {
  let v = e.vol ? e.vol(t) : e.volume;
  if (e.fadeIn > 0 && t < e.start + e.fadeIn) v *= Math.max(0, (t - e.start) / e.fadeIn);
  if (e.fadeOut > 0 && t > e.end - e.fadeOut) v *= Math.max(0, (e.end - t) / e.fadeOut);
  return v;
}

export const leafGain = (l: Leaf, t: number) => l.envelopes.reduce((g, e) => g * envelopeGain(e, t), 1);

/** An envelope as the native mixer reads it (MixGain.java): volume keyframes sampled every 20 ms over [t0, t1]
 *  (linear in between, as the JS mix's setValueCurveAtTime does), so native needs no keyframe / easing code. */
export interface WireEnvelope {
  start: number;
  end: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  volT0?: number;
  volStep?: number;
  vol?: number[];
}

export const VOL_STEP = 0.02;

export function wireEnvelope(e: Envelope, t0: number, t1: number): WireEnvelope {
  const w: WireEnvelope = { start: e.start, end: e.end, volume: e.volume, fadeIn: e.fadeIn, fadeOut: e.fadeOut };
  if (e.vol) {
    const n = Math.max(2, Math.ceil((t1 - t0) / VOL_STEP) + 1);
    w.volT0 = t0;
    w.volStep = VOL_STEP;
    w.vol = Array.from({ length: n }, (_, k) => e.vol!(t0 + k * VOL_STEP));
  }
  return w;
}

/** Same maths as MixGain.java (the shared vectors in tests/vectors/mixGain.json keep the two equal). */
export function wireGain(e: WireEnvelope, t: number) {
  let v = e.volume;
  if (e.vol && e.volStep) {
    const x = Math.max(0, Math.min(e.vol.length - 1, (t - (e.volT0 ?? 0)) / e.volStep));
    const k = Math.min(e.vol.length - 2, Math.floor(x));
    v = k < 0 ? e.vol[0] : e.vol[k] + (e.vol[k + 1] - e.vol[k]) * (x - k);
  }
  if (e.fadeIn > 0 && t < e.start + e.fadeIn) v *= Math.max(0, (t - e.start) / e.fadeIn);
  if (e.fadeOut > 0 && t > e.end - e.fadeOut) v *= Math.max(0, (e.end - t) / e.fadeOut);
  return v;
}

export function flattenLeaves(
  clips: Clip[],
  tracks: Track[],
  path = '',
  // w0 = −∞: a clip can briefly sit below 0 s while its left edge is dragged (preview shows that frame)
  map: Mapping = { A: 0, B: 0, r: 1, w0: -Infinity, w1: Infinity },
  inherited: { envelopes: Envelope[]; muted: boolean; hidden: boolean; fx: AudioFx } = { envelopes: [], muted: false, hidden: false, fx: 'none' },
): Leaf[] {
  const out: Leaf[] = [];
  const tw = path ? null : transitionWindows(clips);
  for (const c of clips) {
    if (!isMediaClip(c)) continue;
    const track = tracks.find((t) => t.id === c.trackId);
    const t0 = Math.max(map.w0, toOuter(map, c.start));
    const t1 = Math.min(map.w1, toOuter(map, c.start + c.duration));
    if (t1 <= t0 + 1e-9) continue;
    const env: Envelope = { start: toOuter(map, c.start), end: toOuter(map, c.start + c.duration), volume: c.volume, fadeIn: c.fadeIn / map.r, fadeOut: c.fadeOut / map.r };
    if (c.keyframes?.volume?.length) {
      const m = map;
      env.vol = (t) => Math.max(0, valueAt(c, 'volume', m.B + (t - m.A) * m.r));
    }
    const ctx = {
      envelopes: [...inherited.envelopes, env],
      muted: inherited.muted || !!track?.muted || !!c.muted,
      hidden: inherited.hidden || !!track?.hidden,
      fx: inherited.fx !== 'none' ? inherited.fx : (c.audioFx ?? 'none'),
    };
    if (c.type === 'compound' && c.compound) {
      const inner: Mapping = {
        A: toOuter(map, c.start),
        B: c.trimStart,
        r: map.r * c.speed,
        w0: t0,
        w1: t1,
      };
      out.push(...flattenLeaves(c.compound.clips, c.compound.tracks, `${path}${c.id}/`, inner, ctx));
    } else {
      const u0 = map.B + (t0 - map.A) * map.r;
      // top-level main-track clips: the picture also shows during transitions at their edges
      const win = !path ? tw?.get(c.id) : undefined;
      out.push({
        key: path + c.id,
        clip: c,
        t0,
        t1,
        v0: t0 - (win?.pre?.h ?? 0),
        v1: t1 + (win?.post?.h ?? 0),
        src0: c.trimStart + (u0 - c.start) * c.speed,
        rate: map.r * c.speed,
        ...ctx,
      });
    }
  }
  return out;
}

/**
 * Which shared <video>/<audio> each leaf plays through (leaf key → slot). A clip cut into hundreds of pieces must not
 * open a hardware decoder per piece: pieces of the same file take turns on up to 3 elements (one playing, two getting
 * ready at their next piece). Leaves that overlap in time always get different slots.
 */
export const SLOTS = 3;
export function assignSlots(leaves: Leaf[]): Map<string, string> {
  const out = new Map<string, string>();
  const ends = new Map<string, number[]>(); // per file: when each of its slots is free again
  for (const l of [...leaves].sort((a, b) => a.v0 - b.v0)) {
    if (l.clip.type === 'image') continue;
    const group = `${l.clip.type}|${l.clip.mediaId}`;
    let e = ends.get(group);
    if (!e) ends.set(group, (e = []));
    // the one free for longest; a new one while there are fewer than SLOTS, or when all are busy
    let i = e.indexOf(Math.min(...e));
    if (e.length < SLOTS || e[i] > l.v0 + 1e-6) i = e.length;
    e[i] = l.v1;
    out.set(l.key, `${group}|${i}`);
  }
  return out;
}

/**
 * The leaf each slot serves at this time: the one on screen, else the next one coming, else the last one gone.
 * At most `maxVideos` videos stay open (those on screen always do). `open` = is this slot's element already there.
 */
export function slotOwners(leaves: Leaf[], slots: Map<string, string>, time: number, maxVideos: number, open: (slot: string) => boolean): Map<string, Leaf> {
  const best = new Map<string, { leaf: Leaf; far: number }>();
  for (const leaf of leaves) {
    const slot = slots.get(leaf.key);
    if (!slot) continue;
    const has = open(slot);
    if (time < leaf.v0 - (has ? 6 : 3) || time > leaf.v1 + (has ? 3 : 1)) continue;
    const far = time < leaf.v0 ? leaf.v0 - time : time < leaf.v1 ? -1 : 1000 + time - leaf.v1;
    const b = best.get(slot);
    if (!b || far < b.far) best.set(slot, { leaf, far });
  }
  const out = new Map<string, Leaf>();
  let videos = 0;
  for (const [slot, { leaf, far }] of [...best].sort((a, b) => a[1].far - b[1].far)) {
    if (leaf.clip.type === 'video' && far >= 0 && videos >= maxVideos) continue;
    if (leaf.clip.type === 'video') videos++;
    out.set(slot, leaf);
  }
  return out;
}

/** Length of the source a clip reads from (Infinity for still images). */
export function sourceDuration(c: MediaClip, media?: MediaItem) {
  if (c.type === 'compound') return c.compound?.duration ?? c.duration;
  if (c.type === 'image') return Infinity;
  return media?.duration ?? c.duration;
}

/** Does this clip (or anything inside it) produce sound? */
export function clipHasAudio(c: MediaClip, media: MediaItem[]): boolean {
  if (c.type === 'compound') return !!c.compound?.clips.some((x) => isMediaClip(x) && clipHasAudio(x, media));
  if (c.type === 'image') return false;
  return !!media.find((m) => m.id === c.mediaId)?.hasAudio;
}

export const isAudioKind = (c: Clip) => c.type === 'audio' || (c.type === 'compound' && c.compound?.kind === 'audio');

/**
 * The small picture of a clip combinado at a moment of its OWN time (its filmstrip on the timelines): the front-most
 * picture visible inside it then (nested ones too), from that media's thumbnails. null = nothing visual there.
 */
export function compoundThumbAt(content: { clips: Clip[]; tracks: { id: string; kind: string; hidden?: boolean }[] }, t: number, media: Map<string, MediaItem>): string | null {
  for (const track of content.tracks) {
    if (track.hidden || track.kind === 'audio') continue;
    for (const c of content.clips) {
      if (c.trackId !== track.id || t < c.start || t >= c.start + c.duration || !isMediaClip(c) || c.type === 'audio') continue;
      const local = c.trimStart + (t - c.start) * c.speed;
      if (c.type === 'compound') {
        if (!c.compound || c.compound.kind === 'audio') continue;
        const inner = compoundThumbAt(c.compound, local, media);
        if (inner) return inner;
        continue;
      }
      const m = media.get(c.mediaId);
      if (!m?.thumbnails.length) continue;
      const idx = c.type === 'image' ? 0 : Math.min(m.thumbnails.length - 1, Math.max(0, Math.floor((local / Math.max(0.01, m.duration)) * m.thumbnails.length)));
      return m.thumbnails[idx];
    }
  }
  return null;
}
