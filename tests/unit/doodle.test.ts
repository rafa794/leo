import { describe, expect, it } from 'vitest';
import { barColor } from '../../src/components/DrawDialog';
import { FRAME_SHAPES } from '../../src/lib/frames';

describe('Pincel colour bar', () => {
  it('goes white → rainbow → black', () => {
    expect(barColor(0)).toBe('#ffffff');
    expect(barColor(1)).toBe('#000000');
    expect(barColor(1 / 7)).toBe('#ff0000');
    expect(barColor(-1)).toBe('#ffffff');
  });
});

describe('Marco shapes', () => {
  it('has the shapes of phone photo editors', () => {
    expect(FRAME_SHAPES).toContain('heart');
    expect(new Set(FRAME_SHAPES).size).toBe(FRAME_SHAPES.length);
  });
});
