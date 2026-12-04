import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { player } from './player';
import { importFile } from './media';

/**
 * «Grabar voz» (voice-over with the microphone): the video plays while you talk, so you narrate over it; when you
 * stop, the recording lands on an audio track exactly where you started. Nothing leaves the device.
 */
interface RecState {
  rec: MediaRecorder | null;
  startedAt: number; // timeline second
  t0: number; // performance.now() at start
  level: number; // 0…1 mic level for the meter
  error: string | null;
}
export const useRecorder = create<RecState>(() => ({ rec: null, startedAt: 0, t0: 0, level: 0, error: null }));

let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let meter = 0;

export async function startRecording() {
  if (useRecorder.getState().rec) return;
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
  const at = useEditor.getState().time;
  rec.start(250);
  useRecorder.setState({ rec, startedAt: at, t0: performance.now(), error: null });
  meter = requestAnimationFrame(tick);
  player.play();
}

/** Stops; the recording goes on a new audio track at the moment it started. */
export async function stopRecording() {
  const { rec, startedAt } = useRecorder.getState();
  if (!rec) return;
  cancelAnimationFrame(meter);
  player.pause();
  const done = new Promise<void>((r) => (rec.onstop = () => r()));
  rec.stop();
  await done;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  useRecorder.setState({ rec: null, level: 0 });
  const type = rec.mimeType || 'audio/webm';
  const blob = new Blob(chunks, { type });
  if (blob.size < 2000) return;
  const n = new Date();
  const name = `Voz ${n.getHours()}.${String(n.getMinutes()).padStart(2, '0')}.${type.includes('mp4') ? 'm4a' : 'webm'}`;
  try {
    const item = await importFile(new File([blob], name, { type }));
    item.generated = true;
    const s = useEditor.getState();
    s.addMedia(item);
    s.addMediaClips([item.id], { start: startedAt });
    s.setStatus('Voz añadida');
  } catch (e) {
    useRecorder.setState({ error: e instanceof Error ? e.message : 'No se pudo guardar la grabación' });
  }
}

export function cancelRecording() {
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
