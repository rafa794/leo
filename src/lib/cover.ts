import { create } from 'zustand';
import { useEditor } from '../store/editor';
import { player } from './player';
import { exportImage } from './exporter';
import { newPhotoProject } from './photoMode';
import { currentProject, deleteProject, loadCoverBlob, openProject, patchProjectSettings, saveCoverBlob, saveNow } from './project';
import { saveFile } from './platform';

/**
 * «Portada» of a video (like CapCut, Dec 2026): pick any frame of the main track — or a photo of the device — at any
 * shape (`CoverPicker`), then finish it in the FULL photo editor (texts, stickers, photos, cutouts…). That photo editor
 * project is linked both ways: the photo has `settings.coverFor = <video id>` (hidden from the project list, «Hecho»
 * goes back) and the video has `settings.coverProject` + `settings.coverImage` (small picture for the project list and
 * the timeline). The full-size picture is kept as blob `<video id>:cover`; «Guardar portada» saves it as a file.
 */

/** `after`: the photo-editor tool to open once the cover is in the photo editor (Texto / Stickers / Añadir foto). */
export type CoverAfter = 'text' | 'stickers' | 'overlay' | null;
export const useCoverPicker = create<{ open: boolean; after: CoverAfter }>(() => ({ open: false, after: null }));
export const openCoverPicker = () => {
  player.pause();
  const s = useEditor.getState();
  if (!s.clips.length) return s.setStatus('Añade primero un vídeo');
  useCoverPicker.setState({ open: true });
};
export const closeCoverPicker = () => useCoverPicker.setState({ open: false });

/** A small JPEG of a picture (project list / timeline). */
async function small(blob: Blob, side = 360): Promise<string> {
  const bmp = await createImageBitmap(blob);
  const k = side / Math.max(bmp.width, bmp.height);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.82);
}

/** From the video: the chosen picture becomes a photo project (the cover) and the photo editor opens on it. */
export async function startCoverEdit(picture: Blob) {
  await saveNow();
  const video = currentProject();
  if (!video) throw new Error('Guarda primero el proyecto');
  const old = useEditor.getState().settings.coverProject;
  await newPhotoProject(new File([picture], 'Portada.png', { type: 'image/png' }), { name: `Portada · ${video.name}` });
  // (not an undo step: it's what this project is)
  useEditor.setState((s) => ({ settings: { ...s.settings, coverFor: video.id } }));
  await saveNow();
  const cover = currentProject();
  if (cover) await patchProjectSettings(video.id, { coverProject: cover.id });
  if (old && old !== cover?.id) await deleteProject(old).catch(() => undefined); // the previous cover is replaced
  useEditor.getState().setStatus('Añade texto, stickers o fotos y pulsa «Hecho»');
}

/** Opens the cover made before, to change it. */
export async function editCurrentCover() {
  const id = useEditor.getState().settings.coverProject;
  if (!id) return false;
  await saveNow();
  try {
    await openProject(id);
    return true;
  } catch {
    useEditor.getState().setStatus('No se encontró la portada: crea otra');
    return false;
  }
}

/** In the cover's photo editor: «Hecho» = save the picture into the video and go back to it. */
export async function finishCover() {
  const s = useEditor.getState();
  const videoId = s.settings.coverFor;
  if (!videoId) return;
  try {
    const blob = await exportImage({ clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings }, { width: s.settings.width, height: s.settings.height, time: 0, format: 'png' });
    const thumb = await small(blob);
    await saveNow();
    await saveCoverBlob(videoId, blob);
    const ok = await patchProjectSettings(videoId, { coverImage: thumb }, thumb);
    if (!ok) throw new Error('No se encontró el vídeo de esta portada (¿lo borraste?)');
    await openProject(videoId);
    useEditor.getState().setStatus('Portada guardada en el proyecto');
  } catch (e) {
    useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo guardar la portada');
  }
}

/** «Guardar portada»: the full-size picture as a file (gallery / Descargas). */
export async function downloadCover() {
  const p = currentProject();
  const blob = p ? await loadCoverBlob(p.id).catch(() => undefined) : undefined;
  if (!blob) return useEditor.getState().setStatus('Este vídeo aún no tiene portada');
  const r = await saveFile(blob, `Portada ${p!.name}.png`);
  useEditor.getState().setStatus(`Portada guardada en ${r.where}`);
}

