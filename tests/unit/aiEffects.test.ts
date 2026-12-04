import { describe, expect, it } from 'vitest';
import { AI_FX, AI_FX_GROUPS, aiFxDef } from '../../src/lib/aiEffects';

describe('Efectos IA catalog', () => {
  it('has unique ids, known groups and sane defaults', () => {
    const ids = AI_FX.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = new Set(AI_FX_GROUPS.map(([g]) => g));
    for (const d of AI_FX) {
      expect(groups.has(d.group)).toBe(true);
      expect(d.intensity).toBeGreaterThan(0);
      expect(d.intensity).toBeLessThanOrEqual(100);
      if (d.color) expect(d.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // every group offers several looks
    for (const g of groups) expect(AI_FX.filter((d) => d.group === g).length).toBeGreaterThanOrEqual(6);
    expect(aiFxDef('line')?.group).toBe('Contorno');
    expect(aiFxDef('nope')).toBeUndefined();
  });
});
