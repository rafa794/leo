import { describe, expect, it } from 'vitest';
import * as kf from '../../src/lib/keyframes';
import { ed, fakeMedia, mediaClips, resetEditor } from './helpers';

describe('keyframes', () => {
  it('interpolates linearly between keys and holds the ends', () => {
    const keys = [
      { t: 1, v: 0 },
      { t: 3, v: 10 },
    ];
    expect(kf.interp(keys, 0)).toBe(0);
    expect(kf.interp(keys, 2)).toBe(5);
    expect(kf.interp(keys, 9)).toBe(10);
  });

  it('interpolates scale geometrically (even zoom)', () => {
    const keys = [
      { t: 0, v: 1 },
      { t: 2, v: 4 },
    ];
    expect(kf.interp(keys, 1, 'transform.scale')).toBeCloseTo(2);
  });

  it('curves: ease in starts slow, ease out ends slow, in-out is symmetric; ends always reached', () => {
    // the curve sits on the key the movement arrives at
    const mk = (e?: 'in' | 'out' | 'inout') => [
      { t: 0, v: 0 },
      { t: 1, v: 100, ...(e ? { e } : {}) },
    ];
    expect(kf.interp(mk(), 0.25)).toBeCloseTo(25);
    expect(kf.interp(mk('in'), 0.25)).toBeLessThan(25);
    expect(kf.interp(mk('out'), 0.25)).toBeGreaterThan(25);
    expect(kf.interp(mk('inout'), 0.5)).toBeCloseTo(50);
    expect(kf.interp(mk('inout'), 0.25)).toBeLessThan(25);
    for (const e of ['in', 'out', 'inout'] as const) {
      expect(kf.interp(mk(e), 0)).toBe(0);
      expect(kf.interp(mk(e), 1)).toBe(100);
    }
  });

  it('curves survive moving a keyframe and changing its value; set / clear on a diamond', () => {
    resetEditor(fakeMedia());
    ed().addMediaClip('m1');
    let c = mediaClips()[0];
    c = kf.setValues(c, 1, { opacity: 0.2, 'transform.x': 5 }, true);
    c = kf.setValues(c, 3, { opacity: 1, 'transform.x': 50 }, true);
    const s = kf.srcTime(c, 1);
    c = kf.setEaseAt(c, s, 'out');
    expect(kf.easeAt(c, s)).toBe('out');
    expect(c.keyframes!['transform.x']![0].e).toBe('out');
    expect(kf.hasKeyBefore(c, s)).toBe(false); // nothing arrives at the first one
    expect(kf.hasKeyBefore(c, kf.srcTime(c, 3))).toBe(true);
    c = kf.setValues(c, 1, { opacity: 0.4 });
    expect(c.keyframes!.opacity![0]).toEqual({ t: s, v: 0.4, e: 'out' });
    c = kf.moveKeys(c, s, s + 0.5);
    expect(kf.easeAt(c, s + 0.5)).toBe('out');
    c = kf.setEaseAt(c, s + 0.5, undefined);
    expect(kf.easeAt(c, s + 0.5)).toBeUndefined();
    expect('e' in c.keyframes!.opacity![0]).toBe(false);
  });

  it('reversing keys mirrors the curves onto the other end of each stretch', () => {
    // 0→1 arrives with 'in', 1→3 even, 3→4 arrives with 'out'
    const keys = [
      { t: 0, v: 0 },
      { t: 1, v: 10, e: 'in' as const },
      { t: 3, v: 20 },
      { t: 4, v: 0, e: 'out' as const },
    ];
    const r = kf.reverseKeys(keys, (t) => 4 - t);
    expect(r.map((k) => k.t)).toEqual([0, 1, 3, 4]);
    // backwards: 0→1 (was 3→4, 'out') arrives with 'in'; 1→3 even; 3→4 (was 0→1, 'in') arrives with 'out'
    expect(r.map((k) => k.e)).toEqual([undefined, 'in', undefined, 'out']);
    // the reversed movement passes through the same values backwards
    for (const t of [0.3, 1.7, 3.6]) expect(kf.interp(r, 4 - t)).toBeCloseTo(kf.interp(keys, t));
  });

  it('withPath / getPath work on nested values without mutating', () => {
    const o = { transform: { x: 1 } };
    const n = kf.withPath(o, 'transform.y', 5);
    expect(kf.getPath(n, 'transform.y')).toBe(5);
    expect(kf.getPath(n, 'transform.x')).toBe(1);
    expect(o).toEqual({ transform: { x: 1 } });
  });

  it('source time and timeline time are inverse, with speed', () => {
    resetEditor(fakeMedia());
    ed().addMediaClip('m1');
    const c = { ...mediaClips()[0], start: 2, trimStart: 1, speed: 2 };
    expect(kf.srcTime(c, 4)).toBe(5);
    expect(kf.timelineTime(c, kf.srcTime(c, 3.3))).toBeCloseTo(3.3);
  });

  it('a key added before a split does not affect the new right part', () => {
    resetEditor(fakeMedia());
    ed().addMediaClip('m1');
    const id = mediaClips()[0].id;
    ed().setTime(1);
    ed().select([id]);
    ed().toggleKeys(id, ['transform.x']); // the diamond button
    ed().setValues(id, { 'transform.x': 0.3 });
    ed().setTime(2);
    ed().setValues(id, { 'transform.x': -0.3 });
    expect(Object.keys(mediaClips()[0].keyframes ?? {})).toContain('transform.x');
    ed().setTime(5);
    ed().select([id]);
    ed().splitAtPlayhead();
    const [left, right] = [...mediaClips()].sort((a, b) => a.start - b.start);
    expect(kf.liveKeys(left, 'transform.x').length).toBe(2);
    expect(kf.liveKeys(right, 'transform.x').length).toBe(0);
    expect(right.keyframes?.['transform.x']?.length ?? 0).toBe(0);
  });
});

describe('keyframes on texts', () => {
  const text = (over: Record<string, unknown> = {}) =>
    ({ start: 10, duration: 4, style: { x: 0.5, y: 0.5, color: '#ff0000' }, ...over }) as unknown as import('../../src/lib/keyframes').KClip & { style: Record<string, unknown> };
  it('colours move smoothly between keyframes (each channel)', async () => {
    const kf = await import('../../src/lib/keyframes');
    let c = text();
    c = kf.setValues(c, 10, { 'style.color': 0xff0000 }, true);
    c = kf.setValues(c, 12, { 'style.color': 0x0000ff }, true);
    const mid = kf.animated(c, 11) as unknown as { style: { color: string } };
    expect(mid.style.color).toBe('#800080');
    expect((kf.animated(c, 13) as unknown as { style: { color: string } }).style.color).toBe('#0000ff');
  });
  it('unset text settings start from their defaults, not 0', async () => {
    const kf = await import('../../src/lib/keyframes');
    const c = kf.toggleKeys(text(), 11, ['style.scale', 'style.opacity']);
    expect(c.keyframes?.['style.scale']?.[0].v).toBe(1);
    expect(c.keyframes?.['style.opacity']?.[0].v).toBe(1);
  });
  it('a split / trimmed text keeps its keys on the same moments (trimStart)', async () => {
    const kf = await import('../../src/lib/keyframes');
    let c = text();
    c = kf.setValues(c, 11, { 'style.x': 0.2 }, true);
    c = kf.setValues(c, 13, { 'style.x': 0.8 }, true);
    // the right half of a cut at 12 s: starts at 12, 2 s of the text already gone
    const right = { ...c, start: 12, duration: 2, trimStart: 2 };
    // its own key is still at 13 s (like video clips, each piece only animates with the keys inside it)
    expect(kf.keyTimes(right).map((s) => kf.timelineTime(right, s))).toEqual([13]);
    expect(kf.valueAt(right, 'style.x', 13)).toBeCloseTo(0.8);
    const left = { ...c, duration: 2 };
    expect(kf.keyTimes(left).map((s) => kf.timelineTime(left, s))).toEqual([11]);
  });
});
