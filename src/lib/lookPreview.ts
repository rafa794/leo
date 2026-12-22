import type { ClipEffect, Lut, MediaClip } from '../types';
import { defaultAdjust } from '../store/editor';
import { colorPass, BUILTIN_LUTS } from './gl';
import { effectDef, EFFECTS } from './effects';
import { drawFxOverlay } from './fxOverlay';
import { newCanvas } from './canvas';

/**
 * Small previews for the "Filtros" and "Efectos" galleries: a frame of the clip run through the same WebGL
 * pass as the editor, so each tile shows exactly what the filter / effect will do to this video.
 */

// big enough for a ~80 px tile on a 3× phone screen (160×100 looked blurry, item 15)
const W = 240;
const H = 150;

/** A neutral picture (sky, sun, grass) for when the clip has no thumbnail. */
function sample(): HTMLCanvasElement {
  const c = newCanvas(W, H);
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, H * 0.6);
  sky.addColorStop(0, '#3b82c4');
  sky.addColorStop(1, '#f2b880');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#ffe08a';
  g.beginPath();
  g.arc(W * 0.72, H * 0.42, 13, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#3f7d3a';
  g.fillRect(0, H * 0.6, W, H * 0.4);
  g.fillStyle = '#2b2b2b';
  g.fillRect(W * 0.2, H * 0.32, 10, 34);
  g.fillStyle = '#d9473f';
  g.beginPath();
  g.arc(W * 0.2 + 5, H * 0.3, 7, 0, Math.PI * 2);
  g.fill();
  return c;
}

/** Draws a picture (image / video element) cropped to the tile shape. */
function cropToTile(src: CanvasImageSource, w: number, h: number) {
  const c = newCanvas(W, H);
  const k = Math.max(W / w, H / h);
  c.getContext('2d')!.drawImage(src, (W - w * k) / 2, (H - h * k) / 2, w * k, h * k);
  return c;
}

/**
 * A sharp base for the tiles: the original photo, or the real video frame at `t` (source seconds). Falls back to
 * the timeline thumbnail (`fallback`) if the frame can't be read within a moment (old phones, missing file…).
 */
export function loadSharpBase(url: string | undefined, kind: 'video' | 'image' | 'audio' | undefined, t: number, fallback: string | undefined): Promise<HTMLCanvasElement> {
  if (!url || kind === 'audio') return loadBase(fallback);
  return new Promise((resolve) => {
    let done = false;
    const finish = (c: HTMLCanvasElement | null, v?: HTMLVideoElement) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (v) {
        v.removeAttribute('src');
        v.load();
      }
      if (c) resolve(c);
      else void loadBase(fallback).then(resolve);
    };
    const timer = window.setTimeout(() => finish(null), 2500);
    if (kind === 'image') {
      // decoded and shrunk off the page's thread (an <img> of a 28 MP photo drawn here stopped the page ~0.28 s when Filtros
      // opened, Galaxy S22, Dec 2026); the <img> stays the fall-back
      void fetch(url)
        .then((r) => r.blob())
        .then((b) => createImageBitmap(b, { resizeWidth: 512, resizeQuality: 'high' }))
        .then((bm) => {
          const c = cropToTile(bm, bm.width, bm.height);
          bm.close();
          finish(c);
        })
        .catch(() => {
          const img = new Image();
          img.onload = () => finish(cropToTile(img, img.naturalWidth, img.naturalHeight));
          img.onerror = () => finish(null);
          img.src = url;
        });
      return;
    }
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    v.onloadedmetadata = () => (v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.05)));
    v.onseeked = () => finish(v.videoWidth ? cropToTile(v, v.videoWidth, v.videoHeight) : null, v);
    v.onerror = () => finish(null, v);
    v.src = url;
  });
}

/** The base picture of the tiles, cropped to the tile shape. */
function loadBase(src: string | undefined): Promise<HTMLCanvasElement> {
  if (!src) return Promise.resolve(sample());
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(cropToTile(img, img.naturalWidth, img.naturalHeight));
    img.onerror = () => resolve(sample());
    img.src = src;
  });
}

const cache = new Map<string, string>();
const keyOf = (baseKey: string, look: { lut?: Lut; effect?: ClipEffect }) => `${baseKey}|${look.lut?.id ?? ''}|${look.effect?.id ?? ''}`;

/** The tile if it's already made (undefined otherwise): lets a gallery show what's ready without rendering in React's render. */
export const peekThumb = (baseKey: string, look: { lut?: Lut; effect?: ClipEffect }) => cache.get(keyOf(baseKey, look));

/**
 * The filter / effect passes made ready while nobody touches (a 16 px picture through a filter and an effect): the
 * first Filtros tile after a cold start paid the LUT and the shader set-up, ~0.28 s of frozen page (Galaxy S22, Dec 2026).
 */
let warmed = false;
export function warmLooks() {
  if (warmed) return;
  warmed = true;
  const c = newCanvas(16, 16);
  const fx = EFFECTS.find((e) => !e.animated && !e.overlay);
  const fake = (look: { lut?: Lut; effect?: ClipEffect }) => ({ adjust: defaultAdjust(), ...look }) as MediaClip;
  if (BUILTIN_LUTS[0]) colorPass.run(fake({ lut: { id: BUILTIN_LUTS[0][0], name: '', intensity: 100 } as Lut }), c, 16, 16, 16, 16, 0.6);
  if (fx) colorPass.run(fake({ effect: { id: fx.id, intensity: fx.intensity, speed: 1 } }), c, 16, 16, 16, 16, 0.6);
}

/** Data URL of the base picture with a filter and / or effect applied ('' if WebGL isn't available right now: not
 *  cached, so the gallery can try again once the colour pass is back). */
export function lookThumb(base: HTMLCanvasElement, baseKey: string, look: { lut?: Lut; effect?: ClipEffect }): string {
  const key = keyOf(baseKey, look);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const fake = { adjust: defaultAdjust(), lut: look.lut, effect: look.effect } as MediaClip;
  const out = colorPass.run(fake, base, base.width, base.height, base.width, base.height, 0.6);
  if (!out) return '';
  let url: string;
  const ov = look.effect && effectDef(look.effect.id)?.overlay;
  if (ov) {
    // the tile also shows the decoration drawn on top (REC, film strip…)
    const c = newCanvas(base.width, base.height);
    const g = c.getContext('2d')!;
    g.drawImage(out, 0, 0);
    g.translate(c.width / 2, c.height / 2);
    drawFxOverlay(g, ov, c.width, c.height, 0.6, look.effect!.intensity / 100);
    url = c.toDataURL('image/jpeg', 0.8);
  } else url = out.toDataURL('image/jpeg', 0.8);
  if (cache.size > 600) cache.clear();
  cache.set(key, url);
  return url;
}

/**
 * A few frames of an animated effect on the base picture (item 16: see what it does). Made only for tiles on screen
 * (`AnimatedThumb`), and dropped with `dropFrames` when they scroll away.
 */
const frames = new Map<string, string[]>();
export function lookFrames(base: HTMLCanvasElement, baseKey: string, look: { effect: ClipEffect }, n = 8): string[] {
  const key = `${keyOf(baseKey, look)}|anim`;
  const hit = frames.get(key);
  if (hit) return hit;
  const fake = { adjust: defaultAdjust(), effect: look.effect } as MediaClip;
  const ov = effectDef(look.effect.id)?.overlay;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = 0.6 + i * 0.125;
    const res = colorPass.run(fake, base, base.width, base.height, base.width, base.height, t);
    if (!res) return [];
    if (ov) {
      const c = newCanvas(base.width, base.height);
      const g = c.getContext('2d')!;
      g.drawImage(res, 0, 0);
      g.translate(c.width / 2, c.height / 2);
      drawFxOverlay(g, ov, c.width, c.height, t, look.effect.intensity / 100);
      out.push(c.toDataURL('image/jpeg', 0.75));
    } else out.push(res.toDataURL('image/jpeg', 0.75));
  }
  frames.set(key, out);
  return out;
}
export const dropFrames = (baseKey: string, look: { effect: ClipEffect }) => frames.delete(`${keyOf(baseKey, look)}|anim`);
