import { useEffect, useState } from 'react';
import { DEFAULT_TEXT_STYLE } from '../store/editor';
import { fontWeight, loadFont, onFontLoaded } from '../lib/fonts';
import { applyCase, decosLoaded, drawText, fontString, sampleClip } from '../lib/textDraw';
import type { TextClip, TextStyle } from '../types';

/**
 * Small pictures of a text look (templates, quick styles, effects, bubbles) drawn by the real text renderer, so a
 * tile shows exactly what you get. Cached; redrawn once the font they use has loaded.
 */

const cache = new Map<string, string>();
let canvas: HTMLCanvasElement | null = null;

/** The canvas and a sample clip sized to fit the tile. */
function prepare(text: string, style: Partial<TextStyle>, w: number, h: number, maxFs: number) {
  const st: TextStyle = { ...DEFAULT_TEXT_STYLE, ...style, x: 0.5, y: 0.5 };
  const ready = document.fonts?.check(`${fontWeight(st.fontFamily, st.bold)} 20px "${st.fontFamily}"`, text) ?? true;
  if (!ready) void loadFont(st.fontFamily, st.bold, text);
  canvas ??= document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  // as big as fits the tile (with room for a bubble around it)
  const H = canvas.height;
  const big = ['thought', 'shout', 'star', 'heart', 'circle', 'oval'];
  const room = st.deco?.length ? 0.5 : st.bubble ? (big.includes(st.bubble) ? 0.32 : 0.5) : st.effect === 'longshadow' || st.effect === 'extrude' ? 0.78 : 0.86;
  let fs = maxFs;
  const clip = sampleClip(text, { ...st, fontSize: fs, rotation: st.rotation ?? 0 });
  ctx.font = fontString(clip, fs * H);
  const spaced = ctx as unknown as { letterSpacing?: string };
  if ('letterSpacing' in ctx) spaced.letterSpacing = `${(st.letterSpacing ?? 0) * fs * H}px`;
  const lines = text.split('\n');
  const widest = Math.max(...lines.map((l) => ctx.measureText(applyCase(l, st)).width), 1);
  if ('letterSpacing' in ctx) spaced.letterSpacing = '0px';
  fs *= Math.min(1, (canvas.width * room) / widest, (room * 0.95) / (lines.length * fs * (st.lineHeight ?? 1.15)));
  clip.style.fontSize = fs;
  return { cv: canvas, ctx, clip, H, st, ready };
}

/** `maxFs`: the text's largest size as a share of the tile's height (0.36 leaves room for a sentence; «Aa» can go bigger). */
export function textThumb(text: string, style: Partial<TextStyle>, w = 150, h = 84, maxFs = 0.36): string {
  const key = JSON.stringify([text, { ...DEFAULT_TEXT_STYLE, ...style, x: 0.5, y: 0.5 }, w, h, maxFs]);
  const hit = cache.get(key);
  if (hit) return hit;
  const { cv, ctx, clip, H, st, ready } = prepare(text, style, w, h, maxFs);
  ctx.clearRect(0, 0, cv.width, cv.height);
  drawText(ctx, cv.width, H, clip, 50);
  const url = cv.toDataURL('image/png');
  if (ready && decosLoaded(st)) {
    // (redrawn once its font / stickers arrive) — capped: long galleries must not keep every tile forever
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    cache.set(key, url);
  }
  return url;
}

/**
 * Frames of a template's own animation (entrance, then its loop or a short hold), drawn by the real renderer
 * (item 18). Made only for tiles on screen (`AnimatedThumb`); `dropTextFrames` forgets them.
 */
const frameCache = new Map<string, string[]>();
const framesKey = (text: string, style: Partial<TextStyle>, anim: TextClip['anim'], w: number, h: number) => JSON.stringify([text, style, anim, w, h]);
export function textFrames(text: string, style: Partial<TextStyle>, anim: TextClip['anim'], w = 180, h = 96): string[] {
  const key = framesKey(text, style, anim, w, h);
  const hit = frameCache.get(key);
  if (hit) return hit;
  const { cv, ctx, clip, H, st, ready } = prepare(text, style, w, h, 0.36);
  clip.anim = anim ?? {};
  const inDur = anim?.in?.dur ?? 0;
  const times: number[] = [];
  if (inDur) for (let i = 0; i < 6; i++) times.push((inDur * i) / 5);
  const loop = anim?.loop?.dur ?? (anim?.loop ? 1.2 : 0);
  if (loop) for (let i = 0; i < 6; i++) times.push(inDur + (loop * i) / 6);
  else for (let i = 0; i < 4; i++) times.push(inDur + 0.2);
  const out = times.map((t) => {
    ctx.clearRect(0, 0, cv.width, cv.height);
    drawText(ctx, cv.width, H, clip, t);
    return cv.toDataURL('image/png');
  });
  if (ready && decosLoaded(st)) frameCache.set(key, out);
  return out;
}
export const dropTextFrames = (text: string, style: Partial<TextStyle>, anim: TextClip['anim'], w = 180, h = 96) => frameCache.delete(framesKey(text, style, anim, w, h));

/** Re-render when fonts arrive (tiles drawn before showed the fallback font). */
export function useFontTick() {
  const [, set] = useState(0);
  useEffect(() => onFontLoaded(() => set((n) => n + 1)), []);
}

/**
 * A text look ready to be drawn live on a tile's own canvas (item 31): sized to fit a w×h tile (CSS px; the canvas
 * is w·dpr × h·dpr). `ready` = its font was loaded (otherwise build it again when the font arrives).
 */
export function textScene(text: string, style: Partial<TextStyle>, anim: TextClip['anim'] | undefined, w: number, h: number, maxFs = 0.3) {
  const { clip, st, ready } = prepare(text, style, w, h, maxFs);
  clip.anim = anim ?? {};
  return { clip, ready: ready && decosLoaded(st) };
}
