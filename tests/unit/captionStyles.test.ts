import { describe, expect, it } from 'vitest';
import { CAPTION_CATS, CAPTION_TEMPLATES, emojiFor, keywordIndex } from '../../src/lib/captionStyles';
import { activeWord } from '../../src/lib/textDraw';

describe('Plantillas de subtítulos', () => {
  it('has ~150 templates with unique ids in known categories', () => {
    expect(CAPTION_TEMPLATES.length).toBeGreaterThanOrEqual(140);
    expect(new Set(CAPTION_TEMPLATES.map((t) => t.id)).size).toBe(CAPTION_TEMPLATES.length);
    for (const t of CAPTION_TEMPLATES) expect(CAPTION_CATS as readonly string[]).toContain(t.cat);
  });
  it('adds emojis on whole words only (accents too)', () => {
    expect(emojiFor('Qué GOL más bonito')).toBe('⚽');
    expect(emojiFor('mi móvil nuevo')).toBe('📱');
    expect(emojiFor('goleador nosotros')).toBeNull();
  });
  it('picks a keyword', () => {
    expect(keywordIndex('hoy vamos a entrenar fuerte')).toBe(3);
    expect(keywordIndex('son 25 euros')).toBe(1);
    expect(keywordIndex('y a la')).toBe(-1);
  });
  it('walks through the words in time', () => {
    const w = ['hola', 'qué', 'tal'];
    expect(activeWord(w, 0).i).toBe(0);
    expect(activeWord(w, 0.99).i).toBe(2);
    expect(activeWord(w, 0.5).i).toBe(1);
  });
});
