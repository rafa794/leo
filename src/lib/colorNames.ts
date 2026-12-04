/**
 * Names for makeup colours (like a brand's shade names), so a picked colour can be remembered: the nearest named
 * colour in a perceptual space (CIE Lab, plain ΔE). Spanish names (the UI's keys; translated in en/fr/pt.json).
 */
const NAMED: [string, string][] = [
  // nudes / skin
  ['Porcelana', '#f3d9c8'], ['Marfil', '#ecc8b0'], ['Arena', '#e0b393'], ['Beige', '#d4a17e'], ['Miel', '#c48a65'],
  ['Caramelo', '#a8704e'], ['Canela', '#8a5639'], ['Moca', '#6b3f28'], ['Espresso', '#4a2b1c'], ['Nude rosado', '#d6a38c'],
  ['Nude melocotón', '#e3b5a4'], ['Nude canela', '#b8746a'], ['Taupe', '#9a7b6a'], ['Topo', '#7a6158'],
  // reds
  ['Rojo cereza', '#be123c'], ['Rojo pasión', '#e11d48'], ['Rojo fuego', '#dc2626'], ['Carmín', '#b0122f'],
  ['Rojo rubí', '#9f1239'], ['Granate', '#7f1d1d'], ['Burdeos', '#5b1a2a'], ['Vino', '#4a1030'],
  // pinks
  ['Rosa bebé', '#f9a8d4'], ['Rosa chicle', '#f472b6'], ['Fucsia', '#db2777'], ['Frambuesa', '#e0356a'],
  ['Rosa palo', '#e8949a'], ['Rosa antiguo', '#c25563'], ['Rosa empolvado', '#d9737a'], ['Rosa coral', '#fb7185'],
  ['Malva', '#8e4b6b'], ['Berry', '#b4325a'], ['Ciruela', '#6b1a3a'],
  // corals / oranges / browns
  ['Coral', '#fb7d6b'], ['Melocotón', '#f0a07a'], ['Mandarina', '#ea580c'], ['Terracota', '#c2410c'],
  ['Teja', '#9a3412'], ['Óxido', '#7c2d12'], ['Bronce', '#b45309'], ['Cobre', '#d98c5f'], ['Ámbar', '#a16207'],
  ['Chocolate', '#6e3b2a'], ['Cacao', '#5a2e22'], ['Avellana', '#9a5a45'], ['Café', '#3b2416'],
  // bold / eyes
  ['Negro', '#111111'], ['Negro azabache', '#2a1a1f'], ['Gris humo', '#3f3f46'], ['Plata', '#c0c0c8'],
  ['Gris perla', '#9ca3af'], ['Blanco', '#ffffff'], ['Morado', '#6b21a8'], ['Violeta', '#7c3aed'],
  ['Berenjena', '#4c1d95'], ['Lila', '#c084fc'], ['Lavanda', '#e9d5ff'], ['Azul marino', '#1e3a8a'],
  ['Azul eléctrico', '#2563eb'], ['Azul cielo', '#0ea5e9'], ['Azul hielo', '#bfdbfe'], ['Turquesa', '#0f766e'],
  ['Esmeralda', '#16a34a'], ['Verde oliva', '#4d7c0f'], ['Dorado', '#d4af37'], ['Oro viejo', '#b8860b'],
  // highlighters / glow
  ['Champán', '#f7e7ce'], ['Perla', '#fff8f0'], ['Oro', '#ffd98a'], ['Oro rosa', '#f4c2b0'], ['Ópalo', '#f0e6ff'],
  ['Piedra luna', '#e8e4dc'], ['Brillo rosa', '#ffd1dc'], ['Melocotón glow', '#ffd3b0'],
];

function lab(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  const lin = (v: number) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const r = lin((n >> 16) & 255), g = lin((n >> 8) & 255), b = lin(n & 255);
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, y = 0.2126 * r + 0.7152 * g + 0.0722 * b, z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}
const LABS = NAMED.map(([name, hex]) => [name, lab(hex)] as const);
const cache = new Map<string, string>();

/** The makeup name of a colour (the nearest named one). */
export function colorName(hex: string): string {
  const key = hex.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const [L, a, b] = lab(key);
  let best = '', bd = Infinity;
  for (const [name, [L2, a2, b2]] of LABS) {
    const d = (L - L2) ** 2 + (a - a2) ** 2 + (b - b2) ** 2;
    if (d < bd) (bd = d, (best = name));
  }
  cache.set(key, best);
  return best;
}
