import { describe, expect, it } from 'vitest';
import { dubSpeed, translationRoute, TRANSLATE_LANGS } from '../../src/ai/translateRoute';

describe('video translator route', () => {
  it('uses a direct model when there is one', () => {
    expect(translationRoute('es', 'en').map((s) => s.model)).toEqual(['Xenova/opus-mt-es-en']);
  });
  it('goes through English otherwise, and Portuguese via the Romance models', () => {
    expect(translationRoute('fr', 'de').map((s) => s.model)).toEqual(['Xenova/opus-mt-fr-en', 'Xenova/opus-mt-en-de']);
    const pt = translationRoute('es', 'pt');
    expect(pt.map((s) => s.model)).toEqual(['Xenova/opus-mt-es-en', 'Xenova/opus-mt-en-ROMANCE']);
    expect(pt[1].prefix).toContain('>>pt_br<<');
  });
  it('every pair works and every model is pinned', () => {
    for (const a of TRANSLATE_LANGS)
      for (const b of TRANSLATE_LANGS) for (const s of translationRoute(a.id, b.id)) expect(s.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(translationRoute('it', 'it')).toEqual([]);
  });
  it('speeds the dub up only when needed, up to a limit', () => {
    expect(dubSpeed(1, 2)).toBe(1);
    expect(dubSpeed(3, 2)).toBe(1.5);
    expect(dubSpeed(2.4, 2)).toBeCloseTo(1.2);
  });
});
