import { describe, expect, it } from 'vitest';
import { EFFECTS, EFFECT_GROUPS, HIDDEN_EFFECTS, effectDef } from '../../src/lib/effects';

describe('effects catalog', () => {
  it('has ~150 effects, unique ids, every one in a group', () => {
    const ids = EFFECTS.map((e) => e.id);
    expect(ids.length).toBeGreaterThanOrEqual(150);
    expect(new Set(ids).size).toBe(ids.length);
    const grouped = new Set(EFFECT_GROUPS.flatMap(([, g]) => g));
    for (const id of ids) expect(grouped.has(id) !== HIDDEN_EFFECTS.includes(id), id).toBe(true);
    for (const id of grouped) expect(effectDef(id)).toBeDefined();
  });
  it('photo editor still gets plenty (motion-only effects are hidden there)', () => {
    const still = EFFECTS.filter((e) => !e.motion);
    expect(still.length).toBeGreaterThanOrEqual(120);
    expect(effectDef('shake')?.motion).toBe(true);
    expect(effectDef('confetti')?.motion).toBeFalsy();
  });
  it('family effects carry their settings', () => {
    for (const e of EFFECTS.filter((x) => x.code >= 30 && [30, 31, 32, 40, 41, 42, 43, 44, 53, 63, 80, 81, 83, 93, 94, 98, 99, 100, 102, 105, 113, 116].includes(x.code))) expect(e.p, e.id).toBeDefined();
  });
});
