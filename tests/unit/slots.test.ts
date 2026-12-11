import { expect, test } from 'vitest';
import { assignSlots, slotOwners, type Leaf } from '../../src/lib/timeline';

const leaf = (i: number, d: number, mediaId = 'm'): Leaf =>
  ({ key: `k${i}`, clip: { type: 'video', mediaId }, t0: i * d, t1: (i + 1) * d, v0: i * d, v1: (i + 1) * d, src0: i * d * 2, rate: 1 }) as unknown as Leaf;

test('1000 pieces of one video share 3 elements; the one on screen and the next are always ready', () => {
  const leaves = Array.from({ length: 1000 }, (_, i) => leaf(i, 0.3));
  const slots = assignSlots(leaves);
  expect(new Set(slots.values()).size).toBe(3);
  for (let i = 0; i < 999; i++) {
    const own = [...slotOwners(leaves, slots, i * 0.3 + 0.1, 4, () => true).values()].map((l) => l.key);
    expect(own).toContain(`k${i}`);
    expect(own).toContain(`k${i + 1}`);
  }
});

test('many different short videos: few open at once', () => {
  const leaves = Array.from({ length: 50 }, (_, i) => leaf(i, 0.3, `m${i}`));
  const own = slotOwners(leaves, assignSlots(leaves), 3.1, 4, () => true);
  expect(own.size).toBe(4);
  expect([...own.values()].map((l) => l.key)).toEqual(['k10', 'k11', 'k12', 'k13']);
});

test('overlapping pieces of the same video never share an element', () => {
  const a = leaf(0, 5);
  const b = { ...leaf(0, 5), key: 'b' };
  const slots = assignSlots([a, b]);
  expect(slots.get('k0')).not.toBe(slots.get('b'));
});
