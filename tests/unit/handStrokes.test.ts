import { describe, expect, it } from 'vitest';
import { strokesAdded, strokesOnTop } from '../../src/lib/handStrokes';

const face = (k: string) => ({ k, c: '#f00', w: 0.1, o: 1, pts: [0, 0, 1, 1], ws: [1, 1] }) as never;
const eye = (k?: string) => ({ k, c: '#000', w: 0.1, pts: [0, 0, 1, 1], ws: [1, 1] }) as never;

describe('«Maquillar a mano»: strokes painted over the last render', () => {
  it('the first stroke counts, though it also writes down the layer amount', () => {
    const s = face('sponge');
    expect(strokesOnTop({}, { faceArt: 1, faceArtStrokes: [s] })?.face).toEqual([s]);
    expect(strokesOnTop({ faceArt: 0.5 }, { faceArt: 1, faceArtStrokes: [s] })).toBeNull();
  });
  it('liner and lips too', () => {
    const a = eye('liquid'), b = eye('gloss');
    const r = strokesOnTop({ eyeArtStrokes: [a] }, { eyeArtStrokes: [a, a], lipArt: 1, lipArtStrokes: [b] })!;
    expect([r.face.length, r.eye, r.lip]).toEqual([0, [a], [b]]);
  });
  it('finger and remover work on what was there: a new render, unless there was nothing', () => {
    const s = face('sponge'), f = face('finger');
    expect(strokesOnTop({ faceArtStrokes: [s] }, { faceArtStrokes: [s, f] })).toBeNull();
    expect(strokesAdded({ faceArtStrokes: [s] }, { faceArtStrokes: [s, f] })?.face).toEqual([f]);
    expect(strokesOnTop({ faceArtStrokes: [s] }, { faceArtStrokes: [s, s], eyeArtStrokes: [eye('smudge')] })).toMatchObject({ face: [s], eye: [] });
    expect(strokesOnTop({ eyeArtStrokes: [eye('gel')] }, { eyeArtStrokes: [eye('gel'), eye('erase')] })).toBeNull();
  });
  it('undo or any other change: a new render', () => {
    const s = face('sponge');
    expect(strokesOnTop({ faceArtStrokes: [s] }, { faceArtStrokes: [] })).toBeNull();
    expect(strokesOnTop({ faceArtStrokes: [s] }, { faceArtStrokes: [s] })).toBeNull();
    expect(strokesOnTop({ lips: 0.2 } as never, { lips: 0.3, faceArtStrokes: [s] } as never)).toBeNull();
  });
});
