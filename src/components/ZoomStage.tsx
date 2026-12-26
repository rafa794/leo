import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { GripVertical, Maximize, Minimize2, Shrink, ZoomIn, ZoomOut } from 'lucide-react';
import { followPointer } from '../lib/pointer';

/**
 * A picture you can zoom into while you work on it (Remodelar, Retrato / Maquillaje, Borrar…): two fingers pinch and
 * move it (they never paint), ⌘ / Ctrl + wheel or a trackpad pinch zooms at the pointer and the wheel moves it.
 * One finger / the mouse go straight to the children, which map clicks with getBoundingClientRect (the zoom is a CSS
 * transform, so their maths keep working). `onPinchStart` lets the tool drop the dab the first finger began.
 */
export default function ZoomStage({
  w,
  h,
  children,
  onPinchStart,
  onZoom,
  className = '',
  pad = 12,
  onTwoFingers,
  focus,
  dragPan,
  extra,
  insets,
  anchor,
}: {
  w: number;
  h: number;
  children: ReactNode;
  onPinchStart?: () => void;
  onZoom?: (z: number) => void;
  className?: string;
  pad?: number;
  /** two fingers move / turn / resize something else instead of zooming: screen px moved, size ratio, turn (rad) */
  onTwoFingers?: (g: { dx: number; dy: number; k: number; da: number; done?: boolean }) => void;
  /** zoom onto this part of the picture (its own px, like `w` / `h`), e.g. a face; null = the whole picture */
  focus?: { x: number; y: number; w: number; h: number } | null;
  /** clicking doesn't paint here (Retrato, Maquillaje…): a mouse drag moves the picture (zooming in first if needed) */
  dragPan?: boolean;
  /** more buttons for the zoom bar (e.g. hold to compare), also shown in full screen */
  extra?: ReactNode;
  /** px of the stage covered by floating controls (phone Retrato): the picture fits, and a face centres, in the rest */
  insets?: { top: number; bottom: number };
  /** 'bottom': the picture sits on the stage's lower edge (right above a tool bar) and the zoom bar rides on its top */
  anchor?: 'bottom';
}) {
  const inT = insets?.top ?? 0, inB = insets?.bottom ?? 0;
  const outer = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0, left: 0, top: 0 });
  const [view, setView] = useState({ z: 1, tx: 0, ty: 0 });
  const pend = useRef<{ z: number; tx: number; ty: number } | null>(null);
  const raf = useRef(0);
  /** the zoom bar moved by its grip (px from where it sits), kept for the session */
  const [barOff, setBarOff] = useState<{ x: number; y: number }>(() => (window as unknown as { __orionZoomBar?: { x: number; y: number } }).__orionZoomBar ?? { x: 0, y: 0 });
  const barDrag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const viewRef = useRef(view);
  if (!raf.current) viewRef.current = view; // a pinch's pending frame wins over the last render
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; mx: number; my: number; z: number; tx: number; ty: number; a: number } | null>(null);
  // full screen: the stage alone, the photo centred on black (the browser's own full screen too where it exists)
  const [full, setFull] = useState(false);
  const [menu, setMenu] = useState(false);
  const toggleFull = () => {
    const el = outer.current!;
    if (full) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      setFull(false);
    } else {
      // the photo is hidden while the screen changes size, then shown fitted (it showed at the bottom for a moment first)
      el.setAttribute('data-entering', '');
      const done = () => {
        set(1, 0, 0);
        requestAnimationFrame(() => requestAnimationFrame(() => el.removeAttribute('data-entering')));
      };
      setFull(true);
      if (el.requestFullscreen) el.requestFullscreen().then(() => setTimeout(done, 120), done);
      else done(); // phones / WebViews without it: the CSS full screen alone
      return;
    }
    set(1, 0, 0);
  };
  useLayoutEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setFull(false));
    const fs = () => !document.fullscreenElement && setFull(false);
    window.addEventListener('keydown', key, true);
    document.addEventListener('fullscreenchange', fs);
    return () => (window.removeEventListener('keydown', key, true), document.removeEventListener('fullscreenchange', fs));
  }, [full]);

  useLayoutEffect(() => {
    const el = outer.current!;
    const fit = () => {
      const W = el.clientWidth - pad * 2;
      const H = el.clientHeight - pad * 2 - inT - inB;
      if (W <= 0 || H <= 0 || !w || !h) return;
      const k = Math.min(W / w, H / h);
      const bw = Math.floor(w * k);
      const bh = Math.floor(h * k);
      setBox({ w: bw, h: bh, left: (el.clientWidth - bw) / 2, top: anchor === 'bottom' ? el.clientHeight - inB - pad - bh : inT + (el.clientHeight - inT - inB - bh) / 2 });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [w, h, pad, inT, inB]);

  const set = (z: number, tx: number, ty: number) => {
    z = Math.min(8, Math.max(1, z));
    if (z <= 1.001) {
      z = 1;
      tx = 0;
      ty = 0;
    } else {
      // keep some of the picture on screen
      const el = outer.current!;
      const minX = el.clientWidth - box.left - box.w * z - el.clientWidth * 0.4;
      const maxX = -box.left + el.clientWidth * 0.4;
      const minY = el.clientHeight - box.top - box.h * z - el.clientHeight * 0.4;
      const maxY = -box.top + el.clientHeight * 0.4;
      tx = Math.min(maxX, Math.max(minX, tx));
      ty = Math.min(maxY, Math.max(minY, ty));
    }
    // one React update per frame at most (a pinch fires many moves per frame on phones)
    pend.current = { z, tx, ty };
    viewRef.current = pend.current;
    if (!raf.current)
      raf.current = requestAnimationFrame(() => {
        raf.current = 0;
        const v = pend.current!;
        setView(v);
        onZoom?.(v.z);
      });
  };
  /** zoom by `f` keeping the screen point (cx, cy) (relative to the stage) in place */
  const zoomAt = (f: number, cx: number, cy: number) => {
    const v = viewRef.current;
    const z = Math.min(8, Math.max(1, v.z * f));
    const px = (cx - box.left - v.tx) / v.z;
    const py = (cy - box.top - v.ty) / v.z;
    set(z, cx - box.left - px * z, cy - box.top - py * z);
  };
  // a part of the picture to look at closely (a face): it fills ~60 % of the stage, centred
  const fkey = focus ? `${Math.round(focus.x)},${Math.round(focus.y)},${Math.round(focus.w)},${Math.round(focus.h)}` : '';
  useLayoutEffect(() => {
    if (focus === undefined || !box.w || !w) return;
    if (!focus) return set(1, 0, 0);
    const el = outer.current!;
    const k = box.w / w;
    const visH = el.clientHeight - inT - inB;
    // with floating controls the face fills more of what is left (phones: you make up looking at her face)
    const z = Math.min(8, Math.max(1, (insets ? 0.85 : 0.6) * Math.min(el.clientWidth / (focus.w * k), visH / (focus.h * k))));
    if (z < 1.35 && !insets) return set(1, 0, 0); // hardly closer: the whole picture, centred, reads better
    const cx = (focus.x + focus.w / 2) * k * z;
    const cy = (focus.y + focus.h / 2) * k * z;
    set(z, el.clientWidth / 2 - box.left - cx, inT + visH / 2 - box.top - cy);
  }, [fkey, box.w, box.top]); // eslint-disable-line react-hooks/exhaustive-deps

  // mouse panning: a drag where clicks don't paint (dragPan), and anywhere with the middle button or Space held
  const space = useRef(false);
  const [grabbing, setGrabbing] = useState(false);
  useLayoutEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLElement && e.target.closest('input, textarea'))) {
        space.current = true;
        e.preventDefault();
      }
    };
    const ku = (e: KeyboardEvent) => e.code === 'Space' && (space.current = false);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => (window.removeEventListener('keydown', kd), window.removeEventListener('keyup', ku));
  }, []);
  const startPan = (e: React.PointerEvent) => {
    const el = outer.current!;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const y0 = e.clientY;
    let v0 = viewRef.current;
    // dragging a picture that isn't zoomed in yet: zoom in a little first, so there is something to move
    if (v0.z <= 1) {
      const p = local(e);
      zoomAt(2, p.x, p.y);
      v0 = viewRef.current;
    }
    setGrabbing(true);
    const mv = (ev: PointerEvent) => set(viewRef.current.z, v0.tx + ev.clientX - x0, v0.ty + ev.clientY - y0);
    followPointer(mv, () => setGrabbing(false), { on: el, cancel: true });
  };

  const local = (e: { clientX: number; clientY: number }) => {
    const r = outer.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const startPinch = () => {
    const [a, b] = [...pts.current.values()];
    const v = viewRef.current;
    pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, z: v.z, tx: v.tx, ty: v.ty, a: Math.atan2(b.y - a.y, b.x - a.x) };
  };

  return (
    <div
      ref={outer}
      className={`zoom-stage ${className} ${dragPan ? 'pan' : ''} ${grabbing ? 'grabbing' : ''} ${full ? 'full' : ''}`}
      onPointerDownCapture={(e) => {
        if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
          if ((dragPan && e.button === 0) || e.button === 1 || space.current) {
            if ((e.target as HTMLElement).closest('.zoom-btns')) return;
            e.stopPropagation();
            e.preventDefault();
            startPan(e);
          }
          return;
        }
        if (e.pointerType !== 'touch') return;
        pts.current.set(e.pointerId, local(e));
        if (pts.current.size === 2) {
          onPinchStart?.();
          startPinch();
        }
        if (pts.current.size >= 2) e.stopPropagation();
      }}
      onPointerMoveCapture={(e) => {
        if (!pts.current.has(e.pointerId)) return;
        pts.current.set(e.pointerId, local(e));
        const p = pinch.current;
        if (!p || pts.current.size < 2) return;
        e.stopPropagation();
        const [a, b] = [...pts.current.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        if (onTwoFingers) {
          onTwoFingers({ dx: mx - p.mx, dy: my - p.my, k: d / p.d, da: Math.atan2(b.y - a.y, b.x - a.x) - p.a });
          return;
        }
        const z = Math.min(8, Math.max(1, (p.z * d) / p.d));
        // the picture point that was under the fingers' middle stays under it
        const px = (p.mx - box.left - p.tx) / p.z;
        const py = (p.my - box.top - p.ty) / p.z;
        set(z, mx - box.left - px * z, my - box.top - py * z);
      }}
      onPointerUpCapture={(e) => {
        if (!pts.current.has(e.pointerId)) return;
        pts.current.delete(e.pointerId);
        if (pinch.current) {
          e.stopPropagation();
          if (pts.current.size === 0) {
            pinch.current = null; // one finger left: nothing paints until both are up
            onTwoFingers?.({ dx: 0, dy: 0, k: 1, da: 0, done: true });
          }
        }
      }}
      onPointerCancelCapture={(e) => {
        pts.current.delete(e.pointerId);
        if (!pts.current.size) pinch.current = null;
      }}
      onWheel={(e) => {
        const p = local(e);
        if (e.ctrlKey || e.metaKey) zoomAt(Math.min(1.25, Math.max(0.8, Math.exp(-e.deltaY * 0.01))), p.x, p.y); // a mouse wheel notch: one gentle step
        else if (viewRef.current.z > 1) set(viewRef.current.z, viewRef.current.tx - e.deltaX, viewRef.current.ty - e.deltaY);
      }}
    >
      <div className="zoom-inner" style={{ left: box.left, top: box.top, width: box.w, height: box.h, transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.z})` }}>
        {children}
      </div>
      {/* zoom you can see (not everyone knows the pinch / ⌘ + wheel): − · % (presets) · + | fit · extras · full screen */}
      <div
        className="zoom-btns"
        style={{
          ...(anchor === 'bottom' && !full ? { top: Math.max(64, box.top >= 120 ? box.top - 50 : box.top + 10), bottom: 'auto' } : {}),
          translate: `${barOff.x}px ${barOff.y}px`,
        }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span
          className="zoom-grip"
          title="Arrastra para mover"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            barDrag.current = { x: e.clientX, y: e.clientY, ox: barOff.x, oy: barOff.y };
          }}
          onPointerMove={(e) => {
            const d = barDrag.current;
            if (!d) return;
            const el = outer.current!, bar = e.currentTarget.parentElement!;
            const r = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
            // stays inside the stage
            const nx = d.ox + e.clientX - d.x, ny = d.oy + e.clientY - d.y;
            const cx = Math.min(Math.max(nx, barOff.x + r.left - b.left), barOff.x + r.right - b.right);
            const cy = Math.min(Math.max(ny, barOff.y + r.top - b.top), barOff.y + r.bottom - b.bottom);
            setBarOff({ x: cx, y: cy });
          }}
          onPointerUp={() => {
            barDrag.current = null;
            (window as unknown as { __orionZoomBar?: { x: number; y: number } }).__orionZoomBar = barOff;
          }}
        >
          <GripVertical size={15} />
        </span>
        <button title="Alejar" disabled={view.z <= 1} onClick={() => zoomAt(1 / 1.5, outer.current!.clientWidth / 2, outer.current!.clientHeight / 2)}>
          <ZoomOut size={16} />
        </button>
        <div className="zoom-pct-wrap">
          <button className="zoom-pct" title="Zoom" translate="no" onClick={() => setMenu(!menu)}>
            {Math.round(view.z * 100)} %
          </button>
          {menu && (
            <div className="zoom-menu" onPointerLeave={() => setMenu(false)}>
              {[1, 1.5, 2, 4, 8].map((z) => (
                <button
                  key={z}
                  className={Math.abs(view.z - z) < 0.01 ? 'active' : ''}
                  onClick={() => {
                    setMenu(false);
                    if (z === 1) set(1, 0, 0);
                    else zoomAt(z / viewRef.current.z, outer.current!.clientWidth / 2, outer.current!.clientHeight / 2);
                  }}
                >
                  {z === 1 ? 'Ajustar a la pantalla' : <span translate="no">{z * 100} %</span>}
                </button>
              ))}
            </div>
          )}
        </div>
        <button title="Acercar" disabled={view.z >= 8} onClick={() => zoomAt(1.5, outer.current!.clientWidth / 2, outer.current!.clientHeight / 2)}>
          <ZoomIn size={16} />
        </button>
        <i className="zoom-sep" />
        <button className="zoom-fit" title="Ver la foto entera" disabled={view.z <= 1} onClick={() => set(1, 0, 0)}>
          {/* arrows in: not the same look as the full-screen corners (Rafa 26 Dec: «two full-screen buttons?») */}
          <Shrink size={16} />
        </button>
        {extra}
        <button className="zoom-full" title={full ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa'} onClick={toggleFull}>
          {full ? <Minimize2 size={16} /> : <Maximize size={16} />}
        </button>
      </div>
    </div>
  );
}
