import { describe, expect, it } from 'vitest';
import { MAIN_TRACK, useEditor } from '../../src/store/editor';
import { transitionState, transitionWindows } from '../../src/lib/transitions';
import { flattenLeaves } from '../../src/lib/timeline';
import type { Clip, MediaClip } from '../../src/types';

const clip = (id: string, start: number, duration: number, extra: Partial<MediaClip> = {}): Clip =>
  ({ id, type: 'video', trackId: MAIN_TRACK, start, duration, mediaId: 'm', trimStart: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...extra }) as unknown as Clip;

describe('transitions between main-track clips', () => {
  it('are centred on the cut and both clips are on screen during them', () => {
    const clips = [clip('a', 0, 4, { transition: { id: 'fade', duration: 1 } }), clip('b', 4, 4)];
    const w = transitionWindows(clips);
    expect(w.get('a')?.post).toMatchObject({ cut: 4, h: 0.5 });
    expect(w.get('b')?.pre).toMatchObject({ cut: 4, h: 0.5 });
    expect(transitionState(w.get('a'), 3.75)).toMatchObject({ role: 'out', p: 0.25 });
    expect(transitionState(w.get('b'), 4.25)).toMatchObject({ role: 'in', p: 0.75 });
    expect(transitionState(w.get('a'), 2)).toBeNull();
    // the picture of each clip spans the transition; the sound doesn't
    const [la, lb] = flattenLeaves(clips, [{ id: MAIN_TRACK, kind: 'video', muted: false } as never]);
    expect([la.t0, la.t1, la.v0, la.v1]).toEqual([0, 4, 0, 4.5]);
    expect([lb.t0, lb.t1, lb.v0, lb.v1]).toEqual([4, 8, 3.5, 8]);
  });
  it('never lasts more than the shorter clip allows, and the last clip has none', () => {
    const w = transitionWindows([clip('a', 0, 0.6, { transition: { id: 'fade', duration: 3 } }), clip('b', 0.6, 4, { transition: { id: 'fade', duration: 1 } })]);
    expect(w.get('a')?.post?.h).toBeCloseTo(0.3);
    expect(w.get('b')?.post).toBeUndefined();
  });
  it('apply to all, and splitting keeps it at the original cut', () => {
    useEditor.setState({ clips: [clip('a', 0, 4), clip('b', 4, 4), clip('c', 8, 2)], past: [], future: [], selectedIds: [] });
    useEditor.getState().setTransition('a', { id: 'circle', duration: 0.8 }, true);
    const by = (id: string) => useEditor.getState().clips.find((c) => c.id === id) as MediaClip;
    expect(by('a').transition?.id).toBe('circle');
    expect(by('b').transition?.id).toBe('circle');
    expect(by('c').transition).toBeUndefined();
    useEditor.setState({ time: 2, selectedIds: ['a'] });
    useEditor.getState().splitAtPlayhead();
    const main = [...useEditor.getState().clips].sort((x, y) => x.start - y.start) as MediaClip[];
    expect(main.map((c) => !!c.transition)).toEqual([false, true, true, false]);
  });
});
