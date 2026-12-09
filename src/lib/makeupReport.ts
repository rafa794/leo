import type { RetouchParams } from './faceRetouch';
import { saveFile } from './platform';

const round = (v: unknown): unknown =>
  typeof v === 'number' ? Math.round(v * 1000) / 1000 : Array.isArray(v) ? v.map(round) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) : v;

/**
 * Every number of the makeup as JSON: the sliders / styles / colours that are set, a summary of what was painted by
 * hand (strokes per tool, colour, width, opacity) and the full strokes, so the look can be rebuilt exactly.
 */
export function makeupReport(p: RetouchParams): string {
  const { faceArtStrokes = [], eyeArtStrokes = [], lipArtStrokes = [], ...rest } = p as RetouchParams & Record<string, unknown>;
  const settings = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== 0 && v !== false && v !== '' && !(Array.isArray(v) && !v.length)));
  const summary: Record<string, { strokes: number; colours: string[]; width: number[]; opacity: number[] }> = {};
  const add = (group: string, s: { k: string; c?: string; w?: number; o?: number }) => {
    const e = (summary[`${group}.${s.k}`] ??= { strokes: 0, colours: [], width: [], opacity: [] });
    e.strokes++;
    if (s.c && !e.colours.includes(s.c)) e.colours.push(s.c);
    if (s.w != null) e.width.push(s.w);
    if (s.o != null) e.opacity.push(s.o);
  };
  faceArtStrokes.forEach((s) => add('face', s));
  eyeArtStrokes.forEach((s) => add('eye', s as never));
  lipArtStrokes.forEach((s) => add('lip', s as never));
  const span = (a: number[]) => (a.length ? [Math.min(...a), Math.max(...a)] : undefined);
  const hand = Object.fromEntries(Object.entries(summary).map(([k, e]) => [k, { strokes: e.strokes, colours: e.colours, width: span(e.width), opacity: span(e.opacity) }]));
  return JSON.stringify(round({ app: 'Leo', kind: 'makeup', date: new Date().toISOString(), settings, hand, strokes: { face: faceArtStrokes, eye: eyeArtStrokes, lip: lipArtStrokes } }), null, 1);
}

/** Copies the report and also saves it as a file (a long text may not fit some clipboards). Returns where it went. */
export async function exportMakeupReport(p: RetouchParams): Promise<string> {
  const text = makeupReport(p);
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch { /* no clipboard permission */ }
  const name = `maquillaje-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  const saved = await saveFile(new Blob([text], { type: 'application/json' }), name);
  return `${copied ? 'Copiado y guardado' : 'Guardado'} en ${saved.where}: ${name}`;
}
