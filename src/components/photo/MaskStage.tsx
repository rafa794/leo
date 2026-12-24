import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { loadPicture, seenPicture, smallPicture } from '../../lib/photoEdit';
import { encodePicture, pictureSoon, replacePicture } from '../../lib/objectRemoval';
import { screenOfUrl } from '../../lib/draftPicture';
import { newCanvas } from '../../lib/canvas';
import type { PaintMask } from '../../lib/paintMask';
import ZoomStage from '../ZoomStage';
import BrushSizePreview from '../BrushSizePreview';

/**
 * The viewer of the photo tools that paint a mask on the picture (Pincel de ajustes, Cambiar color): two fingers pinch
 * and move the photo (they never paint), one finger paints — or, in «tap» mode, picks the spot where it lifts, with
 * the loupe showing what is under it while it is down. What is painted shows as a tint while painting (and always,
 * with `tint`); the brush's real size is a ring under the pointer and, while the size slider moves, in the middle.
 * Only the part a stroke changed is redone (the whole picture only when the adjustment changes: `ver`).
 */

export interface Base {
  url: string;
  canvas: HTMLCanvasElement;
  data: Uint8ClampedArray;
}

const PREVIEW_MAX = 1400;

/** The picture at preview size (decoded and shrunk off the main thread), with its pixels. */
export async function prepareBase(clip: MediaClip): Promise<Base | null> {
  const media = useEditor.getState().media.find((m) => m.id === clip.mediaId);
  if (!media) return null;
  const { img, w, h } = await seenPicture(media.url);
  const k = Math.min(1, PREVIEW_MAX / Math.max(w, h));
  const c = newCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  // drawing the full photo here froze the opening ~170 ms on the S22
  const small = img instanceof HTMLImageElement ? await smallPicture(media.url, c.width, c.height) : null;
  ctx.drawImage(small ?? img, 0, 0, c.width, c.height);
  small?.close();
  return { url: media.url, canvas: c, data: ctx.getImageData(0, 0, c.width, c.height).data };
}

/** Keeps the work: `fn` runs through the mask (enlarged smoothly) on the screen copy now and on the full picture after. */
export async function bakeWithMask(clipId: string, painted: HTMLCanvasElement, fn: (src: Uint8ClampedArray, mask: Uint8ClampedArray) => void, suffix: string, label: string) {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && st.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media) return;
  const type = /\.png$/i.test(media.name) ? 'image/png' : 'image/jpeg';
  const run = (img: CanvasImageSource, w: number, h: number) => {
    const c = newCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    const src = ctx.getImageData(0, 0, w, h);
    const m = newCanvas(w, h);
    const mctx = m.getContext('2d', { willReadFrequently: true })!;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(painted, 0, 0, w, h);
    fn(src.data, mctx.getImageData(0, 0, w, h).data);
    ctx.putImageData(src, 0, 0);
    m.width = 0;
    return c;
  };
  // the tool before is still writing the photo: the result goes on screen now from its screen copy (lib/draftPicture.ts)
  const screen = screenOfUrl(media.url);
  if (screen) {
    await pictureSoon(clipId, media, run(screen, screen.width, screen.height), media.width, media.height, type, suffix, label, async () => {
      const img = await loadPicture(media.url);
      return encodePicture(run(img, img.naturalWidth, img.naturalHeight), type, 0.95, true);
    });
    return;
  }
  const img = await loadPicture(media.url);
  await replacePicture(clipId, media, run(img, img.naturalWidth, img.naturalHeight), suffix, label);
}

export default function MaskStage({
  base,
  mask,
  paint,
  ver,
  mode,
  size,
  hard,
  erase,
  tint,
  onTap,
  onStroke,
  testId,
  children,
}: {
  base: Base;
  mask: PaintMask;
  /** one rectangle of the picture: its pixels, the mask's (alpha = strength) → out */
  paint: (src: Uint8ClampedArray, m: Uint8ClampedArray, out: Uint8ClampedArray) => void;
  /** changes when the whole picture must be redone (an adjustment moved) */
  ver: unknown;
  mode: 'paint' | 'tap';
  /** brush diameter, % of the picture's short side */
  size: number;
  /** 0 = soft edge … 1 = hard */
  hard: number;
  erase: boolean;
  /** keep the tint on (not only while painting) */
  tint: boolean;
  onTap?: (x: number, y: number) => void;
  /** a step was made (stroke finished) */
  onStroke?: () => void;
  testId?: string;
  /** drawn over the picture (e.g. a coach line) */
  children?: React.ReactNode;
}) {
  const bw = base.canvas.width, bh = base.canvas.height;
  const out = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(false);
  const [ring, setRing] = useState<{ x: number; y: number; d: number } | null>(null);
  const finger = useRef<{ last: { x: number; y: number }; id: number } | null>(null);
  const live = useRef({ paint, size, hard, erase });
  live.current = { paint, size, hard, erase };

  // the mask's own canvas is the tint layer (on screen, inside the zoom, so the loupe sees it too)
  useEffect(() => {
    const c = mask.canvas;
    c.className = 'mask-tint';
    host.current?.appendChild(c);
    return () => c.remove();
  }, [mask]);
  useEffect(() => {
    mask.canvas.classList.toggle('on', active || tint);
  }, [mask, active, tint]);

  // redraw what changed, at most once a frame (a stroke = a few small rectangles; an adjustment = all of it)
  useEffect(() => mask.markAll(), [mask, ver, base]);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const r = mask.takeDirty();
      const c = out.current;
      if (!r || !c) return;
      const w = r.x1 - r.x0, h = r.y1 - r.y0;
      const src = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) src.set(base.data.subarray(((r.y0 + y) * bw + r.x0) * 4, ((r.y0 + y) * bw + r.x1) * 4), y * w * 4);
      const m = mask.ctx.getImageData(r.x0, r.y0, w, h).data;
      const img = new ImageData(w, h);
      live.current.paint(src, m, img.data);
      c.getContext('2d')!.putImageData(img, r.x0, r.y0);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mask, base, bw]);

  const scaleOnScreen = () => {
    const r = out.current?.getBoundingClientRect();
    return r && r.width ? r.width / bw : 1;
  };
  const radius = () => (Math.min(bw, bh) * live.current.size) / 200;
  const toPic = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * bw, y: ((e.clientY - r.top) / r.height) * bh };
  };
  const showRing = (e: React.PointerEvent, down: boolean) =>
    setRing(mode !== 'paint' || (e.pointerType === 'touch' && !down) ? null : { x: e.clientX, y: e.clientY, d: 2 * radius() * scaleOnScreen() });

  const onDown = (e: React.PointerEvent) => {
    // only the first finger paints / picks: a second one is a pinch (ZoomStage), and a new first finger replaces a
    // stroke the pinch left behind
    if (e.button !== 0 || !e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toPic(e);
    finger.current = { last: p, id: e.pointerId };
    if (mode === 'paint') {
      const s = live.current;
      mask.begin();
      mask.stamp(p.x, p.y, radius(), s.hard, s.erase);
      setActive(true);
    }
    showRing(e, true);
  };
  const onMove = (e: React.PointerEvent) => {
    const f = finger.current;
    showRing(e, !!f);
    if (!f || f.id !== e.pointerId) return;
    const p = toPic(e);
    if (mode === 'paint') mask.line(f.last, p, radius(), live.current.hard, live.current.erase);
    f.last = p;
  };
  const onUp = (e: React.PointerEvent) => {
    const f = finger.current;
    if (!f || f.id !== e.pointerId) return;
    finger.current = null;
    if (e.pointerType === 'touch') setRing(null);
    if (mode === 'paint') {
      setActive(false);
      if (mask.end()) onStroke?.();
    } else if (e.type === 'pointerup') {
      const p = toPic(e);
      if (p.x >= 0 && p.y >= 0 && p.x < bw && p.y < bh) onTap?.(p.x, p.y);
    }
  };
  // a second finger: that touch was a pinch, not a stroke / a pick
  const onPinchStart = () => {
    if (!finger.current) return;
    finger.current = null;
    setRing(null);
    if (mode === 'paint') {
      mask.cancel();
      setActive(false);
    }
  };

  return (
    <div className="photo-overlay mask-overlay" data-testid={testId}>
      <ZoomStage w={bw} h={bh} onPinchStart={onPinchStart}>
        <canvas
          ref={out}
          width={bw}
          height={bh}
          className={`draw-ink ${mode === 'tap' ? 'pick' : ''}`}
          style={{ cursor: mode === 'paint' ? 'none' : 'crosshair' }}
          data-loupe
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerLeave={(e) => e.pointerType !== 'touch' && setRing(null)}
        />
        <span ref={host} className="mask-tint-host" />
      </ZoomStage>
      {ring && <span className="brush-ring" style={{ position: 'fixed', left: ring.x, top: ring.y, width: ring.d, height: ring.d, zIndex: 5 }} />}
      {mode === 'paint' && <BrushSizePreview d={2 * ((Math.min(bw, bh) * size) / 200) * scaleOnScreen()} />}
      {children}
    </div>
  );
}
