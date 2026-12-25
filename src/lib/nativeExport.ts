import { Capacitor, registerPlugin } from '@capacitor/core';
import { isMediaClip, type MediaClip } from '../types';
import { MAIN_TRACK } from '../store/editor';
import { flattenLeaves, wireEnvelope, type Leaf } from './timeline';
import { animated } from './keyframes';
import type { ExportJob, ExportOptions, SavedVideo } from './exporter';
import type { BlendMode, Clip, MediaItem, TextClip, Track } from '../types';
import { renderFrame, animState as clipAnim, type FrameSource } from './render';
import { audibleLeaves, mixTimelineAudio } from './audioMix';
import { decodeWithFx } from '../ai/voice';
import { beginTask, endTask, updateTask } from './busy';
import { colorPass, hexRgb, MASK_TYPES, needsColorPass } from './gl';
import { animFrame, animsReady } from './animatedImage';
import { avatarFrame, releaseAvatarSlot } from './avatars';
import { effectDef } from './effects';
import { drawFxOverlay } from './fxOverlay';
import { projectDuration } from '../store/editor';
import { animState } from './textStyles';
import { karaokeMotion, karaokeSplit } from './textDraw';
import { t } from '../i18n';
import { cutLeaf, placeIn, type Place } from './compoundPlace';
import { animOk, blended, blendLayers, decoClones, decoOff, decoRate, decoration, MASK_BLUR_ANIM, overlayOk, planOverlays, toB64, writeOverlays, type OvPic } from './nativeOverlays';
import { relightNative } from './relightGL';
import { relightRig } from './relight';
import { facesAt } from './faceTrack';
import { exportDuration } from './exporter';
import { transitionWindows } from './transitions';
import { glAssetsReady } from './glTransition';
import { nativeTransitionGlsl } from './nativeTransitions';
import { noteEngine } from './engineLog';
import { stabAt } from './stabilize';
import { echoPlan } from './frameEcho';
import { prefs } from '../store/prefs';
import { objectFile, videoCutoutReady } from './nativeAi';
import { isObjectCut, nativeMask, needsPerson, stageMasks } from './objectMask';
import { aiFxDef, isFaceFx } from './aiEffects';

/** «Quitar fondo» on video clips can go native (RVM on the phone, RemoveBgPass.java): set by stageForNative */
let videoCutout = false;
/**
 * «Efectos IA › Cara»: FaceFx.java finds the faces of each frame inside the export / preview itself (the frame made
 * small on the GPU, MediaPipe on NativeVisionPlugin's thread); here only the face model is made ready once.
 */
let facesNative = false;
async function stageFaces(clips: Clip[]) {
  const has = (cs: Clip[]): boolean => cs.some((c) => isMediaClip(c) && ((c.type === 'video' && !!c.aiFx && isFaceFx(c.aiFx.id)) || (!!c.compound && has(c.compound.clips))));
  if (facesNative || !has(clips)) return;
  const { nativeFacesReady } = await import('./nativeVision');
  const { FACE_MODEL_URL } = await import('./faceRetouch');
  facesNative = await nativeFacesReady(FACE_MODEL_URL);
}

/**
 * Native export on Android (AndroidX Media3, see android/.../NativeExportPlugin.java and docs/agents/native-engine.md).
 * Step 1: only projects made of main-track video pieces (trim, speed, mute) go native; anything else (texts, effects,
 * overlays, music…) keeps using the web exporter until the native one learns it.
 */
interface NativePlugin {
  export(o: { segments: Seg[]; width: number; height: number; bitrate: number; fps: number; name?: string; jsT: number; audio?: string; audioPending?: boolean; luts?: { n: number; data: string }[]; shaders?: ReturnType<typeof colorPass.nativeSpec>[]; ovSpans?: [number, number, number][]; blendBase?: number; ovBlend?: number; decoLayer?: number; decoSpans?: [number, number][]; bg?: Bg; notify?: Record<string, string>; transitions?: TrSeg[]; layers?: Seg[][] }): Promise<{ path: string; ms: number; uri?: string; where?: string; size?: number }>;
  cancel(): Promise<void>;
  previewLoad(o: PreviewArgs & { at: number }): Promise<{ duration: number }>;
  previewPlace(o: { x: number; y: number; w: number; h: number; bg?: string }): Promise<void>;
  previewPlay(o: { at: number }): Promise<void>;
  previewPause(): Promise<{ t?: number }>;
  previewSeek(o: { at: number }): Promise<void>;
  previewPark(o: { at: number }): Promise<void>;
  voiceFx(o: { uri: string; mode: string; from: number; to: number; ep?: string }): Promise<{ pcm: string; ms: number }>;
  previewStop(): Promise<void>;
  previewAudio(o: { path?: string; dur?: number; from?: number; until?: number }): Promise<void>;
  mixFile(o: { path: string; bytes: number; fresh?: boolean; from?: string }): Promise<void>;
  mixClean(o: { keep: string[] }): Promise<void>;
  mixWrite(o: { path: string; offset: number; data: string }): Promise<void>;
  copiesStatus(): Promise<{ total: number; done: number; busy: boolean }>;
  mixNative(o: { path: string; bytes: number; from: number; to: number; fresh?: boolean; pieces: NativeMixPiece[] }): Promise<{ ms: number }>;
  renderSize(): Promise<{ bytes: number }>;
  renderClear(): Promise<void>;
  addListener(e: 'previewTime', f: (e: { t: number; playing: boolean; av?: number }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(e: 'previewEnded' | 'previewError', f: (e: { error?: string }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(e: 'voiceProgress', f: (e: { uri: string; mode: string; p: number }) => void): Promise<{ remove: () => Promise<void> }>;
  audioReady(o: { ok: boolean }): Promise<void>;
  overlaysMore(o: { items?: OvPic[]; until?: number; done?: boolean }): Promise<void>;
  remove(o: { path: string }): Promise<void>;
  stage(o: { key: string; data?: string; first?: boolean; last?: boolean; check?: boolean }): Promise<{ uri?: string | null }>;
  addListener(ev: 'progress', cb: (e: { progress: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
interface Seg {
  uri: string;
  /** «Quitar fondo» (RVM on the GPU, RemoveBgPass.java) */
  removeBg?: boolean;
  /** «Animal u objeto»: the mask file to cut with instead of the model (ObjectTrack.java) */
  obj?: string;
  /** «Efecto IA» on the same matte (AiFx.java): colour 0…1, intensity 0…1 (one, or one per output frame at `fps`),
   * the clip's own time where the piece starts, and the size the web version works at (its sizes are in those pixels) */
  aiFx?: { id: string; col: [number, number, number]; k: number[]; fps: number; t0: number; ew: number; eh: number };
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
  /** «Nitidez al ampliar» on: native places the picture with FSR when it is enlarged (FsrPass.java) */
  sharp?: boolean;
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
  /** «Estabilizador»: [u, v, a, k] (stabAt) every 1/stabFps s of this piece's output — native StabilizePass */
  stab?: number[];
  stabFps?: number;
  /** blurred / wipe / iris Animaciones: [blur px at 1920, l, t, r, b, iris] every 1/keyFps s — AnimMaskPass + BlurPass */
  am?: number[];
  /** «Desenfoque de movimiento»: seconds back of the picture, [at, w] per echo (frameEcho.ts echoPlan) — EchoPass */
  echo?: { base: number; echoes: number[] };
  /** a photo (its MIME type) shown for the piece's length, with its size in pixels */
  image?: string;
  srcW?: number;
  srcH?: number;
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
  /** after `a`: an empty piece (an outgoing compound shows nothing after its inner clip ends) */
  aTail?: Seg;
  b: Seg;
  /** before `b`: its first frame held, or an empty piece (an incoming compound before its inner clip starts) */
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
  colour: Coloured[];
  /** clips whose colour pass runs natively as Leo's own shader (seg.shader = index), with their source size */
  shaders: { clip: MediaClip; w: number; h: number }[];
  /** overlay video tracks (picture-in-picture), front-most first: each a list of pieces with their t0 / t1 */
  layers: Seg[][];
}
type Plan = { segs: Seg[]; trs: TrSeg[]; extras: Extras };

const Native = Capacitor.isNativePlatform() ? registerPlugin<NativePlugin>('NativeExport') : null;
export const nativePlugin = Native;

/** What the native preview plays (the export's description without texts / stickers or sound: the page does those). */
export interface PreviewArgs { segments: Seg[]; width: number; height: number; fps: number; bitrate: number; jsT: number; luts: { n: number; data: string }[]; shaders: ReturnType<typeof colorPass.nativeSpec>[]; bg?: Bg; transitions?: TrSeg[]; layers?: Seg[][] }

/**
 * The native preview's description of the project at width x height, or why it can't play it (then the web preview
 * plays it, as today). Besides what the native export can't do: whatever the page can't draw over the native picture
 * (an effect decoration belongs to its clip's picture, a blended sticker needs the picture under it, a photo frame).
 */
/** set while the preview's plan is made: a few export refusals that only change a detail are let through there */
let previewing = false;
export function nativePreviewArgs(job: ExportJob, width: number, height: number, fps = 30): PreviewArgs | string {
  if (!Native) return 'not on Android';
  if (job.settings.frame || job.settings.frameShape) return 'photo frame';
  previewing = true;
  let r: ReturnType<typeof nativeSegmentsWhy>;
  try {
    r = nativeSegmentsWhy(job, fps);
  } finally {
    previewing = false;
  }
  if (typeof r === 'string') return r;
  const { segs, extras } = r;
  if (blendLayers(extras.overlays, job.tracks)) return 'blended sticker';
  if (extras.overlays.some((o) => decoClones.has(o as MediaClip) || (o.type !== 'text' && decoration(o as MediaClip)))) return 'effect decoration';
  return {
    segments: segs, width, height, fps, bitrate: 1, jsT: Date.now(),
    luts: extras.colour.map(colourCube), shaders: extras.shaders.map((x) => colorPass.nativeSpec(x.clip, x.w, x.h)),
    bg: extras.bg, transitions: r.trs.length ? r.trs : undefined, layers: extras.layers.length ? extras.layers : undefined,
  };
}

const isDefaultAdjust = (a: MediaClip['adjust']) => Object.values(a ?? {}).every((v) => !v);

/** The native segments for this job, or null when something in it is not supported natively yet (the reason is logged). */
export function nativeSegments(job: ExportJob, fps = 30, log = false): Plan | null {
  const r = nativeSegmentsWhy(job, fps);
  if (typeof r === 'string' && log && r !== 'off') noteEngine('export', 'web', r);
  return typeof r === 'string' ? null : r;
}

/**
 * Videos Leo made itself (Cámara lenta fluida, a flattened compound, a reversed clip…) live in the web side only, so native
 * can't read them. When they are all that keeps a project from the native export, copy them once to a file the app owns.
 */
export async function stageForNative(job: ExportJob, fps = 30, onProgress?: (p: number, label: string) => void, preview = false): Promise<ExportJob> {
  if (!Native) return job;
  await glAssetsReady(job.clips).catch(() => undefined); // the GL transitions' shaders (nativeTransitions.ts)
  // «Quitar fondo» on a video: its model on the phone first (downloaded once), else the web exporter does it
  const cuts = (cs: Clip[]): boolean => cs.some((c) => isMediaClip(c) && (needsPerson(c) || (!!c.compound && cuts(c.compound.clips))));
  await stageMasks(job.clips, objectFile).catch((e) => console.warn('[LeoNative] object masks', e));
  await stageFaces(job.clips).catch((e) => console.warn('[LeoNative] faces', e));
  if (cuts(job.clips)) videoCutout = await videoCutoutReady().catch(() => false);
  // (the preview has its own check, nativePreviewArgs: the export's — sound mix, texts… — doesn't apply to it, and it
  // kept videos made inside Leo, e.g. «Cámara lenta fluida» / combined clips, off the native preview)
  if (!preview && nativeSegments(job, fps)) return job;
  const need = job.media.filter((m) => (m.kind === 'video' || m.kind === 'image') && !m.sourceUri && !m.missing && m.file);
  if (!need.length) return job;
  const probe = { ...job, media: job.media.map((m) => (need.includes(m) ? { ...m, sourceUri: 'file:///pending' } : m)) };
  if (!preview && typeof nativeSegmentsWhy(probe, fps) === 'string') return job; // something else needs the web exporter anyway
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
  // 256 KB pieces: each one is turned to text on the page (4 MB held it ~120 ms, 512 KB ~45 ms, right after a photo
  // tool's save on the S22)
  const CH = 256 << 10;
  for (let o = 0; !uri && o < f.size; o += CH) {
    const buf = new Uint8Array(await f.slice(o, o + CH).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const r = await Native.stage({ key, data: btoa(bin), first: o === 0, last: o + CH >= f.size });
    if (o + CH >= f.size) uri = r.uri ?? undefined;
  }
  return uri;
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

/** Colour that is the same for every pixel of a given colour (so it can become a cube): no vignette, blur, grain… */
const perPixelColour = (c: MediaClip) => {
  const a = c.adjust ?? ({} as MediaClip['adjust']);
  return !(a.vignette || a.sharpen || a.blur || a.clarity || a.dehaze || a.grain || c.effect);
};
const audioKey = (p: string) => p === 'volume';

/** Why this clip (or compound) can't be done natively yet, or '' when it can. Sound is mixed by Leo, so audio settings are fine. */
function unsupported(c: MediaClip, outer = false): string {
  const bad =
    (needsPerson(c) && !videoCutout) ||
    // (a photo would run the model on every output frame: the page finds its person once)
    (c.aiFx && c.type !== 'video') ||
    // («Cara» effects follow the faces with the page's face model: drawn by the page)
    (c.aiFx && isFaceFx(c.aiFx.id) && !facesNative) ||
    // (a blend mode is baked into the colour cube, the key must see the colour before Leo's shader: neither goes with it)
    ((blended(c) || c.chroma?.on) && !perPixelColour(colourOnly(c))) ||
    Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && !p.startsWith('transform.') && !p.startsWith('mask.') && !p.startsWith('chroma.') && p !== 'opacity' && p !== 'aiFx.intensity' && !audioKey(p)) ||
    // (a compound's still place and opacity are folded into its leaf: pieceOf)
    (outer && c.type === 'compound' && !!compoundWhy(c));
  if (!bad) return '';
  const def: Record<string, unknown> = { volume: 1, opacity: 1, speed: 1, removeBg: false, adjust: undefined, transform: undefined, keyframes: undefined, muted: undefined, fadeIn: 0, fadeOut: 0 };
  const skip = ['id', 'trackId', 'start', 'duration', 'mediaId', 'type', 'trimStart', 'compound', 'link'];
  return Object.entries(c)
    .filter(([k, v]) => !skip.includes(k) && !(k in def && (def[k] === undefined || def[k] === v)) && v != null && v !== false && JSON.stringify(v) !== '{}')
    .map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 80)}`)
    .join(' ') + (!isDefaultAdjust(c.adjust) ? ' adjust=' + JSON.stringify(c.adjust) : '') + (Object.values(c.keyframes ?? {}).some((k) => k?.length) ? ' keyframes=' + Object.keys(c.keyframes!).join(',') : '');
}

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

/**
 * Blurred, wipe and iris Animaciones of a piece (native AnimMaskPass + BlurPass), sampled once per output frame like
 * sampleTransform: [blur px at 1920 wide (with «Desenfocar»), reveal l, t, r, b, iris].
 */
function sampleAnimFx(l: Leaf, fps: number, blur = 0): Pick<Seg, 'am'> {
  const c = l.clip;
  if (![c.animIn, c.animOut].some((a) => a && MASK_BLUR_ANIM.has(a.name))) return {};
  const am: number[] = [];
  const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
  for (let i = 0; i <= n; i++) {
    const local = c.start + (l.src0 + (i / fps) * l.rate - c.trimStart) / c.speed;
    const a = clipAnim(c, local);
    const r = a.reveal ?? { l: 0, t: 0, r: 0, b: 0 };
    am.push(blur + a.blur, r.l, r.t, r.r, r.b, a.iris);
  }
  return { am };
}

/** «Efecto IA» of a piece for native AiFx.java (render.ts drawMedia: the picture at 1.25 × its size on screen, at most its own). */
function aiFxOf(l: Leaf, m: MediaItem, W: number, H: number, fps: number): Pick<Seg, 'aiFx'> {
  const c = l.clip as MediaClip;
  const def = aiFxDef(c.aiFx?.id);
  if (!c.aiFx || !def || (isObjectCut(c) && !nativeMask(c))) return {}; // (the object isn't followed yet: as render.ts)
  const cr = c.crop;
  const fit = Math.min(W / (m.width! * (cr ? 1 - cr.l - cr.r : 1)), H / (m.height! * (cr ? 1 - cr.t - cr.b : 1))) * c.transform.scale;
  const s = Math.min(1, fit * 1.25);
  const at = (t: number) => Math.max(0, Math.min(1, animated(c, c.start + (l.src0 + t * l.rate - c.trimStart) / c.speed).aiFx!.intensity / 100));
  const k = c.keyframes?.['aiFx.intensity']?.length ? Array.from({ length: Math.ceil((l.t1 - l.t0) * fps) + 1 }, (_, i) => at(i / fps)) : [at(0)];
  const col = cssRgb(c.aiFx.color ?? def.color ?? '#ffffff') ?? [1, 1, 1];
  return {
    aiFx: { id: def.id, col: [col[0], col[1], col[2]], k, fps, t0: (l.src0 - c.trimStart) / c.speed, ew: Math.max(1, Math.round(m.width! * s)), eh: Math.max(1, Math.round(m.height! * s)) },
  };
}

/** «Desenfoque de movimiento» (frameEcho.ts) for native EchoPass: the main picture's delay and [at, w] of each echo. */
function echoOf(c: MediaClip): Pick<Seg, 'echo'> {
  if (!(c.effect && c.effect.intensity > 0 && effectDef(c.effect.id)?.echo)) return {};
  const p = echoPlan(c.effect);
  return p.echoes.length ? { echo: { base: p.base, echoes: p.echoes.flatMap((e) => [e.at, e.w]) } } : {};
}

/** «Estabilizador» of a piece, sampled once per output frame like sampleTransform (stabAt works in source time). */
function sampleStab(l: Leaf, fps: number): Pick<Seg, 'stab' | 'stabFps'> {
  if (!stabAt(l.clip, l.src0)) return {};
  const stab: number[] = [];
  const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
  for (let i = 0; i <= n; i++) {
    const s = stabAt(l.clip, l.src0 + (i / fps) * l.rate)!;
    stab.push(s.u, s.v, s.a, s.k);
  }
  return { stab, stabFps: fps };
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
interface Look { l: Leaf; m: MediaItem; lut?: number; shader?: number; blur?: number; bgBlur?: boolean; anc?: MediaClip[] }

/** «Iluminación» of a piece (render.ts relightFrame), or undefined without one. */
function lightOf(l: Leaf, fps: number) {
  const r = l.clip.relight;
  if (!r?.on || !r.data || r.strength <= 0) return undefined;
  const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
  return relightNative(Array.from({ length: n }, (_, i) => facesAt(r.data!, l.src0 + (i / fps) * l.rate)), fps, relightRig(r));
}

/** A photo's MIME type for Media3 (it picks the image loader by it): the file's own, else from its name. */
function photoMime(m: MediaItem): string {
  const t = (m.file as Blob | undefined)?.type;
  if (t?.startsWith('image/')) return t;
  const ext = /\.(\w+)$/.exec(m.name)?.[1]?.toLowerCase();
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'heic' || ext === 'heif' ? 'image/heif' : 'image/jpeg';
}

/** An empty (black / background) piece of the timeline between t0 and t1. */
const empty = (t0: number, t1: number): Seg => ({ uri: '', startMs: 0, endMs: Math.round((t1 - t0) * 1000), speed: 1, muted: true, x: 0, y: 0, scale: 1, rotation: 0, at: t0 });

/** The compound clip (top level, on the main track) a leaf is the picture of, if it is one level deep. */
function compoundOf(l: Leaf, clips: Clip[]): MediaClip | undefined {
  const ks = l.key.split('/');
  const c = ks.length === 2 ? clips.find((x) => x.id === ks[0]) : undefined;
  return c?.type === 'compound' && c.compound ? (c as MediaClip) : undefined;
}

/** When the leaf's own clip is active, in outer seconds (a compound shows it only then). */
function innerSpan(l: Leaf): [number, number] {
  const c = l.clip as MediaClip;
  return [l.t0 + (c.trimStart - l.src0) / l.rate, l.t0 + (c.trimStart + c.duration * c.speed - l.src0) / l.rate];
}

/** Does any other clip of the leaf's compound show something between outer times t0 and t1? */
function othersShow(l: Leaf, clips: Clip[], t0: number, t1: number): boolean {
  const cmp = compoundOf(l, clips);
  if (!cmp) return true;
  const local = (t: number) => cmp.trimStart + (t - cmp.start) * cmp.speed;
  const [u0, u1] = [local(t0), local(t1)];
  return cmp.compound!.clips.some((c) => c.id !== l.clip.id && c.type !== 'audio' && c.start < u1 - 1e-4 && c.start + c.duration > u0 + 1e-4);
}

/** A compound's leaf can be a transition side when it is one level deep and the compound is only that picture there. */
function compoundSide(l: Leaf, clips: Clip[]): boolean {
  return !!compoundOf(l, clips);
}

/** The compounds around a leaf, outermost first (its key is "outer/inner/leaf"). */
function ancestorsOf(l: Leaf, clips: Clip[]): MediaClip[] {
  const out: MediaClip[] = [];
  let list = clips;
  for (const id of l.key.split('/').slice(0, -1)) {
    const c = list.find((x) => x.id === id);
    if (!c || c.type !== 'compound' || !c.compound) break;
    out.push(c as MediaClip);
    list = c.compound.clips;
  }
  return out;
}

/** Does a compound move, scale, turn, flip or fade its picture (folded by native into its leaf's place)? */
const placed = (c: MediaClip) => moves(c) || !!(c.crop || c.transform.x || c.transform.y || c.transform.scale !== 1 || c.transform.rotation || c.flipX || c.flipY || c.opacity !== 1);

/** What a compound around a leaf has that native can't fold into the leaf yet, or ''. */
function compoundWhy(c: MediaClip): string {
  const keyed = Object.entries(c.keyframes ?? {}).filter(([p, k]) => k?.length && !audioKey(p) && !p.startsWith('transform.') && p !== 'opacity').map(([p]) => p);
  const bad = [
    !animOk(c) && 'animation with blur / wipe / iris', blended(c) && 'blend', c.mask && 'mask',
    c.chroma?.on && 'chroma', needsColorPass(c) && !perPixelColour(colourOnly(c)) && 'colour that is not the same for every pixel (vignette, grain, effect…)', c.adjust?.blur && 'Desenfocar', c.aiFx && 'aiFx', c.removeBg && 'removeBg', keyed.length && 'keyframes=' + keyed.join(','),
  ].filter(Boolean);
  return bad.length ? 'compound: ' + bad.join(' ') : '';
}

/**
 * Where each compound around a leaf puts its picture at outer time T (keyframes + Animaciones + Movimiento, as
 * drawMedia does them), outermost first, or why native can't fold it: a stretch (sx ≠ sy) or a Destello (a white
 * rectangle over the whole compound canvas) has no place in the leaf's.
 */
type AncAt = { p: Place; alpha: number; shift: [number, number] };
function ancestorsAt(anc: MediaClip[], T: number, W: number, H: number): AncAt[] | string {
  const out: AncAt[] = [];
  let t = T;
  for (const a of anc) {
    const k = moves(a) ? animated(a, t) : a;
    const an = a.animIn || a.animOut || a.animLoop || a.motion ? clipAnim(k, t) : undefined;
    if (an && Math.abs(an.sx - an.sy) > 1e-4) return 'compound animation that stretches its picture';
    if (an?.flash) return 'compound animation with a flash';
    const tr = k.transform;
    // "Recortar" on the compound: drawMedia fits the kept part of its canvas, centred on that part
    const cr = a.crop;
    const fit = cr ? Math.min(1 / Math.max(1e-3, 1 - cr.l - cr.r), 1 / Math.max(1e-3, 1 - cr.t - cr.b)) : 1;
    out.push({
      p: { x: tr.x + (an?.dx ?? 0), y: tr.y + (an?.dy ?? 0), scale: tr.scale * fit * (an ? an.scale * an.sx : 1), rotation: tr.rotation + (an?.rot ?? 0), flipX: !!a.flipX, flipY: !!a.flipY },
      alpha: Math.max(0, Math.min(1, k.opacity * (an?.alpha ?? 1))),
      shift: cr ? [(cr.l - cr.r) / 2, (cr.t - cr.b) / 2] : [0, 0],
    });
    t = a.trimStart + (t - a.start) * a.speed; // this compound's own time, for the one inside it
  }
  return out;
}

/** A leaf's place in a compound's canvas folded into the canvas the compound is drawn on (its crop included). */
const into = (a: AncAt, q: Place, W: number, H: number) => placeIn(a.p, { ...q, x: q.x - a.shift[0], y: q.y - a.shift[1] }, W, H);

/** The kept part of a compound's canvas (its crop) in pixels: [left, top, right, bottom]. */
const keptRect = (a: MediaClip, W: number, H: number): [number, number, number, number] => {
  const cr = a.crop;
  return cr ? [cr.l * W, cr.t * H, (1 - cr.r) * W, (1 - cr.b) * H] : [0, 0, W, H];
};

/**
 * A still, unturned leaf whose picture the innermost compound's crop cuts: the cut becomes the leaf's own crop (and
 * its place the kept part's), so native needs no clipping. Masks, keys, stabilizer and wipes are placed from the
 * leaf's own picture: not with a changed crop.
 */
function cutByCrop(l: Leaf, m: MediaItem, anc: MediaClip[], W: number, H: number, fps: number): boolean {
  const a = anc[anc.length - 1];
  const c = l.clip;
  return !!a?.crop && !anc.slice(0, -1).some((x) => x.crop) && leafSamples(l, fps).length === 1 && c.transform.rotation % 360 === 0 &&
    !c.mask && !c.chroma?.on && !sampleStab(l, fps).stab && !sampleAnimFx(l, fps).am;
}

/** The leaf's own place per output frame from `l.t0` (1 sample when it doesn't move): [place, sx, sy, alpha, flash]. */
function leafSamples(l: Leaf, fps: number): { p: Place; sx: number; sy: number; alpha: number; flash: number }[] {
  const c = l.clip;
  const s = sampleTransform(l, fps);
  const n = s.keyN ?? 4;
  const place = (k: number[]): Place => ({ x: k[0], y: k[1], scale: k[2], rotation: k[3], flipX: !!c.flipX, flipY: !!c.flipY });
  if (!s.keys) return [{ p: place([c.transform.x, c.transform.y, c.transform.scale, c.transform.rotation]), sx: 1, sy: 1, alpha: c.opacity, flash: 0 }];
  const out = [];
  for (let i = 0; i + n <= s.keys.length; i += n) {
    const k = s.keys.slice(i, i + n);
    out.push(n === 8 ? { p: place(k), sx: k[4], sy: k[5], alpha: k[6], flash: k[7] } : { p: place(k), sx: 1, sy: 1, alpha: c.opacity, flash: 0 });
  }
  return out;
}

/**
 * Why the compounds around a leaf can't be folded into it, or '': checked on every output frame of the leaf. Each
 * compound canvas clips what it holds and native doesn't, so the leaf must stay inside every one of them.
 */
function foldWhy(l: Leaf, m: MediaItem, anc: MediaClip[], W: number, H: number, fps: number): string {
  const c = l.clip;
  const cr = c.crop;
  const sw = m.width * (cr ? 1 - cr.l - cr.r : 1), sh = m.height * (cr ? 1 - cr.t - cr.b : 1);
  if (!(sw > 0 && sh > 0)) return 'unknown picture size';
  const fit = Math.min(W / sw, H / sh);
  const leaf = leafSamples(l, fps);
  const cut = cutByCrop(l, m, anc, W, H, fps);
  const n = Math.max(leaf.length, anc.some(moves) ? Math.ceil((l.t1 - l.t0) * fps) + 2 : 1);
  for (let i = 0; i < n; i++) {
    const A = ancestorsAt(anc, l.t0 + i / fps, W, H);
    if (typeof A === 'string') return A;
    const s = leaf[Math.min(i, leaf.length - 1)];
    let p = s.p;
    const w = sw * fit * Math.abs(s.sx), h = sh * fit * Math.abs(s.sy);
    for (let j = A.length - 1; j >= 0; j--) {
      const a = (p.rotation * Math.PI) / 180;
      const ex = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) * p.scale / 2;
      const ey = (Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * h) * p.scale / 2;
      const cx = W / 2 + p.x * W, cy = H / 2 + p.y * H;
      const r = keptRect(anc[j], W, H);
      if (!(cut && j === A.length - 1) && (cx - ex < r[0] - 1.5 || cy - ey < r[1] - 1.5 || cx + ex > r[2] + 1.5 || cy + ey > r[3] + 1.5)) {
        // (the preview shows it unclipped rather than leave the native preview: his rule, no web preview on Android)
        if (!(previewing && !anc[j].crop))
          return anc[j].crop ? 'clip goes past the crop of its compound' : 'clip goes past the edge of a moved compound (the compound clips it)';
      }
      p = into(A[j], p, W, H);
    }
  }
  return '';
}

/**
 * An effect decoration (REC, VHS…) of a leaf as a main-track-like clip in outer time, so the overlay pictures draw it
 * where the leaf is placed (a compound is plain, an overlay video is placed in the whole frame like the main track).
 */
function decoClip(l: Leaf): MediaClip | string {
  const c = l.clip as MediaClip;
  if (l.key === l.clip.id && c.trackId === MAIN_TRACK) return c;
  // when its own clip is active, shown only while the leaf is (a compound can trim it); the effect keeps its clock
  const [s0, s1] = innerSpan(l);
  const a = Math.max(s0, l.t0), b = Math.min(s1, l.t1);
  const k = l.rate / c.speed; // compound speed(s) around it
  const d: MediaClip = { ...c, trackId: l.key.includes('/') ? MAIN_TRACK : c.trackId, start: a, duration: b - a, speed: l.rate, trimStart: c.trimStart + (a - s0) * l.rate };
  decoClones.add(d);
  decoRate.set(d, k);
  decoOff.set(d, (a - s0) * k);
  return d;
}

/** The piece of a leaf between timeline times t0 and t1 (its source can start before 0: the caller clamps). */
function pieceOf(k: Look, t0: number, t1: number, fps: number, W: number, H: number): Seg {
  const { l, m } = k;
  const c = l.clip as MediaClip;
  const src0 = l.src0 + (t0 - l.t0) * l.rate;
  const at = { ...l, t0, t1, src0 };
  // a photo: shown for the piece's length (native repeats it at the output frame rate); its size for the colour pass
  const photo = c.type === 'image'
    ? { startMs: 0, endMs: Math.round((t1 - t0) * 1000), speed: 1, muted: true, image: photoMime(m), srcW: m.width, srcH: m.height }
    : { startMs: Math.round(src0 * 1000), endMs: Math.round((src0 + (t1 - t0) * l.rate) * 1000), speed: l.rate, muted: l.muted || m.hasAudio === false };
  const seg: Seg = {
    uri: m.sourceUri!, ...photo, removeBg: (c.removeBg && !(c.aiFx && isFaceFx(c.aiFx.id)) && (!isObjectCut(c) || !!nativeMask(c))) || undefined, obj: nativeMask(c),
    ...c.transform, ...sampleTransform(at, fps), crop: c.crop, flipX: c.flipX, flipY: c.flipY, opacity: c.opacity, lut: k.lut,
    shader: k.shader, fxT0: k.shader !== undefined ? (src0 - c.trimStart) / c.speed : undefined, blur: k.blur, bgBlur: k.bgBlur,
    ...maskKey(at, m, W, H, fps), ...sampleStab(at, fps), ...sampleAnimFx(at, fps, k.blur), ...echoOf(c), ...aiFxOf(at, m, W, H, fps), light: lightOf(at, fps), at: t0,
    sharp: prefs().sharpZoom || undefined,
  };
  // compounds that move / scale / turn / flip / fade their picture (still or animated): folded into the leaf's place
  // on every output frame, innermost first
  // (all of them: one that stays put still maps the time of the ones inside it)
  const anc = k.anc ?? [];
  if (!anc.some(placed)) return seg;
  const leaf = leafSamples(at, fps);
  if (cutByCrop(at, m, anc, W, H, fps)) {
    const cut = cutLeaf(c, m, keptRect(anc[anc.length - 1], W, H), W, H);
    if (!cut) leaf[0].alpha = 0;
    else {
      seg.crop = cut.crop;
      leaf[0].p = { ...leaf[0].p, x: cut.x, y: cut.y, scale: cut.scale };
    }
  }
  const n = Math.max(leaf.length, anc.some(moves) ? Math.ceil((t1 - t0) * fps) + 2 : 1);
  const rows: number[][] = [];
  for (let i = 0; i < n; i++) {
    const A = ancestorsAt(anc, t0 + i / fps, W, H) as AncAt[]; // (checked by foldWhy)
    const s = leaf[Math.min(i, leaf.length - 1)];
    const p = A.reduceRight((q, a) => into(a, q, W, H), s.p);
    rows.push([p.x, p.y, p.scale, p.rotation, s.sx, s.sy, s.alpha * A.reduce((o, a) => o * a.alpha, 1), s.flash]);
  }
  const f = A0flip(anc, c);
  Object.assign(seg, { x: rows[0][0], y: rows[0][1], scale: rows[0][2], rotation: rows[0][3], flipX: f.flipX, flipY: f.flipY, opacity: rows[0][6] });
  // a still result keeps the plain fields; anything that changes goes as samples (8 values: native then takes the
  // alpha from them, not `opacity`)
  if (rows.length > 1 || seg.keys) {
    const full = rows.some((r) => r[4] !== 1 || r[5] !== 1 || r[7] !== 0 || r[6] !== rows[0][6]) || seg.keyN === 8;
    seg.keys = rows.flatMap((r) => (full ? r : r.slice(0, 4)));
    seg.keyFps = fps;
    seg.keyN = full ? 8 : 4;
  }
  return seg;
}

/** The leaf's flips once its compounds' are folded in (flips don't animate). */
function A0flip(anc: MediaClip[], c: MediaClip) {
  return anc.reduce((f, a) => ({ flipX: f.flipX !== !!a.flipX, flipY: f.flipY !== !!a.flipY }), { flipX: !!c.flipX, flipY: !!c.flipY });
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
  const isPhoto = (c: Clip): c is MediaClip => c.type === 'image' && !c.removeBg && !c.aiFx && !!job.media.find((m) => m.id === c.mediaId && m.kind === 'image' && !m.animated && !m.avatar && !m.design);
  if (!main.length || !main.every((c) => isVid(c) || isPhoto(c))) return 'clips that are not video or photo on the main track';
  for (const c of [...main, ...vids] as MediaClip[]) {
    const u = unsupported(c, true);
    if (u) return 'outer clip: ' + u;
    // texts / stickers inside a compound aren't leaves: native would lose them
    const drawn = (k: MediaClip): Clip | undefined => k.type !== 'compound' || !k.compound ? undefined
      : k.compound.clips.find((x) => !k.compound!.tracks.find((t) => t.id === x.trackId)?.hidden && (!isMediaClip(x) ? true : !!drawn(x)));
    const d = drawn(c);
    if (d) return `${d.type} inside a compound`;
  }
  const colour: Coloured[] = [];
  const shaders: Extras['shaders'] = [];
  let mix = others.some((c) => c.type === 'audio');
  /** the file and the colour of a piece of footage, or why native can't do it */
  const look = (l: Leaf): Look | string => {
    // inside a compound the preview draws the leaf on the compound's own transparent canvas, alone there (overlapping
    // leaves are refused below): a blend mode over a transparent backdrop gives the clip itself (W3C), so it is dropped
    const c = l.key !== l.clip.id && blended(l.clip) ? ({ ...l.clip, blend: undefined } as MediaClip) : l.clip;
    if (c.type !== 'video' && !(c.type === 'image' && main.includes(c))) return `leaf type ${c.type}`;
    const m = job.media.find((x) => x.id === c.mediaId);
    // (the preview reads the gallery file itself: a video the page can't read yet is still fine there)
    if (!m || (m.missing && !(previewing && m.sourceUri)) || m.animated || m.avatar || !m.sourceUri) return `media: missing=${m?.missing} uri=${m?.sourceUri}`;
    const u = unsupported(c);
    if (u) return 'leaf: ' + u;
    // the compounds around it: a still place / opacity is folded into the leaf (also nested ones, which nothing
    // checked before: native drew the leaf as if they were plain)
    const anc = ancestorsOf(l, job.clips);
    for (const a of anc) {
      const why = compoundWhy(a);
      if (why) return why;
    }
    if (anc.some(placed)) {
      // a mask is placed in the frame from the leaf's own transform, a decoration from the leaf clip: not folded yet
      if (c.mask) return 'mask on a clip inside a moved compound';
      if (decoration(c)) return 'effect decoration inside a moved compound';
      const why = foldWhy(l, m, anc, st.width, st.height, fps);
      if (why) return why;
    }
    // (the compositor only lays overlay videos over what is behind: no blend formulas there yet)
    if (blended(c) && !main.includes(c)) return 'blend on an overlay video';
    if (l.envelopes.some((e) => e.volume !== 1 || e.fadeIn || e.fadeOut || e.vol) || (l.fx && l.fx !== 'none') || c.changePitch) mix = true;
    let lut: number | undefined, shader: number | undefined;
    const { blur, ...rest } = c.adjust ?? ({} as MediaClip['adjust']);
    // the colour of the compounds around it (innermost first) runs on its lone leaf's pixels after the leaf's own
    // colour: both go into one cube (compoundWhy keeps it the same for every pixel)
    const after = anc.filter((a) => needsColorPass(a)).reverse().map((a) => ({ ...colourOnly(a), adjust: { ...a.adjust, blur: 0 } }) as MediaClip);
    const cc = { ...colourOnly(c), adjust: { ...rest, blur: 0 }, ...(after.length ? { after } : {}) } as Coloured;
    if (after.length && needsColorPass(cc) && !perPixelColour(cc)) return 'compound colour over a clip with an effect / vignette / grain';
    if (blended(cc) || after.length || (needsColorPass(cc) && perPixelColour(cc))) {
      const key = (x: Coloured) => JSON.stringify([x.adjust, x.lut, x.blend, x.after?.map((a) => [a.adjust, a.lut])]);
      const k = colour.findIndex((x) => key(x) === key(cc));
      lut = k >= 0 ? k : colour.push(cc) - 1;
    } else if (needsColorPass(cc)) {
      // effects, vignette, sharpen, clarity, dehaze, grain: Leo's whole colour pass, run natively
      const key = (x: MediaClip) => JSON.stringify([x.adjust, x.lut, x.effect]);
      const k = shaders.findIndex((x) => key(x.clip) === key(cc) && x.w === m.width && x.h === m.height);
      shader = k >= 0 ? k : shaders.push({ clip: cc, w: m.width, h: m.height }) - 1;
    }
    return { l, m, lut, shader, blur: blur || undefined, bgBlur: !!bg?.blur && main.some((x) => x.id === c.id), anc };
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
    if (decoration(l.clip)) {
      const d = decoClip(l);
      if (typeof d === 'string') return d;
      overlays.push(d);
    }
    // transitions (main-track clips, top level): each clip gives half of it to the window at its edges; in a compound
    // only its first / last leaf touches them
    const top = tw.get(l.key.split('/')[0]);
    const pre = top?.pre && (l.key === l.clip.id || Math.abs(l.t0 - top.pre.cut) < 0.021) ? top.pre : undefined;
    const post = top?.post && (l.key === l.clip.id || Math.abs(l.t1 - top.post.cut) < 0.002) ? top.post : undefined;
    if ((pre || post) && l.key !== l.clip.id && !compoundSide(l, job.clips)) return 'transition next to a compound (nested, or its picture is several layers)';
    const t0 = l.t0 + (pre?.h ?? 0), t1 = l.t1 - (post?.h ?? 0);
    if (t1 - t0 < -0.002) return 'transition over a cut inside a compound';
    if (t1 - t0 > 0.002) segs.push(piece(k, t0, t1));
    if (post) {
      // the incoming clip is the next leaf (a plain clip, or the first leaf of a compound)
      const nl = leaves.find((x) => Math.abs(x.t0 - l.t1) < 0.002 && tw.get(x.key.split('/')[0])?.pre === post);
      if (!nl) return 'transition next to a compound';
      if (nl.key !== nl.clip.id && !compoundSide(nl, job.clips)) return 'transition next to a compound (nested, or its picture is several layers)';
      const nk = look(nl);
      if (typeof nk === 'string') return nk;
      const sh = nativeTransitionGlsl(post.id);
      if (typeof sh === 'string') return sh;
      const { cut, h } = post;
      // a compound shows nothing outside its inner clip (transparent: the background), so its side ends / starts empty
      const aSpan = l.key !== l.clip.id ? innerSpan(l) : null;
      const aEnd = aSpan ? Math.min(cut + h, aSpan[1]) : cut + h;
      if (aSpan && aEnd < cut + h && othersShow(l, job.clips, aEnd, cut + h)) return 'transition next to a compound (more of it after its end)';
      const a = piece(k, cut - h, aEnd);
      if (k.m.duration > 0) a.endMs = Math.min(a.endMs, Math.floor(k.m.duration * 1000)); // then it holds its last frame
      const aTail = aEnd < cut + h - 0.5 / fps ? empty(aEnd, cut + h) : undefined;
      const bSpan = nl.key !== nl.clip.id ? innerSpan(nl) : null;
      const bStart = bSpan ? Math.max(cut - h, bSpan[0]) : cut - h;
      if (bSpan && bStart > cut - h && othersShow(nl, job.clips, cut - h, bStart)) return 'transition next to a compound (more of it before its start)';
      let b = piece(nk, bStart, cut + h);
      let hold: Seg | undefined;
      if (bStart > cut - h + 0.5 / fps) {
        hold = empty(cut - h, bStart);
        if (b.startMs < 0) return 'transition next to a compound (its clip starts before its file)';
      } else if (b.startMs < 0) {
        // before its first frame: the preview shows that frame, so does native
        const wait = -b.startMs / 1000 / nl.rate;
        b = piece(nk, cut - h + wait, cut + h);
        b.startMs = Math.max(0, b.startMs);
        hold = { ...piece(nk, cut - h, cut - h + 1 / fps), startMs: b.startMs, endMs: b.startMs + 20, speed: 0.02 / wait };
      }
      trs.push({ at: cut - h, dur: 2 * h, glsl: sh.glsl, a: { ...a, muted: true }, aTail, b: { ...b, muted: true }, hold: hold && { ...hold, muted: true } });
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
      if (o.trackId === MAIN_TRACK) continue; // effect decoration: on its own layer under the overlay videos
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
        if (decoration(l.clip)) {
          // drawn with the texts, on this layer: nothing may be in front of it
          const d = decoClip(l);
          if (typeof d === 'string') return 'overlay ' + d;
          if (vids.some((v) => tIdx(v) < tIdx(mine[0]) && v.start < d.start + d.duration && d.start < v.start + v.duration)) return 'effect decoration below an overlay video';
          overlays.push(d);
        }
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
/** Leo's colour pass (then the clip's blend mode over black) applied to every colour of a 33³ grid (red fastest, then green, then blue). */
/** A clip's colour for a cube, then the colour of the compounds around it (innermost first). */
type Coloured = MediaClip & { after?: MediaClip[] };

function colourCube(c: Coloured): { n: number; data: string } {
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
  for (const a of c.after ?? []) {
    const out = colorPass.run(a, id, n, n * n, n, n * n);
    if (!out) throw new Error('colour pass unavailable');
    x.clearRect(0, 0, n, n * n);
    x.drawImage(out, 0, 0, n, n * n);
  }
  const px = x.getImageData(0, 0, n, n * n).data;
  if (blended(c))
    for (let i = 0; i < px.length; i += 4) px.set(blendOnBlack(c.blend, px[i], px[i + 1], px[i + 2]).map(Math.round), i);
  return { n, data: toB64(px as unknown as Uint8Array) };
}

/** Mixed preview sound kept between mixes, in 5 s chunks keyed by what sounds in them (see writeChunkedMix). */
export type MixChunks = Map<string, Int16Array>;
const CHUNK = 5;
/** what the preview's mix file holds, chunk by chunk (null: silence) */
let liveFile: { path: string; sigs: (string | null)[] } | null = null;
/** mix files being written now (mixClean must leave them) */
const mixWriting = new Set<string>();
const CHUNK_CAP = 160 * 1024 * 1024; // bytes of mixed sound kept (~14 min of stereo 48 kHz)

/** What decides a chunk's sound: the audible pieces in it, with times relative to the chunk. Same text = same sound. */
function chunkSig(leaves: Leaf[], media: MediaItem[], a: number, b: number): string | null {
  const parts = leaves
    .filter((l) => l.t1 > a && l.t0 < b)
    .map((l) => {
      const m = media.find((x) => x.id === l.clip.mediaId);
      return [m?.id, m?.duration, +(l.t0 - a).toFixed(5), +(l.t1 - a).toFixed(5), +l.src0.toFixed(5), l.rate, l.envelopes, l.fx, !!l.clip.changePitch];
    });
  return parts.length ? `${(b - a).toFixed(5)}|${JSON.stringify(parts)}` : null;
}

/**
 * The preview mix in 5 s chunks: a chunk whose sound is unchanged since the last mix (same signature) is reused, so
 * after an edit only the chunks it touched are mixed again. `only`: just the chunks touching that stretch are mixed
 * now; the others come from earlier mixes or stay silent (the quick first version). Chunks are mixed from the
 * playhead stretch on, then written in order.
 */
async function writeChunkedMix(job: ExportJob, path: string, dur: number, total: number, cache: MixChunks, only?: [number, number]): Promise<boolean> {
  const sr = 48000;
  const leaves = audibleLeaves(job);
  const n = Math.ceil(dur / CHUNK);
  // a new file each time (a player must never see its file change), made from the previous one by a native copy. What
  // the copy holds is this call's own list: two mixes can run at once (an edit during a mix), and a shared list
  // claimed stretches that only the other file had — 10 s of silence that stayed (18 Dec)
  let base = liveFile;
  await Native!.mixFile({ path, bytes: total * 4, fresh: !base, from: base?.path }).catch(async (e) => {
    noteEngine('preview sound', 'native', `previous mix not copied, all mixed again: ${e}`);
    base = null;
    await Native!.mixFile({ path, bytes: total * 4, fresh: true });
  });
  const have: (string | null)[] = base ? base.sigs.slice(0, n - 1) : []; // (the last chunk's length may have changed)
  const out: (Int16Array | null)[] = new Array(n).fill(null);
  const sigs: (string | null)[] = [];
  const todo: number[] = [];
  const kept = new Set<number>(); // (already in the previous file, which the new one is copied from)
  for (let i = 0; i < n; i++) {
    const a = i * CHUNK, b = Math.min(dur, a + CHUNK);
    const sig = chunkSig(leaves, job.media, a, b);
    sigs.push(sig);
    if (!sig) continue;
    if (have[i] === sig) {
      kept.add(i);
      continue;
    }
    const hit = cache.get(sig);
    if (hit) out[i] = hit;
    else if (!only || (b > only[0] && a < only[1])) todo.push(i);
  }
  // (the playhead's stretch first, then onwards, then what lies before it)
  const first = only ? Math.floor(Math.max(0, only[0]) / CHUNK) : 0;
  todo.sort((x, y) => (x >= first ? x - first : n + x) - (y >= first ? y - first : n + y));
  // native mix: straight into the new file, runs of neighbouring chunks in one call (no PCM through the page: a
  // whole-project scratch WAV read back here made a 2-chunk first pass of a 286 s project take ~4 s, 18 Dec)
  const natDone = new Set<number>();
  if (todo.length && localStorage.getItem('orion.nativeMix') !== '0') {
    try {
      const runs: number[][] = [];
      for (const i of todo) {
        const r = runs[runs.length - 1];
        if (r && r[r.length - 1] === i - 1) r.push(i);
        else runs.push([i]);
      }
      for (const r of runs) {
        const a = r[0] * CHUNK, b = Math.min(dur, (r[r.length - 1] + 1) * CHUNK);
        const pieces = await nativeMixPieces(job, a, b);
        if (typeof pieces === 'string') throw new Error(pieces);
        await Native!.mixNative({ path, bytes: total * 4, from: a, to: b, fresh: false, pieces }).finally(() => dropFxFiles(pieces));
        for (const i of r) natDone.add(i);
      }
    } catch (e) {
      noteEngine('preview sound', 'web', `native mix: ${e}`);
    }
  }
  for (const i of todo) {
    if (natDone.has(i)) continue;
    const a = i * CHUNK, b = Math.min(dur, a + CHUNK);
    const buf = await mixTimelineAudio(job, sr, 2, { from: a, to: b });
    const len = Math.min(Math.ceil((b - a) * sr), total - Math.round(a * sr));
    const pcm = new Int16Array(len * 2);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    for (let k = 0; k < buf.length && k < len; k++) {
      pcm[k * 2] = Math.max(-1, Math.min(1, L[k])) * 0x7fff;
      pcm[k * 2 + 1] = Math.max(-1, Math.min(1, R[k])) * 0x7fff;
    }
    out[i] = pcm;
  }
  const whole = out.every((c, i) => c || natDone.has(i) || kept.has(i) || !sigs[i]);
  // keep this mix's chunks (and older ones while there is room: an undo brings them back)
  const fresh = new Map<string, Int16Array>();
  let bytes = 0;
  out.forEach((c, i) => {
    if (c && sigs[i] && !fresh.has(sigs[i]!)) (fresh.set(sigs[i]!, c), (bytes += c.byteLength));
  });
  for (const [k, c] of cache) if (!fresh.has(k) && bytes + c.byteLength < CHUNK_CAP) (fresh.set(k, c), (bytes += c.byteLength));
  cache.clear();
  for (const [k, c] of fresh) cache.set(k, c);
  // then only chunks that differ from what the file holds are written (native ones are in it already)
  let wrote = 0;
  for (const i of natDone) have[i] = sigs[i];
  for (let i = 0; i < n; i++) {
    if (natDone.has(i)) continue;
    const want = out[i] ? sigs[i] : sigs[i] === null ? null : undefined; // (undefined: not mixed yet, keep what is there)
    if (want === undefined || (have[i] ?? null) === want) continue;
    const off = Math.round(i * CHUNK * sr);
    const len = Math.min(Math.ceil(Math.min(dur, (i + 1) * CHUNK) * sr), total) - off;
    if (len <= 0) continue;
    const pcm = out[i] ? out[i]!.subarray(0, len * 2) : new Int16Array(len * 2);
    await Native!.mixWrite({ path, offset: off * 4, data: toB64(pcm.slice().buffer) });
    have[i] = want;
    wrote++;
  }
  console.info(`[LeoPreview] mix file: ${natDone.size} chunks mixed natively, ${wrote} of ${n} written from the page`);
  liveFile = { path, sigs: have };
  return whole;
}

/** The timeline's mixed sound as a 48 kHz stereo 16-bit WAV in the app's cache (written in 30 s windows). `only`:
 *  just that stretch is mixed, the rest is silence (a quick first version for the preview, see writePreviewMix). */
interface NativeMixPiece {
  uri?: string;
  /** voice effects: the page's render (float32 stereo at pcmRate, first frame = source second pcmFrom) */
  pcm?: string;
  pcmRate?: number;
  pcmFrom?: number;
  t0: number;
  t1: number;
  src0: number;
  rate: number;
  changePitch: boolean;
  envelopes: ReturnType<typeof wireEnvelope>[];
}

/** What NativeMix needs to mix [from, to), or why it can't (the JS mix does it then; noted in the engine log). */
async function nativeMixPieces(job: ExportJob, from: number, to: number): Promise<NativeMixPiece[] | string> {
  const out: NativeMixPiece[] = [];
  for (const l of audibleLeaves(job).filter((x) => x.t1 > from && x.t0 < to)) {
    const m = job.media.find((x) => x.id === l.clip.mediaId)!;
    const env = l.envelopes.map((e) => wireEnvelope(e, l.t0, l.t1));
    if (AI_FX.has(l.fx) && localStorage.getItem('orion.nativeVoice') !== '0') {
      // «Aislar voz», «Quitar voz», «Mejorar voz»: all native (VoiceFx.java, 19 Dec), cached by native in `leo-vfx-*`;
      // the whole file up to 10 min (Mejorar voz measures it all), else the 60 s windows around the piece
      const a = Math.max(0, l.src0 + (Math.max(l.t0, from) - l.t0) * l.rate);
      const b = Math.min(m.duration, l.src0 + (Math.min(l.t1, to) - l.t0) * l.rate);
      const whole = m.duration <= 600;
      const ra = whole ? 0 : Math.max(0, Math.floor(a / 60) * 60), rb = whole ? m.duration : Math.min(m.duration, Math.ceil(b / 60) * 60);
      const uri = m.sourceUri ?? (await stageMedia(m));
      const v = uri && rb > ra ? await nativeVoice(uri, l.fx, ra, rb).catch((e) => (noteEngine('voice', 'web', `native voice effect: ${e}`), null)) : null;
      if (v) {
        out.push({ pcm: v, pcmRate: 48000, pcmFrom: ra, t0: l.t0, t1: l.t1, src0: l.src0, rate: l.rate, changePitch: !!l.clip.changePitch, envelopes: env });
        continue;
      }
    }
    if (l.fx !== 'none') {
      // voice effects / Mejorar voz stay in the page: their render goes to a file the native mix reads
      const a = Math.max(0, l.src0 + (Math.max(l.t0, from) - l.t0) * l.rate - 0.1);
      const b = Math.min(m.duration, l.src0 + (Math.min(l.t1, to) - l.t0) * l.rate + 0.1);
      const buf = b > a ? await decodeWithFx(m, a, b, l.fx) : null;
      if (!buf) continue;
      const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
      const f = new Float32Array(buf.length * 2);
      for (let i = 0; i < buf.length; i++) { f[i * 2] = L[i]; f[i * 2 + 1] = R[i]; }
      const pcm = `leo-fx-${out.length}-${Date.now().toString(36)}.f32`;
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const CH = 1 << 20; // (base64 in 4 MB pieces)
      for (let o = 0; o < f.length; o += CH) {
        const part = toB64(f.slice(o, o + CH).buffer);
        if (o) await Filesystem.appendFile({ path: pcm, data: part, directory: Directory.Cache });
        else await Filesystem.writeFile({ path: pcm, data: part, directory: Directory.Cache });
      }
      out.push({ pcm, pcmRate: buf.sampleRate, pcmFrom: a, t0: l.t0, t1: l.t1, src0: l.src0, rate: l.rate, changePitch: !!l.clip.changePitch, envelopes: env });
      continue;
    }
    const uri = m.sourceUri ?? (await stageMedia(m));
    if (!uri) return `media ${m.kind} without a file`;
    out.push({ uri, t0: l.t0, t1: l.t1, src0: l.src0, rate: l.rate, changePitch: !!l.clip.changePitch, envelopes: env });
  }
  return out;
}

/** The voice-effect renders a native mix read (deleted once it is written). */
const AI_FX = new Set(['isolate', 'remove-voice', 'enhance', 'enhance-pro']);
const voiceJobs = new Map<string, Promise<string>>();
/** A voice effect of [from, to) of a source, made natively (VoiceFx.java): its cache file. One job per range. */
function nativeVoice(uri: string, mode: string, from: number, to: number): Promise<string> {
  const key = `${uri}|${mode}|${from}|${to}`;
  let job = voiceJobs.get(key);
  if (!job) {
    const id = `voice:${key}`;
    job = (async () => {
      let started = false;
      const t = setTimeout(() => ((started = true), beginTask(id, mode === 'enhance-pro' ? 'Mejorando la voz (Potente)' : mode === 'enhance' ? 'Mejorando la voz' : 'Separando la voz')), 600);
      const sub = await Native!.addListener('voiceProgress', (e) => e.uri === uri && e.mode === mode && started && updateTask(id, { progress: e.p }));
      try {
        return (await Native!.voiceFx({ uri, mode, from, to, ep: localStorage.getItem('orion.voiceEp') ?? 'cpu' })).pcm;
      } finally {
        clearTimeout(t);
        void sub.remove();
        if (started) endTask(id);
      }
    })();
    // (only while it runs: native checks its cache file each time — a file trimmed from the cache is made again)
    void job.finally(() => voiceJobs.delete(key)).catch(() => {});
    voiceJobs.set(key, job);
  }
  return job;
}

async function dropFxFiles(pieces: NativeMixPiece[]) {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  // (native voice effects stay: `leo-vfx-*` is native's cache)
  for (const p of pieces) if (p.pcm && !p.pcm.startsWith('leo-vfx-')) await Filesystem.deleteFile({ path: p.pcm, directory: Directory.Cache }).catch(() => {});
}

async function writeMix(job: ExportJob, Fs: typeof import('@capacitor/filesystem'), path = 'leo-mix.wav', dur = Math.max(0.1, projectDuration(job.clips)), only?: [number, number]): Promise<string> {
  const sr0 = 48000;
  // (off until the clap test settles where the AAC priming goes, docs/agents/native-inventory.md Hand-over; on with
  // localStorage 'orion.nativeMix' = '0' turns it off; on by default since 18 Dec)
  const pieces = localStorage.getItem('orion.nativeMix') === '0' ? 'native mix not on yet' : await nativeMixPieces(job, only?.[0] ?? 0, only?.[1] ?? dur).catch((e) => `pieces: ${e}`);
  if (typeof pieces !== 'string') {
    try {
      const r = await Native!.mixNative({ path, bytes: Math.ceil(dur * sr0) * 4, from: only?.[0] ?? 0, to: only?.[1] ?? dur, fresh: true, pieces }).finally(() => dropFxFiles(pieces));
      console.info(`[LeoNative] native mix ${pieces.length} pieces in ${r.ms} ms`);
      noteEngine('sound mix', 'native', `${pieces.length} pieces, ${r.ms} ms`);
      return path;
    } catch (e) {
      noteEngine('sound mix', 'web', `native mix failed: ${e}`);
    }
  } else noteEngine('sound mix', 'web', pieces);
  return writeMixJs(job, Fs, path, dur, only);
}

async function writeMixJs(job: ExportJob, Fs: typeof import('@capacitor/filesystem'), path = 'leo-mix.wav', dur = Math.max(0.1, projectDuration(job.clips)), only?: [number, number]): Promise<string> {
  const { Filesystem, Directory } = Fs;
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
    const to = Math.min(dur, from + 30);
    const len = Math.min(Math.ceil((to - from) * sr), total - written);
    const pcm = new Int16Array(len * 2);
    const a = only ? Math.max(from, only[0]) : from, b = only ? Math.min(to, only[1]) : to;
    if (b > a) {
      const buf = await mixTimelineAudio(job, sr, 2, { from: a, to: b });
      const L = buf.getChannelData(0), R = buf.getChannelData(1);
      const off = Math.round((a - from) * sr);
      for (let i = 0; i < buf.length && off + i < len; i++) {
        pcm[(off + i) * 2] = Math.max(-1, Math.min(1, L[i])) * 0x7fff;
        pcm[(off + i) * 2 + 1] = Math.max(-1, Math.min(1, R[i])) * 0x7fff;
      }
    }
    await Filesystem.appendFile({ path, data: toB64(pcm.buffer), directory: Directory.Cache });
    written += len;
  }
  return path;
}

/**
 * The native preview's sound: the same mix as the export (music, volumes, fades, voice effects…), written to its own
 * file in the app's cache (a new name each time: the player may still be reading the previous one, deleted after).
 * Native plays it in the same player as the picture, so there is one clock (the sound's).
 */
let previewMixN = 0;
let previewMixOld: string | null = null;
/** The preview's render cache (Android: the main track rendered as one file, NativeExportPlugin.renderMain). */
export const previewRenderSize = async () => (Native ? (await Native.renderSize()).bytes : 0);
export const clearPreviewRender = async () => void (Native && (await Native.renderClear()));

export async function writePreviewMix(job: ExportJob, only?: [number, number], chunks?: MixChunks): Promise<{ path: string; dur: number; whole: boolean }> {
  const Fs = await import('@capacitor/filesystem');
  const dur = Math.max(0.1, projectDuration(job.clips));
  const path = `leo-pmix-${Date.now().toString(36)}-${++previewMixN}.wav`;
  let whole = true;
  mixWriting.add(path);
  if (liveFile) mixWriting.add(liveFile.path); // (being copied)
  const base = liveFile?.path;
  try {
    // (with chunks: a copy of the previous mix with only the changed chunks written, see writeChunkedMix)
    if (chunks) whole = await writeChunkedMix(job, path, dur, Math.ceil(dur * 48000), chunks, only);
    else await writeMix(job, Fs, path, dur, only);
  } finally {
    mixWriting.delete(path);
    if (base) mixWriting.delete(base);
  }
  // (older ones, also from earlier runs; the previous one stays until native has the new one. Native also keeps the
  // ones it still plays. Waited for: cleaning late, it deleted the next pass's file while it was being written)
  await Native?.mixClean({ keep: [path, previewMixOld, liveFile?.path, ...mixWriting].filter((x): x is string => !!x) }).catch(() => {});
  previewMixOld = path;
  return { path, dur: Math.ceil(dur * 48000) / 48000, whole };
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
  // texts / stickers: which layers and how each is drawn (nativeOverlays.ts)
  const ov = extras.overlays.length ? lap('overlays planned')(await planOverlays(job, extras.overlays, opts.width, opts.height, opts.fps)) : null;
  const ovBlend = blendLayers(extras.overlays, job.tracks);
  if (ov?.under.length) ov.decoLayer = ov.blendBase + ovBlend;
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
    // texts of the notification that shows the export while Leo is in the background (ExportService.java)
    const notify = { title: t('Exportando tu vídeo'), done: t('Tu vídeo está listo'), doneText: t('Guardado en la galería (DCIM/Leo). Toca para abrir Leo.'), failed: t('No se pudo exportar el vídeo'), channel: t('Exportaciones') };
    const exporting = Native!.export({ notify, segments: segs, width: opts.width, height: opts.height, bitrate: opts.bitrate ?? Math.round(opts.width * opts.height * opts.fps * 0.1), fps: opts.fps, name: opts.saveName, jsT: Date.now(), audio, audioPending: !!audio, luts, shaders, bg: extras.bg, transitions: plan.trs.length ? plan.trs : undefined, layers: extras.layers.length ? extras.layers : undefined, ovSpans: ov?.spans, blendBase: ov?.blendBase, ovBlend, decoLayer: ov?.decoLayer, decoSpans: ov?.under.length ? ov.under : undefined });
    // texts / stickers: drawn now, while native exports (it waits for them only if it gets ahead)
    const drawing = ov
      ? writeOverlays(Native!, ov, job, opts.width, opts.height, opts.fps, Fs!, signal).then(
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

/**
 * Debug (CDP, scripts/mix-check.mjs): the open project's sound mixed by NativeMix and by the JS mix, compared —
 * worst RMS difference per 20 ms window (dB, windows above −60 dBFS), lengths in samples and the time each took.
 */
if (Native)
  (globalThis as Record<string, unknown>).__leoMixAB = async (secs?: number) => {
    const { useEditor } = await import('../store/editor');
    const s = useEditor.getState();
    const job = await stageForNative({ clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings } as ExportJob);
    const Fs = await import('@capacitor/filesystem');
    const dur = Math.min(secs ?? Infinity, Math.max(0.1, projectDuration(job.clips)));
    const only: [number, number] | undefined = secs ? [0, dur] : undefined;
    let t = performance.now();
    await writeMixJs(job, Fs, 'leo-ab-js.wav', dur, only);
    const msJs = performance.now() - t;
    t = performance.now();
    const pieces = await nativeMixPieces(job, 0, dur);
    if (typeof pieces === 'string') return { why: pieces };
    const nat = await Native!.mixNative({ path: 'leo-ab-nat.wav', bytes: Math.ceil(dur * 48000) * 4, from: 0, to: dur, fresh: true, pieces }).finally(() => dropFxFiles(pieces));
    const msNat = performance.now() - t;
    t = performance.now();
    const again = await nativeMixPieces(job, 0, dur);
    if (typeof again !== 'string') await Native!.mixNative({ path: 'leo-ab-nat.wav', bytes: Math.ceil(dur * 48000) * 4, from: 0, to: dur, fresh: true, pieces: again }).finally(() => dropFxFiles(again));
    const msNat2 = performance.now() - t;
    const read = async (p: string) => {
      const { uri } = await Fs.Filesystem.getUri({ path: p, directory: Fs.Directory.Cache });
      return new Int16Array((await (await fetch(Capacitor.convertFileSrc(uri))).arrayBuffer()).slice(44));
    };
    const a = await read('leo-ab-js.wav'), b = await read('leo-ab-nat.wav');
    const W = 960 * 2;
    let worst = 0, worstAt = 0, n = 0;
    const db = (x: number) => 10 * Math.log10(x + 1e-12);
    for (let i = 0; i + W <= Math.min(a.length, b.length); i += W) {
      let ea = 0, eb = 0;
      for (let k = i; k < i + W; k++) { ea += (a[k] / 32768) ** 2; eb += (b[k] / 32768) ** 2; }
      ea /= W; eb /= W;
      if (Math.max(ea, eb) < 1e-6) continue; // (−60 dBFS: silence)
      n++;
      const d = Math.abs(db(ea) - db(eb));
      if (d > worst) { worst = d; worstAt = i / 2 / 48000; }
    }
    // lag (samples, native vs JS) by cross-correlation of the left channel, ±50 ms, around the worst / loudest moment
    const c0 = Math.max(2400, Math.round(worstAt * 48000)), L = 12000;
    let lag = 0, best = -Infinity;
    for (let d = -2400; d <= 2400; d++) {
      let acc = 0;
      for (let k = c0; k < c0 + L && k + d < b.length / 2 && k < a.length / 2; k++) acc += a[k * 2] * b[(k + d) * 2];
      if (acc > best) { best = acc; lag = d; }
    }
    return { lag, pieces: pieces.length, worstDb: +worst.toFixed(2), worstAt: +worstAt.toFixed(2), windows: n, lenJs: a.length / 2, lenNat: b.length / 2, msJs: Math.round(msJs), msNat: Math.round(msNat), msNatWarm: Math.round(msNat2), nativeMs: nat.ms };
  };

/**
 * Debug (CDP): a voice effect of the open project's first clip with one, made by the page (voice.worker.ts) and by
 * native (VoiceFx.java), compared — worst / median RMS difference per 20 ms window (dB, windows above −50 dBFS), lag
 * (samples) and the time native took with each GTCRN engine in `eps`.
 */
if (Native)
  (globalThis as Record<string, unknown>).__leoVoiceAB = async (eps = ['cpu'], as?: string) => {
    const { useEditor } = await import('../store/editor');
    const s = useEditor.getState();
    const clip = s.clips.find((c) => isMediaClip(c) && AI_FX.has((c as MediaClip).audioFx ?? 'none')) as MediaClip | undefined;
    if (!clip) return { why: 'no clip with a voice effect' };
    const m = s.media.find((x) => x.id === clip.mediaId)!;
    const mode = (as ?? clip.audioFx!) as typeof clip.audioFx & string;
    const uri = m.sourceUri ?? (await stageMedia(m));
    if (!uri) return { why: 'no file' };
    let t = performance.now();
    const web = await decodeWithFx(m, 0, m.duration, mode);
    const msWeb = Math.round(performance.now() - t);
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const runs: Record<string, number> = {};
    let pcm = '';
    for (const ep of eps) {
      if (pcm) await Filesystem.deleteFile({ path: pcm, directory: Directory.Cache }).catch(() => {});
      t = performance.now();
      pcm = (await Native!.voiceFx({ uri, mode, from: 0, to: m.duration, ep })).pcm;
      runs[ep] = Math.round(performance.now() - t);
    }
    const { uri: f } = await Filesystem.getUri({ path: pcm, directory: Directory.Cache });
    const nat = new Float32Array(await (await fetch(Capacitor.convertFileSrc(f))).arrayBuffer());
    if (!web) return { why: 'web gave nothing', runs };
    const W = web.getChannelData(0), n = Math.min(W.length, nat.length / 2);
    const N = (i: number) => nat[i * 2];
    // lag: the best of ±1500 samples on 2 s from the middle
    let lag = 0, best = -Infinity;
    const mid = Math.floor(n / 2), L = Math.min(96000, n - mid - 1600);
    for (let d = -1500; d <= 1500; d += 1) {
      let c = 0;
      for (let i = 0; i < L; i += 4) c += W[mid + i] * N(mid + i + d);
      if (c > best) (best = c), (lag = d);
    }
    const win = 960, diffs: number[] = [];
    for (let i = 0; i + win <= n; i += win) {
      let a = 0, b = 0;
      for (let k = i; k < i + win; k++) (a += W[k] * W[k]), (b += N(k) * N(k));
      const da = 10 * Math.log10(a / win + 1e-12), dbb = 10 * Math.log10(b / win + 1e-12);
      if (Math.max(da, dbb) > -50) diffs.push(Math.abs(da - dbb));
    }
    diffs.sort((x, y) => x - y);
    return { mode, secs: +m.duration.toFixed(1), msWeb, runs, lag, worstDb: +(diffs[diffs.length - 1] ?? 0).toFixed(2), p95Db: +(diffs[Math.floor(diffs.length * 0.95)] ?? 0).toFixed(2), medianDb: +(diffs[diffs.length >> 1] ?? 0).toFixed(2), lenWeb: W.length, lenNat: nat.length / 2 };
  };
