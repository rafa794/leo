import { isMediaClip, type BlendMode, type Clip, type MediaClip, type MediaItem, type TextClip, type Track } from '../types';
import { MAIN_TRACK, projectDuration } from '../store/editor';
import { animFrame, animsReady } from './animatedImage';
import { avatarFrame, releaseAvatarSlot } from './avatars';
import { effectDef } from './effects';
import type { ExportJob } from './exporter';
import { drawFxOverlay } from './fxOverlay';
import { needsColorPass } from './gl';
import { animated } from './keyframes';
import { animState as clipAnim, renderFrame, type FrameSource } from './render';
import { karaokeMotion, karaokeSplit } from './textDraw';
import { textAssetsReady } from './textDraw';
import { animState } from './textStyles';

/**
 * Everything drawn over the video in Android's native export: texts, captions, stickers, avatars, effect decorations
 * (native side: Overlays.java). One rule: **one clip = one layer**, and each layer uses the cheapest way that looks the
 * same as the preview (`planLayer`):
 *  - still    one picture
 *  - rigid    a text whose animation moves / scales / turns / fades it as a whole: one picture, the GPU animates it
 *  - sprite   a sticker (still, animated or a talking avatar): its own pictures, each sent once; the GPU places them
 *  - karaoke  word-by-word captions whose word jumps: the still part and the word, two layers
 *  - frames   anything else: Leo draws it frame by frame, only the frames that change
 * A new kind of overlay should become one of the first four; `frames` is the slow way out.
 */

/** One picture: where in the file, when, where its top-left goes. `k`: a whole-text animation done by the GPU —
 *  per output frame from t0 [alpha, scale x, scale y, degrees clockwise, dx, dy] around the pivot (px, py). */
export type OvPic = { file: string; off: number; len: number; t0: number; t1: number; x: number; y: number; px?: number; py?: number; k?: number[]; kf?: number; layer?: number; blend?: number };

/** Leo's blend modes, numbered as native's BlendOverlay.MODES */
const BLENDS: BlendMode[] = ['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'luminosity'];
export const blended = (c: Clip) => c.type !== 'text' && !!(c as MediaClip).blend && (c as MediaClip).blend !== 'source-over';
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
export function blendLayers(clips: Clip[], tracks: Track[]): number {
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
/** Texts and still pictures on the other tracks: Leo draws them; animated ones frame by frame. */
export const overlayOk = (c: Clip, media: MediaItem[]) => {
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

/** The effect's camera / film decoration (REC, VHS clock, film strip…), drawn by Leo with the texts. */
export const decoration = (c: MediaClip) => (c.effect && c.effect.intensity > 0 ? effectDef(c.effect.id)?.overlay : undefined);
/**
 * Clip animations that are more than a matrix + alpha (blur, wipes, iris): native export does them with its own passes
 * on video / photo pieces (nativeExport.ts `am`); a sticker picture with one is drawn per frame (not «rigid»).
 */
export const MASK_BLUR_ANIM = new Set(['blur', 'zoom-blur', 'shrink', 'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down', 'iris']);
export const animOk = (c: MediaClip) => ![c.animIn, c.animOut].some((a) => a && MASK_BLUR_ANIM.has(a.name));
export const toB64 = (b: Uint8Array | ArrayBuffer) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * Effect decorations of clips that aren't plain main-track clips (inside a compound, on an overlay video), made by
 * nativeExport's decoClip: drawn like main-track ones. `decoOff` = seconds the effect's own clock is ahead of
 * (time − start) (a clip trimmed by its compound), `decoRate` = its clock's speed (a sped-up compound).
 */
export const decoClones = new WeakSet<Clip>();
export const decoOff = new WeakMap<Clip, number>();
export const decoRate = new WeakMap<Clip, number>();
const isDeco = (c: Clip) => c.trackId === MAIN_TRACK || decoClones.has(c);

/**
 * The camera / film decorations of main-track effects at `time`, behind what is already drawn (texts stay on top):
 * placed like drawMedia (render.ts) places the clip — fitted, cropped, moved, scaled, turned, flipped.
 */
function drawDecorations(ctx: CanvasRenderingContext2D, W: number, H: number, time: number, on: Clip[], media: MediaItem[]) {
  for (const c0 of on) {
    if (!isDeco(c0) || !isMediaClip(c0)) continue;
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
    drawFxOverlay(ctx, ov, sw * fit, sh * fit, ((time - c.start) * (decoRate.get(c0) ?? 1) + (decoOff.get(c0) ?? 0)) * (c.effect!.speed || 1), c.effect!.intensity / 100);
    ctx.restore();
  }
}


type How =
  | { how: 'still' }
  | { how: 'frames' }
  | { how: 'rigid'; px: number; py: number; k?: number[] }
  | { how: 'karaoke'; px: number; py: number; k?: number[] }
  | { how: 'sprite'; px: number; py: number; w: number; h: number; k: number[] };
type Layer = How & { clips: Clip[]; slot: number };
interface Stretch { a: number; b: number; layers: Layer[]; blend?: Clip[][]; under?: Clip[] }
/** `under`: decorations of the main track's clips, on their own layer drawn onto the main pieces before the texts
 * (BlendOverlay, mode normal), so overlay videos stay in front of them; `decoLayer` is set by the caller. */
export interface OverlayPlan { stretches: Stretch[]; spans: [number, number, number][]; blendBase: number; images: Map<string, FrameSource>; under: [number, number][]; decoLayer?: number }

/** Media3's overlay pass takes at most 15 textures; a stretch with more than this is drawn as one layer. */
const MAX_LAYERS = 10;

/** a text animated only as a whole: [alpha, sx, sy, degrees, dx, dy] per frame, or null when it isn't */
function rigid(c: Clip, a: number, b: number, W: number, H: number, fps: number, kara = false) {
  if (c.type !== 'text') return null;
  const t = c as TextClip;
  const st = t.style;
  if ((st.karaoke && !kara) || st.shape || t.track || Object.values(t.keyframes ?? {}).some((k) => k?.length)) return null;
  const fpx = Math.max(4, st.fontSize * H);
  const px = st.x * W, py = st.y * H;
  const k: number[] = [];
  let still = true;
  for (let f = 0; a + f / fps < b - 1e-4; f++) {
    const s = animState(t, a + f / fps);
    if (s.blur > 0.002 || s.wipe < 1 || s.reveal < 1 || s.hue || s.glow || s.chars.length) return null;
    if (s.sx !== s.sy && (st.rotation || s.rot)) return null; // (the GPU scales before turning)
    const x = px + s.dx * fpx, y = py + s.dy * fpx;
    if (x < 0 || y < 0 || x > W || y > H) return null; // (native can't anchor a picture outside the frame)
    k.push(s.alpha, s.scale * s.sx, s.scale * s.sy, s.rot, s.dx * fpx, s.dy * fpx);
    if (s.alpha !== 1 || s.scale * s.sx !== 1 || s.scale * s.sy !== 1 || s.rot || s.dx || s.dy) still = false;
  }
  return { px, py, k: still ? undefined : k };
}

/** a sticker the GPU can place by itself (render.ts drawMedia), or null */
function sprite(c: Clip, a: number, b: number, W: number, H: number, fps: number, src?: FrameSource): How | null {
  if (c.type !== 'image' || !src || c.track || c.effect || c.aiFx || c.mask || c.chroma?.on || c.relight || c.stab || c.removeBg || blended(c) || c.adjust?.blur || needsColorPass(c) || !animOk(c)) return null;
  if (Object.entries(c.keyframes ?? {}).some(([p, k]) => k?.length && !p.startsWith('transform.') && p !== 'opacity')) return null;
  const cr = c.crop;
  const sw = src.width * (cr ? 1 - cr.l - cr.r : 1), sh = src.height * (cr ? 1 - cr.t - cr.b : 1);
  const fit = Math.min(W / sw, H / sh);
  const at: number[][] = [];
  let big = 0;
  for (let f = 0; a + f / fps < b - 1e-4; f++) {
    const k = animated(c, a + f / fps), t = k.transform, s = clipAnim(k, a + f / fps);
    const x = (0.5 + t.x + s.dx) * W, y = (0.5 + t.y + s.dy) * H;
    const zx = t.scale * s.scale * s.sx, zy = t.scale * s.scale * s.sy, rot = t.rotation + s.rot;
    if (s.flash || s.blur || s.reveal || s.iris < 1 || zx <= 0 || zy <= 0 || (zx !== zy && rot) || x < 0 || y < 0 || x > W || y > H) return null;
    at.push([Math.max(0, Math.min(1, k.opacity * s.alpha)), zx, zy, rot, x, y]);
    big = Math.max(big, zx, zy);
  }
  if (!at.length) return null;
  // the picture at the size it's shown, up to 720 px (the GPU does the rest)
  const q = Math.min(fit * big, 720 / Math.max(sw, sh));
  const w = Math.max(2, Math.round(sw * q)), h = Math.max(2, Math.round(sh * q));
  const [px, py] = [at[0][4], at[0][5]];
  return { how: 'sprite', px, py, w, h, k: at.flatMap(([al, zx, zy, r, x, y]) => [al, (zx * fit * sw) / w, (zy * fit * sh) / h, r, x - px, y - py]) };
}

function planLayer(c: Clip, a: number, b: number, W: number, H: number, fps: number, media: MediaItem[], images: Map<string, FrameSource>): How {
  if (isDeco(c)) return { how: 'frames' }; // an effect's decoration
  const moving = isAnimated(c, media);
  if (!moving) return { how: 'still' };
  const karaoke = c.type === 'text' && (c as TextClip).style.karaoke;
  if (karaoke && !(c as TextClip).style.rotation && karaokeMotion(c as TextClip, a).jumps) {
    const r = rigid(c, a, b, W, H, fps, true);
    if (r) return { how: 'karaoke', ...r };
  }
  const r = rigid(c, a, b, W, H, fps);
  if (r) return { how: 'rigid', ...r };
  return sprite(c, a, b, W, H, fps, c.type === 'image' ? images.get(c.mediaId) : undefined) ?? { how: 'frames' };
}

/** The layers of every stretch between clip edges (at most 2 s long while something moves, so native never waits for long). */
export async function planOverlays(job: ExportJob, clips: Clip[], W: number, H: number, fps: number): Promise<OverlayPlan> {
  await textAssetsReady(clips); // fonts: a picture drawn before its font arrives would keep the wrong letters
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
  const z = (c: Clip) => (c.trackId === MAIN_TRACK ? Infinity : job.tracks.findIndex((t) => t.id === c.trackId));
  const end = projectDuration(job.clips);
  const cuts = [...new Set([0, end, ...clips.flatMap((c) => [c.start, c.start + c.duration])])].filter((t) => t >= 0 && t <= end).sort((a, b) => a - b);
  const stretches: Stretch[] = [];
  const spans: [number, number, number][] = [];
  const under: [number, number][] = [];
  const step = Math.max(1, Math.round(2 * fps)) / fps;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const all = clips.filter((c) => c.start < cuts[i + 1] - 1e-4 && c.start + c.duration > cuts[i] + 1e-4).sort((p, q) => z(q) - z(p)); // back → front
    const below = all.filter((c) => c.trackId === MAIN_TRACK);
    const on = all.filter((c) => c.trackId !== MAIN_TRACK);
    if (cuts[i + 1] - cuts[i] < 1e-4 || !all.length) continue;
    const size = all.some((c) => isAnimated(c, job.media)) ? step : Infinity;
    if (below.length) under.push([cuts[i], cuts[i + 1]]);
    for (let a = cuts[i]; a < cuts[i + 1] - 1e-4; a += size) {
      const b = Math.min(cuts[i + 1], a + size);
      const u = below.length ? { under: below } : {};
      if (!on.length) {
        stretches.push({ a, b, layers: [], ...u });
        continue;
      }
      if (on.some(blended)) {
        stretches.push({ a, b, layers: [], blend: blendGroups(on, job.tracks), ...u });
        spans.push([a, b, 1]);
        continue;
      }
      let slot = 0;
      let layers = on.map((c): Layer => {
        const l = { ...planLayer(c, a, b, W, H, fps, job.media, images), clips: [c], slot };
        slot += l.how === 'karaoke' ? 2 : 1;
        return l;
      });
      if (slot > MAX_LAYERS) {
        layers = [{ how: on.some((c) => isAnimated(c, job.media)) ? 'frames' : 'still', clips: on, slot: 0 }];
        slot = 1;
      }
      stretches.push({ a, b, layers, ...u });
      spans.push([a, b, slot]);
    }
  }
  return { stretches, spans, blendBase: Math.max(1, ...spans.map((s) => s[2])), images, under };
}

/** Where the pictures go: one file in the cache, and the list native reads them from (Overlays.java). */
export interface OverlayPlugin { overlaysMore(o: { items?: OvPic[]; until?: number; done?: boolean }): Promise<void> }

/** Encodes pictures in workers, appends them to one file and tells native about them, in order, while it exports. */
class PictureWriter {
  readonly file = 'leo-ov/all.bin';
  /** what is being drawn now (output s): everything before it is ready */
  now = 0;
  /** pictures still on screen, whose end may move */
  readonly open = new Set<OvPic>();
  readonly out: OvPic[] = [];
  bytes = 0;
  private off = 0;
  private sent = 0;
  private landed = 0;
  private sentAt = performance.now();
  private parts: Blob[] = [];
  private pending = 0;
  private jobs = 0;
  private readonly made = new Map<string, OvPic>();
  private readonly flying: { e: OvPic; same?: OvPic; blob?: Promise<Blob> }[] = [];
  private readonly waiting = new Map<number, (b: Blob) => void>();
  private readonly workers: Worker[];
  private readonly Fs: typeof import('@capacitor/filesystem');

  private readonly native: OverlayPlugin;

  constructor(Fs: typeof import('@capacitor/filesystem'), native: OverlayPlugin) {
    this.native = native;
    this.Fs = Fs;
    const src = `onmessage=async(e)=>{const{id,bmp,type,quality}=e.data;const c=new OffscreenCanvas(bmp.width,bmp.height);c.getContext('2d').drawImage(bmp,0,0);bmp.close();postMessage({id,blob:await c.convertToBlob({type,quality})})}`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
    this.workers = Array.from({ length: n }, () => new Worker(url));
    for (const w of this.workers) w.onmessage = (e: MessageEvent<{ id: number; blob: Blob }>) => (this.waiting.get(e.data.id)?.(e.data.blob), this.waiting.delete(e.data.id));
    URL.revokeObjectURL(url);
  }

  async start() {
    const { Filesystem, Directory } = this.Fs;
    await Filesystem.rmdir({ path: 'leo-ov', directory: Directory.Cache, recursive: true }).catch(() => {});
    await Filesystem.writeFile({ path: this.file, data: '', directory: Directory.Cache, recursive: true });
  }

  /** a picture already made under this key */
  has(key: string) {
    return this.made.get(key);
  }

  /** `draw` makes the canvas (handed over: don't touch it later). With a key, the same picture is made and sent only once. */
  async put(e: Omit<OvPic, 'file' | 'off' | 'len'>, draw: () => OffscreenCanvas, opt: { key?: string; photo?: boolean } = {}): Promise<OvPic> {
    const pic: OvPic = { file: this.file, off: 0, len: 0, ...e };
    this.out.push(pic);
    const same = opt.key ? this.made.get(opt.key) : undefined;
    if (opt.key && !same) this.made.set(opt.key, pic);
    this.flying.push({ e: pic, same, blob: same ? undefined : this.encode(draw(), !!opt.photo) });
    while (this.flying.length > 3 * this.workers.length + 2) await this.land();
    return pic;
  }

  /** Everything up to `time` is drawn: hand over what is ready. */
  async reached(time: number) {
    this.now = time;
    while (this.flying.length && this.flying[0].same) await this.land();
    if (performance.now() - this.sentAt > 300) {
      while (this.flying.length) await this.land();
      await this.flush();
    }
  }

  async finish(end: number) {
    while (this.flying.length) await this.land();
    this.now = end;
    this.open.clear();
    await this.flush();
    await this.native.overlaysMore({ done: true });
  }

  stop() {
    this.workers.forEach((w) => w.terminate());
  }

  // (WebP for stickers: ~10× lighter than PNG, and all of it crosses the bridge; texts stay exact. The picture is handed
  // over without a copy: reading it back from the GPU is the worker's job, on this thread it was half of all the time)
  private encode(c: OffscreenCanvas, photo: boolean): Promise<Blob> {
    const id = this.jobs++;
    const bmp = c.transferToImageBitmap();
    return new Promise<Blob>((ok) => {
      this.waiting.set(id, ok);
      this.workers[id % this.workers.length].postMessage({ id, bmp, type: photo ? 'image/webp' : 'image/png', quality: 0.95 }, [bmp]);
    });
  }

  private async land() {
    const { e, same, blob } = this.flying.shift()!;
    if (same) [e.off, e.len] = [same.off, same.len];
    else {
      const b = await blob!;
      [e.off, e.len] = [this.off, b.size];
      this.off += b.size;
      this.bytes += b.size;
      this.parts.push(b);
      this.pending += b.size;
    }
    this.landed++;
    if (this.pending > 1 << 20 || performance.now() - this.sentAt > 300) await this.flush();
  }

  private async flush() {
    if (this.parts.length) {
      const data = toB64(await new Blob(this.parts).arrayBuffer());
      this.parts = [];
      this.pending = 0;
      await this.Fs.Filesystem.appendFile({ path: this.file, data, directory: this.Fs.Directory.Cache });
    }
    let k = this.sent;
    while (k < this.landed && !this.open.has(this.out[k])) k++;
    // (a stretch's layers come one after another: one still to send may start before the ones already sent)
    const until = this.out.slice(k).reduce((t, e) => Math.min(t, e.t0), this.now);
    const items = this.out.slice(this.sent, k);
    this.sent = k;
    await this.native.overlaysMore({ items, until });
    this.sentAt = performance.now();
  }
}

/** Draws the plan's pictures while native exports (it waits for them only if it gets ahead). */
export async function writeOverlays(native: OverlayPlugin, plan: OverlayPlan, job: ExportJob, W: number, H: number, fps: number, Fs: typeof import('@capacitor/filesystem'), signal?: AbortSignal): Promise<OvPic[]> {
  const began = performance.now();
  const { images } = plan;
  const out = new PictureWriter(Fs, native);
  await out.start();
  const tracks = job.tracks.filter((t) => t.id !== MAIN_TRACK && !t.hidden);
  const settings = { ...job.settings, bgStyle: 'transparent' as const, frame: undefined };
  const pool = new Map<string, HTMLCanvasElement>();
  const avatarSlots = new Set<string>();
  const cpu = localStorage.getItem('orion.ovCpu') !== '0'; // processor canvases: reading a GPU one back is slow
  const mediaOf = (c: MediaClip) => job.media.find((x) => x.id === c.mediaId);
  /** a sticker's picture at a moment (animated ones and talking avatars change with the clip's own time) */
  const source = (time: number) => (c: MediaClip): FrameSource | null => {
    const still = images.get(c.mediaId) ?? null;
    const m = still && mediaOf(c);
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
  const paint = (ctx: CanvasRenderingContext2D, w: number, h: number, time: number, on: Clip[]) => {
    ctx.clearRect(0, 0, w, h);
    renderFrame(ctx, w, h, { time, tracks, clips: on, settings, getSource: source(time), pool });
    drawDecorations(ctx, w, h, time, on, job.media);
  };
  const newCanvas = (w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d', { willReadFrequently: cpu })!] as const;
  };
  const [canvas, ctx] = newCanvas(W, H);
  // ¼-size copy: to tell whether a frame changed and where its pixels are
  const S = 4;
  const pw = Math.ceil(W / S), ph = Math.ceil(H / S);
  const pctx = newCanvas(pw, ph)[1];
  type Box = { x: number; y: number; w: number; h: number };
  /** the frame drawn at ¼ size: its pixels, and the box around the visible ones (output pixels), or null when empty */
  const look = (time: number, on: Clip[]): { px: Uint32Array; box: Box | null } => {
    paint(pctx, pw, ph, time, on);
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
  /** the picture must hold the pivot the GPU turns / scales it around */
  const around = (b: Box, px: number, py: number): Box => {
    const x0 = Math.max(0, Math.min(b.x, Math.floor(px) - 1)), y0 = Math.max(0, Math.min(b.y, Math.floor(py) - 1));
    const x1 = Math.min(W, Math.max(b.x + b.w, Math.ceil(px) + 1)), y1 = Math.min(H, Math.max(b.y + b.h, Math.ceil(py) + 1));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  /** the clips at `time`, cropped to the box, as a canvas of their own */
  const shot = (time: number, on: Clip[], box: Box) => () => {
    paint(ctx, W, H, time, on);
    const c = new OffscreenCanvas(box.w, box.h);
    c.getContext('2d')!.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    return c;
  };
  const boxes = new Map<string, Box | null>();
  const frames = async (on: Clip[], a: number, b: number, more: Partial<OvPic>) => {
    let prev: Uint32Array | null = null, last: OvPic | null = null;
    for (let f = 0; a + f / fps < b - 1e-4; f++) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      const t = a + f / fps, t1 = Math.min(b, a + (f + 1) / fps);
      const { px, box } = look(t, on);
      const p = prev;
      if (p && px.every((v, k) => v === p[k])) {
        if (last) last.t1 = t1;
        continue;
      }
      prev = px;
      if (last) out.open.delete(last);
      last = box ? await out.put({ t0: t, t1, x: box.x, y: box.y, ...more }, shot(t, on, box), { photo: true }) : null;
      if (last) out.open.add(last);
    }
    if (last) out.open.delete(last);
  };
  // which picture a sticker shows at a frame (an avatar moves all the time: every frame is its own)
  const ids = new WeakMap<object, number>();
  let nextId = 0;
  const pictureId = (c: MediaClip, t: number): string => {
    if (mediaOf(c)?.avatar) return `t${t.toFixed(3)}`;
    const o = source(t)(c)!.image as object;
    if (!ids.has(o)) ids.set(o, nextId++);
    return String(ids.get(o));
  };

  const draw = async (l: Layer, a: number, b: number) => {
    const c = l.clips[0];
    const layer = l.slot;
    const mid = (a + b) / 2;
    if (l.how === 'frames') return frames(l.clips, a, b, { layer });
    if (l.how === 'still' || l.how === 'rigid') {
      // at rest, once per clip however many stretches it spans
      const on = l.how === 'rigid' ? [{ ...(c as TextClip), animation: 'none', anim: undefined } as TextClip] : l.clips;
      const key = l.clips.map((x) => x.id).join();
      if (!boxes.has(key)) {
        const { box } = look(mid, on);
        boxes.set(key, box && l.how === 'rigid' ? around(box, l.px, l.py) : box);
      }
      const box = boxes.get(key);
      if (box) await out.put({ t0: a, t1: b, x: box.x, y: box.y, layer, ...(l.how === 'rigid' && l.k ? { px: l.px, py: l.py, k: l.k, kf: fps } : {}) }, shot(mid, on, box), { key });
      return;
    }
    if (l.how === 'sprite') {
      const m = c as MediaClip;
      const n = l.k.length / 6;
      for (let f0 = 0; f0 < n; ) {
        const id = pictureId(m, a + f0 / fps);
        let f1 = f0 + 1;
        while (f1 < n && pictureId(m, a + f1 / fps) === id) f1++;
        const at = source(a + f0 / fps)(m)!;
        const pic = () => {
          const cv = new OffscreenCanvas(l.w, l.h);
          const x = cv.getContext('2d')!;
          const iw = (at.image as { width: number }).width, ih = (at.image as { height: number }).height;
          const cr = m.crop ?? { l: 0, t: 0, r: 0, b: 0 };
          x.imageSmoothingQuality = 'high';
          x.translate(m.flipX ? l.w : 0, m.flipY ? l.h : 0);
          x.scale(m.flipX ? -1 : 1, m.flipY ? -1 : 1);
          x.drawImage(at.image, cr.l * iw, cr.t * ih, (1 - cr.l - cr.r) * iw, (1 - cr.t - cr.b) * ih, 0, 0, l.w, l.h);
          return cv;
        };
        await out.put({ t0: a + f0 / fps, t1: Math.min(b, a + f1 / fps), x: l.px - l.w / 2, y: l.py - l.h / 2, px: l.px, py: l.py, k: l.k.slice(f0 * 6, f1 * 6), kf: fps, layer }, pic, { key: `${m.id}|${id}|${l.w}x${l.h}`, photo: true });
        f0 = f1;
      }
      return;
    }
    // word-by-word captions: per word, the still part and the word at rest; the GPU makes the word jump (and does the
    // caption's own whole-text animation)
    const kc = c as TextClip;
    const rest = { ...kc, animation: 'none', anim: undefined } as TextClip;
    const fpx = Math.max(4, kc.style.fontSize * H) * (kc.style.scale ?? 1);
    const nf = Math.max(1, Math.ceil((b - a) * fps - 1e-6));
    for (let f0 = 0; f0 < nf; ) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      const act = karaokeMotion(kc, a + f0 / fps).act;
      let f1 = f0 + 1;
      while (f1 < nf && karaokeMotion(kc, a + f1 / fps).act === act) f1++;
      const [s0, s1] = [a + f0 / fps, Math.min(b, a + f1 / fps)];
      const t = (s0 + s1) / 2;
      const cap = (f: number) => (l.k ? l.k.slice(f * 6, f * 6 + 6) : [1, 1, 1, 0, 0, 0]);
      for (const part of ['base', 'word'] as const) {
        karaokeSplit.part = part;
        try {
          const { box } = look(t, [rest]);
          if (!box) continue;
          if (part === 'base') {
            const bx = l.k ? around(box, l.px, l.py) : box;
            const made = shot(t, [rest], bx)(); // (drawn now: `part` changes right after)
            await out.put({ t0: s0, t1: s1, x: bx.x, y: bx.y, px: l.px, py: l.py, k: l.k?.slice(f0 * 6, f1 * 6), kf: fps, layer }, () => made);
            continue;
          }
          // the word: its centre P moves with the caption (around the caption's centre C) and jumps on its own
          const P = [box.x + box.w / 2, box.y + box.h / 2], C = [l.px, l.py];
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
          const made = shot(t, [rest], box)();
          await out.put({ t0: s0, t1: s1, x: box.x, y: box.y, px: P[0], py: P[1], k, kf: fps, layer: layer + 1 }, () => made);
        } finally {
          karaokeSplit.part = '';
        }
      }
      f0 = f1;
    }
  };

  try {
    for (const { a, b, layers, blend, under } of plan.stretches) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      out.now = a;
      // main-track decorations: their own layer, blended (normal) onto the main pieces under everything else
      if (under?.length && plan.decoLayer !== undefined) await frames(under, a, b, { layer: plan.decoLayer, blend: 0 });
      // a stretch with a blended sticker: one layer per group (see blendGroups), native blends them (BlendOverlay.java)
      for (const [g, on] of (blend ?? []).entries())
        await frames(on.map((c) => (blended(c) ? ({ ...c, blend: undefined } as Clip) : c)), a, on.some((c) => isAnimated(c, job.media)) ? b : a + 0.5 / fps, {
          layer: plan.blendBase + g, blend: blended(on[0]) ? Math.max(0, BLENDS.indexOf((on[0] as MediaClip).blend!)) : 0, ...(on.some((c) => isAnimated(c, job.media)) ? {} : { t1: b }),
        });
      for (const l of layers) await draw(l, a, b);
      await out.reached(b);
    }
    await out.finish(projectDuration(job.clips));
  } finally {
    out.stop();
    avatarSlots.forEach(releaseAvatarSlot);
  }
  const how: Record<string, number> = {};
  for (const s of plan.stretches) for (const l of s.layers) how[l.how] = (how[l.how] ?? 0) + 1;
  console.info(`[LeoNative] overlays: ${out.out.length} pictures, ${Math.round(out.bytes / 1024)} KB in ${Math.round(performance.now() - began)} ms, ${JSON.stringify(how)}`);
  return out.out;
}
