import { Capacitor, registerPlugin } from '@capacitor/core';
import { isMediaClip, type MediaClip } from '../types';
import { MAIN_TRACK } from '../store/editor';
import { flattenLeaves, type Leaf } from './timeline';
import { animated } from './keyframes';
import type { ExportJob, ExportOptions, SavedVideo } from './exporter';
import type { BlendMode, Clip, MediaItem, TextClip, Track } from '../types';
import { renderFrame, animState as clipAnim, type FrameSource } from './render';
import { mixTimelineAudio } from './audioMix';
import { colorPass, hexRgb, MASK_TYPES, needsColorPass } from './gl';
import { animFrame, animsReady } from './animatedImage';
import { avatarFrame, releaseAvatarSlot } from './avatars';
import { effectDef } from './effects';
import { drawFxOverlay } from './fxOverlay';
import { projectDuration } from '../store/editor';
import { animState } from './textStyles';
import { karaokeMotion, karaokeSplit } from './textDraw';
import { relightNative } from './relightGL';
import { relightRig } from './relight';
import { facesAt } from './faceTrack';
import { exportDuration } from './exporter';
import { transitionWindows } from './transitions';
import { glAssetsReady } from './glTransition';
import { nativeTransitionGlsl } from './nativeTransitions';

/**
 * Native export on Android (AndroidX Media3, see android/.../NativeExportPlugin.java and docs/agents/native-engine.md).
 * Step 1: only projects made of main-track video pieces (trim, speed, mute) go native; anything else (texts, effects,
 * overlays, music…) keeps using the web exporter until the native one learns it.
 */
interface NativePlugin {
  export(o: { segments: Seg[]; width: number; height: number; bitrate: number; fps: number; name?: string; jsT: number; audio?: string; audioPending?: boolean; luts?: { n: number; data: string }[]; shaders?: ReturnType<typeof colorPass.nativeSpec>[]; ovSpans?: [number, number][]; ovLayers?: number; ovBlend?: number; bg?: Bg; transitions?: TrSeg[]; layers?: Seg[][] }): Promise<{ path: string; ms: number; uri?: string; where?: string; size?: number }>;
  cancel(): Promise<void>;
  audioReady(o: { ok: boolean }): Promise<void>;
  overlaysMore(o: { items?: OvPic[]; until?: number; done?: boolean }): Promise<void>;
  remove(o: { path: string }): Promise<void>;
  stage(o: { key: string; data?: string; first?: boolean; last?: boolean; check?: boolean }): Promise<{ uri?: string | null }>;
  addListener(ev: 'progress', cb: (e: { progress: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
/** One picture: where in the file, when, where its top-left goes. `k`: a whole-text animation done by the GPU —
 *  per output frame from t0 [alpha, scale x, scale y, degrees clockwise, dx, dy] around the pivot (px, py). */
type OvPic = { file: string; off: number; len: number; t0: number; t1: number; x: number; y: number; px?: number; py?: number; k?: number[]; kf?: number; layer?: number; blend?: number };

interface Seg {
  uri: string;
  startMs: number;
  endMs: number;
  speed: number;
  muted: boolean;
  /** Leo's clip transform (offset as a fraction of the canvas, scale over "fit", degrees clockwise) */
  x: number;
  y: number;
  scale: number;
  rotation: number;
  /** animated piece (keyframes, Animaciones, Movimiento): every 1/fps s of this piece's output, `keyN` values each:
   * [x, y, scale, rotation] (4) or [x, y, scale, rotation, sx, sy, alpha, flash] (8); overrides the fixed ones */
  keys?: number[];
  keyFps?: number;
  keyN?: number;
  crop?: { l: number; t: number; r: number; b: number };
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  /** index in the job's colour cubes (adjustments / filter / LUT baked by Leo's own colour pass) */
  lut?: number;
  /** «Fondo → Desenfocado» shows this piece's own frame blurred behind it (clips straight on the main track) */
  bgBlur?: boolean;
  /** index in the job's shaders: Leo's whole colour pass run natively (effects, vignette, sharpen, grain…) */
  shader?: number;
  /** the clip's own time (s) where this piece starts, for animated effects */
  fxT0?: number;
  /** «Desenfocar» (adjust.blur, px at 1920 wide) */
  blur?: number;
  /** where this piece starts in the output (s) */
  at?: number;
  /** chroma key (gl.ts uniforms): colour 0…1, similarity, softness, exposure (keying sees the exposed colour) */
  key?: { col: [number, number, number]; sim: number; soft: number; expo: number };
  /** shape mask: gl.ts mask type, invert, the `size` uniform Leo uses, [x, y, w, h, rotation, feather, round] */
  mask?: { type: number; inv: boolean; size: [number, number]; v: number[] };
  /** keyframed mask / chroma: [x, y, w, h, rotation, feather, round, sim, soft] every 1/mkFps s of this piece's output */
  mk?: number[];
  mkFps?: number;
  /** «Iluminación»: Leo's light shader with the faces of every output frame */
  light?: ReturnType<typeof relightNative>;
  /** overlay video (picture-in-picture) only: when it is on screen, in output seconds */
  t0?: number;
  t1?: number;
}

/** The project background for native: top / bottom colours 0…1 (equal for a plain colour), blur 0…1 for Desenfocado. */
type Bg = { top: number[]; bottom: number[]; blur?: number };

/** A CSS colour as [r, g, b] 0…1, or null when it isn't opaque (the canvas normalises it to #rrggbb then). */
function cssRgb(c: string | undefined): number[] | null {
  const x = document.createElement('canvas').getContext('2d');
  if (!x) return null;
  x.fillStyle = '#000';
  x.fillStyle = c || '#000';
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(x.fillStyle));
  return m ? [1, 2, 3].map((i) => parseInt(m[i], 16) / 255) : null;
}

/** A transition between two main-track clips, exported natively as its own short part (see nativeTransitions.ts):
 *  `a` = the outgoing clip over the window (it holds its last frame if the source ends), `b` = the incoming one,
 *  after `hold` (its first frame, slowed down to last `dur` of the window before `b` starts) when its source starts late. */
interface TrSeg {
  at: number;
  dur: number;
  glsl: string;
  a: Seg;
  b: Seg;
  hold?: Seg;
}

/** Everything the native export needs besides the pieces, prepared in JS right before it starts. */
interface Extras {
  /** the sound has to be mixed by Leo (music, volume, fades, voice effects…) */
  mix: boolean;
  /** texts / stickers on other tracks, drawn by Leo into transparent images */
  overlays: Clip[];
  /** project background (absent = black) */
  bg?: Bg;
  /** clips whose colour is baked into a cube (seg.lut = index) */
  colour: MediaClip[];
  /** clips whose colour pass runs natively as Leo's own shader (seg.shader = index), with their source size */
  shaders: { clip: MediaClip; w: number; h: number }[];
  /** overlay video tracks (picture-in-picture), front-most first: each a list of pieces with their t0 / t1 */
  layers: Seg[][];
}
type Plan = { segs: Seg[]; trs: TrSeg[]; extras: Extras };

const Native = Capacitor.isNativePlatform() ? registerPlugin<NativePlugin>('NativeExport') : null;

const isDefaultAdjust = (a: MediaClip['adjust']) => Object.values(a ?? {}).every((v) => !v);

/** The native segments for this job, or null when something in it is not supported natively yet. */
export function nativeSegments(job: ExportJob, fps = 30): Plan | null {
  const r = nativeSegmentsWhy(job, fps);
  if (typeof r === 'string') console.info('[native export] not eligible: ' + r);
  return typeof r === 'string' ? null : r;
}

/**
 * Videos Leo made itself (Cámara lenta fluida, a flattened compound, a reversed clip…) live in the web side only, so native
 * can't read them. When they are all that keeps a project from the native export, copy them once to a file the app owns.
 */
export async function stageForNative(job: ExportJob, fps = 30, onProgress?: (p: number, label: string) => void): Promise<ExportJob> {
  if (!Native) return job;
  await glAssetsReady(job.clips).catch(() => undefined); // the GL transitions' shaders (nativeTransitions.ts)
  if (nativeSegments(job, fps)) return job;
  const need = job.media.filter((m) => m.kind === 'video' && !m.sourceUri && !m.missing && m.file);
  if (!need.length) return job;
  const probe = { ...job, media: job.media.map((m) => (need.includes(m) ? { ...m, sourceUri: 'file:///pending' } : m)) };
  if (typeof nativeSegmentsWhy(probe, fps) === 'string') return job; // something else needs the web exporter anyway
  const uris = new Map<string, string>();
  const total = need.reduce((a, m) => a + (m.file as Blob).size, 0);
  let done = 0;
  const b64 = (b: Blob) => new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => no(r.error);
    r.readAsDataURL(b);
  });
  for (const m of need) {
    const uri = await stageMedia(m);
    if (!uri) return job;
    uris.set(m.id, uri);
  }
  return { ...job, media: job.media.map((m) => (uris.has(m.id) ? { ...m, sourceUri: uris.get(m.id) } : m)) };
}

/** One video that lives only on the web side → a file:// uri native code can read (copied once, kept by id + size). */
export async function stageMedia(m: MediaItem): Promise<string | undefined> {
  if (!Native || !m.file) return undefined;
  const f = m.file as Blob;
  const key = `${m.id}_${f.size}`;
  let uri = (await Native.stage({ key, check: true })).uri ?? undefined;
  const CH = 4 << 20;
  for (let o = 0; !uri && o < f.size; o += CH) {
    const buf = new Uint8Array(await f.slice(o, o + CH).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const r = await Native.stage({ key, data: btoa(bin), first: o === 0, last: o + CH >= f.size });
    if (o + CH >= f.size) uri = r.uri ?? undefined;
  }
  return uri;
}

/** Leo's blend modes, numbered as native's BlendOverlay.MODES */
const BLENDS: BlendMode[] = ['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'luminosity'];
const blended = (c: Clip) => c.type !== 'text' && !!(c as MediaClip).blend && (c as MediaClip).blend !== 'source-over';
/**
 * The overlays shown together, back → front, in groups native draws one after another: each blended sticker alone
 * (blended onto everything below it), the plain ones between them together.
 */
function blendGroups(on: Clip[], tracks: Track[]): Clip[][] {
  const z = (c: Clip) => tracks.findIndex((t) => t.id === c.trackId);
  const groups: Clip[][] = [];
  for (const c of [...on].sort((a, b) => z(b) - z(a))) {
    const g = groups[groups.length - 1];
    if (!g || blended(c) || blended(g[0])) groups.push([c]);
    else g.push(c);
  }
  return groups;
}
/** How many blend layers native needs: the most groups shown at once where a blended sticker is. */
function blendLayers(clips: Clip[], tracks: Track[]): number {
  let n = 0;
  for (const c of clips) {
    if (!blended(c)) continue;
    for (const t of [c.start, ...clips.map((x) => x.start)].filter((t) => t >= c.start && t < c.start + c.duration)) {
      const on = clips.filter((x) => x.start <= t + 1e-4 && x.start + x.duration > t + 1e-4);
      n = Math.max(n, blendGroups(on, tracks).length);
    }
  }
  return n;
}
/** A main-track clip blended onto Leo's black background: B(black, colour) (W3C formulas, as the canvas does them). */
function blendOnBlack(mode: BlendMode | undefined, r: number, g: number, b: number): [number, number, number] {
  switch (mode) {
    case 'multiply': case 'overlay': case 'darken': case 'color-dodge': case 'color-burn': case 'soft-light':
      return [0, 0, 0];
    case 'hard-light':
      return [r, g, b].map((v) => (v <= 127.5 ? 0 : 2 * v - 255)) as [number, number, number];
    case 'luminosity': {
      const l = 0.3 * r + 0.59 * g + 0.11 * b;
      return [l, l, l];
    }
    default: // source-over, screen, lighten, difference, exclusion
      return [r, g, b];
  }
}

/** Texts and still pictures on the other tracks: Leo draws them; animated ones frame by frame. */
const overlayOk = (c: Clip, media: MediaItem[]) => {
  if (c.type === 'text') return true;
  if (c.type !== 'image') return false;
  const m = media.find((x) => x.id === c.mediaId);
  return !!m && !m.missing;
};
const isAnimated = (c: Clip, media: MediaItem[]) => {
  if (Object.values(c.keyframes ?? {}).some((k) => k?.length) || c.track) return true;
  if (c.type === 'text') {
    const t = c as TextClip;
    return !!(t.anim?.in || t.anim?.out || t.anim?.loop || (t.animation && t.animation !== 'none') || t.style.karaoke);
  }
  const m = media.find((x) => x.id === c.mediaId);
  return !!(c.animIn || c.animOut || c.animLoop || c.motion || c.effect || c.aiFx || m?.animated || m?.avatar);
};

/** Colour that is the same for every pixel of a given colour (so it can become a cube): no vignette, blur, grain… */
const perPixelColour = (c: MediaClip) => {
  const a = c.adjust ?? ({} as MediaClip['adjust']);
  return !(a.vignette || a.sharpen || a.blur || a.clarity || a.dehaze || a.grain || c.effect || c.aiFx);
};
/** The effect's camera / film decoration (REC, VHS clock, film strip…), drawn by Leo with the texts. */
const decoration = (c: MediaClip) => (c.effect && c.effect.intensity > 0 ? effectDef(c.effect.id)?.overlay : undefined);
const audioKey = (p: string) => p === 'volume';

/** Why this clip (or compound) can't be done natively yet, or '' when it can. Sound is mixed by Leo, so audio settings are fine. */
function unsupported(c: MediaClip, outer = false): string {
  const bad =
    c.aiFx || c.removeBg || c.stab || (c.effect && c.effect.intensity > 0 && effectDef(c.effect.id)?.echo) || !animOk(c) ||
    // (a blend mode is baked into the colour cube, the key must see the colour before Leo's shader: neither goes with it)
    ((blended(c) || c.chroma?.on) && !perPixelColour(colourOnly(c))) ||
    Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && !p.startsWith('transform.') && !p.startsWith('mask.') && !p.startsWith('chroma.') && p !== 'opacity' && !audioKey(p)) ||
    (outer && c.type === 'compound' && (c.animIn || c.animOut || c.animLoop || c.motion || blended(c) || c.mask || c.chroma?.on || c.keyframes?.opacity?.length ||
      c.transform.x || c.transform.y || c.transform.scale !== 1 || c.transform.rotation || c.crop || c.flipX || c.flipY || c.opacity !== 1 || needsColorPass(c)));
  if (!bad) return '';
  const def: Record<string, unknown> = { volume: 1, opacity: 1, speed: 1, removeBg: false, adjust: undefined, transform: undefined, keyframes: undefined, muted: undefined, fadeIn: 0, fadeOut: 0 };
  const skip = ['id', 'trackId', 'start', 'duration', 'mediaId', 'type', 'trimStart', 'compound', 'link'];
  return Object.entries(c)
    .filter(([k, v]) => !skip.includes(k) && !(k in def && (def[k] === undefined || def[k] === v)) && v != null && v !== false && JSON.stringify(v) !== '{}')
    .map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 80)}`)
    .join(' ') + (!isDefaultAdjust(c.adjust) ? ' adjust=' + JSON.stringify(c.adjust) : '') + (Object.values(c.keyframes ?? {}).some((k) => k?.length) ? ' keyframes=' + Object.keys(c.keyframes!).join(',') : '');
}

/** Clip animations the native engine draws: moves, zooms, turns, squeezes, fades and flashes (not blur, wipes, iris). */
const NO_NATIVE_ANIM = new Set(['blur', 'zoom-blur', 'shrink', 'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down', 'iris']);
const animOk = (c: MediaClip) => ![c.animIn, c.animOut].some((a) => a && NO_NATIVE_ANIM.has(a.name));
const moves = (c: MediaClip) =>
  !!(c.animIn || c.animOut || c.animLoop || c.motion || c.keyframes?.opacity?.length) ||
  Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && p.startsWith('transform.'));

/**
 * The animated piece, sampled once per output frame (native interpolates between samples): keyframes + Animaciones +
 * Movimiento, as drawMedia in render.ts does it — [x, y, scale, rotation] (+ [sx, sy, alpha, flash] when animated).
 */
function sampleTransform(l: Leaf, fps: number): { keys?: number[]; keyFps?: number; keyN?: number } {
  const c = l.clip;
  if (!moves(c)) return {};
  const anim = !!(c.animIn || c.animOut || c.animLoop || c.motion || c.keyframes?.opacity?.length);
  const keys: number[] = [];
  const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
  for (let i = 0; i <= n; i++) {
    const local = c.start + (l.src0 + (i / fps) * l.rate - c.trimStart) / c.speed; // this clip's own timeline time
    const k = animated(c, local);
    const t = k.transform;
    if (!anim) {
      keys.push(t.x, t.y, t.scale, t.rotation);
      continue;
    }
    const a = clipAnim(k, local);
    keys.push(t.x + a.dx, t.y + a.dy, t.scale * a.scale, t.rotation + a.rot, a.sx, a.sy, Math.max(0, Math.min(1, k.opacity * a.alpha)), a.flash);
  }
  return { keys, keyFps: fps, keyN: anim ? 8 : 4 };
}

/** The clip without chroma key / mask: what its colour cube holds (those two are done by native's own pass). */
const colourOnly = (c: MediaClip): MediaClip => ({ ...c, chroma: undefined, mask: undefined });

/** Chroma key + shape mask of a piece, as gl.ts sets its uniforms (keyframed values sampled per output frame). */
function maskKey(l: Leaf, m: MediaItem, W: number, H: number, fps: number): Pick<Seg, 'key' | 'mask' | 'mk' | 'mkFps'> {
  const c = l.clip;
  const ch = c.chroma?.on ? c.chroma : undefined;
  if (!ch && !c.mask) return {};
  const vals = (x: MediaClip): number[] => {
    const k = x.mask, h = x.chroma;
    return [k?.x ?? 0, k?.y ?? 0, k?.w ?? 1, k?.h ?? 1, k?.rotation ?? 0, (k?.feather ?? 0) / 100, (k?.round ?? 0) / 100,
      0.02 + ((h?.intensity ?? 0) / 100) * 0.3, ((h?.shadow ?? 0) / 100) * 0.2];
  };
  const at = (i: number) => animated(c, c.start + (l.src0 + (i / fps) * l.rate - c.trimStart) / c.speed);
  const v0 = vals(at(0));
  const out: Pick<Seg, 'key' | 'mask' | 'mk' | 'mkFps'> = {};
  if (ch) out.key = { col: hexRgb(ch.color), sim: v0[7], soft: v0[8], expo: (c.adjust?.exposure ?? 0) / 100 };
  if (c.mask) {
    // gl.ts `size`: the cropped picture's drawn size, never more than the source (only its shape matters here)
    const cr = c.crop;
    const sw = m.width * (cr ? 1 - cr.l - cr.r : 1), sh = m.height * (cr ? 1 - cr.t - cr.b : 1);
    const fit = Math.min(W / sw, H / sh) * at(0).transform.scale;
    out.mask = { type: MASK_TYPES[c.mask.shape], inv: !!c.mask.invert, size: [Math.max(1, Math.round(Math.min(m.width, sw * fit))), Math.max(1, Math.round(Math.min(m.height, sh * fit)))], v: v0.slice(0, 7) };
  }
  if (Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && (p.startsWith('mask.') || p.startsWith('chroma.')))) {
    const mk: number[] = [];
    const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
    for (let i = 0; i <= n; i++) mk.push(...vals(at(i)));
    out.mk = mk;
    out.mkFps = fps;
  }
  return out;
}

/** What a piece of footage needs besides its place: its file and its colour (cube or shader). */
interface Look { l: Leaf; m: MediaItem; lut?: number; shader?: number; blur?: number; bgBlur?: boolean }

/** «Iluminación» of a piece (render.ts relightFrame), or undefined without one. */
function lightOf(l: Leaf, fps: number) {
  const r = l.clip.relight;
  if (!r?.on || !r.data || r.strength <= 0) return undefined;
  const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
  return relightNative(Array.from({ length: n }, (_, i) => facesAt(r.data!, l.src0 + (i / fps) * l.rate)), fps, relightRig(r));
}

/** The piece of a leaf between timeline times t0 and t1 (its source can start before 0: the caller clamps). */
function pieceOf(k: Look, t0: number, t1: number, fps: number, W: number, H: number): Seg {
  const { l, m } = k;
  const c = l.clip as MediaClip;
  const src0 = l.src0 + (t0 - l.t0) * l.rate;
  const at = { ...l, t0, t1, src0 };
  return {
    uri: m.sourceUri!, startMs: Math.round(src0 * 1000), endMs: Math.round((src0 + (t1 - t0) * l.rate) * 1000), speed: l.rate, muted: l.muted || m.hasAudio === false,
    ...c.transform, ...sampleTransform(at, fps), crop: c.crop, flipX: c.flipX, flipY: c.flipY, opacity: c.opacity, lut: k.lut,
    shader: k.shader, fxT0: k.shader !== undefined ? (src0 - c.trimStart) / c.speed : undefined, blur: k.blur, bgBlur: k.bgBlur,
    ...maskKey(at, m, W, H, fps), light: lightOf(at, fps), at: t0,
  };
}

function nativeSegmentsWhy(job: ExportJob, fps = 30): Plan | string {
  if (!Native || localStorage.getItem('orion.nativeExport') === '0') return 'off';
  const tracks = job.tracks.filter((t) => !t.hidden);
  const visible = (c: Clip) => tracks.some((t) => t.id === c.trackId);
  const others = job.clips.filter((c) => c.trackId !== MAIN_TRACK && visible(c));
  const isVid = (c: Clip): c is MediaClip => c.type === 'video' || c.type === 'compound';
  const overlays: Clip[] = others.filter((c) => c.type !== 'audio' && !isVid(c));
  const vids = others.filter(isVid);
  const badOv = overlays.find((c) => !overlayOk(c, job.media));
  if (badOv) return `other track: ${badOv.type}`;
  const st = job.settings;
  // the background: colour, gradient (top → bottom) or Desenfocado (filled with the colour first, as in renderFrame)
  if (st.bgStyle === 'transparent') return 'background transparent';
  const grad = st.bgStyle === 'gradient' && st.bgGradient;
  const top = cssRgb(grad ? st.bgGradient![0] : st.background);
  const bottom = cssRgb(grad ? st.bgGradient![1] : st.background);
  if (!top || !bottom) return `background ${st.bgStyle} ${st.background} ${st.bgGradient}`;
  const bg: Bg | undefined = st.bgStyle === 'blur' || [...top, ...bottom].some((v) => v > 0)
    ? { top, bottom, ...(st.bgStyle === 'blur' ? { blur: (st.bgBlur ?? 50) / 100 } : {}) } : undefined;
  const main = job.clips.filter((c) => c.trackId === MAIN_TRACK);
  if (!main.length || !main.every(isVid)) return 'clips that are not video on the main track';
  for (const c of [...main, ...vids] as MediaClip[]) {
    const u = unsupported(c, true);
    if (u) return 'outer clip: ' + u;
  }
  const colour: MediaClip[] = [];
  const shaders: Extras['shaders'] = [];
  let mix = others.some((c) => c.type === 'audio');
  /** the file and the colour of a piece of footage, or why native can't do it */
  const look = (l: Leaf): Look | string => {
    const c = l.clip;
    if (c.type !== 'video') return `leaf type ${c.type}`;
    const m = job.media.find((x) => x.id === c.mediaId);
    if (!m || m.missing || m.animated || m.avatar || !m.sourceUri) return `media: missing=${m?.missing} uri=${m?.sourceUri}`;
    const u = unsupported(c);
    if (u) return 'leaf: ' + u;
    if (blended(c) && !main.includes(c)) return 'blend inside a compound / on an overlay video';
    if (decoration(c) && !main.includes(c)) return 'effect decoration inside a compound / on an overlay video';
    if (l.envelopes.some((e) => e.volume !== 1 || e.fadeIn || e.fadeOut || e.vol) || (l.fx && l.fx !== 'none') || c.changePitch) mix = true;
    let lut: number | undefined, shader: number | undefined;
    const { blur, ...rest } = c.adjust ?? ({} as MediaClip['adjust']);
    const cc = { ...colourOnly(c), adjust: { ...rest, blur: 0 } } as MediaClip;
    if (blended(cc) || (needsColorPass(cc) && perPixelColour(cc))) {
      const key = (x: MediaClip) => JSON.stringify([x.adjust, x.lut, x.blend]);
      const k = colour.findIndex((x) => key(x) === key(cc));
      lut = k >= 0 ? k : colour.push(cc) - 1;
    } else if (needsColorPass(cc)) {
      // effects, vignette, sharpen, clarity, dehaze, grain: Leo's whole colour pass, run natively
      const key = (x: MediaClip) => JSON.stringify([x.adjust, x.lut, x.effect]);
      const k = shaders.findIndex((x) => key(x.clip) === key(cc) && x.w === m.width && x.h === m.height);
      shader = k >= 0 ? k : shaders.push({ clip: cc, w: m.width, h: m.height }) - 1;
    }
    return { l, m, lut, shader, blur: blur || undefined, bgBlur: !!bg?.blur && main.some((x) => x.id === c.id) };
  };
  const piece = (k: Look, t0: number, t1: number) => pieceOf(k, t0, t1, fps, st.width, st.height);

  const leaves = flattenLeaves(main, job.tracks).sort((a, b) => a.t0 - b.t0);
  const segs: Seg[] = [];
  const trs: TrSeg[] = [];
  const tw = transitionWindows(main);
  let at = 0;
  for (const l of leaves) {
    if (Math.abs(l.t0 - at) > 0.002) return `leaf gap ${l.t0} ${at}`;
    const k = look(l);
    if (typeof k === 'string') return k;
    if (decoration(l.clip)) overlays.push(l.clip);
    // transitions (main-track clips, top level): each clip gives half of it to the window at its edges
    const top = tw.get(l.key.split('/')[0]);
    if ((top?.pre || top?.post) && l.key !== l.clip.id) return 'transition next to a compound';
    const t0 = l.t0 + (top?.pre?.h ?? 0), t1 = l.t1 - (top?.post?.h ?? 0);
    if (t1 - t0 > 0.002) segs.push(piece(k, t0, t1));
    if (top?.post) {
      // the incoming clip is the next leaf; it must be a plain video clip of the main track too
      const nl = leaves.find((x) => Math.abs(x.t0 - l.t1) < 0.002 && x.key === x.clip.id && tw.get(x.clip.id)?.pre === top.post);
      if (!nl) return 'transition next to a compound';
      const nk = look(nl);
      if (typeof nk === 'string') return nk;
      const sh = nativeTransitionGlsl(top.post.id);
      if (typeof sh === 'string') return sh;
      const { cut, h } = top.post;
      const a = piece(k, cut - h, cut + h);
      if (k.m.duration > 0) a.endMs = Math.min(a.endMs, Math.floor(k.m.duration * 1000)); // then it holds its last frame
      let b = piece(nk, cut - h, cut + h);
      let hold: Seg | undefined;
      if (b.startMs < 0) {
        // before its first frame: the preview shows that frame, so does native
        const wait = -b.startMs / 1000 / nl.rate;
        b = piece(nk, cut - h + wait, cut + h);
        b.startMs = Math.max(0, b.startMs);
        hold = { ...piece(nk, cut - h, cut - h + 1 / fps), startMs: b.startMs, endMs: b.startMs + 20, speed: 0.02 / wait };
      }
      trs.push({ at: cut - h, dur: 2 * h, glsl: sh.glsl, a: { ...a, muted: true }, b: { ...b, muted: true }, hold: hold && { ...hold, muted: true } });
    }
    at = l.t1;
  }
  // texts, overlay videos or music that go on after the last main clip: over the empty background
  const end = exportDuration(job.clips, job.tracks);
  if (end - at > 0.02) {
    segs.push({ uri: '', startMs: 0, endMs: Math.round((end - at) * 1000), speed: 1, muted: true, x: 0, y: 0, scale: 1, rotation: 0, at });
    at = end;
    mix = true;
  }
  if (trs.length) mix = true; // the clips' own sound overlaps nothing: Leo's mix plays them as the preview does

  // overlay video tracks (picture-in-picture): one native layer per track, in Leo's order (tracks[0] in front).
  // Native draws texts / stickers over all of them, so one below an overlay video must stay with the web exporter.
  const layers: Seg[][] = [];
  if (vids.length) {
    const tIdx = (c: Clip) => tracks.findIndex((t) => t.id === c.trackId);
    for (const o of overlays) {
      const over = vids.filter((v) => v.start < o.start + o.duration && o.start < v.start + v.duration);
      if (!over.length) continue;
      if (o.trackId === MAIN_TRACK) return 'effect decoration below an overlay video';
      if (over.some((v) => tIdx(o) > tIdx(v))) return `${o.type} below an overlay video`;
      if (blended(o)) return 'blended sticker over an overlay video';
    }
    for (const tr of tracks) {
      const mine = vids.filter((c) => c.trackId === tr.id);
      if (!mine.length) continue;
      const layer: Seg[] = [];
      for (const l of flattenLeaves(mine, job.tracks).sort((a, b) => a.t0 - b.t0)) {
        const k = look(l);
        if (typeof k === 'string') return 'overlay ' + k;
        const t1 = Math.min(l.t1, at);
        layer.push({ ...piece(k, l.t0, t1), muted: true, t0: l.t0, t1 });
      }
      layers.push(layer);
    }
    mix = true; // overlay videos' sound: Leo mixes the whole timeline
  }
  return segs.length || trs.length ? { segs, trs, extras: { mix, overlays, colour, shaders, bg, layers } } : 'empty';
}

const CUBE = 33;
const toB64 = (b: Uint8Array | ArrayBuffer) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Leo's colour pass (then the clip's blend mode over black) applied to every colour of a 33³ grid (red fastest, then green, then blue). */
function colourCube(c: MediaClip): { n: number; data: string } {
  const n = CUBE;
  const id = document.createElement('canvas');
  id.width = n;
  id.height = n * n;
  const x = id.getContext('2d')!;
  const img = x.createImageData(n, n * n);
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const i = ((b * n + g) * n + r) * 4;
    img.data.set([Math.round((r * 255) / (n - 1)), Math.round((g * 255) / (n - 1)), Math.round((b * 255) / (n - 1)), 255], i);
  }
  x.putImageData(img, 0, 0);
  if (needsColorPass(c)) {
    const out = colorPass.run(c, id, n, n * n, n, n * n);
    if (!out) throw new Error('colour pass unavailable');
    x.clearRect(0, 0, n, n * n);
    x.drawImage(out, 0, 0, n, n * n);
  }
  const px = x.getImageData(0, 0, n, n * n).data;
  if (blended(c))
    for (let i = 0; i < px.length; i += 4) px.set(blendOnBlack(c.blend, px[i], px[i + 1], px[i + 2]).map(Math.round), i);
  return { n, data: toB64(px as unknown as Uint8Array) };
}

/** The timeline's mixed sound as a 48 kHz stereo 16-bit WAV in the app's cache (written in 30 s windows). */
async function writeMix(job: ExportJob, Fs: typeof import('@capacitor/filesystem')): Promise<string> {
  const { Filesystem, Directory } = Fs;
  const path = 'leo-mix.wav';
  const dur = Math.max(0.1, projectDuration(job.clips));
  const sr = 48000;
  const total = Math.ceil(dur * sr);
  const head = new DataView(new ArrayBuffer(44));
  const w = (o: number, t: string) => [...t].forEach((ch, i) => head.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); head.setUint32(4, 36 + total * 4, true); w(8, 'WAVE'); w(12, 'fmt '); head.setUint32(16, 16, true);
  head.setUint16(20, 1, true); head.setUint16(22, 2, true); head.setUint32(24, sr, true); head.setUint32(28, sr * 4, true);
  head.setUint16(32, 4, true); head.setUint16(34, 16, true); w(36, 'data'); head.setUint32(40, total * 4, true);
  await Filesystem.writeFile({ path, data: toB64(head.buffer), directory: Directory.Cache });
  let written = 0;
  for (let from = 0; from < dur; from += 30) {
    const buf = await mixTimelineAudio(job, sr, 2, { from, to: Math.min(dur, from + 30) });
    const len = Math.min(buf.length, total - written);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const pcm = new Int16Array(len * 2);
    for (let i = 0; i < len; i++) {
      pcm[i * 2] = Math.max(-1, Math.min(1, L[i])) * 0x7fff;
      pcm[i * 2 + 1] = Math.max(-1, Math.min(1, R[i])) * 0x7fff;
    }
    await Filesystem.appendFile({ path, data: toB64(pcm.buffer), directory: Directory.Cache });
    written += len;
  }
  return path;
}

/**
 * The camera / film decorations of main-track effects at `time`, behind what is already drawn (texts stay on top):
 * placed like drawMedia (render.ts) places the clip — fitted, cropped, moved, scaled, turned, flipped.
 */
function drawDecorations(ctx: CanvasRenderingContext2D, W: number, H: number, time: number, on: Clip[], media: MediaItem[]) {
  for (const c0 of on) {
    if (c0.trackId !== MAIN_TRACK || !isMediaClip(c0)) continue;
    const ov = decoration(c0);
    const m = media.find((x) => x.id === c0.mediaId);
    if (!ov || !m?.width || !m.height) continue;
    const c = animated(c0, time);
    const cr = c.crop;
    const sw = cr ? Math.max(2, m.width * (1 - cr.l - cr.r)) : m.width;
    const sh = cr ? Math.max(2, m.height * (1 - cr.t - cr.b)) : m.height;
    const fit = Math.min(W / sw, H / sh) * c.transform.scale;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.translate(W / 2 + c.transform.x * W, H / 2 + c.transform.y * H);
    if (c.transform.rotation) ctx.rotate((c.transform.rotation * Math.PI) / 180);
    if (c.flipX || c.flipY) ctx.scale(c.flipX ? -1 : 1, c.flipY ? -1 : 1);
    drawFxOverlay(ctx, ov, sw * fit, sh * fit, (time - c.start) * (c.effect!.speed || 1), c.effect!.intensity / 100);
    ctx.restore();
  }
}

/** Share of the progress bar given to drawing animated texts before the native export starts. */

/**
 * Texts / stickers as transparent PNGs cropped to what they cover, each with where it goes (x, y) and when (t0…t1):
 * one per still stretch between clip edges; while something moves (animations, word-by-word captions, keyframes…)
 * one per output frame that differs from the one before. Each frame is compared on a ¼-size copy (cheap) and only the
 * changed ones are cropped and saved, so a 51 s video with 38 word-by-word captions makes a few hundred small files.
 */
async function writeOverlays(job: ExportJob, clips: Clip[], W: number, H: number, fps: number, Fs: typeof import('@capacitor/filesystem'), signal?: AbortSignal, blendBase = 1) {
  const { Filesystem, Directory } = Fs;
  await Filesystem.rmdir({ path: 'leo-ov', directory: Directory.Cache, recursive: true }).catch(() => {});
  await Filesystem.mkdir({ path: 'leo-ov', directory: Directory.Cache, recursive: true }).catch(() => {});
  const images = new Map<string, FrameSource>();
  for (const c of clips) {
    if (c.type !== 'image' || images.has(c.mediaId)) continue;
    const m = job.media.find((x) => x.id === c.mediaId)!;
    const img = new Image();
    img.src = m.url;
    await img.decode();
    images.set(c.mediaId, { image: img, width: img.naturalWidth, height: img.naturalHeight });
    if (m.animated) await animsReady([m.url]);
  }
  const avatarSlots = new Set<string>();
  /** a sticker's picture at a moment (animated ones and talking avatars change with the clip's own time) */
  const source = (time: number) => (c: MediaClip): FrameSource | null => {
    const still = images.get(c.mediaId) ?? null;
    const m = still && job.media.find((x) => x.id === c.mediaId);
    if (!still || !(m?.animated || m?.avatar)) return still;
    const t = c.trimStart + (time - c.start) * c.speed;
    if (m.avatar) {
      const slot = `n:${c.id}`;
      avatarSlots.add(slot);
      return { ...still, image: avatarFrame(m.avatar, t, slot) };
    }
    const f = animFrame(m.url, t);
    return f ? { ...still, image: f } : still;
  };
  const tracks = job.tracks.filter((t) => t.id !== MAIN_TRACK && !t.hidden);
  const settings = { ...job.settings, bgStyle: 'transparent' as const, frame: undefined };
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const cpu = localStorage.getItem('orion.ovCpu') !== '0'; // processor canvases: reading a GPU one back is slow
  const ctx = canvas.getContext('2d', { willReadFrequently: cpu })!;
  // ¼-size copy: to tell whether a frame changed and where its pixels are
  const S = 4;
  const pw = Math.ceil(W / S), ph = Math.ceil(H / S);
  const probe = document.createElement('canvas');
  probe.width = pw;
  probe.height = ph;
  const pctx = probe.getContext('2d', { willReadFrequently: true })!;
  const pool = new Map<string, HTMLCanvasElement>();
  const end = projectDuration(job.clips);
  const cuts = [...new Set([0, end, ...clips.flatMap((c) => [c.start, c.start + c.duration])])].filter((t) => t >= 0 && t <= end).sort((a, b) => a - b);
  const out: OvPic[] = [];
  const ms = { probe: 0, draw: 0, encode: 0, save: 0 };
  let at = performance.now();
  const lapse = (k: keyof typeof ms) => {
    const n = performance.now();
    ms[k] += n - at;
    at = n;
  };
  /** the frame drawn at ¼ size: its pixels, and the box around the visible ones (output pixels), or null when empty */
  const look = (time: number, on: Clip[]) => {
    pctx.clearRect(0, 0, pw, ph);
    renderFrame(pctx, pw, ph, { time, tracks, clips: on, settings, getSource: source(time), pool });
    drawDecorations(pctx, pw, ph, time, on, job.media);
    const px = new Uint32Array(pctx.getImageData(0, 0, pw, ph).data.buffer);
    let x0 = pw, y0 = ph, x1 = -1, y1 = -1;
    for (let y = 0, k = 0; y < ph; y++)
      for (let x = 0; x < pw; x++, k++)
        if (px[k]) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    if (x1 < 0) return { px, box: null };
    // a probe pixel stands for S×S output pixels; one more around for faint edges (glow, shadow) the average lost
    const bx = Math.max(0, (x0 - 1) * S), by = Math.max(0, (y0 - 1) * S);
    return { px, box: { x: bx, y: by, w: Math.min(W, (x1 + 2) * S) - bx, h: Math.min(H, (y1 + 2) * S) - by } };
  };
  // all the pictures go one after another into one file (each a call over the bridge cost ~0.16 s): written in ~4 MB pieces
  const file = 'leo-ov/all.bin';
  await Filesystem.writeFile({ path: file, data: '', directory: Directory.Cache });
  let parts: Blob[] = [], pending = 0, off = 0, area = 0;
  // what is written is handed to native at once (it exports meanwhile and waits only if it catches up with us)
  let now = 0, sent = 0, landed = 0, last: OvPic | null = null, sentAt = performance.now();
  const growing = new Set<OvPic>(); // pictures of blend groups still on screen (like `last`)
  const flush = async () => {
    if (parts.length) {
      const data = toB64(await new Blob(parts).arrayBuffer());
      parts = [];
      pending = 0;
      await Filesystem.appendFile({ path: file, data, directory: Directory.Cache });
    }
    let k = sent;
    while (k < landed && out[k] !== last && !growing.has(out[k])) k++; // the picture still on screen may still grow longer
    const until = k < out.length ? Math.min(out[k].t0, now) : now;
    await Native!.overlaysMore({ items: out.slice(sent, k), until });
    sent = k;
    sentAt = performance.now();
  };
  // PNGs are made by workers (one per spare core) from a copy of the picture; the canvas is free again at once
  const nw = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
  const src = `onmessage=async(e)=>{const{id,bmp,type,quality}=e.data;const c=new OffscreenCanvas(bmp.width,bmp.height);c.getContext('2d').drawImage(bmp,0,0);bmp.close();postMessage({id,blob:await c.convertToBlob({type,quality})})}`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const workers = typeof OffscreenCanvas !== 'undefined' ? Array.from({ length: nw }, () => new Worker(url)) : [];
  const waiting = new Map<number, (b: Blob) => void>();
  for (const w of workers) w.onmessage = (e: MessageEvent<{ id: number; blob: Blob }>) => (waiting.get(e.data.id)?.(e.data.blob), waiting.delete(e.data.id));
  let jobs = 0;
  // (animated stickers make a picture per frame: WebP is ~10× lighter than PNG, and all of it crosses the bridge)
  const encode = async (c: HTMLCanvasElement, webp = false): Promise<Blob> => {
    if (!workers.length) return new Promise<Blob>((ok, no) => c.toBlob((x) => (x ? ok(x) : no(new Error('png'))), webp ? 'image/webp' : 'image/png', 0.95));
    const id = jobs++;
    const bmp = await createImageBitmap(c);
    return new Promise<Blob>((ok) => {
      waiting.set(id, ok);
      workers[id % workers.length].postMessage({ id, bmp, type: webp ? 'image/webp' : 'image/png', quality: 0.95 }, [bmp]);
    });
  };
  // several pictures at once, each on its own small canvas
  const flying: { e: (typeof out)[number]; blob: Promise<Blob>; c: HTMLCanvasElement }[] = [];
  const spare: HTMLCanvasElement[] = [];
  const land = async () => {
    const f = flying.shift()!;
    const blob = await f.blob;
    spare.push(f.c);
    f.e.off = off;
    f.e.len = blob.size;
    off += blob.size;
    parts.push(blob);
    pending += blob.size;
    landed++;
    if (pending > 1 << 20 || performance.now() - sentAt > 300) await flush();
  };
  const save = async (box: { x: number; y: number; w: number; h: number }, t0: number, t1: number, more?: Partial<OvPic>, webp = false) => {
    if (more?.k && more.px !== undefined && more.py !== undefined) {
      // the GPU turns / scales around the pivot, which must lie inside the picture (the still part of a caption with
      // its word taken out may not cover the caption's centre)
      const x0 = Math.max(0, Math.min(box.x, Math.floor(more.px) - 1)), y0 = Math.max(0, Math.min(box.y, Math.floor(more.py) - 1));
      const x1 = Math.min(W, Math.max(box.x + box.w, Math.ceil(more.px) + 1)), y1 = Math.min(H, Math.max(box.y + box.h, Math.ceil(more.py) + 1));
      box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    const c = spare.pop() ?? document.createElement('canvas');
    c.width = box.w;
    c.height = box.h;
    c.getContext('2d', { willReadFrequently: cpu })!.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    const e: OvPic = { file, off: 0, len: 0, t0, t1, x: box.x, y: box.y, ...more };
    area += box.w * box.h;
    out.push(e);
    flying.push({ e, c, blob: encode(c, webp) });
    lapse('encode');
    if (flying.length > 3 * nw + 2) await land();
    lapse('save');
  };
  const rigid = (c: Clip, a: number, b: number, kara = false) => {
    if (c.type !== 'text') return null;
    const t = c as TextClip;
    const st = t.style;
    if ((st.karaoke && !kara) || st.shape || t.track || Object.values(t.keyframes ?? {}).some((k) => k?.length)) return null;
    const px = Math.max(4, st.fontSize * H);
    const k: number[] = [];
    let still = true;
    for (let f = 0; a + f / fps < b - 1e-4; f++) {
      const s = animState(t, a + f / fps);
      if (s.blur > 0.002 || s.wipe < 1 || s.reveal < 1 || s.hue || s.glow || s.chars.length) return null;
      if (s.sx !== s.sy && (st.rotation || s.rot)) return null; // (the GPU scales before turning)
      k.push(s.alpha, s.scale * s.sx, s.scale * s.sy, s.rot, s.dx * px, s.dy * px);
      if (s.alpha !== 1 || s.scale * s.sx !== 1 || s.scale * s.sy !== 1 || s.rot || s.dx || s.dy) still = false;
    }
    return { clip: t, px: st.x * W, py: st.y * H, k: still ? undefined : k };
  };
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    if (b - a < 1e-4) continue;
    const on = clips.filter((c) => c.start < b - 1e-4 && c.start + c.duration > a + 1e-4);
    if (!on.length) continue;
    const moving = on.some((c) => isAnimated(c, job.media));
    if (on.some(blended)) {
      // a blended sticker: one picture per group (see blendGroups), each on its own layer, native blends it
      const groups = blendGroups(on, job.tracks).map((g) => g.map((c) => (blended(c) ? ({ ...c, blend: undefined } as Clip) : c)));
      const modes = blendGroups(on, job.tracks).map((g) => (blended(g[0]) ? Math.max(0, BLENDS.indexOf((g[0] as MediaClip).blend!)) : 0));
      const step = moving ? 1 / fps : b - a;
      const prevs: (Uint32Array | null)[] = groups.map(() => null);
      const lasts: (OvPic | null)[] = groups.map(() => null);
      for (let t = a; t < b - 1e-4; t += step) {
        const t1 = Math.min(b, t + step);
        if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
        now = t;
        const time = moving ? t : (a + b) / 2;
        for (let g = 0; g < groups.length; g++) {
          const { px, box } = look(time, groups[g]);
          const prev = prevs[g];
          if (prev && prev.length === px.length && px.every((v, k) => v === prev[k])) {
            if (lasts[g]) lasts[g]!.t1 = t1;
            continue;
          }
          prevs[g] = px;
          if (lasts[g]) growing.delete(lasts[g]!);
          lasts[g] = null;
          if (!box) continue;
          ctx.clearRect(0, 0, W, H);
          renderFrame(ctx, W, H, { time, tracks, clips: groups[g], settings, getSource: source(time), pool });
          await save(box, t, t1, { layer: blendBase + g, blend: modes[g] });
          lasts[g] = out[out.length - 1];
          growing.add(lasts[g]!);
        }
      }
      growing.clear();
      last = null;
      continue;
    }
    // a text whose animation only moves / scales / turns / fades it as a whole («pop», «fade»… of captions): drawn
    // once at rest, the GPU animates it (one picture instead of one per frame)
    // word-by-word captions whose word jumps («pop», «bounce»…): per word, the still part and the word at rest; the GPU
    // makes the word jump (and does the caption's own whole-text animation)
    const kc = moving && on.length === 1 && on[0].type === 'text' && (on[0] as TextClip).style.karaoke && !(on[0] as TextClip).style.rotation ? (on[0] as TextClip) : null;
    const kr = kc && karaokeMotion(kc, a).jumps ? rigid(kc, a, b, true) : null;
    if (kc && kr) {
      const rest = { ...kc, animation: 'none', anim: undefined } as TextClip;
      const fpx = Math.max(4, kc.style.fontSize * H) * (kc.style.scale ?? 1);
      const nf = Math.max(1, Math.ceil((b - a) * fps - 1e-6));
      for (let f0 = 0; f0 < nf; ) {
        if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
        const act = karaokeMotion(kc, a + f0 / fps).act;
        let f1 = f0 + 1;
        while (f1 < nf && karaokeMotion(kc, a + f1 / fps).act === act) f1++;
        const [s0, s1] = [a + f0 / fps, Math.min(b, a + f1 / fps)];
        const mid = (s0 + s1) / 2;
        now = s0;
        const cap = (f: number) => (kr.k ? kr.k.slice(f * 6, f * 6 + 6) : [1, 1, 1, 0, 0, 0]);
        for (const part of ['base', 'word'] as const) {
          karaokeSplit.part = part;
          try {
            const { box } = look(mid, [rest]);
            if (!box) continue;
            ctx.clearRect(0, 0, W, H);
            renderFrame(ctx, W, H, { time: mid, tracks, clips: [rest], settings, getSource: () => null, pool });
            if (part === 'base') {
              await save(box, s0, s1, { px: kr.px, py: kr.py, k: kr.k?.slice(f0 * 6, f1 * 6), kf: fps, layer: 0 });
              continue;
            }
            // the word: its centre P moves with the caption (around the caption's centre C) and jumps on its own
            const P = [box.x + box.w / 2, box.y + box.h / 2], C = [kr.px, kr.py];
            const k: number[] = [];
            for (let f = f0; f < f1; f++) {
              const [al, sx, sy, deg, dx, dy] = cap(f);
              const m = karaokeMotion(kc, a + f / fps);
              const vx = (P[0] - C[0]) * sx, vy = (P[1] - C[1] + m.lift * fpx) * sy;
              const r = (deg * Math.PI) / 180;
              const X = C[0] + dx + vx * Math.cos(r) - vy * Math.sin(r), Y = C[1] + dy + vx * Math.sin(r) + vy * Math.cos(r);
              const js = m.scale / m.rest;
              k.push(al, sx * js, sy * js, deg, X - P[0], Y - P[1]);
            }
            await save(box, s0, s1, { px: P[0], py: P[1], k, kf: fps, layer: 1 });
          } finally {
            karaokeSplit.part = '';
          }
        }
        f0 = f1;
      }
      last = null;
      continue;
    }
    const rig = moving && on.length === 1 ? rigid(on[0], a, b) : null;
    if (rig) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      now = a;
      const rest = { ...rig.clip, animation: 'none', anim: undefined } as TextClip;
      const { box } = look((a + b) / 2, [rest]);
      if (box) {
        ctx.clearRect(0, 0, W, H);
        renderFrame(ctx, W, H, { time: (a + b) / 2, tracks, clips: [rest], settings, getSource: () => null, pool });
        await save(box, a, b, { px: rig.px, py: rig.py, k: rig.k, kf: fps });
      }
      last = null;
      continue;
    }
    const step = moving ? 1 / fps : b - a;
    let prev: Uint32Array | null = null;
    last = null; // the picture shown up to now in this stretch (null: nothing)
    for (let t = a; t < b - 1e-4; t += step) {
      const t1 = Math.min(b, t + step);
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      now = t;
      const time = moving ? t : (a + b) / 2;
      at = performance.now();
      const { px, box } = look(time, on);
      lapse('probe');
      // animated captions (word by word…) only change now and then: a frame like the last one just stretches it
      if (prev && px.length === prev.length) {
        let same = true;
        for (let k = 0; k < px.length; k++) if (px[k] !== prev[k]) { same = false; break; }
        if (same) {
          if (last) last.t1 = t1;
          continue;
        }
      }
      prev = px;
      last = null;
      if (!box) continue;
      ctx.clearRect(0, 0, W, H);
      renderFrame(ctx, W, H, { time, tracks, clips: on, settings, getSource: source(time), pool });
      drawDecorations(ctx, W, H, time, on, job.media);
      lapse('draw');
      await save(box, t, t1, undefined, moving);
      lapse('save');
      last = out[out.length - 1];
    }
  }
  at = performance.now();
  while (flying.length) await land();
  workers.forEach((w) => w.terminate());
  avatarSlots.forEach(releaseAvatarSlot);
  URL.revokeObjectURL(url);
  last = null;
  now = end;
  await flush();
  await Native!.overlaysMore({ done: true });
  lapse('save');
  console.info(`[LeoNative] overlays: probe ${Math.round(ms.probe)} ms, draw ${Math.round(ms.draw)} ms, encode ${Math.round(ms.encode)} ms, save ${Math.round(ms.save)} ms, ${Math.round(off / 1024)} KB, ${Math.round(area / Math.max(1, out.length) / 1000)} kpx each`);
  return out;
}

export async function exportVideoNative(plan: Plan, job: ExportJob, opts: ExportOptions, onProgress: (p: number, label: string) => void, signal: AbortSignal): Promise<Blob | SavedVideo> {
  const t0 = performance.now();
  const { segs, extras } = plan;
  const Fs = extras.mix || extras.overlays.length ? await import('@capacitor/filesystem') : null;
  const lap = (what: string) => <T,>(v: T) => (console.info(`[LeoNative] ${what} at ${Math.round(performance.now() - t0)} ms`), v);
  const luts = lap('colour cubes')(extras.colour.map(colourCube));
  const shaders = lap('shaders')(extras.shaders.map((x) => colorPass.nativeSpec(x.clip, x.w, x.h)));
  // the sound is mixed while the video exports: native reserves its track and encodes it once audioReady() comes
  const audio = extras.mix ? 'leo-mix.wav' : undefined;
  let mixing: Promise<void> | undefined;
  const ovSpans = extras.overlays.map((c) => [c.start, c.start + c.duration] as [number, number]);
  const ovLayers = extras.overlays.some((c) => c.type === 'text' && (c as TextClip).style.karaoke) ? 2 : 1;
  if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
  let first = true;
  const sub = await Native!.addListener('progress', (e) => {
    if (first && e.progress > 0) {
      first = false;
      console.info(`[LeoNative] JS first progress ${Math.round(e.progress * 100)} % at ${Math.round(performance.now() - t0)} ms`);
    }
    onProgress(Math.min(0.99, e.progress), 'Exportando con el motor nativo');
  });
  const abort = () => void Native!.cancel();
  signal.addEventListener('abort', abort);
  try {
    // (export is called first: Capacitor runs calls in order, so audioReady always arrives after it)
    const exporting = Native!.export({ segments: segs, width: opts.width, height: opts.height, bitrate: opts.bitrate ?? Math.round(opts.width * opts.height * opts.fps * 0.1), fps: opts.fps, name: opts.saveName, jsT: Date.now(), audio, audioPending: !!audio, luts, shaders, bg: extras.bg, transitions: plan.trs.length ? plan.trs : undefined, layers: extras.layers.length ? extras.layers : undefined, ovSpans, ovLayers, ovBlend: blendLayers(extras.overlays, job.tracks) });
    // texts / stickers: drawn now, while native exports (it waits for them only if it gets ahead)
    const drawing = extras.overlays.length
      ? writeOverlays(job, extras.overlays, opts.width, opts.height, opts.fps, Fs!, signal, ovLayers).then(
          (o) => lap(`${o.length} overlay pictures drawn`)(0),
          (e) => (console.warn('[LeoNative] overlays failed', e), Native!.overlaysMore({ done: true }), Native!.cancel()),
        )
      : undefined;
    if (extras.mix)
      mixing = writeMix(job, Fs!).then(
        () => (lap('sound mixed')(0), Native!.audioReady({ ok: true })),
        (e) => (console.warn('[LeoNative] mix failed', e), Native!.audioReady({ ok: false })),
      );
    const r = await exporting;
    await mixing;
    await drawing;
    const { path, ms } = r;
    console.info(`[LeoNative] JS got the result at ${Math.round(performance.now() - t0)} ms (native ${ms} ms)`);
    if (r.uri && r.where) return { saved: { where: r.where, uri: r.uri, size: r.size ?? 0 } };
    try {
      const blob = await (await fetch(Capacitor.convertFileSrc(`file://${path}`))).blob();
      return new File([blob], path.split('/').pop()!, { type: 'video/mp4' });
    } finally {
      void Native!.remove({ path });
    }
  } catch (e) {
    if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
    throw e;
  } finally {
    signal.removeEventListener('abort', abort);
    void sub.remove();
  }
}
