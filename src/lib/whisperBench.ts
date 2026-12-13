/**
 * Measuring hook for subtitles (docs/agents/effects-ai.md): `await window.__orionWhisperBench(b64, model, lang)` in
 * the Android app over CDP. `b64` = 16 kHz mono Float32 PCM in base64 (CDP sends the test speech), `model` a
 * WHISPER_MODELS id ('auto' allowed). Returns the time per stage (load = model download / open, listen = the
 * transcription itself) and the text, to compare engines.
 */
import { transcribe, type CaptionProgress } from '../ai/captions';

export async function runWhisperBench(b64: string, model = 'auto', language = 'spanish') {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const audio = new Float32Array(bytes.buffer);
  const seconds = audio.length / 16000;
  const t0 = performance.now();
  let tListen = 0;
  let engine = '';
  const onProgress = (p: CaptionProgress) => {
    if (p.engine) engine = p.engine;
    if (p.stage === 'transcribe' && !tListen) tListen = performance.now();
  };
  const chunks = await transcribe(audio, { model, language }, onProgress);
  const t1 = performance.now();
  return {
    seconds,
    load: Math.round((tListen || t1) - t0),
    listen: Math.round(t1 - (tListen || t0)),
    total: Math.round(t1 - t0),
    engine,
    text: chunks.map((c) => c.text).join('').trim(),
    chunks,
  };
}
