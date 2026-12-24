import { describe, expect, it } from 'vitest';
import { EFFECTS, EFFECT_GROUPS, HIDDEN_EFFECTS, effectDef } from '../../src/lib/effects';

describe('effects catalog', () => {
  it('has unique ids and shader codes', () => {
    expect(new Set(EFFECTS.map((e) => e.id)).size).toBe(EFFECTS.length);
    // families (codes ≥ 30) share a code and differ by their settings: code + settings must be unique
    expect(new Set(EFFECTS.map((e) => `${e.code}|${(e.p ?? []).join(',')}|${e.overlay ?? ''}`)).size).toBe(EFFECTS.length);
    expect(EFFECTS.every((e) => (e.code > 0 || e.echo) && e.intensity > 0 && e.intensity <= 100)).toBe(true);
  });
  it('every gallery group lists known effects, and every effect is in a group', () => {
    const grouped = EFFECT_GROUPS.flatMap(([, ids]) => ids);
    expect(grouped.every((id) => effectDef(id))).toBe(true);
    expect(EFFECTS.every((e) => grouped.includes(e.id) !== HIDDEN_EFFECTS.includes(e.id))).toBe(true);
  });
});
