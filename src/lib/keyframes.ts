import type { Ease, Key, KeyTracks } from '../types';

/** Anything with keyframes: video / photo / audio clips and texts (texts have no speed; trimStart = how much of
 * their start was cut off, so their keys stay on the same moment when they are split or trimmed). */
export interface KClip {
  start: number;
  duration: number;
  trimStart?: number;
  speed?: number;
  keyframes?: KeyTracks;
}

/**
 * Keyframes for ANY numeric setting of a clip ("fotogramas clave").
 * Each property path ('transform.x', 'adjust.temp', 'volume', 'mask.w'…) has its own list of keys.
 * Key times are in SOURCE seconds, so they stay on the same moment of the footage when the clip
 * is cut, trimmed or sped up.
 */

/** Two keyframes closer than this (source seconds) are the same one. */
export const KF_EPS = 1 / 60;

export const TRANSFORM_KEYS = ['transform.x', 'transform.y', 'transform.scale', 'transform.rotation'];
/** The same for texts ("Transformación" of a text). */
export const TEXT_TRANSFORM_KEYS = ['style.x', 'style.y', 'style.scale', 'style.rotation'];
/** Position / size / rotation keys of any clip. */
export const transformKeys = (c: { type: string }) => (c.type === 'text' ? TEXT_TRANSFORM_KEYS : TRANSFORM_KEYS);

/** Timeline time → time inside the clip's source. */
export const srcTime = (c: KClip, t: number) => (c.trimStart ?? 0) + (t - c.start) * (c.speed ?? 1);
/** Source time → timeline time. */
export const timelineTime = (c: KClip, src: number) => c.start + (src - (c.trimStart ?? 0)) / (c.speed ?? 1);

/* ---------- generic paths ---------- */

/** Colour properties ('style.color'…) are keyframed too: as 0xRRGGBB numbers, each channel moving on its own. */
export const isColorPath = (path: string) => /(^|\.)(color|strokeColor|background|glowColor|shadowColor|bubbleColor|effectColor)$/.test(path);
const hexToNum = (h: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  return m ? parseInt(m[1], 16) : 0;
};
const numToHex = (n: number) => `#${(Math.max(0, Math.min(0xffffff, Math.round(n))) | 0).toString(16).padStart(6, '0')}`;
function mixColor(a: number, b: number, u: number) {
  const ch = (x: number, sh: number) => (x >> sh) & 255;
  const m = (sh: number) => Math.round(ch(a, sh) + (ch(b, sh) - ch(a, sh)) * u) << sh;
  return m(16) | m(8) | m(0);
}

/** Optional settings that aren't stored until changed (texts): what they are worth meanwhile. */
const DEFAULTS: Record<string, number> = {
  'style.scale': 1,
  'style.opacity': 1,
  'style.lineHeight': 1.15,
  'style.bgOpacity': 1,
  'style.bgRadius': 0.4,
  'style.shadowBlur': 0.15,
  'style.shadowDist': 0.05,
  'style.shadowAngle': 90,
  'style.glowColor': 0xffffff,
  'style.bubbleColor': 0xffffff,
  'style.effectColor': 0xffffff,
  'style.shape.strokeOpacity': 1,
  'style.shape.slant': 0.3,
};

export function getPath(obj: unknown, path: string): number {
  let o = obj as Record<string, unknown> | undefined;
  for (const p of path.split('.')) o = o?.[p] as Record<string, unknown> | undefined;
  if (typeof o === 'string' && isColorPath(path) && o) return hexToNum(o);
  return typeof o === 'number' ? o : (DEFAULTS[path] ?? 0);
}

/** Immutable set of a nested value. Missing objects along the path are created. */
export function withPath<T>(obj: T, path: string, v: unknown): T {
  if (typeof v === 'number' && isColorPath(path)) v = numToHex(v);
  const [head, ...rest] = path.split('.');
  const o = (obj ?? {}) as Record<string, unknown>;
  return { ...o, [head]: rest.length ? withPath(o[head], rest.join('.'), v) : v } as T;
}

/* ---------- evaluation ---------- */

const geometric = (path: string) => path === 'transform.scale' || path === 'style.scale';

/** The curves offered on a keyframe (CapCut's names). `undefined` = Lineal. */
export const EASES: { id: Ease | undefined; label: string }[] = [
  { id: 'in', label: 'Aceleración' },
  { id: 'out', label: 'Desaceleración' },
  { id: 'inout', label: 'Aceleración y desaceleración' },
  { id: undefined, label: 'Lineal' },
];

/** 0…1 → 0…1 along the curve (cubic: clearly visible, still smooth). */
export function ease(u: number, e?: Ease): number {
  if (e === 'in') return u * u * u;
  if (e === 'out') return 1 - (1 - u) ** 3;
  if (e === 'inout') return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
  return u;
}
/** The same movement played backwards (reversed clips): speeding up becomes slowing down. */
export const flipEase = (e?: Ease): Ease | undefined => (e === 'in' ? 'out' : e === 'out' ? 'in' : e);

export function interp(keys: Key[], s: number, path = ''): number {
  if (s <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (s >= last.t) return last.v;
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= s) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  const u = ease((s - a.t) / (b.t - a.t || 1), b.e); // the curve belongs to the key it arrives at
  if (isColorPath(path)) return mixColor(a.v, b.v, u);
  // zooms feel even when the scale changes geometrically
  if (geometric(path) && a.v > 0 && b.v > 0) return a.v * Math.pow(b.v / a.v, u);
  return a.v + (b.v - a.v) * u;
}

const tracksOf = (c: KClip): [string, Key[]][] => Object.entries(c.keyframes ?? {}).filter((e): e is [string, Key[]] => !!e[1]?.length);

/** Is source time s inside the part of the source this clip shows? */
const inRange = (c: KClip, s: number) => s >= (c.trimStart ?? 0) - KF_EPS && s <= (c.trimStart ?? 0) + c.duration * (c.speed ?? 1) + KF_EPS;

/**
 * Keyframes that count for this clip: only those inside its visible part.
 * After a cut (or trimming an edge) the keyframes left outside have NO effect,
 * so each piece only animates with its own keyframes.
 */
export const liveKeys = (c: KClip, path: string) => (c.keyframes?.[path] ?? []).filter((k) => inRange(c, k.t));
const liveTracks = (c: KClip): [string, Key[]][] => tracksOf(c).map(([p, ks]) => [p, ks.filter((k) => inRange(c, k.t))] as [string, Key[]]).filter(([, ks]) => ks.length > 0);

/** Drops the keyframes outside the clip's visible part (used when cutting a clip in two). */
export function pruneKeys<C extends KClip>(c: C): C {
  if (!c.keyframes) return c;
  let out = c;
  for (const [p, keys] of tracksOf(c)) {
    const left = keys.filter((k) => inRange(c, k.t));
    if (left.length !== keys.length) out = setTrack(out, p, left);
  }
  return out;
}

export const hasKeys = (c: KClip, paths?: string[]) => tracksOf(c).some(([p]) => !paths || paths.includes(p));

/** Value of a property at timeline time t (keyframed or not). */
export function valueAt(c: KClip, path: string, t: number) {
  const keys = liveKeys(c, path);
  return keys.length ? interp(keys, srcTime(c, t), path) : getPath(c, path);
}

/** The clip with every keyframed property evaluated at timeline time t. */
export function animated<C extends KClip>(c: C, t: number): C {
  const tracks = liveTracks(c);
  if (!tracks.length) return c;
  const s = srcTime(c, t);
  let out = c;
  for (const [path, keys] of tracks) out = withPath(out, path, interp(keys, s, path));
  return out;
}

/** Sorted, de-duplicated source times of the clip's keyframes (optionally only some properties). */
export function keyTimes(c: KClip, paths?: string[]): number[] {
  const all = liveTracks(c)
    .filter(([p]) => !paths || paths.includes(p))
    .flatMap(([, ks]) => ks.map((k) => k.t))
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of all) if (!out.length || t - out[out.length - 1] >= KF_EPS) out.push(t);
  return out;
}

/** Key times inside the visible part of the clip. */
export const visibleKeyTimes = keyTimes;

export const hasKeyAt = (c: KClip, path: string, s: number) => !!c.keyframes?.[path]?.some((k) => Math.abs(k.t - s) < KF_EPS);

function upsert(keys: Key[] | undefined, k: Key, eps = KF_EPS): Key[] {
  const old = keys?.find((x) => Math.abs(x.t - k.t) < eps);
  const out = (keys ?? []).filter((x) => Math.abs(x.t - k.t) >= eps);
  // changing the value of a keyframe keeps its curve
  out.push(old?.e && !k.e ? { ...k, e: old.e } : k);
  return out.sort((a, b) => a.t - b.t);
}

function setTrack<C extends KClip>(c: C, path: string, keys: Key[] | undefined): C {
  const kf = { ...(c.keyframes ?? {}) } as KeyTracks;
  if (keys?.length) kf[path] = keys;
  else delete kf[path];
  return { ...c, keyframes: Object.keys(kf).length ? kf : undefined };
}

/* ---------- edits (all return a full updated clip) ---------- */

/**
 * Change values at timeline time t. A property that already has keyframes gets a keyframe at t
 * (CapCut behaviour); otherwise the value changes for the whole clip.
 */
export function setValues<C extends KClip>(c: C, t: number, values: Record<string, number>, forceKey = false): C {
  const s = srcTime(c, t);
  let out = c;
  for (const [path, v] of Object.entries(values)) {
    if (forceKey || liveKeys(c, path).length) out = setTrack(out, path, upsert(out.keyframes?.[path], { t: s, v }));
    else out = withPath(out, path, v);
  }
  return out;
}

/** ◆ button: add keys for these properties at t, or remove them if they are all there already. */
export function toggleKeys<C extends KClip>(c: C, t: number, paths: string[]): C {
  const s = srcTime(c, t);
  const allOn = paths.every((p) => hasKeyAt(c, p, s));
  let out = c;
  for (const p of paths) {
    if (allOn) {
      const left = c.keyframes![p]!.filter((k) => Math.abs(k.t - s) >= KF_EPS);
      // removing the last one leaves the value where it was at this moment
      if (!left.length) out = withPath(out, p, valueAt(c, p, t));
      out = setTrack(out, p, left);
    } else out = setTrack(out, p, upsert(out.keyframes?.[p], { t: s, v: valueAt(c, p, t) }));
  }
  return out;
}

/** Remove the keyframes of these properties (all if omitted), keeping the value at time t. */
export function clearKeys<C extends KClip>(c: C, t: number, paths?: string[]): C {
  let out = c;
  for (const [p] of tracksOf(c)) {
    if (paths && !paths.includes(p)) continue;
    out = setTrack(withPath(out, p, valueAt(c, p, t)), p, undefined);
  }
  return out;
}

/** Move every keyframe at source time `from` to `to` (dragging a diamond in the timeline). */
export function moveKeys<C extends KClip>(c: C, from: number, to: number): C {
  let out = c;
  for (const [p, keys] of tracksOf(c)) {
    const moving = keys.filter((k) => Math.abs(k.t - from) < KF_EPS);
    if (!moving.length) continue;
    const rest = keys.filter((k) => Math.abs(k.t - from) >= KF_EPS && Math.abs(k.t - to) >= KF_EPS);
    out = setTrack(out, p, [...rest, ...moving.map((k) => ({ ...k, t: to }))].sort((a, b) => a.t - b.t));
  }
  return out;
}

/** The curve of the keyframe(s) at source time s (how the movement from the previous keyframe arrives there). */
export function easeAt(c: KClip, s: number): Ease | undefined {
  for (const [, keys] of tracksOf(c)) {
    const k = keys.find((x) => Math.abs(x.t - s) < KF_EPS);
    if (k?.e) return k.e;
  }
  return undefined;
}

/** Is there a keyframe before source time s (so a curve arriving at s has somewhere to come from)? */
export const hasKeyBefore = (c: KClip, s: number) => liveTracks(c).some(([, ks]) => ks.some((k) => Math.abs(k.t - s) < KF_EPS) && ks.some((k) => k.t < s - KF_EPS));

/** Set the curve of every keyframe at source time s (all properties of that diamond). */
export function setEaseAt<C extends KClip>(c: C, s: number, e: Ease | undefined): C {
  let out = c;
  for (const [p, keys] of tracksOf(c)) {
    if (!keys.some((k) => Math.abs(k.t - s) < KF_EPS)) continue;
    out = setTrack(
      out,
      p,
      keys.map((k) => {
        if (Math.abs(k.t - s) >= KF_EPS) return k;
        const { e: _old, ...rest } = k;
        return e ? { ...rest, e } : rest;
      }),
    );
  }
  return out;
}

/** Keys of a stretch of footage played backwards, placed with `place` (source time → new source time). */
export function reverseKeys(keys: Key[], place: (t: number) => number): Key[] {
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  // the stretch from key i to i+1 (curve on i+1, where it arrived) now arrives at key i: its curve moves there, mirrored
  return sorted
    .map((k, i): Key => {
      const e = i < sorted.length - 1 ? flipEase(sorted[i + 1].e) : undefined;
      return e ? { t: place(k.t), v: k.v, e } : { t: place(k.t), v: k.v };
    })
    .sort((a, b) => a.t - b.t);
}

/** Delete every keyframe at source time s. */
export function deleteKeysAt<C extends KClip>(c: C, s: number): C {
  let out = c;
  for (const [p, keys] of tracksOf(c)) {
    if (!keys.some((k) => Math.abs(k.t - s) < KF_EPS)) continue;
    const left = keys.filter((k) => Math.abs(k.t - s) >= KF_EPS);
    if (!left.length) out = withPath(out, p, keys[0].v);
    out = setTrack(out, p, left);
  }
  return out;
}

/**
 * Live motion recording: while the video plays and the user drags, write keys for `values`
 * at the playhead, about one every 0.12 s, replacing older keys in the recorded stretch.
 */
export type Recording = { start: number | null; fixed: number | null; head: number | null; mine: Set<number> };
export const newRecording = (): Recording => ({ start: null, fixed: null, head: null, mine: new Set() });
const REC_STEP = 0.12;

export function recordValues<C extends KClip>(c: C, t: number, values: Record<string, number>, rec: Recording): C {
  const s = srcTime(c, t);
  rec.start ??= s;
  const lo = rec.start;
  let out = c;
  for (const [p, v] of Object.entries(values)) {
    let keys = (out.keyframes?.[p] ?? []).filter((k) => rec.mine.has(k.t) || k.t < lo - 1e-4 || k.t > s + 1e-4);
    // the newest key moves along until it is old enough to stay
    if (rec.head !== null && rec.head !== rec.fixed) keys = keys.filter((k) => k.t !== rec.head);
    keys = upsert(keys, { t: s, v }, 1e-4);
    out = setTrack(out, p, keys);
  }
  if (rec.head !== null && rec.head !== rec.fixed) rec.mine.delete(rec.head);
  rec.mine.add(s);
  rec.head = s;
  if (rec.fixed === null || s - rec.fixed >= REC_STEP * (c.speed ?? 1)) rec.fixed = s;
  return out;
}
