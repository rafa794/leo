import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useInView } from './AnimatedThumb';
import { ChevronDown, ChevronRight, Loader2, Plus, Search, Trash2 } from 'lucide-react';
import { STICKERS, stickerUrl } from '../lib/stickers';
import { LIBRARY_DRAG_TYPE, addFromLibrary, type LibraryDragPayload } from '../lib/library';
import {
  addCatalogSticker, addDesignSticker, addMine, addMineToTimeline, animatedPreview, CATS, isIcon, loadCatalog, MEMES, mineUrl, nameOf, PACKS, removeMine, thumbUrl,
  useMine, useRecent, useStickerBusy, type CatItem, type Mine,
} from '../lib/stickerStore';
import { TOPICS } from '../lib/stickerTopics';
import { DESIGN_SUBS, DESIGNS, designReady, renderDesign, type Design } from '../lib/stickerDesigns';
import { t } from '../i18n';
import { useEditor } from '../store/editor';
import { useCompact } from '../store/layout';
import AvatarPanel from './AvatarPanel';
import { isLineKind, newShapeStyle, SHAPES, shapePath, type ShapeDef } from '../lib/shapes';

/**
 * Stickers, like a store: Mis stickers · Recientes · the ones drawn by code (Rebajas y tienda · Fechas especiales ·
 * Redes y creadores · Deportes · Memes y reacciones: editable text and colours) · Personajes · Iconos · Emojis
 * (animados, 3D, planos), each with its categories · Sin internet. Downloaded ones come the first time they're used
 * (lib/stickerStore.ts). Click = at the playhead; drag = onto the timeline.
 */

type Section = 'avatar' | 'temas' | 'gatos' | 'mine' | 'recent' | 'tienda' | 'fechas' | 'redes' | 'deportes' | 'memes' | 'formas' | 'popular' | 'chars' | 'icons' | 'n' | 'f' | 'o' | 'offline';
const DESIGN_SECTIONS = new Set<Section>(['tienda', 'fechas', 'redes', 'deportes', 'formas']);
let lastSection: Section | null = null; // first open: Populares on phones (item 19), the shop on computers
let lastCat = '';

const drag = (payload: LibraryDragPayload) => (e: React.DragEvent) => {
  e.dataTransfer.setData(LIBRARY_DRAG_TYPE, JSON.stringify(payload));
  e.dataTransfer.effectAllowed = 'copy';
};

/** an editable vector shape: a picture of its outline (drawn once) */
const shapeIcons = new Map<string, string>();
function shapeIcon(d: ShapeDef) {
  let url = shapeIcons.get(d.kind);
  if (!url) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 96;
    const g = cv.getContext('2d')!;
    g.translate(48, 48);
    g.strokeStyle = '#e5e5e5';
    g.fillStyle = '#e5e5e5';
    g.lineWidth = 4;
    g.lineJoin = 'round';
    const k = 60 / Math.max(d.shape.w, d.shape.h || 0.001);
    if (isLineKind(d.kind)) {
      g.beginPath();
      g.moveTo(-30, 0);
      g.lineTo(d.kind === 'arrow' ? 22 : 30, 0);
      g.stroke();
      if (d.kind === 'arrow') {
        g.beginPath();
        g.moveTo(32, 0);
        g.lineTo(18, -9);
        g.lineTo(18, 9);
        g.closePath();
        g.fill();
      }
    } else g.stroke(shapePath(d.shape, d.shape.w * k, d.shape.h * k));
    url = cv.toDataURL();
    shapeIcons.set(d.kind, url);
  }
  return url;
}
function ShapeTiles() {
  const add = (d: ShapeDef) => useEditor.getState().addText(t(d.name), newShapeStyle(d.kind), undefined, false);
  return (
    <>
      <div className="sticker-grid shapes" data-testid="vector-shapes">
        {SHAPES.map((d) => (
          <button key={d.kind} className="sticker shape-tile" title={d.name} data-shape={d.kind} onClick={() => add(d)}>
            <img src={shapeIcon(d)} alt={d.name} draggable={false} />
          </button>
        ))}
      </div>
      <p className="hint">Formas editables: cambia su tamaño, relleno, trazo, terminaciones y sombra a la derecha, con fotogramas clave y animaciones como un texto.</p>
      <div className="sticker-sep" />
    </>
  );
}

function StoreTile({ item, live = false }: { item: CatItem; /** phones: animated while on screen (no hover there) */ live?: boolean }) {
  const busy = useStickerBusy((s) => s.busy[item.id]);
  const [hover, setHover] = useState(false);
  const [ref, inView] = useInView<HTMLButtonElement>();
  const anim = animatedPreview(item);
  const name = nameOf(item);
  return (
    <button
      ref={ref}
      className={`sticker ${item.s === 'n' ? 'animated' : ''} ${isIcon(item) ? 'icon' : ''}`}
      title={name}
      data-sticker={item.id}
      draggable
      onDragStart={drag({ kind: 'store', item })}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onClick={() => void addCatalogSticker(item)}
    >
      {/* off screen: the small still (an animated picture keeps decoding frames) */}
      <img src={(hover || (live && inView)) && anim ? anim : thumbUrl(item)} alt={name} draggable={false} loading="lazy" translate="no" />
      {busy && (
        <span className="sticker-busy">
          <Loader2 size={16} className="spin" />
        </span>
      )}
    </button>
  );
}

// small pictures of the designs, made once (they need their fonts first)
const designThumbs = new Map<string, string>();
/** the default text in the UI language, keeping its number of lines (translations are looked up on one line) */
function designText(d: Design) {
  if (!d.text) return d.text;
  const lines = d.text.split('\n');
  const one = lines.join(' ');
  const tr = t(one);
  if (tr === one || lines.length === 1) return lines.length === 1 ? tr : d.text;
  const words = tr.split(' ');
  const per = Math.ceil(words.length / lines.length);
  const out: string[] = [];
  for (let i = 0; i < words.length; i += per) out.push(words.slice(i, i + per).join(' '));
  return out.join('\n');
}
function DesignTile({ d }: { d: Design }) {
  const key = `${d.id}|${designText(d)}`;
  const [src, setSrc] = useState(designThumbs.get(key));
  useEffect(() => {
    if (src) return;
    let alive = true;
    void designReady(d).then(() => {
      const url = renderDesign({ id: d.id, text: designText(d), colors: d.colors }, 0.25).toDataURL('image/png');
      designThumbs.set(key, url);
      if (alive) setSrc(url);
    });
    return () => void (alive = false);
  }, [d, key, src]);
  const name = t(d.name);
  const params = () => ({ id: d.id, text: designText(d), colors: d.colors });
  return (
    <button
      className={`sticker design ${d.outline === false ? 'bare' : ''}`}
      title={name}
      data-design={d.id}
      draggable
      onDragStart={drag({ kind: 'design', design: params(), name })}
      onClick={() => void addDesignSticker(params(), name)}
    >
      {src && <img src={src} alt={name} draggable={false} />}
    </button>
  );
}

function MineTile({ m }: { m: Mine }) {
  const url = useMine((s) => s.urls[m.id]);
  useEffect(() => void mineUrl(m), [m]);
  return (
    <div className="sticker-mine">
      <button className="sticker" title={m.name} draggable onDragStart={drag({ kind: 'mine', mine: m })} onClick={() => void addMineToTimeline(m)}>
        {url && <img src={url} alt={m.name} draggable={false} translate="no" />}
      </button>
      <button className="icon-btn sm sticker-del" title="Quitar de Mis stickers" onClick={() => void removeMine(m.id)}>
        <Trash2 size={12} />
      </button>
    </div>
  );
}

export default function StickersPanel() {
  const photoMode = useEditor((s) => s.settings.mode === 'photo');
  const compact = useCompact();
  const [catalog, setCatalog] = useState<CatItem[] | null>(null);
  useEffect(() => void loadCatalog().then(setCatalog), []);
  const wrap = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide((w) => (w ? el.clientWidth >= 380 : el.clientWidth >= 420))); // hysteresis: a scrollbar coming and going must not flip it
    ro.observe(el);
    setWide(el.clientWidth >= 420);
    return () => ro.disconnect();
  }, []);
  const [section, setSection0] = useState<Section>(() => lastSection ?? (compact ? 'popular' : 'tienda'));
  const setSection = (s: Section) => setSection0((lastSection = s));
  const [cat, setCat0] = useState(lastCat);
  const setCat = (c: string) => setCat0((lastCat = c));
  const [q, setQ] = useState('');
  const recentIds = useRecent((s) => s.ids);
  const mine = useMine((s) => s.list);
  const file = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map((catalog ?? []).map((i) => [i.id, i])), [catalog]);
  const pack = PACKS.find((p) => p.id === section);
  const catsOf = (s: Section): [string, string][] => {
    if (s === 'fechas') return DESIGN_SUBS;
    if (s === 'temas') return TOPICS.map(([id, l]) => [id, l]);
    const p = PACKS.find((x) => x.id === s);
    return p ? CATS.filter(([c]) => catalog?.some((i) => p.s.includes(i.s) && i.c === c)) : [];
  };
  const hasCats = (s: Section) => s === 'fechas' || s === 'temas' || PACKS.some((p) => p.id === s);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const designs = useMemo((): Design[] => {
    if (words.length) return DESIGNS.filter((d) => words.every((w) => `${t(d.name)} ${d.name} ${d.text ?? ''} ${designText(d) ?? ''}`.toLowerCase().includes(w)));
    if (section === 'recent') return recentIds.filter((id) => id.startsWith('d:')).map((id) => DESIGNS.find((d) => `d:${d.id}` === id)).filter((x): x is Design => !!x);
    if (section === 'memes') return DESIGNS.filter((d) => d.cat === 'memes');
    if (section === 'temas') {
      const re = TOPICS.find(([id]) => id === cat)?.[2];
      return re ? DESIGNS.filter((d) => re.test(`${d.name} ${d.text ?? ''} ${d.cat} ${d.sub ?? ''}`)) : [];
    }
    if (section === 'fechas') return DESIGNS.filter((d) => d.cat === 'fechas' && (!cat || d.sub === cat || !DESIGN_SUBS.some(([s]) => s === cat)));
    if (DESIGN_SECTIONS.has(section)) return DESIGNS.filter((d) => d.cat === section);
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, section, cat, recentIds]);
  const items = useMemo((): CatItem[] => {
    if (!catalog) return [];
    if (words.length) return catalog.filter((i) => words.every((w) => (nameOf(i) + ' ' + i.k + ' ' + i.g).toLowerCase().includes(w))).slice(0, 400);
    if (section === 'recent') return recentIds.map((id) => byId.get(id)).filter((x): x is CatItem => !!x);
    if (section === 'memes') return [...new Set(MEMES)].map((c) => byId.get(`n:${c}`) ?? byId.get(`f:${c}`)).filter((x): x is CatItem => !!x);
    if (section === 'popular') return catalog.filter((i) => i.s === 'n').sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0)).slice(0, 120) // Noto 'popularity': higher = used more;
    // kittens: every cat in the catalog, the animated ones first
    if (section === 'gatos')
      return catalog
        .filter((i) => /\b(cat|cats|kitten|gato|gatito)\b/i.test(`${i.k} ${i.g} ${nameOf(i)}`))
        .sort((a, b) => (a.s === 'n' ? 0 : 1) - (b.s === 'n' ? 0 : 1))
        .slice(0, 200);
    if (section === 'temas') {
      const re = TOPICS.find(([id]) => id === cat)?.[2];
      if (!re) return [];
      // one entry per drawn emoji (Fluent / Blob variants repeat it), animated first
      const seen = new Set<string>();
      return catalog
        .filter((i) => re.test(`${i.k} ${i.g} ${nameOf(i)}`) && !/skin tone|tono de piel/i.test(`${i.k} ${i.n?.en ?? ''}`))
        .sort((a, b) => (a.s === 'n' ? 0 : 1) - (b.s === 'n' ? 0 : 1) || (b.pop ?? 0) - (a.pop ?? 0))
        .filter((i) => { const k = nameOf(i).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
        .slice(0, 300);
    }
    if (pack) return catalog.filter((i) => pack.s.includes(i.s) && i.c === cat);
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, q, section, cat, recentIds, byId, pack]);

  const all: [Section, string][] = [
    ...(photoMode ? [] : [['avatar', 'Avatar que habla'] as [Section, string]]),
    ['temas', 'Temas'],
    ['mine', 'Mis stickers'],
    ['recent', 'Recientes'],
    ['tienda', 'Rebajas y tienda'],
    ['fechas', 'Fechas especiales'],
    ['redes', 'Redes y creadores'],
    ['deportes', 'Deportes'],
    ['memes', 'Memes y reacciones'],
    ['formas', 'Formas'],
    ...PACKS.map((p) => [p.id as Section, p.label] as [Section, string]),
    ['popular', 'Emojis populares'],
    ['offline', 'Sin internet'],
  ];
  // phones: what people reach for first (animated emojis, memes, kittens), then the rest
  const first: [Section, string][] = [
    ['popular', 'Populares'],
    ['memes', 'Memes y reacciones'],
    ['gatos', 'Gatitos'],
    ['temas', 'Temas'],
    ['recent', 'Recientes'],
    ['mine', 'Mis stickers'],
  ];
  const sections: [Section, string][] = compact ? [...first, ...all.filter(([id]) => !first.some(([f]) => f === id))] : all;
  const pick = (s: Section) => {
    setSection(s);
    setQ('');
    const cats = catsOf(s);
    if (s === 'fechas') setCat('');
    else if (cats.length && !cats.some(([c]) => c === cat)) setCat(cats[0][0]);
  };
  // the remembered category may belong to another section (or the catalog arrived after)
  useEffect(() => {
    if (PACKS.some((p) => p.id === section)) {
      const cats = catsOf(section);
      if (cats.length && !cats.some(([c]) => c === cat)) setCat(cats[0][0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, section]);

  const nav = wide ? (
    <nav className="tp-nav">
      {sections.map(([id, label]) => (
        <div key={id} className="tp-nav-group">
          <button className={`tp-nav-item ${section === id && !q ? 'active' : ''}`} data-sticker-section={id} onClick={() => pick(id)}>
            <span>{label}</span>
            {hasCats(id) && (section === id ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
          </button>
          {hasCats(id) &&
            section === id &&
            catsOf(id).map(([c, l]) => (
              <button key={c} className={`tp-nav-sub ${cat === c && !q ? 'active' : ''}`} data-sticker-cat={c} onClick={() => (setCat(cat === c && id === 'fechas' ? '' : c), setQ(''))}>
                {l}
              </button>
            ))}
        </div>
      ))}
    </nav>
  ) : (
    <>
      <div className="chips look-cats">
        {sections.map(([id, label]) => (
          <button key={id} className={`chip ${section === id && !q ? 'active' : ''}`} data-sticker-section={id} onClick={() => pick(id)}>
            {label}
          </button>
        ))}
      </div>
      {hasCats(section) && (
        <div className="chips look-cats">
          {catsOf(section).map(([c, l]) => (
            <button key={c} className={`chip ${cat === c ? 'active' : ''}`} data-sticker-cat={c} onClick={() => setCat(cat === c && section === 'fechas' ? '' : c)}>
              {l}
            </button>
          ))}
        </div>
      )}
    </>
  );

  const loading = !catalog && !DESIGN_SECTIONS.has(section) && section !== 'avatar' && section !== 'mine' && section !== 'offline' && section !== 'memes';
  return (
    <>
      <div className="panel-title">Stickers</div>
      <div className={`panel-body text-panel ${wide ? 'wide' : ''}`} ref={wrap}>
        {nav}
        <div className="tp-content">
          <div className="te-search">
            <Search size={14} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Buscar stickers (rebajas, gol, risa, perro…)')} data-testid="sticker-search" />
          </div>
          {loading && <p className="hint">Cargando el catálogo…</p>}
          {section === 'avatar' && !q ? (
            <AvatarPanel />
          ) : section === 'mine' && !q ? (
            <>
              <button className="btn small block" onClick={() => file.current?.click()} data-testid="mine-add">
                <Plus size={13} /> Añadir los tuyos (PNG, GIF, WebP de WhatsApp…)
              </button>
              <input
                ref={file}
                type="file"
                multiple
                hidden
                accept="image/png,image/apng,image/gif,image/webp,image/jpeg,image/svg+xml"
                onChange={(e) => {
                  void addMine(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
              <div className="sticker-grid mt10">
                {mine.map((m) => (
                  <MineTile key={m.id} m={m} />
                ))}
              </div>
              <p className="hint">
                Los tuyos se guardan en este dispositivo. Los stickers de WhatsApp son archivos WebP: guárdalos o compártelos a tu ordenador y añádelos aquí. Lo que añadas de internet es tu responsabilidad (derechos de autor).
              </p>
            </>
          ) : section === 'offline' && !q ? (
            <div className="sticker-grid">
              {STICKERS.map((s) => (
                <button key={s.file} className="sticker" title={s.name} draggable onDragStart={drag({ kind: 'sticker', sticker: s })} onClick={() => void addFromLibrary({ kind: 'sticker', sticker: s })}>
                  <img src={stickerUrl(s)} alt={s.name} draggable={false} loading="lazy" />
                </button>
              ))}
            </div>
          ) : (
            <>
              {section === 'recent' && !items.length && !designs.length && !q && <p className="hint">Los que uses aparecerán aquí.</p>}
              {q && catalog && !items.length && !designs.length && <p className="hint">Nada con ese nombre.</p>}
              {section === 'formas' && !q && <ShapeTiles />}
              {designs.length > 0 && (
                <div className="sticker-grid designs">
                  {designs.map((d) => (
                    <DesignTile key={d.id} d={d} />
                  ))}
                </div>
              )}
              {designs.length > 0 && items.length > 0 && <div className="sticker-sep" />}
              <div className="sticker-grid">
                {items.map((i) => (
                  <StoreTile key={i.id} item={i} live={compact} />
                ))}
              </div>
            </>
          )}
          {DESIGN_SECTIONS.has(section) && !q && !compact && <p className="hint">{compact ? 'Hechos por Leo: después de ponerlo, toca «Sticker» abajo para cambiar su texto y sus colores.' : 'Hechos por Leo: después de ponerlo puedes cambiar su texto y sus colores en «Sticker», a la derecha.'}</p>}
          {pack && !q && !compact && <p className="hint">{pack.note}</p>}
          {/* phones: no long explanations (item 19) */}
          <p className="hint" hidden={compact}>
            {photoMode
              ? 'Clic para ponerlo en la foto. Cada sticker se descarga la primera vez y luego funciona sin internet; dentro de tu proyecto queda guardado.'
              : 'Clic para ponerlo en la aguja, o arrástralo a la línea de tiempo. Cada sticker se descarga la primera vez y luego funciona sin internet; dentro de tu proyecto queda guardado.'}
          </p>
        </div>
      </div>
    </>
  );
}
