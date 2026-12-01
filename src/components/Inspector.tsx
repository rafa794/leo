import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Combine, PanelRightClose, Scissors } from 'lucide-react';
import { setEditingInInspector, setLinkedEdit, useEditor } from '../store/editor';
import type { MediaClip } from '../types';
import { isMediaClip } from '../types';
import { useLayout } from '../store/layout';
import MediaInspector from './MediaInspector';
import TextEditor from './TextEditor';

export default function Inspector() {
  const selectedIds = useEditor((s) => s.selectedIds);
  const single = useEditor((s) => (s.selectedIds.length === 1 ? s.clips.find((c) => c.id === s.selectedIds[0]) : undefined));
  // several clips: edit them together (the first one's values are shown; changes go to all)
  const mediaIds = useEditor(useShallow((s) => (s.selectedIds.length > 1 ? s.selectedIds.filter((id) => s.clips.some((c) => c.id === id && isMediaClip(c))) : [])));
  const primary = useEditor((s) => (mediaIds.length > 1 ? (s.clips.find((c) => c.id === mediaIds[0]) as MediaClip | undefined) : undefined));
  useEffect(() => {
    setLinkedEdit(mediaIds.length > 1 ? mediaIds : null);
    return () => setLinkedEdit(null);
  }, [mediaIds]);
  // only edits made in this panel are applied to all the selected clips
  useEffect(() => {
    const h = (e: Event) => setEditingInInspector(!!(e.target as HTMLElement | null)?.closest?.('.panel.right, .sheet'));
    window.addEventListener('pointerdown', h, true);
    window.addEventListener('focusin', h, true);
    return () => {
      window.removeEventListener('pointerdown', h, true);
      window.removeEventListener('focusin', h, true);
    };
  }, []);
  const clip = single ?? primary;
  const mediaName = useEditor((s) => (clip && isMediaClip(clip) && clip.mediaId ? s.media.find((m) => m.id === clip.mediaId)?.name : undefined));
  // the tabs below already say "Vídeo / Audio…": the header shows which clip it is
  const kind = primary ? '' : clip ? (isMediaClip(clip) ? (clip.type === 'audio' ? 'Audio' : clip.type === 'image' ? 'Imagen' : clip.type === 'compound' ? '' : 'Vídeo') : clip.style.shape ? 'Forma' : 'Texto') : '';
  const title = primary
    ? `${mediaIds.length} clips a la vez`
    : clip
      ? clip.type === 'text'
        ? clip.style.shape
          ? 'Forma'
          : 'Texto'
        : clip.type === 'compound'
          ? 'Clip combinado'
          : (mediaName ?? 'Clip').replace(/\.[a-z0-9]{2,4}$/i, '')
      : 'Propiedades';

  return (
    <aside className="panel right">
      <div className="panel-title">
        <span className="title-main" title={title} translate={clip && isMediaClip(clip) && !primary && clip.type !== 'compound' ? 'no' : undefined}>
          {title}
        </span>
        {kind && clip?.type !== 'text' && <span className="title-sub">{kind}</span>}
        <span className="spacer" />
        <button className="icon-btn sm" title="Ocultar propiedades (más espacio para el visor)" onClick={() => useLayout.getState().set(useLayout.getState().sheet ? { sheet: null } : { rightOpen: false })}>
          <PanelRightClose size={15} />
        </button>
      </div>
      {clip && isMediaClip(clip) && <MediaInspector key={primary ? `multi-${mediaIds.join()}` : clip.id} clip={clip} multi={primary ? mediaIds.length : undefined} />}
      <div className="panel-body" hidden={!!clip && isMediaClip(clip)}>
        {!clip && (
          <div className="empty-inspector">
            <Scissors size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>{selectedIds.length > 1 ? `${selectedIds.length} clips seleccionados` : 'Selecciona un clip para editarlo'}</div>
            {selectedIds.length > 1 && (
              <button className="btn small" style={{ marginTop: 12 }} onClick={() => useEditor.getState().createCompound()}>
                <Combine size={13} /> Crear clip combinado
              </button>
            )}
            <div className="hint" style={{ marginTop: 16, textAlign: 'left' }}>
              <b>Atajos</b>
              <br />
              Espacio — reproducir / pausa
              <br />S o ⌘B — cortar en el cursor
              <br />⌘C / ⌘V — copiar / pegar
              <br />⌘D — duplicar
              <br />⌫ — borrar
              <br />⌘Z / ⇧⌘Z — deshacer / rehacer
              <br />← → — fotograma a fotograma (⇧ = 1 s)
              <br />+ / − — zoom de la línea de tiempo
              <br />⌥G — crear clip combinado
              <br />M — quitar / activar audio
              <br />Clic derecho en un clip — más opciones
              <br />Arrastrar en un hueco — seleccionar con recuadro
              <br />Esquinas o ⌘+rueda en el visor — tamaño
              <br />K — fotograma clave de posición/tamaño en la aguja
              <br />Arrastrar en el visor mientras se reproduce — grabar movimiento
              <br />F — ampliar el visor (ocultar paneles)
              <br />⌥⌘C / ⌥⌘V — copiar / pegar atributos
              <br />Doble clic en un clip combinado — editar dentro
            </div>
          </div>
        )}
        {clip && !isMediaClip(clip) && <TextEditor key={clip.id} clip={clip} />}
      </div>
    </aside>
  );
}
