import { useEffect, useState, type ReactNode } from 'react';
import {
  Aperture, Brush, Check, ChevronLeft, ChevronRight, CircleDashed, Crop, Droplets, Eraser, Frame, Grid3x3, Hand, ImagePlus, ImageUpscale, Loader2, Paintbrush,
  Palette, PanelLeftClose, PanelLeftOpen, Pipette, RotateCcw, RotateCw, ScanFace, Scaling, Scissors, SlidersHorizontal, Smile, Sparkles, Stamp, Sticker, SunMedium, Type, Wand2, X,
  FlipHorizontal2, Spline, BarChart3, PaintBucket,
} from 'lucide-react';
import { useEditor, MAIN_TRACK } from '../../store/editor';
import { useLayout } from '../../store/layout';
import type { MediaClip } from '../../types';
import { closePhotoTool, flipPhoto, openPhotoTool, turnPhoto, usePhotoTargetId, usePhotoUi, type PhotoGroup, type PhotoTool } from '../../lib/photoEdit';
import { AdjustTab, EffectsTab, FiltersTab, VideoBackground, VideoMask } from '../MediaInspector';
import CanvasBackground from '../CanvasBackground';
import { UpscaleBox } from '../PhotoTools';
import { openEraser } from '../EraseDialog';
import { openRetouch } from '../RetouchDialog';
import { openLiquify } from '../LiquifyDialog';
import { openDraw } from '../DrawDialog';
import StickersPanel from '../StickersPanel';
import TextPanel from '../TextPanel';
import MediaPanel from '../MediaPanel';
import { CropPanel } from './Crop';
import { BrushPanel } from './Brush';
import { CurvesPanel, LevelsPanel, ReplacePanel } from './Tone';
import { FramesPanel, ResizePanel, TexturesPanel } from './Looks';

/**
 * The photo editor's left side on computers (like web photo editors: BeFunky, Fotor, Pixlr): a column of groups;
 * each group lists its tools in sections, and a tool opens its own panel here ("‹" goes back). The tools work on the
 * selected layer, or on the photo when nothing (or a text) is selected.
 */

const GROUPS: { id: PhotoGroup; rail: string; title: string; icon: typeof Crop }[] = [
  { id: 'edit', rail: 'Editar', title: 'Editar', icon: SlidersHorizontal },
  { id: 'retouch', rail: 'Retoque', title: 'Retoque', icon: ScanFace },
  { id: 'erase', rail: 'Fondo', title: 'Borrar y fondo', icon: Eraser },
  { id: 'looks', rail: 'Filtros', title: 'Filtros y efectos', icon: Aperture },
  { id: 'art', rail: 'Artístico', title: 'Artístico', icon: Palette },
  { id: 'frames', rail: 'Marcos', title: 'Marcos', icon: Frame },
  { id: 'stickers', rail: 'Stickers', title: 'Stickers y formas', icon: Sticker },
  { id: 'text', rail: 'Texto', title: 'Texto', icon: Type },
  { id: 'textures', rail: 'Texturas', title: 'Texturas', icon: SunMedium },
  { id: 'media', rail: 'Fotos', title: 'Añadir foto', icon: ImagePlus },
];

const TOOL_TITLES: Record<NonNullable<PhotoTool>, string> = {
  crop: 'Recortar y enderezar',
  resize: 'Cambiar tamaño',
  adjust: 'Ajustes',
  levels: 'Niveles',
  curves: 'Curvas',
  replace: 'Sustituir color',
  brush: 'Pincel de ajustes',
  upscale: 'Mejorar calidad con IA',
  bg: 'Quitar fondo',
  mask: 'Máscara',
  canvas: 'Fondo del lienzo',
};
/** Tools that are a "mode" on the viewer, with ✓ / ✗. */
const MODES = new Set<PhotoTool>(['crop', 'brush']);

type Item = { id: string; label: string; icon: ReactNode; hint?: string; run: () => void; badge?: string; disabled?: boolean; instant?: boolean };

/** ✗ Cancelar / ✓ Aplicar at the bottom of a mode's panel. */
export function ToolFooter({ busy, disabled, onApply }: { busy?: boolean; disabled?: boolean; onApply: () => void }) {
  return (
    <div className="tool-footer">
      <button className="btn" disabled={busy} onClick={closePhotoTool} data-testid="tool-cancel">
        <X size={14} /> Cancelar
      </button>
      <button className="btn primary" disabled={busy || disabled} onClick={onApply} data-testid="tool-apply">
        {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Aplicar
      </button>
    </div>
  );
}

function List({ sections }: { sections: [string, Item[]][] }) {
  return (
    <div className="tool-list">
      {sections.map(([title, items]) => (
        <div key={title} className="tool-section">
          <div className="tool-section-title">{title}</div>
          {items.map((it) => (
            <button key={it.id} className="tool-item" data-tool-item={it.id} title={it.hint} disabled={it.disabled} onClick={it.run}>
              <span className="tool-item-icon">{it.icon}</span>
              <span className="tool-item-label">{it.label}</span>
              {it.badge && <span className="badge">{it.badge}</span>}
              {!it.instant && <ChevronRight size={14} className="tool-item-go" />}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export default function PhotoRail() {
  const ui = usePhotoUi();
  const open = useLayout((s) => s.leftOpen);
  const setLayout = useLayout((s) => s.set);
  const targetId = usePhotoTargetId();
  const clip = useEditor((s) => s.clips.find((c) => c.id === targetId) as MediaClip | undefined);
  const name = useEditor((s) => (clip ? s.media.find((m) => m.id === clip.mediaId)?.name.replace(/\.[a-z0-9]+$/i, '') : ''));
  const isBase = clip?.trackId === MAIN_TRACK;
  const [lookTab, setLookTab] = useState<'filters' | 'effects'>('filters');
  // a text being typed / added from the Texto panel keeps that panel; picking another group closes the tool
  useEffect(() => {
    if (ui.tool && !clip) closePhotoTool();
  }, [ui.tool, clip]);

  // clicking the open group again hides the panel (more room for the photo); another group closes the open tool
  const pick = (g: PhotoGroup) => {
    if (open && ui.group === g && !ui.tool) return setLayout({ leftOpen: false });
    usePhotoUi.setState({ group: g, tool: null });
    setLayout({ leftOpen: true });
  };
  const tool = (t: PhotoTool) => () => openPhotoTool(t);
  const id = clip?.id ?? '';
  const sz = 18;

  const editList: [string, Item[]][] = [
    [
      'Básico',
      [
        { id: 'crop', label: 'Recortar y enderezar', icon: <Crop size={sz} />, run: tool('crop'), hint: 'Recorta, endereza, gira, voltea y corrige la perspectiva' },
        { id: 'resize', label: 'Cambiar tamaño', icon: <Scaling size={sz} />, run: tool('resize'), hint: 'Los píxeles de la foto exportada', disabled: !isBase },
        { id: 'rot-l', label: 'Girar a la izquierda', icon: <RotateCcw size={sz} />, run: () => void turnPhoto(id, -1), instant: true },
        { id: 'rot-r', label: 'Girar a la derecha', icon: <RotateCw size={sz} />, run: () => void turnPhoto(id, 1), instant: true },
        { id: 'flip', label: 'Voltear (espejo)', icon: <FlipHorizontal2 size={sz} />, run: () => void flipPhoto(id, 'x'), instant: true },
      ],
    ],
    [
      'Luz y color',
      [
        { id: 'adjust', label: 'Ajustes y automático', icon: <SlidersHorizontal size={sz} />, run: tool('adjust'), hint: 'Exposición, contraste, color, HSL… y ajustes de un toque' },
        { id: 'levels', label: 'Niveles', icon: <BarChart3 size={sz} />, run: tool('levels'), hint: 'Punto negro, blanco y medios con histograma' },
        { id: 'curves', label: 'Curvas', icon: <Spline size={sz} />, run: tool('curves'), hint: 'Curva de tonos por canal' },
        { id: 'replace', label: 'Sustituir color', icon: <PaintBucket size={sz} />, run: tool('replace'), hint: 'Cambia un color por otro' },
      ],
    ],
    [
      'Retocar zonas',
      [{ id: 'brush', label: 'Pincel de ajustes', icon: <Brush size={sz} />, run: tool('brush'), hint: 'Aclara, oscurece o da color solo donde pintes' }],
    ],
    [
      'Detalle',
      [{ id: 'upscale', label: 'Mejorar calidad con IA', icon: <ImageUpscale size={sz} />, run: tool('upscale'), badge: 'IA', hint: 'Agranda y recupera detalle, en tu equipo' }],
    ],
  ];
  const retouchList: [string, Item[]][] = [
    [
      'Rostro',
      [
        { id: 'auto', label: 'Retrato IA', icon: <Sparkles size={sz} />, run: () => openRetouch(id, 'auto'), badge: 'IA', hint: 'Retoque natural de un toque: piel, ojos y luz' },
        { id: 'face', label: 'Forma de la cara', icon: <ScanFace size={sz} />, run: () => openRetouch(id, 'face'), hint: 'Afinar la cara, ojos, nariz, boca, barbilla…' },
        { id: 'skin', label: 'Piel', icon: <Smile size={sz} />, run: () => openRetouch(id, 'skin'), hint: 'Suavizar, arrugas, ojeras, dientes' },
        { id: 'makeup', label: 'Maquillaje', icon: <Palette size={sz} />, run: () => openRetouch(id, 'makeup'), hint: 'Labios, colorete y cejas' },
      ],
    ],
    [
      'Herramientas',
      [
        { id: 'liquify', label: 'Remodelar', icon: <Hand size={sz} />, run: () => openLiquify(id), hint: 'Deforma con el ratón: empujar, girar, reducir, aumentar' },
        { id: 'clone', label: 'Clonar', icon: <Stamp size={sz} />, run: () => openEraser(id, 'clone'), hint: 'Copia una zona de la foto sobre otra' },
        { id: 'draw', label: 'Dibujar', icon: <Paintbrush size={sz} />, run: () => openDraw(), hint: 'Neón, rotulador, emojis, texto a mano' },
      ],
    ],
  ];
  const eraseList: [string, Item[]][] = [
    [
      'Borrar',
      [
        { id: 'erase', label: 'Borrar con IA', icon: <Wand2 size={sz} />, run: () => openEraser(id, 'erase'), badge: 'IA', hint: 'Pinta algo y la IA lo hace desaparecer' },
        { id: 'mosaic', label: 'Mosaico', icon: <Grid3x3 size={sz} />, run: () => openEraser(id, 'mosaic'), hint: 'Pixela caras, matrículas o datos' },
        { id: 'blur', label: 'Desenfocar zona', icon: <Droplets size={sz} />, run: () => openEraser(id, 'blur'), hint: 'Desenfoca lo que pintes' },
      ],
    ],
    [
      'Fondo',
      [
        { id: 'bg', label: 'Quitar fondo', icon: <Scissors size={sz} />, run: tool('bg'), badge: 'IA', hint: 'Recorta la persona del fondo' },
        { id: 'mask', label: 'Máscara', icon: <CircleDashed size={sz} />, run: tool('mask'), hint: 'Círculo, corazón, estrella, degradado…' },
        { id: 'canvas', label: 'Fondo del lienzo', icon: <Pipette size={sz} />, run: tool('canvas'), hint: 'Color, foto desenfocada o transparente' },
      ],
    ],
  ];

  const g = GROUPS.find((x) => x.id === ui.group)!;
  let content: ReactNode = null;
  if (ui.tool && clip) {
    const t = ui.tool;
    const body =
      t === 'crop' ? <CropPanel key={clip.id} clip={clip} />
      : t === 'brush' ? <BrushPanel key={clip.id} clip={clip} />
      : t === 'resize' ? <ResizePanel />
      : t === 'adjust' ? <div className="tool-body"><AdjustTab clip={clip} /></div>
      : t === 'levels' ? <LevelsPanel clip={clip} />
      : t === 'curves' ? <CurvesPanel clip={clip} />
      : t === 'replace' ? <ReplacePanel clip={clip} />
      : t === 'upscale' ? <div className="tool-body"><UpscaleBox clip={clip} /></div>
      : t === 'bg' ? <div className="tool-body"><VideoBackground clip={clip} /></div>
      : t === 'mask' ? <div className="tool-body"><VideoMask clip={clip} /></div>
      : t === 'canvas' ? <div className="tool-body"><CanvasBackground /></div>
      : null;
    content = (
      <>
        <div className="tool-head">
          <button className="icon-btn sm" title={MODES.has(t) ? 'Cancelar' : 'Volver'} onClick={closePhotoTool} data-testid="tool-back">
            <ChevronLeft size={16} />
          </button>
          <b>{TOOL_TITLES[t]}</b>
          <span className="spacer" />
          <span className="tool-target" translate="no" title="Se aplica a esta capa">
            {isBase ? <span>Foto</span> : name}
          </span>
        </div>
        {body}
      </>
    );
  } else {
    const list = ui.group === 'edit' ? editList : ui.group === 'retouch' ? retouchList : ui.group === 'erase' ? eraseList : null;
    content = (
      <>
        <div className="panel-title">
          <span className="title-main">{g.title}</span>
          {clip && list && (
            <span className="tool-target" translate="no" title="Las herramientas se aplican a esta capa (elige otra en Capas)">
              {isBase ? <span>Foto</span> : name}
            </span>
          )}
        </div>
        {list && clip && <List sections={list} />}
        {ui.group === 'looks' && clip && (
          <div className="tool-body">
            <div className="subtabs">
              <button className={lookTab === 'filters' ? 'active' : ''} onClick={() => setLookTab('filters')}>
                Filtros
              </button>
              <button className={lookTab === 'effects' ? 'active' : ''} onClick={() => setLookTab('effects')}>
                Efectos
              </button>
            </div>
            {lookTab === 'filters' ? <FiltersTab clip={clip} /> : <EffectsTab clip={clip} skip="Artístico" />}
          </div>
        )}
        {ui.group === 'art' && clip && (
          <div className="tool-body">
            <EffectsTab clip={clip} only="Artístico" />
            <p className="hint">Estilos pintados en tu equipo, al momento. Los «efectos de IA» generativos necesitan una tarjeta gráfica o un servidor de pago, así que no están.</p>
          </div>
        )}
        {ui.group === 'frames' && <FramesPanel />}
        {ui.group === 'textures' && <TexturesPanel />}
        {ui.group === 'stickers' && <StickersPanel />}
        {ui.group === 'text' && <TextPanel />}
        {ui.group === 'media' && <MediaPanel />}
      </>
    );
  }

  return (
    <aside className={`panel left photo-rail ${open ? '' : 'collapsed'}`} data-testid="photo-rail">
      <nav className="left-tabs">
        {GROUPS.map((x) => (
          <button key={x.id} className={`left-tab ${open && ui.group === x.id ? 'active' : ''}`} data-photo-group={x.id} title={x.title} onClick={() => pick(x.id)}>
            <x.icon size={20} />
            {x.rail}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button className="left-tab" title={open ? 'Ocultar panel' : 'Mostrar panel'} onClick={() => setLayout({ leftOpen: !open })}>
          {open ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
        </button>
      </nav>
      <div className="left-content photo-panel" hidden={!open}>
        {content}
      </div>
    </aside>
  );
}

