import { useEffect, useState, type ReactNode , useRef} from 'react';
import GiftBow from '../GiftBow';
import { leaveTools } from '../../lib/leaveTool';
import {
  Aperture, Brush, Check, ChevronLeft, ChevronRight, CircleDashed, Crop, Droplets, Eraser, Frame, Grid3x3, Hand, ImagePlus, ImageUpscale, Loader2, Paintbrush,
  Palette, PanelLeftClose, PanelLeftOpen, Pipette, RotateCcw, RotateCw, ScanFace, Scaling, Scissors, SlidersHorizontal, Smile, Sparkles, Stamp, Sticker, SunMedium, Type, Wand2, Combine, Layout, 
  FlipHorizontal2, Spline, BarChart3, PaintBucket, Search,
  Ruler,
  Zap,
  Expand,
} from 'lucide-react';
import { useEditor, MAIN_TRACK } from '../../store/editor';
import { useLayout } from '../../store/layout';
import type { MediaClip } from '../../types';
import { closePhotoTool, flipPhoto, openPhotoTool, turnPhoto, usePhotoTargetId, usePhotoUi, type PhotoGroup, type PhotoTool, setModeFinish } from '../../lib/photoEdit';
import { AdjustTab, AiEffectsTab, EffectsTab, FiltersTab, VideoBackground, VideoMask } from '../MediaInspector';
import CanvasBackground from '../CanvasBackground';
import CanvasPanel from '../../mobile/CanvasPanel';
import { IntegratePanel } from './Integrate';
import { quickEnhanceClip } from '../../lib/aiUpscale';
import { UpscaleBox } from '../PhotoTools';
import { ExpandPanel } from './Expand';
import { openEraser } from '../EraseDialog';
import { openRetouch } from '../RetouchLazy';
import { openCutout } from '../CutoutDialog';
import { openLiquify } from '../LiquifyDialog';
import { openDraw } from '../DrawDialog';
import StickersPanel from '../StickersPanel';
import TextPanel from '../TextPanel';
import MediaPanel from '../MediaPanel';
import { CropPanel, StraightenPanel } from './Crop';
import { BrushPanel } from './Brush';
import { CurvesPanel, LevelsPanel } from './Tone';
import { RecolorPanel } from './Recolor';
import { FramesPanel, ResizePanel, TexturesPanel } from './Looks';
import { RotateTools } from '../../mobile/MobileApp';
import ToolSearch from '../ToolSearch';
import { lookEntries, type SearchEntry } from '../../lib/toolSearch';
import { effectDef } from '../../lib/effects';
import { BUILTIN_LUTS, FILTER_GROUPS } from '../../lib/gl';

/**
 * The photo editor's left side on computers (like web photo editors: BeFunky, Fotor, Pixlr): a column of groups;
 * each group lists its tools in sections, and a tool opens its own panel here ("‹" goes back). The tools work on the
 * selected layer, or on the photo when nothing (or a text) is selected.
 */

const GROUPS: { id: PhotoGroup; rail: string; title: string; icon: typeof Crop }[] = [
  // same order and logic as the phone's tool row: shape → light / colour → looks → face → erase → cut out → frame → add
  { id: 'search', rail: 'Buscar', title: 'Buscar', icon: Search },
  { id: 'edit', rail: 'Editar', title: 'Editar', icon: Crop },
  { id: 'adjust', rail: 'Ajustar', title: 'Ajustar', icon: SlidersHorizontal },
  { id: 'looks', rail: 'Filtros', title: 'Filtros y efectos', icon: Aperture },
  { id: 'textures', rail: 'Texturas', title: 'Texturas', icon: SunMedium },
  { id: 'retouch', rail: 'Retoque', title: 'Retoque', icon: ScanFace },
  { id: 'erase', rail: 'Borrar', title: 'Borrar', icon: Eraser },
  { id: 'cutout', rail: 'Recorte', title: 'Recorte', icon: Scissors },
  { id: 'frames', rail: 'Marco', title: 'Marco, máscara y fondo', icon: Frame },
  { id: 'text', rail: 'Texto', title: 'Texto', icon: Type },
  { id: 'stickers', rail: 'Stickers', title: 'Stickers y formas', icon: Sticker },
  { id: 'draw', rail: 'Pincel', title: 'Pincel', icon: Paintbrush },
  { id: 'media', rail: 'Fotos', title: 'Añadir foto', icon: ImagePlus },
];

const TOOL_TITLES: Record<NonNullable<PhotoTool>, string> = {
  crop: 'Recortar',
  straighten: 'Enderezar y perspectiva',
  resize: 'Cambiar tamaño',
  adjust: 'Ajustes',
  levels: 'Niveles',
  curves: 'Curvas',
  replace: 'Sustituir color',
  brush: 'Pincel de ajustes',
  upscale: 'Mejorar calidad con IA',
  expand: 'Ampliar con IA',
  bg: 'Quitar fondo',
  mask: 'Máscara',
  canvas: 'Fondo del lienzo',
  lienzo: 'Lienzo',
  rotate: 'Girar y ampliar',
  integrate: 'Integrar',
};
/** Tools that are a "mode" on the viewer, with ✓ / ✗. */
const MODES = new Set<PhotoTool>(['crop', 'straighten', 'brush']);

type Item = { id: string; label: string; icon: ReactNode; hint?: string; run: () => void; badge?: string; disabled?: boolean; instant?: boolean };

/**
 * The bottom of a mode's panel: no «Aplicar» — the work is kept when you leave the tool (back, another tool), and
 * ⌘Z in the project takes it back. `disabled` = nothing to keep (leaving just closes).
 */
export function ToolFooter({ busy, disabled, onApply }: { busy?: boolean; disabled?: boolean; onApply: () => void | Promise<void> }) {
  const fn = useRef(onApply);
  fn.current = onApply;
  useEffect(() => {
    setModeFinish(disabled ? null : () => fn.current());
  }, [disabled]);
  useEffect(() => () => setModeFinish(null), []);
  return (
    <div className="tool-footer saved-note">
      {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Se guarda al salir · ⌘Z para deshacer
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
            <button key={it.id} className="tool-item" data-tool-item={it.id} title={it.hint} disabled={it.disabled} onClick={() => (leaveTools(), it.run())}>
              <span className="tool-item-icon">{it.icon}</span>
              <span className="tool-item-label">{it.label}</span>
              <GiftBow id={it.id} />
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
  const [lookTab, setLookTab] = useState<'filters' | 'effects' | 'aifx'>('filters');
  // a text being typed / added from the Texto panel keeps that panel; picking another group closes the tool
  useEffect(() => {
    if (ui.tool && !clip) closePhotoTool();
  }, [ui.tool, clip]);

  // clicking the open group again hides the panel (more room for the photo); another group closes the open tool
  const pick = (g: PhotoGroup) => {
    leaveTools(); // an open tool (Retrato, Borrar…) closes, keeping its work: go straight to the new place
    if (usePhotoUi.getState().tool) void closePhotoTool();
    if (g === 'draw') return openDraw(); // «Pincel» opens full screen, nothing to list
    if (g === 'retouch' && clip) return openRetouch(clip.id, 'auto'); // Retoque = the Retrato tool straight away (Remodelar is a tab in it)
    if (open && ui.group === g && !ui.tool) return setLayout({ leftOpen: false });
    usePhotoUi.setState({ group: g, tool: null });
    setLayout({ leftOpen: true });
  };
  const tool = (t: PhotoTool) => () => {
    leaveTools();
    void closePhotoTool().then(() => openPhotoTool(t));
  };
  const id = clip?.id ?? '';
  const sz = 18;

  const editList: [string, Item[]][] = [
    [
      'Forma y tamaño',
      [
        { id: 'lienzo', label: 'Lienzo', icon: <Layout size={sz} />, run: tool('lienzo'), hint: 'Forma para cada red (Instagram, TikTok, YouTube…), tamaño y posición', disabled: !isBase },
        { id: 'crop', label: 'Recortar', icon: <Crop size={sz} />, run: tool('crop'), hint: 'Arrastra las esquinas o los lados del recuadro' },
        { id: 'rotate', label: 'Girar y ampliar', icon: <RotateCw size={sz} />, run: tool('rotate'), hint: 'Voltear, girar, ángulo y zoom sin que se vean las esquinas', disabled: !isBase },
        { id: 'straighten', label: 'Enderezar y perspectiva', icon: <Ruler size={sz} />, run: tool('straighten'), hint: 'Corrige una foto torcida o inclinada' },
        { id: 'resize', label: 'Cambiar tamaño', icon: <Scaling size={sz} />, run: tool('resize'), hint: 'Los píxeles de la foto exportada', disabled: !isBase },
      ],
    ],
    [
      'Rápido',
      [
        { id: 'rot-l', label: 'Girar a la izquierda', icon: <RotateCcw size={sz} />, run: () => void turnPhoto(id, -1), instant: true },
        { id: 'flip', label: 'Voltear (espejo)', icon: <FlipHorizontal2 size={sz} />, run: () => void flipPhoto(id, 'x'), instant: true },
      ],
    ],
  ];
  const adjustList: [string, Item[]][] = [
    [
      'Luz y color',
      [
        { id: 'adjust', label: 'Ajustes y automático', icon: <SlidersHorizontal size={sz} />, run: tool('adjust'), hint: 'Exposición, contraste, color, HSL… y ajustes de un toque' },
        { id: 'levels', label: 'Niveles', icon: <BarChart3 size={sz} />, run: tool('levels'), hint: 'Punto negro, blanco y medios con histograma' },
        { id: 'curves', label: 'Curvas', icon: <Spline size={sz} />, run: tool('curves'), hint: 'Curva de tonos por canal' },
        { id: 'replace', label: 'Cambiar color', icon: <PaintBucket size={sz} />, run: tool('replace'), hint: 'Toca un color de la foto y cámbialo por otro' },
        { id: 'brush', label: 'Pincel de ajustes', icon: <Brush size={sz} />, run: tool('brush'), hint: 'Aclara, oscurece o da color solo donde pintes' },
      ],
    ],
    [
      'Calidad',
      [
        { id: 'quick', label: 'Mejorar (rápido)', icon: <Wand2 size={sz} />, run: () => void quickEnhanceClip(id), instant: true, hint: 'Nitidez, detalle y tono en un segundo' },
        { id: 'upscale', label: 'Mejorar calidad con IA', icon: <ImageUpscale size={sz} />, run: tool('upscale'), badge: 'IA', hint: 'Agranda y recupera detalle, en tu equipo' },
      ],
    ],
  ];
  const retouchList: [string, Item[]][] = [
    [
      'Rostro',
      [
        { id: 'auto', label: 'Retrato IA', icon: <Sparkles size={sz} />, run: () => openRetouch(id, 'auto'), badge: 'IA', hint: 'Retoque natural de un toque: piel, ojos y luz' },
        { id: 'face', label: 'Forma de la cara', icon: <ScanFace size={sz} />, run: () => openRetouch(id, 'face'), hint: 'Cabeza, cara, cejas, ojos, nariz y labios' },
        { id: 'skin', label: 'Piel', icon: <Smile size={sz} />, run: () => openRetouch(id, 'skin'), hint: 'Granos, suavizar, arrugas, ojeras, papada, dientes' },
        { id: 'makeup', label: 'Maquillaje', icon: <Palette size={sz} />, run: () => openRetouch(id, 'makeup'), hint: 'Labios, colorete y cejas' },
        { id: 'light', label: 'Luz', icon: <Zap size={sz} />, run: () => openRetouch(id, 'light'), hint: 'Luz de cara, contraluz y brillo del pelo' },
      ],
    ],
    [
      'Cuerpo',
      [{ id: 'liquify', label: 'Remodelar', icon: <Hand size={sz} />, run: () => openLiquify(id), hint: 'Deforma con el ratón: empujar, girar, reducir, aumentar' }],
    ],
  ];
  const eraseList: [string, Item[]][] = [
    [
      'Borrar o tapar algo',
      [
        { id: 'erase', label: 'Borrar con IA', icon: <Wand2 size={sz} />, run: () => openEraser(id, 'erase'), badge: 'IA', hint: 'Pinta algo y la IA lo hace desaparecer' },
        { id: 'clone', label: 'Clonar', icon: <Stamp size={sz} />, run: () => openEraser(id, 'clone'), hint: 'Copia una zona de la foto sobre otra' },
        { id: 'mosaic', label: 'Mosaico', icon: <Grid3x3 size={sz} />, run: () => openEraser(id, 'mosaic'), hint: 'Pixela caras, matrículas o datos' },
        { id: 'blur', label: 'Desenfocar zona', icon: <Droplets size={sz} />, run: () => openEraser(id, 'blur'), hint: 'Desenfoca lo que pintes' },
      ],
    ],
  ];
  const cutoutList: [string, Item[]][] = [
    [
      'Recortar una persona u objeto',
      [
        { id: 'bg', label: 'Quitar fondo', icon: <Scissors size={sz} />, run: () => openCutout(id), badge: 'IA', hint: 'Personas u objetos, borrador, contorno y fondo nuevo' },
        { id: 'rub', label: 'Borrador', icon: <Eraser size={sz} />, run: () => openCutout(id, 'eraser'), hint: 'Borra partes de una capa viendo la foto de detrás' },
        { id: 'integrate', label: 'Integrar', icon: <Combine size={sz} />, run: tool('integrate'), disabled: isBase, hint: isBase ? 'Para una foto que esté encima de otra (elígela en Capas)' : 'Encaja la cara, iguala la luz y funde el borde' },
      ],
    ],
  ];
  const frameList: [string, Item[]][] = [
    [
      'Bordes y fondo',
      [
        { id: 'mask', label: 'Máscara', icon: <CircleDashed size={sz} />, run: tool('mask'), hint: 'Círculo, corazón, estrella, degradado…' },
        { id: 'canvas', label: 'Fondo del lienzo', icon: <Pipette size={sz} />, run: tool('canvas'), hint: 'Color, foto desenfocada o transparente' },
        { id: 'expand', label: 'Ampliar con IA', icon: <Expand size={sz} />, run: tool('expand'), badge: 'IA', hint: 'Cambia la forma y la IA rellena los bordes' },
      ],
    ],
  ];

  // 🔍 every tool of every group, plus the effects and filters (applied to the layer, then their panel opens)
  const groupTitle = (gid: PhotoGroup) => GROUPS.find((x) => x.id === gid)?.title ?? '';
  const searchList: SearchEntry[] = [
    ...([['edit', editList], ['adjust', adjustList], ['retouch', retouchList], ['erase', eraseList], ['cutout', cutoutList], ['frames', frameList]] as const).flatMap(([gid, lists]) =>
      lists.flatMap(([, items]) =>
        items
          .filter((it) => !it.disabled)
          .map((it) => ({ id: it.id, label: it.label, group: groupTitle(gid), kind: 'tool' as const, words: it.hint, run: () => (usePhotoUi.setState({ group: gid, tool: null }), it.run()) })),
      ),
    ),
    ...(['frames', 'textures', 'text', 'stickers', 'draw', 'media', 'looks'] as const).map((gid) => ({ id: `g:${gid}`, label: GROUPS.find((x) => x.id === gid)!.rail, group: groupTitle(gid), kind: 'tool' as const, run: () => pick(gid) })),
    ...(clip
      ? lookEntries(true, {
          effect: (fx) => {
            useEditor.getState().updateClip(clip.id, { effect: { id: fx, intensity: effectDef(fx)!.intensity, speed: 1 } });
            setLookTab('effects');
            usePhotoUi.setState({ group: 'looks', tool: null });
          },
          filter: (lut) => {
            useEditor.getState().updateClip(clip.id, { lut: { id: lut, name: BUILTIN_LUTS.find((l) => l[0] === lut)?.[1] ?? lut, intensity: 100 } });
            setLookTab('filters');
            usePhotoUi.setState({ group: 'looks', tool: null });
          },
        }, { luts: BUILTIN_LUTS, groups: FILTER_GROUPS })
      : []),
  ];
  const g = GROUPS.find((x) => x.id === ui.group)!;
  let content: ReactNode = null;
  if (ui.tool && clip) {
    const t = ui.tool;
    const body = <PhotoToolBody tool={t} clip={clip} />;
    content = (
      <>
        <div className="tool-head">
          <button className="icon-btn sm" title={MODES.has(t) ? 'Volver (se guarda)' : 'Volver'} onClick={() => void closePhotoTool()} data-testid="tool-back">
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
    const list =
      ui.group === 'edit' ? editList
      : ui.group === 'adjust' ? adjustList
      : ui.group === 'retouch' ? retouchList
      : ui.group === 'erase' ? eraseList
      : ui.group === 'cutout' ? cutoutList
      : ui.group === 'frames' ? frameList
      : null;
    content = (
      <>
        <div className="panel-title">
          <span className="title-main ellipsis">{g.title}</span>
          {clip && list && ui.group !== 'search' && (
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
              <button className={lookTab === 'aifx' ? 'active' : ''} onClick={() => setLookTab('aifx')}>
                Efectos IA
              </button>
            </div>
            {lookTab === 'filters' ? <FiltersTab clip={clip} /> : lookTab === 'aifx' ? <AiEffectsTab clip={clip} /> : <EffectsTab clip={clip} />}
          </div>
        )}
        {ui.group === 'search' && <ToolSearch entries={searchList} />}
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


/** The panel of one photo tool — the same on computers (left panel) and phones (docked under the picture). */
export function PhotoToolBody({ tool: t, clip }: { tool: NonNullable<PhotoTool>; clip: MediaClip }) {
  return t === 'crop' ? <CropPanel key={clip.id} clip={clip} />
    : t === 'straighten' ? <StraightenPanel key={clip.id} clip={clip} />
    : t === 'brush' ? <BrushPanel key={clip.id} clip={clip} />
    : t === 'resize' ? <ResizePanel />
    : t === 'adjust' ? <div className="tool-body"><AdjustTab clip={clip} /></div>
    : t === 'levels' ? <LevelsPanel clip={clip} />
    : t === 'curves' ? <CurvesPanel clip={clip} />
    : t === 'replace' ? <RecolorPanel key={clip.id} clip={clip} />
    : t === 'expand' ? <ExpandPanel key={clip.id} clip={clip} />
    : t === 'upscale' ? <div className="tool-body"><UpscaleBox clip={clip} /></div>
    : t === 'bg' ? <div className="tool-body"><VideoBackground clip={clip} /></div>
    : t === 'mask' ? <div className="tool-body"><VideoMask clip={clip} /></div>
    : t === 'canvas' ? <div className="tool-body"><CanvasBackground /></div>
    : t === 'lienzo' ? <div className="tool-body"><CanvasPanel /></div>
    : t === 'integrate' ? <div className="tool-body"><IntegratePanel clip={clip} /></div>
    : t === 'rotate' ? <div className="tool-body"><RotateTools /></div>
    : null;
}
