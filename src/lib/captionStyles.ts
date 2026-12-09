import type { Karaoke, TextStyle } from '../types';

/**
 * «Plantillas de subtítulos»: ~150 looks in categories, made by us (fonts that ship with the app, our own drawing code
 * in `textDraw.ts`). They copy the *kind* of look people use in Reels / Shorts / TikTok — big bold words, the word
 * being said highlighted, a coloured block behind it, one word at a time — never another app's assets or names.
 * Each family × palette = one template; `karaoke` makes it animate word by word.
 */

export interface CaptionTemplate {
  id: string;
  cat: string;
  name: string;
  style: Partial<TextStyle>;
  /** entrance animation of each caption */
  animation?: 'none' | 'pop' | 'fade' | 'slide';
}

export const CAPTION_CATS = ['Populares', 'Palabra a palabra', 'Una palabra', 'Caja', 'Neón', 'Minimal', 'Cómic', 'Elegante', 'Gaming', 'Retro', 'Manuscrito'] as const;

type Pal = { n: string; a: string; b?: string };
const HOT: Pal[] = [
  { n: 'amarillo', a: '#facc15' },
  { n: 'verde', a: '#22c55e' },
  { n: 'rojo', a: '#ef4444' },
  { n: 'azul', a: '#38bdf8' },
  { n: 'rosa', a: '#f472b6' },
  { n: 'naranja', a: '#fb923c' },
  { n: 'morado', a: '#a78bfa' },
  { n: 'lima', a: '#a3e635' },
];

const base = (font: string, extra: Partial<TextStyle> = {}): Partial<TextStyle> => ({
  fontFamily: font,
  color: '#ffffff',
  strokeColor: '#000000',
  strokeWidth: 0.16,
  background: '',
  shadow: false,
  uppercase: true,
  bold: true,
  karaoke: undefined,
  wordColors: undefined,
  effect: undefined,
  glow: 0,
  ...extra,
});
const k = (mode: Karaoke['mode'], color: string, box?: string): Karaoke => ({ mode, color, ...(box ? { box } : {}) });

const T: CaptionTemplate[] = [];
const add = (cat: string, id: string, name: string, style: Partial<TextStyle>, animation: CaptionTemplate['animation'] = 'pop') => T.push({ id, cat, name, style, animation });

/* Populares: the big bold looks */
add('Populares', 'classic', 'Clásico', base('Montserrat'));
add('Populares', 'classic-y', 'Clásico amarillo', base('Montserrat', { color: '#facc15' }));
add('Populares', 'impact', 'Impacto', base('Anton', { strokeWidth: 0.2 }));
add('Populares', 'bebas', 'Titular', base('Bebas Neue', { strokeWidth: 0.12, shadow: true }));
add('Populares', 'black-box', 'Caja negra', base('Inter', { strokeWidth: 0, background: '#000000', bgOpacity: 0.75, uppercase: false }), 'fade');
add('Populares', 'white-box', 'Caja blanca', base('Poppins', { color: '#111111', strokeWidth: 0, background: '#ffffff', bgOpacity: 1 }));
add('Populares', 'sport', 'Deportivo', base('Anton', { strokeColor: '#0ea5c4', strokeWidth: 0.2 }));
add('Populares', 'shadow', 'Sombra suave', base('Poppins', { strokeWidth: 0, shadow: true, shadowBlur: 0.3, shadowDist: 0.06 }));
for (const p of HOT.slice(0, 4)) add('Populares', `hl-${p.n}`, `Resaltado ${p.n}`, base('Montserrat', { karaoke: k('color', p.a) }));

/* Palabra a palabra: the word being said changes colour / grows / jumps */
const kfonts: [string, string][] = [
  ['Montserrat', 'Montserrat'],
  ['Anton', 'Anton'],
  ['Poppins', 'Poppins'],
  ['Luckiest Guy', 'Cartoon'],
];
for (const [font, fname] of kfonts)
  for (const p of HOT.slice(0, 5)) add('Palabra a palabra', `pop-${fname}-${p.n}`, `${fname} pop ${p.n}`, base(font, { karaoke: k('pop', p.a) }));
for (const p of HOT) add('Palabra a palabra', `bounce-${p.n}`, `Salto ${p.n}`, base('Archivo Black', { karaoke: k('bounce', p.a) }));
for (const p of HOT.slice(0, 6)) add('Palabra a palabra', `fill-${p.n}`, `Relleno ${p.n}`, base('Montserrat', { karaoke: k('fill', p.a) }), 'fade');
for (const p of HOT.slice(0, 6)) add('Palabra a palabra', `reveal-${p.n}`, `Aparecer ${p.n}`, base('Poppins', { karaoke: k('reveal', p.a) }), 'none');

/* Una palabra: one big word at a time */
for (const [font, fname] of [['Anton', 'Anton'], ['Bebas Neue', 'Titular'], ['Luckiest Guy', 'Cartoon'], ['Bangers', 'Cómic']] as [string, string][])
  for (const p of [{ n: 'blanco', a: '#ffffff' }, ...HOT.slice(0, 3)])
    add('Una palabra', `one-${fname}-${p.n}`, `${fname} ${p.n}`, base(font, { fontSize: 0.085, strokeWidth: 0.18, karaoke: k('one', p.a) }), 'none');

/* Caja: a coloured block behind the word being said */
for (const p of HOT) add('Caja', `box-${p.n}`, `Bloque ${p.n}`, base('Montserrat', { strokeWidth: 0.1, karaoke: k('box', '#ffffff', p.a) }));
for (const p of HOT.slice(0, 6)) add('Caja', `box-dark-${p.n}`, `Bloque oscuro ${p.n}`, base('Poppins', { strokeWidth: 0, background: '#000000', bgOpacity: 0.6, karaoke: k('box', '#ffffff', p.a) }));
for (const p of HOT.slice(0, 4)) add('Caja', `pill-${p.n}`, `Píldora ${p.n}`, base('Inter', { color: '#111111', strokeWidth: 0, background: p.a, bgOpacity: 1, bgRadius: 1, uppercase: false }), 'slide');

/* Neón: glowing letters */
for (const p of [...HOT.slice(3, 8), { n: 'cian', a: '#22d3ee' }, { n: 'blanco', a: '#ffffff' }])
  add('Neón', `neon-${p.n}`, `Neón ${p.n}`, base('Righteous', { color: '#ffffff', strokeWidth: 0, glow: 0.9, glowColor: p.a, uppercase: false }), 'fade');
for (const p of HOT.slice(0, 5)) add('Neón', `neon-k-${p.n}`, `Neón vivo ${p.n}`, base('Orbitron', { strokeWidth: 0, glow: 0.7, glowColor: p.a, karaoke: k('color', p.a) }));

/* Minimal: clean, small, no outline */
for (const [font, n] of [['Inter', 'Inter'], ['DM Sans', 'DM'], ['Work Sans', 'Work'], ['Roboto', 'Roboto'], ['Lato', 'Lato']] as [string, string][]) {
  add('Minimal', `min-${n}`, `${n} limpio`, base(font, { strokeWidth: 0, shadow: true, shadowBlur: 0.25, shadowDist: 0.03, uppercase: false, bold: false, fontSize: 0.045 }), 'fade');
  add('Minimal', `min-${n}-bar`, `${n} con fondo`, base(font, { strokeWidth: 0, background: '#000000', bgOpacity: 0.5, uppercase: false, bold: false, fontSize: 0.042 }), 'fade');
}

/* Cómic: chunky cartoon letters */
for (const [font, n] of [['Bangers', 'Bangers'], ['Luckiest Guy', 'Cartoon'], ['Lilita One', 'Lilita'], ['Chewy', 'Chicle'], ['Titan One', 'Titán']] as [string, string][])
  for (const p of HOT.slice(0, 3)) add('Cómic', `comic-${n}-${p.n}`, `${n} ${p.n}`, base(font, { color: p.a, strokeWidth: 0.22, shadow: true, shadowDist: 0.1, shadowBlur: 0 }));

/* Elegante: serif and soft */
for (const [font, n] of [['Playfair Display', 'Playfair'], ['Cormorant Garamond', 'Cormorant'], ['DM Serif Display', 'Serif'], ['Cinzel', 'Cinzel'], ['Prata', 'Prata']] as [string, string][]) {
  add('Elegante', `ele-${n}`, `${n}`, base(font, { strokeWidth: 0, shadow: true, shadowBlur: 0.3, uppercase: false, bold: false }), 'fade');
  add('Elegante', `ele-${n}-gold`, `${n} dorado`, base(font, { strokeWidth: 0, shadow: true, uppercase: false, karaoke: k('fill', '#f5c451') }), 'fade');
}

/* Gaming */
for (const [font, n] of [['Press Start 2P', 'Pixel'], ['Orbitron', 'Orbitron'], ['Russo One', 'Russo'], ['Black Ops One', 'Militar'], ['Audiowide', 'Audiowide']] as [string, string][])
  for (const p of [HOT[1], HOT[3], HOT[6]]) add('Gaming', `game-${n}-${p.n}`, `${n} ${p.n}`, base(font, { fontSize: font === 'Press Start 2P' ? 0.04 : 0.055, karaoke: k('pop', p.a) }));

/* Retro */
for (const [font, n] of [['Monoton', 'Monoton'], ['Bungee', 'Bungee'], ['Staatliches', 'Staatliches'], ['VT323', 'Terminal'], ['Rubik Mono One', 'Rubik']] as [string, string][])
  for (const p of [HOT[0], HOT[4]]) add('Retro', `retro-${n}-${p.n}`, `${n} ${p.n}`, base(font, { color: p.a, strokeColor: '#1e1b4b', strokeWidth: 0.18, shadow: true, shadowColor: '#1e1b4b', shadowDist: 0.12, shadowBlur: 0 }));

/* Manuscrito */
for (const [font, n] of [['Permanent Marker', 'Rotulador'], ['Caveat', 'Caveat'], ['Kaushan Script', 'Kaushan'], ['Pacifico', 'Pacifico'], ['Shadows Into Light', 'Lápiz']] as [string, string][]) {
  add('Manuscrito', `hand-${n}`, n, base(font, { uppercase: false, strokeWidth: 0.12 }), 'fade');
  add('Manuscrito', `hand-${n}-k`, `${n} resaltado`, base(font, { uppercase: false, strokeWidth: 0.12, karaoke: k('color', '#facc15') }), 'fade');
}

export const CAPTION_TEMPLATES: readonly CaptionTemplate[] = T;
export const captionTemplate = (id: string) => T.find((t) => t.id === id);

/* ---------- emojis y palabras clave ---------- */

/** A few hundred common words (Spanish + English) → an emoji added after the caption that says them. */
const EMOJI: [RegExp, string][] = [
  [/\b(gol|goles|goal)\b/i, '⚽'], [/\b(fútbol|futbol|football|soccer)\b/i, '⚽'], [/\b(dinero|money|euros?|dólares?|pasta)\b/i, '💰'],
  [/\b(amor|love|quiero|corazón)\b/i, '❤️'], [/\b(fuego|fire|increíble|brutal|top)\b/i, '🔥'], [/\b(risa|jaja+|gracioso|funny|lol)\b/i, '😂'],
  [/\b(idea|ideas|truco|tip)\b/i, '💡'], [/\b(rápido|rapido|fast|velocidad)\b/i, '⚡'], [/\b(tiempo|time|reloj|minutos?|horas?)\b/i, '⏰'],
  [/\b(comida|comer|food|hambre)\b/i, '🍔'], [/\b(música|musica|music|canción)\b/i, '🎵'], [/\b(vídeo|video|cámara|camara)\b/i, '🎥'],
  [/\b(ganar|ganamos|win|victoria|campeón|campeones)\b/i, '🏆'], [/\b(perder|perdimos|lose|triste|sad)\b/i, '😢'], [/\b(mira|mirad|look)\b/i, '👀'],
  [/\b(coche|car|carro)\b/i, '🚗'], [/\b(casa|home|hogar)\b/i, '🏠'], [/\b(trabajo|work|oficina)\b/i, '💼'], [/\b(fiesta|party)\b/i, '🎉'],
  [/\b(gracias|thanks|thank)\b/i, '🙏'], [/\b(perfecto|genial|vale)\b/i, '👍'], [/\b(nunca|never|prohibido)\b/i, '🚫'], [/\b(pregunta|why|por qué|porque)\b/i, '❓'],
  [/\b(móvil|movil|teléfono|phone)\b/i, '📱'], [/\b(sol|verano|summer|playa)\b/i, '☀️'], [/\b(frío|frio|invierno|nieve)\b/i, '❄️'],
  [/\b(gym|gimnasio|entrenar|entreno|fuerza)\b/i, '💪'], [/\b(cerebro|pensar|mente)\b/i, '🧠'], [/\b(mundo|world|viaje|viajar)\b/i, '🌍'],
  [/\b(secreto|secret)\b/i, '🤫'], [/\b(dios mío|omg|wow|guau)\b/i, '😱'], [/\b(cien|100)\b/i, '💯'],
];

// \b doesn't know accented letters: real word edges instead
const WORDS = EMOJI.map(([re, e]) => [new RegExp(re.source.replace(/\\b/g, '').replace(/^/, '(?<![\\p{L}\\p{N}])').concat('(?![\\p{L}\\p{N}])'), 'iu'), e] as [RegExp, string]);

export function emojiFor(text: string): string | null {
  for (const [re, e] of WORDS) if (re.test(text)) return e;
  return null;
}

const STOP = new Set('el la los las un una unos unas de del al a en y o que es por para con sin se lo le les me te mi tu su sus nos ya muy más mas pero como este esta esto eso the a an of to in and or is it this that for on with you i'.split(' '));

/** «Palabras clave»: the longest meaningful word of a caption (index among its words), or −1. */
export function keywordIndex(text: string): number {
  const words = text.split(/\s+/).filter(Boolean);
  let best = -1;
  let bestLen = 4; // only words of 5+ letters, or numbers
  words.forEach((w, i) => {
    const clean = w.replace(/[^\p{L}\p{N}]/gu, '');
    if (/^\d+$/.test(clean)) {
      best = i;
      bestLen = 99;
    } else if (!STOP.has(clean.toLowerCase()) && clean.length > bestLen) {
      best = i;
      bestLen = clean.length;
    }
  });
  return best;
}
