import { useEffect, useMemo, useState } from 'react';
import { Dice5, Undo2 } from 'lucide-react';
import { useEditor } from '../../store/editor';
import type { FrameSettings, TextureSettings } from '../../types';
import { FRAMES, enterInner, frameBack, frameDef, frameFront, innerPath } from '../../lib/frames';
import { TEXTURES, drawTexture, textureDef } from '../../lib/textures';
import { baseClip, loadPicture, resizePhoto } from '../../lib/photoEdit';
import { Slider } from './Crop';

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
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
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

export function FramesPanel() {
  const frame = useEditor((s) => s.settings.frame);
  const thumb = useBaseThumb();
  const st = useEditor.getState();
  const tiles = useMemo(() => {
    if (!thumb) return new Map<string, string>();
    const out = new Map<string, string>();
    for (const f of FRAMES) {
      const c = document.createElement('canvas');
      c.width = thumb.width;
      c.height = thumb.height;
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
  return (
    <div className="tool-body" data-testid="frames-panel">
      <button className={`look ${!frame ? 'active' : ''}`} style={{ width: 'auto' }} onClick={() => choose('')}>
        <span className="look-name">Sin marco</span>
      </button>
      {frame && (
        <div className="group" style={{ marginTop: 10 }}>
          <div className="group-head">
            <b>{frameDef(frame.id)?.name}</b>
            <span className="spacer" />
            <button className="kb-nav" title="Quitar el marco" onClick={() => choose('')}>
              <Undo2 size={13} />
            </button>
          </div>
          <Slider label="Grosor" value={frame.size} min={0} max={100} onStart={st.checkpoint} onChange={(v) => live({ size: v })} />
          <div className="canvas-bg-swatches">
            {SWATCHES.map((c) => (
              <button key={c} className={`te-swatch ${frame.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => st.setSettings({ frame: { ...frame, color: c } })} />
            ))}
            <label className="te-swatch canvas-bg-pick" title="Otro color">
              <input type="color" value={frame.color} onFocus={st.checkpoint} onChange={(e) => live({ color: e.target.value })} />
            </label>
          </div>
        </div>
      )}
      {groups.map((g) => (
        <div key={g}>
          <div className="tool-label">{g}</div>
          <div className="look-grid">
            {FRAMES.filter((f) => f.group === g).map((f) => (
              <button key={f.id} className={`look ${frame?.id === f.id ? 'active' : ''}`} data-frame={f.id} onClick={() => choose(f.id)} title={f.name}>
                <span className="look-img">{tiles.get(f.id) ? <img src={tiles.get(f.id)} alt="" draggable={false} /> : null}</span>
                <span className="look-name">{f.name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="hint">Los marcos se dibujan en tu equipo y salen en la foto exportada.</p>
    </div>
  );
}

/* ---------- Texturas ---------- */

export function TexturesPanel() {
  const tex = useEditor((s) => s.settings.texture);
  const thumb = useBaseThumb();
  const st = useEditor.getState();
  const tiles = useMemo(() => {
    if (!thumb) return new Map<string, string>();
    const out = new Map<string, string>();
    for (const t of TEXTURES) {
      const c = document.createElement('canvas');
      c.width = thumb.width;
      c.height = thumb.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(thumb, 0, 0);
      // tiles are tiny: draw the texture at a bigger size so its details show like on the photo
      drawTexture(ctx, c.width, c.height, { id: t.id, amount: Math.min(100, t.amount + 15), seed: 1, angle: 0 });
      out.set(t.id, c.toDataURL('image/jpeg', 0.8));
    }
    return out;
  }, [thumb]);
  const choose = (id: string) => {
    if (!id) return st.setSettings({ texture: undefined });
    const d = textureDef(id)!;
    st.setSettings({ texture: { id, amount: tex?.id === id ? tex.amount : d.amount, seed: tex?.seed ?? 1, angle: tex?.angle ?? 0 } });
  };
  const live = (patch: Partial<TextureSettings>) => useEditor.setState((s) => ({ settings: { ...s.settings, texture: s.settings.texture ? { ...s.settings.texture, ...patch } : undefined } }));
  const def = textureDef(tex?.id);
  const groups = [...new Set(TEXTURES.map((t) => t.group))];
  return (
    <div className="tool-body" data-testid="textures-panel">
      <button className={`look ${!tex ? 'active' : ''}`} style={{ width: 'auto' }} onClick={() => choose('')}>
        <span className="look-name">Sin textura</span>
      </button>
      {tex && def && (
        <div className="group" style={{ marginTop: 10 }}>
          <div className="group-head">
            <b>{def.name}</b>
            <span className="spacer" />
            <button className="kb-nav" title="Otra variante (otra colocación al azar)" onClick={() => st.setSettings({ texture: { ...tex, seed: tex.seed + 1 } })}>
              <Dice5 size={13} />
            </button>
            <button className="kb-nav" title="Quitar la textura" onClick={() => choose('')}>
              <Undo2 size={13} />
            </button>
          </div>
          <Slider label="Intensidad" value={tex.amount} min={0} max={100} onStart={st.checkpoint} onChange={(v) => live({ amount: v })} />
          {def.angled && <Slider label="Dirección" value={tex.angle ?? 0} min={0} max={360} unit="°" onStart={st.checkpoint} onChange={(v) => live({ angle: v })} />}
        </div>
      )}
      {groups.map((g) => (
        <div key={g}>
          <div className="tool-label">{g}</div>
          <div className="look-grid">
            {TEXTURES.filter((t) => t.group === g).map((t) => (
              <button key={t.id} className={`look ${tex?.id === t.id ? 'active' : ''}`} data-texture={t.id} onClick={() => choose(t.id)} title={t.name}>
                <span className="look-img">{tiles.get(t.id) ? <img src={tiles.get(t.id)} alt="" draggable={false} /> : null}</span>
                <span className="look-name">{t.name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="hint">Hechas por código en tu equipo: sin descargas. «Otra variante» cambia la colocación.</p>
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
