// Builds the catalog of illustrated stickers (src/lib/illustrationCatalog.json): people, characters, animals and
// icons drawn by artists, not emojis. Nothing is downloaded into the app here: each picture comes from its source
// (through jsDelivr, pinned to a commit) the first time it's used (lib/stickerStore.ts).
//
//   p = Open Peeps, Pablo Stanley (CC0)                 https://www.openpeeps.com
//   h = Humaaans, Pablo Stanley (CC BY 4.0 in this copy) https://www.humaaans.com
//   l = Open Doodles, Pablo Stanley (CC0)               https://www.opendoodles.com
//   k = Kenney (CC0)                                    https://kenney.nl
//   g = game-icons.net (CC BY 3.0, per author)          https://game-icons.net
//
//   node scripts/illustrations.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const list = async (repo) => {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://data.jsdelivr.com/v1/packages/gh/${repo}?structure=flat`).catch(() => null);
    if (r?.ok) return (await r.json()).files.map((f) => f.name.slice(1));
  }
  throw new Error(`no se pudo listar ${repo}`);
};
const items = [];
const words = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// --- Open Peeps ---
{
  const files = await list('idvxlab/open-peeps@8c796bfb724a921ec9177cd15b3b07a36859abd9');
  const CAT = { Bust: ['bustos', 'Busto'], Standing: ['de-pie', 'Persona de pie'], Sitting: ['sentados', 'Persona sentada'] };
  for (const f of files.filter((x) => /^Flat Assets\/(Bust|Standing|Sitting)\/.*\.png$/.test(x))) {
    const kind = f.split('/')[1];
    const n = f.match(/(\d+)\.png$/)?.[1] ?? '';
    const [c, es] = CAT[kind];
    items.push({ id: `p:${f.slice(12, -4)}`, s: 'p', p: f.slice(12, -4), c, g: '', n: { es: `${es} ${n}`, en: `${kind === 'Bust' ? 'Bust' : kind === 'Standing' ? 'Standing person' : 'Sitting person'} ${n}` }, k: 'persona people peep open peeps dibujo' });
  }
}

// --- Humaaans ---
{
  const files = await list('Calinou/humaaans@818f184343b884123e08e531ffd62c5b2f9ffef4');
  for (const f of files.filter((x) => /^Flat Assets\/Humaaans\/[a-z]+-\d+\.png$/.test(x))) {
    const name = f.split('/').pop().slice(0, -4);
    const [kind, n] = name.split('-');
    items.push({ id: `h:${name}`, s: 'h', p: name, c: 'humaaans', g: '', n: { es: `${kind === 'sitting' ? 'Sentada' : 'De pie'} ${n}`, en: `${cap(kind)} ${n}` }, k: 'persona people humaaans' });
  }
}

// --- Open Doodles ---
{
  const ES = { Ballet: 'Ballet', Bikini: 'Bikini', CoffeeDoddle: 'Café', Dancing: 'Bailando', DogJump: 'Perro saltando', Doogie: 'Doogie', Dumping: 'Tirando cosas', Float: 'Flotando', Groovy: 'Groovy', GroovySitting: 'Groovy sentado', IceCream: 'Helado', Laying: 'Tumbado', Loving: 'Enamorado', Meditating: 'Meditando', Messy: 'Desordenado', Moshing: 'Pogo', Petting: 'Acariciando', Plant: 'Planta', Reading: 'Leyendo', ReadingSide: 'Leyendo de lado', RollerSkating: 'Patinando', Rolling: 'Rodando', Running: 'Corriendo', Selfie: 'Selfi', SitReading: 'Leyendo sentado', Sitting: 'Sentado', Sleek: 'Elegante', Sprinting: 'Esprintando', Strolling: 'Paseando', Swinging: 'Columpio', Unboxing: 'Unboxing', Zombieing: 'Zombi' };
  const files = await list('ymzuiku/testflowy@cda34e831c00f2ffb396f4e32b114285e6552f56');
  for (const f of files.filter((x) => x.startsWith('app/public/imgs/open-doodles/') && x.endsWith('.svg'))) {
    const file = f.split('/').pop();
    const key = file.replace(/Doodle\.svg$|\.svg$/, '');
    items.push({ id: `l:${key}`, s: 'l', p: file, c: 'doodles', g: '', n: { es: ES[key] ?? words(key), en: cap(words(key)) }, k: `doodle dibujo ${words(key)} ${(ES[key] ?? '').toLowerCase()}` });
  }
}

// --- Kenney ---
{
  const tsv = await (await fetch('https://cdn.jsdelivr.net/gh/shorepine/kenney@3694c6879e487c108f55677be7dd2ca75b07cc3b/index.tsv')).text();
  const rows = tsv.split('\n').slice(1).map((l) => l.split('\t')[0]).filter(Boolean);
  const ANIMALS = { bear: 'oso', buffalo: 'búfalo', chick: 'pollito', chicken: 'gallina', cow: 'vaca', crocodile: 'cocodrilo', dog: 'perro', duck: 'pato', elephant: 'elefante', frog: 'rana', giraffe: 'jirafa', goat: 'cabra', gorilla: 'gorila', hippo: 'hipopótamo', horse: 'caballo', monkey: 'mono', moose: 'alce', narwhal: 'narval', owl: 'búho', panda: 'panda', parrot: 'loro', penguin: 'pingüino', pig: 'cerdo', rabbit: 'conejo', rhino: 'rinoceronte', sloth: 'perezoso', snake: 'serpiente', walrus: 'morsa', whale: 'ballena', zebra: 'cebra' };
  const CHAR = { 'Female adventurer': 'Aventurera', 'Female person': 'Chica', 'Male adventurer': 'Aventurero', 'Male person': 'Chico', Robot: 'Robot', Zombie: 'Zombi' };
  for (const r of rows) {
    let m;
    if ((m = r.match(/^2d\/Animal Pack Remastered\/Round\/([a-z]+)\.png$/))) {
      items.push({ id: `k:${r}`, s: 'k', p: r, c: 'k-animales', g: '', n: { es: cap(ANIMALS[m[1]] ?? m[1]), en: cap(m[1]) }, k: `animal ${m[1]} ${ANIMALS[m[1]] ?? ''}` });
    } else if ((m = r.match(/^2d\/Toon Characters\/([^/]+)\/Poses HD\/character_[a-zA-Z]+_([a-zA-Z]+)(0?)\.png$/))) {
      // one of each pose (run0 / run1 / run2 are the frames of one movement)
      items.push({ id: `k:${r}`, s: 'k', p: r, c: 'k-personajes', g: '', n: { es: `${CHAR[m[1]] ?? m[1]} · ${words(m[2])}`, en: `${m[1]} · ${words(m[2])}` }, k: `personaje character ${m[1].toLowerCase()} ${(CHAR[m[1]] ?? '').toLowerCase()} ${words(m[2])}` });
    } else if ((m = r.match(/^2d\/Medals\/(.+)\.png$/))) {
      items.push({ id: `k:${r}`, s: 'k', p: r, c: 'k-medallas', g: '', n: { es: `Medalla ${words(m[1])}`, en: `Medal ${words(m[1])}` }, k: `medalla medal premio ${words(m[1])}` });
    } else if ((m = r.match(/^icons\/Board Game Icons\/Double \(128px\)\/(.+)\.png$/))) {
      items.push({ id: `k:${r}`, s: 'k', p: r, c: 'k-juegos', g: '', n: { es: cap(words(m[1])), en: cap(words(m[1])) }, k: `juego game ${words(m[1])}` });
    }
  }
}

// --- game-icons.net ---
{
  const BUCKETS = [
    ['g-deportes', 'ball soccer basket basketball tennis trophy medal podium whistle run running swim swimming ski bike bicycle cycling boxing glove goal racket golf bowling hockey sport football baseball volleyball kick skate surf weight weightlift dumbbell stopwatch referee sprint'],
    ['g-animales', 'dog cat bird fish horse cow pig sheep wolf bear lion tiger fox rabbit snake spider bat owl eagle frog turtle monkey elephant deer shark whale dolphin crab octopus bee butterfly chicken duck mouse rat paw unicorn penguin parrot cobra scorpion squid ant beetle'],
    ['g-comida', 'apple pear banana cherry grapes lemon orange carrot bread cake pizza burger hamburger meat cheese egg coffee tea beer wine bottle cup cookie candy donut ice cream fruit mushroom food meal chili corn sandwich hotdog fries popcorn milk honey strawberry watermelon'],
    ['g-fiesta', 'gift present party balloon fireworks firework candle christmas pumpkin ghost heart hearts love ring crown sparkles confetti cupcake champagne mask'],
    ['g-musica', 'music musical guitar drum drums piano violin trumpet microphone headphones note notes saxophone'],
    ['g-tecno', 'phone smartphone computer laptop camera tv television robot rocket satellite battery plug wifi gamepad joystick console video film movie drone'],
    ['g-caras', 'face head smile smiling mouth eye eyes laugh angry shout skull brain'],
    ['g-simbolos', 'arrow arrows check cross plus minus question exclamation warning sign flag info lock key clock hourglass target'],
    ['g-naturaleza', 'tree leaf flower sun moon cloud rain snow snowflake fire flame water mountain wave lightning tornado earth planet volcano'],
  ].map(([c, w]) => [c, new Set(w.split(' '))]);
  const files = await list('game-icons/icons@82d948812bfe3f269ef8f731dcdb07b08160edc4');
  for (const f of files.filter((x) => /^[^/]+\/[^/]+\.svg$/.test(x))) {
    const [author, file] = f.split('/');
    const name = file.slice(0, -4);
    const toks = name.split('-');
    const c = BUCKETS.find(([, set]) => toks.some((t) => set.has(t)))?.[0] ?? 'g-aventura';
    items.push({ id: `g:${f.slice(0, -4)}`, s: 'g', p: f.slice(0, -4), c, g: '', n: { en: cap(words(name)) }, k: `icono icon ${words(name)} ${author}` });
  }
}

writeFileSync(join(root, 'src', 'lib', 'illustrationCatalog.json'), JSON.stringify(items));
const by = {};
for (const i of items) by[i.c] = (by[i.c] ?? 0) + 1;
console.log(`${items.length} ilustraciones`, by);
