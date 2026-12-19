/**
 * What Whisper heard, kept in memory while Leo is open: a second language in «Traducir vídeo», or translating after making
 * the captions, doesn't listen again. Found by the sound itself (its loudness every 50 ms against its peak), so any
 * edit that is heard listens anew, while turning all of it down (the «Bajar original» of a dub) doesn't.
 */
const STEP = 800; // 50 ms at 16 kHz
const KEEP = 12; // parts of 10 minutes
const NEAR = 0.005; // of the peak

export function soundPrint(audio: Float32Array): Float32Array {
  const out = new Float32Array(Math.ceil(audio.length / STEP));
  let top = 0;
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const end = Math.min(audio.length, (i + 1) * STEP);
    for (let j = i * STEP; j < end; j++) s += audio[j] * audio[j];
    out[i] = Math.sqrt(s / (end - i * STEP));
    if (out[i] > top) top = out[i];
  }
  if (top > 0) for (let i = 0; i < out.length; i++) out[i] /= top;
  return out;
}

const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < NEAR);

const heard: { key: string; print: Float32Array; chunks: unknown }[] = [];
export const recall = <T>(key: string, print: Float32Array): T | undefined => heard.find((h) => h.key === key && same(h.print, print))?.chunks as T | undefined;
export function remember(key: string, print: Float32Array, chunks: unknown) {
  heard.unshift({ key, print, chunks });
  heard.length = Math.min(heard.length, KEEP);
}
