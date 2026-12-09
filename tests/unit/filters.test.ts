// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { BUILTIN_LUTS, FILTER_GROUPS, hasLut, lutName } from '../../src/lib/gl';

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

  it('generated filters build on demand', () => {
    expect(lutName('g-crema')).toBe('Crema');
  });
});

