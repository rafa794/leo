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
  /** source: i Incompetech · a Audionautix · j Josh Woodward · e Jamendo · w Wikimedia Commons · o OpenGameArt ·
   *  x Internet Archive (selected artists + Musopen in the catalog, the rest live) */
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
  /** lead instruments heard in the audio (scripts/music-analyze.mjs), loudest first */
  ld?: string[];
  /** a solo: one instrument carries the piece (analysed) */
  so?: 0 | 1;
  /** listened to by the analyser */
  ai?: 1;
  /** the source's own credit line (Openverse gives it ready) */
  cr?: string;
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
  e: {
    name: 'jamendo.com',
    base: 'https://prod-1.storage.jamendo.com/?format=mp32&trackid=',
    page: (t) => `https://www.jamendo.com/track/${t.p}`,
    credit: (t) => `"${t.t}" de ${t.a} (jamendo.com/track/${t.p}) — ${t.L === 'cc0' ? 'dominio público' : `CC BY ${t.lv ?? ''}`.trim()}`,
  },
  w: {
    name: 'Wikimedia Commons',
    base: 'https://upload.wikimedia.org/wikipedia/commons/',
    page: (t) => `https://commons.wikimedia.org/wiki/${t.p}`,
    credit: (t) => `"${t.t}" (commons.wikimedia.org/wiki/${t.p}) — ${t.L === 'cc0' ? 'dominio público' : `CC BY ${t.lv ?? ''}`.trim()}`,
  },
  o: {
    name: 'OpenGameArt.org',
    base: 'https://opengameart.org/sites/default/files/',
    page: (t) => `https://opengameart.org/content/${t.p}`,
    credit: (t) => `"${t.t}" de ${t.a} (opengameart.org/content/${t.p}) — ${t.L === 'cc0' ? 'CC0' : `CC BY ${t.lv ?? ''}`.trim()}`,
  },
  x: {
    name: 'Internet Archive',
    base: 'https://archive.org/download/',
    page: (t) => `https://archive.org/details/${t.p}`,
    credit: (t) => `"${t.t}" de ${t.a} (archive.org/details/${t.p}) — ${t.L === 'cc0' ? 'dominio público' : `CC BY ${t.lv ?? ''}`.trim()}`,
  },
  v: {
    name: 'Openverse',
    base: '',
    page: (t) => t.p ?? '',
    credit: (t) => t.cr || `"${t.t}" de ${t.a} — CC BY`,
  },
};

/** Openverse tracks (id `v:<uuid>`) have a real cover and a ready-made waveform on its API. */
export const OPENVERSE_API = 'https://api.openverse.org/v1/audio/';
export const openverseId = (id: string) => (id.startsWith('v:') ? id.slice(2) : '');

/** A catalog track as the library's downloadable result (credit included). */
export function asResult(t: Track): AudioResult {
  const src = SOURCE[t.s];
  return {
    id: t.id,
    title: t.t,
    creator: t.a,
    url: t.s === 'e' || t.s === 'v' ? src.base + t.f : src.base + t.f.split('/').map(encodeURIComponent).join('/'),
    duration: t.d,
    license: t.L === 'cc0' ? 'cc0' : 'by',
    attribution: t.L === 'cc0' ? '' : src.credit(t),
    source: src.name,
    page: src.page?.(t) ?? '',
    filetype: /\.(ogg|oga|opus)$/i.test(t.f) ? 'ogg' : 'mp3',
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
  /** the chosen / searched instrument must carry the piece (heard by the analyser), not just appear somewhere */
  lead?: boolean;
}

const label = (list: [string, string, ...unknown[]][], key: string) => list.find((x) => x[0] === key)?.[1] ?? '';
export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** singular-ish stem, Spanish and English plurals: trumpets → trumpet, canciones → cancion, guitarras → guitarra */
const stem = (w: string) => (w.length > 4 && /(ones|ores)$/.test(w) ? w.slice(0, -2) : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);

/**
 * Words people type → what they mean. Each key is a "concept": an instrument / mood / category key of the lists
 * above, or `solo`. Spanish, English (and a few French / Portuguese) forms, singular — plurals are stemmed.
 */
const CONCEPT_WORDS: Record<string, string> = {
  // instruments
  piano: 'piano pianista teclado keys rhodes', guitarra: 'guitarra guitar guitarrista guitare violao', bateria: 'bateria drum drummer percusion percussion tambor',
  bajo: 'bajo bass contrabajo', sintetizador: 'sintetizador synth synthesizer sinte', cuerdas: 'cuerda string violin violine viola cello chelo violonchelo orquesta orchestra orchestral',
  metales: 'brass trompeta trumpet trombon trombone tuba trompa horn corneta fanfarria fanfare', saxofon: 'saxofon saxo sax saxophone',
  flauta: 'flauta flute flautin silbido whistle', ukelele: 'ukelele ukulele uke', campanas: 'campana bell xilofono xylophone glockenspiel marimba celesta carillon',
  organo: 'organo organ', acordeon: 'acordeon accordion', arpa: 'arpa harp', banjo: 'banjo mandolina mandolin', voz: 'voz vocal vocals cantada cantante singer singing coro choir',
  solo: 'solo sola unico',
  // moods
  alegre: 'alegre feliz alegria happy contento contenta animado animada cheerful upbeat', relajado: 'relajado relajada relajante tranquilo tranquila chill calm calma relax suave',
  epico: 'epico epica epic heroico heroica', inspirador: 'inspirador inspiradora inspiring motivacion motivador motivadora uplifting', intenso: 'intenso intensa energia energetico energetica energy powerful',
  groove: 'groove groovy funky', romantico: 'romantico romantica amor love', divertido: 'divertido divertida gracioso graciosa funny comedia',
  misterioso: 'misterioso misteriosa mystery mysterious', tenso: 'tenso tensa tension suspense', oscuro: 'oscuro oscura dark sombrio', triste: 'triste tristeza sad melancolico melancolica',
  // categories
  navidad: 'navidad navideno navidena christmas villancico xmas', cumple: 'cumpleanos cumple fiesta party birthday', terror: 'terror miedo horror halloween',
  hiphop: 'hiphop hip hop rap trap', electronica: 'electronica electronico electronic edm electro house techno', latina: 'latina latino latin reggaeton salsa cumbia',
  clasica: 'clasica clasico classical', acustica: 'acustica acustico acoustic', cinematica: 'cine pelicula cinematic trailer', infantil: 'infantil nino kids children',
  gaming: 'juego videojuego game gaming chiptune 8bit', deportes: 'deporte gym entrenamiento workout futbol sport', viajes: 'viaje travel verano summer', vlog: 'vlog youtube',
  jazz: 'jazz blues swing', rock: 'rock', pop: 'pop', reggae: 'reggae ska', funk: 'funk soul',
};
const CONCEPT = new Map<string, string>();
for (const [k, words] of Object.entries(CONCEPT_WORDS)) for (const w of words.split(' ')) CONCEPT.set(stem(w), k);
const INSTRUMENT_KEYS = new Set(INSTRUMENTS.map((x) => x[0]));
const MOOD_KEYS = new Set(MOODS.map((x) => x[0]));
const CAT_KEYS = new Set(MUSIC_CATS.map((x) => x[0]));

interface Index {
  title: Set<string>;
  artist: Set<string>;
  tags: Set<string>;
  /** source instrument words in order (Kevin MacLeod lists the main ones first) */
  insWords: string[];
  /** instrument keys in the order the source names them (the first ones are usually the main ones) */
  order: string[];
  all: string;
}
const idx = new WeakMap<Track, Index>();
const words = (s: string) => fold(s).split(/[^a-z0-9ñ]+/).filter(Boolean).map(stem);
function indexOf(t: Track, tr: (s: string) => string): Index {
  let x = idx.get(t);
  if (!x) {
    const names = [...t.c.map((c) => label(MUSIC_CATS, c)), ...t.m.map((m) => label(MOODS, m)), ...t.n.map((n) => label(INSTRUMENTS, n))];
    const lofi = /lo[ -]?fi/i.test(t.k) ? 'lofi' : '';
    x = {
      title: new Set(words(t.t)),
      artist: new Set(words(t.a)),
      tags: new Set(words(`${t.k} ${names.join(' ')} ${names.map(tr).join(' ')} ${lofi} ${t.v ? '' : 'instrumental'}`)),
      insWords: words(t.k),
      order: [],
      all: fold(`${t.t} ${t.a} ${t.k}`),
    };
    for (const w of x.insWords) {
      const c = CONCEPT.get(w);
      if (c && INSTRUMENT_KEYS.has(c) && !x.order.includes(c)) x.order.push(c);
    }
    for (const n of t.n) if (!x.order.includes(n)) x.order.push(n);
    idx.set(t, x);
  }
  return x;
}

/** How well a track answers the typed words; -1 = one of the words isn't there at all (every word must match). */
function scoreTrack(t: Track, q: string, tr: (s: string) => string = (s) => s, lead = false): number {
  const qs = words(q);
  if (!qs.length) return 0;
  const x = indexOf(t, tr);
  const wantsSolo = qs.some((w) => CONCEPT.get(w) === 'solo');
  // a solo: heard by the analyser, or (not analysed yet) a track whose source lists a single instrument
  const solo = t.ai ? !!t.so : t.n.filter((n) => n !== 'voz').length === 1;
  let score = 0;
  for (const w of qs) {
    const concept = CONCEPT.get(w);
    if (concept === 'solo') continue;
    let s = 0;
    // the word itself and its English form (trompeta → trumpet: most titles are in English)
    const forms = [w, ...(TO_EN[w] ? words(TO_EN[w]) : [])];
    if (forms.some((f) => x.title.has(f))) s += 30;
    else if ([...x.title].some((tw) => forms.some((f) => tw.startsWith(f) && f.length >= 3))) s += 10;
    if (x.artist.has(w)) s += 8;
    if (concept && INSTRUMENT_KEYS.has(concept)) {
      const leadK = t.ld?.indexOf(concept) ?? -1;
      const rank = x.order.indexOf(concept);
      // not analysed yet: the first two instruments the source names count as the lead
      const leads = t.ai ? leadK >= 0 : rank >= 0 && rank < 2;
      if (leadK === 0) s += 14;
      else if (leadK > 0) s += 9;
      // the exact word in the source's instrument list (trumpet ≠ any brass), trompeta → trumpet
      if (forms.some((e) => x.insWords.includes(e))) s += 6;
      if (rank >= 0) s += Math.max(1, 5 - rank);
      if (lead && !leads) return -1;
      if (wantsSolo && solo && (leadK === 0 || (!t.ai && rank === 0))) s += 10;
    } else if (concept && (MOOD_KEYS.has(concept) || CAT_KEYS.has(concept))) {
      if (t.m.includes(concept)) s += 6;
      if (t.c.includes(concept)) s += 6;
    }
    if (!s && x.tags.has(w)) s += 3;
    if (!s && w.length >= 3 && x.all.includes(w)) s += 1;
    if (!s) return -1;
    score += s;
  }
  if (wantsSolo) {
    if (solo) score += 8;
    else if (!qs.some((w) => x.title.has(w))) return -1;
  }
  return score;
}

export function filterMusic(all: Track[], f: MusicFilter, tr: (s: string) => string = (s) => s): Track[] {
  const tempo = TEMPOS.find((x) => x[0] === f.tempo);
  const len = LENGTHS.find((x) => x[0] === f.length);
  const leadOk = (t: Track, k: string) => (t.ai ? !!t.ld?.includes(k) : indexOf(t, tr).order.indexOf(k) in { 0: 1, 1: 1 });
  const base = all.filter(
    (t) =>
      (!f.cat || t.c.includes(f.cat)) &&
      f.moods.every((m) => t.m.includes(m)) &&
      f.instruments.every((n) => (f.lead ? leadOk(t, n) : t.n.includes(n))) &&
      (!tempo || (t.b >= tempo[2] && t.b <= tempo[3])) &&
      (!len || (t.d >= len[2] && t.d <= len[3])) &&
      (!f.instrumental || !t.v),
  );
  const q = f.q.trim();
  if (!q) {
    // with an instrument filter, the ones where it leads come first
    if (!f.instruments.length) return [...base.filter((t) => !late(t)), ...base.filter(late)];
    const rank = (t: Track) => f.instruments.reduce((s, n) => s + (t.ld?.[0] === n ? 3 : t.ld?.includes(n) ? 2 : indexOf(t, tr).order[0] === n ? 1 : 0) + (t.so ? 1 : 0), 0);
    return base.map((t, i) => [t, rank(t), i] as const).sort((a, b) => b[1] - a[1] || late(a[0]) - late(b[0]) || a[2] - b[2]).map((x) => x[0]);
  }
  return base
    .map((t, i) => [t, scoreTrack(t, q, tr, f.lead), i] as const)
    .filter((x) => x[1] >= 0)
    .sort((a, b) => b[1] - a[1] || late(a[0]) - late(b[0]) || a[2] - b[2])
    .map((x) => x[0]);
}

/** incompetech's server takes ~5 s to start a song: on equal match its tracks go after the others */
const late = (t: Track) => (t.s === 'i' ? 1 : 0);

/* ---------- search by phrase (AI): the typed words and every track in the same CLAP space ---------- */

// the text half of the model only understands English: Spanish (and a few French / Portuguese) words are put in English
const TO_EN: Record<string, string> = {
  triste: 'sad', alegre: 'happy', feliz: 'happy', lento: 'slow', lenta: 'slow', rapido: 'fast', rapida: 'fast', tranquilo: 'calm', tranquila: 'calm', relajante: 'relaxing',
  epico: 'epic', epica: 'epic', oscuro: 'dark', oscura: 'dark', suave: 'soft', fuerte: 'loud', romantico: 'romantic', romantica: 'romantic', misterioso: 'mysterious',
  misteriosa: 'mysterious', divertido: 'funny', divertida: 'funny', energia: 'energy', energetico: 'energetic', energetica: 'energetic', miedo: 'scary', terror: 'horror',
  piano: 'piano', guitarra: 'guitar', bateria: 'drums', bajo: 'bass', trompeta: 'trumpet', trompetas: 'trumpets', metales: 'brass', violin: 'violin', violines: 'violins',
  cuerdas: 'strings', orquesta: 'orchestra', flauta: 'flute', saxofon: 'saxophone', saxo: 'saxophone', arpa: 'harp', organo: 'organ', acordeon: 'accordion', campanas: 'bells',
  sintetizador: 'synthesizer', voz: 'voice', mujer: 'female', hombre: 'male', cantante: 'singer', canto: 'singing', coro: 'choir', sin: 'without', con: 'with', solo: 'solo',
  musica: 'music', cancion: 'song', fondo: 'background', navidad: 'christmas', fiesta: 'party', verano: 'summer', playa: 'beach', noche: 'night', lluvia: 'rain',
  boda: 'wedding', viaje: 'travel', deporte: 'sport', gimnasio: 'gym', infantil: 'kids', ninos: 'children', clasica: 'classical', electronica: 'electronic',
  acustica: 'acoustic', acustico: 'acoustic', latina: 'latin', y: 'and', de: '', la: '', el: '', los: '', las: '', un: 'a', una: 'a', para: 'for', muy: 'very',
  tension: 'tension', suspense: 'suspense', aventura: 'adventure', heroico: 'heroic', inspirador: 'inspiring', motivador: 'motivational', nostalgico: 'nostalgic',
  sonador: 'dreamy', baile: 'dance', bailar: 'dance', tambores: 'drums', percusion: 'percussion', silbido: 'whistling', lofi: 'lofi',
};
export const toEnglish = (q: string) =>
  fold(q)
    .split(/\s+/)
    .map((w) => (w in TO_EN ? TO_EN[w] : w))
    .filter(Boolean)
    .join(' ');

let embedsP: Promise<{ ids: string[]; dim: number; data: Int8Array }> | null = null;
/** the analysed tracks' audio embeddings (src/lib/musicEmbeds.bin, ~0.5 KB per track), loaded on the first AI search */
const loadEmbeds = () =>
  (embedsP ??= import('./musicEmbeds.bin?url').then(async (m) => {
    const buf = await (await fetch(m.default)).arrayBuffer();
    const v = new DataView(buf);
    const n = v.getUint32(0, true);
    const dim = v.getUint16(4, true);
    const ids: string[] = [];
    const data = new Int8Array(n * dim);
    const dec = new TextDecoder();
    let o = 6;
    for (let i = 0; i < n; i++) {
      const len = v.getUint16(o, true);
      ids.push(dec.decode(new Uint8Array(buf, o + 2, len)));
      o += 2 + len;
      data.set(new Int8Array(buf, o, dim), i * dim);
      o += dim;
    }
    return { ids, dim, data };
  }));

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { ok: (v: Float32Array) => void; err: (e: Error) => void; progress?: (p: number) => void }>();
/** the typed words → a CLAP text embedding (model ~125 MB, downloaded once; runs in a worker) */
export function embedText(text: string, progress?: (p: number) => void): Promise<Float32Array> {
  if (!worker) {
    worker = new Worker(new URL('../ai/musicSearch.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, type } = e.data;
      const p = pending.get(id);
      if (!p) return;
      if (type === 'progress') p.progress?.(e.data.progress);
      else {
        pending.delete(id);
        if (type === 'done') p.ok(e.data.embed);
        else p.err(new Error(e.data.error));
      }
    };
  }
  const id = ++seq;
  return new Promise((ok, err) => {
    pending.set(id, { ok, err, progress });
    worker!.postMessage({ id, text: toEnglish(text) });
  });
}

/** Tracks ordered by how close they sound to the phrase (only analysed ones), with the usual filters applied. */
export async function searchByPhrase(all: Track[], f: MusicFilter, progress?: (p: number) => void): Promise<Track[]> {
  const { ids, dim, data } = await loadEmbeds();
  // nothing analysed yet (scripts/music-analyze.mjs): don't download the model for nothing
  if (!ids.length) throw new Error('La biblioteca todavía no se ha escuchado con IA: esta búsqueda aún no está disponible.');
  const q = await embedText(f.q, progress);
  const pos = new Map(ids.map((id, i) => [id, i]));
  const allowed = filterMusic(all, { ...f, q: '' });
  const scored: [Track, number][] = [];
  for (const t of allowed) {
    const i = pos.get(t.id);
    if (i === undefined) continue;
    let s = 0;
    let n = 0;
    for (let k = 0; k < dim; k++) {
      const a = data[i * dim + k];
      s += a * q[k];
      n += a * a;
    }
    scored.push([t, s / Math.sqrt(n || 1)]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  return scored.slice(0, 300).map((x) => x[0]);
}

/** "Tendencias": a mix of the most played and the best-described tracks of every source. */
export function trending(all: Track[]): Track[] {
  const by = (s: string) => all.filter((t) => t.s === s);
  const lists = [by('j').slice(0, 30), by('a').slice(0, 30)];
  const out: Track[] = [];
  for (let i = 0; out.length < 100 && lists.some((l) => i < l.length); i++) for (const l of lists) if (l[i]) out.push(l[i]);
  // incompetech last: its server is the slow one
  const slow = by('i').filter((t) => t.c.some((c) => ['vlog', 'epico', 'relajante', 'hiphop', 'electronica'].includes(c)));
  return [...out, ...slow].slice(0, 100);
}

/* ---------- Openverse (live): Jamendo, Wikimedia… with real covers ---------- */

/** Searches CC0 / CC BY music in Openverse (the same search the Audio panel uses) as library tracks. */
export async function searchOpenverse(q: string, page = 1): Promise<{ tracks: Track[]; more: boolean }> {
  const { searchAudio } = await import('./library');
  const r = await searchAudio(q, 'music', page);
  const tracks = r.results.map(
    (x): Track => ({
      id: `v:${x.id}`,
      s: 'v',
      t: x.title,
      a: x.creator,
      d: Math.round(x.duration),
      b: 0,
      c: [],
      m: [],
      n: [],
      v: 0,
      f: x.url,
      p: x.page,
      L: x.license,
      k: '',
      cr: x.attribution,
    }),
  );
  return { tracks, more: page < r.pages };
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
