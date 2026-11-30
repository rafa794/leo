import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { ChevronRight, Search, Star } from 'lucide-react';
import { beginSide, ease, endSide, TRANSITION_CATS, TRANSITIONS, TRENDING } from '../lib/transitions';
import { glById, glMix, glName, glTransitionsNow, isGl, loadGlTransitions, type GlTr } from '../lib/glTransition';
import { getLang, t } from '../i18n';

/**
 * The transitions to pick from, in groups like other mobile editors (Tendencias · Favoritas · Básico · Deslizar ·
 * Cámara · Luz · Desenfocar · Máscara · 3D · Falla · Distorsión · Creativas), with a search box. Used by the
 * "Transiciones" left panel (computers, drag onto a cut) and by the picker of a cut (phones and computers).
 * Each tile is a still frame until the pointer is on it (or a finger presses it); then it plays (A → B), drawn by the
 * same code as the video.
 */

interface Item {
  id: string;
  name: string;
  c: string;
}

const FAVS = 'orion.transitions.favs';
export const useTransitionFavs = create<{ ids: string[] }>(() => {
  try {
    return { ids: JSON.parse(localStorage.getItem(FAVS) ?? '[]') };
  } catch {
    return { ids: [] };
  }
});
const toggleFav = (id: string) => {
  const cur = useTransitionFavs.getState().ids;
  const ids = cur.includes(id) ? cur.filter((x) => x !== id) : [id, ...cur];
  useTransitionFavs.setState({ ids });
  try {
    localStorage.setItem(FAVS, JSON.stringify(ids));
  } catch {
    /* fine */
  }
};

/** A transition's name in the current language. */
export function transitionName(id: string) {
  const b = TRANSITIONS.find((x) => x.id === id);
  if (b) return t(b.name);
  const g = glById(id);
  return g ? glName(g, getLang()) : id.replace(/^gl:/, '');
}

/* ---------- tiles ---------- */

const TW = 96;
const TH = 56;
let faces: [HTMLCanvasElement, HTMLCanvasElement] | null = null;
function face(bg: string, fg: string, letter: string) {
  const c = document.createElement('canvas');
  c.width = TW;
  c.height = TH;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, TW, TH);
  g.addColorStop(0, bg);
  g.addColorStop(1, fg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, TW, TH);
  ctx.fillStyle = 'rgba(255,255,255,.92)';
  ctx.font = `700 ${TH * 0.5}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, TW / 2, TH / 2 + 1);
  return c;
}
const getFaces = () => (faces ??= [face('#2563eb', '#7c3aed', 'A'), face('#f59e0b', '#ef4444', 'B')]);

/** draws transition `id` at `p` into a tile */
function drawTile(ctx: CanvasRenderingContext2D, id: string, p: number) {
  const [a, b] = getFaces();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, TW, TH);
  if (isGl(id)) {
    const m = glMix(a, b, TW, TH, id, ease(p));
    if (m) ctx.drawImage(m, 0, 0);
    else {
      ctx.drawImage(a, 0, 0);
      ctx.globalAlpha = p;
      ctx.drawImage(b, 0, 0);
      ctx.globalAlpha = 1;
    }
    return;
  }
  for (const role of ['out', 'in'] as const) {
    ctx.save();
    const al = beginSide(ctx, TW, TH, id, role, p);
    if (al > 0) {
      ctx.globalAlpha = al;
      ctx.drawImage(role === 'out' ? a : b, 0, 0);
    }
    ctx.restore();
    endSide(ctx, TW, TH, id, role, p);
  }
}

// the still frame of every "gl:" one is in one picture made by scripts/transitions.mjs (catalog order, 20 per row):
// the panels open at once and a program is only compiled when the pointer is on its tile
let sprite: Promise<HTMLImageElement | null> | null = null;
const loadSprite = () =>
  (sprite ??= new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = `${import.meta.env.BASE_URL}transitions/thumbs.webp`;
  }));
let index: Map<string, number> | null = null;
async function drawStill(ctx: CanvasRenderingContext2D, id: string) {
  if (!isGl(id)) return drawTile(ctx, id, 0.5);
  const [img, list] = await Promise.all([loadSprite(), loadGlTransitions()]);
  index ??= new Map(list.map((x, i) => [x.id, i]));
  const i = index.get(id);
  if (img && i !== undefined) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(img, (i % 20) * TW, Math.floor(i / 20) * TH, TW, TH, 0, 0, TW, TH);
  } else drawTile(ctx, id, 0.5);
}

export function Tile({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    void drawStill(ctx, id);
  }, [id]);
  // playing while the pointer is on it
  useEffect(() => {
    if (!hover) return;
    const ctx = ref.current!.getContext('2d')!;
    let raf = 0;
    const t0 = performance.now();
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const cyc = ((performance.now() - t0) / 1000) % 2.2; // hold A, transition 1.2 s, hold B
      drawTile(ctx, id, Math.max(0, Math.min(1, (cyc - 0.4) / 1.2)));
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      void drawStill(ctx, id);
    };
  }, [hover, id]);
  return <canvas ref={ref} width={TW} height={TH} onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} />;
}

/* ---------- the gallery ---------- */

let lastSection = 'trending';

export function TransitionGallery({
  active,
  onPick,
  draggable,
  extra,
}: {
  /** the id of the current transition (highlighted) */
  active?: string;
  onPick: (id: string) => void;
  /** computers: tiles can be dragged onto a cut */
  draggable?: (id: string) => (e: React.DragEvent) => void;
  /** a first tile ("Ninguna") */
  extra?: React.ReactNode;
}) {
  const [gl, setGl] = useState<GlTr[] | null>(glTransitionsNow());
  useEffect(() => void loadGlTransitions().then(setGl), []);
  const wrap = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide((w) => (w ? el.clientWidth >= 380 : el.clientWidth >= 420))); // hysteresis: a scrollbar coming and going must not flip it
    ro.observe(el);
    setWide(el.clientWidth >= 420);
    return () => ro.disconnect();
  }, []);
  const [section, setSection0] = useState(lastSection);
  const setSection = (s: string) => setSection0((lastSection = s));
  const [q, setQ] = useState('');
  const favs = useTransitionFavs((s) => s.ids);
  const lang = getLang();

  const all = useMemo((): Item[] => {
    const base = TRANSITIONS.map((x) => ({ id: x.id, name: t(x.name), c: x.c }));
    return [...base, ...(gl ?? []).map((x) => ({ id: x.id, name: glName(x, lang), c: x.c }))];
  }, [gl, lang]);
  const byId = useMemo(() => new Map(all.map((i) => [i.id, i])), [all]);
  const items = useMemo((): Item[] => {
    if (q.trim()) {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      return all.filter((i) => {
        const g = glById(i.id);
        const hay = `${i.name} ${g ? `${g.n.es} ${g.n.en}` : ''}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    }
    if (section === 'trending') return TRENDING.map((id) => byId.get(id)).filter((x): x is Item => !!x);
    if (section === 'favs') return favs.map((id) => byId.get(id)).filter((x): x is Item => !!x);
    return all.filter((i) => i.c === section);
  }, [all, byId, q, section, favs]);

  const sections: [string, string][] = [['trending', 'Tendencias'], ['favs', 'Favoritas'], ...TRANSITION_CATS];
  const count = (s: string) => (s === 'trending' ? TRENDING.length : s === 'favs' ? favs.length : all.filter((i) => i.c === s).length);

  const nav = wide ? (
    <nav className="tp-nav">
      {sections.map(([id, label]) => (
        <button key={id} className={`tp-nav-item ${section === id && !q ? 'active' : ''}`} data-transition-section={id} onClick={() => (setSection(id), setQ(''))}>
          <span>{t(label)}</span>
          <small className="tr-count">{count(id) || ''}</small>
          {section === id && !q && <ChevronRight size={13} />}
        </button>
      ))}
    </nav>
  ) : (
    <div className="chips look-cats">
      {sections.map(([id, label]) => (
        <button key={id} className={`chip ${section === id && !q ? 'active' : ''}`} data-transition-section={id} onClick={() => (setSection(id), setQ(''))}>
          {t(label)}
        </button>
      ))}
    </div>
  );

  return (
    <div className={`text-panel tr-gallery ${wide ? 'wide' : ''}`} ref={wrap}>
      {nav}
      <div className="tp-content">
        <div className="te-search">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Buscar transiciones (zoom, falla, cubo…)')} data-testid="transition-search" />
        </div>
        {section === 'favs' && !favs.length && !q && <p className="hint">Marca con la estrella las que más uses y aparecerán aquí.</p>}
        {q && !items.length && <p className="hint">Nada con ese nombre.</p>}
        <div className="tr-grid">
          {!q && extra}
          {items.map((i) => (
            <div key={i.id} className={`tr-item ${active === i.id ? 'active' : ''}`} data-transition-tile={i.id} data-transition={i.id} title={i.name}>
              <button className="tr-pick" draggable={!!draggable} onDragStart={draggable?.(i.id)} onClick={() => onPick(i.id)}>
                <Tile id={i.id} />
                <span translate="no">{i.name}</span>
              </button>
              <button className={`tr-fav ${favs.includes(i.id) ? 'on' : ''}`} title={favs.includes(i.id) ? 'Quitar de favoritas' : 'Añadir a favoritas'} onClick={() => toggleFav(i.id)}>
                <Star size={11} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
