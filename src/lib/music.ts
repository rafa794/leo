import { create } from 'zustand';
import type { AudioResult } from './library';

/**
 * Free music, like a store: ~1,800 tracks in a catalog (src/lib/musicCatalog.json, made by scripts/music.mjs) plus a
 * live search in the Internet Archive's netlabels and Jamendo backup. Only licences that allow monetized videos and
 * listing the music in an app: CC0 / public domain and CC BY (the credit is kept with the media). Never NC, ND or
 * BY-SA (putting music under a video counts as an adaptation: BY-SA would force the whole video's licence).
 * Each track is downloaded the first time it's used (lib/library.ts importAudio, through the download proxy).
 */

export interface Track {
  id: string;
  /** source: i Incompetech · a Audionautix · j Josh Woodward · x Internet Archive (live) */
  s: string;
  t: string;
  a: string;
  /** seconds */
  d: number;
  /** BPM (0 = unknown) */
  b: number;
  /** categories, moods, instruments (keys below) */
  c: string[];
  m: string[];
  n: string[];
  /** has vocals */
  v: 0 | 1;
  /** file path at the source */
  f: string;
  /** page at the source */
  p?: string;
  L: 'by' | 'cc0';
  /** CC BY version (ccMixter) */
  lv?: string;
  /** popularity (ccMixter) */
  r?: number;
  /** extra search words */
  k: string;
}

export const MUSIC_CATS: [string, string][] = [
  ['vlog', 'Vlog'],
  ['viajes', 'Viajes'],
  ['navidad', 'Navidad'],
  ['cumple', 'Cumpleaños y fiesta'],
  ['romantico', 'Romántico'],
  ['tristeza', 'Tristeza'],
  ['epico', 'Épico'],
  ['relajante', 'Relajante'],
  ['suspense', 'Suspense'],
  ['terror', 'Terror'],
  ['humor', 'Humor'],
  ['deportes', 'Deportes y entrenamiento'],
  ['hiphop', 'Hip hop y trap'],
  ['electronica', 'Electrónica'],
  ['rock', 'Rock'],
  ['pop', 'Pop'],
  ['latina', 'Latina'],
  ['reggae', 'Reggae y ska'],
  ['funk', 'Funk y soul'],
  ['jazz', 'Jazz y blues'],
  ['clasica', 'Clásica'],
  ['acustica', 'Acústica'],
  ['cinematica', 'Cinematográfica'],
  ['infantil', 'Infantil'],
  ['gaming', 'Videojuegos'],
];
export const MOODS: [string, string][] = [
  ['alegre', 'Alegre'],
  ['relajado', 'Relajado'],
  ['epico', 'Épico'],
  ['inspirador', 'Inspirador'],
  ['intenso', 'Intenso'],
  ['groove', 'Con groove'],
  ['romantico', 'Romántico'],
  ['divertido', 'Divertido'],
  ['misterioso', 'Misterioso'],
  ['tenso', 'Tenso'],
  ['oscuro', 'Oscuro'],
  ['triste', 'Triste'],
];
export const INSTRUMENTS: [string, string][] = [
  ['piano', 'Piano'],
  ['guitarra', 'Guitarra'],
  ['bateria', 'Batería'],
  ['bajo', 'Bajo'],
  ['sintetizador', 'Sintetizador'],
  ['cuerdas', 'Cuerdas'],
  ['metales', 'Metales'],
  ['saxofon', 'Saxofón'],
  ['flauta', 'Flauta'],
  ['ukelele', 'Ukelele'],
  ['campanas', 'Campanas y xilófono'],
  ['organo', 'Órgano'],
  ['acordeon', 'Acordeón'],
  ['arpa', 'Arpa'],
  ['banjo', 'Banjo y mandolina'],
  ['voz', 'Voz'],
];
export const TEMPOS: [string, string, number, number][] = [
  ['lento', 'Lento (< 90 BPM)', 1, 89],
  ['medio', 'Medio (90–120)', 90, 120],
  ['rapido', 'Rápido (> 120)', 121, 999],
];
export const LENGTHS: [string, string, number, number][] = [
  ['corta', 'Menos de 1 min', 0, 59],
  ['media', '1–3 min', 60, 180],
  ['larga', 'Más de 3 min', 181, 1e9],
];

let catalogP: Promise<Track[]> | null = null;
/** The catalog (a separate chunk, ~0.6 MB: loaded when the Música panel opens). */
export const loadMusic = () => (catalogP ??= import('./musicCatalog.json').then((m) => m.default as unknown as Track[]));

const SOURCE: Record<string, { name: string; base: string; page?: (t: Track) => string; credit: (t: Track) => string }> = {
  i: {
    name: 'incompetech.com',
    base: 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/',
    page: () => 'https://incompetech.com',
    credit: (t) => `"${t.t}" Kevin MacLeod (incompetech.com) — Licensed under Creative Commons: By Attribution 4.0 — https://creativecommons.org/licenses/by/4.0/`,
  },
  a: {
    name: 'audionautix.com',
    base: 'https://audionautix.com/Music/',
    page: () => 'https://audionautix.com',
    credit: (t) => `"${t.t}" — Music by Jason Shaw (audionautix.com) — CC BY 4.0`,
  },
  j: {
    name: 'joshwoodward.com',
    base: 'https://www.joshwoodward.com/mp3/',
    page: (t) => `https://www.joshwoodward.com/song/${t.p}`,
    credit: (t) => `"${t.t}" by Josh Woodward (joshwoodward.com) — CC BY 4.0`,
  },
  x: {
    name: 'Internet Archive',
    base: 'https://archive.org/download/',
    page: (t) => `https://archive.org/details/${t.p}`,
    credit: (t) => `"${t.t}" de ${t.a} (archive.org/details/${t.p}) — ${t.L === 'cc0' ? 'dominio público' : `CC BY ${t.lv ?? ''}`.trim()}`,
  },
};
export const sourceName = (t: Track) => SOURCE[t.s]?.name ?? '';

/** A catalog track as the library's downloadable result (credit included). */
export function asResult(t: Track): AudioResult {
  const src = SOURCE[t.s];
  return {
    id: t.id,
    title: t.t,
    creator: t.a,
    url: src.base + t.f.split('/').map(encodeURIComponent).join('/'),
    duration: t.d,
    license: t.L === 'cc0' ? 'cc0' : 'by',
    attribution: t.L === 'cc0' ? '' : src.credit(t),
    source: src.name,
    page: src.page?.(t) ?? '',
    filetype: /\.ogg$/i.test(t.f) ? 'ogg' : 'mp3',
  };
}

/* ---------- search & filters ---------- */

export interface MusicFilter {
  q: string;
  cat?: string;
  moods: string[];
  instruments: string[];
  tempo?: string;
  length?: string;
  instrumental?: boolean;
}

// more words people type for the same thing (Spanish genders / synonyms, English)
const SYN: Record<string, string> = {
  epico: 'epica epicas epicos epic', relajante: 'relajada relajado tranquila tranquilo chill calm relax', relajado: 'relajada tranquila tranquilo chill calm',
  alegre: 'feliz alegria happy contento contenta animada animado', triste: 'tristeza sad melancolica melancolico', tristeza: 'triste sad',
  oscuro: 'oscura dark sombrio sombria', misterioso: 'misteriosa mystery', intenso: 'intensa energia energetica energetico', divertido: 'divertida graciosa gracioso funny comedia',
  romantico: 'romantica amor love', inspirador: 'inspiradora motivacion motivadora motivador inspiring', tenso: 'tensa tension',
  terror: 'miedo horror halloween', humor: 'comedia graciosa funny', navidad: 'navideña navideño christmas villancico', cumple: 'cumpleanos fiesta party birthday',
  hiphop: 'hip hop rap trap beat beats', electronica: 'electronic edm electro', latina: 'latino latin reggaeton', clasica: 'clasico classical',
  acustica: 'acustico acoustic', cinematica: 'cine pelicula cinematic trailer', infantil: 'niños ninos kids', gaming: 'juego juegos game 8bit chiptune',
  deportes: 'deporte gym entrenamiento workout futbol', viajes: 'viaje travel verano', vlog: 'vlog youtube', bateria: 'drums tambor',
  guitarra: 'guitar', cuerdas: 'violin violines strings orquesta', voz: 'cantada vocal vocals', sintetizador: 'synth sinte',
};
const label = (list: [string, string, ...unknown[]][], key: string) => list.find((x) => x[0] === key)?.[1] ?? '';
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const hay = new WeakMap<Track, string>();
/** everything a track can be found by: title, artist, tags and the Spanish names of its categories / moods / instruments */
function haystack(t: Track, tr: (s: string) => string) {
  let h = hay.get(t);
  if (!h) {
    const names = [...t.c.map((c) => label(MUSIC_CATS, c)), ...t.m.map((m) => label(MOODS, m)), ...t.n.map((n) => label(INSTRUMENTS, n))];
    const syn = [...t.c, ...t.m, ...t.n].map((k) => SYN[k] ?? '').join(' ');
    const lofi = /lo[ -]?fi/i.test(t.k) ? 'lofi' : '';
    h = fold(`${t.t} ${t.a} ${t.k} ${t.c.join(' ')} ${t.m.join(' ')} ${t.n.join(' ')} ${names.join(' ')} ${names.map(tr).join(' ')} ${syn} ${lofi} ${t.v ? '' : 'instrumental'} ${t.b ? `${t.b}bpm ${t.b} bpm` : ''}`);
    hay.set(t, h);
  }
  return h;
}

export function filterMusic(all: Track[], f: MusicFilter, tr: (s: string) => string = (s) => s): Track[] {
  const words = fold(f.q).split(/\s+/).filter(Boolean);
  const tempo = TEMPOS.find((x) => x[0] === f.tempo);
  const len = LENGTHS.find((x) => x[0] === f.length);
  const out = all.filter(
    (t) =>
      (!f.cat || t.c.includes(f.cat)) &&
      f.moods.every((m) => t.m.includes(m)) &&
      f.instruments.every((n) => t.n.includes(n)) &&
      (!tempo || (t.b >= tempo[2] && t.b <= tempo[3])) &&
      (!len || (t.d >= len[2] && t.d <= len[3])) &&
      (!f.instrumental || !t.v) &&
      (!words.length || words.every((w) => haystack(t, tr).includes(w))),
  );
  return out;
}

/** "Tendencias": a mix of the most played and the best-described tracks of every source. */
export function trending(all: Track[]): Track[] {
  const by = (s: string) => all.filter((t) => t.s === s);
  const lists = [by('j').slice(0, 30), by('i').filter((t) => t.c.some((c) => ['vlog', 'epico', 'relajante', 'hiphop', 'electronica'].includes(c))).slice(0, 45), by('a').slice(0, 30)];
  const out: Track[] = [];
  for (let i = 0; out.length < 100 && lists.some((l) => i < l.length); i++) for (const l of lists) if (l[i]) out.push(l[i]);
  return out;
}

/* ---------- Internet Archive (live) ---------- */

const IA_LICENSES = [
  'http://creativecommons.org/licenses/by/3.0/',
  'http://creativecommons.org/licenses/by/4.0/',
  'https://creativecommons.org/licenses/by/4.0/',
  'http://creativecommons.org/licenses/by/2.5/',
  'http://creativecommons.org/licenses/by/2.0/',
  'http://creativecommons.org/publicdomain/zero/1.0/',
  'https://creativecommons.org/publicdomain/zero/1.0/',
  'http://creativecommons.org/publicdomain/mark/1.0/',
];
// uploads that are obviously not the uploader's to give away
const BLOCK = /naruto|pokemon|disney|playlist|full album rip|soundtrack rip|ost rip|nightcore|\bcover\b|remix of .* by/i;

interface IaDoc {
  identifier: string;
  title?: string;
  creator?: string | string[];
  subject?: string | string[];
  licenseurl?: string;
}
const iaCache = new Map<string, { tracks: Track[]; more: boolean }>();

/** Searches CC0 / CC BY music in the Internet Archive (netlabels + Jamendo backup): a few tracks of each album. */
export async function searchArchive(q: string, page = 1): Promise<{ tracks: Track[]; more: boolean }> {
  const key = `${q}|${page}`;
  const hit = iaCache.get(key);
  if (hit) return hit;
  const query = `(${q}) AND (collection:netlabels OR collection:jamendo-albums) AND mediatype:audio AND licenseurl:(${IA_LICENSES.map((l) => `"${l}"`).join(' OR ')})`;
  const params = new URLSearchParams({ q: query, rows: '12', page: String(page), output: 'json' });
  for (const f of ['identifier', 'title', 'creator', 'subject', 'licenseurl']) params.append('fl[]', f);
  const r = await fetch(`https://archive.org/advancedsearch.php?${params}`);
  if (!r.ok) throw new Error('No se pudo buscar en Internet Archive');
  const data = await r.json();
  const docs: IaDoc[] = data.response?.docs ?? [];
  const found: number = data.response?.numFound ?? 0;
  const lists = await Promise.all(
    docs
      .filter((d) => !BLOCK.test(`${d.title ?? ''}`))
      .map(async (d) => {
        try {
          const meta = await (await fetch(`https://archive.org/metadata/${encodeURIComponent(d.identifier)}`)).json();
          const creator = [d.creator].flat()[0] ?? meta.metadata?.creator ?? '';
          const subject = [d.subject].flat().join(' ');
          const lic = d.licenseurl ?? '';
          const files: { name: string; format?: string; title?: string; length?: string; genre?: string; source?: string }[] = meta.files ?? [];
          return files
            .filter((f) => /mp3/i.test(f.format ?? '') && f.source !== 'derivative' && !BLOCK.test(f.title ?? f.name))
            .slice(0, 4)
            .map(
              (f): Track => ({
                id: `x:${d.identifier}/${f.name}`,
                s: 'x',
                t: (f.title ?? f.name.replace(/\.mp3$/i, '').replace(/^\d+[-_. ]+/, '')).trim(),
                a: String(creator),
                d: Number(f.length) || (f.length?.includes(':') ? f.length.split(':').reduce((a, b) => a * 60 + Number(b), 0) : 0),
                b: 0,
                c: [],
                m: [],
                n: [],
                v: 0,
                f: `${d.identifier}/${f.name}`,
                p: d.identifier,
                L: /publicdomain/.test(lic) ? 'cc0' : 'by',
                lv: lic.match(/by\/([\d.]+)/)?.[1],
                k: `${subject} ${f.genre ?? ''}`.toLowerCase(),
              }),
            );
        } catch {
          return [];
        }
      }),
  );
  const out = { tracks: lists.flat(), more: page * 12 < found };
  iaCache.set(key, out);
  return out;
}

/* ---------- "Tuyos": favourites ---------- */

const FAVS = 'orion.music.favs';
export const useMusicFavs = create<{ list: Track[] }>(() => {
  try {
    return { list: JSON.parse(localStorage.getItem(FAVS) ?? '[]') };
  } catch {
    return { list: [] };
  }
});
export function toggleMusicFav(t: Track) {
  const cur = useMusicFavs.getState().list;
  const list = cur.some((x) => x.id === t.id) ? cur.filter((x) => x.id !== t.id) : [t, ...cur];
  useMusicFavs.setState({ list });
  try {
    localStorage.setItem(FAVS, JSON.stringify(list));
  } catch {
    /* this session only */
  }
}
