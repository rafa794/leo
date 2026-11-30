import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Download, Loader2, Music2, Pause, Play, Plus, Search, SlidersHorizontal, Star, Upload, X } from 'lucide-react';
import { useEditor } from '../store/editor';
import { formatTime } from '../lib/util';
import { LIBRARY_DRAG_TYPE, addFromLibrary, importAudio, type AudioResult } from '../lib/library';
import { importFiles } from '../lib/importFiles';
import {
  asResult, filterMusic, INSTRUMENTS, LENGTHS, loadMusic, MOODS, MUSIC_CATS, searchArchive, TEMPOS, toggleMusicFav, trending, useMusicFavs,
  type MusicFilter, type Track,
} from '../lib/music';
import { t } from '../i18n';

/**
 * "Música", like CapCut: Tuyos · Tendencias · categories on the left; a search box that also finds instruments,
 * moods and genres (in Spanish or English); filters (mood, instrument, tempo, length, instrumental); listen before
 * adding; a star for "Tuyos". ~1,800 free tracks (lib/music.ts) + the Internet Archive searched live.
 */
type Section = 'mine' | 'trending' | string;
let last: { section: Section; filter: MusicFilter } = { section: 'trending', filter: { q: '', moods: [], instruments: [] } };
const PAGE = 60;
// a colour per category for the little covers
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

function Cover({ track }: { track: Track }) {
  const h = hue(track.c[0] ?? track.s + track.a);
  return (
    <span className="mus-cover" style={{ background: `linear-gradient(135deg, hsl(${h} 70% 55%), hsl(${(h + 50) % 360} 70% 35%))` }}>
      <Music2 size={16} />
    </span>
  );
}

export default function MusicLibrary({ audioRef, playingId, setPlayingId }: { audioRef: React.MutableRefObject<HTMLAudioElement | null>; playingId: string | null; setPlayingId: (id: string | null) => void }) {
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
  const [shown, setShown] = useState(PAGE);
  const favs = useMusicFavs((s) => s.list);
  const [busy, setBusy] = useState<Record<string, number>>({});
  const [ia, setIa] = useState<{ q: string; page: number; tracks: Track[]; more: boolean; loading: boolean; error?: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const q = filter.q.trim();
  const activeFilters = filter.moods.length + filter.instruments.length + (filter.tempo ? 1 : 0) + (filter.length ? 1 : 0) + (filter.instrumental ? 1 : 0);
  const cats = useMemo(() => MUSIC_CATS.filter(([c]) => all?.some((x) => x.c.includes(c))), [all]);
  const list = useMemo((): Track[] => {
    if (!all) return [];
    const f = { ...filter, cat: q || section === 'mine' || section === 'trending' ? undefined : section };
    if (section === 'mine' && !q) return filterMusic(favs, f, t);
    if (section === 'trending' && !q && !activeFilters) return trending(all);
    return filterMusic(all, f, t);
  }, [all, filter, section, favs, q, activeFilters]);
  // a new search forgets the Internet Archive results of the previous one
  useEffect(() => setIa(null), [q]);

  const play = (item: AudioResult) => {
    audioRef.current ??= new Audio();
    const a = audioRef.current;
    if (playingId === item.id) {
      a.pause();
      return setPlayingId(null);
    }
    a.src = item.url;
    a.onended = () => setPlayingId(null);
    a.play().catch(() => setPlayingId(null));
    setPlayingId(item.id);
  };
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
      const r = await searchArchive(q, page);
      setIa((s) => ({ q, page, tracks: [...(page === 1 ? [] : (s?.tracks ?? [])), ...r.tracks], more: r.more, loading: false }));
    } catch (e) {
      setIa((s) => ({ q, page, tracks: s?.tracks ?? [], more: false, loading: false, error: e instanceof Error ? e.message : String(e) }));
    }
  };

  const row = (tr: Track) => {
    const item = asResult(tr);
    const p = busy[item.id];
    const fav = favs.some((x) => x.id === tr.id);
    const bits = [tr.a, formatTime(tr.d), tr.b ? `${tr.b} BPM` : '', tr.v ? t('Con voz') : ''].filter(Boolean);
    return (
      <div
        key={tr.id}
        className="lib-row mus-row"
        data-track={tr.id}
        draggable
        title="Arrástralo a la línea de tiempo"
        onDragStart={(e) => {
          e.dataTransfer.setData(LIBRARY_DRAG_TYPE, JSON.stringify({ kind: 'audio', item }));
          e.dataTransfer.effectAllowed = 'copy';
        }}
      >
        <button className={`mus-play ${playingId === item.id ? 'on' : ''}`} title="Escuchar" onClick={() => play(item)}>
          <Cover track={tr} />
          <span className="mus-play-icon">{playingId === item.id ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}</span>
        </button>
        <div className="lib-info">
          <div className="lib-title" translate="no">
            {tr.t}
          </div>
          <div className="lib-sub">
            <span className={`lic ${item.license}`} title={item.license === 'cc0' ? 'Dominio público: úsalo sin más' : 'Gratis, pero menciona al autor en la descripción (Leo lo apunta en los créditos)'}>
              {item.license === 'cc0' ? 'Libre' : 'Atribución'}
            </span>{' '}
            <span translate="no">{bits.join(' · ')}</span>
          </div>
        </div>
        <button className={`lib-btn mus-fav ${fav ? 'on' : ''}`} title={fav ? 'Quitar de Tuyos' : 'Guardar en Tuyos'} onClick={() => toggleMusicFav(tr)}>
          <Star size={14} />
        </button>
        <button className="lib-btn" title="Descargar a Multimedia" disabled={p !== undefined} onClick={() => void run(item, false)}>
          <Download size={14} />
        </button>
        <button className="lib-btn add" title="Añadir en el cursor de la línea de tiempo" disabled={p !== undefined} onClick={() => void run(item, true)}>
          {p !== undefined ? <Loader2 size={14} className="spin" /> : <Plus size={15} />}
        </button>
      </div>
    );
  };

  const sections: [Section, string][] = [['mine', 'Tuyos'], ['trending', 'Tendencias'], ...cats];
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
              {activeFilters > 0 && (
                <button className="btn small" onClick={() => setFilter({ q: filter.q, moods: [], instruments: [] })}>
                  Quitar filtros
                </button>
              )}
            </div>
          </div>
        )}
        <div className="mus-head">
          <b>{title}</b>
          {all && <span className="hint">{list.length.toLocaleString()}</span>}
        </div>
        {section === 'mine' && !q && (
          <>
            <button className="btn small block" onClick={() => file.current?.click()}>
              <Upload size={13} /> Importar tu música o audio
            </button>
            <input
              ref={file}
              type="file"
              accept="audio/*,video/*"
              multiple
              hidden
              onChange={async (e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                await importFiles(files);
                useEditor.getState().setStatus('Añadido a Multimedia');
              }}
            />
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
          <button className="btn small block" style={{ marginTop: 8 }} onClick={() => setShown(shown + PAGE)}>
            Ver más
          </button>
        )}
        {all && !list.length && (q || activeFilters > 0) && <p className="hint">{q ? 'Nada en la biblioteca con eso. Prueba a quitar algún filtro o busca en Internet Archive.' : 'Nada en la biblioteca con eso. Prueba a quitar algún filtro.'}</p>}
        {q && (
          <div className="mus-ia">
            {!ia && (
              <button className="btn small block" data-testid="music-ia" onClick={() => void searchIa(1)}>
                <Search size={13} /> {`Buscar «${q}» también en Internet Archive`}
              </button>
            )}
            {ia && (
              <>
                <div className="mus-head">
                  <b>Internet Archive</b>
                  <span className="hint">{ia.tracks.length}</span>
                </div>
                <div className="lib-list">{ia.tracks.map(row)}</div>
                {ia.loading && (
                  <p className="hint">
                    <Loader2 size={13} className="spin" /> Buscando en Internet Archive…
                  </p>
                )}
                {ia.error && <p style={{ color: 'var(--danger)' }}>{ia.error}</p>}
                {!ia.loading && !ia.tracks.length && !ia.error && <p className="hint">Tampoco hay nada ahí. Prueba en inglés.</p>}
                {!ia.loading && ia.more && (
                  <button className="btn small block" onClick={() => void searchIa(ia.page + 1)}>
                    Más de Internet Archive
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {all && (
          <p className="hint" style={{ fontSize: 10.5 }}>
            {`${all.length.toLocaleString()} temas gratis para vídeos monetizados: Kevin MacLeod (incompetech.com), Jason Shaw (audionautix.com), Josh Woodward e Internet Archive. Solo licencias CC0 y CC BY: menciona al autor en la descripción (copia los créditos abajo).`}
          </p>
        )}
      </div>
    </div>
  );
}
