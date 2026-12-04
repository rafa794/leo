import { openCutout } from '../CutoutDialog';
import DesignEditor from '../DesignEditor';
import { Combine, Eraser, Maximize, Scissors } from 'lucide-react';
import { useState } from 'react';
import {
  ArrowLeft, ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronRight, ChevronUp, Copy, Crop, Eye, EyeOff, GripVertical, Image as ImageIcon, Lock, LockOpen, PanelRightClose, Scaling,
  SlidersHorizontal, Trash2, Type,
} from 'lucide-react';
import { MAIN_TRACK, useEditor } from '../../store/editor';
import { useLayout } from '../../store/layout';
import { isMediaClip, isTextClip, type BlendMode, type Clip, type MediaClip } from '../../types';
import { backToVideo } from '../../lib/photoMode';
import { applyBatch, useBatch } from '../../lib/batch';
import { layerTracks, moveLayer, openPhotoTool, toggleLayer, usePhotoUi } from '../../lib/photoEdit';
import { BLENDS, Prop } from '../MediaInspector';
import TextEditor from '../TextEditor';
import { MAX_CLIP_SCALE, MAX_SCALE_SLIDER } from '../Preview';

/**
 * The photo editor's right side on computers: "Capas" (front first: drag to reorder, eye = hide, lock = can't be
 * picked on the photo) and, under it, what the selected layer has (a text's editor, a sticker's opacity / blend /
 * position…). The photo itself is always the bottom layer.
 */
export default function PhotoSidebar() {
  const clips = useEditor((s) => s.clips);
  const tracks = useEditor((s) => s.tracks);
  const media = useEditor((s) => s.media);
  const selected = useEditor((s) => s.selectedIds);
  const from = useEditor((s) => s.settings.from);
  const batch = useBatch();
  const st = useEditor.getState();
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const [folded, setFolded] = useState(false);
  void tracks;
  const layers = layerTracks()
    .map((t) => ({ track: t, clip: clips.find((c) => c.trackId === t.id)! }))
    .filter((l) => l.clip && !(l.clip.type === 'audio'));
  const base = clips.find((c) => c.trackId === MAIN_TRACK);
  const sel = selected.length === 1 ? clips.find((c) => c.id === selected[0]) : undefined;
  const label = (c: Clip) => (isTextClip(c) ? c.text || 'Texto' : media.find((m) => m.id === c.mediaId)?.name.replace(/\.[a-z0-9]+$/i, '') ?? '');
  const thumb = (c: Clip) => {
    if (isTextClip(c)) return null;
    const m = media.find((x) => x.id === c.mediaId);
    return m?.thumbnails?.[0] ?? (m?.kind === 'image' ? m.url : null);
  };
  const row = (c: Clip, i: number, hidden: boolean, locked: boolean) => {
    const src = thumb(c);
    return (
      <div
        key={c.id}
        className={`layer-row ${selected.includes(c.id) ? 'sel' : ''} ${drag?.over === i && drag.id !== c.id ? 'drop' : ''} ${hidden ? 'off' : ''}`}
        data-layer={c.type}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', c.id);
          setDrag({ id: c.id, over: i });
        }}
        onDragOver={(e) => {
          if (!drag) return;
          e.preventDefault();
          if (drag.over !== i) setDrag({ ...drag, over: i });
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (drag) moveLayer(drag.id, i);
          setDrag(null);
        }}
        onDragEnd={() => setDrag(null)}
        onClick={() => !locked && st.select([c.id])}
      >
        <GripVertical size={13} className="layer-grip" />
        <span className="layer-pic">{src ? <img src={src} alt="" draggable={false} /> : isTextClip(c) ? <Type size={15} /> : <ImageIcon size={15} />}</span>
        <span className="layer-name" translate="no">
          {label(c)}
        </span>
        <button className={`icon-btn sm ${hidden ? 'active' : ''}`} title={hidden ? 'Mostrar esta capa' : 'Ocultar esta capa'} onClick={(e) => (e.stopPropagation(), toggleLayer(c.id, 'hidden'))}>
          {hidden ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
        <button className={`icon-btn sm ${locked ? 'active' : ''}`} title={locked ? 'Desbloquear' : 'Bloquear (no se puede mover en la foto)'} onClick={(e) => (e.stopPropagation(), toggleLayer(c.id, 'locked'))}>
          {locked ? <Lock size={13} /> : <LockOpen size={13} />}
        </button>
      </div>
    );
  };

  return (
    <aside className="panel right photo-side" data-testid="photo-layers">
      {from && (
        <button className="btn small photo-back" onClick={() => void backToVideo()} title="Volver al vídeo del que salió esta foto">
          <ArrowLeft size={14} /> Volver al vídeo
        </button>
      )}
      {batch.files.length > 0 && (
        <div className="batch-bar" data-testid="batch-bar">
          <span>{batch.running ? `Guardando ${batch.done} / ${batch.files.length}…` : `Lote de ${batch.files.length} fotos: edita esta y guárdalas todas con el mismo estilo`}</span>
          <div className="btn-row">
            <button className="btn small primary" disabled={batch.running} onClick={() => void applyBatch()}>
              {`Guardar las ${batch.files.length}`}
            </button>
            {!batch.running && (
              <button className="btn small" onClick={() => useBatch.setState({ files: [] })}>
                Salir del lote
              </button>
            )}
          </div>
        </div>
      )}
      <div className="panel-title">
        <button className="icon-btn sm" title={folded ? 'Mostrar las capas' : 'Plegar las capas'} onClick={() => setFolded(!folded)}>
          {folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
        </button>
        <span className="title-main">Capas</span>
        <span className="title-sub">{layers.length + 1}</span>
        <span className="spacer" />
        <button className="icon-btn sm" title="Ocultar el panel (más espacio para la foto)" onClick={() => useLayout.getState().set({ rightOpen: false })}>
          <PanelRightClose size={15} />
        </button>
      </div>
      {!folded && (
        <div className="layer-list" onDragLeave={(e) => e.currentTarget === e.target && setDrag(null)}>
          {layers.map((l, i) => row(l.clip, i, l.track.hidden, !!l.track.locked))}
          {base && (
            <div className={`layer-row base ${selected.includes(base.id) ? 'sel' : ''}`} data-layer="base" onClick={() => st.select([base.id])}>
              <span className="layer-grip" />
              <span className="layer-pic">{thumb(base) ? <img src={thumb(base)!} alt="" draggable={false} /> : <ImageIcon size={15} />}</span>
              <span className="layer-name">
                <b>Foto</b>
              </span>
              <Lock size={12} className="layer-fixed" aria-label="La foto es siempre la capa de abajo" />
            </div>
          )}
          {layers.length === 0 && <p className="hint" style={{ padding: '0 14px' }}>Añade textos, stickers o fotos desde la izquierda: aparecerán aquí encima de la foto.</p>}
        </div>
      )}
      <div className="photo-side-body">{sel ? <LayerProps key={sel.id} clip={sel} /> : <p className="hint" style={{ padding: 14 }}>Elige una capa para ver sus opciones.</p>}</div>
    </aside>
  );
}

function LayerProps({ clip }: { clip: Clip }) {
  const st = useEditor.getState();
  const [pos, setPos] = useState(false);
  const isBase = clip.trackId === MAIN_TRACK;
  const settings = useEditor((s) => s.settings);
  // inside .panel-body: it scrolls to the end and has the panel margins (it sat flush and cut off)
  if (isTextClip(clip)) return <div className="panel-body photo-text"><TextEditor clip={clip} /></div>;
  if (!isMediaClip(clip)) return null;
  const c = clip as MediaClip;
  if (isBase)
    return (
      <div className="panel-body">
        <div className="group">
          <div className="group-head">
            <b>Foto</b>
            <span className="spacer" />
            <span className="hint">{`${settings.width} × ${settings.height}`}</span>
          </div>
          <div className="quick-grid">
            <button className="btn small" onClick={() => (usePhotoUi.setState({ group: 'edit' }), openPhotoTool('crop'))}>
              <Crop size={13} /> Recortar
            </button>
            <button className="btn small" onClick={() => (usePhotoUi.setState({ group: 'edit' }), openPhotoTool('resize'))}>
              <Scaling size={13} /> Tamaño
            </button>
            <button className="btn small" onClick={() => (usePhotoUi.setState({ group: 'adjust' }), openPhotoTool('adjust'))}>
              <SlidersHorizontal size={13} /> Ajustes
            </button>
            <button
              className="btn small"
              data-testid="photo-fit"
              title="Vuelve a ponerla entera en el centro del lienzo"
              onClick={() => useEditor.getState().updateClip(c.id, { transform: { x: 0, y: 0, scale: 1, rotation: 0 } })}
            >
              <Maximize size={13} /> Encajar
            </button>
          </div>
          <p className="hint">La foto es la capa de abajo. Arrástrala en la vista previa para moverla, tira de una esquina para cambiar su tamaño y del asa de arriba para girarla; alrededor se ve el fondo del lienzo.</p>
        </div>
      </div>
    );
  return (
    <div className="panel-body">
      {/* a sticker drawn by Leo: its text and colours first (DesignEditor shows nothing for other pictures) */}
      {c.type === 'image' && <DesignEditor clip={c} />}
      <div className="group">
        <div className="group-head">
          <b>Capa</b>
        </div>
        {c.type === 'image' && (
          // the layer tools straight from here (no trip to the left: Recorte › Borrador)
          <div className="quick-grid layer-quick">
            <button className="btn small" data-layer-tool="rub" onClick={() => openCutout(c.id, 'eraser')}>
              <Eraser size={13} /> Borrador
            </button>
            <button className="btn small" data-layer-tool="bg" onClick={() => openCutout(c.id)}>
              <Scissors size={13} /> Quitar fondo
            </button>
            <button className="btn small" data-layer-tool="integrate" onClick={() => (usePhotoUi.setState({ group: 'cutout' }), openPhotoTool('integrate'))}>
              <Combine size={13} /> Integrar
            </button>
          </div>
        )}
        <Prop clip={c} path="opacity" label="Opacidad" min={0} max={1} scale={100} unit="%" keys={false} />
        <div className="prop">
          <div className="prop-head">
            <span>Modo de mezcla</span>
          </div>
          <select className="input" style={{ width: '100%' }} value={c.blend ?? 'source-over'} onChange={(e) => st.updateClip(c.id, { blend: e.target.value as BlendMode })}>
            {BLENDS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="btn-row">
          <button className="icon-btn" title="Traer al frente" onClick={() => moveLayer(c.id, 'front')}>
            <ArrowUpToLine size={16} />
          </button>
          <button className="icon-btn" title="Subir una capa" onClick={() => moveLayer(c.id, 'up')}>
            <ChevronUp size={16} />
          </button>
          <button className="icon-btn" title="Bajar una capa" onClick={() => moveLayer(c.id, 'down')}>
            <ChevronDown size={16} />
          </button>
          <button className="icon-btn" title="Enviar al fondo (justo encima de la foto)" onClick={() => moveLayer(c.id, 'back')}>
            <ArrowDownToLine size={16} />
          </button>
          <span className="spacer" />
          <button className="icon-btn" title="Duplicar (⌘D)" onClick={() => st.duplicateSelected()}>
            <Copy size={16} />
          </button>
          <button className="icon-btn" title="Eliminar (⌫)" onClick={() => st.deleteSelected()}>
            <Trash2 size={16} />
          </button>
        </div>
      </div>
      <div className="group">
        <button className="group-head fold" onClick={() => setPos(!pos)}>
          {pos ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <b>Posición y tamaño</b>
        </button>
        {pos && (
          <>
            <Prop clip={c} path="transform.scale" label="Tamaño" min={0.05} max={MAX_SCALE_SLIDER} typeMax={MAX_CLIP_SCALE} scale={100} unit="%" log keys={false} />
            <Prop clip={c} path="transform.rotation" label="Girar" min={-180} max={180} unit="°" decimals={1} keys={false} />
            <Prop clip={c} path="transform.x" label="Posición X" min={-1} max={1} step={0.5} scale={100} decimals={1} keys={false} />
            <Prop clip={c} path="transform.y" label="Posición Y" min={-1} max={1} step={0.5} scale={100} decimals={1} keys={false} />
          </>
        )}
        {!pos && <p className="hint" style={{ margin: 0 }}>En la foto: arrastra para mover, esquinas para el tamaño y el círculo para girar.</p>}
      </div>
    </div>
  );
}
