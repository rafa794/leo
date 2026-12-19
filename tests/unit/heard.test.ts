import { expect, it } from 'vitest';
import { recall, remember, soundPrint } from '../../src/ai/heard';

const sound = (n: number, f = (i: number) => Math.sin(i / 9) * (0.3 + 0.2 * Math.sin(i / 3000))) => Float32Array.from({ length: n }, (_, i) => f(i));

it('what was heard comes back for the same sound, louder or not, and not after an edit', () => {
  const a = sound(48000);
  remember('small|spanish', soundPrint(a), ['hola']);
  expect(recall('small|spanish', soundPrint(a))).toEqual(['hola']);
  expect(recall('small|spanish', soundPrint(a.map((v) => v * 0.2)))).toEqual(['hola']);
  expect(recall('small|english', soundPrint(a))).toBeUndefined();
  expect(recall('small|spanish', soundPrint(a.slice(0, 47000)))).toBeUndefined();
  expect(recall('small|spanish', soundPrint(a.map((v, i) => (i > 20000 && i < 24000 ? 0 : v))))).toBeUndefined();
});
