import { Combine, Eraser } from 'lucide-react';
import { runIntegrate } from './Integrate';
import {
  ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, ClipboardCopy, ClipboardPaste, Copy, CopyPlus, Crop, Download, Expand, EyeOff, FlipHorizontal2, FlipVertical2, Lock,
  Paintbrush, Palette, RotateCcw, RotateCw, Scissors, ScanFace, Sparkles, Trash2, Undo2, Wand2,
  Ruler,
} from 'lucide-react';
import type { MenuItem } from '../ContextMenu';
import { MAIN_TRACK, defaultAdjust, useEditor } from '../../store/editor';
import { useLayout } from '../../store/layout';
import { isMediaClip, type MediaClip } from '../../types';
import { baseClip, flipPhoto, loadPicture, moveLayer, openPhotoTool, toggleLayer, turnPhoto } from '../../lib/photoEdit';
import { exportImage } from '../../lib/exporter';
import { pictureStats, quickAdjust } from '../../lib/autoAdjust';
import { openEraser } from '../EraseDialog';
import { openRetouch } from '../RetouchDialog';
import { openCutout } from '../CutoutDialog';
import { ATTR_GROUPS } from '../../lib/attributes';

/** The composed photo as a PNG on the clipboard (to paste it in a chat or a document). */
async function copyImage() {
  const s = useEditor.getState();
  try {
    const blob = await exportImage({ clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings }, { width: s.settings.width, height: s.settings.height, time: 0, format: 'png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    s.setStatus('Foto copiada: pégala donde quieras');
  } catch {
    s.setStatus('No se pudo copiar la imagen (el navegador no lo permite)');
  }
}

/** "Ajuste automático": measures the picture (small copy) and sets the sliders, one undo step. */
export async function autoFix(clipId: string) {
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  const media = clip && s.media.find((m) => m.id === clip.mediaId);
  if (!clip || !media) return;
  const img = await loadPicture(media.url);
  const k = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const stats = pictureStats(ctx.getImageData(0, 0, c.width, c.height).data);
  s.checkpoint();
  const cur = useEditor.getState().clips.find((x) => x.id === clipId) as MediaClip | undefined;
  if (cur) s.updateClip(clipId, { adjust: { ...cur.adjust, ...quickAdjust('auto', stats) } }, false);
  s.setStatus('Ajuste automático aplicado');
}

/**
 * Right click on the photo (computers): the layer under the pointer gets picked, and every photo action is here —
 * editing, order, quick tools, style and saving.
 */
export function photoMenu(clipId: string | null): MenuItem[] {
  const s = useEditor.getState();
  const clip = clipId ? s.clips.find((c) => c.id === clipId) : undefined;
  const base = baseClip(s.clips);
  const isBase = !!clip && clip.trackId === MAIN_TRACK;
  // picture tools work on a picture layer, else on the photo
  const pic = (clip && isMediaClip(clip) && clip.type === 'image' ? clip : base) as MediaClip | undefined;
  const track = clip ? s.tracks.find((t) => t.id === clip.trackId) : undefined;
  const tool = (t: Parameters<typeof openPhotoTool>[0], g: Parameters<typeof openPhotoTool>[1]) => () => {
    if (pic) s.select([pic.id]);
    openPhotoTool(t, g);
    useLayout.getState().set({ leftOpen: true });
  };
  const items: MenuItem[] = [];
  if (clip && !isBase) {
    items.push(
      { label: 'Copiar', icon: <Copy size={14} />, shortcut: '⌘C', onClick: () => (s.select([clip.id]), s.copySelected()) },
      { label: 'Duplicar', icon: <CopyPlus size={14} />, shortcut: '⌘D', onClick: () => (s.select([clip.id]), s.duplicateSelected()) },
      { label: 'Eliminar', icon: <Trash2 size={14} />, shortcut: '⌫', danger: true, onClick: () => (s.select([clip.id]), s.deleteSelected()) },
    );
  }
  if (s.clipboard.length) items.push({ label: 'Pegar', icon: <ClipboardPaste size={14} />, shortcut: '⌘V', onClick: () => s.paste() });
  if (clip && !isBase) {
    items.push(
      { separator: true },
      { header: 'Orden' },
      { label: 'Traer al frente', icon: <ArrowUpToLine size={14} />, onClick: () => moveLayer(clip.id, 'front') },
      { label: 'Subir una capa', icon: <ChevronUp size={14} />, onClick: () => moveLayer(clip.id, 'up') },
      { label: 'Bajar una capa', icon: <ChevronDown size={14} />, onClick: () => moveLayer(clip.id, 'down') },
      { label: 'Enviar al fondo', icon: <ArrowDownToLine size={14} />, onClick: () => moveLayer(clip.id, 'back') },
      { label: track?.hidden ? 'Mostrar capa' : 'Ocultar capa', icon: <EyeOff size={14} />, onClick: () => toggleLayer(clip.id, 'hidden') },
      { label: 'Bloquear capa', icon: <Lock size={14} />, onClick: () => toggleLayer(clip.id, 'locked') },
    );
  }
  if (pic) {
    const picBase = pic.trackId === MAIN_TRACK;
    items.push(
      { separator: true },
      { header: picBase ? 'Foto' : 'Esta imagen' },
      { label: 'Recortar', icon: <Crop size={14} />, onClick: tool('crop', 'edit') },
      { label: 'Enderezar y perspectiva', icon: <Ruler size={14} />, onClick: tool('straighten', 'edit') },
      { label: 'Girar a la izquierda', icon: <RotateCcw size={14} />, onClick: () => void turnPhoto(pic.id, -1) },
      { label: 'Girar a la derecha', icon: <RotateCw size={14} />, onClick: () => void turnPhoto(pic.id, 1) },
      { label: 'Voltear en horizontal', icon: <FlipHorizontal2 size={14} />, onClick: () => void flipPhoto(pic.id, 'x') },
      { label: 'Voltear en vertical', icon: <FlipVertical2 size={14} />, onClick: () => void flipPhoto(pic.id, 'y') },
      {
        label: 'Ajuste automático',
        icon: <Sparkles size={14} />,
        onClick: () => void autoFix(pic.id),
      },
      { label: 'Quitar fondo', icon: <Scissors size={14} />, badge: 'IA', onClick: () => openCutout(pic.id) },
      { label: 'Borrador', icon: <Eraser size={14} />, onClick: () => openCutout(pic.id, 'eraser') },
      ...(pic.trackId !== MAIN_TRACK ? [{ label: 'Integrar (encajar cara, color y bordes)', icon: <Combine size={14} />, onClick: () => void runIntegrate(pic.id) }] : []),
      { label: 'Borrar con IA', icon: <Wand2 size={14} />, badge: 'IA', onClick: () => openEraser(pic.id, 'erase') },
      { label: 'Retoque de retrato', icon: <ScanFace size={14} />, badge: 'IA', onClick: () => openRetouch(pic.id, 'auto') },
      { label: 'Pincel de ajustes', icon: <Paintbrush size={14} />, onClick: tool('brush', 'edit') },
      { separator: true },
      { header: 'Estilo' },
      { label: 'Copiar estilo', icon: <Palette size={14} />, shortcut: '⌥⌘C', onClick: () => s.copyAttributes(pic.id) },
      ...(s.attrSource && s.attrSource.id !== pic.id
        ? [{ label: 'Pegar estilo', icon: <ClipboardPaste size={14} />, shortcut: '⌥⌘V', onClick: () => s.pasteAttributes([pic.id], ATTR_GROUPS.map(([g]) => g).filter((g) => g !== 'transform' && g !== 'speed' && g !== 'audio' && g !== 'anim')) }]
        : []),
      {
        label: 'Restablecer color y efectos',
        icon: <Undo2 size={14} />,
        onClick: () => s.updateClip(pic.id, { adjust: defaultAdjust(), lut: undefined, effect: undefined }),
      },
    );
  }
  items.push(
    { separator: true },
    { label: 'Copiar la imagen', icon: <ClipboardCopy size={14} />, onClick: () => void copyImage() },
    { label: 'Exportar foto…', icon: <Download size={14} />, onClick: () => s.requestExport({}) },
    { label: useLayout.getState().cinema ? 'Salir de la vista completa' : 'Vista completa', icon: <Expand size={14} />, shortcut: 'F', onClick: () => useLayout.getState().set({ cinema: !useLayout.getState().cinema }) },
  );
  return items;
}
