// Builds the sticker catalog the app shows (src/lib/stickerCatalog.json). Nothing is downloaded into the app here:
// each sticker comes from its free source the first time it's used (lib/stickerStore.ts).
//
//   Microsoft Fluent Emoji 3D (MIT)          https://github.com/microsoft/fluentui-emoji
//   Google Noto Animated Emoji (CC BY 4.0)    https://googlefonts.github.io/noto-emoji-animation/
//   OpenMoji (CC BY-SA 4.0)                   https://openmoji.org
// Names and search words in Spanish / English / French / Portuguese come from Unicode CLDR (Unicode licence).
//
//   node scripts/stickers.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const get = async (url) => {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url).catch(() => null);
    if (r?.ok) return r.json();
  }
  throw new Error(`no se pudo descargar ${url}`);
};

const LANGS = ['es', 'en', 'fr', 'pt'];
const cldr = {};
for (const l of LANGS) {
  const a = await get(`https://cdn.jsdelivr.net/npm/cldr-annotations-full@46/annotations/${l}/annotations.json`);
  const d = await get(`https://cdn.jsdelivr.net/npm/cldr-annotations-derived-full@46/annotationsDerived/${l}/annotations.json`).catch(() => null);
  cldr[l] = { ...(d?.annotationsDerived?.annotations ?? {}), ...a.annotations.annotations };
}
const strip = (s) => s.replace(/️/g, '');
/** name + search words of an emoji in every language */
function words(glyph, fallback) {
  const out = { n: {}, k: new Set() };
  for (const l of LANGS) {
    const e = cldr[l][glyph] ?? cldr[l][strip(glyph)];
    const name = e?.tts?.[0] ?? (l === 'en' ? fallback : undefined);
    if (name) out.n[l] = name;
    for (const w of e?.default ?? []) out.k.add(w.toLowerCase());
  }
  if (fallback) out.k.add(fallback.toLowerCase());
  return out;
}

const CAT = (g) => {
  const s = g.toLowerCase();
  if (s.startsWith('smileys')) return 'caras';
  if (s.startsWith('people')) return 'personas';
  if (s.startsWith('animals')) return 'animales';
  if (s.startsWith('food')) return 'comida';
  if (s.startsWith('travel')) return 'lugares';
  if (s.startsWith('activit')) return 'actividades';
  if (s.startsWith('objects')) return 'objetos';
  if (s.startsWith('symbols')) return 'simbolos';
  if (s.startsWith('flags')) return 'banderas';
  return 'extra';
};

const items = [];
const glyphOf = (hex) => String.fromCodePoint(...hex.split(/[-_ ]/).filter(Boolean).map((h) => parseInt(h, 16)));

// --- Fluent Emoji 3D (MIT) ---
{
  const tree = await get('https://api.github.com/repos/microsoft/fluentui-emoji/git/trees/main?recursive=1');
  const paths = tree.tree.map((t) => t.path);
  const metas = paths.filter((p) => /^assets\/[^/]+\/metadata\.json$/.test(p));
  let n = 0;
  for (const m of metas) {
    const folder = m.split('/')[1];
    // the plain one (people come in several skin tones: "Default")
    const png = paths.find((p) => p.startsWith(`assets/${folder}/3D/`) && p.endsWith('_3d.png')) ?? paths.find((p) => p.startsWith(`assets/${folder}/Default/3D/`) && p.endsWith('_3d.png'));
    if (!png) continue;
    const meta = await get(`https://cdn.jsdelivr.net/gh/microsoft/fluentui-emoji@main/${encodeURI(m)}`).catch(() => null);
    if (!meta) continue;
    const w = words(meta.glyph, meta.cldr);
    items.push({ id: `f:${meta.unicode}`, s: 'f', p: png.slice('assets/'.length), c: CAT(meta.group), g: meta.glyph, n: w.n, k: [...w.k].join(' ') });
    if (++n % 100 === 0) process.stdout.write(`fluent ${n}\n`);
  }
}

// --- Noto Animated Emoji (CC BY 4.0) ---
{
  const api = await get('https://googlefonts.github.io/noto-emoji-animation/data/api.json');
  for (const i of api.icons) {
    const glyph = glyphOf(i.codepoint);
    const w = words(glyph, i.tags?.[0]?.replace(/:/g, '').replace(/[-_]/g, ' '));
    items.push({ id: `n:${i.codepoint}`, s: 'n', p: i.codepoint, c: CAT(i.categories[0] ?? ''), g: glyph, n: w.n, k: [...w.k, ...(i.tags ?? []).map((t) => t.replace(/:/g, '').replace(/[-_]/g, ' '))].join(' '), pop: i.popularity });
  }
}

// --- OpenMoji (CC BY-SA 4.0) ---
{
  const data = await get('https://cdn.jsdelivr.net/npm/openmoji@15.1.0/data/openmoji.json');
  for (const e of data) {
    if (e.group === 'component' || e.skintone) continue;
    const w = words(e.emoji, e.annotation);
    const extra = e.group.startsWith('extras');
    items.push({ id: `o:${e.hexcode}`, s: 'o', p: e.hexcode, c: extra ? 'extra' : CAT(e.group), g: e.emoji, n: w.n, k: [...w.k, ...(e.openmoji_tags ?? '').split(',').map((t) => t.trim())].filter(Boolean).join(' ') });
  }
}

writeFileSync(join(root, 'src', 'lib', 'stickerCatalog.json'), JSON.stringify(items));
console.log(`${items.length} stickers`, Object.fromEntries(['f', 'n', 'o'].map((s) => [s, items.filter((i) => i.s === s).length])));
