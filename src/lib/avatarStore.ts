import { useEditor } from '../store/editor';
import { isMediaClip, type MediaClip, type MediaItem } from '../types';
import { AV_SIZE, drawAvatar, type AvatarSpec } from './avatars';
import { beginTask, endTask, updateTask } from './busy';
import { canvasBlob, newCanvas } from './canvas';
import { analyzeLipSync, encodeMouth, LIP_FPS, retime } from './lipSync';
import { decodeAudioRange, importFile } from './media';

/**
 * «Avatar que habla» on the timeline: an image clip (its poster) on its own overlay track whose media carries the look
 * and the mouth track (MediaItem.avatar). The player and the exporter draw it frame by frame (lib/avatars.ts). It is
 * linked («Vincular») to the clip its voice comes from, so they move, cut and get deleted together.
 */

const strip = (s: AvatarSpec): AvatarSpec => ({ ...s, mouth: undefined, audioClipId: undefined, text: undefined });
const LAST = 'orion.avatarLast';
export function lastAvatarLook(): AvatarSpec {
  try {
    return { char: 'ana', bg: 'circle', bgColor: '#7c5cff', ...JSON.parse(localStorage.getItem(LAST) ?? '{}') };
  } catch {
    return { char: 'ana', bg: 'circle', bgColor: '#7c5cff' };
  }
}
const remember = (s: AvatarSpec) => {
  try {
    localStorage.setItem(LAST, JSON.stringify(strip(s)));
  } catch {
    /* fine */
  }
};

async function avatarMedia(spec: AvatarSpec, duration: number, name: string): Promise<MediaItem> {
  const cv = newCanvas(AV_SIZE, AV_SIZE);
  drawAvatar(cv, spec, 0.5, null);
  const blob = await canvasBlob(cv);
  if (!blob) throw new Error('No se pudo dibujar el avatar');
  const media = await importFile(new File([blob], `${name}.png`, { type: 'image/png' }));
  media.avatar = spec;
  media.generated = true;
  media.duration = duration;
  return media;
}

/** The voice of a clip on the timeline → mouth track for the clip's own seconds. */
async function mouthOf(clip: MediaClip, onProgress?: (p: number) => void, text?: string) {
  const m = useEditor.getState().media.find((x) => x.id === clip.mediaId);
  if (!m?.file || !m.hasAudio) throw new Error('Ese clip no tiene sonido');
  const speed = clip.speed || 1;
  const from = clip.trimStart;
  const buf = await decodeAudioRange(m.file, from, from + clip.duration * speed, onProgress);
  if (!buf) throw new Error('No se pudo leer el sonido del clip');
  const pcm = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) pcm[i] += d[i] / buf.numberOfChannels;
  }
  return encodeMouth(retime(analyzeLipSync(pcm, buf.sampleRate, LIP_FPS, text), speed));
}

const audioClip = (id: string) => useEditor.getState().clips.find((c): c is MediaClip => c.id === id && isMediaClip(c));

/** Puts an avatar that speaks with the voice of `audioClipId`, at the same moment, linked to it. */
export async function createAvatar(audioClipId: string, look: AvatarSpec, text?: string) {
  const clip = audioClip(audioClipId);
  if (!clip) return useEditor.getState().setStatus('Elige primero el audio');
  const task = `avatar-${audioClipId}`;
  beginTask(task, 'Preparando el avatar', undefined);
  try {
    const mouth = await mouthOf(clip, (p) => updateTask(task, { progress: p * 0.9 }), text);
    const spec: AvatarSpec = { ...strip(look), mouth, audioClipId, text };
    remember(spec);
    const media = await avatarMedia(spec, clip.duration, 'Avatar');
    const st = useEditor.getState();
    st.addMedia(media);
    const tall = st.settings.height > st.settings.width;
    st.addMediaClips([media.id], { overlay: true, start: clip.start, patch: { duration: clip.duration, transform: { x: tall ? 0.22 : 0.3, y: tall ? 0.24 : 0.2, scale: tall ? 0.5 : 0.42, rotation: 0 } } });
    const s = useEditor.getState();
    const added = s.selectedIds[0];
    const cur = audioClip(audioClipId);
    const link = cur?.link ?? `avatar-${added}`;
    useEditor.setState({ clips: s.clips.map((c) => (c.id === added || c.id === audioClipId ? { ...c, link } : c)) });
    s.setStatus('Avatar creado: se mueve junto a su voz');
    return added;
  } catch (e) {
    useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo crear el avatar');
  } finally {
    endTask(task);
  }
}

let redraw = 0;
/** A new look for an avatar on the timeline (a new picture; one undo step per burst of changes, like stickers). */
export async function restyleAvatar(clipId: string, patch: Partial<AvatarSpec>, commit: boolean) {
  const n = ++redraw;
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const old = st.media.find((m) => m.id === clip?.mediaId);
  if (!clip || !old?.avatar) return;
  const spec = { ...old.avatar, ...patch };
  remember(spec);
  const media = await avatarMedia(spec, old.duration, old.name.replace(/\.png$/i, ''));
  if (n !== redraw) return; // a newer change won
  if (commit) useEditor.getState().checkpoint();
  useEditor.getState().addMedia(media);
  useEditor.getState().updateClip(clipId, { mediaId: media.id }, false);
}

/** Listens again to the voice (another clip, or the same one after it was trimmed) and moves the avatar onto it. */
export async function resyncAvatar(clipId: string, audioClipId: string) {
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const old = st.media.find((m) => m.id === clip?.mediaId);
  const audio = audioClip(audioClipId);
  if (!clip || !old?.avatar || !audio) return;
  const task = `avatar-${clipId}`;
  beginTask(task, 'Escuchando la voz', undefined);
  try {
    const text = audioClipId === old.avatar.audioClipId ? old.avatar.text : undefined; // the words only belong to that voice
    const mouth = await mouthOf(audio, (p) => updateTask(task, { progress: p }), text);
    const media = await avatarMedia({ ...old.avatar, mouth, audioClipId, text }, audio.duration, old.name.replace(/\.png$/i, ''));
    const s = useEditor.getState();
    s.checkpoint();
    s.addMedia(media);
    const link = audio.link ?? clip.link ?? `avatar-${clipId}`;
    useEditor.setState({
      clips: useEditor.getState().clips.map((c) =>
        c.id === clipId ? { ...c, mediaId: media.id, start: audio.start, duration: audio.duration, trimStart: 0, link } : c.id === audioClipId ? { ...c, link } : c,
      ),
    });
    s.setStatus('Avatar sincronizado con la voz');
  } catch (e) {
    useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo sincronizar');
  } finally {
    endTask(task);
  }
}

/** Clips on the timeline with sound, for «Usar un audio del proyecto». */
export function voiceClips() {
  const st = useEditor.getState();
  return st.clips.filter((c): c is MediaClip => isMediaClip(c) && (c.type === 'audio' || c.type === 'video') && !!st.media.find((m) => m.id === c.mediaId)?.hasAudio);
}
