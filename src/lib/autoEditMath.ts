/**
 * «Montaje automático» (like an auto-cut): where each shot goes. Pure maths, unit-tested.
 * Cuts land on the song's beats (every `pace` beats, a longer "breath" every 8 shots); each slot gets the next item in
 * the order picked; a video gives a different stretch each time it comes back (spread over its length), and a slot too
 * long for a video goes to the next item that fits (photos always fit).
 */
export interface MontageItem {
  kind: 'video' | 'image';
  duration: number; // seconds of footage (images: ignored)
}
export interface Shot {
  item: number; // index into the items
  start: number; // timeline second
  duration: number;
  from: number; // source second (videos), 0 for photos
}

/** Cut times from beats: every `pace` beats, from 0 to `length` (beats in seconds; none → a 120 BPM grid). */
export function cutTimes(beats: number[], length: number, pace: number): number[] {
  let grid = beats.filter((b) => b > 0.05 && b < length - 0.3);
  if (grid.length < 4) {
    grid = [];
    for (let t = 0.5; t < length - 0.3; t += 0.5) grid.push(t);
  }
  const cuts = [0];
  let n = 0;
  for (let i = 0; i < grid.length; i++) {
    n++;
    // a longer shot every 8 cuts so it breathes, never a shot shorter than 0.4 s
    const want = cuts.length % 8 === 0 ? pace * 2 : pace;
    if (n >= want && grid[i] - cuts[cuts.length - 1] >= 0.4) {
      cuts.push(grid[i]);
      n = 0;
    }
  }
  if (length - cuts[cuts.length - 1] < 0.4) cuts.pop();
  cuts.push(length);
  return cuts;
}

export function planMontage(items: MontageItem[], cuts: number[]): Shot[] {
  if (!items.length || cuts.length < 2) return [];
  const slots = cuts.slice(1).map((t, i) => ({ start: cuts[i], duration: t - cuts[i] }));
  // first pass: who takes each slot (round robin, skipping videos too short for it)
  const owner: number[] = [];
  let next = 0;
  for (const s of slots) {
    let pick = -1;
    for (let k = 0; k < items.length; k++) {
      const i = (next + k) % items.length;
      if (items[i].kind === 'image' || items[i].duration >= s.duration) {
        pick = i;
        break;
      }
    }
    if (pick < 0) pick = items.reduce((b, it, i) => (it.duration > items[b].duration ? i : b), 0); // nothing fits: the longest
    owner.push(pick);
    next = (pick + 1) % items.length;
  }
  // second pass: each video's uses spread over its length (start, middle, end…), in order
  const uses = new Map<number, number>();
  owner.forEach((i) => uses.set(i, (uses.get(i) ?? 0) + 1));
  const seen = new Map<number, number>();
  return slots.map((s, k) => {
    const i = owner[k];
    const it = items[i];
    const j = seen.get(i) ?? 0;
    seen.set(i, j + 1);
    if (it.kind === 'image') return { item: i, start: s.start, duration: s.duration, from: 0 };
    const duration = Math.min(s.duration, it.duration);
    const room = Math.max(0, it.duration - duration);
    const n = uses.get(i)!;
    const from = n === 1 ? room * 0.3 : (room * j) / (n - 1);
    return { item: i, start: s.start, duration, from };
  });
}
