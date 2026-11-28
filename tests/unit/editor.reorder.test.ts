import { describe, expect, it } from 'vitest';
import { MAIN_TRACK, useEditor } from '../../src/store/editor';
import type { Clip } from '../../src/types';

const clip = (id: string, start: number, duration: number): Clip =>
  ({ id, type: 'video', trackId: MAIN_TRACK, start, duration, mediaId: 'm', trimStart: 0, speed: 1 }) as unknown as Clip;

describe('reorderMain (hold a clip on the phone and drag it)', () => {
  it('moves a clip in front of the previous one and packs the track', () => {
    useEditor.setState({ clips: [clip('a', 0, 2), clip('b', 2, 3), clip('c', 5, 1)], past: [], future: [] });
    useEditor.getState().reorderMain('c', 0);
    const order = [...useEditor.getState().clips].sort((x, y) => x.start - y.start).map((c) => `${c.id}@${c.start}`);
    expect(order).toEqual(['c@0', 'a@1', 'b@3']);
    // one undo step
    expect(useEditor.getState().past.length).toBe(1);
  });
  it('moves the first clip to the end', () => {
    useEditor.setState({ clips: [clip('a', 0, 2), clip('b', 2, 3), clip('c', 5, 1)], past: [], future: [] });
    useEditor.getState().reorderMain('a', 2);
    expect([...useEditor.getState().clips].sort((x, y) => x.start - y.start).map((c) => c.id)).toEqual(['b', 'c', 'a']);
  });
  it('does nothing when dropped in the same place', () => {
    useEditor.setState({ clips: [clip('a', 0, 2), clip('b', 2, 3)], past: [], future: [] });
    useEditor.getState().reorderMain('b', 1);
    expect(useEditor.getState().past.length).toBe(0);
  });
});
