import { useEffect, useState } from 'react';
import { DEFAULT_TEXT_STYLE } from '../store/editor';
import { fontWeight, loadFont, onFontLoaded } from '../lib/fonts';
import { applyCase, decosLoaded, drawText, fontString, sampleClip } from '../lib/textDraw';
import type { TextStyle } from '../types';

/**
 * Small pictures of a text look (templates, quick styles, effects, bubbles) drawn by the real text renderer, so a
 * tile shows exactly what you get. Cached; redrawn once the font they use has loaded.
 */

const cache = new Map<string, string>();
let canvas: HTMLCanvasElement | null = null;

/** `maxFs`: the text's largest size as a share of the tile's height (0.36 leaves room for a sentence; «Aa» can go bigger). */
export function textThumb(text: string, style: Partial<TextStyle>, w = 150, h = 84, maxFs = 0.36): string {
  const st: TextStyle = { ...DEFAULT_TEXT_STYLE, ...style, x: 0.5, y: 0.5 };
  const key = JSON.stringify([text, st, w, h, maxFs]);
  const hit = cache.get(key);
  if (hit) return hit;
  const ready = document.fonts?.check(`${fontWeight(st.fontFamily, st.bold)} 20px "${st.fontFamily}"`, text) ?? true;
  if (!ready) void loadFont(st.fontFamily, st.bold, text);
  canvas ??= document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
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
  drawText(ctx, canvas.width, H, clip, 50);
  const url = canvas.toDataURL('image/png');
  if (ready && decosLoaded(st)) cache.set(key, url); // (redrawn once its font / stickers arrive)
  return url;
}

/** Re-render when fonts arrive (tiles drawn before showed the fallback font). */
export function useFontTick() {
  const [, set] = useState(0);
  useEffect(() => onFontLoaded(() => set((n) => n + 1)), []);
}
