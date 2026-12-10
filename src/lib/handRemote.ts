import qrcode from 'qrcode-generator';
import type { HandData, Stroke } from './handFont';

/** «Dibujar con el móvil»: bridge to the desktop app's LAN server (electron/handRemote.cjs); null in the browser */
export interface HandRemoteBridge {
  start: (chars: string[]) => Promise<string>;
  setState: (s: { done?: string[]; pen?: number }) => void;
  stop: () => void;
  onCell: (cb: (ch: string, strokes: Stroke[]) => void) => () => void;
}
export const handRemote = (): HandRemoteBridge | null =>
  (window as unknown as { orionApp?: { handRemote?: HandRemoteBridge } }).orionApp?.handRemote ?? null;

/** a letter drawn on the phone replaces the first version of that letter (the same as drawing it here) */
export function applyRemoteCell(data: HandData, ch: string, strokes: Stroke[]): HandData {
  const cell = data.cells[ch] ?? {};
  const drawn = cell.drawn?.length ? [...cell.drawn] : [[]];
  drawn[0] = strokes;
  return { ...data, cells: { ...data.cells, [ch]: { ...cell, drawn } } };
}

/** QR code as one SVG path (unit = one module, 4-module quiet zone) */
export function qrPath(text: string): { size: number; d: string } {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  return { size: n + 8, d };
}
