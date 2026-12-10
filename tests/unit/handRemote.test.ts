import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { applyRemoteCell, qrPath } from '../../src/lib/handRemote';

const require = createRequire(import.meta.url);
const { startHandRemote, cleanStrokes } = require('../../electron/handRemote.cjs');

describe('Dibujar con el móvil', () => {
  it('a phone letter replaces the first version only', () => {
    const d = { pen: 0.06, cells: { A: { drawn: [[[0, 0, 1, 1]], [[0.5, 0.5, 0.6, 0.6]]] } } };
    const n = applyRemoteCell(d, 'A', [[0.1, 0.1, 0.2, 0.2]]);
    expect(n.cells.A.drawn).toEqual([[[0.1, 0.1, 0.2, 0.2]], [[0.5, 0.5, 0.6, 0.6]]]);
    expect(applyRemoteCell(d, 'b', []).cells.b.drawn).toEqual([[]]);
    expect(d.cells.A.drawn[0]).toEqual([[0, 0, 1, 1]]);
  });
  it('makes a QR path', () => {
    const q = qrPath('http://192.168.1.20:51234/h/0123456789abcdef0123456789abcdef');
    expect(q.size).toBeGreaterThan(25);
    expect(q.d.length).toBeGreaterThan(100);
  });
  it('rejects bad strokes', () => {
    expect(cleanStrokes([[0, 0, 1]])).toBeNull();
    expect(cleanStrokes([[0, 'x']])).toBeNull();
    expect(cleanStrokes([[0.1234, 0.5]])).toEqual([[0.123, 0.5]]);
  });
  it('server needs the token and forwards letters', async () => {
    const got: unknown[] = [];
    const r = await startHandRemote({ chars: ['A', 'B'], page: '<p>pad</p>', host: '127.0.0.1', onCell: (ch: string, s: unknown) => got.push([ch, s]) });
    try {
      expect(await (await fetch(r.url)).text()).toBe('<p>pad</p>');
      const bad = r.url.replace(/\/h\/\w+/, '/h/nope');
      expect((await fetch(bad)).status).toBe(404);
      r.setState({ done: ['A'] });
      expect((await (await fetch(r.url + '/state')).json()).done).toEqual(['A']);
      const post = (b: object) => fetch(r.url + '/cell', { method: 'POST', body: JSON.stringify(b) });
      expect((await post({ ch: 'B', strokes: [[0.1, 0.2, 0.3, 0.4]] })).status).toBe(200);
      expect((await post({ ch: 'Z', strokes: [] })).status).toBe(400);
      expect(got).toEqual([['B', [[0.1, 0.2, 0.3, 0.4]]]]);
    } finally {
      r.close();
    }
  });
});

import { cleanStrokes as cleanTs } from '../../src/lib/handRemote';
describe('web check matches the desktop one', () => {
  it('same results', () => {
    for (const v of [[[0, 0, 1]], [[0.1234, 0.5]], 'x', [[5, 5]]]) expect(cleanTs(v)).toEqual(cleanStrokes(v));
  });
});
