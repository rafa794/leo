import { describe, expect, it } from 'vitest';
import catalog from '../../src/lib/glTransitions.json';
import { isTransition, TRANSITION_CATS, TRANSITIONS, TRENDING } from '../../src/lib/transitions';

describe('GL transitions catalog', () => {
  const cats = new Set(TRANSITION_CATS.map(([c]) => c));
  it('has hundreds, each with a name, a known group and a program with its settings fixed', () => {
    expect(catalog.length).toBeGreaterThan(300);
    for (const t of catalog) {
      expect(t.id.startsWith('gl:')).toBe(true);
      expect(t.n.es && t.n.en).toBeTruthy();
      expect(cats.has(t.c)).toBe(true);
      expect(t.glsl).toMatch(/vec4\s+transition\s*\(/);
      // only the two pictures, progress and ratio come from outside
      expect(t.glsl.replace(/uniform\s+float\s+(progress|ratio)\s*;/g, '')).not.toMatch(/^\s*uniform\s/m);
      expect(/MIT|BSD/i.test(t.l)).toBe(true);
    }
    expect(new Set(catalog.map((t) => t.id)).size).toBe(catalog.length);
  });
  it('every group has something and the trending page only lists real ones', () => {
    for (const c of cats) expect(catalog.some((t) => t.c === c) || TRANSITIONS.some((t) => t.c === c)).toBe(true);
    const ids = new Set([...catalog.map((t) => t.id), ...TRANSITIONS.map((t) => t.id)]);
    for (const id of TRENDING) expect(ids.has(id), id).toBe(true);
    expect(isTransition('gl:Cube')).toBe(true);
    expect(isTransition('nope')).toBe(false);
  });
});
