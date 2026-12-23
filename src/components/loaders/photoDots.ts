/**
 * The colours of loader 2's dots: the photo being edited, shrunk to one pixel per dot. The shrinking is done by
 * `createImageBitmap(…, { resizeWidth })`, which decodes off the main thread in Chromium, and a small picture is
 * preferred (the media's thumbnail) so a 28 MP photo is not decoded again while the AI works.
 */
import { MAIN_TRACK, useEditor } from '../../store/editor';

/** The photo on screen: the photo editor's main picture (its thumbnail when it has one) and its shape. */
export function currentPhoto(): { src: string; aspect: number } | null {
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.trackId === MAIN_TRACK && 'mediaId' in c && c.mediaId);
  const m = clip && 'mediaId' in clip ? s.media.find((x) => x.id === clip.mediaId) : undefined;
  if (!m || m.kind !== 'image' || m.missing) return null;
  const src = m.thumbnails[0] || m.url;
  return src ? { src, aspect: m.width && m.height ? m.width / m.height : 1 } : null;
}

/** `cols × rows` CSS colours (row by row), or null when the picture can't be read. */
export async function dotColors(src: string, cols: number, rows: number): Promise<string[] | null> {
  try {
    const blob = await (await fetch(src)).blob();
    const bmp = await createImageBitmap(blob, { resizeWidth: cols, resizeHeight: rows, resizeQuality: 'medium' });
    const c = document.createElement('canvas');
    c.width = cols;
    c.height = rows;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const d = g.getImageData(0, 0, cols, rows).data;
    const out: string[] = [];
    for (let i = 0; i < cols * rows; i++) out.push(`rgb(${d[i * 4]} ${d[i * 4 + 1]} ${d[i * 4 + 2]})`);
    return out;
  } catch {
    return null;
  }
}
