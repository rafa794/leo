import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { ChevronRight, Search, Star } from 'lucide-react';
import { beginSide, ease, endSide, TRANSITION_CATS, TRANSITIONS, TRENDING } from '../lib/transitions';
import { glById, glMix, glCompiled, glName, glTransitionsNow, isGl, loadGlTransitions, type GlTr } from '../lib/glTransition';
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
// two little scenes of our own (A: sunset over mountains, B: a sunny day, city by a field) instead of letters
const scene = (x: CanvasRenderingContext2D, w: number, h: number, which: 'A' | 'B') => {
  const sky = x.createLinearGradient(0, 0, 0, h);
  if (which === 'A') {
    sky.addColorStop(0, '#3b2a6b'); sky.addColorStop(0.55, '#f2706b'); sky.addColorStop(1, '#ffc46b');
    x.fillStyle = sky; x.fillRect(0, 0, w, h);
    x.fillStyle = '#fff1b8'; x.beginPath(); x.arc(w * 0.62, h * 0.62, h * 0.2, 0, Math.PI * 2); x.fill();
    const hill = (c: string, pts: number[][]) => { x.fillStyle = c; x.beginPath(); x.moveTo(0, h); pts.forEach(([a, b]) => x.lineTo(a * w, b * h)); x.lineTo(w, h); x.fill(); };
    hill('#7a3e6e', [[0, 0.7], [0.18, 0.45], [0.36, 0.66], [0.55, 0.4], [0.8, 0.68], [1, 0.5]]);
    hill('#3c2350', [[0, 0.82], [0.25, 0.62], [0.5, 0.84], [0.72, 0.66], [1, 0.8]]);
  } else {
    sky.addColorStop(0, '#3fa4f0'); sky.addColorStop(0.7, '#bfe6ff');
    x.fillStyle = sky; x.fillRect(0, 0, w, h);
    x.fillStyle = 'rgba(255,255,255,.9)';
    [[0.2, 0.2], [0.3, 0.17], [0.72, 0.26]].forEach(([a, b]) => { x.beginPath(); x.arc(a * w, b * h, h * 0.08, 0, Math.PI * 2); x.fill(); });
    const bs = [[0.05, 0.4], [0.13, 0.28], [0.22, 0.46], [0.3, 0.2], [0.4, 0.36], [0.5, 0.3], [0.6, 0.44], [0.7, 0.24], [0.8, 0.38], [0.9, 0.32]];
    bs.forEach(([a, b], i) => {
      x.fillStyle = i % 2 ? '#8796ad' : '#a7b3c6';
      x.fillRect(a * w, b * h + h * 0.18, w * 0.085, h);
      x.fillStyle = 'rgba(255,240,180,.8)';
      for (let y = b * h + h * 0.24; y < h * 0.7; y += h * 0.08) x.fillRect(a * w + w * 0.02, y, w * 0.045, h * 0.025);
    });
    const f = x.createLinearGradient(0, h * 0.68, 0, h);
    f.addColorStop(0, '#5cc25a'); f.addColorStop(1, '#2f8f3a');
    x.fillStyle = f; x.fillRect(0, h * 0.68, w, h);
    x.strokeStyle = 'rgba(255,255,255,.7)'; x.lineWidth = Math.max(1, h / 60);
    x.beginPath(); x.ellipse(w / 2, h * 0.86, w * 0.16, h * 0.07, 0, 0, Math.PI * 2); x.stroke();
  }
};
function face(which: 'A' | 'B') {
  const c = document.createElement('canvas');
  c.width = TW;
  c.height = TH;
  scene(c.getContext('2d')!, TW, TH, which); // the same scenes as scripts/transitions.mjs (the stills sprite)
  return c;
}
const getFaces = () => (faces ??= [face('A'), face('B')]);

/** draws transition `id` at `p` into a tile */
function drawTile(ctx: CanvasRenderingContext2D, id: string, p: number) {
  const [a, b] = getFaces();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, TW, TH);
  if (isGl(id)) {
    const m = glMix(a, b, TW, TH, id, ease(p), true);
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
/** Phones: fetch the catalog and the stills sprite while idle, so the first «Transiciones» opens at once. */
export const preloadTransitionThumbs = () => void Promise.all([loadSprite().then((i) => i?.decode?.().catch(() => {})), loadGlTransitions()]);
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

// Animated tiles (like CapCut), cheap: only tiles on screen play, one loop for all at ~15 fps. A "gl:" tile plays
// FRAMES: its FR frames are rendered with WebGL once (8 tiles per batch into one canvas, ONE read back from the GPU —
// each read back stalls ~70 ms on the S22, so doing it every frame kept the phone busy) and then just copied.
// Until its frames exist a tile shows its still from the sprite.
type Anim = { ctx: CanvasRenderingContext2D; id: string; t0: number; live: boolean };
const onScreen = new Set<Anim>();
const FR = 14; // frames of the 1.2 s change
const BATCH = 8;
const strips = new Map<string, HTMLCanvasElement | null>(); // id → FR frames side by side (null = can't, cross-fade)
let loopRaf = 0;
let lastTick = 0;
let batchCanvas: HTMLCanvasElement | null = null;
function renderStrips(ids: string[]) {
  const [fa, fb] = getFaces();
  const cw = FR * TW;
  const ch = ids.length * TH;
  let gl: HTMLCanvasElement | OffscreenCanvas | null = null;
  const ok = ids.map((id, k) => {
    let done = true;
    for (let f = 0; f < FR && done; f++) {
      const m = glMix(fa, fb, TW, TH, id, ease(f / (FR - 1)), true, { x: f * TW, y: k * TH, cw, ch });
      if (m) gl = m;
      else done = false;
    }
    return done;
  });
  const c = (batchCanvas ??= document.createElement('canvas'));
  if (c.width !== cw || c.height !== ch) (c.width = cw), (c.height = ch);
  if (gl) c.getContext('2d')!.drawImage(gl, 0, 0); // the one read back
  ids.forEach((id, k) => {
    if (!ok[k] || !gl) return void strips.set(id, null);
    const st = document.createElement('canvas');
    st.width = cw;
    st.height = TH;
    st.getContext('2d')!.drawImage(c, 0, k * TH, cw, TH, 0, 0, cw, TH);
    strips.set(id, st);
  });
  // keep memory small (~270 KB a strip): forget the oldest beyond 80
  for (const k of strips.keys()) {
    if (strips.size <= 80) break;
    strips.delete(k);
  }
}
function loop(now: number) {
  loopRaf = onScreen.size ? requestAnimationFrame(loop) : 0;
  if (now - lastTick < 66) return;
  lastTick = now;
  // at most one batch per tick, at most 2 new programs compiled in it
  const todo: string[] = [];
  let compiles = 2;
  for (const a of onScreen) {
    if (todo.length >= BATCH) break;
    if (!isGl(a.id) || strips.has(a.id) || todo.includes(a.id)) continue;
    if (!glCompiled(a.id)) {
      if (!compiles) continue;
      compiles--;
    }
    todo.push(a.id);
  }
  if (todo.length) renderStrips(todo);
  for (const a of onScreen) {
    if (!a.live) {
      if (isGl(a.id) && !strips.has(a.id)) continue;
      a.live = true;
      a.t0 = now;
    }
    const p = Math.max(0, Math.min(1, ((((now - a.t0) / 1000) % 2.2) - 0.4) / 1.2)); // hold A, change 1.2 s, hold B
    const st = isGl(a.id) ? strips.get(a.id) : undefined;
    if (st) {
      a.ctx.setTransform(1, 0, 0, 1, 0, 0);
      a.ctx.globalAlpha = 1;
      a.ctx.drawImage(st, Math.round(p * (FR - 1)) * TW, 0, TW, TH, 0, 0, TW, TH);
    } else if (!isGl(a.id)) drawTile(a.ctx, a.id, p);
    // st === null: its program doesn't work here, keep the still
  }
}
let io: IntersectionObserver | null = null;
const anims = new WeakMap<Element, Anim>();
const getIo = () =>
  (io ??= new IntersectionObserver((es) => {
    for (const e of es) {
      const a = anims.get(e.target);
      if (!a) continue;
      if (e.isIntersecting) onScreen.add(a);
      else if (onScreen.delete(a)) (a.live = false), void drawStill(a.ctx, a.id);
    }
    if (onScreen.size && !loopRaf) loopRaf = requestAnimationFrame(loop);
  }));

export function Tile({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const a: Anim = { ctx: el.getContext('2d')!, id, t0: 0, live: false };
    void drawStill(a.ctx, id);
    anims.set(el, a);
    getIo().observe(el);
    return () => {
      getIo().unobserve(el);
      onScreen.delete(a);
      anims.delete(el);
    };
  }, [id]);
  return <canvas ref={ref} width={TW} height={TH} />;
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
