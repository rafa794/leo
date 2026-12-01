import GalleryPicker, { hasGallery, queuePicked, relinkFromGallery, tagPicked } from './GalleryPicker';
import { openSettings } from '../components/SettingsDialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AudioLines, Camera, Captions, Coffee, ChevronDown, Crop, ChevronLeft, Copy, Diamond, Download, Eraser, Film, Gauge, Layers, Maximize2, Minimize2, Move, Music,
  Pause, Pencil, Play, Redo2, Rewind, Scissors, SlidersHorizontal, Snowflake, Sparkles, Sticker, Trash2, Type, Undo2, Volume2, X,
  CircleDashed, Mic, Minus, Plus, RectangleHorizontal, CaseSensitive, Palette, MessageCircle, Crosshair, Settings, Aperture, WandSparkles, ClipboardPaste, CopyPlus, ScissorsLineDashed,
  Brush,
} from 'lucide-react';
import { MAIN_TRACK, projectDuration, useEditor } from '../store/editor';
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
import PhotoLayers from '../components/PhotoLayers';
import { frameToPhoto, newPhotoProject, usePhotoMode } from '../lib/photoMode';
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
  | { kind: 'format'; title: string };

type Tool = { id: string; label: string; icon: ReactNode; run: () => void; disabled?: boolean };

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
  const pickMode = useRef<'new' | 'end' | 'overlay' | 'photo'>('end');
  const photo = usePhotoMode();
  const keepOrder = useRef(false);
  const pickedUris = useRef<string[] | null>(null);
  const [gallery, setGallery] = useState<'new' | 'end' | 'overlay' | null>(null);

  const st = useEditor.getState();
  const sel = useEditor((s) => (s.selectedIds.length === 1 ? s.clips.find((c) => c.id === s.selectedIds[0]) : undefined));
  const playing = useEditor((s) => s.playing);
  const canUndo = useEditor((s) => s.past.length > 0);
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
  const add = (mode: 'new' | 'end' | 'overlay' | 'photo') => {
    pickMode.current = mode;
    if (hasGallery) setGallery(mode === 'photo' ? 'new' : mode); // Android: Leo's own gallery
    else pick(fileInput.current);
  };
  const galleryView = gallery && (
    <GalleryPicker
      title={gallery === 'overlay' ? 'Superposición' : 'Añadir'}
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
  const visual = media && media.type !== 'audio';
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
    { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: () => onClipUnder('filters', 'Filtros') },
    { id: 'effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: () => onClipUnder('effects', 'Efectos') },
    { id: 'text', label: 'Texto', icon: <Type size={22} />, run: () => openLeft('text', 'Texto') },
    { id: 'overlay', label: 'Superposición', icon: <Layers size={22} />, run: () => add('overlay') },
    { id: 'stickers', label: 'Stickers', icon: <Sticker size={22} />, run: () => openLeft('stickers', 'Stickers') },
    { id: 'captions', label: 'Subtítulos', icon: <Captions size={22} />, run: () => openLeft('captions', 'Subtítulos') },
    { id: 'format', label: 'Formato', icon: <RectangleHorizontal size={22} />, run: () => setSheet({ kind: 'format', title: 'Formato' }) },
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
  const photoTools: Tool[] = [
    { id: 'retouch', label: 'Retoque', icon: <Sparkles size={22} />, run: onBase('retouch', 'Retoque') },
    { id: 'adjust', label: 'Ajustar', icon: <SlidersHorizontal size={22} />, run: onBase('adjust', 'Ajustar') },
    { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: onBase('filters', 'Filtros') },
    { id: 'effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: onBase('effects', 'Efectos') },
    { id: 'erase', label: 'Borrar/mosaico', icon: <Eraser size={22} />, run: onBaseRun((id) => openEraser(id)) },
    { id: 'crop', label: 'Recortar', icon: <Crop size={22} />, run: onBase('video', 'Recortar y girar', 'basic') },
    { id: 'draw', label: 'Pincel', icon: <Brush size={22} />, run: () => openDraw() },
    { id: 'text', label: 'Texto', icon: <Type size={22} />, run: () => openLeft('text', 'Texto') },
    { id: 'stickers', label: 'Stickers', icon: <Sticker size={22} />, run: () => openLeft('stickers', 'Stickers') },
    { id: 'bg', label: 'Quitar fondo', icon: <Eraser size={22} />, run: onBase('video', 'Quitar fondo', 'bg') },
    { id: 'format', label: 'Fondo', icon: <RectangleHorizontal size={22} />, run: () => setSheet({ kind: 'format', title: 'Formato y fondo' }) },
    { id: 'mask', label: 'Máscara', icon: <CircleDashed size={22} />, run: onBase('video', 'Máscara', 'mask') },
    { id: 'overlay', label: 'Añadir foto', icon: <Layers size={22} />, run: () => add('overlay') },
  ];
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
          ...(visual ? [{ id: 'basic', label: 'Transformar', icon: <Move size={22} />, run: clipTool('video', 'Transformar', 'basic') }] : []),
          ...(media?.type !== 'image' ? [{ id: 'speed', label: 'Velocidad', icon: <Gauge size={22} />, run: clipTool('speed', 'Velocidad') }] : []),
          ...(hasAudio || media?.type === 'audio' ? [{ id: 'vol', label: 'Volumen', icon: <Volume2 size={22} />, run: clipTool('audio', 'Audio') }] : []),
          ...(visual
            ? [
                { id: 'filters', label: 'Filtros', icon: <Aperture size={22} />, run: clipTool('filters', 'Filtros') },
                { id: 'effects', label: 'Efectos', icon: <WandSparkles size={22} />, run: clipTool('effects', 'Efectos') },
                { id: 'anim', label: 'Animación', icon: <Sparkles size={22} />, run: clipTool('anim', 'Animación') },
                { id: 'adjust', label: 'Ajustar', icon: <SlidersHorizontal size={22} />, run: clipTool('adjust', 'Ajustar') },
                { id: 'bg', label: 'Quitar fondo', icon: <Eraser size={22} />, run: clipTool('video', 'Quitar fondo', 'bg') },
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
  const NOT_IN_PHOTOS = new Set(['split', 'speed', 'anim', 'track', 'text-anim', 'text-track', 'text-tts', 'freeze', 'reverse', 'extract', 'vol', 'cut', 'copy', 'paste']);
  const isBase = sel?.trackId === MAIN_TRACK;
  const clipTools = (() => {
    const list = photo ? clipTools0.filter((t) => !NOT_IN_PHOTOS.has(t.id) && !(isBase && (t.id === 'del' || t.id === 'dup'))) : clipTools0;
    const del = list.find((t) => t.id === 'del');
    const rest = list.filter((t) => t !== del);
    const at = rest.findIndex((t) => t.id === 'split');
    if (del && at >= 0) rest.splice(Math.min(rest.length, at + 2), 0, del);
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
  const toPhoto = () => void frameToPhoto().catch((e) => useEditor.getState().setStatus(e instanceof Error ? e.message : String(e)));

  return (
    <div className={`m-app ${full ? 'full' : ''} ${photo ? 'photo' : ''}`} style={{ ['--mt-h' as string]: `${mtH}px` }}>
      <header className="m-top">
        <button className="icon-btn" title="Volver a tus proyectos" onClick={() => (player.pause(), setHome(true), setSheet(null))}>
          <X size={22} />
        </button>
        <span className="spacer" />
        <button className="icon-btn settings-btn" title="Configuración" onClick={() => openSettings()}>
          <Settings size={20} />
        </button>
        <button className="icon-btn m-coffee" title="Invítame a un café" onClick={() => openAbout()}>
          <Coffee size={20} />
        </button>
        <button className="m-chip" onClick={() => setSheet({ kind: 'format', title: 'Formato' })}>
          {formatLabel} <ChevronDown size={14} />
        </button>
        <button className="btn primary m-export" onClick={() => st.requestExport({})} disabled={!useEditor.getState().clips.length}>
          <Download size={16} /> Exportar
        </button>
      </header>
      <ProjectBar />
      <div className="m-preview">
        <Preview bare />
      </div>
      <div className="m-controls">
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
      {photo ? (
        <PhotoLayers compact />
      ) : (
        <MobileTimeline onNatural={setMtNatural} onAdd={() => add('end')} onAddAudio={() => openLeft('audio', 'Audio')} onAddText={() => openLeft('text', 'Texto')} />
      )}
      <nav className="m-tools">
        {sel ? (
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
            <button key={t.id} className="m-tool" data-tool={t.id} onClick={t.run}>
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))
        )}
      </nav>

      {sheet && (
        <div className="m-sheet">
          <div className="m-sheet-head">
            <b>{sheet.title}</b>
            <span className="spacer" />
            <button className="icon-btn" title="Cerrar" onClick={() => setSheet(null)}>
              <ChevronDown size={22} />
            </button>
          </div>
          <div className="m-sheet-body">
            {sheet.kind === 'left' && <LeftPanel sheet />}
            {sheet.kind === 'clip' && (media ? <MediaInspector key={`${media.id}-${sheet.only}-${sheet.sub}`} clip={media} only={sheet.only} videoSub={sheet.sub} /> : <p className="hint">Selecciona un clip.</p>)}
            {sheet.kind === 'text' && (sel?.type === 'text' ? <TextSheet key={`${sel.id}-${sheet.tab}`} clip={sel} initialTab={sheet.tab} /> : <p className="hint">Selecciona un texto.</p>)}
            {sheet.kind === 'format' && (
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
            {sheet.kind === 'format' && (
              <div className="m-canvas-bg">
                <b>Fondo</b>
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
