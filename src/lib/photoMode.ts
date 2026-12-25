import { openCoverSize } from './openCover';
import { MAIN_TRACK, useEditor } from '../store/editor';
import { importFile } from './media';
import { currentProject, newProject, openProject, renameProject, saveNow } from './project';
import { exportImage } from './exporter';
import { player } from './player';

/**
 * Photo editing ("Editar foto"): a photo project is a normal project with `settings.mode = 'photo'` — the picture on
 * the main track and everything else (texts, stickers, other pictures) as layers on top of it, all at t = 0. So the
 * photo editor gets everything the video editor has for pictures for free: crop, rotate, adjust, filters, effects,
 * masks, background removal, AI object erase, texts, stickers… drawn by the same renderer and saved by exportImage().
 * There's no timeline: this module keeps every layer at 0 and as long as the picture, and the time at 0.
 *
 * "Editar este fotograma como foto": the frame under the playhead (the composed picture, texts included) becomes a
 * new photo project that remembers the video (`settings.from`) so "Volver al vídeo" goes back to it.
 */

export const usePhotoMode = () => useEditor((s) => s.settings.mode === 'photo');

const PHOTO_LEN = 10; // seconds: only so the renderer has something to draw; nobody sees time here

/** A new photo project with this picture as its base. */
export async function newPhotoProject(file: File, opts: { from?: string; name?: string; ready?: () => void } = {}) {
  if (!file.type.startsWith('image/')) throw new Error('Elige una foto (JPG, PNG, WebP…)');
  // the empty photo project first, so the editor opens at once (with its cover) while the photo is read (Rafa, 25 Dec 2026)
  await newProject();
  useEditor.setState((s) => ({ settings: { ...s.settings, ...(openCoverSize ?? {}), mode: 'photo' } })); // the photo's shape (no 16:9 crop of its cover)
  opts.ready?.();
  const media = await importFile(file);
  if (media.kind !== 'image') throw new Error('Elige una foto (JPG, PNG, WebP…)');
  const st = useEditor.getState();
  useEditor.setState({
    settings: { width: media.width, height: media.height, fps: 30, background: '#000000', mode: 'photo', ...(opts.from ? { from: opts.from } : {}) },
  });
  st.addMedia(media);
  useEditor.getState().addMediaClips([media.id], { patch: { duration: PHOTO_LEN } });
  // the base picture selected: its tools (crop, adjust, filters, AI…) are on the right at once
  useEditor.setState({ past: [], future: [], time: 0 });
  await saveNow();
  const cur = currentProject();
  if (cur && opts.name) await renameProject(cur.id, opts.name);
}

/** "Editar este fotograma como foto": the picture at the playhead, at the project's size, into the photo editor. */
export async function frameToPhoto() {
  player.pause();
  const s = useEditor.getState();
  if (!s.clips.length) return s.setStatus('No hay nada en la línea de tiempo');
  const at = s.time;
  const blob = await exportImage({ clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings }, { width: s.settings.width, height: s.settings.height, time: at, format: 'png' });
  await saveNow();
  const from = currentProject();
  const m = Math.floor(at / 60);
  const sec = Math.floor(at % 60);
  const stamp = `${m}:${String(sec).padStart(2, '0')}`;
  const file = new File([blob], `Fotograma ${stamp}.png`, { type: 'image/png' });
  await newPhotoProject(file, { from: from?.id, name: from ? `${from.name} · ${stamp}` : undefined });
  useEditor.getState().setStatus('Fotograma abierto como foto: edítalo y guárdalo con «Exportar»');
}

/** Back to the video this photo came from. */
export async function backToVideo() {
  const from = useEditor.getState().settings.from;
  if (!from) return;
  await saveNow();
  await openProject(from).catch(() => useEditor.getState().setStatus('No se encontró el vídeo de origen (¿lo borraste?)'));
}

// No timeline in a photo: every layer starts at 0 and lasts as long as the picture, and the time stays at 0.
let fixing = false;
useEditor.subscribe((s) => {
  if (fixing || s.settings.mode !== 'photo') return;
  const base = s.clips.find((c) => c.trackId === MAIN_TRACK);
  const len = base ? Math.max(PHOTO_LEN, base.duration) : PHOTO_LEN;
  const off = s.clips.some((c) => c.start !== 0 || c.duration !== len);
  if (!off && s.time === 0) return;
  fixing = true;
  useEditor.setState({ time: 0, ...(off ? { clips: s.clips.map((c) => (c.start !== 0 || c.duration !== len ? { ...c, start: 0, duration: len } : c)) } : {}) });
  fixing = false;
});
