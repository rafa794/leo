import { useEditor } from '../store/editor';
import { importFile } from './media';
import { newPhotoProject } from './photoMode';
import { saveNow } from './project';

/**
 * "Collage": several photos in a grid on one canvas, as a normal photo project — the background is a plain picture of
 * the chosen colour (the base layer) and every photo is a layer cropped to fill its cell, so it can still be moved,
 * zoomed, filtered or retouched afterwards like any other layer.
 */

export interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Layout {
  id: string;
  cells: Cell[];
}

const rows = (...r: number[]): Cell[] => {
  // r[i] = how many cells row i has; rows share the height equally
  const out: Cell[] = [];
  r.forEach((n, i) => {
    for (let j = 0; j < n; j++) out.push({ x: j / n, y: i / r.length, w: 1 / n, h: 1 / r.length });
  });
  return out;
};
const cols = (...c: number[]): Cell[] => rows(...c).map((k) => ({ x: k.y, y: k.x, w: k.h, h: k.w }));

/** Layouts for 1–9 photos (several per count). */
export const LAYOUTS: Layout[] = [
  { id: '1', cells: rows(1) },
  { id: '2h', cells: rows(2) },
  { id: '2v', cells: rows(1, 1) },
  { id: '3h', cells: rows(3) },
  { id: '3v', cells: rows(1, 1, 1) },
  { id: '3a', cells: rows(1, 2) },
  { id: '3b', cells: cols(1, 2) },
  { id: '4', cells: rows(2, 2) },
  { id: '4a', cells: rows(1, 3) },
  { id: '4b', cells: cols(1, 3) },
  { id: '5', cells: rows(2, 3) },
  { id: '5a', cells: rows(3, 2) },
  { id: '6', cells: rows(3, 3) },
  { id: '6a', cells: rows(2, 2, 2) },
  { id: '7', cells: rows(3, 1, 3) },
  { id: '8', cells: rows(3, 2, 3) },
  { id: '9', cells: rows(3, 3, 3) },
];
export const layoutsFor = (n: number) => LAYOUTS.filter((l) => l.cells.length === Math.max(1, Math.min(9, n)));

export const COLLAGE_RATIOS: [string, number, number][] = [
  ['1:1', 1080, 1080],
  ['4:5', 1080, 1350],
  ['9:16', 1080, 1920],
  ['3:4', 1080, 1440],
  ['16:9', 1920, 1080],
];

/**
 * Where a photo goes in a cell: crop it to the cell's shape (centred) and place / size it.
 * Returns the clip's `crop` and `transform` (canvas W×H, gap and the cell in fractions).
 */
export function fillCell(cell: Cell, W: number, H: number, gap: number, pw: number, ph: number) {
  // the same gap everywhere (between photos and around them): the grid lives in (W − g) × (H − g), shifted by g
  const g = gap * Math.min(W, H);
  const cx = cell.x * (W - g) + g;
  const cy = cell.y * (H - g) + g;
  const w = Math.max(1, cell.w * (W - g) - g);
  const h = Math.max(1, cell.h * (H - g) - g);
  // crop the photo to the cell's aspect
  const cellAr = w / h;
  const ar = pw / ph;
  const crop = { l: 0, t: 0, r: 0, b: 0 };
  if (ar > cellAr) {
    const keep = cellAr / ar;
    crop.l = crop.r = (1 - keep) / 2;
  } else {
    const keep = ar / cellAr;
    crop.t = crop.b = (1 - keep) / 2;
  }
  const sw = pw * (1 - crop.l - crop.r);
  const sh = ph * (1 - crop.t - crop.b);
  // the renderer fits the (cropped) picture inside the canvas (contain), then multiplies by scale
  const fit = Math.min(W / sw, H / sh);
  const scale = w / (sw * fit);
  return {
    crop,
    transform: { x: (cx + w / 2 - W / 2) / W, y: (cy + h / 2 - H / 2) / H, scale, rotation: 0 },
  };
}

/** A plain picture of one colour (the collage's background layer). */
async function plainPicture(W: number, H: number, color: string) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
  return new File([blob], 'Fondo del collage.png', { type: 'image/png' });
}

/** Makes the collage as a new photo project. */
export async function makeCollage(files: File[], layout: Layout, W: number, H: number, gap: number, color: string) {
  await newPhotoProject(await plainPicture(W, H, color), { name: 'Collage' });
  const photos = files.slice(0, layout.cells.length);
  for (let i = 0; i < photos.length; i++) {
    const m = await importFile(photos[i]);
    if (m.kind !== 'image') continue;
    const st = useEditor.getState();
    st.addMedia(m);
    const { crop, transform } = fillCell(layout.cells[i], W, H, gap, m.width, m.height);
    st.addMediaClips([m.id], { overlay: true, start: 0, patch: { crop, transform } });
  }
  useEditor.setState({ past: [], future: [], selectedIds: [] });
  await saveNow();
}
