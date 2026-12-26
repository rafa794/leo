import { useEffect, useLayoutEffect, useRef } from 'react';
import { progressCover } from '../../lib/progressCover';

/**
 * The loading cover of a panel whose tiles are drawn from HER photo (Efectos IA; Maquillaje's look): solid, up at once
 * (before the panel is seen), its bar = tiles made / total, and it stays until they are ALL there (his rule, 24 Dec:
 * never close before the tiles are right), once per opening. `want`: the tiles can be made (their model is on the
 * device); false while unknown keeps waiting, false for good closes. Safety only: a stuck one ends after 15 s (never a timer that hides real loading, Rafa 26 Dec).
 */
export function useTilesCover(label: string, want: boolean | null, made: number, total: number, maxMs = 15000) {
  const cover = useRef<ReturnType<typeof progressCover> | null>(null);
  const over = useRef(false);
  const at = useRef(performance.now());
  const close = () => {
    over.current = true;
    void cover.current?.done();
    cover.current = null;
  };
  useLayoutEffect(() => {
    if (over.current) return;
    if (want === false || (want && made >= total) || performance.now() - at.current > maxMs) return close();
    cover.current ??= progressCover(label, { solid: true });
    cover.current.set(0.08 + 0.92 * (total ? made / total : 0));
  });
  useEffect(() => {
    const t = window.setTimeout(close, maxMs);
    return () => {
      clearTimeout(t);
      cover.current?.cancel();
      cover.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}
