// Listens to every track of the music catalog (src/lib/musicCatalog.json) once, on the developer's machine, so the
// app can find music by what really sounds in it — not only by the source's tags (Kevin MacLeod lists EVERY
// instrument of a piece, so a trumpet heard for two seconds counted like a trumpet solo).
//
//   1. embed: two 10 s windows of each track (long MP3s: only two slices are downloaded) → CLAP (LAION
//      "larger_clap_music_and_speech", Apache-2.0, ONNX by Xenova) audio embedding, averaged. Saved line by line in
//      .cache/music-analysis.jsonl,
//      so the job can stop and resume; tracks already there are skipped.
//   2. tag: compares the embeddings with text prompts (instruments, vocals, moods), calibrated across the whole
//      catalog, and writes into the catalog: `ld` (lead instruments), `so` (solo), `v` (vocals) and `ai` = 1. Also writes src/lib/musicEmbeds.bin (int8 embeddings, catalog order) for the
//      app's "search by phrase" (the app embeds the typed words with the same model's text half).
//
//   node scripts/music-analyze.mjs            embed what's missing, then tag
//   node scripts/music-analyze.mjs tag        only step 2 (fast: tune prompts / thresholds)
//   node scripts/music-analyze.mjs embed      only step 1 (leaves the catalog file alone)
//
// Needs ffmpeg. Downloads each track to a temporary file (deleted at once). Hours for thousands of tracks on a CPU.
import { AutoProcessor, AutoTokenizer, ClapAudioModelWithProjection, ClapTextModelWithProjection } from '@huggingface/transformers';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CLAP_MODEL = 'Xenova/larger_clap_music_and_speech';
export const CLAP_REV = 'e9fd5ac1dbf3280936a7fc3ec8a020453ff184db';
const catalogFile = join(root, 'src', 'lib', 'musicCatalog.json');
const cacheDir = join(root, '.cache');
const cacheFile = join(cacheDir, 'music-analysis.jsonl');
const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36' };

// where each source's files live (same as SOURCE in src/lib/music.ts)
const BASE = {
  i: 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/',
  a: 'https://audionautix.com/Music/',
  j: 'https://www.joshwoodward.com/mp3/',
  x: 'https://archive.org/download/',
  e: 'https://prod-1.storage.jamendo.com/?format=mp32&trackid=',
  o: 'https://opengameart.org/sites/default/files/',
  w: 'https://upload.wikimedia.org/wikipedia/commons/',
};
const trackUrl = (t) => (t.s === 'e' ? BASE.e + t.f : BASE[t.s] + t.f.split('/').map(encodeURIComponent).join('/'));

const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'));
mkdirSync(cacheDir, { recursive: true });
const done = new Map();
if (existsSync(cacheFile))
  for (const line of readFileSync(cacheFile, 'utf8').split('\n'))
    if (line.trim()) {
      const r = JSON.parse(line);
      done.set(r.id, r);
    }

const run = (cmd, args) =>
  new Promise((res, rej) => {
    const p = spawn(cmd, args);
    const chunks = [];
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', () => {});
    p.on('error', rej);
    p.on('close', (code) => (code === 0 ? res(Buffer.concat(chunks)) : rej(new Error(`${cmd} ${code}`))));
  });

/** Downloads either the whole file (short ones, Ogg) or, for long MP3s, only 2 slices of ~14 s (MP3 frames resync, so
 *  ffmpeg decodes a slice taken from the middle); returns the local files. */
async function download(t) {
  const url = trackUrl(t);
  const tmp = () => join(tmpdir(), `leo-music-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const curl = (file, extra = []) => run('curl', ['-sfL', '--max-time', '180', '-A', UA['user-agent'], ...extra, '-o', file, url]);
  // curl, not fetch: some sources answer IPv6 badly and Node's fetch doesn't fall back
  for (let i = 0; i < 3; i++) {
    try {
      const mp3 = !/\.(ogg|oga|opus)$/i.test(t.f);
      const head = mp3 ? String(await run('curl', ['-sfIL', '--max-time', '30', '-A', UA['user-agent'], url])) : '';
      const size = Number([...head.matchAll(/content-length:\s*(\d+)/gi)].pop()?.[1] ?? 0);
      if (mp3 && size > 3_000_000 && /accept-ranges:\s*bytes/i.test(head)) {
        const slice = Math.min(700_000, Math.floor(size / 6));
        const files = [];
        for (const f of [0.3, 0.7]) {
          const file = tmp();
          const a = Math.floor(size * f);
          await curl(file, ['-r', `${a}-${a + slice}`]);
          files.push(file);
        }
        return files;
      }
      const file = tmp();
      await curl(file);
      return [file];
    } catch (e) {
      if (i === 2) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** mono float PCM of the whole file */
async function decode(file, rate) {
  const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-']);
  return new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2);
}

/** Tempo from the onset envelope's autocorrelation (60–200 BPM, gently pulled towards 120 like most tempo trackers). */
const toB64 = (v) => {
  const q = new Int8Array(v.length);
  const m = Math.max(...v.map(Math.abs)) || 1;
  for (let i = 0; i < v.length; i++) q[i] = Math.round((v[i] / m) * 127);
  return Buffer.from(q.buffer).toString('base64');
};
const fromB64 = (s) => {
  const b = Buffer.from(s, 'base64');
  const v = Array.from(new Int8Array(b.buffer, b.byteOffset, b.length));
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
};

async function embedAll() {
  const todo = catalog.filter((t) => !done.has(t.id) && t.s in BASE).slice(0, Number(process.env.LIMIT) || Infinity);
  console.log(`${done.size} ya analizados, ${todo.length} por analizar`);
  if (!todo.length) return;
  const proc = await AutoProcessor.from_pretrained(CLAP_MODEL, { revision: CLAP_REV });
  const audio = await ClapAudioModelWithProjection.from_pretrained(CLAP_MODEL, { revision: CLAP_REV, dtype: 'q8' });
  const SR = 48000;
  const started = Date.now();
  // downloads run ahead of the model (8 at a time)
  const queue = todo.map((t) => ({ t, file: null }));
  let next = 0;
  const fetchNext = () => {
    if (next >= queue.length) return;
    const q = queue[next++];
    q.file = download(q.t).catch((e) => e);
  };
  for (let i = 0; i < 8; i++) fetchNext();
  for (let i = 0; i < queue.length; i++) {
    const { t } = queue[i];
    while (!queue[i].file) await new Promise((r) => setTimeout(r, 50));
    const file = await queue[i].file;
    fetchNext();
    if (file instanceof Error) {
      appendFileSync(cacheFile, JSON.stringify({ id: t.id, err: String(file.message) }) + '\n');
      continue;
    }
    try {
      // whole file → 2 windows at 30 % / 70 %; slices → 10 s from the middle of each
      const wins = [];
      let dur = t.d || 0;
      if (file.length === 1) {
        const pcm = await decode(file[0], SR);
        dur = pcm.length / SR;
        const starts = dur <= 12 ? [0] : [0.3, 0.7].map((p) => Math.max(0, Math.min(dur - 10, dur * p - 5)));
        for (const st of starts) wins.push(pcm.slice(Math.floor(st * SR), Math.floor(st * SR) + 10 * SR));
      } else
        for (const f of file) {
          const pcm = await decode(f, SR).catch(() => new Float32Array(0));
          if (pcm.length < SR * 4) continue;
          const mid = Math.max(0, Math.floor(pcm.length / 2 - 5 * SR));
          wins.push(pcm.slice(mid, mid + 10 * SR));
        }
      if (!wins.length) throw new Error('no audio');
      const rows = [];
      for (const w of wins) rows.push((await audio(await proc(w))).audio_embeds.tolist()[0]);
      const avg = rows[0].map((_, k) => rows.reduce((s, r) => s + r[k] / Math.hypot(...r), 0) / rows.length);
      appendFileSync(cacheFile, JSON.stringify({ id: t.id, e: toB64(avg), w: rows.map(toB64), dur: Math.round(dur) }) + '\n');
    } catch (e) {
      appendFileSync(cacheFile, JSON.stringify({ id: t.id, err: String(e.message) }) + '\n');
    } finally {
      for (const f of file) rmSync(f, { force: true });
    }
    if (i % 20 === 19 || i === queue.length - 1) {
      const per = (Date.now() - started) / (i + 1) / 1000;
      console.log(`${i + 1}/${queue.length} · ${per.toFixed(1)} s/tema · quedan ~${Math.round(((queue.length - i - 1) * per) / 60)} min`);
    }
  }
}

/* ---------- step 2: tags ---------- */

// instrument key (lib/music.ts INSTRUMENTS) → prompts describing it as the main sound
const LEAD = {
  piano: ['solo piano music', 'a piano melody'],
  guitarra: ['acoustic guitar music', 'electric guitar melody'],
  bateria: ['drum solo', 'loud drums and percussion'],
  bajo: ['funky bass line'],
  sintetizador: ['synthesizer melody', 'electronic synth music'],
  cuerdas: ['string orchestra', 'violin melody'],
  metales: ['trumpet melody', 'brass section'],
  saxofon: ['saxophone melody'],
  flauta: ['flute melody'],
  ukelele: ['ukulele music'],
  campanas: ['glockenspiel and xylophone', 'music box melody'],
  organo: ['organ music'],
  acordeon: ['accordion music'],
  arpa: ['harp music'],
  banjo: ['banjo music', 'mandolin music'],
  voz: ['a person singing', 'vocals and singing'],
};
const SOLO = ['a solo instrument playing alone', 'solo performance of a single instrument'];
const BAND = ['a full band playing', 'orchestra with many instruments'];
const VOCAL = ['a song with a singer', 'vocals and singing'];
const INSTR = ['instrumental music without vocals', 'instrumental background music'];

async function tag() {
  const tok = await AutoTokenizer.from_pretrained(CLAP_MODEL, { revision: CLAP_REV });
  const text = await ClapTextModelWithProjection.from_pretrained(CLAP_MODEL, { revision: CLAP_REV, dtype: 'q8' });
  const embedText = async (list) => {
    const { text_embeds } = await text(tok(list, { padding: true, truncation: true }));
    const rows = text_embeds.tolist().map((r) => {
      const n = Math.hypot(...r);
      return r.map((x) => x / n);
    });
    // average the prompts of one concept
    return rows[0].map((_, k) => rows.reduce((s, r) => s + r[k], 0) / rows.length);
  };
  const concepts = {};
  for (const [k, p] of Object.entries(LEAD)) concepts[k] = await embedText(p);
  const solo = await embedText(SOLO), band = await embedText(BAND), vocal = await embedText(VOCAL), instr = await embedText(INSTR);
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

  const rows = catalog.map((t) => ({ t, r: done.get(t.id) })).filter((x) => x.r?.e);
  const emb = rows.map((x) => fromB64(x.r.e));
  // per concept: score of each track, then z-score across the catalog (CLAP similarities aren't calibrated)
  const keys = Object.keys(LEAD);
  const z = {};
  for (const k of keys) {
    const s = emb.map((e) => dot(e, concepts[k]));
    const m = s.reduce((a, b) => a + b, 0) / s.length;
    const sd = Math.sqrt(s.reduce((a, b) => a + (b - m) ** 2, 0) / s.length) || 1;
    z[k] = s.map((x) => (x - m) / sd);
  }
  const zOf = (vals) => {
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length) || 1;
    return vals.map((x) => (x - m) / sd);
  };
  const soloZ = zOf(emb.map((e) => dot(e, solo) - dot(e, band)));
  const vocZ = zOf(emb.map((e) => dot(e, vocal) - dot(e, instr)));

  const byId = new Map(rows.map((x, i) => [x.t.id, i]));
  const order = [];
  for (const t of catalog) {
    const i = byId.get(t.id);
    if (i === undefined) continue;
    const r = rows[i].r;
    // lead = clearly above the catalog for that sound; a listed instrument needs less evidence than an unlisted one
    const ranked = keys
      .map((k) => [k, z[k][i] + (t.n.includes(k) ? 0.6 : 0)])
      .filter(([k, s]) => s > (t.n.includes(k) ? 1.0 : 1.8) && k !== 'voz')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([k]) => k);
    t.ld = ranked;
    t.so = ranked.length === 1 && soloZ[i] > 1.2 && z[ranked[0]][i] > 1.5 ? 1 : 0;
    // vocals: keep the source's word when it has one; otherwise trust the ear
    if (!['i', 'j'].includes(t.s)) t.v = vocZ[i] > 0.8 ? 1 : 0;
    else if (t.v && vocZ[i] < -1.2) t.v = 0;
    if (t.v && !t.n.includes('voz')) t.n.push('voz');
    for (const k of ranked) if (!t.n.includes(k)) t.n.push(k);
    if (!t.d && r.dur) t.d = r.dur;
    t.ai = 1;
    order.push(t.id);
  }
  writeFileSync(catalogFile, JSON.stringify(catalog));

  // embeddings for phrase search, in catalog order of the analysed tracks: [u32 count][u16 dim] then per track
  // [u16 id length][id utf8][dim × int8]
  const parts = [];
  const head = Buffer.alloc(6);
  head.writeUInt32LE(order.length, 0);
  head.writeUInt16LE(emb[0]?.length ?? 0, 4);
  parts.push(head);
  for (const id of order) {
    const r = done.get(id);
    const idb = Buffer.from(id, 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16LE(idb.length, 0);
    parts.push(len, idb, Buffer.from(r.e, 'base64'));
  }
  writeFileSync(join(root, 'src', 'lib', 'musicEmbeds.bin'), Buffer.concat(parts));
  const lead = {};
  for (const t of catalog) for (const k of t.ld ?? []) lead[k] = (lead[k] ?? 0) + 1;
  console.log(`etiquetados ${order.length} · protagonistas`, lead, '· solos', catalog.filter((t) => t.so).length, '· con voz', catalog.filter((t) => t.v).length);
}

if (process.argv[2] !== 'tag') {
  await embedAll();
  for (const line of readFileSync(cacheFile, 'utf8').split('\n')) if (line.trim()) { const r = JSON.parse(line); done.set(r.id, r); }
}
if (process.argv[2] !== 'embed') await tag();
