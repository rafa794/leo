// Adds Blobmoji (Apache-2.0, https://github.com/C1710/blobmoji, pinned commit) to src/lib/blobCatalog.json.
// Each blob is linked by its English name to an emoji already in stickerCatalog.json ("r"), whose names / search
// words / category the app copies at load time (so this file stays tiny). Skin-tone variants are left out.
//
//   node scripts/stickers-blob.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHA = '7dd14d2b0141693485fd26bc35817bd290352a79';
const tree = await (await fetch(`https://api.github.com/repos/C1710/blobmoji/git/trees/${SHA}?recursive=1`)).json();
const svgs = tree.tree.map((t) => t.path).filter((p) => /^svg\/[^/]+\.svg$/.test(p));
const cat = JSON.parse(readFileSync(join(root, 'src/lib/stickerCatalog.json'), 'utf8'));
const norm = (s) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
const byName = new Map();
for (const i of cat) if (i.n?.en && !byName.has(norm(i.n.en))) byName.set(norm(i.n.en), i.id);
// most files are named by code points (emoji_u1f447, Noto style): match by the emoji itself
const strip = (g) => g.replace(/\uFE0F/g, '');
const byGlyph = new Map();
for (const i of cat) if (i.g && !byGlyph.has(strip(i.g))) byGlyph.set(strip(i.g), i.id);
const SKIN = /1f3f[b-f]/i;
const out = [];
for (const p of svgs) {
  const name = p.slice(4, -4);
  if (/skin tone/i.test(name)) continue;
  let r;
  const m = /^emoji_u([0-9a-f_]+)$/i.exec(name);
  if (m) {
    if (SKIN.test(m[1])) continue;
    const glyph = String.fromCodePoint(...m[1].split('_').map((h) => parseInt(h, 16)));
    r = byGlyph.get(strip(glyph));
  } else r = byName.get(norm(name));
  if (!r) continue;
  out.push({ id: `b:${name}`, s: 'b', p: name, r });
}
writeFileSync(join(root, 'src/lib/blobCatalog.json'), JSON.stringify(out));
console.log(`${out.length} blobs (of ${svgs.length} files)`);
