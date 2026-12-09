/**
 * Linked clips («Vincular», like Premiere / DaVinci): clips that share `clip.link` move, split, trim and get deleted
 * together. «Separar audio» and «Sincronizar audio» link by themselves; any selection can be linked / unlinked from
 * the clip menu (⌘L). Holding ⌥ (Alt) while dragging moves only the clip under the pointer.
 * When the magnetic main track shifts a clip (a clip before it was deleted, trimmed, reordered…), its linked clips
 * on other tracks shift with it (`followMagnet`, called by normalize), so separated audio never stays behind.
 */
import type { Clip } from '../types';

/**
 * Phone switches under the viewer (MobileApp sets them from prefs; computers keep the defaults).
 * `audio` off: links are ignored (separated audio moves / gets deleted on its own, like CapCut's unlinked audio).
 * `attach` on: texts, stickers, effects and overlays that start over a main-track clip move and get deleted with it.
 */
export const linkMode = { audio: true, attach: false };
export function setLinkMode(m: Partial<typeof linkMode>) {
  Object.assign(linkMode, m);
}

const MAIN = 'main';
/** Clips riding on main-track clip `m` (as it was): non-main, non-audio clips whose start lies over it. */
export function attachedTo(clips: Clip[], m: Clip, isAudio: (c: Clip) => boolean): Clip[] {
  return clips.filter((c) => c.trackId !== MAIN && !isAudio(c) && c.start >= m.start - 1e-6 && c.start < m.start + m.duration - 1e-6);
}

/** `attach` mode: after main-track clips moved (orig → next), the clips riding on them shift by the same amount. */
export function followAttached(orig: Clip[], next: Clip[], isAudio: (c: Clip) => boolean): Clip[] {
  if (!linkMode.attach) return next;
  const nextById = new Map(next.map((c) => [c.id, c]));
  const delta = new Map<string, number>();
  for (const m of orig) {
    if (m.trackId !== MAIN) continue;
    const n = nextById.get(m.id);
    if (!n || Math.abs(n.start - m.start) < 1e-6) continue;
    for (const c of attachedTo(orig, m, isAudio)) if (!delta.has(c.id)) delta.set(c.id, n.start - m.start);
  }
  if (!delta.size) return next;
  const origById = new Map(orig.map((c) => [c.id, c]));
  return next.map((c) => (delta.has(c.id) && origById.get(c.id)!.start === c.start ? { ...c, start: Math.max(0, c.start + delta.get(c.id)!) } : c));
}

/** The ids plus every clip linked to any of them. */
export function withLinked(clips: Clip[], ids: string[]): string[] {
  if (!linkMode.audio) return ids;
  const links = new Set(clips.filter((c) => ids.includes(c.id) && c.link).map((c) => c.link!));
  if (!links.size) return ids;
  return [...new Set([...ids, ...clips.filter((c) => c.link && links.has(c.link)).map((c) => c.id)])];
}

/** Clips linked to this one (not itself). */
export const partnersOf = (clips: Clip[], c: Clip) => (c.link && linkMode.audio ? clips.filter((x) => x.link === c.link && x.id !== c.id) : []);

/**
 * `moved`: start each magnet-placed clip had before → after normalize. Linked clips that the magnet did NOT place
 * shift by their leader's delta. Returns the new clips (same array if nothing changed).
 */
export function followMagnet(clips: Clip[], before: Map<string, number>): Clip[] {
  if (!linkMode.audio) return clips;
  const delta = new Map<string, number>(); // link → delta
  for (const c of clips) {
    if (!c.link || !before.has(c.id) || delta.has(c.link)) continue;
    const d = c.start - before.get(c.id)!;
    if (Math.abs(d) > 1e-6) delta.set(c.link, d);
  }
  if (!delta.size) return clips;
  return clips.map((c) => (c.link && delta.has(c.link) && !before.has(c.id) ? { ...c, start: Math.max(0, c.start + delta.get(c.link)!) } : c));
}

/** Drops links that have only one clip left (after deletes / undo of a part). */
export function pruneLinks(clips: Clip[]): Clip[] {
  const n = new Map<string, number>();
  for (const c of clips) if (c.link) n.set(c.link, (n.get(c.link) ?? 0) + 1);
  if (![...n.values()].some((v) => v < 2)) return clips;
  return clips.map((c) => {
    if (!c.link || n.get(c.link)! > 1) return c;
    const x = { ...c };
    delete x.link;
    return x;
  });
}
