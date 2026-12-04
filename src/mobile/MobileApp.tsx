import GalleryPicker, { hasGallery, queuePicked, relinkFromGallery, tagPicked } from './GalleryPicker';
import { openSettings } from '../components/SettingsDialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AudioLines, Camera, Captions, Coffee, ChevronDown, Crop, ChevronLeft, Copy, Diamond, Download, Eraser, Film, Gauge, Layers, Maximize2, Minimize2, Move, Music,
  Pause, Pencil, Play, Redo2, Rewind, Scissors, SlidersHorizontal, Snowflake, Sparkles, Sticker, Trash2, Type, Undo2, Volume2, X,
  CircleDashed, Mic, Minus, Plus, RectangleHorizontal, CaseSensitive, Palette, MessageCircle, Crosshair, Settings, Aperture, WandSparkles, ClipboardPaste, CopyPlus, ScissorsLineDashed,
  Brush, Check, ArrowLeft, Frame, FlipHorizontal2, FlipVertical2, Hand, ImagePlus, Paintbrush, RotateCcw, RotateCw, Smile, SplitSquareHorizontal, UserRound, ZoomIn, Scan, Star, Layout, PaintBucket, TriangleRight, MoveDiagonal, Combine, Disc, Proportions, Spline, AudioWaveform, FileText, Activity, ArrowLeftRight,
  BarChart3, Pipette, PenLine, Ruler, Scaling, SunMedium, Search,
} from 'lucide-react';
import { MAIN_TRACK, projectDuration, useEditor } from '../store/editor';
import Range from '../components/Range';
import { armBack } from '../lib/backButton';
import { useLayout, type LeftTab } from '../store/layout';
import { player } from '../lib/player';
import { importFiles } from '../lib/importFiles';
import { newProject, openProject } from '../lib/project';
import { freezeFrame, reverseClip } from '../lib/clipTools';
import { hasKeyAt, srcTime, transformKeys } from '../lib/keyframes';
import { markFormatChosen, originalSize } from '../lib/autoFormat';
import { clipHasAudio } from '../lib/timeline';
import { canTrack } from '../lib/tracker';
import { showVoiceOver } from '../components/AudioPanel';
import { isMediaClip, type MediaClip } from '../types';
import Preview from '../components/Preview';
import { openAbout } from '../components/AboutDialog';
import { openEraser } from '../components/EraseDialog';
import ProjectBar from '../components/ProjectBar';
import LeftPanel from '../components/LeftPanel';
import { TextSheet, type TextTab } from '../components/TextEditor';
import CanvasBackground from '../components/CanvasBackground';
import { openDraw } from '../components/DrawDialog';
import { startCollage } from '../components/CollageDialog';
import { startBatch } from '../lib/batch';
import MediaInspector, { type MainTab, type VideoTab } from '../components/MediaInspector';
import { FORMATS } from '../components/TopBar';
import MobileTimeline from './MobileTimeline';
import MobileHome from './MobileHome';
import { frameToPhoto, newPhotoProject, usePhotoMode } from '../lib/photoMode';
import { SHORTCUTS, runShortcut, shortcutWantsPhotos, type ShortcutId } from '../lib/homeShortcuts';
import { baseClip, closePhotoTool, flipPhoto, openPhotoTool, turnPhoto, usePhotoUi, type PhotoTool } from '../lib/photoEdit';
import { PhotoToolBody } from '../components/photo/PhotoRail';
import ToolSearch from '../components/ToolSearch';
import DesignEditor from '../components/DesignEditor';
import { lookEntries, type SearchEntry } from '../lib/toolSearch';
import { effectDef } from '../lib/effects';
import { BUILTIN_LUTS, FILTER_GROUPS } from '../lib/gl';
import { openRetouch } from '../components/RetouchDialog';
import { openCutout } from '../components/CutoutDialog';
import { openLiquify } from '../components/LiquifyDialog';
import { EnhancePanel, UpscaleBox, UpscaleCover } from '../components/PhotoTools';
import { IntegrateCover, IntegratePanel } from '../components/photo/Integrate';
import { BeatsPanel, CurvePanel, RecordPanel, ReframePanel, SilencePanel, TranscriptPanel, VoicePanel, clipUnderPlayhead } from '../components/VideoTools';
import { swapWithMain } from '../lib/videoTools';
import { FramesPanel, TexturesPanel } from '../components/photo/Looks';
import CanvasPanel from './CanvasPanel';
import { MobileCropBar } from '../components/photo/Crop';
import './mobile.css';

/**
 * The phone editor (Android app and narrow screens). Same engine as the desktop app, laid out the way
 * mobile editors work: preview on top, a timeline with the playhead in the middle, and a bottom bar
 * whose tools change with what's selected. Each tool opens its panel as a sheet.
 */

type Sheet =
  | { kind: 'left'; tab: LeftTab; title: string }
  | { kind: 'clip'; only: MainTab; sub?: VideoTab; title: string }
  | { kind: 'text'; title: string; tab?: TextTab }
  | { kind: 'format'; title: string; part?: 'size' | 'bg' }
  | { kind: 'frames' | 'upscale' | 'rotate' | 'canvas' | 'integrate' | 'record' | 'reframe' | 'textures'; title: string }
  | { kind: 'ptool'; tool: NonNullable<PhotoTool>; title: string }
  | { kind: 'search'; title: string }
  | { kind: 'design'; title: string }
  | { kind: 'vt'; tool: 'silence' | 'transcript' | 'beats' | 'voice' | 'curve'; title: string };

type Tool = { id: string; label: string; icon: ReactNode; run: () => void; disabled?: boolean; /** a thin line before it: a new group */ sep?: boolean };

const pick = (input: HTMLInputElement | null) => {
  if (!input) return;
  input.value = '';
  input.click();
};

export default function MobileApp({ dialogs }: { dialogs: ReactNode }) {
  const [home, setHome] = useState(true);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [full, setFull] = useState(false);
  // timeline height: just what its rows need (so the preview is as big as possible), or what you dragged it to
  const [mtNatural, setMtNatural] = useState(190);
  const [mtUser, setMtUser] = useState<number | null>(() => {
    try {
      const v = Number(localStorage.getItem('orion.mobileTimelineH'));
      return v > 0 ? v : null;
    } catch {
      return null;
    }
  });
  const maxMt = () => Math.round(window.innerHeight * 0.6);
  const mtH = Math.max(110, Math.min(maxMt(), mtUser ?? Math.min(mtNatural, window.innerHeight * 0.42)));
  const saveMt = (v: number | null) => {
    setMtUser(v);
    try {
      if (v === null) localStorage.removeItem('orion.mobileTimelineH');
      else localStorage.setItem('orion.mobileTimelineH', String(Math.round(v)));
    } catch {
      /* this session only */
    }
  };
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = mtH;
    const move = (ev: PointerEvent) => setMtUser(Math.max(110, Math.min(maxMt(), h0 + (y0 - ev.clientY)))); // up = bigger timeline
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      saveMt(Math.max(110, Math.min(maxMt(), h0 + (y0 - ev.clientY))));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const fileInput = useRef<HTMLInputElement>(null);
  const pickMode = useRef<'new' | 'end' | 'overlay' | 'photo' | `sc:${ShortcutId}`>('end');
  const photo = usePhotoMode();
  const keepOrder = useRef(false);
  const pickedUris = useRef<string[] | null>(null);
  const [gallery, setGallery] = useState<'new' | 'end' | 'overlay' | null>(null);

  const st = useEditor.getState();
  const sel = useEditor((s) => (s.selectedIds.length === 1 ? s.clips.find((c) => c.id === s.selectedIds[0]) : undefined));
  const playing = useEditor((s) => s.playing);
  const canUndo = useEditor((s) => s.past.length > 0);
  // the phone's back button = undo (like ↶); nothing left to undo → close the open panel, then the start screen
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  useEffect(() => {
    if (home) return;
    return armBack(() => {
      const s = useEditor.getState();
      if (s.past.length) {
        s.undo();
        return true;
      }
      if (sheetRef.current) {
        setSheet(null);
        return true;
      }
      if (s.selectedIds.length) {
        s.select([]);
        return true;
      }
      player.pause();
      setHome(true);
      return true;
    });
  }, [home]);
  const canRedo = useEditor((s) => s.future.length > 0);
  const canPaste = useEditor((s) => (s.clipboardKind === 'clips' ? s.clipboard.length > 0 : s.mediaClipboard.length > 0));
  const settings = useEditor((s) => s.settings);
  const hasAudio = useEditor((s) => (sel && isMediaClip(sel) ? clipHasAudio(sel, s.media) : false));
  useEditor((s) => s.clips); // original size depends on the first clip

  /* ---- adding files ---- */
  const onFiles = async (files: File[]) => {
    if (!files.length) return;
    const mode = pickMode.current;
    const ordered = keepOrder.current;
    keepOrder.current = false;
    // from Leo's gallery: remember each file's gallery id, so big videos come back on their own next time
    if (pickedUris.current) tagPicked(files, pickedUris.current);
    pickedUris.current = null;
    if (mode.startsWith('sc:')) {
      // a start-screen shortcut (Montaje, Portada, Subtítulos, Retrato…)
      try {
        const r = await runShortcut(mode.slice(3) as ShortcutId, files, () => setHome(false));
        if (r?.panel) openLeft(r.panel, r.panel === 'captions' ? 'Subtítulos' : '');
      } catch (e) {
        useEditor.getState().setStatus(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (mode === 'photo') {
      try {
        await newPhotoProject(files[0]);
        setHome(false);
      } catch (e) {
        useEditor.getState().setStatus(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (mode === 'new') {
      await newProject();
      setHome(false);
      await importFiles(files, { trackId: MAIN_TRACK, start: 0 }, ordered);
      useEditor.getState().select([]); // land on the general tools, at the start
      player.seek(0);
      return;
    }
    const s = useEditor.getState();
    if (mode === 'end') {
      await importFiles(files, { trackId: MAIN_TRACK, start: projectDuration(s.clips.filter((c) => c.trackId === MAIN_TRACK)) }, ordered);
      useEditor.getState().select([]);
      return;
    }
    // overlay ("superposición"): on top of the video, from the playhead
    const ids = await importFiles(files, undefined, ordered);
    if (ids.length) useEditor.getState().addMediaClips(ids, { overlay: true, start: s.time });
  };
  const add = (mode: 'new' | 'end' | 'overlay' | 'photo' | `sc:${ShortcutId}`) => {
    pickMode.current = mode;
    const sc = mode.startsWith('sc:') ? SHORTCUTS.find((x) => x.id === mode.slice(3)) : undefined;
    // the photo editor only takes photos (the system picker too)
    if (fileInput.current) {
      fileInput.current.accept = sc ? sc.accept : photo || mode === 'photo' ? 'image/*' : 'video/*,image/*,audio/*';
      fileInput.current.multiple = sc ? !!sc.multiple : true;
    }
    if (hasGallery) setGallery(mode === 'photo' || sc ? 'new' : (mode as 'new' | 'end' | 'overlay')); // Android: Leo's own gallery
    else pick(fileInput.current);
  };
  const galleryView = gallery && (
    <GalleryPicker
      title={gallery === 'overlay' ? 'Superposición' : 'Añadir'}
      photosOnly={photo || pickMode.current === 'photo' || (pickMode.current.startsWith('sc:') && shortcutWantsPhotos(pickMode.current.slice(3) as ShortcutId))}
      onCancel={() => setGallery(null)}
      onSystemPicker={() => {
        setGallery(null);
        pick(fileInput.current);
      }}
      onPick={async (uris) => {
        await queuePicked(uris);
        keepOrder.current = true;
        pickedUris.current = uris;
        setGallery(null);
        pick(fileInput.current); // the input receives exactly the picked items (MainActivity), no system picker
      }}
    />
  );

  const openLeft = (tab: LeftTab, title: string) => {
    useLayout.getState().set({ leftTab: tab });
    setSheet({ kind: 'left', tab, title });
  };

  /* ---- tools ---- */
  const media = sel && isMediaClip(sel) ? (sel as MediaClip) : undefined;
  // "Recortar" in the photo editor: the grid on the viewer + MobileCropBar instead of the bottom tools
  const cropping = usePhotoUi((s) => photo && s.tool === 'crop'); // «Perspectiva» has its own docked panel
  const comparing = usePhotoUi((s) => s.compare);
  const cropClip = cropping ? (media && media.type === 'image' ? media : baseClip()) : undefined;
  useEffect(() => {
    if (cropping) setSheet(null);
  }, [cropping]);
  // a tool panel's own ✓ / ✗ (Aplicar / Cancelar) closes its sheet too
  const photoTool = usePhotoUi((s) => s.tool);
  useEffect(() => {
    if (!photoTool) setSheet((sh) => (sh?.kind === 'ptool' ? null : sh));
  }, [photoTool]);
  // leaving the photo editor closes a crop left open
  useEffect(() => () => void closePhotoTool(), []);
  const visual = media && media.type !== 'audio';
  // a sticker drawn by Leo (its text and colours can be changed): «Sticker» first in its tools
  const designed = useEditor((s) => !!media && !!s.media.find((m) => m.id === media.mediaId)?.design);
  const inside = useEditor((s) => !!sel && s.time >= sel.start && s.time < sel.start + sel.duration); // a boolean: re-renders only when it flips
  const clipTool = (only: MainTab, title: string, sub?: VideoTab) => () => setSheet({ kind: 'clip', only, sub, title });

  // general bar: filters / effects go to the video under the playhead (selected, so its tools show after)
  const onClipUnder = (only: MainTab, title: string) => {
    const s = useEditor.getState();
    const under =
      s.clips.find((c) => c.trackId === MAIN_TRACK && s.time >= c.start && s.time < c.start + c.duration) ?? s.clips.find((c) => c.trackId === MAIN_TRACK);
    if (!under) return s.setStatus('Añade primero un vídeo');
    s.select([under.id]);
    setSheet({ kind: 'clip', only, title });
  };

  const rootTools: Tool[] = [
    {
      id: 'edit',
      label: 'Editar',
      icon: <Scissors size={22} />,
      run: () => {
        const s = useEditor.getState();
        const under = s.clips.find((c) => c.trackId === MAIN_TRACK && s.time >= c.start && s.time < c.start + c.duration) ?? s.clips.find((c) => c.trackId === MAIN_TRACK);
        if (under) s.select([under.id]);
      },
    },
    { id: 'audio', label: 'Audio', icon: <Music size={22} />, run: () => openLeft('audio', 'Audio') },
    // a voice from a text, without the text on screen
    { id: 'voiceover', label: 'Voz en off', icon: <Mic size={22} />, run: () => (showVoiceOver(), openLeft('audio', 'Voz en off')) },
    { id: 'record', label: 'Grabar', icon: <Disc size={22} />, run: () => setSheet({ kind: 'record', title: 'Grabar voz' }) },
    { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: () => onClipUnder('filters', 'Filtros') },
    { id: 'effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: () => onClipUnder('effects', 'Efectos') },
    { id: 'text', label: 'Texto', icon: <Type size={22} />, run: () => openLeft('text', 'Texto') },
    { id: 'overlay', label: 'Superposición', icon: <Layers size={22} />, run: () => add('overlay') },
    { id: 'stickers', label: 'Stickers', icon: <Sticker size={22} />, run: () => openLeft('stickers', 'Stickers') },
    { id: 'captions', label: 'Subtítulos', icon: <Captions size={22} />, run: () => openLeft('captions', 'Subtítulos') },
    { id: 'format', label: 'Formato', icon: <RectangleHorizontal size={22} />, run: () => setSheet({ kind: 'format', title: 'Formato' }) },
    { id: 'reframe', label: 'Reencuadre', icon: <Proportions size={22} />, run: () => setSheet({ kind: 'reframe', title: 'Reencuadre' }) },
    {
      id: 'silence-root',
      label: 'Silencios',
      icon: <Scissors size={22} />,
      run: () => {
        const c = clipUnderPlayhead();
        if (!c) return st.setStatus('Añade primero un vídeo');
        st.select([c.id]);
        setSheet({ kind: 'vt', tool: 'silence', title: 'Quitar silencios' });
      },
    },
    { id: 'media', label: 'Multimedia', icon: <Film size={22} />, run: () => openLeft('media', 'Multimedia') },
  ];
  // photo editor: the picture's tools straight away, then what goes on top of it
  const onBase = (only: MainTab, title: string, sub?: VideoTab) => () => {
    const s = useEditor.getState();
    const base = s.clips.find((c) => c.trackId === MAIN_TRACK);
    if (!base) return;
    s.select([base.id]);
    setSheet({ kind: 'clip', only, sub, title });
  };
  const onBaseRun = (f: (id: string) => void) => () => {
    const base = useEditor.getState().clips.find((c) => c.trackId === MAIN_TRACK);
    if (base) f(base.id);
  };
  // photo editor (like phone photo editors): one row, the picture's looks first, then layers, AI tools and geometry
  // a photo tool's own panel (the same as on computers), docked under the picture
  const ptool = (tool: NonNullable<PhotoTool>, title: string) =>
    onBaseRun((id) => {
      useEditor.getState().select([id]);
      openPhotoTool(tool);
      setSheet({ kind: 'ptool', tool, title });
    });
  // same order and logic as the computer's rail: shape → light / colour → looks → face → erase → cut out → frame → add
  const photoTools: Tool[] = [
    { id: 'canvas', label: 'Lienzo', icon: <Layout size={22} />, run: () => setSheet({ kind: 'canvas', title: 'Lienzo' }) },
    { id: 'crop', label: 'Recortar', icon: <Crop size={22} />, run: onBaseRun((id) => (useEditor.getState().select([id]), openPhotoTool('crop'))) },
    { id: 'rotate', label: 'Girar', icon: <RotateCw size={22} />, run: () => setSheet({ kind: 'rotate', title: 'Girar' }) },
    { id: 'straighten', label: 'Perspectiva', icon: <Ruler size={22} />, run: ptool('straighten', 'Enderezar y perspectiva') },
    { id: 'resize', label: 'Tamaño', icon: <Scaling size={22} />, run: ptool('resize', 'Cambiar tamaño') },
    { id: 'adjust', label: 'Ajustar', icon: <SlidersHorizontal size={22} />, run: onBase('adjust', 'Ajustar'), sep: true },
    { id: 'levels', label: 'Niveles', icon: <BarChart3 size={22} />, run: ptool('levels', 'Niveles') },
    { id: 'curves', label: 'Curvas', icon: <Spline size={22} />, run: ptool('curves', 'Curvas') },
    { id: 'replace', label: 'Cambiar color', icon: <Pipette size={22} />, run: ptool('replace', 'Sustituir color') },
    { id: 'brush', label: 'Pincel de ajustes', icon: <Brush size={22} />, run: ptool('brush', 'Pincel de ajustes') },
    { id: 'upscale', label: 'Mejorar', icon: <ZoomIn size={22} />, run: onBaseRun((id) => (useEditor.getState().select([id]), setSheet({ kind: 'upscale', title: 'Mejorar' }))) },
    { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: onBase('filters', 'Filtros'), sep: true },
    { id: 'effects', label: 'Efectos', icon: <Star size={22} />, run: onBase('effects', 'Efectos') },
    { id: 'aifx', label: 'Efectos IA', icon: <Sparkles size={22} />, run: onBase('aifx', 'Efectos IA') },
    { id: 'textures', label: 'Texturas', icon: <SunMedium size={22} />, run: () => setSheet({ kind: 'textures', title: 'Texturas' }) },
    { id: 'portrait', label: 'Retrato', icon: <UserRound size={22} />, run: onBaseRun((id) => openRetouch(id, 'skin')), sep: true },
    { id: 'makeup', label: 'Maquillaje', icon: <Paintbrush size={22} />, run: onBaseRun((id) => openRetouch(id, 'makeup')) },
    { id: 'liquify', label: 'Remodelar', icon: <Hand size={22} />, run: onBaseRun((id) => openLiquify(id)) },
    { id: 'erase', label: 'Borrar', icon: <Eraser size={22} />, run: onBaseRun((id) => openEraser(id)), sep: true },
    { id: 'bg', label: 'Quitar fondo', icon: <Scan size={22} />, run: onBaseRun((id) => openCutout(id)) },
    { id: 'frames', label: 'Marco', icon: <Frame size={22} />, run: () => setSheet({ kind: 'frames', title: 'Marco' }), sep: true },
    { id: 'mask', label: 'Máscara', icon: <CircleDashed size={22} />, run: onBase('video', 'Máscara', 'mask') },
    { id: 'bgfill', label: 'Fondo', icon: <PaintBucket size={22} />, run: () => setSheet({ kind: 'format', title: 'Fondo', part: 'bg' }) },
    { id: 'text', label: 'Texto', icon: <Type size={22} />, run: () => openLeft('text', 'Texto'), sep: true },
    { id: 'stickers', label: 'Stickers', icon: <Smile size={22} />, run: () => openLeft('stickers', 'Stickers') },
    { id: 'draw', label: 'Pincel', icon: <PenLine size={22} />, run: () => openDraw() },
    { id: 'overlay', label: 'Añadir foto', icon: <ImagePlus size={22} />, run: () => add('overlay') },
  ];
  // 🔍 first in the row: every tool above, plus effects and filters (same search as computers)
  const PHOTO_SECTIONS = ['Editar', 'Ajustar', 'Filtros y efectos', 'Retoque', 'Borrar y recorte', 'Marco', 'Añadir'];
  const searchEntries = (): SearchEntry[] => {
    let sec = 0;
    const tools = photoTools.filter((tl) => tl.id !== 'search').map((tl, i) => {
      if (tl.sep && i > 0) sec++;
      return { id: tl.id, label: tl.label, group: PHOTO_SECTIONS[sec] ?? '', kind: 'tool' as const, run: () => (setSheet(null), tl.run()) };
    });
    const base = () => useEditor.getState().clips.find((c) => c.trackId === MAIN_TRACK);
    return [
      ...tools,
      ...lookEntries(true, {
        effect: (fx) => {
          const b = base();
          if (!b) return;
          useEditor.getState().select([b.id]);
          useEditor.getState().updateClip(b.id, { effect: { id: fx, intensity: effectDef(fx)!.intensity, speed: 1 } });
          setSheet({ kind: 'clip', only: 'effects', title: 'Efectos' });
        },
        filter: (lut) => {
          const b = base();
          if (!b) return;
          useEditor.getState().select([b.id]);
          useEditor.getState().updateClip(b.id, { lut: { id: lut, name: BUILTIN_LUTS.find((l) => l[0] === lut)?.[1] ?? lut, intensity: 100 } });
          setSheet({ kind: 'clip', only: 'filters', title: 'Filtros' });
        },
      }, { luts: BUILTIN_LUTS, groups: FILTER_GROUPS }),
    ];
  };
  photoTools.unshift({ id: 'search', label: 'Buscar', icon: <Search size={22} />, run: () => setSheet({ kind: 'search', title: 'Buscar' }) });
  // copy / cut a clip, then paste it at the playhead (also from the general bar, after deselecting)
  const pasteTool: Tool = { id: 'paste', label: 'Pegar', icon: <ClipboardPaste size={22} />, run: () => useEditor.getState().paste() };
  if (canPaste) rootTools.unshift(pasteTool);

  const common: Tool[] = [
    { id: 'split', label: 'Dividir', icon: <Scissors size={22} />, run: () => st.splitAtPlayhead(), disabled: !inside },
    { id: 'dup', label: 'Duplicar', icon: <CopyPlus size={22} />, run: () => st.duplicateSelected() },
    { id: 'del', label: 'Eliminar', icon: <Trash2 size={22} />, run: () => st.deleteSelected() },
    { id: 'copy', label: 'Copiar', icon: <Copy size={22} />, run: () => (st.copySelected(), st.setStatus('Copiado: mueve el cursor y pulsa Pegar')) },
    {
      id: 'cut',
      label: 'Cortar',
      icon: <ScissorsLineDashed size={22} />,
      run: () => {
        st.copySelected();
        st.deleteSelected();
        st.setStatus('Cortado: mueve el cursor y pulsa Pegar');
      },
    },
  ];
  const editTools = [common[3], common[4], ...(canPaste ? [pasteTool] : []), common[1], common[2]];
  const clipTools0: Tool[] = !sel
    ? []
    : sel.type === 'text' && sel.style.shape
      ? [
          { id: 'edit-shape', label: 'Forma', icon: <Pencil size={22} />, run: () => setSheet({ kind: 'text', title: 'Forma' }) },
          { id: 'shape-anim', label: 'Animación', icon: <Sparkles size={22} />, run: () => setSheet({ kind: 'text', title: 'Animaciones', tab: 'anim' }) },
          { id: 'shape-track', label: 'Seguimiento', icon: <Crosshair size={22} />, run: () => setSheet({ kind: 'text', title: 'Seguimiento', tab: 'track' }) },
          common[0],
          ...editTools,
        ]
    : sel.type === 'text'
      ? [
          { id: 'edit-text', label: 'Editar', icon: <Pencil size={22} />, run: () => setSheet({ kind: 'text', title: 'Texto' }) },
          { id: 'text-fonts', label: 'Fuentes', icon: <CaseSensitive size={22} />, run: () => setSheet({ kind: 'text', title: 'Fuentes', tab: 'fonts' }) },
          { id: 'text-style', label: 'Estilos', icon: <Palette size={22} />, run: () => setSheet({ kind: 'text', title: 'Estilos', tab: 'style' }) },
          { id: 'text-effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: () => setSheet({ kind: 'text', title: 'Efectos', tab: 'effects' }) },
          { id: 'text-anim', label: 'Animación', icon: <Sparkles size={22} />, run: () => setSheet({ kind: 'text', title: 'Animaciones', tab: 'anim' }) },
          { id: 'text-bubbles', label: 'Burbujas', icon: <MessageCircle size={22} />, run: () => setSheet({ kind: 'text', title: 'Burbujas', tab: 'bubbles' }) },
          { id: 'text-track', label: 'Seguimiento', icon: <Crosshair size={22} />, run: () => setSheet({ kind: 'text', title: 'Seguimiento', tab: 'track' }) },
          { id: 'text-tts', label: 'Texto a voz', icon: <AudioLines size={22} />, run: () => setSheet({ kind: 'text', title: 'Texto a voz', tab: 'tts' }) },
          common[0],
          ...editTools,
        ]
      : [
          common[0],
          ...(designed ? [{ id: 'design', label: 'Sticker', icon: <Sticker size={22} />, run: () => setSheet({ kind: 'design', title: 'Sticker' }) }] : []),
          ...(visual ? [{ id: 'basic', label: 'Transformar', icon: <Move size={22} />, run: clipTool('video', 'Transformar', 'basic') }] : []),
          ...(media?.type !== 'image' ? [{ id: 'speed', label: 'Velocidad', icon: <Gauge size={22} />, run: clipTool('speed', 'Velocidad') }] : []),
          ...(media?.type === 'video' || media?.speedCurve ? [{ id: 'curve', label: 'Curva', icon: <Spline size={22} />, run: () => setSheet({ kind: 'vt', tool: 'curve', title: 'Curva de velocidad' }) }] : []),
          ...(hasAudio || media?.type === 'audio' ? [{ id: 'vol', label: 'Volumen', icon: <Volume2 size={22} />, run: clipTool('audio', 'Audio') }] : []),
          ...(hasAudio || media?.type === 'audio'
            ? [
                { id: 'voice', label: 'Voz', icon: <AudioWaveform size={22} />, run: () => setSheet({ kind: 'vt', tool: 'voice', title: 'Efectos de voz' }) },
                { id: 'silence', label: 'Silencios', icon: <Scissors size={22} />, run: () => setSheet({ kind: 'vt', tool: 'silence', title: 'Quitar silencios' }) },
                { id: 'transcript', label: 'Transcripción', icon: <FileText size={22} />, run: () => setSheet({ kind: 'vt', tool: 'transcript', title: 'Editar por transcripción' }) },
                { id: 'beats', label: 'Ritmo', icon: <Activity size={22} />, run: () => setSheet({ kind: 'vt', tool: 'beats', title: 'Ritmo' }) },
              ]
            : []),
          ...(visual && sel.trackId !== MAIN_TRACK ? [{ id: 'swap', label: 'Intercambiar', icon: <ArrowLeftRight size={22} />, run: () => swapWithMain(sel.id) }] : []),
          ...(visual
            ? [
                { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: clipTool('filters', 'Filtros') },
                { id: 'effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: clipTool('effects', 'Efectos') },
                { id: 'aifx', label: 'Efectos IA', icon: <Sparkles size={22} />, run: clipTool('aifx', 'Efectos IA') },
                { id: 'anim', label: 'Animación', icon: <Sparkles size={22} />, run: clipTool('anim', 'Animación') },
                { id: 'adjust', label: 'Ajustar', icon: <SlidersHorizontal size={22} />, run: clipTool('adjust', 'Ajustar') },
                // a photo layer: the photo cut-out tool; "Borrador" rubs parts away with the photo under it in view
                ...(photo && media?.type === 'image'
                  ? [
                      { id: 'bg', label: 'Quitar fondo', icon: <Scan size={22} />, run: () => openCutout(sel.id) },
                      { id: 'rub', label: 'Borrador', icon: <Eraser size={22} />, run: () => openCutout(sel.id, 'eraser') },
                      { id: 'integrate', label: 'Integrar', icon: <Combine size={22} />, run: () => setSheet({ kind: 'integrate', title: 'Integrar' }) },
                    ]
                  : [{ id: 'bg', label: 'Quitar fondo', icon: <Eraser size={22} />, run: clipTool('video', 'Quitar fondo', 'bg') }]),
                { id: 'mask', label: 'Máscara', icon: <CircleDashed size={22} />, run: clipTool('video', 'Máscara', 'mask') },
                { id: 'erase', label: 'Borrar objetos', icon: <Eraser size={22} />, run: () => openEraser(sel.id) },
                ...(media?.type === 'image' ? [{ id: 'retouch', label: 'Retoque', icon: <Sparkles size={22} />, run: clipTool('retouch', 'Retoque') }] : []),
                ...(canTrack(sel) ? [{ id: 'track', label: 'Seguimiento', icon: <Crosshair size={22} />, run: clipTool('track', 'Seguimiento') }] : []),
              ]
            : []),
          ...(media?.type === 'video'
            ? [
                { id: 'freeze', label: 'Congelar', icon: <Snowflake size={22} />, run: () => void freezeFrame(), disabled: !inside },
                { id: 'reverse', label: 'Revertir', icon: <Rewind size={22} />, run: () => void reverseClip(sel.id) },
              ]
            : []),
          ...(hasAudio && media?.type !== 'audio' ? [{ id: 'extract', label: 'Extraer audio', icon: <AudioLines size={22} />, run: () => st.extractAudio([sel.id]) }] : []),
          ...editTools,
        ];
  // "Eliminar" two places after "Dividir" (easy to reach), not at the end of the bar
  const NOT_IN_PHOTOS = new Set(['swap', 'curve', 'voice', 'silence', 'transcript', 'beats', 'split', 'speed', 'anim', 'track', 'text-anim', 'text-track', 'text-tts', 'freeze', 'reverse', 'extract', 'vol', 'cut', 'copy', 'paste']);
  const isBase = sel?.trackId === MAIN_TRACK;
  const clipTools = (() => {
    const list = photo ? clipTools0.filter((t) => !NOT_IN_PHOTOS.has(t.id) && !(isBase && (t.id === 'del' || t.id === 'dup'))) : clipTools0;
    const del = list.find((t) => t.id === 'del');
    const rest = list.filter((t) => t !== del);
    const at = rest.findIndex((t) => t.id === 'split');
    if (del && at >= 0) rest.splice(Math.min(rest.length, at + 2), 0, del);
    // photo editor: a layer's "Eliminar" first, where you see it at once
    else if (del && photo) rest.unshift(del);
    else if (del) rest.push(del);
    return rest;
  })();

  // a text just added from the "Texto" sheet: straight to its editor (type it, then style it)
  useEffect(() => {
    if (sel?.type === 'text' && sheet?.kind === 'left' && sheet.tab === 'text') setSheet({ kind: 'text', title: 'Texto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel?.id]);

  /* ---- keyframe button (position / size / rotation of the selected clip at the playhead) ---- */
  // media clips and texts: position, size and rotation
  const keyed = sel && (isMediaClip(sel) || sel.type === 'text') ? sel : undefined;
  const keyOn = useEditor((s) => !!keyed && inside && transformKeys(keyed).every((p) => hasKeyAt(keyed, p, srcTime(keyed, s.time))));

  /* ---- format ---- */
  const orig = originalSize();
  const isOrig = !!orig && orig.width === settings.width && orig.height === settings.height;
  const formatLabel = isOrig ? 'Original' : (FORMATS.find((f) => f.w === settings.width && f.h === settings.height)?.label.split(' · ')[0] ?? `${settings.width}×${settings.height}`);

  if (home)
    return (
      <div className="m-app home">
        <MobileHome
          onNew={() => add('new')}
          onNewPhoto={() => add('photo')}
          onCollage={() => startCollage(() => setHome(false))}
          onBatch={() => startBatch(() => setHome(false))}
          onShortcut={(id) => add(`sc:${id}`)}
          onOpen={async (id) => {
            await openProject(id);
            setHome(false);
            // big videos (not copied inside the project) come back from the gallery, still within this tap
            const n = await relinkFromGallery();
            if (n) useEditor.getState().setStatus(n === 1 ? 'Vídeo recuperado' : `${n} vídeos recuperados`);
          }}
        />
        <input ref={fileInput} type="file" multiple accept="video/*,image/*,audio/*" hidden onChange={(e) => void onFiles(Array.from(e.target.files ?? []))} />
        {galleryView}
        {dialogs}
      </div>
    );
  // panels sit under the picture / video (it stays visible while you edit); big catalogs still slide up
  const dock = !!sheet && sheet.kind !== 'left' && sheet.kind !== 'text' && sheet.kind !== 'search';
  const toPhoto = () => void frameToPhoto().catch((e) => useEditor.getState().setStatus(e instanceof Error ? e.message : String(e)));

  return (
    <div className={`m-app ${full ? 'full' : ''} ${photo ? 'photo' : ''}`} style={{ ['--mt-h' as string]: `${mtH}px` }}>
      <header className="m-top">
        <button className="icon-btn" title="Volver a tus proyectos" onClick={() => (player.pause(), setHome(true), setSheet(null))}>
          {photo ? <ArrowLeft size={22} /> : <X size={22} />}
        </button>
        <span className="spacer" />
        <button className="icon-btn settings-btn" title="Configuración" onClick={() => openSettings()}>
          <Settings size={20} />
        </button>
        <button className="icon-btn m-coffee" title="Invítame a un café" onClick={() => openAbout()}>
          <Coffee size={20} />
        </button>
        <button className="m-chip" hidden={photo} onClick={() => setSheet({ kind: 'format', title: 'Formato' })}>
          {formatLabel} <ChevronDown size={14} />
        </button>
        <button className="btn primary m-export" onClick={() => st.requestExport({})} disabled={!useEditor.getState().clips.length}>
          <Download size={16} /> Exportar
        </button>
      </header>
      <ProjectBar />
      <div className="m-preview">
        <Preview bare />
        {photo && <UpscaleCover clipId={baseClip()?.id} />}
        {photo && <IntegrateCover />}
        {photo && !cropClip && (
          // photo editor: undo / redo, compare and full screen float on the picture (no controls row, no layers bar)
          <div className="m-photo-float">
            <div className="m-undo-pill">
              <button className="icon-btn" title="Deshacer" disabled={!canUndo} onClick={() => st.undo()}>
                <Undo2 size={20} />
              </button>
              <button className="icon-btn" title="Rehacer" disabled={!canRedo} onClick={() => st.redo()}>
                <Redo2 size={20} />
              </button>
            </div>
            <span className="spacer" />
            <div className="m-float-col">
              <button
                className={`icon-btn m-float-btn ${comparing ? 'on' : ''}`}
                title="Mantén pulsado para ver la foto original"
                data-testid="m-compare"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  usePhotoUi.setState({ compare: true });
                }}
                onPointerUp={() => usePhotoUi.setState({ compare: false })}
                onPointerCancel={() => usePhotoUi.setState({ compare: false })}
                onContextMenu={(e) => e.preventDefault()}
              >
                <SplitSquareHorizontal size={18} />
              </button>
              <button className="icon-btn m-float-btn" title={full ? 'Salir de pantalla completa' : 'Pantalla completa'} onClick={() => setFull(!full)}>
                {full ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="m-controls" hidden={photo}>
        <div className="m-resize" title="Arrastra para cambiar el tamaño de la vista previa (doble toque: automático)" onPointerDown={startResize} onDoubleClick={() => saveMt(null)}>
          <span />
        </div>
        <button className="icon-btn" title={full ? 'Salir de pantalla completa' : 'Pantalla completa'} onClick={() => setFull(!full)}>
          {full ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
        </button>
        {!photo && (
          <button className="icon-btn" title="Editar este fotograma como foto" data-testid="frame-to-photo" disabled={!useEditor.getState().clips.length} onClick={toPhoto}>
            <Camera size={20} />
          </button>
        )}
        <span className="spacer" />
        {!photo && (
          <button className="m-play" title="Reproducir / pausa" onClick={() => player.toggle()}>
            {playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
          </button>
        )}
        <span className="spacer" />
        {/* like other editors: ◆+ adds a keyframe at the playhead, ◆− (on one) removes it */}
        <button
          hidden={photo}
          className={`icon-btn m-key ${keyOn ? 'active' : ''}`}
          data-key-state={keyOn ? 'remove' : 'add'}
          title={keyOn ? 'Quitar fotograma clave' : 'Añadir fotograma clave (posición, tamaño y giro)'}
          disabled={!keyed || !inside}
          onClick={() => keyed && st.toggleKeys(keyed.id, transformKeys(keyed))}
        >
          {keyOn ? <Minus size={12} strokeWidth={3} /> : <Plus size={12} strokeWidth={3} />}
          <Diamond size={18} fill={keyOn ? 'currentColor' : 'none'} />
        </button>
        <button className="icon-btn" title="Deshacer" disabled={!canUndo} onClick={() => st.undo()}>
          <Undo2 size={20} />
        </button>
        <button className="icon-btn" title="Rehacer" disabled={!canRedo} onClick={() => st.redo()}>
          <Redo2 size={20} />
        </button>
      </div>
      {cropClip ? (
        <MobileCropBar key={cropClip.id} clip={cropClip} />
      ) : photo ? null : (
        <MobileTimeline onNatural={setMtNatural} onAdd={() => add('end')} onAddAudio={() => openLeft('audio', 'Audio')} onAddText={() => openLeft('text', 'Texto')} />
      )}
      <nav className="m-tools" hidden={!!cropClip || dock}>
        {/* photo editor: the picture itself keeps the main row (its tools are all there); layers on top get their own */}
        {sel && !(photo && isBase) ? (
          <>
            <button className="m-back" title="Volver" onClick={() => (st.select([]), setSheet(null))}>
              <ChevronLeft size={24} />
            </button>
            {clipTools.map((t) => (
              <button key={t.id} className="m-tool" data-tool={t.id} disabled={t.disabled} onClick={t.run}>
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </>
        ) : (
          (photo ? photoTools : rootTools).map((t) => (
            <button key={t.id} className={`m-tool ${t.sep ? 'sep' : ''}`} data-tool={t.id} onClick={t.run}>
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))
        )}
      </nav>

      {sheet && (
        // photo editor: panels sit under the picture (it stays visible while you choose); big catalogs still slide up
        <div className={`m-sheet ${dock ? 'dock' : ''}`} data-sheet={sheet.kind === 'clip' ? sheet.only : sheet.kind}>
          <div className="m-sheet-head">
            <b>{sheet.title}</b>
            <span className="spacer" />
            <button className="icon-btn" title={dock ? 'Hecho' : 'Cerrar'} onClick={() => (sheet.kind === 'ptool' && closePhotoTool(), setSheet(null))}>
              {dock ? <Check size={22} /> : <ChevronDown size={22} />}
            </button>
          </div>
          <div className="m-sheet-body">
            {sheet.kind === 'left' && <LeftPanel sheet />}
            {sheet.kind === 'clip' && (media ? <MediaInspector key={`${media.id}-${sheet.only}-${sheet.sub}`} clip={media} only={sheet.only} videoSub={sheet.sub} /> : <p className="hint">Selecciona un clip.</p>)}
            {sheet.kind === 'text' && (sel?.type === 'text' ? <TextSheet key={`${sel.id}-${sheet.tab}`} clip={sel} initialTab={sheet.tab} /> : <p className="hint">Selecciona un texto.</p>)}
            {sheet.kind === 'frames' && <FramesPanel />}
            {sheet.kind === 'textures' && <TexturesPanel />}
            {sheet.kind === 'design' && (media ? <DesignEditor clip={media} /> : <p className="hint">Selecciona un sticker.</p>)}
            {sheet.kind === 'search' && <ToolSearch entries={searchEntries()} />}
            {sheet.kind === 'ptool' && (media ? <PhotoToolBody tool={sheet.tool} clip={media} /> : <p className="hint">Selecciona una foto.</p>)}
            {sheet.kind === 'upscale' && (media ? <><EnhancePanel clip={media} /><MoreQuality clip={media} /></> : <p className="hint">Selecciona una foto.</p>)}
            {sheet.kind === 'rotate' && <RotateTools />}
            {sheet.kind === 'integrate' && (media ? <IntegratePanel clip={media} /> : <p className="hint">Selecciona una foto.</p>)}
            {sheet.kind === 'record' && <RecordPanel />}
            {sheet.kind === 'reframe' && <ReframePanel />}
            {sheet.kind === 'vt' &&
              (media ? (
                sheet.tool === 'silence' ? <SilencePanel key={media.id} clip={media} />
                : sheet.tool === 'transcript' ? <TranscriptPanel key={media.id} clip={media} />
                : sheet.tool === 'beats' ? <BeatsPanel clip={media} />
                : sheet.tool === 'voice' ? <VoicePanel clip={media} />
                : <CurvePanel clip={media} />
              ) : (
                <p className="hint">Selecciona un clip.</p>
              ))}
            {sheet.kind === 'canvas' && <CanvasPanel />}
            {sheet.kind === 'format' && sheet.part !== 'bg' && (
              <div className="m-formats">
                {orig && (
                  <button className={isOrig ? 'active' : ''} onClick={() => (markFormatChosen(), st.setSettings({ width: orig.width, height: orig.height }))}>
                    <b>Original</b>
                    <span className="hint">
                      {orig.width}×{orig.height}
                    </span>
                  </button>
                )}
                {FORMATS.map((f) => (
                  <button key={f.label} className={!isOrig && f.w === settings.width && f.h === settings.height ? 'active' : ''} onClick={() => (markFormatChosen(), st.setSettings({ width: f.w, height: f.h }))}>
                    <b>{f.label.split(' · ')[0]}</b>
                    <span className="hint">{f.label.split(' · ').slice(1).join(' · ')}</span>
                  </button>
                ))}
              </div>
            )}
            {sheet.kind === 'format' && sheet.part !== 'size' && (
              <div className="m-canvas-bg">
                {sheet.part !== 'bg' && <b>Fondo</b>}
                <CanvasBackground />
              </div>
            )}
          </div>
        </div>
      )}
      {/* tools that add files keep this hidden picker */}
      <input ref={fileInput} type="file" multiple accept="video/*,image/*,audio/*" hidden onChange={(e) => void onFiles(Array.from(e.target.files ?? []))} />
        {galleryView}
      {dialogs}
    </div>
  );
}

/**
 * "Girar" in the photo editor (like phone photo editors): Voltear and Girar act at once (each one undo step); Ángulo
 * and Ampliar show a slider over the four buttons. The angle zooms in just enough that no corner shows the background.
 */
const cover = (deg: number, W: number, H: number) => {
  const a = (Math.abs(deg) * Math.PI) / 180;
  return Math.cos(a) + Math.sin(a) * Math.max(W / H, H / W);
};
export function RotateTools() {
  const [mode, setMode] = useState<'angle' | 'zoom' | null>(null);
  const base = useEditor((s) => s.clips.find((c) => c.trackId === MAIN_TRACK && c.type === 'image') as MediaClip | undefined);
  const settings = useEditor((s) => s.settings);
  const run = (f: (id: string) => Promise<void>) => () => {
    if (base) void f(base.id);
  };
  const t = base?.transform;
  const rot = t?.rotation ?? 0;
  const k = cover(rot, settings.width, settings.height);
  const zoom = t ? Math.max(0, Math.round(((t.scale / k - 1) / 2) * 100)) : 0; // 0…100 = ×1…×3
  const set = (angle: number, z: number) => {
    if (!base) return;
    useEditor.getState().updateClip(base.id, { transform: { ...base.transform, rotation: angle, scale: (1 + (z / 100) * 2) * cover(angle, settings.width, settings.height) } }, false);
  };
  const value = mode === 'angle' ? Math.round(rot) : zoom;
  return (
    <div className="m-rotate-wrap">
      <div className="m-rotate-slider" hidden={!mode}>
        <b translate="no">{value}</b>
        <Range
          min={mode === 'angle' ? -45 : 0}
          max={mode === 'angle' ? 45 : 100}
          value={value}
          onPointerDown={() => useEditor.getState().checkpoint()}
          onChange={(e) => {
            let v = Number(e.target.value);
            if (mode === 'angle') {
              if (Math.abs(v) <= 1) v = 0; // sticks to straight
              set(v, zoom);
            } else set(rot, v);
          }}
        />
      </div>
      <div className="m-rotate">
        <button onClick={run((id) => flipPhoto(id, 'x'))}>
          {/* this lucide glyph shows the left / right mirror */}
          <FlipVertical2 size={24} />
          <span>Voltear</span>
        </button>
        <button onClick={run((id) => turnPhoto(id, -1))}>
          <RotateCcw size={24} />
          <span>Girar</span>
        </button>
        <button className={mode === 'angle' ? 'active' : ''} onClick={() => setMode(mode === 'angle' ? null : 'angle')}>
          <TriangleRight size={24} />
          <span>Ángulo</span>
        </button>
        <button className={mode === 'zoom' ? 'active' : ''} onClick={() => setMode(mode === 'zoom' ? null : 'zoom')}>
          <MoveDiagonal size={24} />
          <span>Ampliar</span>
        </button>
      </div>
    </div>
  );
}

/** Phones: the slow AI upscaler stays available, folded away under the quick «Mejorar» (minutes on a phone). */
function MoreQuality({ clip }: { clip: MediaClip }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <div className="m-more-quality">
      <p className="hint">Más calidad con IA: agranda la foto ×2 o ×4 recuperando detalle. En un móvil puede tardar varios minutos.</p>
      <UpscaleBox clip={clip} />
    </div>
  ) : (
    <button className="btn small ghost m-more-quality-btn" onClick={() => setOpen(true)}>
      Más calidad con IA (lento)
    </button>
  );
}
