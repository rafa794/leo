import { describe, expect, it } from 'vitest';
import { dubSpeed, firefoxRoute, translationRoute, TRANSLATE_LANGS } from '../../src/ai/translateRoute';

describe('video translator route', () => {
  it('Android: every pair has its Firefox models, through English when neither side is English', () => {
    for (const a of TRANSLATE_LANGS)
      for (const b of TRANSLATE_LANGS) {
        const r = firefoxRoute(a.id, b.id);
        expect(r.length).toBe(a.id === b.id ? 0 : a.id === 'en' || b.id === 'en' ? 1 : 2);
        for (const s of r) expect(s.model + s.vocab).not.toContain('undefined');
      }
    expect(firefoxRoute('es', 'pt').map((s) => s.model.slice(0, 5))).toEqual(['es-en', 'en-pt']);
  });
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
