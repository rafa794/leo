import { EFFECTS, EFFECT_GROUPS } from './effects';

/**
 * The photo editor's search (🔍): every tool, effect and filter by its name or by what you'd call it ("pelo",
 * "quitar persona", "letras"…), in Spanish and in the UI language. Each platform passes its own tools (they open
 * differently: left panel / docked sheet); effects and filters are shared. Matching is pure: unit-tested.
 */
export interface SearchEntry {
  id: string;
  label: string;
  /** where it lives ("Ajustar", "Efectos · Artístico"…) */
  group: string;
  kind: 'tool' | 'effect' | 'filter';
  words?: string;
  run: () => void;
}

export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** What people call things: matched against the tool's label (a part of it is enough). */
const WORDS: [string, string][] = [
  ['Lienzo', 'formato instagram tiktok youtube historia story red social proporcion'],
  ['Recort', 'cortar encuadrar crop'],
  ['Girar', 'rotar voltear espejo zoom ampliar angulo'],
  ['Voltear', 'espejo invertir'],
  ['erspectiva', 'enderezar torcido inclinado horizonte'],
  ['amaño', 'pixeles resolucion redimensionar'],
  ['Ajust', 'brillo contraste exposicion saturacion color luz temperatura automatico'],
  ['Niveles', 'histograma negro blanco'],
  ['Curvas', 'tono contraste'],
  ['color', 'cambiar color sustituir reemplazar'],
  ['Pincel de ajustes', 'aclarar oscurecer zona local pintar'],
  ['Mejorar', 'calidad nitidez enfocar hd resolucion borroso ampliar'],
  ['Retrato', 'cara piel belleza rostro granos ojos pelo cabello maquillaje luz'],
  ['Forma de la cara', 'cara ojos nariz labios cejas mentón adelgazar'],
  ['Piel', 'granos acne arrugas ojeras suavizar dientes'],
  ['Maquillaje', 'labios pintalabios colorete cejas'],
  ['Luz', 'pelo cabello brillo flash contraluz'],
  ['Remodelar', 'licuar deformar cuerpo cintura adelgazar'],
  ['Borrar', 'eliminar quitar persona objeto borrar cosas limpiar'],
  ['Clonar', 'copiar tapar'],
  ['Mosaico', 'pixelar censurar matricula ocultar'],
  ['Desenfoc', 'difuminar blur ocultar'],
  ['Quitar fondo', 'recortar persona silueta fondo transparente png'],
  ['Borrador', 'borrar parte capa'],
  ['Integrar', 'fusionar mezclar cara pegar montaje'],
  ['Máscara', 'forma circulo corazon estrella degradado'],
  ['Fondo', 'color desenfocado transparente'],
  ['Marco', 'borde forma corazon circulo'],
  ['Texto', 'letras titulo escribir frase'],
  ['Stickers', 'emoji pegatinas formas figuras'],
  ['Pincel', 'dibujar pintar garabato neon rotulador'],
  ['Añadir foto', 'capa superponer otra imagen'],
  ['Filtros', 'look estilo color'],
  ['Efectos', 'efecto'],
  ['Texturas', 'luz destello polvo grano'],
];
// the word lists are translated whole (in en / fr / pt.json), so "hair" finds «Retrato» too
const wordsFor = (label: string, tr: (s: string) => string) =>
  WORDS.filter(([k]) => label.includes(k))
    .map(([, w]) => `${w} ${tr(w)}`)
    .join(' ');

/** Effects and filters as search results (`apply` decides what happens on each platform). */
export function lookEntries(
  photo: boolean,
  apply: { effect: (id: string) => void; filter: (id: string) => void },
  filters: { luts: [string, string][]; groups: [string, string[]][] } = { luts: [], groups: [] },
): SearchEntry[] {
  const out: SearchEntry[] = [];
  const seen = new Set<string>();
  for (const [g, ids] of EFFECT_GROUPS)
    for (const id of ids) {
      const d = EFFECTS.find((e) => e.id === id);
      if (!d || seen.has(id) || (photo && d.motion)) continue;
      seen.add(id);
      out.push({ id: `fx:${id}`, label: d.name, group: `Efectos · ${g}`, kind: 'effect', words: g === 'Artístico' ? 'arte pintura dibujo art painting drawing peinture dessin pintura desenho' : '', run: () => apply.effect(id) });
    }
  const fg = new Map<string, string>();
  for (const [g, ids] of filters.groups) for (const id of ids) if (!fg.has(id)) fg.set(id, g);
  for (const [id, name] of filters.luts) out.push({ id: `lut:${id}`, label: name, group: `Filtros · ${fg.get(id) ?? 'Todos'}`, kind: 'filter', run: () => apply.filter(id) });
  return out;
}

/** Ranked matches: every word of the query must be found (label, its group, or what people call it). */
export function searchEntries(all: SearchEntry[], q: string, tr: (s: string) => string = (s) => s, limit = 40): SearchEntry[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: [number, SearchEntry][] = [];
  for (const e of all) {
    const label = fold(`${e.label} ${tr(e.label)}`);
    const rest = fold(`${e.words ?? ''} ${e.kind === 'tool' ? wordsFor(e.label, tr) : ''} ${e.group} ${tr(e.group)}`); // what people call a TOOL (not «Luz de luna» for «pelo»)
    let score = e.kind === 'tool' ? 3 : 0;
    let ok = true;
    for (const w of words) {
      const re = new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
      if (re.test(label)) score += 10;
      else if (label.includes(w)) score += 6;
      else if (re.test(rest)) score += 4;
      else if (w.length >= 4 && rest.includes(w)) score += 2;
      else {
        ok = false;
        break;
      }
    }
    if (ok) scored.push([score, e]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, e]) => e);
}
