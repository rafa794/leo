import { Capacitor, registerPlugin } from '@capacitor/core';
import { isMediaClip, type MediaClip } from '../types';
import { MAIN_TRACK } from '../store/editor';
import { flattenLeaves, type Leaf } from './timeline';
import { animated } from './keyframes';
import type { ExportJob, ExportOptions, SavedVideo } from './exporter';
import type { Clip, MediaItem, TextClip } from '../types';
import { renderFrame, type FrameSource } from './render';
import { mixTimelineAudio } from './audioMix';
import { colorPass, needsColorPass } from './gl';
import { projectDuration } from '../store/editor';

/**
 * Native export on Android (AndroidX Media3, see android/.../NativeExportPlugin.java and docs/agents/native-engine.md).
 * Step 1: only projects made of main-track video pieces (trim, speed, mute) go native; anything else (texts, effects,
 * overlays, music…) keeps using the web exporter until the native one learns it.
 */
interface NativePlugin {
  export(o: { segments: Seg[]; width: number; height: number; bitrate: number; fps: number; name?: string; jsT: number; audio?: string; audioPending?: boolean; luts?: { n: number; data: string }[]; overlays?: { file: string; t0: number; t1: number }[] }): Promise<{ path: string; ms: number; uri?: string; where?: string; size?: number }>;
  cancel(): Promise<void>;
  audioReady(o: { ok: boolean }): Promise<void>;
  remove(o: { path: string }): Promise<void>;
  stage(o: { key: string; data?: string; first?: boolean; last?: boolean; check?: boolean }): Promise<{ uri?: string | null }>;
  addListener(ev: 'progress', cb: (e: { progress: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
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
  /** keyframed transform: [x, y, scale, rotation] every 1/fps s of this piece's output (overrides the fixed one) */
  keys?: number[];
  keyFps?: number;
  crop?: { l: number; t: number; r: number; b: number };
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  /** index in the job's colour cubes (adjustments / filter / LUT baked by Leo's own colour pass) */
  lut?: number;
}

/** Everything the native export needs besides the pieces, prepared in JS right before it starts. */
interface Extras {
  /** the sound has to be mixed by Leo (music, volume, fades, voice effects…) */
  mix: boolean;
  /** texts / stickers on other tracks, drawn by Leo into transparent images */
  overlays: Clip[];
  /** clips whose colour is baked into a cube (seg.lut = index) */
  colour: MediaClip[];
}
type Plan = { segs: Seg[]; extras: Extras };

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
  if (!Native || nativeSegments(job, fps)) return job;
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

/** Texts and still pictures on the other tracks: Leo draws them; animated ones frame by frame. */
const overlayOk = (c: Clip, media: MediaItem[]) => {
  if (c.type === 'text') return true;
  if (c.type !== 'image' || c.blend) return false;
  const m = media.find((x) => x.id === c.mediaId);
  return !!m && !m.missing && !m.avatar;
};
const isAnimated = (c: Clip, media: MediaItem[]) => {
  if (Object.values(c.keyframes ?? {}).some((k) => k?.length) || c.track) return true;
  if (c.type === 'text') {
    const t = c as TextClip;
    return !!(t.anim?.in || t.anim?.out || t.anim?.loop || (t.animation && t.animation !== 'none'));
  }
  return !!(c.animIn || c.animOut || c.animLoop || c.motion || c.effect || c.aiFx || media.find((x) => x.id === c.mediaId)?.animated);
};

/** Colour that is the same for every pixel of a given colour (so it can become a cube): no vignette, blur, grain… */
const perPixelColour = (c: MediaClip) => {
  const a = c.adjust ?? ({} as MediaClip['adjust']);
  return !(a.vignette || a.sharpen || a.blur || a.clarity || a.dehaze || a.grain || c.effect || c.aiFx || c.chroma || c.mask);
};
const audioKey = (p: string) => p === 'volume';

/** Why this clip (or compound) can't be done natively yet, or '' when it can. Sound is mixed by Leo, so audio settings are fine. */
function unsupported(c: MediaClip, outer = false): string {
  const bad =
    c.transition || c.effect || c.aiFx || c.chroma || c.mask || c.animIn || c.animOut || c.animLoop || c.motion || c.removeBg ||
    c.stab || c.relight || c.blend || !perPixelColour(c) ||
    Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && !p.startsWith('transform.') && !audioKey(p)) ||
    (outer && c.type === 'compound' && (c.transform.x || c.transform.y || c.transform.scale !== 1 || c.transform.rotation || c.crop || c.flipX || c.flipY || c.opacity !== 1 || needsColorPass(c)));
  if (!bad) return '';
  const def: Record<string, unknown> = { volume: 1, opacity: 1, speed: 1, removeBg: false, adjust: undefined, transform: undefined, keyframes: undefined, muted: undefined, fadeIn: 0, fadeOut: 0 };
  const skip = ['id', 'trackId', 'start', 'duration', 'mediaId', 'type', 'trimStart', 'compound', 'link'];
  return Object.entries(c)
    .filter(([k, v]) => !skip.includes(k) && !(k in def && (def[k] === undefined || def[k] === v)) && v != null && v !== false && JSON.stringify(v) !== '{}')
    .map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 80)}`)
    .join(' ') + (!isDefaultAdjust(c.adjust) ? ' adjust=' + JSON.stringify(c.adjust) : '') + (Object.values(c.keyframes ?? {}).some((k) => k?.length) ? ' keyframes=' + Object.keys(c.keyframes!).join(',') : '');
}

/** The animated transform of a piece, sampled once per output frame (native interpolates between samples). */
function sampleTransform(l: Leaf, fps: number): { keys?: number[]; keyFps?: number } {
  const c = l.clip;
  if (!Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && p.startsWith('transform.'))) return {};
  const keys: number[] = [];
  const n = Math.ceil((l.t1 - l.t0) * fps) + 1;
  for (let i = 0; i <= n; i++) {
    const local = c.start + (l.src0 + (i / fps) * l.rate - c.trimStart) / c.speed; // this clip's own timeline time
    const t = animated(c, local).transform;
    keys.push(t.x, t.y, t.scale, t.rotation);
  }
  return { keys, keyFps: fps };
}

function nativeSegmentsWhy(job: ExportJob, fps = 30): Plan | string {
  if (!Native || localStorage.getItem('orion.nativeExport') === '0') return 'off';
  const tracks = job.tracks.filter((t) => !t.hidden);
  const visible = (c: Clip) => tracks.some((t) => t.id === c.trackId);
  const others = job.clips.filter((c) => c.trackId !== MAIN_TRACK && visible(c));
  const overlays = others.filter((c) => c.type !== 'audio');
  const badOv = overlays.find((c) => !overlayOk(c, job.media));
  if (badOv) return `other track: ${badOv.type}${badOv.type !== 'text' && badOv.blend ? ' blend' : ''}`;
  const st = job.settings;
  if ((st.bgStyle && st.bgStyle !== 'color') || !/^#0{3}(0{3})?$/i.test(st.background ?? '#000')) return `background ${st.bgStyle} ${st.background}`;
  const main = job.clips.filter((c) => c.trackId === MAIN_TRACK);
  if (!main.length || main.some((c) => !isMediaClip(c) || (c.type !== 'video' && c.type !== 'compound'))) return 'clips that are not video on the main track';
  for (const c of main) {
    const u = isMediaClip(c) ? unsupported(c, true) : '';
    if (u) return 'outer clip: ' + u;
  }
  const leaves = flattenLeaves(main, job.tracks).sort((a, b) => a.t0 - b.t0);
  const segs: Seg[] = [];
  const colour: MediaClip[] = [];
  let mix = others.some((c) => c.type === 'audio');
  let at = 0;
  for (const l of leaves) {
    const c = l.clip;
    if (c.type !== 'video' || Math.abs(l.t0 - at) > 0.002) return `leaf type/gap ${c.type} ${l.t0} ${at}`;
    const m = job.media.find((x) => x.id === c.mediaId);
    if (!m || m.missing || m.animated || m.avatar || !m.sourceUri) return `media: missing=${m?.missing} uri=${m?.sourceUri}`;
    const u = unsupported(c);
    if (u) return 'leaf: ' + u;
    if (l.envelopes.some((e) => e.volume !== 1 || e.fadeIn || e.fadeOut || e.vol) || (l.fx && l.fx !== 'none') || c.changePitch) mix = true;
    let lut: number | undefined;
    if (needsColorPass(c)) {
      const k = colour.findIndex((x) => JSON.stringify([x.adjust, x.lut]) === JSON.stringify([c.adjust, c.lut]));
      lut = k >= 0 ? k : colour.push(c) - 1;
    }
    segs.push({
      uri: m.sourceUri, startMs: Math.round(l.src0 * 1000), endMs: Math.round((l.src0 + (l.t1 - l.t0) * l.rate) * 1000), speed: l.rate, muted: l.muted || m.hasAudio === false,
      ...c.transform, ...sampleTransform(l, fps), crop: c.crop, flipX: c.flipX, flipY: c.flipY, opacity: c.opacity, lut,
    });
    at = l.t1;
  }
  return segs.length ? { segs, extras: { mix, overlays, colour } } : 'empty';
}

const CUBE = 33;
const toB64 = (b: Uint8Array | ArrayBuffer) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Leo's colour pass applied to every colour of a 33³ grid (red fastest, then green, then blue). */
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
  const out = colorPass.run(c, id, n, n * n, n, n * n);
  if (!out) throw new Error('colour pass unavailable');
  x.clearRect(0, 0, n, n * n);
  x.drawImage(out, 0, 0, n, n * n);
  return { n, data: toB64(x.getImageData(0, 0, n, n * n).data as unknown as Uint8Array) };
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

/** Texts / stickers as transparent full-frame PNGs, one per still stretch (one per frame while something moves). */
async function writeOverlays(job: ExportJob, clips: Clip[], W: number, H: number, fps: number, Fs: typeof import('@capacitor/filesystem'), onProgress?: (p: number, label: string) => void, signal?: AbortSignal) {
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
  }
  const tracks = job.tracks.filter((t) => t.id !== MAIN_TRACK && !t.hidden);
  const settings = { ...job.settings, bgStyle: 'transparent' as const, frame: undefined };
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const pool = new Map<string, HTMLCanvasElement>();
  const end = projectDuration(job.clips);
  const cuts = [...new Set([0, end, ...clips.flatMap((c) => [c.start, c.start + c.duration])])].filter((t) => t >= 0 && t <= end).sort((a, b) => a - b);
  const out: { file: string; t0: number; t1: number }[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    if (b - a < 1e-4) continue;
    const on = clips.filter((c) => c.start < b - 1e-4 && c.start + c.duration > a + 1e-4);
    if (!on.length) continue;
    const moving = on.some((c) => isAnimated(c, job.media));
    const step = moving ? 1 / fps : b - a;
    let prev: Uint32Array | null = null;
    for (let t = a; t < b - 1e-4; t += step) {
      const t1 = Math.min(b, t + step);
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      ctx.clearRect(0, 0, W, H);
      renderFrame(ctx, W, H, { time: moving ? t : (a + b) / 2, tracks, clips: on, settings, getSource: (c) => images.get(c.mediaId) ?? null, pool });
      if (moving) {
        // animated captions (word by word…) only change now and then: a frame like the last one just stretches it
        const px = new Uint32Array(ctx.getImageData(0, 0, W, H).data.buffer);
        let same = !!prev;
        for (let k = 0; same && k < px.length; k += 1) if (px[k] !== prev![k]) same = false;
        prev = px;
        if (same) {
          out[out.length - 1].t1 = t1;
          continue;
        }
        if (Math.round(t * fps) % 15 === 0) onProgress?.(0, `Preparando textos… ${Math.round((t / end) * 100)} %`);
      }
      const blob = await new Promise<Blob>((ok, no) => canvas.toBlob((x) => (x ? ok(x) : no(new Error('png'))), 'image/png'));
      const file = `leo-ov/${out.length}.png`;
      await Filesystem.writeFile({ path: file, data: toB64(await blob.arrayBuffer()), directory: Directory.Cache });
      out.push({ file, t0: t, t1 });
    }
  }
  return out;
}

export async function exportVideoNative(plan: Plan, job: ExportJob, opts: ExportOptions, onProgress: (p: number, label: string) => void, signal: AbortSignal): Promise<Blob | SavedVideo> {
  const t0 = performance.now();
  const { segs, extras } = plan;
  const Fs = extras.mix || extras.overlays.length ? await import('@capacitor/filesystem') : null;
  const lap = (what: string) => <T,>(v: T) => (console.info(`[LeoNative] ${what} at ${Math.round(performance.now() - t0)} ms`), v);
  const luts = lap('colour cubes')(extras.colour.map(colourCube));
  // the sound is mixed while the video exports: native reserves its track and encodes it once audioReady() comes
  const audio = extras.mix ? 'leo-mix.wav' : undefined;
  let mixing: Promise<void> | undefined;
  const overlays = extras.overlays.length ? lap('overlays drawn')(await writeOverlays(job, extras.overlays, opts.width, opts.height, opts.fps, Fs!, onProgress, signal)) : undefined;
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
    const exporting = Native!.export({ segments: segs, width: opts.width, height: opts.height, bitrate: opts.bitrate ?? Math.round(opts.width * opts.height * opts.fps * 0.1), fps: opts.fps, name: opts.saveName, jsT: Date.now(), audio, audioPending: !!audio, luts, overlays });
    if (extras.mix)
      mixing = writeMix(job, Fs!).then(
        () => (lap('sound mixed')(0), Native!.audioReady({ ok: true })),
        (e) => (console.warn('[LeoNative] mix failed', e), Native!.audioReady({ ok: false })),
      );
    const r = await exporting;
    await mixing;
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
