import { describe, expect, it } from 'vitest';
import { lookEntries, searchEntries, type SearchEntry } from '../../src/lib/toolSearch';

const tool = (label: string, group: string): SearchEntry => ({ id: label, label, group, kind: 'tool', run: () => {} });
const tools = [tool('Quitar fondo', 'Recorte'), tool('Borrar con IA', 'Borrar'), tool('Luz', 'Retoque'), tool('Niveles', 'Ajustar'), tool('Texto', 'Añadir')];
const all = [...tools, ...lookEntries(true, { effect: () => {}, filter: () => {} })];

describe('photo editor search', () => {
  it('finds tools by name, accents and case ignored', () => {
    expect(searchEntries(all, 'niveles')[0].label).toBe('Niveles');
    expect(searchEntries(all, 'QUITAR fondo')[0].label).toBe('Quitar fondo');
  });
  it('finds tools by what people call them', () => {
    expect(searchEntries(all, 'pelo')[0].label).toBe('Luz');
    expect(searchEntries(all, 'borrar persona')[0].label).toBe('Borrar con IA');
    expect(searchEntries(all, 'letras')[0].label).toBe('Texto');
  });
  it('finds effects (the new artistic ones too), none that only make sense moving', () => {
    expect(searchEntries(all, 'acuarela').some((e) => e.id === 'fx:watercolor')).toBe(true);
    expect(searchEntries(all, 'carboncillo')[0].id).toBe('fx:charcoal');
    expect(all.filter((e) => e.kind === 'effect').length).toBeGreaterThan(80);
  });
  it('an empty query shows nothing', () => {
    expect(searchEntries(all, '  ')).toEqual([]);
  });
});

describe('search words belong to tools only', () => {
  it('"pelo" never brings a filter whose name shares a word with a tool', () => {
    const r = searchEntries(all, 'pelo');
    expect(r.every((e) => e.kind === 'tool')).toBe(true);
  });
});

describe('search in the UI language', () => {
  it('finds a tool by a translated word ("hair" → Retrato)', async () => {
    const en = (await import('../../src/i18n/en.json')).default as Record<string, string>;
    const tr = (s: string) => en[s] ?? s;
    const r = searchEntries([tool('Retrato', 'Retoque'), tool('Niveles', 'Ajustar')], 'hair', tr);
    expect(r[0]?.label).toBe('Retrato');
  });
});
