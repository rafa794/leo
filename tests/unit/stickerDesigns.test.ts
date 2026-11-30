import { describe, expect, it } from 'vitest';
import fonts from '../../src/lib/fonts.json';
import illustrations from '../../src/lib/illustrationCatalog.json';
import { DESIGN_CATS, DESIGN_SUBS, DESIGNS } from '../../src/lib/stickerDesigns';

describe('stickers drawn by code', () => {
  const families = new Set((fonts as { family: string }[]).map((f) => f.family));
  it('has ~100 designs in every group, with real fonts and colours', () => {
    expect(DESIGNS.length).toBeGreaterThan(100);
    expect(new Set(DESIGNS.map((d) => d.id)).size).toBe(DESIGNS.length);
    for (const [c] of DESIGN_CATS) expect(DESIGNS.filter((d) => d.cat === c).length, c).toBeGreaterThan(10);
    for (const [s] of DESIGN_SUBS) expect(DESIGNS.some((d) => d.sub === s), s).toBe(true);
    for (const d of DESIGNS) {
      for (const f of d.fonts ?? []) expect(families.has(f), `${d.id}: ${f}`).toBe(true);
      for (const c of d.colors) expect(c, d.id).toMatch(/^#[0-9a-f]{6}$/i);
      // a text design names a font to load before drawing
      if (d.text) expect(d.fonts?.length, d.id).toBeGreaterThan(0);
    }
  });
});

describe('illustrated sticker catalog', () => {
  it('thousands of pictures from the free packs, unique ids', () => {
    const items = illustrations as { id: string; s: string; c: string; n: { en?: string } }[];
    expect(items.length).toBeGreaterThan(3000);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const s of ['p', 'h', 'l', 'k', 'g']) expect(items.filter((i) => i.s === s).length, s).toBeGreaterThan(20);
    for (const i of items) expect(i.n.en || (i.n as { es?: string }).es, i.id).toBeTruthy();
  });
});
