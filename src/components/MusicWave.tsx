import { useEffect, useRef, useState } from 'react';
import type { AudioResult } from '../lib/library';
import { previewDuration, previewPeaks, previewPlay, previewTime, previewToggle, usePreview } from '../lib/libraryPreview';
import { formatTime } from '../lib/util';

/** Seconds of song across the strip (like CapCut: a stretch you can drag through, not the whole song squeezed). */
const SPAN = 12;
const H = 44;

/**
 * The selected song's waveform, like CapCut: a needle stays near the start, the waves move left under it while it
 * plays, the time sits over the start; dragging the waves moves through the song and plays from there.
 */
export default function MusicWave({ item }: { item: AudioResult }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [pct, setPct] = useState(0);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const state = usePreview((s) => (s.id === item.id ? s.state : null));
  const drag = useRef<{ x: number; t0: number; t: number; moved: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    setPeaks(null);
    setFailed(false);
    setPct(0);
    const w = previewPeaks(item, (p) => alive && setPct(p));
    w.done.then((x) => alive && (x ? setPeaks(x) : setFailed(true))).catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      w.off();
    };
    // the row makes a new `item` object on every render: only a new song counts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.url]);

  const duration = () => item.duration || previewDuration(item.id) || 1;
  const draw = (at: number) => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    if (c.width !== Math.round(w * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(H * dpr);
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, H);
    const css = getComputedStyle(c);
    const played = css.getPropertyValue('--accent').trim() || '#8b5cf6';
    const rest = css.getPropertyValue('--muted').trim() || '#888';
    const needle = Math.max(44, w * 0.2);
    const pps = w / SPAN;
    const dur = duration();
    const bar = 3;
    for (let x = 0; x < w; x += bar) {
      const t = at + (x - needle) / pps;
      if (t < 0 || t > dur) continue;
      const v = peaks ? peaks[Math.min(peaks.length - 1, Math.floor((t / dur) * peaks.length))] : 0.08;
      const h = Math.max(2, v * (H - 8));
      g.fillStyle = x < needle ? played : rest;
      g.globalAlpha = peaks ? 0.9 : 0.35;
      g.fillRect(x, (H - h) / 2, bar - 1, h);
    }
    g.globalAlpha = 1;
    g.fillStyle = css.getPropertyValue('--hi').trim() || '#fff';
    g.fillRect(needle - 1, 0, 2, H);
  };

  // while it plays (or the finger drags) the waves move every frame; otherwise one drawing is enough
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const t = drag.current ? drag.current.t : previewTime(item.id);
      draw(t);
      setTime(Math.floor(t));
      if (state === 'playing' || drag.current) raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, peaks]);

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // not a real pointer (tests): the drag works without capture
    }
    const t0 = previewTime(item.id);
    drag.current = { x: e.clientX, t0, t: t0, moved: false };
    const loop = () => {
      if (!drag.current) return;
      draw(drag.current.t);
      setTime(Math.floor(drag.current.t));
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 4) d.moved = true;
    d.t = Math.max(0, Math.min(duration() - 0.1, d.t0 - dx / (e.currentTarget.clientWidth / SPAN)));
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    // dragging through the song plays from there; a plain tap plays / pauses
    if (d.moved) previewPlay(item, d.t);
    else previewToggle(item);
  };

  return (
    <div className="mus-wave" data-testid="mus-wave">
      <canvas ref={canvas} style={{ height: H }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <span className="mus-wave-time" translate="no">
        {state === 'loading' ? 'Cargando…' : formatTime(time)}
      </span>
      {!peaks && !failed && <span className="mus-wave-note">{pct > 0 && pct < 1 ? `${Math.round(pct * 100)} %` : ''}</span>}
    </div>
  );
}

