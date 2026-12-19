import { MAIN_TRACK, defaultAdjust, useEditor } from '../store/editor';
import type { Clip, KeyTracks, MediaClip, MediaItem } from '../types';
import { decodeAudioRange } from './media';
import { findSilences, invertRanges, keepPieces } from './cuts';
import { detectBeatsFromSamples } from './beatsMath';
import { srcTime } from './keyframes';
import { uid } from './util';
import { beginTask, endTask, updateTask } from './busy';
import { coverFit, focusToOffset, smoothPath, thinKeys } from './reframeMath';
import { prefs } from '../store/prefs';

/**
 * The video editor's new tools (like CapCut / InShot, all on the device, no AI servers):
 * Quitar silencios · Editar por transcripción · Ritmo · Curva de velocidad · Intercambiar · Reencuadre.
 */

const st = () => useEditor.getState();
const findClip = (id: string) => st().clips.find((c) => c.id === id) as MediaClip | undefined;
const mediaOf = (c: MediaClip) => st().media.find((m) => m.id === c.mediaId);

/** The clip's sound (the part it uses), mono, at the file's sample rate. */
async function clipMono(c: MediaClip, m: MediaItem) {
  const from = c.trimStart;
  const to = c.trimStart + c.duration * c.speed;
  const buf = await decodeAudioRange(m.file, from, to);
  if (!buf) throw new Error('Este clip no tiene sonido');
  const n = buf.length;
  const mono = new Float32Array(n);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  return { mono, sr: buf.sampleRate };
}

/* ---------- Quitar silencios ---------- */

export { SILENCE_DEFAULTS, type SilenceOptions } from './silencePresets';
import type { SilenceOptions } from './silencePresets';

export { silencePreset, type SilenceLevel } from './silencePresets';
import { silencePreset, type SilenceLevel } from './silencePresets';

let lastQuick: { past: number } | null = null;

/**
 * One tap: cuts the pauses of the WHOLE main track (or only `clipId`), every clip with sound, in ONE undo step, with
 * the fine settings from Configuración shaped by `level`. Tapping again right after (another level) first undoes the
 * previous quick cut, so levels replace each other instead of piling up. Used by the phone panel and the timeline's
 * quick button. Writes the status bar and returns what was cut.
 */
export async function quickRemoveSilences(clipId?: string, level: SilenceLevel = 'normal'): Promise<{ count: number; seconds: number }> {
  if (lastQuick && st().past.length === lastQuick.past) st().undo();
  lastQuick = null;
  const p = prefs();
  const o = silencePreset(level, { sensitivity: p.silenceSensitivity, minPause: p.silenceMinPause, pad: p.silencePad });
  const s0 = st();
  const list = (clipId ? s0.clips.filter((c) => c.id === clipId) : s0.clips.filter((c) => c.trackId === MAIN_TRACK)).filter((c) => {
    const m = (c.type === 'video' || c.type === 'audio') && mediaOf(c as MediaClip);
    return !!m && (m.hasAudio || m.kind === 'audio');
  }) as MediaClip[];
  if (!list.length) throw new Error('No hay ningún clip con sonido');
  const pieces = new Map<string, MediaClip[]>();
  let count = 0;
  let seconds = 0;
  // the editor-wide loader (busy card) shows the progress, like every other tool
  beginTask('silence', 'Buscando pausas');
  try {
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const found = await findClipSilences(c.id, o).catch(() => [] as [number, number][]);
      updateTask('silence', { progress: (i + 1) / list.length });
      if (!found.length) continue;
      count += found.length;
      seconds += found.reduce((a, [x, y]) => a + y - x, 0);
      pieces.set(c.id, keepPieces(c, invertRanges(found, c.start, c.start + c.duration)) as MediaClip[]);
    }
  } finally {
    endTask('silence');
  }
  if (count) {
    // main track: the magnet closes the gaps; another track: what comes after moves up by what was cut before it
    st().applyEdit(({ tracks, clips }) => {
      const out: Clip[] = [];
      for (const x of clips) {
        const pc = pieces.get(x.id);
        if (pc) out.push(...pc);
        else if (x.trackId !== MAIN_TRACK) {
          let shift = 0;
          for (const c of list) if (pieces.has(c.id) && c.trackId === x.trackId && x.start >= c.start + c.duration - 1e-6) shift += c.duration - pieces.get(c.id)!.reduce((a, q) => a + q.duration, 0);
          out.push(shift ? { ...x, start: x.start - shift } : x);
        } else out.push(x);
      }
      return { tracks, clips: out };
    });
    lastQuick = { past: st().past.length };
  }
  st().setStatus(count ? `${count === 1 ? '1 pausa quitada' : `${count} pausas quitadas`} · ${seconds.toFixed(1)} s` : 'No hay pausas que quitar');
  return { count, seconds };
}

/** The quiet stretches of a clip, in TIMELINE seconds. */
export async function findClipSilences(clipId: string, o: SilenceOptions): Promise<[number, number][]> {
  const c = findClip(clipId);
  const m = c && mediaOf(c);
  if (!c || !m || !(m.hasAudio || m.kind === 'audio')) throw new Error('Este clip no tiene sonido');
  const { mono, sr } = await clipMono(c, m);
  return findSilences(mono, sr, o).map(([a, b]) => [c.start + a / c.speed, c.start + b / c.speed] as [number, number]);
}

/** Cuts `remove` (timeline seconds) out of the clip; the rest stays back to back (one undo step). */
export function removeRanges(clipId: string, remove: [number, number][]) {
  const c = findClip(clipId);
  if (!c || !remove.length) return;
  const keep = invertRanges(remove, c.start, c.start + c.duration);
  const pieces = keepPieces(c, keep);
  const shift = c.duration - pieces.reduce((a, p) => a + p.duration, 0);
  st().applyEdit(({ tracks, clips }) => ({
    tracks,
    // other tracks: a clip after it on the SAME (non-main) track moves up too, so nothing overlaps or leaves a hole
    clips: clips.flatMap((x) => (x.id === c.id ? pieces : x.trackId === c.trackId && c.trackId !== MAIN_TRACK && x.start >= c.start + c.duration - 1e-6 ? [{ ...x, start: x.start - shift }] : [x])),
  }), [pieces[0]?.id ?? c.id]);
}

/* ---------- Editar por transcripción ---------- */

export interface Phrase {
  start: number;
  end: number;
  text: string;
}

/** What is said in the clip, in short phrases with TIMELINE times (Whisper, on the device). */
export async function transcribeClip(clipId: string, language: string, onProgress?: (p: number) => void): Promise<Phrase[]> {
  const c = findClip(clipId);
  const m = c && mediaOf(c);
  if (!c || !m) throw new Error('Elige un clip con voz');
  const { mono, sr } = await clipMono(c, m);
  onProgress?.(0.1);
  // Whisper wants 16 kHz mono
  const n16 = Math.max(1, Math.round((mono.length * 16000) / sr));
  const ctx = new OfflineAudioContext(1, n16, 16000);
  const b = ctx.createBuffer(1, mono.length, sr);
  b.copyToChannel(mono, 0);
  const src = ctx.createBufferSource();
  src.buffer = b;
  src.connect(ctx.destination);
  src.start();
  const audio = (await ctx.startRendering()).getChannelData(0).slice();
  const { transcribe, splitIntoCaptions, savedWhisperModel } = await import('../ai/captions');
  const model = savedWhisperModel();
  const chunks = await transcribe(audio, { model, language }, (p) => onProgress?.(0.1 + (p.stage === 'transcribe' ? 0.6 : 0.3) * (p.progress / 100)));
  const len = c.duration * c.speed;
  return splitIntoCaptions(chunks, 6, len).map((p) => ({ start: c.start + p.start / c.speed, end: c.start + p.end / c.speed, text: p.text.trim() }));
}

/* ---------- Ritmo ---------- */

/** Finds the beats of the clip's sound and keeps them on the clip (source seconds). */
export async function markBeats(clipId: string) {
  const c = findClip(clipId);
  const m = c && mediaOf(c);
  if (!c || !m) return;
  const { mono, sr } = await clipMono(c, m);
  const { beats, bpm } = detectBeatsFromSamples(mono, sr);
  if (!beats.length) throw new Error('No he encontrado un ritmo claro en este sonido');
  st().updateClip(clipId, { beats: beats.map((t) => c.trimStart + t) });
  return bpm;
}

/** Beat marks of every clip, in timeline seconds (for the magnet and the dots). */
export function beatTimes(clips: Clip[]): number[] {
  const out: number[] = [];
  for (const c of clips) {
    const b = (c as MediaClip).beats;
    if (!b) continue;
    for (const s of b) {
      const t = c.start + (s - (c.trimStart ?? 0)) / ((c as MediaClip).speed ?? 1);
      if (t >= c.start && t <= c.start + c.duration) out.push(t);
    }
  }
  return out;
}

/** A beat by hand at the playhead (or removes the one there). */
export function toggleBeatAt(clipId: string, t: number) {
  const c = findClip(clipId);
  if (!c || t < c.start || t > c.start + c.duration) return;
  const s = srcTime(c, t);
  const list = c.beats ?? [];
  const near = list.findIndex((b) => Math.abs(b - s) < 0.08 * c.speed);
  const next = near >= 0 ? list.filter((_, i) => i !== near) : [...list, s].sort((a, b) => a - b);
  st().updateClip(clipId, { beats: next.length ? next : undefined });
}

/* ---------- Curva de velocidad ---------- */

/** Presets like phone editors: speed multipliers along the clip (0…1 of its footage). */
export const SPEED_CURVES: { id: string; label: string; pts: [number, number][] }[] = [
  { id: 'montage', label: 'Montaje', pts: [[0, 1], [0.3, 2.5], [0.5, 0.4], [0.7, 2.5], [1, 1]] },
  { id: 'hero', label: 'Héroe', pts: [[0, 1.6], [0.35, 1.6], [0.45, 0.3], [0.6, 0.3], [0.7, 1.6], [1, 1.6]] },
  { id: 'bullet', label: 'Bala', pts: [[0, 2], [0.4, 2], [0.5, 0.25], [0.6, 2], [1, 2]] },
  { id: 'jumper', label: 'Salto', pts: [[0, 0.6], [0.4, 0.6], [0.5, 3], [0.6, 0.6], [1, 0.6]] },
  { id: 'flashIn', label: 'Entrada rápida', pts: [[0, 3], [0.5, 1], [1, 1]] },
  { id: 'flashOut', label: 'Salida rápida', pts: [[0, 1], [0.5, 1], [1, 3]] },
  { id: 'slowEnd', label: 'Frenada', pts: [[0, 1.5], [0.6, 1], [1, 0.3]] },
];
export const curveAt = (pts: [number, number][], u: number) => {
  for (let i = 1; i < pts.length; i++)
    if (u <= pts[i][0]) {
      const [a, va] = pts[i - 1];
      const [b, vb] = pts[i];
      const k = (u - a) / (b - a || 1);
      return va + (vb - va) * (k * k * (3 - 2 * k)); // smooth between points
    }
  return pts[pts.length - 1][1];
};
/** SVG path of a speed curve as it really plays (the eased line between points, sampled), for icons and the editor */
export function curvePath(pts: [number, number][], x: (u: number) => number, y: (v: number) => number, n = 64) {
  let d = '';
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    d += `${i ? 'L' : 'M'}${x(u).toFixed(1)},${y(curveAt(pts, u)).toFixed(1)}`;
  }
  return d;
}

/**
 * Applies a speed curve: the clip becomes a compound of 18 short pieces, each at its own speed (so preview, export,
 * sound and keyframes all keep working as they are). The original clip is kept to change or remove it.
 */
/**
 * «Efectos de velocidad»: a speed change with a look right where it happens (`hit`, 0…1 of the footage): a white
 * flash, motion blur while it runs fast, a dip to black, a zoom punch or a shake. Plain pieces, no AI.
 */
export const SPEED_EFFECTS: { id: string; label: string; hit: number; look: 'flash' | 'blur' | 'fade' | 'zoom' | 'shake'; pts: [number, number][]; old?: boolean }[] = [
  { id: 'fx-flash', label: 'Flash', hit: 0.45, look: 'flash', pts: [[0, 2], [0.38, 2], [0.47, 0.3], [0.62, 0.3], [0.72, 1.6], [1, 1.6]] },
  { id: 'fx-blur', label: 'Movimiento', hit: 0.5, look: 'blur', pts: [[0, 1], [0.25, 3], [0.45, 3], [0.55, 0.4], [0.75, 0.4], [1, 1]] },
  { id: 'fx-fade', label: 'Desvanecer', hit: 0.5, look: 'fade', pts: [[0, 1.5], [0.4, 1.5], [0.5, 0.35], [0.65, 0.35], [0.75, 1.5], [1, 1.5]], old: true }, // off the list: going dark right on the slow moment hid it; kept for projects that use it
  { id: 'fx-zoom', label: 'Zoom retro', hit: 0.42, look: 'zoom', pts: [[0, 2.2], [0.35, 2.2], [0.45, 0.4], [0.7, 0.4], [0.8, 1.5], [1, 1.5]] },
  { id: 'fx-shake', label: 'Impacto', hit: 0.48, look: 'shake', pts: [[0, 2.5], [0.42, 2.5], [0.5, 0.3], [0.68, 0.3], [0.78, 1.2], [1, 1.2]] },
];
/** a flat line to start «Personalizar» from */
export const FLAT_CURVE: [number, number][] = [[0, 1], [0.25, 1], [0.5, 1], [0.75, 1], [1, 1]];
/** the points a clip's curve uses now (own, preset or effect), or null */
export const curvePoints = (c: { speedCurve?: { id: string; pts?: [number, number][] } }) =>
  c.speedCurve ? (c.speedCurve.pts ?? [...SPEED_CURVES, ...SPEED_EFFECTS].find((p) => p.id === c.speedCurve!.id)?.pts ?? null) : null;

export function setSpeedCurve(clipId: string, curveId: string | null, own?: [number, number][]) {
  const cur = findClip(clipId);
  if (!cur) return;
  const orig: MediaClip = cur.speedCurve ? { ...cur.speedCurve.from, start: cur.start, trackId: cur.trackId } : cur;
  if (!curveId) {
    if (cur.speedCurve) st().applyEdit(({ tracks, clips }) => ({ tracks, clips: clips.map((x) => (x.id === cur.id ? orig : x)) }), [orig.id]);
    return;
  }
  const fx = SPEED_EFFECTS.find((p) => p.id === curveId);
  const preset = own ? { pts: own } : (SPEED_CURVES.find((p) => p.id === curveId) ?? fx);
  if (!preset) return;
  const N = fx ? 24 : 18;
  const srcLen = orig.duration * orig.speed;
  const ds = srcLen / N;
  const pieces: MediaClip[] = [];
  let at = 0;
  for (let i = 0; i < N; i++) {
    const speed = Math.min(10, Math.max(0.1, orig.speed * curveAt(preset.pts, (i + 0.5) / N)));
    const d = ds / speed;
    pieces.push({
      ...orig,
      id: uid(),
      trackId: MAIN_TRACK,
      start: at,
      duration: d,
      trimStart: orig.trimStart + i * ds,
      speed,
      transition: undefined,
      fadeIn: i === 0 ? orig.fadeIn : 0,
      fadeOut: i === N - 1 ? orig.fadeOut : 0,
      speedCurve: undefined,
      ...(fx ? speedLook(orig, fx.look, Math.max(0, 1 - Math.abs((i + 0.5) / N - fx.hit) / 0.12), speed / orig.speed) : {}),
    });
    at += d;
  }
  const comp: MediaClip = {
    id: cur.speedCurve ? cur.id : uid(),
    type: 'compound',
    mediaId: '',
    trackId: orig.trackId,
    start: orig.start,
    duration: at,
    trimStart: 0,
    speed: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    adjust: defaultAdjust(), // the pieces keep the clip's own look
    removeBg: false,
    transition: orig.transition,
    compound: { kind: 'video', tracks: [{ id: MAIN_TRACK, kind: 'video', muted: false, hidden: false }], clips: pieces, duration: at },
    speedCurve: { id: own ? 'custom' : curveId, from: orig, ...(own ? { pts: own } : {}) },
  };
  st().applyEdit(({ tracks, clips }) => ({ tracks, clips: clips.map((x) => (x.id === cur.id ? comp : x)) }), [comp.id]);
}

/** one piece's look for a speed effect: `w` 0…1 = how close it is to the change, `r` = its speed against the clip's */
function speedLook(o: MediaClip, look: (typeof SPEED_EFFECTS)[number]['look'], w: number, r: number): Partial<MediaClip> {
  if (look === 'blur') return r > 1.3 && !o.effect ? { effect: { id: 'zoomblur', intensity: Math.min(70, Math.round((r - 1) * 30)), speed: 1 } } : {};
  if (!w) return {};
  if (look === 'flash') return { adjust: { ...o.adjust, brightness: Math.min(100, o.adjust.brightness + Math.round(85 * w)), whites: Math.min(100, o.adjust.whites + Math.round(60 * w)) } };
  if (look === 'fade') return { opacity: o.opacity * (1 - 0.85 * w) };
  if (look === 'zoom') return { transform: { ...o.transform, scale: o.transform.scale * (1 + 0.22 * w) } };
  return o.effect ? {} : { effect: { id: 'shake', intensity: Math.round(80 * w), speed: 1.5 } };
}

/* ---------- Intercambiar ---------- */

/** The selected layer and the main clip under it swap places (each slot keeps its timing and position). */
export function swapWithMain(clipId: string) {
  const o = findClip(clipId);
  if (!o || o.trackId === MAIN_TRACK || o.type === 'audio') return st().setStatus('Elige una superposición');
  const m = st().clips.find((c) => c.trackId === MAIN_TRACK && o.start >= c.start - 1e-3 && o.start < c.start + c.duration) as MediaClip | undefined;
  if (!m || m.type === 'audio') return st().setStatus('No hay un clip principal debajo');
  const room = (c: MediaClip) => {
    const md = mediaOf(c);
    return md && md.kind === 'video' ? (md.duration - c.trimStart) / c.speed : Infinity;
  };
  const newMain: MediaClip = { ...o, id: m.id, trackId: m.trackId, start: m.start, duration: Math.min(m.duration, room(o)), transform: m.transform, transition: m.transition, opacity: m.opacity };
  const newOver: MediaClip = { ...m, id: o.id, trackId: o.trackId, start: o.start, duration: Math.min(o.duration, room(m)), transform: o.transform, transition: undefined, opacity: o.opacity };
  st().applyEdit(({ tracks, clips }) => ({ tracks, clips: clips.map((x) => (x.id === m.id ? newMain : x.id === o.id ? newOver : x)) }), [o.id]);
}

/* ---------- Reencuadre automático ---------- */

export const REFRAME_FORMATS: { id: string; label: string; hint: string; w: number; h: number }[] = [
  { id: '9:16', label: '9:16', hint: 'TikTok · Reels · Shorts', w: 1080, h: 1920 },
  { id: '4:5', label: '4:5', hint: 'Instagram', w: 1080, h: 1350 },
  { id: '1:1', label: '1:1', hint: 'Cuadrado', w: 1080, h: 1080 },
  { id: '3:4', label: '3:4', hint: 'Vertical', w: 1080, h: 1440 },
  { id: '4:3', label: '4:3', hint: 'Clásico', w: 1440, h: 1080 },
  { id: '16:9', label: '16:9', hint: 'YouTube', w: 1920, h: 1080 },
  { id: '21:9', label: '21:9', hint: 'Cine', w: 2560, h: 1080 },
  { id: '2:3', label: '2:3', hint: 'Pinterest', w: 1080, h: 1620 },
];
let reframeAbort: AbortController | null = null;
export const cancelReframe = () => reframeAbort?.abort();

/**
 * The video in a new shape (9:16 from 16:9…) following what matters: the people and the ball found by the on-device
 * object detector (the same as «Seguimiento»), a few times a second; the path is smoothed so the "camera" glides,
 * and becomes the clips' horizontal position keyframes. Every video / photo clip of the main track.
 */
export async function reframe(formatId: string, onProgress?: (p: number) => void) {
  const f = REFRAME_FORMATS.find((x) => x.id === formatId);
  if (!f) return;
  const s0 = st();
  const list = s0.clips.filter((c) => c.trackId === MAIN_TRACK && (c.type === 'video' || c.type === 'image')) as MediaClip[];
  if (!list.length) throw new Error('Añade primero un vídeo');
  const { renderFrames } = await import('./exporter');
  const { ensureDetector, detect, MODEL_URL } = await import('../ai/detector');
  // (the web detector only for clips the native job can't do: loading it costs seconds)
  let detector: Awaited<ReturnType<typeof ensureDetector>> | null = null;
  reframeAbort = new AbortController();
  const signal = reframeAbort.signal;
  beginTask('reframe', 'Reencuadrando', cancelReframe, false, true);
  const W = f.w;
  const H = f.h;
  const updates = new Map<string, Partial<MediaClip>>();
  try {
    for (let n = 0; n < list.length; n++) {
      const c = list[n];
      const md = mediaOf(c);
      if (!md) continue;
      const mw = md.width || 16;
      const mh = md.height || 9;
      // how big the clip must be to fill the new shape (it is fitted inside the canvas at scale 1)
      const { cover, drawnW, drawnH, roomX, roomY } = coverFit(mw, mh, W, H);
      const xs: number[] = [];
      const ys: number[] = [];
      const ts: number[] = [];
      if (roomX > 0.001 || roomY > 0.001) {
        const aw = 320;
        const ah = Math.max(16, Math.round((aw * mh) / mw / 2) * 2);
        const job = {
          clips: [{ ...c, start: 0, trackId: MAIN_TRACK, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: undefined } as Clip],
          tracks: [{ id: MAIN_TRACK, kind: 'video' as const, muted: false, hidden: false }],
          media: s0.media,
          settings: { ...s0.settings, width: mw, height: mh, frame: undefined, frameShape: undefined, bgStyle: 'color' as const },
        };
        let lastX = 0.5;
        let lastY = 0.5;
        // one frame's detections → the focus (people by their size, the ball a little), as below
        const focus = (ds: { cat: string; score: number; cx: number; cy: number; w: number; h: number }[], t: number) => {
          let sw = 0;
          let sx = 0;
          let sy = 0;
          for (const d of ds) {
            const wgt = d.cat === 'person' ? d.w * d.h * d.score : d.cat === 'sports ball' ? aw * ah * 0.02 * d.score : 0;
            sw += wgt;
            sx += wgt * (d.cx / aw);
            sy += wgt * (d.cy / ah);
          }
          if (sw > 0) {
            lastX = sx / sw;
            lastY = sy / sw;
          }
          xs.push(lastX);
          ys.push(lastY);
          ts.push(t);
        };
        // Android, a gallery video: one native job (decode + detector on the GPU; lib/nativeVision.ts), same frames
        let nativeDone = false;
        if (c.type === 'video' && md.sourceUri) {
          const nf = Math.max(1, Math.round(c.duration * 4));
          const clipT = Array.from({ length: nf }, (_, k) => k / 4);
          const { nativeDetections } = await import('./nativeVision');
          const dets = await nativeDetections(
            { uri: md.sourceUri, srcTimes: clipT.map((t) => Math.max(0, Math.min(md.duration - 0.001, c.trimStart + t * c.speed))), width: aw, height: ah, kind: 'objects', modelUrl: MODEL_URL },
            (p) => {
              const q = (n + p) / list.length;
              onProgress?.(q);
              updateTask('reframe', { progress: q });
            },
            signal,
          );
          if (dets) {
            dets.forEach((ds, k) => focus(ds, clipT[k]));
            nativeDone = true;
          }
        }
        if (!nativeDone) detector ??= await ensureDetector();
        if (!nativeDone) await renderFrames(
          job,
          { width: aw, height: ah, fps: c.type === 'image' ? 1 : 4, from: 0, to: c.type === 'image' ? 0.5 : c.duration },
          (canvas, t, i, total) => {
            focus(detect(detector!, canvas), t);
            const p = (n + (i + 1) / total) / list.length;
            onProgress?.(p);
            updateTask('reframe', { progress: p });
          },
          signal,
        );
      }
      // smooth both ways (a gliding camera, no shake), then each focus → offset so it sits in the middle
      const keyT = ts.map((t) => srcTime(c, c.start + t + 1e-4));
      const kx = roomX > 0.001 ? thinKeys(keyT, smoothPath(xs).map((u) => focusToOffset(u, drawnW, W, roomX))) : [];
      const ky = roomY > 0.001 ? thinKeys(keyT, smoothPath(ys).map((u) => focusToOffset(u, drawnH, H, roomY))) : [];
      const kfs: KeyTracks = { ...(c.keyframes ?? {}) };
      delete kfs['transform.x'];
      delete kfs['transform.y'];
      delete kfs['transform.scale'];
      if (kx.length > 1) kfs['transform.x'] = kx;
      if (ky.length > 1) kfs['transform.y'] = ky;
      updates.set(c.id, { transform: { ...c.transform, x: kx[0]?.v ?? 0, y: ky[0]?.v ?? 0, scale: cover, rotation: c.transform.rotation }, keyframes: Object.keys(kfs).length ? kfs : undefined });
    }
    if (signal.aborted) return;
    // ONE undo step for the whole tool: applyEdit's checkpoint covers the new format too (set right after, no 2nd checkpoint)
    st().applyEdit(({ tracks, clips }) => ({ tracks, clips: clips.map((x) => (updates.has(x.id) ? ({ ...x, ...updates.get(x.id) } as Clip) : x)) }));
    useEditor.setState((x) => ({ settings: { ...x.settings, width: W, height: H } }));
    st().setStatus(`Reencuadrado a ${f.label}: la cámara sigue a las personas`);
  } finally {
    endTask('reframe');
    reframeAbort = null;
  }
}
