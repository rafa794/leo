// Downloads the free fonts Leo offers for texts (Google Fonts, via Fontsource) into public/fonts, and writes the
// catalog the app reads (src/lib/fonts.json). Only the Latin subsets (latin + latin-ext: Spanish, French, Portuguese,
// most of Europe), a regular and a bold weight, woff2. They ship with the app: texts look the same offline, in the
// preview and in the export, and nothing is requested from Google while you edit.
//
//   node scripts/fonts.mjs          (only downloads what's missing)
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// [fontsource id, category]
const LIST = {
  Populares: ['montserrat', 'inter', 'poppins', 'roboto', 'open-sans', 'rubik', 'nunito', 'raleway', 'lato', 'oswald', 'barlow-condensed', 'dm-sans', 'work-sans', 'kanit', 'archivo'],
  Impacto: ['anton', 'bebas-neue', 'archivo-black', 'bangers', 'bungee', 'russo-one', 'staatliches', 'teko', 'titan-one', 'lilita-one', 'luckiest-guy', 'alfa-slab-one', 'passion-one', 'black-ops-one', 'dela-gothic-one'],
  Elegantes: ['playfair-display', 'merriweather', 'lora', 'abril-fatface', 'dm-serif-display', 'cinzel', 'libre-baskerville', 'cormorant-garamond', 'bodoni-moda', 'prata'],
  'A mano': ['permanent-marker', 'pacifico', 'dancing-script', 'caveat', 'satisfy', 'great-vibes', 'lobster', 'kaushan-script', 'shadows-into-light', 'amatic-sc', 'sacramento', 'rock-salt', 'yellowtail', 'marck-script'],
  Divertidas: ['fredoka', 'baloo-2', 'chewy', 'creepster', 'sniglet', 'bubblegum-sans', 'comic-neue', 'boogaloo', 'carter-one', 'chango'],
  'Retro y tech': ['press-start-2p', 'monoton', 'bungee-shade', 'special-elite', 'vt323', 'audiowide', 'orbitron', 'faster-one', 'rubik-mono-one', 'righteous', 'major-mono-display', 'silkscreen'],
};

const SUBSETS = ['latin', 'latin-ext'];
// the app's own interface uses Inter semibold too
const EXTRA = { inter: [600] };
const out = [];

async function get(url) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url).catch(() => null);
    if (r?.ok) return r;
  }
  throw new Error(`no se pudo descargar ${url}`);
}

for (const [cat, ids] of Object.entries(LIST)) {
  for (const id of ids) {
    const meta = await (await get(`https://api.fontsource.org/v1/fonts/${id}`)).json();
    const ws = meta.weights;
    const regular = ws.includes(400) ? 400 : ws.reduce((a, b) => (Math.abs(b - 400) < Math.abs(a - 400) ? b : a));
    const boldW = [900, 800, 700, 600].find((w) => ws.includes(w) && w > regular);
    const weights = [...new Set([regular, ...(EXTRA[id] ?? []), ...(boldW ? [boldW] : [])])].sort((a, b) => a - b);
    const subsets = SUBSETS.filter((s) => meta.subsets.includes(s));
    for (const w of weights)
      for (const s of subsets) {
        const file = join(root, 'public', 'fonts', id, `${s}-${w}.woff2`);
        if (existsSync(file)) continue;
        const url = meta.variants?.[w]?.normal?.[s]?.url?.woff2;
        if (!url) continue;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, Buffer.from(await (await get(url)).arrayBuffer()));
      }
    // its licence (copyright + OFL / Apache text): has to travel with the font
    const lic = join(root, 'public', 'fonts', id, 'LICENSE.txt');
    if (!existsSync(lic)) writeFileSync(lic, await (await get(`https://cdn.jsdelivr.net/npm/@fontsource/${id}/LICENSE`)).text());
    out.push({
      id,
      family: meta.family,
      cat,
      weights,
      subsets: Object.fromEntries(subsets.map((s) => [s, meta.unicodeRange[s]])),
      license: meta.license,
    });
    process.stdout.write('.');
  }
}
writeFileSync(join(root, 'src', 'lib', 'fonts.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`\n${out.length} tipografías`);
