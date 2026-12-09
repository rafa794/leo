/**
 * «Sincronizar audio» (⌥⌘S / clip menu): lines up the selected clips by their sound, like DaVinci's «Auto Align
 * Clips». The reference is the clip on the main track (else the first video); every other selected clip with sound
 * (an external microphone, a second camera) moves so its sound matches. Then they are linked, and the reference's
 * own sound is muted when what was synced is a separate audio file (the better microphone wins; M brings it back).
 * Runs on the CPU in a few seconds (first 150 s of each recording); a background job with cancel.
 */
import { MAIN_TRACK, useEditor } from '../store/editor';
import { isMediaClip, type Clip, type MediaClip } from '../types';
import { decodeAudioRange } from './media';
import { findOffset } from './audioSyncMath';
import { beginTask, endTask, updateTask } from './busy';
import { uid } from './util';

const WINDOW = 150; // seconds of each recording that are compared

async function mono(c: MediaClip): Promise<{ x: Float32Array; sr: number }> {
  const m = useEditor.getState().media.find((x) => x.id === c.mediaId);
  if (!m || m.missing) throw new Error('Falta el archivo de un clip');
  const from = c.trimStart;
  const to = Math.min(c.trimStart + c.duration * c.speed, from + WINDOW);
  const buf = await decodeAudioRange(m.file, from, to);
  if (!buf) throw new Error(`«${m.name}» no tiene sonido`);
  const n = buf.length;
  const x = new Float32Array(n);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) x[i] += d[i] / buf.numberOfChannels;
  }
  return { x, sr: buf.sampleRate };
}

export async function syncSelectedAudio() {
  const s = useEditor.getState();
  const sel = s.clips.filter((c): c is MediaClip => s.selectedIds.includes(c.id) && isMediaClip(c) && (c.type === 'video' || c.type === 'audio'));
  if (sel.length < 2) {
    s.setStatus('Selecciona el vídeo y el audio que quieres sincronizar (dos o más clips con sonido)');
    return;
  }
  if (sel.some((c) => Math.abs(c.speed - 1) > 1e-3)) {
    s.setStatus('Para sincronizar, los clips deben ir a velocidad normal (1×)');
    return;
  }
  const ref = sel.find((c) => c.trackId === MAIN_TRACK) ?? sel.find((c) => c.type === 'video') ?? sel[0];
  const others = sel.filter((c) => c !== ref);
  let cancelled = false;
  const task = 'audio-sync';
  beginTask(task, 'Sincronizando audio…', () => (cancelled = true));
  try {
    const r = await mono(ref);
    const results: { id: string; offset: number; score: number }[] = [];
    for (let i = 0; i < others.length; i++) {
      if (cancelled) return;
      updateTask(task, { progress: (i + 0.3) / others.length });
      const o = await mono(others[i]);
      await new Promise((res) => setTimeout(res, 0));
      results.push({ id: others[i].id, ...findOffset(r.x, r.sr, o.x, o.sr) });
    }
    if (cancelled) return;
    const st = useEditor.getState();
    st.applyEdit(({ tracks, clips }) => {
      const cur = clips.find((c) => c.id === ref.id) as MediaClip | undefined;
      if (!cur) return { tracks, clips };
      const link = cur.link ?? uid();
      const audioOnly = results.some((x) => clips.find((c) => c.id === x.id)?.type === 'audio');
      const next = clips.map((c): Clip => {
        if (c.id === ref.id) return { ...c, link, ...(audioOnly ? { muted: true } : {}) } as MediaClip;
        const hit = results.find((x) => x.id === c.id);
        if (!hit || !isMediaClip(c)) return c;
        let start = cur.start + hit.offset;
        let { trimStart, duration } = c;
        if (start < 0) {
          // the microphone started earlier than the project: cut that part
          trimStart += -start * c.speed;
          duration += start;
          start = 0;
        }
        return { ...c, start, trimStart, duration: Math.max(0.1, duration), link };
      });
      return { tracks, clips: next };
    });
    const weak = results.some((x) => x.score < 0.12);
    const shift = results.map((x) => `${x.offset >= 0 ? '+' : ''}${x.offset.toFixed(3)} s`).join(', ');
    useEditor.getState().setStatus(
      weak
        ? `Sincronizado (${shift}), pero no estoy seguro: revisa que el sonido coincida. ⌘Z lo deshace.`
        : `Audio sincronizado (${shift}) y vinculado${others.some((c) => c.type === 'audio') ? '; el sonido de la cámara queda silenciado (M lo devuelve)' : ''}`,
    );
  } catch (e) {
    useEditor.getState().setStatus(`No se pudo sincronizar: ${e instanceof Error ? e.message : e}`);
  } finally {
    endTask(task);
  }
}
