import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FONTS } from '../../src/lib/fonts';
import { ANIMS, animState, BUBBLES, TEXT_EFFECTS, TEXT_TEMPLATES, textAnims } from '../../src/lib/textStyles';
import type { TextClip } from '../../src/types';

const clip = (anim?: TextClip['anim'], animation: TextClip['animation'] = 'none'): TextClip => ({
  id: 't',
  type: 'text',
  trackId: 'x',
  start: 10,
  duration: 4,
  text: 'Hola mundo',
  style: { fontFamily: 'Montserrat', fontSize: 0.07, color: '#fff', bold: true, italic: false, strokeColor: '#000', strokeWidth: 0.1, background: '', align: 'center', x: 0.5, y: 0.5, shadow: false, uppercase: false },
  animation,
  anim,
});

describe('text fonts', () => {
  it('every font of the catalog ships with the app (regular weight, latin)', () => {
    expect(FONTS.length).toBeGreaterThan(60);
    for (const f of FONTS) expect(existsSync(join('public', 'fonts', f.id, `latin-${f.weights[0]}.woff2`)), f.family).toBe(true);
  });
  it('templates only use fonts that ship with the app', () => {
    const families = new Set(FONTS.map((f) => f.family));
    for (const t of TEXT_TEMPLATES) if (t.style.fontFamily) expect(families.has(t.style.fontFamily), `${t.name}: ${t.style.fontFamily}`).toBe(true);
  });
  it('templates use effects, bubbles and animations that exist', () => {
    const fx = new Set(TEXT_EFFECTS.map((e) => e.id));
    const bub = new Set(BUBBLES.map((b) => b.id));
    for (const t of TEXT_TEMPLATES) {
      if (t.style.effect) expect(fx.has(t.style.effect), t.name).toBe(true);
      if (t.style.bubble) expect(bub.has(t.style.bubble), t.name).toBe(true);
      for (const k of ['in', 'out', 'loop'] as const) if (t.anim?.[k]) expect(ANIMS[k].some((a) => a.id === t.anim![k]!.id), `${t.name} ${k}`).toBe(true);
    }
  });
});

describe('text animations', () => {
  it('older projects keep their entrance', () => {
    expect(textAnims(clip(undefined, 'pop')).in?.id).toBe('pop');
    expect(textAnims(clip(undefined, 'slide')).in?.id).toBe('up');
    expect(textAnims(clip(undefined, 'none'))).toEqual({});
  });
  it('entrances start hidden/moved and end at rest; exits the other way round', () => {
    for (const a of ANIMS.in) {
      const c = clip({ in: { id: a.id, dur: 0.5 } });
      const end = animState(c, 10.6);
      expect(end.alpha, a.id).toBeCloseTo(1);
      expect(end.scale * end.sx * end.sy, a.id).toBeCloseTo(1);
      expect(Math.abs(end.dx) + Math.abs(end.dy) + Math.abs(end.rot) + end.blur, a.id).toBeLessThan(1e-6);
      expect(end.wipe).toBe(1);
      expect(end.reveal).toBe(1);
      for (const f of end.chars) {
        const v = f(0, 5, 0, 2);
        expect(v.alpha ?? 1, a.id).toBeCloseTo(1);
        expect(Math.abs(v.dy ?? 0), a.id).toBeLessThan(1e-6);
      }
      const start = animState(c, 10);
      const hidden = start.alpha < 0.05 || start.scale * start.sx * start.sy < 0.05 || start.wipe < 0.05 || start.reveal < 0.05 || Math.abs(start.dx) + Math.abs(start.dy) > 0.5 || start.blur > 0.2 || start.chars.length > 0;
      expect(hidden, a.id).toBe(true);
    }
    for (const a of ANIMS.out) {
      const c = clip({ out: { id: a.id, dur: 0.5 } });
      const mid = animState(c, 11);
      expect(mid.alpha, a.id).toBeCloseTo(1);
      const end = animState(c, 13.9999);
      const gone = end.alpha < 0.05 || end.scale * end.sx * end.sy < 0.05 || end.wipe < 0.05 || end.reveal < 0.05 || Math.abs(end.dx) + Math.abs(end.dy) > 0.5 || end.blur > 0.2 || end.chars.length > 0;
      expect(gone, a.id).toBe(true);
    }
  });
  it('loops keep going and stay near rest', () => {
    for (const a of ANIMS.loop) {
      const c = clip({ loop: { id: a.id, dur: 1 } });
      for (const t of [10.1, 11.37, 13.8]) {
        const s = animState(c, t);
        expect(s.scale, a.id).toBeGreaterThan(0.8);
        expect(s.scale, a.id).toBeLessThan(1.2);
        expect(Math.abs(s.dx) + Math.abs(s.dy), a.id).toBeLessThan(0.5);
      }
    }
  });
});

describe('text catalog, more', () => {
  it('template stickers exist; every effect group has effects; presets draw with a known drawing', async () => {
    const { EFFECT_CATS, effectsIn, effectAlgo, TEMPLATE_CATS, templatesIn } = await import('../../src/lib/textStyles');
    for (const t of TEXT_TEMPLATES) for (const d of t.style.deco ?? []) expect(existsSync(join('public', 'stickers', d.file)), `${t.name}: ${d.file}`).toBe(true);
    for (const c of EFFECT_CATS) expect(effectsIn(c).length, c).toBeGreaterThan(2);
    for (const c of TEMPLATE_CATS) expect(templatesIn(c).length, c).toBeGreaterThan(2);
    expect(effectAlgo('neon-pink')).toBe('neon');
    expect(effectAlgo('outline')).toBe('');
    expect(effectAlgo('gold')).toBe('gold');
    expect(new Set(TEXT_TEMPLATES.map((t) => t.name)).size).toBe(TEXT_TEMPLATES.length);
    expect(TEXT_TEMPLATES.length).toBeGreaterThanOrEqual(60);
  });
  it('the voice bank only has voices that allow any use', async () => {
    const { VOICES } = await import('../../src/lib/tts');
    expect(new Set(VOICES.map((v) => v.id)).size).toBe(VOICES.length);
    for (const v of VOICES) expect(v.license, v.id).not.toMatch(/NC|non-?commercial/i);
    for (const l of ['es', 'en', 'fr', 'pt']) expect(VOICES.filter((v) => v.lang === l).length, l).toBeGreaterThan(1);
  });
});
