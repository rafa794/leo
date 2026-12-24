// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { BUILTIN_LUTS, FILTER_GROUPS, GALLERY_LUTS, hasLut, lutName } from '../../src/lib/gl';

describe('built-in filters (item 15: many more, generated)', () => {
  it('has many filters, each with a unique id', () => {
    const ids = BUILTIN_LUTS.map(([id]) => id);
    expect(ids.length).toBeGreaterThanOrEqual(90);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every gallery entry is a real filter and no category is empty', () => {
    for (const [group, ids] of FILTER_GROUPS) {
      expect(ids.length, group).toBeGreaterThan(0);
      for (const id of ids) expect(hasLut(id), `${group}: ${id}`).toBe(true);
    }
  });

  it('the gallery offers 40–60 looks (24 Dec 2026 redo), old ids still resolve', () => {
    expect(GALLERY_LUTS.length).toBeGreaterThanOrEqual(40);
    expect(GALLERY_LUTS.length).toBeLessThanOrEqual(60);
    expect(lutName('a-retrato400')).toBe('Retrato 400');
    expect(hasLut('cine') && hasLut('g-crema')).toBe(true);
  });

  it('generated filters build on demand', () => {
    expect(lutName('g-crema')).toBe('Crema');
  });
});

