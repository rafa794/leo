import { describe, expect, it } from 'vitest';
import { filterMusic, toEnglish, type Track } from '../../src/lib/music';

const T = (id: string, t: string, k: string, n: string[], extra: Partial<Track> = {}): Track => ({ id, s: 'i', t, a: 'X', d: 120, b: 100, c: [], m: [], n, v: 0, f: id, L: 'by', k, ...extra });
const tracks = [
  T('bg', 'Waltz', 'piano, cellos, violas, flute, celesta, trumpet, french horn', ['piano', 'cuerdas', 'metales']),
  T('lead', 'Fanfare Time', 'trumpets, trombone, drums', ['metales', 'bateria'], { ld: ['metales'], ai: 1 }),
  T('title', 'Trumpet Morning', 'guitar, bass', ['guitarra', 'bajo']),
  T('none', 'Quiet Bass', 'bass, drums, bassoon', ['bajo', 'bateria']),
  T('solo', 'Night Keys', 'piano', ['piano'], { ld: ['piano'], so: 1, ai: 1 }),
  T('pbg', 'Band', 'drums, guitar, piano', ['bateria', 'guitarra', 'piano'], { ld: ['guitarra'], ai: 1 }),
];
const f = (q: string, extra = {}) => filterMusic(tracks, { q, moods: [], instruments: [], ...extra }).map((t) => t.id);

describe('music search', () => {
  it('trumpet / trumpets / trompeta find the same tracks, the title and the lead first', () => {
    expect(f('trumpet')[0]).toBe('title');
    expect(f('trumpets')).toEqual(f('trumpet'));
    expect(f('trompeta')).toContain('lead');
    expect(f('trumpet')).not.toContain('none');
    expect(f('trumpet').indexOf('lead')).toBeLessThan(f('trumpet').indexOf('bg'));
  });
  it('whole words: bass does not find bassoon-only tracks by substring', () => {
    expect(f('bassoon')).toEqual(['none']);
  });
  it('piano solo puts the solo first and protagonist hides background piano', () => {
    expect(f('piano solo')[0]).toBe('solo');
    expect(f('piano', { lead: true })).not.toContain('pbg');
    expect(f('piano', { lead: true })).toContain('solo');
  });
  it('Spanish words become English for the AI search', () => {
    expect(toEnglish('Piano triste y lento')).toBe('piano sad and slow');
  });
});
