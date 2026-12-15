import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Download, Film, Loader2, Music, Pause, Play, Plus, Search, SlidersHorizontal, Sparkles, Star, X } from 'lucide-react';
import { useEditor } from '../store/editor';
import { formatTime } from '../lib/util';
import { LIBRARY_DRAG_TYPE, addFromLibrary, importAudio, type AudioResult } from '../lib/library';
import { previewPlay, previewToggle, usePreview } from '../lib/libraryPreview';
import MusicWave from './MusicWave';
import { importFiles } from '../lib/importFiles';
import {
  asResult, filterMusic, INSTRUMENTS, LENGTHS, loadMusic, MOODS, MUSIC_CATS, OPENVERSE_API, openverseId, searchArchive, searchByPhrase, searchOpenverse, TEMPOS, toggleMusicFav, trending, useMusicFavs,
  type MusicFilter, type Track,
} from '../lib/music';
import { t } from '../i18n';

/**
 * "Música", like CapCut: Tuyos · Tendencias · categories on the left; a search box that also finds instruments,
 * moods and genres (in Spanish or English); filters (mood, instrument, tempo, length, instrumental); listen before
 * adding; a star for "Tuyos". ~1,800 free tracks (lib/music.ts) + the Internet Archive searched live.
 */
type Section = 'mine' | 'trending' | string;
let last: { section: Section; filter: MusicFilter; ai: boolean } = { section: 'trending', filter: { q: '', moods: [], instruments: [] }, ai: false };
const insName = (k: string) => INSTRUMENTS.find((x) => x[0] === k)?.[1] ?? k;
const PAGE = 60;
// a colour per category for the drawn covers
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/**
 * The track's cover: the real one where the source has it (Internet Archive items), else one drawn from the track
 * (two colours of its category and a small waveform of its own), so every row has a picture of its own.
 */
function Cover({ track }: { track: Track }) {
  const [bad, setBad] = useState(false);
  const item = track.s === 'x' ? track.f.split('/')[0] : '';
  const ov = openverseId(track.id);
  const src = item ? `https://archive.org/services/img/${encodeURIComponent(item)}` : ov ? `${OPENVERSE_API}${ov}/thumb/` : '';
  if (src && !bad) return <img className="mus-cover" src={src} alt="" loading="lazy" draggable={false} onError={() => setBad(true)} />;
  const h = hue(track.c[0] ?? track.s + track.a);
  const seed = hue(track.id);
  const bars = Array.from({ length: 7 }, (_, i) => 6 + ((seed * (i + 3) * 7) % 17));
  return (
    <span className="mus-cover" style={{ background: `linear-gradient(135deg, hsl(${h} 70% 56%), hsl(${(h + 60) % 360} 65% 32%))` }}>
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <circle cx={30} cy={9} r={13} fill="rgba(255,255,255,.12)" />
        {bars.map((b, i) => (
          <rect key={i} x={6 + i * 4.3} y={34 - b} width={2.6} height={b} rx={1.3} fill="rgba(255,255,255,.75)" />
        ))}
      </svg>
    </span>
  );
}

export default function MusicLibrary() {
  const [all, setAll] = useState<Track[] | null>(null);
  useEffect(() => void loadMusic().then(setAll), []);
  const wrap = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide((w) => (w ? el.clientWidth >= 380 : el.clientWidth >= 420)));
    ro.observe(el);
    setWide(el.clientWidth >= 420);
    return () => ro.disconnect();
  }, []);
  const [section, setSection0] = useState<Section>(last.section);
  const [filter, setFilter0] = useState<MusicFilter>(last.filter);
  const setSection = (s: Section) => (setSection0(s), (last = { ...last, section: s }), setShown(PAGE));
  const setFilter = (f: MusicFilter) => (setFilter0(f), (last = { ...last, filter: f }), setShown(PAGE));
  const [showFilters, setShowFilters] = useState(false);
  // "Buscar con IA": the phrase is compared with what every track sounds like (lib/music.ts searchByPhrase)
  const [aiOn, setAiOn0] = useState(last.ai);
  const setAiOn = (v: boolean) => (setAiOn0(v), (last = { ...last, ai: v }), setShown(PAGE));
  const [ai, setAi] = useState<{ key: string; tracks: Track[] | null; progress?: number; error?: string } | null>(null);
  const [shown, setShown] = useState(PAGE);
  const favs = useMusicFavs((s) => s.list);
  const [busy, setBusy] = useState<Record<string, number>>({});
  const [ia, setIa] = useState<{ q: string; page: number; tracks: Track[]; more: boolean; loading: boolean; error?: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const q = filter.q.trim();
  const activeFilters = filter.moods.length + filter.instruments.length + (filter.tempo ? 1 : 0) + (filter.length ? 1 : 0) + (filter.instrumental ? 1 : 0) + (filter.lead ? 1 : 0);
  const aiKey = aiOn && q ? JSON.stringify({ ...filter, q }) : '';
  useEffect(() => {
    if (!aiKey || !all) return void setAi(null);
    let alive = true;
    const timer = setTimeout(() => {
      setAi((s) => ({ key: aiKey, tracks: null, progress: s?.progress }));
      searchByPhrase(all, { ...filter, q }, (p) => alive && setAi((s) => (s ? { ...s, progress: p } : s)))
        .then((tracks) => alive && setAi({ key: aiKey, tracks }))
        .catch((e) => alive && setAi({ key: aiKey, tracks: [], error: e instanceof Error ? e.message : String(e) }));
    }, 450);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiKey, all]);
  const cats = useMemo(() => MUSIC_CATS.filter(([c]) => all?.some((x) => x.c.includes(c))), [all]);
  const list = useMemo((): Track[] => {
    if (!all) return [];
    if (aiKey) return ai?.key === aiKey && ai.tracks ? ai.tracks : [];
    const f = { ...filter, cat: q || section === 'mine' || section === 'trending' || section === 'device' ? undefined : section };
    if (section === 'device' && !q) return [];
    if (section === 'mine' && !q) return filterMusic(favs, f, t);
    if (section === 'trending' && !q && !activeFilters) return trending(all);
    return filterMusic(all, f, t);
  }, [all, filter, section, favs, q, activeFilters, aiKey, ai]);
  // a new search forgets the Internet Archive results of the previous one
  useEffect(() => setIa(null), [q]);

  const play = (item: AudioResult) => {
    setSel(item.id);
    previewToggle(item);
  };
  // the selected row opens its waveform; picking one plays it (like CapCut)
  const [sel, setSel] = useState<string | null>(null);
  const preview = usePreview();
  const run = async (item: AudioResult, add: boolean) => {
    if (item.id in busy) return;
    setBusy((b) => ({ ...b, [item.id]: 0 }));
    try {
      if (add) await addFromLibrary({ kind: 'audio', item });
      else {
        await importAudio(item, (p) => setBusy((b) => ({ ...b, [item.id]: p })));
        useEditor.getState().setStatus(`«${item.title}» añadido a Multimedia`);
      }
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo descargar');
    } finally {
      setBusy(({ [item.id]: _, ...rest }) => rest);
    }
  };
  const searchIa = async (page: number) => {
    setIa((s) => ({ q, page, tracks: page === 1 ? [] : (s?.tracks ?? []), more: false, loading: true }));
    try {
      // both live sources at once; Openverse answers first and brings covers, one failing doesn't hide the other
      const [a, o] = await Promise.allSettled([searchArchive(q, page), searchOpenverse(q, page)]);
      if (a.status === 'rejected' && o.status === 'rejected') throw a.reason;
      const ok = (x: PromiseSettledResult<{ tracks: Track[]; more: boolean }>) => (x.status === 'fulfilled' ? x.value : { tracks: [], more: false });
      const seen = new Set<string>();
      const fresh = [...ok(o).tracks, ...ok(a).tracks].filter((x) => {
        const k = `${x.t}|${x.a}`.toLowerCase();
        return !seen.has(k) && !!seen.add(k);
      });
      setIa((s) => ({ q, page, tracks: [...(page === 1 ? [] : (s?.tracks ?? [])), ...fresh], more: ok(a).more || ok(o).more, loading: false }));
    } catch (e) {
      setIa((s) => ({ q, page, tracks: s?.tracks ?? [], more: false, loading: false, error: e instanceof Error ? e.message : String(e) }));
    }
  };

  // «Tu audio»: a song from the phone, or only the sound of a video, straight to the playhead
  const pickKind = useRef<'audio' | 'video'>('audio');
  const pick = (kind: 'audio' | 'video') => {
    pickKind.current = kind;
    if (file.current) file.current.accept = kind === 'audio' ? 'audio/*' : 'video/*';
    file.current?.click();
  };
  const picked = async (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const start = useEditor.getState().time;
    if (pickKind.current === 'audio') await importFiles(files, { start });
    else useEditor.getState().addMediaClips(await importFiles(files), { start, audioOnly: true });
  };

  const row = (tr: Track) => {
    const item = asResult(tr);
    const p = busy[item.id];
    const fav = favs.some((x) => x.id === tr.id);
    const lead = tr.ld?.[0] ? (tr.so ? `${t('Solo de')} ${t(insName(tr.ld[0])).toLowerCase()}` : tr.ld.map((k) => t(insName(k))).join(' + ')) : '';
    const extra = [tr.b ? `${tr.b} BPM` : '', tr.v ? t('Con voz') : ''].filter(Boolean);
    const mine = preview.id === item.id;
    const open = sel === tr.id;
    return (
      <div
        key={tr.id}
        className={`lib-row mus-row ${open ? 'sel' : ''}`}
        data-track={tr.id}
        draggable
        title="Arrástralo a la línea de tiempo"
        onDragStart={(e) => {
          e.dataTransfer.setData(LIBRARY_DRAG_TYPE, JSON.stringify({ kind: 'audio', item }));
          e.dataTransfer.effectAllowed = 'copy';
        }}
      >
        <div
          className="mus-top"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            if (!open) {
              setSel(tr.id);
              previewPlay(item);
            }
          }}
        >
          <button className={`mus-play ${mine && preview.state !== 'paused' ? 'on' : ''}`} title="Escuchar" onClick={() => play(item)}>
            <Cover track={tr} />
            <span className="mus-play-icon">
              {mine && preview.state === 'loading' ? <Loader2 size={16} className="spin" /> : mine && preview.state === 'playing' ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
            </span>
          </button>
          <div className="lib-info">
            <div className="mus-title ellipsis" translate="no">
              {tr.t}
            </div>
            <div className="lib-sub" translate="no">
              {[tr.d ? formatTime(tr.d) : '', tr.a].filter(Boolean).join(' · ')}
            </div>
          </div>
          <button className={`lib-btn mus-fav ${fav ? 'on' : ''}`} title={fav ? 'Quitar de Tuyos' : 'Guardar en Tuyos'} onClick={() => toggleMusicFav(tr)}>
            <Star size={16} />
          </button>
          <button className="lib-btn add" title="Añadir en el cursor de la línea de tiempo" disabled={p !== undefined} onClick={() => void run(item, true)}>
            {p !== undefined ? <Loader2 size={15} className="spin" /> : <Plus size={16} />}
          </button>
        </div>
        {open && (
          <div className="mus-open">
            <MusicWave item={item} />
            <div className="mus-meta">
              <span className={`lic ${item.license}`} title={item.license === 'cc0' ? 'Dominio público: úsalo sin más' : 'Gratis, pero menciona al autor en la descripción (Leo lo apunta en los créditos)'}>
                {item.license === 'cc0' ? 'Libre' : 'Atribución'}
              </span>
              {lead && (
                <span className="mus-lead" title="Lo que más se oye (Leo ha escuchado el tema)">
                  {lead}
                </span>
              )}
              {extra.length > 0 && <span translate="no">{extra.join(' · ')}</span>}
              <button className="lib-btn mus-dl" title="Descargar a Multimedia" disabled={p !== undefined} onClick={() => void run(item, false)}>
                <Download size={15} />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const sections: [Section, string][] = [['mine', 'Tuyos'], ['trending', 'Tendencias'], ['device', 'Tu audio'], ...cats];
  const title = q ? `${t('Resultados para')} «${q}»` : (sections.find((s) => s[0] === section)?.[1] ?? '');
  const toggle = (key: 'moods' | 'instruments', v: string) => setFilter({ ...filter, [key]: filter[key].includes(v) ? filter[key].filter((x) => x !== v) : [...filter[key], v] });
  const chipGroup = (name: string, items: [string, string, ...unknown[]][], on: (k: string) => boolean, click: (k: string) => void, id: string) => (
    <div className="mus-fgroup" data-filter={id}>
      <span className="mus-fname">{name}</span>
      <div className="chips">
        {items.map(([k, l]) => (
          <button key={k} className={`chip ${on(k) ? 'active' : ''}`} onClick={() => click(k)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );

  const nav = wide ? (
    <nav className="tp-nav mus-nav">
      {sections.map(([id, l]) => (
        <button key={id} className={`tp-nav-item ${section === id && !q ? 'active' : ''}`} data-music-section={id} onClick={() => (setSection(id), setFilter({ ...filter, q: '' }))}>
          <span>{l}</span>
          {section === id && !q && <ChevronRight size={13} />}
        </button>
      ))}
    </nav>
  ) : (
    <div className="chips look-cats">
      {sections.map(([id, l]) => (
        <button key={id} className={`chip ${section === id && !q ? 'active' : ''}`} data-music-section={id} onClick={() => (setSection(id), setFilter({ ...filter, q: '' }))}>
          {l}
        </button>
      ))}
    </div>
  );

  return (
    <div className={`text-panel mus-lib ${wide ? 'wide' : ''}`} ref={wrap}>
      {nav}
      <div className="tp-content">
        <div className="mus-search">
          <div className="te-search">
            <Search size={14} />
            <input value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} placeholder={t('Buscar: piano, lofi, épica, 120 bpm…')} data-testid="music-search" />
            {filter.q && (
              <button className="icon-btn sm" title="Borrar" onClick={() => setFilter({ ...filter, q: '' })}>
                <X size={12} />
              </button>
            )}
          </div>
          <button
            className={`icon-btn mus-ai-btn ${aiOn ? 'on' : ''}`}
            title="Buscar con IA: describe la música con tus palabras («piano triste», «trompetas épicas») y Leo busca la que suena así. La primera vez descarga ~125 MB."
            data-testid="music-ai"
            onClick={() => setAiOn(!aiOn)}
          >
            <Sparkles size={15} />
          </button>
          <button className={`icon-btn mus-filter-btn ${showFilters || activeFilters ? 'on' : ''}`} title="Filtros: ánimo, instrumento, ritmo, duración" data-testid="music-filters" onClick={() => setShowFilters(!showFilters)}>
            <SlidersHorizontal size={15} />
            {activeFilters > 0 && <span className="mus-badge">{activeFilters}</span>}
          </button>
        </div>
        {showFilters && (
          <div className="mus-filters">
            {chipGroup('Ánimo', MOODS, (k) => filter.moods.includes(k), (k) => toggle('moods', k), 'mood')}
            {chipGroup('Instrumento', INSTRUMENTS, (k) => filter.instruments.includes(k), (k) => toggle('instruments', k), 'instrument')}
            {chipGroup('Ritmo', TEMPOS, (k) => filter.tempo === k, (k) => setFilter({ ...filter, tempo: filter.tempo === k ? undefined : k }), 'tempo')}
            {chipGroup('Duración', LENGTHS, (k) => filter.length === k, (k) => setFilter({ ...filter, length: filter.length === k ? undefined : k }), 'length')}
            <div className="mus-frow">
              <label className="check">
                <input type="checkbox" checked={!!filter.instrumental} onChange={(e) => setFilter({ ...filter, instrumental: e.target.checked })} /> Solo instrumental (sin voz)
              </label>
              <label className="check" title="El instrumento elegido o buscado lleva la melodía, no solo suena de fondo">
                <input type="checkbox" checked={!!filter.lead} onChange={(e) => setFilter({ ...filter, lead: e.target.checked })} /> Instrumento protagonista
              </label>
              {activeFilters > 0 && (
                <button className="btn small" onClick={() => setFilter({ q: filter.q, moods: [], instruments: [] })}>
                  Quitar filtros
                </button>
              )}
            </div>
          </div>
        )}
        {aiKey && ai?.key === aiKey && !ai.tracks && (
          <p className="hint">
            <Loader2 size={13} className="spin" />{' '}
            {ai.progress !== undefined && ai.progress < 1 ? `Descargando el buscador con IA (solo la primera vez)… ${Math.round(ai.progress * 100)} %` : 'Buscando música que suene así…'}
          </p>
        )}
        {aiKey && ai?.error && <p className="text-danger">{ai.error}</p>}
        <div className="mus-head">
          <b>{aiKey ? `${t('Suena como')} «${q}»` : title}</b>
          {all && (section !== 'device' || q) && <span className="hint">{list.length.toLocaleString()}</span>}
        </div>
        {section === 'device' && !q && (
          <div className="lib-list mus-device">
            {(
              [
                ['audio', <Music key="i" size={18} />, 'Música o audio del móvil', 'Canciones, notas de voz…'],
                ['video', <Film key="i" size={18} />, 'Audio de un vídeo', 'Solo el sonido'],
              ] as const
            ).map(([kind, icon, label, sub]) => (
              <div key={kind} className="lib-row mus-row" data-testid={`music-device-${kind}`} onClick={() => pick(kind)}>
                <div className="mus-top">
                  <span className="mus-play">
                    <span className="mus-cover mus-device-icon">{icon}</span>
                  </span>
                  <div className="lib-info">
                    <div className="mus-title ellipsis">{label}</div>
                    <div className="lib-sub">{sub}</div>
                  </div>
                  <ChevronRight size={16} className="mus-device-go" />
                </div>
              </div>
            ))}
            <input ref={file} type="file" multiple hidden onChange={(e) => void picked(e.target)} />
          </div>
        )}
        {section === 'mine' && !q && (
          <>
            {!favs.length && <p className="hint">Toca la estrella de una canción para guardarla aquí.</p>}
          </>
        )}
        {!all && (
          <p className="hint">
            <Loader2 size={13} className="spin" /> Cargando la biblioteca…
          </p>
        )}
        <div className="lib-list">{list.slice(0, shown).map(row)}</div>
        {list.length > shown && (
          <button className="btn small block mt8" onClick={() => setShown(shown + PAGE)}>
            Ver más
          </button>
        )}
        {all && !list.length && (q || activeFilters > 0) && <p className="hint">{q ? 'Nada en la biblioteca con eso. Prueba a quitar algún filtro o busca en Internet Archive.' : 'Nada en la biblioteca con eso. Prueba a quitar algún filtro.'}</p>}
        {q && (
          <div className="mus-ia">
            {!ia && (
              <button className="btn small block" data-testid="music-ia" onClick={() => void searchIa(1)}>
                <Search size={13} /> {`Buscar «${q}» también en Internet Archive y Openverse`}
              </button>
            )}
            {ia && (
              <>
                <div className="mus-head">
                  <b translate="no">Internet Archive · Openverse</b>
                  <span className="hint">{ia.tracks.length}</span>
                </div>
                <div className="lib-list">{ia.tracks.map(row)}</div>
                {ia.loading && (
                  <p className="hint">
                    <Loader2 size={13} className="spin" /> Buscando en Internet Archive y Openverse…
                  </p>
                )}
                {ia.error && <p className="text-danger">{ia.error}</p>}
                {!ia.loading && !ia.tracks.length && !ia.error && <p className="hint">Tampoco hay nada ahí. Prueba en inglés.</p>}
                {!ia.loading && ia.more && (
                  <button className="btn small block" onClick={() => void searchIa(ia.page + 1)}>
                    Más resultados
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
