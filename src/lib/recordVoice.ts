import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { player } from './player';
import { importFile } from './media';
import { wav } from './tts';

/**
 * «Grabar voz» (voice-over with the microphone): after a 3-2-1 countdown the video plays SILENTLY while you talk (so
 * the mic doesn't pick up the soundtrack), so you narrate over it; when you
 * stop, the recording lands on an audio track exactly where you started. Nothing leaves the device.
 */
interface RecState {
  rec: MediaRecorder | null;
  startedAt: number; // timeline second
  t0: number; // performance.now() at start
  level: number; // 0…1 mic level for the meter
  error: string | null;
  saved: string | null; // confirmation after a recording lands on the timeline
  count: number; // 3-2-1 countdown before recording (0 = none)
}
export const useRecorder = create<RecState>(() => ({ rec: null, startedAt: 0, t0: 0, level: 0, error: null, saved: null, count: 0 }));

let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let meter = 0;

let counting = 0;
export async function startRecording() {
  if (useRecorder.getState().rec || useRecorder.getState().count) return;
  player.pause();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    useRecorder.setState({ error: 'No se pudo usar el micrófono. Revisa el permiso de Leo para el micrófono.' });
    return;
  }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported?.(t));
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  // mic level for the little meter
  const ac = new AudioContext();
  const an = ac.createAnalyser();
  an.fftSize = 512;
  ac.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const tick = () => {
    if (!useRecorder.getState().rec) return void ac.close();
    an.getFloatTimeDomainData(buf);
    let m = 0;
    for (const v of buf) m = Math.max(m, Math.abs(v));
    useRecorder.setState({ level: Math.min(1, m * 1.4) });
    meter = requestAnimationFrame(tick);
  };
  // 3-2-1 like CapCut, then record and play the timeline muted
  const id = ++counting;
  for (let n = 3; n > 0; n--) {
    useRecorder.setState({ count: n, error: null, saved: null });
    await new Promise((r) => setTimeout(r, 1000));
    if (id !== counting) return; // cancelled during the countdown
  }
  useRecorder.setState({ count: 0 });
  const at = useEditor.getState().time;
  rec.start(250);
  player.silent = true;
  useRecorder.setState({ rec, startedAt: at, t0: performance.now(), error: null, saved: null });
  meter = requestAnimationFrame(tick);
  player.play();
}

/** Stops; the recording goes on a new audio track at the moment it started. */
export async function stopRecording() {
  const { rec, startedAt } = useRecorder.getState();
  if (!rec) return;
  cancelAnimationFrame(meter);
  player.pause();
  player.silent = false;
  const done = new Promise<void>((r) => (rec.onstop = () => r()));
  rec.stop();
  await done;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  useRecorder.setState({ rec: null, level: 0, saved: null });
  const type = rec.mimeType || 'audio/webm';
  const blob = new Blob(chunks, { type });
  chunks = [];
  const st = useEditor.getState();
  if (blob.size < 2000) {
    useRecorder.setState({ error: 'La grabación es demasiado corta. Mantén pulsado más tiempo y vuelve a probar.' });
    return st.setStatus('Grabación demasiado corta');
  }
  st.setStatus('Guardando la voz…');
  const n = new Date();
  const base = `Voz ${n.getHours()}.${String(n.getMinutes()).padStart(2, '0')}`;
  try {
    // MediaRecorder's WebM/MP4 has no duration in its header on Android (<audio>.duration = Infinity), which made an
    // endless clip that crashed the app. Decode it and store a plain WAV with an exact length instead.
    let file: File;
    try {
      file = new File([await toWav(blob)], `${base}.wav`, { type: 'audio/wav', lastModified: Date.now() });
    } catch {
      file = new File([blob], `${base}.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type });
    }
    const item = await importFile(file);
    if (!Number.isFinite(item.duration) || item.duration <= 0) throw new Error('No se pudo leer la duración de la grabación');
    item.generated = true;
    const s = useEditor.getState();
    s.addMedia(item);
    s.addMediaClips([item.id], { start: startedAt });
    const secs = Math.round(item.duration);
    useRecorder.setState({ error: null, saved: `✓ Voz añadida (${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}) en una pista de audio` });
    s.setStatus('Voz añadida a la línea de tiempo');
  } catch (e) {
    useRecorder.setState({ error: e instanceof Error ? e.message : 'No se pudo guardar la grabación' });
    useEditor.getState().setStatus('No se pudo guardar la grabación');
  }
}

/** Decodes the recording and re-encodes it as 16-bit mono WAV (small for speech, exact duration, plays everywhere). */
async function toWav(blob: Blob): Promise<Blob> {
  const ac = new OfflineAudioContext(1, 1, 48000);
  const buf = await ac.decodeAudioData(await blob.arrayBuffer());
  const pcm = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) pcm[i] += d[i] / buf.numberOfChannels;
  }
  return wav(pcm, buf.sampleRate);
}

export function cancelRecording() {
  if (useRecorder.getState().count) {
    counting++;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    useRecorder.setState({ count: 0 });
  }
  player.silent = false;
  const { rec } = useRecorder.getState();
  if (!rec) return;
  cancelAnimationFrame(meter);
  rec.onstop = null;
  rec.stop();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  chunks = [];
  player.pause();
  useRecorder.setState({ rec: null, level: 0 });
}
