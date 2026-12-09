import { describe, expect, it } from 'vitest';
import { area, buildFont, cellToGlyph, parseFont, traceBitmap, withAccents, type Glyph } from '../../src/lib/handFontCore';

/** a w×h bitmap with a filled ring (outer square minus inner square) */
function ring(w = 40, h = 40) {
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const outer = x >= 8 && x < 32 && y >= 10 && y < 30;
      const inner = x >= 14 && x < 26 && y >= 16 && y < 24;
      ink[y * w + x] = outer && !inner ? 1 : 0;
    }
  return ink;
}
const box = (x0: number, y0: number, x1: number, y1: number): Glyph => ({ contours: [[x0, y0, x1, y0, x1, y1, x0, y1]] });

describe('Fuente con tu letra', () => {
  it('traces a ring into an outer loop and a hole of opposite winding', () => {
    const loops = traceBitmap(ring(), 40, 40);
    expect(loops.length).toBe(2);
    expect(Math.sign(area(loops[0]))).toBe(-Math.sign(area(loops[1])));
  });

  it('builds a font that parses back with the right characters and widths', () => {
    const g = cellToGlyph(traceBitmap(ring(), 40, 40), 40);
    const buf = buildFont({ family: 'Mi letra', glyphs: { A: [g], a: [box(0, 0, 400, 480)], '´': [box(0, 0, 80, 150)], l: [box(0, 0, 100, 700), box(0, 0, 120, 690)] } });
    const f = parseFont(buf);
    expect(f.names.fontFamily.en).toBe('Mi letra');
    const A = f.charToGlyph('A');
    expect(A.unicode).toBe(65);
    expect(A.advanceWidth).toBeGreaterThan(500);
    expect(f.charToGlyph('a').advanceWidth).toBe(520);
    // á is built from a + ´ ; the mark itself is not a character of the font
    expect(f.charToGlyph('á').unicode).toBe(0xe1);
    expect(f.charToGlyph('´').index).toBe(0);
    // "ll" uses the two drawn versions (ligature)
    expect(f.stringToGlyphs('ll').length).toBe(1);
  });

  it('only builds accents it has both parts for', () => {
    const all = withAccents({ e: [box(0, 0, 300, 480)] });
    expect(all.é).toBeUndefined();
  });
});
