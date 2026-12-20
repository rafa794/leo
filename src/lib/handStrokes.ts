import type { EyeStroke, LipStroke, MakeupParams } from './makeup';

type Face = NonNullable<MakeupParams['faceArtStrokes']>;
type Hand = Pick<MakeupParams, 'faceArt' | 'faceArtStrokes' | 'eyeArt' | 'eyeArtStrokes' | 'lipArt' | 'lipArtStrokes'>;
const LISTS = ['faceArtStrokes', 'eyeArtStrokes', 'lipArtStrokes'] as const;
const AMOUNTS = new Set(['faceArt', 'eyeArt', 'lipArt']);

/** The strokes `next` has at the end of `prev`'s lists, or null when anything else changed. */
export function strokesAdded(prev: Hand, next: Hand): { face: Face; eye: EyeStroke[]; lip: LipStroke[] } | null {
  const a = prev as Record<string, unknown>, b = next as Record<string, unknown>;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if ((LISTS as readonly string[]).includes(k)) continue;
    // the amount of a hand layer is 1 until it is touched: the first stroke writes it down, nothing changes
    const d = AMOUNTS.has(k) ? 1 : undefined;
    if ((a[k] ?? d) !== (b[k] ?? d)) return null;
  }
  const added = LISTS.map((k) => {
    const o = (prev[k] ?? []) as unknown[], n = (next[k] ?? []) as unknown[];
    return n.length < o.length || o.some((s, i) => s !== n[i]) ? null : n.slice(o.length);
  });
  if (added.some((l) => !l) || !added.some((l) => l!.length)) return null;
  return { face: added[0] as Face, eye: added[1] as EyeStroke[], lip: added[2] as LipStroke[] };
}

/**
 * «Maquillar a mano»: what `next` has that `prev` didn't, when it can be painted over the last render. Null = the face has
 * to be rendered again: something else changed, strokes were taken away, or a new one works on the older strokes
 * themselves (finger, remover, cotton bud) instead of going on top.
 */
export function strokesOnTop(prev: Hand, next: Hand) {
  const added = strokesAdded(prev, next);
  if (!added) return null;
  // a finger / bud works on the strokes of its own list that came before it; with none there it changes nothing
  const onTop = <T extends { k?: string }>(old: readonly T[] | undefined, list: T[], works: string[]): T[] | null => {
    const out: T[] = [];
    for (const s of list) {
      if (!works.includes(s.k ?? '')) out.push(s);
      else if (old?.length || out.length) return null;
    }
    return out;
  };
  const face = onTop(prev.faceArtStrokes, added.face, ['finger', 'remover']);
  const eye = onTop(prev.eyeArtStrokes, added.eye, ['smudge', 'erase']);
  const lip = onTop(prev.lipArtStrokes, added.lip, ['smudge', 'erase']);
  return face && eye && lip ? { face, eye, lip } : null;
}
