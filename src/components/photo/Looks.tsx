import { ColourButton } from '../ColourPicker';
import { useEffect, useMemo, useState } from 'react';
import { Ban, Check, Dice5, Frame, Palette, Shapes, X } from 'lucide-react';
import { LayerHead, Tile, TileRow } from '../../mobile/Tiles';
import { useBack } from '../../lib/backButton';
import { useEditor } from '../../store/editor';
import type { FrameSettings, TextureSettings } from '../../types';
import { FRAMES, FRAME_SHAPES, enterInner, frameBack, frameDef, frameFront, innerPath, shapeFramePath } from '../../lib/frames';
import { useCompact } from '../../store/layout';
import { TEXTURES, drawTexture, textureDef } from '../../lib/textures';
import { baseClip, loadPicture, resizePhoto } from '../../lib/photoEdit';
import { Slider } from './Crop';
import { newCanvas } from '../../lib/canvas';

/** The base photo, small, for the tiles (null until loaded). */
function useBaseThumb(w = 120, h = 90) {
  const url = useEditor((s) => {
    const b = baseClip(s.clips);
    const m = b && s.media.find((x) => x.id === b.mediaId);
    return m?.url;
  });
  const [img, setImg] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    let alive = true;
    if (!url) return;
    loadPicture(url)
      .then((i) => {
        const c = newCanvas(w, h);
        const ctx = c.getContext('2d')!;
        const k = Math.max(w / i.naturalWidth, h / i.naturalHeight);
        ctx.drawImage(i, (w - i.naturalWidth * k) / 2, (h - i.naturalHeight * k) / 2, i.naturalWidth * k, i.naturalHeight * k);
        if (alive) setImg(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url, w, h]);
  return img;
}

const SWATCHES = ['#ffffff', '#f4f1ea', '#111111', '#3a2a1c', '#d4af37', '#e5484d', '#f6a5c0', '#ff3bd4', '#2b4c7e', '#0ea5e9', '#30a46c', '#8e4ec6'];

/* ---------- Marcos ---------- */

const SHAPE_NAMES: Record<string, string> = {
  square: 'Cuadrado', circle: 'Círculo', rounded: 'Redondeado', heart: 'Corazón', diamond: 'Rombo', star: 'Estrella',
  triangle: 'Triángulo', hexagon: 'Hexágono', 'triangle-down': 'Triángulo invertido', wide: 'Horizontal', tall: 'Vertical',
};
/** shape icons as masks (they take the button's text colour in every theme) */
let shapeIcons: Map<string, string> | null = null;
function shapeIcon(id: string) {
  if (!shapeIcons) {
    shapeIcons = new Map();
    for (const sh of FRAME_SHAPES) {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const ctx = c.getContext('2d')!;
      shapeFramePath(ctx, sh, 64, 64);
      ctx.fillStyle = '#fff';
      ctx.fill();
      shapeIcons.set(sh, c.toDataURL());
    }
  }
  return shapeIcons.get(id);
}

/** "Marco": a row of shapes the photo is cut to (like phone photo editors), then decorated frames drawn by code. */
export function FramesPanel() {
  const frame = useEditor((s) => s.settings.frame);
  const shape = useEditor((s) => s.settings.frameShape);
  const thumb = useBaseThumb();
  const compact = useCompact();
  const [level, setLevel] = useState<'shapes' | 'frames' | 'opts' | null>(null);
  const st = useEditor.getState();
  const tiles = useMemo(() => {
    if (!thumb) return new Map<string, string>();
    const out = new Map<string, string>();
    for (const f of FRAMES) {
      const c = newCanvas(thumb.width, thumb.height);
      const ctx = c.getContext('2d')!;
      const fs: FrameSettings = { id: f.id, color: f.color, size: f.size };
      const inner = frameBack(ctx, c.width, c.height, fs);
      ctx.save();
      innerPath(ctx, inner);
      ctx.clip();
      enterInner(ctx, c.width, c.height, inner);
      ctx.drawImage(thumb, 0, 0);
      ctx.restore();
      frameFront(ctx, c.width, c.height, fs, inner);
      out.set(f.id, c.toDataURL('image/jpeg', 0.8));
    }
    return out;
  }, [thumb]);
  const choose = (id: string) => {
    if (!id) return st.setSettings({ frame: undefined });
    const d = frameDef(id)!;
    st.setSettings({ frame: { id, color: frame?.id === id ? frame.color : d.color, size: frame?.id === id ? frame.size : d.size } });
  };
  const live = (patch: Partial<FrameSettings>) => useEditor.setState((s) => ({ settings: { ...s.settings, frame: s.settings.frame ? { ...s.settings.frame, ...patch } : undefined } }));
  const groups = [...new Set(FRAMES.map((f) => f.group))];
  const frameTile = (f: (typeof FRAMES)[number]) => (
    <button key={f.id} className={`look ${frame?.id === f.id ? 'active' : ''}`} data-frame={f.id} onClick={() => choose(frame?.id === f.id ? '' : f.id)} title={f.name}>
      <span className="look-img">{tiles.get(f.id) ? <img className="fit-cover" src={tiles.get(f.id)} alt="" draggable={false} /> : null}</span>
      {!compact && <span className="ellipsis">{f.name}</span>}
    </button>
  );
  const shapesRow = (
      <div className={`frame-shapes ${compact ? "" : "wrap"}`}>
        <button className={`none ${!shape && !frame ? 'active' : ''}`} title="Sin marco" onClick={() => st.setSettings({ frameShape: undefined, frame: undefined })}>
          <Ban size={30} />
        </button>
        {FRAME_SHAPES.map((sh) => (
          <button key={sh} className={shape === sh ? 'active' : ''} data-shape={sh} title={SHAPE_NAMES[sh]} onClick={() => {
              const set = useEditor.getState().settings;
              // the first shape on the plain black canvas: show the blurred photo around it, like phone editors
              const plain = (set.bgStyle ?? 'color') === 'color' && set.background.toLowerCase() === '#000000';
              st.setSettings({ frameShape: shape === sh ? undefined : sh, ...(plain && !shape ? { bgStyle: 'blur' as const } : {}) });
            }}>
            <i style={{ WebkitMaskImage: `url(${shapeIcon(sh)})`, maskImage: `url(${shapeIcon(sh)})` }} />
          </button>
        ))}
      </div>
  );
  const opts = frame && (
        <div className="frame-opts">
          <Slider label="Grosor" value={frame.size} min={0} max={100} onStart={st.checkpoint} onChange={(v) => live({ size: v })} />
          <div className="canvas-bg-swatches">
            {SWATCHES.map((c) => (
              <button key={c} className={`te-swatch ${frame.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => st.setSettings({ frame: { ...frame, color: c } })} />
            ))}
            <ColourButton className="te-swatch canvas-bg-pick" value={frame.color} onStart={st.checkpoint} onChange={(c) => live({ color: c })} />
          </div>
        </div>
  );
  if (compact) {
    // phones (Rafa 26 dic 2026): one row (Ninguno · Formas · Marcos · Grosor y color); each opens its own panel
    if (level === 'shapes') return <div className="tool-body frames-panel" data-testid="frames-panel"><LayerHead title="Formas" onBack={() => setLevel(null)} />{shapesRow}</div>;
    if (level === 'frames') return <div className="tool-body frames-panel" data-testid="frames-panel"><LayerHead title="Marcos" onBack={() => setLevel(null)} /><div className="frame-row">{FRAMES.map(frameTile)}</div></div>;
    if (level === 'opts' && frame) return <div className="tool-body frames-panel" data-testid="frames-panel"><LayerHead title="Grosor y color" onBack={() => setLevel(null)} />{opts}</div>;
    return (
      <div className="frames-panel" data-testid="frames-panel">
        <TileRow>
          <Tile icon={<Ban />} label="Ninguno" on={!shape && !frame} onClick={() => st.setSettings({ frameShape: undefined, frame: undefined })} />
          <Tile icon={<Shapes />} label="Formas" on={!!shape} onClick={() => setLevel('shapes')} />
          <Tile icon={<Frame />} label="Marcos" on={!!frame} onClick={() => setLevel('frames')} />
          <Tile icon={<Palette />} label="Grosor y color" disabled={!frame} onClick={() => setLevel('opts')} />
        </TileRow>
      </div>
    );
  }
  return (
    <div className="tool-body frames-panel" data-testid="frames-panel">
      {shapesRow}
      {compact ? (
        <div className="frame-row">{FRAMES.map(frameTile)}</div>
      ) : (
        groups.map((g) => (
          <div key={g}>
            <div className="tool-label">{g}</div>
            <div className="look-grid">{FRAMES.filter((f) => f.group === g).map(frameTile)}</div>
          </div>
        ))
      )}
      {opts}
    </div>
  );
}

/* ---------- Texturas ---------- */

export function TexturesPanel() {
  const tex = useEditor((s) => s.settings.texture);
  const compact = useCompact();
  const [group, setGroup] = useState<string | null>(null);
  const thumb = useBaseThumb();
  const st = useEditor.getState();
  // tiles made one per frame (all at once froze the opening ~0.4 s on the S22); the panel shows at once
  const [tiles, setTiles] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    if (!thumb) return;
    let i = 0;
    let raf = 0;
    const out = new Map<string, string>();
    const next = () => {
      const t = TEXTURES[i++];
      if (!t) return;
      const c = newCanvas(thumb.width, thumb.height);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(thumb, 0, 0);
      // tiles are tiny: draw the texture at a bigger size so its details show like on the photo
      drawTexture(ctx, c.width, c.height, { id: t.id, amount: Math.min(100, t.amount + 15), seed: 1, angle: 0 });
      out.set(t.id, c.toDataURL('image/jpeg', 0.8));
      setTiles(new Map(out));
      raf = requestAnimationFrame(next);
    };
    raf = requestAnimationFrame(next);
    return () => cancelAnimationFrame(raf);
  }, [thumb]);
  // tapping a texture opens ONLY its settings (✓ keeps it, ✕ puts back what was there); the grid comes back after
  const [open, setOpen] = useState<{ past: number } | null>(null);
  const choose = (id: string) => {
    if (!id) return st.setSettings({ texture: undefined });
    const d = textureDef(id)!;
    setOpen({ past: useEditor.getState().past.length });
    st.setSettings({ texture: { id, amount: tex?.id === id ? tex.amount : d.amount, seed: tex?.seed ?? 1, angle: tex?.angle ?? 0 } });
  };
  const groups = [...new Set(TEXTURES.map((t) => t.group))];
  if (open && tex) return <TextureDetail entryPast={open.past} onClose={() => setOpen(null)} />;
  const texTile = (t: (typeof TEXTURES)[number]) => (
    <button key={t.id} className={`look ${tex?.id === t.id ? 'active' : ''}`} data-texture={t.id} onClick={() => choose(t.id)} title={t.name}>
      <span className="look-img">{tiles.get(t.id) ? <img className="fit-cover" src={tiles.get(t.id)} alt="" draggable={false} /> : null}</span>
      <span className="ellipsis">{t.name}</span>
    </button>
  );
  if (compact) {
    // phones (Rafa 26 dic 2026): one row — Ninguno + one tile per group; a group opens its textures, a texture its settings
    if (group)
      return (
        <div className="tool-body" data-testid="textures-panel">
          <LayerHead title={group} onBack={() => setGroup(null)} />
          <div className="frame-row">{TEXTURES.filter((t) => t.group === group).map(texTile)}</div>
        </div>
      );
    return (
      <div data-testid="textures-panel">
        <TileRow start>
          <Tile icon={<Ban />} label="Ninguno" on={!tex} onClick={() => choose('')} />
          {groups.map((g) => {
            const first = TEXTURES.find((t) => t.group === g)!;
            const img = tiles.get(first.id);
            return <Tile key={g} icon={img ? <img className="fit-cover m-tile-img" src={img} alt="" draggable={false} /> : null} label={g} on={!!tex && textureDef(tex.id)?.group === g} onClick={() => setGroup(g)} />;
          })}
        </TileRow>
      </div>
    );
  }
  return (
    <div className="tool-body" data-testid="textures-panel">
      <button className={`look ${!tex ? 'active' : ''}`} style={{ width: 'auto' }} onClick={() => choose('')}>
        <span className="ellipsis">Sin textura</span>
      </button>
      {groups.map((g) => (
        <div key={g}>
          <div className="tool-label">{g}</div>
          <div className="look-grid">
            {TEXTURES.filter((t) => t.group === g).map((t) => (
              <button key={t.id} className={`look ${tex?.id === t.id ? 'active' : ''}`} data-texture={t.id} onClick={() => choose(t.id)} title={t.name}>
                <span className="look-img">{tiles.get(t.id) ? <img className="fit-cover" src={tiles.get(t.id)} alt="" draggable={false} /> : null}</span>
                <span className="ellipsis">{t.name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="hint">Hechas por código en tu equipo: sin descargas. «Otra variante» cambia la colocación.</p>
    </div>
  );
}

/** One texture's settings alone. ✓ keeps, ✕ undoes every step made since it was opened; back = undo the last step. */
function TextureDetail({ entryPast, onClose }: { entryPast: number; onClose: () => void }) {
  const tex = useEditor((s) => s.settings.texture);
  const st = useEditor.getState();
  const steps = () => useEditor.getState().past.length > entryPast;
  const cancel = () => {
    while (steps()) useEditor.getState().undo();
    onClose();
  };
  useBack(() => (steps() ? useEditor.getState().undo() : onClose()), { can: steps, run: () => useEditor.getState().undo() });
  const def = textureDef(tex?.id);
  if (!tex || !def) return null;
  const live = (patch: Partial<TextureSettings>) => useEditor.setState((s) => ({ settings: { ...s.settings, texture: s.settings.texture ? { ...s.settings.texture, ...patch } : undefined } }));
  return (
    <div className="tool-body" data-testid="texture-detail">
      <div className="texture-head">
        <button className="icon-btn" title="Cancelar" onClick={cancel}>
          <X size={22} />
        </button>
        <b>{def.name}</b>
        <button className="icon-btn" title="Otra variante (otra colocación al azar)" onClick={() => st.setSettings({ texture: { ...tex, seed: tex.seed + 1 } })}>
          <Dice5 size={20} />
        </button>
        <button className="icon-btn" title="Hecho: volver a las texturas" onClick={onClose}>
          <Check size={22} />
        </button>
      </div>
      <Slider label="Intensidad" value={tex.amount} min={0} max={100} onStart={st.checkpoint} onChange={(v) => live({ amount: v })} />
      {def.angled && <Slider label="Dirección" value={tex.angle ?? 0} min={0} max={360} unit="°" onStart={st.checkpoint} onChange={(v) => live({ angle: v })} />}
    </div>
  );
}

/* ---------- Cambiar tamaño ---------- */

export function ResizePanel() {
  const settings = useEditor((s) => s.settings);
  const media = useEditor((s) => {
    const b = baseClip(s.clips);
    return b && s.media.find((m) => m.id === b.mediaId);
  });
  const [w, setW] = useState(String(settings.width));
  const [h, setH] = useState(String(settings.height));
  useEffect(() => {
    setW(String(settings.width));
    setH(String(settings.height));
  }, [settings.width, settings.height]);
  const ar = settings.width / settings.height;
  const commit = (nw: number, nh: number) => {
    if (!(nw >= 16 && nh >= 16) || nw > 16384 || nh > 16384) return;
    if (nw === settings.width && nh === settings.height) return;
    resizePhoto(nw, nh);
  };
  const pct = (k: number) => commit(Math.round(settings.width * k), Math.round(settings.height * k));
  const mp = ((settings.width * settings.height) / 1e6).toFixed(1);
  // the biggest that still uses only real pixels of the photo
  const full = media ? Math.min(media.width / settings.width, media.height / settings.height) : 1;
  return (
    <div className="tool-body" data-testid="resize-panel">
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <label className="resize-field">
          <span>Ancho</span>
          <input
            className="input"
            inputMode="numeric"
            value={w}
            onChange={(e) => {
              setW(e.target.value);
              const n = Number(e.target.value);
              if (n > 0) setH(String(Math.round(n / ar)));
            }}
            onBlur={() => commit(Number(w), Math.round(Number(w) / ar))}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </label>
        <span style={{ paddingTop: 16 }}>×</span>
        <label className="resize-field">
          <span>Alto</span>
          <input
            className="input"
            inputMode="numeric"
            value={h}
            onChange={(e) => {
              setH(e.target.value);
              const n = Number(e.target.value);
              if (n > 0) setW(String(Math.round(n * ar)));
            }}
            onBlur={() => commit(Math.round(Number(h) * ar), Number(h))}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </label>
      </div>
      <p className="hint">{`${mp} megapíxeles. Se mantiene la forma de la foto (para cambiarla usa Recortar).`}</p>
      <div className="chips">
        {[0.25, 0.5, 0.75, 1.5, 2].map((k) => (
          <button key={k} className="chip" onClick={() => pct(k)}>
            {`${Math.round(k * 100)} %`}
          </button>
        ))}
        {media && Math.abs(full - 1) > 0.005 && (
          <button className="chip" onClick={() => pct(full)} title="El tamaño real de la foto, sin perder ni inventar píxeles">
            Tamaño original
          </button>
        )}
      </div>
      {[1080, 1920, 2048].map((side) => (
        <button key={side} className="btn small" style={{ marginRight: 6, marginTop: 8 }} onClick={() => pct(side / Math.max(settings.width, settings.height))}>
          {`Lado mayor ${side} px`}
        </button>
      ))}
      {full < 0.999 && <p className="hint">Más grande que la foto original: para ganar detalle de verdad usa «Mejorar calidad con IA».</p>}
    </div>
  );
}
