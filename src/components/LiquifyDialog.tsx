import { Steps } from '../lib/steps';
import { ToolSlider } from '../mobile/Tiles';
import { useCompact } from '../store/layout';
import { useEffect, useRef, useState } from 'react';
import { useToolSteps } from '../lib/leaveTool';
import { Hand, Minimize2, Maximize2, RotateCcw, RotateCw, Eraser } from 'lucide-react';
import { HoldCompare, ToolHead, ToolTiles, type Tile } from './ToolHead';
import ZoomStage from './ZoomStage';
import BrushSizePreview from './BrushSizePreview';
import Range from './Range';
import { useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { settled, shapeChanged } from '../lib/draftPicture';
import { encodePicture, openFrame, pictureSoon, sourceFrame } from '../lib/objectRemoval';
import { composePhoto, nativePhotoSave, openPhoto, photoSaveFailed } from '../lib/nativePhotoSave';
import { Liquify, type LiquifyTool } from '../lib/liquify';
import { useToolMemory } from '../lib/toolMemory';
import { newCanvas } from '../lib/canvas';
import QuickLoader from './loaders/QuickLoader';

let openFn: ((clipId: string) => void) | null = null;
/** "Remodelar" (liquify): push / twirl / shrink / enlarge parts of a photo with the finger. */
export function openLiquify(clipId: string) {
  openFn?.(clipId);
}

const TOOLS: Tile<LiquifyTool>[] = [
  { id: 'push', label: 'Deformar', icon: <Hand size={24} /> },
  { id: 'twirlL', label: 'Girar ↺', icon: <RotateCcw size={24} /> },
  { id: 'twirlR', label: 'Girar ↻', icon: <RotateCw size={24} /> },
  { id: 'pinch', label: 'Reducir', icon: <Minimize2 size={24} /> },
  { id: 'bloat', label: 'Aumentar', icon: <Maximize2 size={24} /> },
  { id: 'restore', label: 'Restaurar', icon: <Eraser size={24} /> },
];

export default function LiquifyDialog() {
  const [clipId, setClipId] = useState<string | null>(null);
  useEffect(() => {
    openFn = (id) => setClipId(id);
    return () => {
      openFn = null;
    };
  }, []);
  return clipId ? <LiquifyEditor key={clipId} clipId={clipId} onClose={() => setClipId(null)} /> : null;
}

function LiquifyEditor({ clipId, onClose }: { clipId: string; onClose: () => void }) {
  const compact = useCompact();
  const [inside, setInside] = useState(false); // phones: a tile is open, its sliders shown (Rafa 26 dic 2026)
  useToolMemory();
  const clip = useEditor((s) => s.clips.find((c) => c.id === clipId)) as MediaClip | undefined;
  const media = useEditor((s) => s.media.find((m) => m.id === clip?.mediaId));
  const [tool, setTool] = useState<LiquifyTool>('push');
  const [size, setSize] = useState(30);
  const [ring, setRing] = useState<{ x: number; y: number; d: number } | null>(null);
  const [strength, setStrength] = useState(50);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [compare, setCompare] = useState(false);
  const fullRef = useRef<HTMLCanvasElement | null>(null);
  const smallRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const liq = useRef<Liquify | null>(null);
  const steps = useRef(new Steps<ReturnType<Liquify['snapshot']>>(20)).current;
  const finger = useRef<{ x: number; y: number; px: number; py: number; down: boolean }>({ x: 0, y: 0, px: 0, py: 0, down: false });
  const raf = useRef(0);
  const zoom = useRef(1); // zoomed in, the brush gets smaller on the picture (same size on screen): fine work on a nose

  useEffect(() => {
    if (!clip || !media) return;
    let alive = true;
    openFrame(clip, media, useEditor.getState().time).then(({ frame: full, width, height, draft }) => {
      if (!alive) return;
      fullRef.current = draft ? null : full; // (still being written by the tool before: asked for when saving)
      const k = Math.min(1, 1280 / Math.max(full.width, full.height));
      const small = newCanvas(Math.round(full.width * k), Math.round(full.height * k));
      small.getContext('2d')!.drawImage(full, 0, 0, small.width, small.height);
      smallRef.current = small;
      liq.current = new Liquify(width, height);
      draw();
      setReady(true);
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const draw = (plain = false) => {
    const small = smallRef.current;
    const view = viewRef.current;
    const l = liq.current;
    if (!small || !view || !l) return;
    if (plain) {
      view.width = small.width;
      view.height = small.height;
      view.getContext('2d')!.drawImage(small, 0, 0);
    } else l.render(small, view, small.width / l.w);
  };
  useEffect(() => draw(compare), [compare]); // eslint-disable-line react-hooks/exhaustive-deps

  const toImage = (e: React.PointerEvent) => {
    const r = viewRef.current!.getBoundingClientRect();
    const k = liq.current!.w / r.width;
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const radius = () => ((size / 100) * 0.25 * Math.max(liq.current!.w, liq.current!.h)) / zoom.current;

  // twirl / pinch / bloat / restore keep acting while the finger rests: one dab per frame
  const loop = () => {
    const f = finger.current;
    const l = liq.current;
    if (!f.down || !l) return;
    if (tool !== 'push') {
      l.stroke(tool, f.x, f.y, f.x, f.y, radius(), strength / 100);
      draw();
    }
    raf.current = requestAnimationFrame(loop);
  };

  const down = (e: React.PointerEvent) => {
    if (!ready || busy) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    steps.push(liq.current!.snapshot());
    const p = toImage(e);
    finger.current = { x: p.x, y: p.y, px: p.x, py: p.y, down: true };
    setChanged(true);
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  };
  const move = (e: React.PointerEvent) => {
    const f = finger.current;
    if (!f.down) return;
    const p = toImage(e);
    f.px = f.x;
    f.py = f.y;
    f.x = p.x;
    f.y = p.y;
    liq.current!.stroke(tool, f.x, f.y, f.px, f.py, radius(), strength / 100);
    draw();
  };
  const up = () => {
    finger.current.down = false;
    cancelAnimationFrame(raf.current);
  };
  const undo = () => {
    const s = steps.undo(liq.current!.snapshot());
    if (s) liq.current!.restore(s);
    setChanged(steps.back > 0);
    draw();
  };
  const redo = () => {
    const s = steps.redo(liq.current!.snapshot());
    if (!s) return;
    liq.current!.restore(s);
    setChanged(true);
    draw();
  };

  const apply = async () => {
    if (!clip || !media || !smallRef.current || !liq.current) return;
    setBusy(true);
    try {
      // closes with the screen's picture; the full-size one is worked out after
      const full = fullRef.current, l = liq.current, small = smallRef.current!, type = /\.png$/i.test(media.name) ? 'image/png' : 'image/jpeg';
      const shown = l.render(small, document.createElement('canvas'), small.width / l.w);
      const c0 = clip, m0 = media;
      const make = async () => {
        // Android: the photo's own file is warped by native code (PhotoSave, the field Retrato's shape uses); the full-size
        // warp on the page held it ~210 ms on a Galaxy S22 right after closing (its texture upload). The tool's GPU memory
        // goes with the closed tool's usual release (~1.5 s later): released here it waited ~80 ms for the GPU
        if (nativePhotoSave() && m0.kind === 'image') {
          if (full) full.width = full.height = 0;
          try {
            const m = await settled(m0);
            await openPhoto(m.file);
            return await composePhoto(l.w, l.h, [], l, type === 'image/png');
          } catch (e) {
            photoSaveFailed(e);
          }
        }
        const src = full?.width ? full : await sourceFrame(c0, m0, 0);
        return encodePicture(l.render(src, document.createElement('canvas'), 1), type, 0.95, true);
      };
      const made = await pictureSoon(clip.id, media, shown, l.w, l.h, type, 'remodelada', 'Remodelado aplicado', make);
      shapeChanged(made.id);
      onClose();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo aplicar');
      setBusy(false);
    }
  };

  // the phone's back button: the last dab, then out
  const finish = () => (busy ? undefined : changed ? apply() : onClose());
  useToolSteps(() => void finish(), {
    can: () => steps.back > 0,
    run: () => undo(),
    canRedo: () => steps.fwd > 0,
    redo: () => redo(),
  });
  // a second finger landed: that touch was a pinch, not a dab
  const cancelDab = () => {
    if (!finger.current.down) return;
    finger.current.down = false;
    cancelAnimationFrame(raf.current);
    const s = steps.drop();
    if (s) liq.current!.restore(s);
    setChanged(steps.back > 0);
    draw();
  };

  if (!clip || !media) return null;
  const pic = liq.current;
  return (
    <div className="doodle" data-testid="liquify">
      <ZoomStage w={pic?.w ?? 1} h={pic?.h ?? 1} onPinchStart={cancelDab} onZoom={(z) => (zoom.current = z)}>
        <canvas
          ref={viewRef}
          className="draw-ink"
          style={{ cursor: 'none' }}
          data-loupe
          onPointerDown={down}
          onPointerMove={(e) => {
            // the brush's real size as a ring around the pointer
            const r = e.currentTarget.getBoundingClientRect();
            const d = pic ? 2 * radius() * (r.width / pic.w) : 0;
            setRing(e.pointerType === 'touch' && !e.buttons ? null : { x: e.clientX, y: e.clientY, d });
            move(e);
          }}
          onPointerLeave={() => setRing(null)}
          onPointerUp={up}
          onPointerCancel={up}
        />
        {!ready && <QuickLoader label="Preparando foto" />}
      </ZoomStage>
      {(() => {
        // the brush's size while the slider moves, in the middle of the photo
        const r = viewRef.current?.getBoundingClientRect();
        return r && pic ? <BrushSizePreview d={2 * radius() * (r.width / pic.w)} at={{ x: r.left + r.width / 2, y: r.top + r.height / 2 }} /> : null;
      })()}
      {ring && <span className="brush-ring cutout-ring" style={{ position: 'fixed', left: ring.x, top: ring.y, width: ring.d, height: ring.d }} />}
      <div className="doodle-panel">
        <ToolHead onClose={() => void finish()} closeId="liquify-apply" closeDisabled={busy} onUndo={undo} canUndo={changed} onRedo={redo} canRedo={steps.fwd > 0} back={steps.back} fwd={steps.fwd} title="Remodelar" layer={compact && inside ? { title: TOOLS.find((t) => t.id === tool)!.label, onBack: () => setInside(false) } : undefined}>
          <HoldCompare on={compare} set={setCompare} />
        </ToolHead>
        {compact ? (
          inside && <>
            <ToolSlider label="Tamaño" value={size} min={5} max={100} onChange={setSize} />
            <ToolSlider label="Intensidad" value={strength} min={5} max={100} onChange={setStrength} />
          </>
        ) : <div className="doodle-sliders">
          <label title="Tamaño">
            <span className="doodle-ico size" style={{ ['--d' as string]: `${4 + size / 8}px` }} />
            <Range min={5} max={100} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <label title="Intensidad">
            <Hand size={18} />
            <Range min={5} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
          </label>
        </div>}
        {!(compact && inside) && <ToolTiles tiles={TOOLS} active={tool} onPick={(t) => (setTool(t), setInside(true))} attr="data-liquify" />}
      </div>
    </div>
  );
}
