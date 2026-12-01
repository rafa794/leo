// Builds the free music catalog (src/lib/musicCatalog.json): only licences that allow monetized videos and listing
// the music inside an app (CC0 / public domain and CC BY). Each track keeps its source page and licence for the
// credits. Files are downloaded by the user's app the first time a track is used (lib/music.ts).
//
//   i = Incompetech / Kevin MacLeod (CC BY 4.0)   https://incompetech.com
//   a = Audionautix / Jason Shaw (CC BY 4.0)      https://audionautix.com
//   j = Josh Woodward (CC BY 4.0)                 https://www.joshwoodward.com
//   e = Jamendo, CC BY / CC0 only (through Openverse, no key)   https://www.jamendo.com
//   w = Wikimedia Commons classical recordings (CC0 / PD / CC BY)   https://commons.wikimedia.org
//   x = selected free artists + Musopen in the Internet Archive (CC0 / CC BY)   https://archive.org
//   o = OpenGameArt music (CC0 / CC BY)   https://opengameart.org
// (Internet Archive's netlabels / Jamendo backup are also searched live by the app: far too many to list here.)
//
// Every track gets CapCut-like categories (c), moods (m), instruments (n), BPM (b), duration (d) and whether it has
// vocals (v), so the panel can browse and filter it.
//
//   node scripts/music.mjs          everything
//   node scripts/music.mjs a j      only those sources (the others are kept from the current catalog)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36' };
const get = async (url, as = 'json') => {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: UA }).catch(() => null);
    if (r?.ok) return as === 'json' ? r.json() : r.text();
    await new Promise((res) => setTimeout(res, 1500));
  }
  throw new Error(`no se pudo descargar ${url}`);
};
const lower = (s) => String(s ?? '').toLowerCase();
const secs = (s) => {
  const p = String(s ?? '').split(':').map(Number);
  return p.reduce((a, b) => a * 60 + (Number.isFinite(b) ? b : 0), 0);
};

/* ---------- vocabularies (Spanish keys; the panel translates them) ---------- */

// categories, like CapCut's list: words that put a track in them (searched in tags / genre / feel / title / description)
const CATS = {
  vlog: ['vlog', 'ukulele', 'upbeat', 'happy', 'bright', 'bouncy', 'cheerful', 'podcast', 'pop', 'whistl'],
  viajes: ['travel', 'world', 'adventure', 'journey', 'road', 'summer', 'tropical', 'island', 'beach'],
  navidad: ['christmas', 'xmas', 'holiday', 'jingle', 'sleigh', 'santa', 'noel', 'winter', 'snow', 'krampus', 'adeste'],
  cumple: ['birthday', 'party', 'celebrat', 'fiesta', 'festive'],
  romantico: ['romantic', 'love', 'tender', 'wedding', 'sensual', 'valentine'],
  tristeza: ['sad', 'somber', 'melanchol', 'sorrow', 'lonely', 'grief', 'emotional'],
  epico: ['epic', 'heroic', 'trailer', 'orchestral', 'battle', 'action', 'triumph', 'anthem'],
  relajante: ['chill', 'relax', 'calm', 'ambient', 'mellow', 'lofi', 'lo-fi', 'lo_fi', 'downtempo', 'peaceful', 'meditat', 'soft'],
  suspense: ['suspense', 'mysterious', 'tension', 'thriller', 'investigat', 'mystery', 'stealth', 'sneak'],
  terror: ['horror', 'eerie', 'creepy', 'scary', 'unnerving', 'haunt', 'halloween', 'spooky', 'scp-'],
  humor: ['humor', 'funny', 'comedy', 'quirky', 'silly', 'cartoon', 'polka', 'goofy', 'clown'],
  hiphop: ['hip_hop', 'hip hop', 'hiphop', 'rap', 'trap', 'boom_bap', 'beat'],
  electronica: ['electronic', 'electronica', 'edm', 'house', 'techno', 'trance', 'dubstep', 'drum_and_bass', 'dnb', 'synthwave', 'electro', 'idm', 'disco'],
  rock: ['rock', 'metal', 'punk', 'grunge', 'guitar_rock', 'indie'],
  jazz: ['jazz', 'swing', 'bossa', 'lounge', 'sax', 'blues'],
  clasica: ['classical', 'waltz', 'piano_solo', 'baroque', 'chamber', 'string_quartet', 'symphon', 'ragtime', 'joplin', 'satie'],
  latina: ['latin', 'reggaeton', 'salsa', 'cumbia', 'tango', 'flamenco', 'mambo', 'samba', 'bossa', 'mexic', 'cuba'],
  funk: ['funk', 'soul', 'groove', 'r_b', 'rnb', 'motown'],
  reggae: ['reggae', 'ska', 'dub', 'dancehall'],
  acustica: ['acoustic', 'folk', 'singer_songwriter', 'country', 'banjo'],
  deportes: ['sport', 'workout', 'energetic', 'driving', 'intense', 'aggressive', 'power', 'motivat', 'fitness', 'race'],
  infantil: ['kids', 'children', 'child', 'lullaby', 'toy', 'playful', 'music box', 'glockenspiel'],
  gaming: ['game', 'chiptune', '8bit', '8-bit', 'chip', 'arcade', 'retro', 'video game', 'pixel'],
  pop: ['pop', 'synthpop', 'indie_pop', 'dance_pop', 'electropop'],
  cinematica: ['cinematic', 'soundtrack', 'film', 'score', 'documentary', 'drama', 'storytelling'],
};
const INCOMPETECH_GENRE = { 2: 'vlog', 3: 'jazz', 4: 'clasica', 5: 'cinematica', 6: 'electronica', 7: 'electronica', 8: 'funk', 9: 'navidad', 10: 'terror', 11: 'jazz', 12: 'latina', 13: 'gaming', 15: 'humor', 16: 'vlog', 18: 'reggae', 19: 'rock', 20: 'clasica', 21: 'reggae', 22: 'cinematica', 23: 'cinematica', 24: 'clasica', 25: 'cinematica', 26: 'cinematica' };

const MOODS = {
  alegre: ['bright', 'bouncy', 'happy', 'cheerful', 'upbeat', 'fun', 'joy', 'sunny'],
  relajado: ['relaxed', 'calming', 'chill', 'mellow', 'calm', 'peaceful', 'ambient', 'soft', 'dreamy'],
  epico: ['epic', 'heroic', 'triumph', 'majestic'],
  oscuro: ['dark', 'eerie', 'unnerving', 'creepy', 'ominous', 'sinister'],
  misterioso: ['mysterious', 'mystical', 'mystery', 'magic'],
  triste: ['somber', 'sad', 'melanchol', 'emotional', 'lonely'],
  intenso: ['intense', 'driving', 'aggressive', 'action', 'energetic', 'powerful'],
  divertido: ['humorous', 'funny', 'quirky', 'silly', 'comedy'],
  inspirador: ['uplifting', 'inspir', 'hopeful', 'motivat'],
  tenso: ['suspenseful', 'suspense', 'tension', 'tense'],
  groove: ['grooving', 'groovy', 'funky', 'groove'],
  romantico: ['romantic', 'love', 'tender', 'sensual'],
};
const INSTRUMENTS = {
  piano: ['piano', 'keys', 'rhodes', 'electric piano'],
  guitarra: ['guitar', 'acoustic_guitar', 'electric_guitar', 'nylon'],
  bajo: ['bass'],
  bateria: ['drum', 'drums', 'percussion', 'beatbox', 'kit'],
  sintetizador: ['synth', 'synthesizer', 'pad', 'analog', 'chiptune', 'moog'],
  cuerdas: ['string', 'violin', 'viola', 'cello', 'orchestra'],
  metales: ['brass', 'trumpet', 'trombone', 'horn', 'tuba'],
  saxofon: ['sax', 'saxophone'],
  flauta: ['flute', 'recorder', 'pan flute', 'whistle'],
  ukelele: ['ukulele', 'uke'],
  voz: ['vocals', 'vocal', 'female_vocals', 'male_vocals', 'singing', 'choir', 'voice', 'rap'],
  organo: ['organ'],
  campanas: ['bells', 'glockenspiel', 'celesta', 'chimes', 'music box', 'xylophone', 'marimba', 'vibraphone'],
  acordeon: ['accordion'],
  arpa: ['harp'],
  banjo: ['banjo', 'mandolin'],
};
const match = (text, dict) => Object.entries(dict).filter(([, words]) => words.some((w) => text.includes(w))).map(([k]) => k);

const only = new Set(process.argv.slice(2));
const want = (src) => !only.size || only.has(src);
const catalogFile = join(root, 'src', 'lib', 'musicCatalog.json');
const out = only.size && existsSync(catalogFile) ? JSON.parse(readFileSync(catalogFile, 'utf8')).filter((t) => !only.has(t.s)) : [];
const tidy = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

/* ---------- Incompetech ---------- */
if (want('i')) {
  const pieces = await get('https://incompetech.com/music/royalty-free/pieces.json');
  for (const p of pieces) {
    if (!p.filename) continue;
    const text = ` ${lower(p.title)} ${lower(p.description)} ${lower(p.feel)} ${lower(p.instruments)} `;
    const cats = new Set(match(text, CATS));
    if (INCOMPETECH_GENRE[p.genre]) cats.add(INCOMPETECH_GENRE[p.genre]);
    const moods = match(lower(p.feel) + ' ' + lower(p.description), MOODS);
    const ins = match(lower(p.instruments), INSTRUMENTS);
    out.push({
      id: `i:${p.filename}`,
      s: 'i',
      t: p.title,
      a: 'Kevin MacLeod',
      d: secs(p.length),
      b: Number(p.bpm) || 0,
      c: [...cats],
      m: moods,
      n: ins,
      v: /vocal|choir|sing/i.test(p.instruments ?? '') ? 1 : 0,
      f: p.filename,
      L: 'by',
      k: `${lower(p.feel)} ${lower(p.instruments)} ${lower(p.description).slice(0, 160)}`.replace(/\s+/g, ' ').trim(),
    });
  }
}

/* ---------- Audionautix (Jason Shaw) ---------- */
if (want('a')) {
  const home = await get('https://audionautix.com/', 'text');
  const genres = [...new Set([...home.matchAll(/href="\/free-music\/([a-z0-9-]+)\/?"/g)].map((m) => m[1]))];
  const seen = new Set();
  for (const g of genres) {
    const html = await get(`https://audionautix.com/free-music/${g}`, 'text').catch(() => '');
    for (const block of html.split('<h3>').slice(1)) {
      const head = block.match(/^([^<]+?)\s*\((\d+:\d+)\)<\/h3>/);
      const file = block.match(/href="\/Music\/([^"]+\.mp3)"/);
      if (!head || !file || seen.has(file[1])) continue;
      seen.add(file[1]);
      const field = (name) => tidy(block.match(new RegExp(`<td>${name}:<\\/td>\\s*<td>([\\s\\S]*?)<\\/td>`))?.[1] ?? '');
      const genre = field('Genre');
      const tempo = lower(field('Tempo'));
      const mood = field('Mood');
      const text = ` ${lower(genre)} ${lower(mood)} ${lower(head[1])} `;
      out.push({
        id: `a:${file[1]}`,
        s: 'a',
        t: tidy(head[1]),
        a: 'Jason Shaw',
        d: secs(head[2]),
        b: tempo.includes('fast') ? 135 : tempo.includes('slow') ? 75 : tempo.includes('medium') ? 105 : 0,
        c: match(text, CATS),
        m: match(lower(mood), MOODS),
        n: match(text, INSTRUMENTS),
        v: 0,
        f: file[1],
        L: 'by',
        k: `${lower(genre)} ${lower(mood)} ${tempo}`.trim(),
      });
    }
  }
  console.log(`audionautix ${seen.size}`);
}

/* ---------- Josh Woodward ---------- */
if (want('j')) {
  const map = await get('https://www.joshwoodward.com/sitemap.xml', 'text');
  const pages = [...new Set([...map.matchAll(/<loc>(https:\/\/www\.joshwoodward\.com\/song\/[^<]+)<\/loc>/g)].map((m) => m[1]))];
  let n = 0;
  for (let i = 0; i < pages.length; i += 6) {
    const htmls = await Promise.all(pages.slice(i, i + 6).map((u) => get(u, 'text').catch(() => '')));
    htmls.forEach((html, k) => {
      const mp3 = html.match(/src="https:\/\/www\.joshwoodward\.com\/mp3\/([^"]+\.mp3)"/);
      if (!mp3) return;
      const js = html.replace(/\\"/g, '"');
      const name = html.match(/"@type":"MusicRecording","name":"([^"]+)"/)?.[1] ?? html.match(/<title>([^<|]+)/)?.[1] ?? pages[i + k].split('/').pop();
      const genre = js.match(/"genre":"([^"]+)"/)?.[1] ?? '';
      const bpm = Number(js.match(/"bpm":(\d+)/)?.[1] ?? 0);
      const seconds = Number(js.match(/"seconds":(\d+)/)?.[1] ?? 0);
      const lyrics = /"lyrics":"[^"]{20,}/.test(js);
      const text = ` ${lower(genre)} ${lower(name)} acoustic guitar `;
      out.push({
        id: `j:${mp3[1]}`,
        s: 'j',
        t: tidy(name).replace(/\s*[-|]\s*Josh Woodward.*$/i, ''),
        a: 'Josh Woodward',
        d: seconds,
        b: bpm,
        c: match(` ${lower(genre)} `, CATS),
        m: match(lower(genre), MOODS),
        n: match(text, INSTRUMENTS),
        v: lyrics ? 1 : 0,
        f: mp3[1],
        p: pages[i + k].split('/song/')[1],
        L: 'by',
        k: lower(genre),
      });
      n++;
    });
  }
  console.log(`josh woodward ${n}`);
}


/* ---------- shared helpers for the newer sources ---------- */
const safeDecode = (x) => {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// uploads that are obviously not the uploader's to give away (covers of famous songs, rips, remixes of others)
const NOT_THEIRS = /\bcover\b|\bcovers\b|karaoke|tribute|remix of|nightcore|\bost\b|soundtrack rip|full album|jingle bell rock|happy birthday to you|despacito|versi[oó]n de/i;
const describe = (text) => ({ c: match(text, CATS), m: match(text, MOODS), n: match(text, INSTRUMENTS) });
const OK_LICENSE = /publicdomain\/(zero|mark)|licenses\/by\/[\d.]+\/?$/;
const licOf = (url) => ({ L: /publicdomain/.test(url) ? 'cc0' : 'by', lv: url.match(/by\/([\d.]+)/)?.[1] });

/* ---------- Openverse (Jamendo CC BY + Wikimedia Commons) ---------- */
// anonymous Openverse: 20 results per page, 12 pages per query, 100 requests/min, 1000/day → many short queries
// every answer is kept in .cache/openverse/ (git-ignored): re-running the script doesn't spend the daily quota again
const ovDir = join(root, '.cache', 'openverse');
mkdirSync(ovDir, { recursive: true });
async function openverse(params, pages) {
  const outList = [];
  for (let page = 1; page <= pages; page++) {
    const q = new URLSearchParams({ ...params, page_size: '20', page: String(page) });
    const file = join(ovDir, `${q.toString().replace(/[^a-z0-9]+/gi, '_')}.json`);
    let j = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    if (!j) {
      j = await get(`https://api.openverse.org/v1/audio/?${q}`).catch(() => null);
      if (j?.results) writeFileSync(file, JSON.stringify(j));
      await sleep(700);
    }
    if (!j?.results?.length) break;
    outList.push(...j.results);
    if (page >= (j.page_count ?? 0)) break;
  }
  return outList;
}

/* e = Jamendo (CC BY / CC0 only), through Openverse — no key, no account */
if (want('e')) {
  const QUERIES = ['love', 'happy', 'sad', 'summer', 'night', 'dream', 'dance', 'party', 'chill', 'relax', 'ambient', 'piano', 'guitar',
    'acoustic', 'rock', 'pop', 'electronic', 'hip hop', 'rap', 'jazz', 'blues', 'funk', 'soul', 'reggae', 'latin', 'folk', 'country',
    'classical', 'orchestral', 'epic', 'cinematic', 'trailer', 'corporate', 'motivational', 'inspiring', 'upbeat', 'energy', 'workout',
    'lofi', 'christmas', 'kids', 'game', 'world', 'trumpet', 'saxophone', 'violin', 'drums', 'synth', 'female vocal', 'male vocal'];
  const seen = new Set();
  for (const q of QUERIES) {
    const res = await openverse({ q, license: 'cc0,by', category: 'music', source: 'jamendo' }, 12);
    for (const r of res) {
      const trackid = r.url?.match(/trackid=(\d+)/)?.[1];
      if (!trackid || seen.has(trackid) || r.mature) continue;
      const d = Math.round((r.duration ?? 0) / 1000);
      const tags = (r.tags ?? []).map((t) => lower(t.name)).filter((t) => !t.startsWith('speed_'));
      const text = ` ${lower(r.title)} ${tags.join(' ')} ${lower(r.audio_set?.title)} ${(r.genres ?? []).join(' ')} `;
      if (d < 30 || d > 600 || NOT_THEIRS.test(text)) continue;
      seen.add(trackid);
      out.push({
        id: `e:${trackid}`, s: 'e', t: tidy(r.title ?? ''), a: tidy(r.creator ?? ''), d, b: 0, ...describe(text),
        v: tags.includes('vocal') || tags.includes('male') || tags.includes('female') ? 1 : 0,
        f: trackid, p: trackid, L: r.license === 'cc0' ? 'cc0' : 'by', lv: r.license_version, k: tags.join(' '),
      });
    }
    console.log(`jamendo «${q}» → ${seen.size}`);
  }
}

/* w = Wikimedia Commons: public-domain classical recordings (Musopen and others), CC0 / PD / CC BY */
if (want('w')) {
  const COMPOSERS = ['Mozart', 'Beethoven', 'Bach', 'Chopin', 'Vivaldi', 'Tchaikovsky', 'Debussy', 'Satie', 'Schubert', 'Brahms', 'Handel',
    'Haydn', 'Liszt', 'Grieg', 'Dvorak', 'Mendelssohn', 'Schumann', 'Rachmaninoff', 'Joplin', 'Strauss', 'Rossini', 'Verdi', 'Mussorgsky', 'Bizet', 'Pachelbel'];
  const seen = new Set();
  for (const q of COMPOSERS) {
    const res = await openverse({ q, license: 'cc0,pdm,by', source: 'wikimedia_audio' }, 4);
    for (const r of res) {
      const path = r.url?.match(/upload\.wikimedia\.org\/wikipedia\/commons\/(.+)$/)?.[1];
      const d = Math.round((r.duration ?? 0) / 1000);
      if (!path || seen.has(path) || d < 60 || d > 900 || !/\.(ogg|oga|mp3|opus)$/i.test(path)) continue;
      if (/speech|spoken|reading|pronunciation|lecture/i.test(r.title ?? '')) continue;
      seen.add(path);
      const text = ` ${lower(r.title)} classical ${q.toLowerCase()} `;
      const d2 = describe(text);
      if (!d2.c.includes('clasica')) d2.c.push('clasica');
      if (/piano|nocturne|sonata|prelude|etude|waltz|clavier|mazurka|rag/i.test(r.title ?? '') && !d2.n.includes('piano')) d2.n.push('piano');
      if (/symphony|concerto|quartet|overture|suite/i.test(r.title ?? '') && !d2.n.includes('cuerdas')) d2.n.push('cuerdas');
      out.push({
        id: `w:${path}`, s: 'w', t: tidy(safeDecode(r.title ?? '').replace(/\.(ogg|oga|mp3|opus)$/i, '')), a: q, d, b: 0, ...d2, v: 0,
        f: path, p: (r.foreign_landing_url ?? '').split('/wiki/')[1] ?? '', L: r.license === 'by' ? 'by' : 'cc0', lv: r.license_version,
        k: `classical ${q.toLowerCase()} ${tidy(r.creator ?? '')}`.toLowerCase(),
      });
    }
    console.log(`wikimedia «${q}» → ${seen.size}`);
  }
}

/* x = selected free artists + Musopen in the Internet Archive (only items whose licence is CC0 / PD / CC BY) */
if (want('x')) {
  const ARTISTS = ['Komiku', 'Monplaisir', 'HoliznaCC0', 'Loyalty Freak Music', 'Lee Rosevere', 'Chris Zabriskie', 'Rolemusic', 'Broke For Free',
    'Steve Combs', 'Brylie Christopher Oxley', 'Scott Holmes', 'Tours', 'Kai Engel', 'BoxCat Games', 'Visager'];
  const queries = [...ARTISTS.map((a) => `creator:("${a}")`), 'collection:musopen'];
  let n = 0;
  for (const query of queries) {
    const params = new URLSearchParams({ q: `${query} AND mediatype:audio`, rows: '200', output: 'json' });
    for (const f of ['identifier', 'title', 'creator', 'subject', 'licenseurl']) params.append('fl[]', f);
    const docs = (await get(`https://archive.org/advancedsearch.php?${params}`)).response?.docs ?? [];
    for (const doc of docs) {
      const lic = doc.licenseurl ?? '';
      if (!OK_LICENSE.test(lic) || NOT_THEIRS.test(doc.title ?? '')) continue;
      const meta = await get(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`).catch(() => null);
      if (!meta?.files) continue;
      const files = meta.files;
      const originals = files.filter((f) => /^mp3$|vbr mp3/i.test(f.format ?? ''));
      // prefer the uploader's own mp3s; otherwise the archive's mp3 copies of their flac / wav
      const own = originals.filter((f) => f.source === 'original');
      const pick = (own.length ? own : originals).slice(0, 20);
      const creator = String([doc.creator].flat()[0] ?? meta.metadata?.creator ?? '');
      const subject = [doc.subject].flat().join(' ');
      const musopen = query === 'collection:musopen';
      for (const f of pick) {
        const d = Number(f.length) || secs(f.length);
        if (d && (d < 30 || d > 900)) continue;
        const title = (f.title ?? f.name.replace(/\.mp3$/i, '').replace(/^\d+[-_. ]+/, '')).trim();
        const text = ` ${lower(title)} ${lower(subject)} ${lower(f.genre)} ${lower(doc.title)} ${musopen ? 'classical' : ''} `;
        out.push({
          id: `x:${doc.identifier}/${f.name}`, s: 'x', t: tidy(title), a: musopen ? creator || 'Musopen' : creator, d, b: 0, ...describe(text), v: 0,
          f: `${doc.identifier}/${f.name}`, p: doc.identifier, ...licOf(lic), k: `${lower(subject)} ${lower(f.genre)}`.replace(/\s+/g, ' ').trim(),
        });
        n++;
      }
      await sleep(150);
    }
    console.log(`archive ${query} → ${n}`);
  }
}

/* o = OpenGameArt music (CC0 / CC BY 3.0 / 4.0), the most favourited first */
if (want('o')) {
  const LIC = { 'CC0': 'cc0', 'CC-BY 3.0': 'by', 'CC-BY 4.0': 'by' };
  const pages = new Set();
  for (let page = 0; page < 14; page++) {
    const html = await get(`https://opengameart.org/art-search-advanced?field_art_type_tid%5B%5D=12&field_art_licenses_tid%5B%5D=4&field_art_licenses_tid%5B%5D=2&field_art_licenses_tid%5B%5D=17981&sort_by=count&sort_order=DESC&items_per_page=48&page=${page}`, 'text').catch(() => '');
    for (const m of html.matchAll(/href="\/content\/([^"?#]+)"/g)) pages.add(m[1]);
    await sleep(400);
  }
  let n = 0;
  for (const slug of pages) {
    const html = await get(`https://opengameart.org/content/${slug}`, 'text').catch(() => '');
    await sleep(300);
    if (!html) continue;
    const lics = [...html.matchAll(/license-name'>([^<]+)</g)].map((m) => m[1].trim());
    const lic = lics.map((l) => LIC[l]).find(Boolean);
    if (!lic) continue;
    const ver = lics.find((l) => /^CC-BY [\d.]+$/.test(l))?.split(' ')[1];
    const title = tidy(html.match(/<h2[^>]*>([^<]+)<\/h2>/)?.[1] ?? html.match(/<title>([^|<]+)/)?.[1] ?? slug);
    const author = html.match(/\/users\/([^"/]+)"/)?.[1] ?? '';
    const tags = [...html.matchAll(/field_art_tags_tid=[^"]*">([^<]+)</g)].map((m) => lower(m[1]));
    const files = [...new Set([...html.matchAll(/href="https:\/\/opengameart\.org\/sites\/default\/files\/([^"]+\.(?:mp3|ogg))"/gi)].map((m) => m[1]))];
    const mp3 = files.filter((f) => /\.mp3$/i.test(f));
    const pick = (mp3.length ? mp3 : files).slice(0, 6);
    for (const f of pick) {
      const name = safeDecode(f).replace(/\.(mp3|ogg)$/i, '').replace(/[_-]+/g, ' ');
      const text = ` ${lower(title)} ${lower(name)} ${tags.join(' ')} game `;
      const d2 = describe(text);
      if (!d2.c.includes('gaming')) d2.c.push('gaming');
      out.push({
        id: `o:${f}`, s: 'o', t: pick.length > 1 ? `${title} · ${name}` : title, a: author, d: 0, b: 0, ...d2, v: 0,
        f: safeDecode(f), p: slug, L: lic, lv: lic === 'by' ? ver : undefined, k: tags.join(' '),
      });
      n++;
    }
  }
  console.log(`opengameart ${pages.size} páginas → ${n} temas`);
}

const seenIds = new Set();
for (let i = out.length - 1; i >= 0; i--) if (seenIds.has(out[i].id)) out.splice(i, 1); else seenIds.add(out[i].id);

writeFileSync(join(root, 'src', 'lib', 'musicCatalog.json'), JSON.stringify(out));
const by = {};
for (const t of out) for (const c of t.c) by[c] = (by[c] ?? 0) + 1;
console.log(`${out.length} temas`, by);
// Not used: ccMixter (its files are only served to its own pages) and Scott Buckley (too slow to download from).
