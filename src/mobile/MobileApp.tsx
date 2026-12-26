import { installPanelFit } from './panelFit';
import { setOpenCover, upgradeOpenCover } from '../lib/openCover';
import { buzz } from '../components/Preview';
import SpeedSheet, { type SpeedTabId } from './SpeedSheet';
import JobsPill from '../components/JobsPill';
import { LayerHead, Tile, TileRow, ToolSlider, useGripNeeded } from './Tiles';
import { ExportChip, ExportSettings, PhotoExportChip, PhotoExportSettings, startPhoneExport, startPhonePhotoExport } from './MobileExport';
import GalleryPicker, { coverFromGallery, hasGallery, queuePicked, relinkFromGallery, tagPicked } from './GalleryPicker';
import GiftBow from '../components/GiftBow';
import { openSettings } from '../components/SettingsDialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AudioLines, Camera, Captions, Coffee, ChevronDown, Crop, ChevronLeft, Copy, Diamond, Download, Eraser, Film, Gauge, Layers, Maximize2, Minimize2, Move, Music,
  Pause, Pencil, Play, Redo2, Rewind, Scissors, SlidersHorizontal, Snowflake, Sparkles, Sticker, Trash2, Type, Undo2, Volume2, X,
  CircleDashed, Mic, Minus, Plus, RectangleHorizontal, CaseSensitive, Palette, MessageCircle, Crosshair, Settings, Aperture, WandSparkles, ClipboardPaste, CopyPlus, ScissorsLineDashed,
  Brush, Check, ArrowLeft, Frame, FlipVertical2, Hand, ImagePlus, Paintbrush, RotateCcw, RotateCw, Smile, SplitSquareHorizontal, UserRound, ZoomIn, Scan, Star, Layout, PaintBucket, TriangleRight, MoveDiagonal, Combine, Proportions, Spline, AudioWaveform, FileText, Activity, ArrowLeftRight,
  BarChart3, Pipette, PenLine, Ruler, SunMedium, Search, ArrowLeftToLine, ArrowRightToLine, Unlink,
  Link2,
  Focus,
  Expand,
  Lightbulb,
  Languages,
} from 'lucide-react';
import { MAIN_TRACK, projectDuration, useEditor } from '../store/editor';
import Range from '../components/Range';
import { armBack, useOpenToolSteps } from '../lib/backButton';
import { useLayout, type LeftTab } from '../store/layout';
import { player } from '../lib/player';
import { followPointer, tapTarget } from '../lib/pointer';
import { importFiles } from '../lib/importFiles';
import { newProject, openProject } from '../lib/project';
import { freezeFrame, reverseClip } from '../lib/clipTools';
import { hasKeyAt, srcTime, transformKeys } from '../lib/keyframes';
import { markFormatChosen, originalSize } from '../lib/autoFormat';
import { clipHasAudio } from '../lib/timeline';
import { canTrack } from '../lib/tracker';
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
import MobileTimeline, { useLinkSheet } from './MobileTimeline';
import MobileHome from './MobileHome';
import { frameToPhoto, newPhotoProject, usePhotoMode } from '../lib/photoMode';
import { SHORTCUTS, runShortcut, shortcutWantsPhotos, type ShortcutId } from '../lib/homeShortcuts';
import { baseClip, closePhotoTool, flipPhoto, openPhotoTool, turnPhoto, usePhotoUi, type PhotoTool } from '../lib/photoEdit';
import { PhotoToolBody } from '../components/photo/PhotoRail';
import { UndoPill } from '../components/UndoPill';
import ToolSearch from '../components/ToolSearch';
import DesignEditor from '../components/DesignEditor';
import AvatarPanel, { avatarDone } from '../components/AvatarPanel';
import { captionsDone } from '../components/CaptionsPanel';
import TranslateVideo, { translateDone } from '../components/TranslateVideo';
import { lookEntries, type SearchEntry } from '../lib/toolSearch';
import { effectDef } from '../lib/effects';
import { BUILTIN_LUTS, FILTER_GROUPS, colorPass } from '../lib/gl';
import { openRetouch } from '../components/RetouchLazy';
import { openCutout } from '../components/CutoutDialog';
import { openLiquify } from '../components/LiquifyDialog';
import { EnhancePanel, UpscaleBox, UpscaleCover } from '../components/PhotoTools';
import { IntegrateCover, IntegratePanel } from '../components/photo/Integrate';
import RelightPanel from '../components/RelightPanel';
import { BeatsPanel, CameraFollowPanel, CurvePanel, RecordPanel, VoiceEnhancePanel, ReframePanel, SilenceQuickPanel, TranscriptPanel, VoicePanel } from '../components/VideoTools';
import { REFRAME_FORMATS, swapWithMain } from '../lib/videoTools';
import MotionPanel from '../components/MotionPanel';
import { FramesPanel, TexturesPanel } from '../components/photo/Looks';
import CanvasPanel from './CanvasPanel';
import { MobileCropBar } from '../components/photo/Crop';
import './mobile.css';
import CoverPicker from './CoverPicker';
import CompoundPicker, { openCompoundPicker, useCompoundPicker } from './CompoundPicker';
import { useCoverPicker } from '../lib/cover';
import { finishCover } from '../lib/cover';
import { t as tr } from '../i18n';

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
  | { kind: 'export'; title: string }
  | { kind: 'frames' | 'upscale' | 'rotate' | 'canvas' | 'integrate' | 'record' | 'reframe' | 'textures'; title: string }
  | { kind: 'ptool'; tool: NonNullable<PhotoTool>; title: string }
  | { kind: 'search'; title: string }
  | { kind: 'design'; title: string }
  | { kind: 'avatar'; title: string }
  | { kind: 'translate'; title: string }
  | { kind: 'vt'; tool: 'silence' | 'transcript' | 'beats' | 'voice' | 'enhance' | 'curve' | 'motion' | 'follow' | 'light'; title: string }
  | { kind: 'speed'; tab: SpeedTabId; title: string };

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
  // timeline height: just what its rows need (main track + «Añadir audio» / «Añadir texto» + a small gap), so the
  // preview is as big as possible. Not resizable by hand (maintainer's call, Dec 2026); panels resize themselves.
  const [mtNatural, setMtNatural] = useState(190);
  useEffect(() => {
    try {
      localStorage.removeItem('orion.mobileTimelineH'); // the old dragged height must not come back
    } catch {
      /* private mode */
    }
  }, []);
  const mtH = Math.max(110, Math.min(mtNatural, window.innerHeight * 0.42));
  // every panel (sheet) opens at the shared --sheet-h (about 40 % of the screen, Rafa 9 dic 2026) so the video stays
  // visible the same way; its grip still resizes it while it is open, and dragging it far down closes it.
  const sheetEl = useRef<HTMLDivElement>(null);
  useEffect(installPanelFit, []); // every panel sized to its content (mobile/panelFit.ts)
  const [sheetH, setSheetH] = useState<number | null>(null);
  // the grip only where it does something: content hidden below, or a height it set (Rafa 26 dic 2026)
  const gripNeeded = useGripNeeded(() => sheetEl.current, '.m-sheet-body');
  const sheetOpen = !!sheet;
  const [wasOpen, setWasOpen] = useState(sheetOpen);
  if (sheetOpen !== wasOpen) {
    // closed: the next panel opens at the shared height again
    setWasOpen(sheetOpen);
    if (!sheetOpen) setSheetH(null);
  }
  // two sizes (Rafa 16 dic 2026): normal (--sheet-h) and pulled up over the preview, leaving a quarter of the screen
  // for it; the preview is covered, never shrunk. Dragging far below the normal size closes the panel.
  // the top: 70 % of the screen OR the panel's whole content, whichever is smaller — never blank space (Rafa 26 dic 2026)
  const sheetLimits = (_docked?: boolean) => {
    let max = Math.round(window.innerHeight * (photo ? 0.7 : 0.75));
    const el = sheetEl.current;
    const body = el?.querySelector<HTMLElement>('.m-sheet-body');
    if (el && body) max = Math.min(max, Math.ceil(el.getBoundingClientRect().height - body.clientHeight + body.scrollHeight));
    return { min: Math.min(140, max), max };
  };
  // same parent rule as DockGrip: a level with less content than the height the grip left → the panel's own height
  useEffect(() => {
    const el = sheetEl.current;
    if (!el || !sheetH) return;
    const mo = new MutationObserver(() => {
      const body = el.querySelector<HTMLElement>('.m-sheet-body');
      if (!body) return;
      // (scrollHeight never drops under the box: measure where the content really ends)
      const top = body.getBoundingClientRect().top;
      const end = Array.from(body.children).reduce((m, c) => Math.max(m, c.getBoundingClientRect().bottom - top), 0);
      if (end < body.clientHeight - 2) setSheetH(null);
    });
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [sheetH]);
  const startSheetResize = (e: React.PointerEvent, _docked: boolean) => {
    const el = sheetEl.current;
    if (!el) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = el.getBoundingClientRect().height;
    const normal = Math.round(window.innerHeight * 0.4);
    // photo panels that fit (one row of buttons…) don't grow: the grip only closes them (Rafa 23 dic 2026)
    const body = el.querySelector<HTMLElement>('.m-sheet-body');
    const fits = photo && !!body && body.scrollHeight <= body.clientHeight + 2 && !sheetH;
    const { min, max } = sheetLimits();
    const clamp = (v: number) => Math.max(min, Math.min(max, v));
    // the panel (and the photo following it) move on the page itself while dragging; React hears the height only on
    // release (a state per move re-rendered the whole editor + panel on every pixel, Efectos IA's ~100 tiles, 24 Dec)
    const app = el.closest<HTMLElement>('.m-app');
    document.documentElement.classList.add('sheet-drag');
    const endDrag = () => {
      document.documentElement.classList.remove('sheet-drag');
      requestAnimationFrame(() => window.dispatchEvent(new Event('sheet-drag-end')));
    };
    const move = (ev: PointerEvent) => {
      const h = clamp(fits ? Math.min(h0, h0 + (y0 - ev.clientY)) : h0 + (y0 - ev.clientY));
      el.classList.add('up');
      el.style.height = `${h}px`;
      el.style.maxHeight = 'none';
      if (photo) app?.style.setProperty('--dock-live', `${h}px`);
    };
    // the page is left as React would draw the final state (React only rewrites what changed in its own render)
    const settle = (h: number | null) => {
      el.classList.toggle('up', !!h);
      el.style.height = h ? `${h}px` : '';
      el.style.maxHeight = h ? 'none' : '';
      if (h) app?.style.setProperty('--dock-live', `${h}px`);
      else app?.style.removeProperty('--dock-live');
    };
    const up = (ev: PointerEvent) => {
      const raw = h0 + (y0 - ev.clientY);
      endDrag();
      if (raw < Math.min(normal, h0) - 80) {
        // pulled well below its normal size: close it
        setSheet(null);
        return;
      }
      const pulledUp = !fits && (h0 < max - 40 ? raw > h0 + 40 : raw > h0 - 40);
      settle(pulledUp ? max : null);
      setSheetH(pulledUp ? max : null);
    };
    followPointer(move, up, { cancel: true });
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
  const pastN = useEditor((s) => s.past.length);
  const canUndo = pastN > 0;
  const toolSteps = useOpenToolSteps(); // a tool with steps open (Cambiar color, Pincel de ajustes): the pill is its ↶ ↷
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
      // a video's «Portada»: back = save it and return to the video (never to the start screen)
      if (s.settings.coverFor) {
        void finishCover();
        return true;
      }
      setHome(true);
      return true;
    });
  }, [home]);
  const futureN = useEditor((s) => s.future.length);
  const canRedo = futureN > 0;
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
        await newPhotoProject(files[0], { ready: () => (setHome(false), setGallery(null)) });
        setHome(false);
      } catch (e) {
        useEditor.getState().setStatus(e instanceof Error ? e.message : String(e));
      }
      setGallery(null); // the gallery stays up until the editor is there (the start screen flashed in between)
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
    // the photo editor only takes photos (the system picker too). 'new' comes from the start screen: the store may
    // still hold the last project (a photo one), which must not hide the videos there
    if (fileInput.current) {
      fileInput.current.accept = sc ? sc.accept : (photo && mode !== 'new') || mode === 'photo' ? 'image/*' : 'video/*,image/*,audio/*';
      fileInput.current.multiple = sc ? !!sc.multiple : true;
    }
    if (mode === 'photo') colorPass.preheat(); // the first draw of the new photo without the ~0.6 s GPU freeze
    if (hasGallery) setGallery(mode === 'photo' || sc ? 'new' : (mode as 'new' | 'end' | 'overlay')); // Android: Leo's own gallery
    else pick(fileInput.current);
  };
  const galleryView = gallery && (
    <GalleryPicker
      title={gallery === 'overlay' ? 'Superposición' : 'Añadir'}
      photosOnly={(photo && pickMode.current !== 'new') || pickMode.current === 'photo' || (pickMode.current.startsWith('sc:') && shortcutWantsPhotos(pickMode.current.slice(3) as ShortcutId))}
      onCancel={() => setGallery(null)}
      onSystemPicker={() => {
        setGallery(null);
        pick(fileInput.current);
      }}
      onPick={async (uris) => {
        // a new photo project: the gallery's thumbnail covers the preview until the photo is drawn
        if (pickMode.current === 'photo' && uris[0]) coverFromGallery(uris[0], setOpenCover, upgradeOpenCover);
        await queuePicked(uris);
        keepOrder.current = true;
        pickedUris.current = uris;
        if (pickMode.current !== 'photo') setGallery(null); // photo: closed once the new project is open (onFiles)
        pick(fileInput.current); // the input receives exactly the picked items (MainActivity), no system picker
      }}
    />
  );

  const openLeft = (tab: LeftTab, title: string) => {
    useLayout.getState().set({ leftTab: tab });
    setSheet({ kind: 'left', tab, title });
  };

  /* ---- tools ---- */
  // the photo editor always has its photo: after an undo that dropped the selection (Ajustar → Auto → ↶ showed
  // «Selecciona un clip»), tools keep working on the base photo (Rafa, 23 Dec 2026)
  const baseNow = useEditor((s) => (photo ? baseClip(s.clips) : undefined));
  const media = sel && isMediaClip(sel) ? (sel as MediaClip) : baseNow;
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
  // …and the other way round: a Pincel / Recolorear sheet closed by anything else (another tool's sheet, undo, back)
  // leaves the tool too, keeping its work — it stayed «open» with no panel and its overlay covered the photo
  useEffect(() => {
    if ((photoTool === 'brush' || photoTool === 'replace') && sheet?.kind !== 'ptool') void closePhotoTool();
  }, [photoTool, sheet]);
  // leaving the photo editor closes a crop left open
  useEffect(() => () => void closePhotoTool(), []);
  const visual = media && media.type !== 'audio';
  // a sticker drawn by Leo (its text and colours can be changed): «Sticker» first in its tools
  const designed = useEditor((s) => !!media && !!s.media.find((m) => m.id === media.mediaId)?.design);
  const isAvatar = useEditor((s) => !!media && !!s.media.find((m) => m.id === media.mediaId)?.avatar);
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
    { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: () => onClipUnder('filters', 'Filtros') },
    { id: 'effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: () => onClipUnder('effects', 'Efectos') },
    { id: 'text', label: 'Texto', icon: <Type size={22} />, run: () => quickText() },
    { id: 'overlay', label: 'Superposición', icon: <Layers size={22} />, run: () => add('overlay') },
    { id: 'stickers', label: 'Stickers', icon: <Sticker size={22} />, run: () => openLeft('stickers', 'Stickers') },
    { id: 'avatar', label: 'Avatar', icon: <UserRound size={22} />, run: () => (useEditor.getState().select([]), setSheet({ kind: 'avatar', title: 'Avatar que habla' })) },
    { id: 'captions', label: 'Subtítulos', icon: <Captions size={22} />, run: () => openLeft('captions', 'Subtítulos') },
    { id: 'translate', label: 'Traductor', icon: <Languages size={22} />, run: () => setSheet({ kind: 'translate', title: 'Traductor' }) },
    { id: 'format', label: 'Formato', icon: <RectangleHorizontal size={22} />, run: () => setSheet({ kind: 'format', title: 'Formato' }) },
    { id: 'compound', label: 'Combinar', icon: <Combine size={22} />, run: openCompoundPicker },
    { id: 'reframe', label: 'Reencuadre', icon: <Proportions size={22} />, run: () => setSheet({ kind: 'reframe', title: 'Reencuadre' }) },
    {
      id: 'silence-root',
      label: 'Silencios',
      icon: <Scissors size={22} />,
      run: () => setSheet({ kind: 'vt', tool: 'silence', title: 'Quitar silencios' }),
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
    { id: 'straighten', label: 'Perspectiva', icon: <Ruler size={22} />, run: ptool('straighten', 'Perspectiva') },
    { id: 'adjust', label: 'Ajustar', icon: <SlidersHorizontal size={22} />, run: onBase('adjust', 'Ajustar'), sep: true },
    { id: 'curves', label: 'Curvas', icon: <Spline size={22} />, run: ptool('curves', 'Curvas') },
    { id: 'replace', label: 'Cambiar color', icon: <Pipette size={22} />, run: ptool('replace', 'Cambiar color') },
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
    { id: 'expand', label: 'Ampliar IA', icon: <Expand size={22} />, run: ptool('expand', 'Ampliar con IA') },
    { id: 'bg', label: 'Quitar fondo', icon: <Scan size={22} />, run: onBaseRun((id) => openCutout(id)) },
    { id: 'frames', label: 'Marco', icon: <Frame size={22} />, run: () => setSheet({ kind: 'frames', title: 'Marco' }), sep: true },
    { id: 'mask', label: 'Máscara', icon: <CircleDashed size={22} />, run: onBase('video', 'Máscara', 'mask') },
    { id: 'bgfill', label: 'Fondo', icon: <PaintBucket size={22} />, run: () => setSheet({ kind: 'format', title: 'Fondo', part: 'bg' }) },
    { id: 'text', label: 'Texto', icon: <Type size={22} />, run: () => quickText(), sep: true },
    { id: 'stickers', label: 'Stickers', icon: <Smile size={22} />, run: () => openLeft('stickers', 'Stickers') },
    { id: 'draw', label: 'Pincel', icon: <PenLine size={22} />, run: () => openDraw() },
    { id: 'overlay', label: 'Añadir foto', icon: <ImagePlus size={22} />, run: () => add('overlay') },
  ];
  // the cover screen's Texto / Stickers / Añadir foto: open that tool once the cover is in the photo editor
  const coverAfter = useCoverPicker((s) => s.after);
  const compound = useCompoundPicker((s) => s.open);
  useEffect(() => {
    if (!photo || !coverAfter) return;
    const id = setTimeout(() => {
      useCoverPicker.setState({ after: null });
      photoTools.find((t) => t.id === coverAfter)?.run();
    }, 300);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo, coverAfter]);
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
  // (no Buscar on phones: Rafa, 23 Dec 2026, «en el móvil no se usa»; computers keep their search)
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
          ...(isAvatar ? [{ id: 'avatar-edit', label: 'Avatar', icon: <UserRound size={22} />, run: () => setSheet({ kind: 'avatar', title: 'Avatar' }) }] : []),
          ...(designed ? [{ id: 'design', label: 'Sticker', icon: <Sticker size={22} />, run: () => setSheet({ kind: 'design', title: 'Sticker' }) }] : []),
          ...(visual ? [{ id: 'basic', label: 'Transformar', icon: <Move size={22} />, run: clipTool('video', 'Transformar', 'basic') }] : []),
          ...(media?.type !== 'image' ? [{ id: 'speed', label: 'Velocidad', icon: <Gauge size={22} />, run: () => setSheet({ kind: 'speed', tab: 'normal', title: 'Velocidad' }) }] : []),
          ...(media?.type === 'video' || media?.speedCurve ? [{ id: 'curve', label: 'Curva', icon: <Spline size={22} />, run: () => setSheet({ kind: 'speed', tab: 'curve', title: 'Velocidad' }) }] : []),
          ...(media?.type === 'video' ? [{ id: 'follow', label: 'Seguir cámara', icon: <Focus size={22} />, run: () => setSheet({ kind: 'vt', tool: 'follow', title: 'Seguimiento de cámara' }) }] : []),
          ...(hasAudio || media?.type === 'audio' ? [{ id: 'vol', label: 'Volumen', icon: <Volume2 size={22} />, run: clipTool('audio', 'Audio') }] : []),
          ...(hasAudio || media?.type === 'audio'
            ? [
                { id: 'voice', label: 'Voz', icon: <AudioWaveform size={22} />, run: () => setSheet({ kind: 'vt', tool: 'voice', title: 'Efectos de voz' }) },
                { id: 'enhance', label: 'Mejorar voz', icon: <Mic size={22} />, run: () => setSheet({ kind: 'vt', tool: 'enhance', title: 'Mejorar voz' }) },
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
                ...(photo ? [] : [{ id: 'motion', label: 'Movimiento IA', icon: <Move size={22} />, run: () => setSheet({ kind: 'vt', tool: 'motion', title: 'Movimiento IA' }) }]),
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
                { id: 'relight', label: 'Iluminación', icon: <Lightbulb size={22} />, run: () => setSheet({ kind: 'vt', tool: 'light', title: 'Iluminación' }) },
              ]
            : []),
          ...(hasAudio && media?.type !== 'audio' ? [{ id: 'extract', label: 'Extraer audio', icon: <AudioLines size={22} />, run: () => st.extractAudio([sel.id]) }] : []),
          { id: 'trim-left', label: 'Borrar antes', icon: <ArrowLeftToLine size={22} />, disabled: !inside, run: () => { const t = st.trimAtPlayhead('left'); if (t !== null) player.seek(t); } },
          { id: 'trim-right', label: 'Borrar después', icon: <ArrowRightToLine size={22} />, disabled: !inside, run: () => { const t = st.trimAtPlayhead('right'); if (t !== null) player.seek(t); } },
          ...(sel.link ? [{ id: 'unlink', label: 'Desvincular', icon: <Unlink size={22} />, run: () => st.unlinkSelected() }] : []),
          ...editTools,
        ];
  // "Eliminar" two places after "Dividir" (easy to reach), not at the end of the bar
  const NOT_IN_PHOTOS = new Set(['swap', 'follow', 'curve', 'voice', 'enhance', 'silence', 'transcript', 'beats', 'split', 'speed', 'anim', 'track', 'text-anim', 'text-track', 'text-tts', 'freeze', 'reverse', 'extract', 'vol', 'cut', 'copy', 'paste']);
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
  const formatLabel = isOrig ? 'Original' : (REFRAME_FORMATS.find((f) => f.w === settings.width && f.h === settings.height)?.label ?? FORMATS.find((f) => f.w === settings.width && f.h === settings.height)?.label.split(' · ')[0] ?? `${settings.width}×${settings.height}`);

  if (home)
    return (
      <div className="m-app home">
        <MobileHome
          onNew={() => add('new')}
          onNewPhoto={() => add('photo')}
          onCollage={() => startCollage(() => setHome(false))}
          onBatch={() => startBatch(() => setHome(false))}
          onShortcut={(id) => add(`sc:${id}`)}
          onOpen={async (id, p) => {
            if (p?.photo) setOpenCover(p.cover); // shown at once in the preview (lib/openCover.ts)
            await openProject(id);
            setHome(false);
            // big videos (not copied inside the project) come back from the gallery, still within this tap (quietly:
            // no notice); the ones deleted from the phone leave the project
            await relinkFromGallery();
          }}
        />
        <input ref={fileInput} type="file" multiple accept="video/*,image/*,audio/*" hidden onChange={(e) => void onFiles(Array.from(e.target.files ?? []))} />
        {galleryView}
        {dialogs}
      </div>
    );
  // panels sit under the picture / video (it stays visible while you edit); big catalogs still slide up.
  // Text editing too: the text stays visible while you pick a template / font (item 17).
  const dock = !!sheet && sheet.kind !== 'left' && sheet.kind !== 'search';
  const capSheet = sheet?.kind === 'left' && sheet.tab === 'captions';
  const toPhoto = () => void frameToPhoto().catch((e) => useEditor.getState().setStatus(e instanceof Error ? e.message : String(e)));
  // "Añadir texto" row (like CapCut): the text lands on the timeline at once, with Plantillas open under the preview
  const quickText = () => {
    useEditor.getState().addText(tr('Escribe aquí'), {}, undefined, true);
    setSheet({ kind: 'text', title: 'Texto', tab: 'templates' });
  };
  // a docked panel with a dragged height takes the timeline + tools rows (the preview gets the rest)
  // video editor: panels float over the timeline, so the preview never shrinks when they open or are resized
  const rowsH = `${mtH}px`;

  return (
    <div className={`m-app ${full ? 'full' : ''} ${photo ? 'photo' : ''} ${compound ? 'compound' : ''}`} style={{ ['--mt-h' as string]: rowsH, ...(photo && sheetH ? { ['--dock-live' as string]: `${Math.max(sheetLimits().min, Math.min(sheetLimits().max, sheetH))}px` } : null) }}>
      <header className="m-top">
        <button
          className="icon-btn"
          title={settings.coverFor ? 'Guardar la portada y volver al vídeo' : 'Volver a tus proyectos'}
          onClick={() => (settings.coverFor ? void finishCover() : (player.pause(), setHome(true), setSheet(null)))}
        >
          {photo ? <ArrowLeft size={22} /> : <X size={22} />}
        </button>
        <span className="spacer" />
        <JobsPill />
        <button className="icon-btn settings-btn" title="Configuración" onClick={() => openSettings()}>
          <Settings size={20} />
        </button>
        <button className="icon-btn m-coffee" title="Invítame a un café" onClick={() => openAbout()}>
          <Coffee size={20} />
        </button>
        {/* export settings (resolution, fps, bitrate) like the phone editors; «Formato» stays in the tools bar */}
        {!settings.coverFor && (photo ? <PhotoExportChip onOpen={() => setSheet({ kind: 'export', title: 'Exportar' })} /> : <ExportChip onOpen={() => setSheet({ kind: 'export', title: 'Exportar' })} />)}
        {settings.coverFor ? (
          // the «Portada» of a video: «Hecho» saves it into the video and goes back to it
          <button className="btn primary m-export" data-testid="cover-done" onClick={() => (setSheet(null), void finishCover())}>
            <Check size={16} /> Hecho
          </button>
        ) : (
          <button className="btn primary m-export" onClick={() => (setSheet(null), photo ? startPhonePhotoExport() : void startPhoneExport())} disabled={!useEditor.getState().clips.length} title="Exportar" aria-label="Exportar">
            {/* icon only: the word was cut off next to a long resolution like «Original» (Rafa 26 Dec) */}
            <Download size={18} />
          </button>
        )}
      </header>
      <ProjectBar />
      <div className="m-preview">
        <Preview bare />
        {photo && <UpscaleCover clipId={baseClip()?.id} />}
        {photo && <IntegrateCover />}
        {photo && !cropClip && (
          // photo editor: undo / redo, compare and full screen float on the picture (no controls row, no layers bar)
          <div className="m-photo-float">
            <UndoPill onUndo={() => (toolSteps?.can ? toolSteps.undo() : (toolSteps && setSheet(null), st.undo()))} onRedo={() => (toolSteps?.canRedo ? toolSteps.redo() : (toolSteps && setSheet(null), st.redo()))} back={pastN} fwd={futureN} canUndo={!!toolSteps?.can || canUndo} canRedo={!!toolSteps?.canRedo || canRedo} />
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
        <button className="icon-btn" title={full ? 'Salir de pantalla completa' : 'Pantalla completa'} onClick={() => setFull(!full)}>
          {full ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
        </button>
        {!photo && (
          <button className="icon-btn" title="Editar este fotograma como foto" data-testid="frame-to-photo" disabled={!useEditor.getState().clips.length} onClick={toPhoto}>
            <Camera size={20} />
          </button>
        )}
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
        <span className="spacer" />
        {!photo && (
          <button className="m-play" title="Reproducir / pausa" onClick={() => player.toggle()}>
            {playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
          </button>
        )}
        <span className="spacer" />
        <button className="icon-btn" title="Deshacer" disabled={!canUndo} onClick={() => st.undo()}>
          <Undo2 size={20} />
        </button>
        <button className="icon-btn" title="Rehacer" disabled={!canRedo} onClick={() => st.redo()}>
          <Redo2 size={20} />
        </button>
        <button className="icon-btn" title="Vínculos y selección" hidden={photo} onClick={() => useLinkSheet.setState({ open: true })}>
          <Link2 size={20} />
        </button>
      </div>
      {cropClip ? (
        <MobileCropBar key={cropClip.id} clip={cropClip} />
      ) : photo ? null : (
        <MobileTimeline focus={sheet?.kind === 'left' ? (sheet.tab === 'audio' ? 'audio' : sheet.tab === 'text' || sheet.tab === 'stickers' || sheet.tab === 'captions' ? 'text' : null) : null} onNatural={setMtNatural} onAdd={() => add('end')} onAddAudio={() => openLeft('audio', 'Audio')} onAddText={quickText} onSilence={() => rootTools.find((t) => t.id === 'silence-root')?.run()} />
      )}
      <nav className="m-tools" hidden={!!cropClip || dock}>
        {/* photo editor: the picture itself keeps the main row (its tools are all there); layers on top get their own */}
        {sel && !(photo && isBase) ? (
          <>
            <button className="m-back" title="Volver" onClick={() => (st.select([]), setSheet(null))}>
              <ChevronLeft size={24} />
            </button>
            {clipTools.map((t) => (
              <button key={t.id} className="m-tool" data-tool={t.id} disabled={t.disabled} onClick={() => (buzz(6), t.run())}>
                {t.icon}
                <span>{t.label}</span>
                <GiftBow id={t.id} />
              </button>
            ))}
          </>
        ) : (
          (photo ? photoTools : rootTools).map((t) => (
            <button key={t.id} className={`m-tool ${t.sep ? 'sep' : ''}`} data-tool={t.id} onClick={() => (buzz(6), t.run())}>
              {t.icon}
              <span>{t.label}</span>
              <GiftBow id={t.id} />
            </button>
          ))
        )}
      </nav>

      {sheet && (
        // photo editor: panels sit under the picture (it stays visible while you choose); big catalogs still slide up
        <div
          ref={sheetEl}
          className={`m-sheet ${dock ? 'dock' : ''} ${sheetH ? 'up' : ''}`}
          data-sheet={sheet.kind === 'clip' ? sheet.only : sheet.kind}
          style={(() => {
            const h = sheetH;
            if (!h) return undefined;
            const { min, max } = sheetLimits(dock);
            return { height: `${Math.max(min, Math.min(max, h))}px`, maxHeight: 'none' };
          })()}
        >
          <div className="m-sheet-grip" hidden={photo && !gripNeeded} ref={tapTarget} title="Arrastra para cambiar el tamaño del panel" onPointerDown={(e) => startSheetResize(e, dock)}>
            <span />
          </div>
          <div className="m-sheet-head" hidden={sheet.kind === 'text' && sel?.type === 'text' && !sel.style.shape}>
            <b>{sheet.title}</b>
            <span className="spacer" />
            <button className="icon-btn" title={dock ? 'Hecho' : 'Cerrar'} onClick={() => (sheet.kind === 'ptool' && closePhotoTool(), (sheet.kind === 'avatar' && avatarDone && !avatarDone()) || (capSheet && captionsDone && !captionsDone()) ? undefined : (sheet.kind === 'translate' && translateDone?.(), setSheet(null)))}>
              {dock || capSheet ? <Check size={22} /> : <ChevronDown size={22} />}
            </button>
          </div>
          <div className="m-sheet-body">
            {sheet.kind === 'left' && <LeftPanel sheet />}
            {sheet.kind === 'clip' && (media ? <MediaInspector key={`${media.id}-${sheet.only}-${sheet.sub}`} clip={media} only={sheet.only} videoSub={sheet.sub} /> : <p className="hint">Selecciona un clip.</p>)}
            {sheet.kind === 'text' && (sel?.type === 'text' ? <TextSheet key={`${sel.id}-${sheet.tab}`} clip={sel} initialTab={sheet.tab} onDone={() => setSheet(null)} /> : <p className="hint">Selecciona un texto.</p>)}
            {sheet.kind === 'frames' && <FramesPanel />}
            {sheet.kind === 'textures' && <TexturesPanel />}
            {sheet.kind === 'translate' && <TranslateVideo phone />}
            {sheet.kind === 'avatar' && <AvatarPanel key={isAvatar ? media?.id : 'new'} clip={isAvatar ? media : undefined} />}
            {sheet.kind === 'design' && (media ? <DesignEditor clip={media} /> : <p className="hint">Selecciona un sticker.</p>)}
            {sheet.kind === 'search' && <ToolSearch entries={searchEntries()} />}
            {sheet.kind === 'ptool' && (media ? <PhotoToolBody tool={sheet.tool} clip={media} /> : <p className="hint">Selecciona una foto.</p>)}
            {sheet.kind === 'upscale' && (media ? <EnhancePanel clip={media} /> : <p className="hint">Selecciona una foto.</p>)}
            {sheet.kind === 'rotate' && <RotateTools />}
            {sheet.kind === 'export' && (photo ? <PhotoExportSettings /> : <ExportSettings />)}
            {sheet.kind === 'integrate' && (media ? <IntegratePanel clip={media} /> : <p className="hint">Selecciona una foto.</p>)}
            {sheet.kind === 'record' && <RecordPanel />}
            {sheet.kind === 'reframe' && <ReframePanel />}
            {sheet.kind === 'vt' && sheet.tool === 'silence' && <SilenceQuickPanel />}
            {sheet.kind === 'vt' && sheet.tool !== 'silence' &&
              (media ? (
                sheet.tool === 'transcript' ? <TranscriptPanel key={media.id} clip={media} />
                : sheet.tool === 'beats' ? <BeatsPanel clip={media} />
                : sheet.tool === 'motion' ? <MotionPanel clip={media} />
                : sheet.tool === 'voice' ? <VoicePanel clip={media} />
                : sheet.tool === 'enhance' ? <VoiceEnhancePanel clip={media} />
                : sheet.tool === 'follow' ? <CameraFollowPanel key={media.id} clip={media} />
                : sheet.tool === 'light' ? <RelightPanel clip={media} />
                : <CurvePanel clip={media} />
              ) : (
                <p className="hint">Selecciona un clip.</p>
              ))}
            {sheet.kind === 'speed' && (media ? <SpeedSheet key={`${media.id}-${sheet.tab}`} clip={media} tab={sheet.tab} /> : <p className="hint">Selecciona un clip.</p>)}
            {sheet.kind === 'canvas' && <CanvasPanel />}
            {sheet.kind === 'format' && sheet.part !== 'bg' && (
              // a row of ratio tiles (item 21): the shape says it all, no big cards, no vertical scrolling
              <div className="m-ratios">
                {[...(orig ? [{ id: 'orig', label: 'Original', hint: '', w: orig.width, h: orig.height }] : []), ...REFRAME_FORMATS].map((f) => {
                  const on = f.id === 'orig' ? isOrig : !isOrig && f.w === settings.width && f.h === settings.height;
                  const k = 26 / Math.max(f.w, f.h);
                  return (
                    <button key={f.id} className={on ? 'active' : ''} title={f.hint || f.label} onClick={() => (markFormatChosen(), st.setSettings({ width: f.w, height: f.h }))}>
                      <i style={{ width: Math.round(f.w * k), height: Math.round(f.h * k) }} />
                      <b>{f.label}</b>
                    </button>
                  );
                })}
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
      <CoverPicker />
      <CompoundPicker />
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
// «90°» (Rafa 26 dic 2026): the photo turns on screen at once (a quick CSS turn of the preview), taps in a row add up,
// and the picture is baked once 0.6 s after they stop
// «Voltear» the same way (Rafa 26 dic 2026: homologous buttons get the same animation)
let turnQ = 0;
let flipQ = false;
let turnT = 0;
let turnBusy = false;
function quickTurn(id: string, flip = false) {
  if (flip) flipQ = !flipQ;
  else turnQ -= 1;
  const cv = document.querySelector<HTMLCanvasElement>('.preview .canvas-wrap canvas');
  if (cv) {
    const odd = Math.abs(turnQ) % 2 === 1;
    const k = odd ? Math.min(cv.clientWidth / cv.clientHeight, cv.clientHeight / cv.clientWidth) : 1;
    cv.style.transition = 'transform .18s cubic-bezier(.2,.7,.3,1)';
    cv.style.transform = `rotate(${turnQ * 90}deg) scale(${flipQ ? -k : k}, ${k})`;
  }
  clearTimeout(turnT);
  turnT = window.setTimeout(async function bake() {
    if (turnBusy) return void (turnT = window.setTimeout(bake, 120));
    const n = turnQ;
    const f = flipQ;
    turnQ = 0;
    flipQ = false;
    turnBusy = true;
    try {
      // the flip was seen BEFORE the turn on screen (scale inside rotate): mirror first, then turn
      if (f) await flipPhoto(id, 'x');
      await turnPhoto(id, n);
    } finally {
      turnBusy = false;
      requestAnimationFrame(() => {
        const c = document.querySelector<HTMLCanvasElement>('.preview .canvas-wrap canvas');
        if (c && !turnQ && !flipQ) (c.style.transition = 'none'), (c.style.transform = '');
      });
    }
  }, 600);
}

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
  // one row; Ángulo / Ampliar open their own panel with the slider (Rafa 26 dic 2026)
  if (mode)
    return (
      <div>
        <LayerHead title={mode === 'angle' ? 'Ángulo' : 'Ampliar'} onBack={() => setMode(null)} />
        <ToolSlider
          label={mode === 'angle' ? 'Ángulo' : 'Ampliar'}
          value={mode === 'angle' ? Math.round(rot) : zoom}
          shown={mode === 'angle' ? `${Math.round(rot)}°` : `${zoom} %`}
          min={mode === 'angle' ? -45 : 0}
          max={mode === 'angle' ? 45 : 100}
          onStart={() => useEditor.getState().checkpoint()}
          onChange={(v) => {
            if (mode === 'angle') set(Math.abs(v) <= 1 ? 0 : v, zoom); // sticks to straight
            else set(rot, v);
          }}
        />
      </div>
    );
  return (
    <div>
      <TileRow>
        {/* this lucide glyph shows the left / right mirror */}
        <Tile icon={<FlipVertical2 />} label="Voltear" onClick={() => base && quickTurn(base.id, true)} />
        <Tile icon={<RotateCcw />} label="90°" onClick={() => base && quickTurn(base.id)} />
        <Tile icon={<TriangleRight />} label="Ángulo" onClick={() => setMode('angle')} />
        <Tile icon={<MoveDiagonal />} label="Ampliar" onClick={() => setMode('zoom')} />
      </TileRow>
    </div>
  );
}

/** Phones: the slow AI upscaler stays available, folded away under the quick «Mejorar» (minutes on a phone). */
function MoreQuality({ clip }: { clip: MediaClip }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <div className="m-more-quality">
      <p className="hint">Más calidad con IA: recupera detalle con un modelo de IA. En el móvil la foto queda como máximo de 4096 px, para que el editor siga fluido.</p>
      <UpscaleBox clip={clip} />
    </div>
  ) : (
    <button className="btn small ghost m-more-quality-btn" onClick={() => setOpen(true)}>
      Más calidad con IA (lento)
    </button>
  );
}
