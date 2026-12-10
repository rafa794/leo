import TransitionPicker from './components/TransitionPicker';
import SettingsDialog from './components/SettingsDialog';
import { useEffect } from 'react';
import TopBar from './components/TopBar';
import LeftPanel from './components/LeftPanel';
import Preview from './components/Preview';
import Inspector from './components/Inspector';
import Timeline from './components/Timeline';
import ExportDialog from './components/ExportDialog';
import Toast from './components/Toast';
import ProjectBar from './components/ProjectBar';
import PasteAttributes from './components/PasteAttributes';
import ExportJobs from './components/ExportJobs';
import LicensesDialog from './components/LicensesDialog';
import UrlDownloadDialog from './components/UrlDownloadDialog';
import AboutDialog from './components/AboutDialog';
import DrawDialog from './components/DrawDialog';
import ConfirmDialog from './components/ConfirmDialog';
import CollageDialog from './components/CollageDialog';
import RetouchDialog from './components/RetouchLazy';
import CutoutDialog from './components/CutoutDialog';
import AutoEditDialog from './components/AutoEditDialog';
import CoverDialog from './components/CoverDialog';
import LiquifyDialog from './components/LiquifyDialog';
import EraseDialog from './components/EraseDialog';
import SuggestionsDialog from './components/SuggestionsDialog';
import { initAutoFormat } from './lib/autoFormat';
import { useShortcuts } from './lib/shortcuts';
import { importFiles } from './lib/importFiles';
import { useEditor } from './store/editor';
import { LEFT_MIN, PANEL_MAX, RAIL_W, RIGHT_MIN, useCompact, useLayout } from './store/layout';
import { flushSave, hasPendingSave } from './lib/project';
import MobileApp from './mobile/MobileApp';
import PhotoRail from './components/photo/PhotoRail';
import PhotoSidebar from './components/photo/PhotoSidebar';
import HomeScreen from './components/HomeScreen';
import { usePhotoMode } from './lib/photoMode';
import { followPointer } from './lib/pointer';

export default function App() {
  const exportRequest = useEditor((s) => s.exportRequest);
  const requestExport = useEditor((s) => s.requestExport);
  const layout = useLayout();
  const compact = useCompact();
  const photo = usePhotoMode();
  const cinema = useLayout((s) => s.cinema);
  useShortcuts();
  useEffect(() => initAutoFormat(), []);
  // tools (Borrar, Quitar fondo, Retrato…) open INSIDE the editor on computers: below the top bar, right of the rail
  useEffect(() => {
    const place = () => {
      const ws = document.querySelector('.workspace')?.getBoundingClientRect();
      const rail = document.querySelector('.left-tabs')?.getBoundingClientRect();
      const root = document.documentElement.style;
      root.setProperty('--tool-top', `${Math.round(ws?.top ?? 0)}px`);
      root.setProperty('--tool-left', `${Math.round(rail?.right ?? 0)}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(document.body);
    const t = setInterval(place, 1500); // panels opening / closing don't resize the body
    return () => (ro.disconnect(), clearInterval(t));
  }, []);

  // Projects save themselves; only warn if a save is still pending when closing
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (hasPendingSave()) {
        flushSave();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  // It's an app, not a web page: no browser right-click menu (except in text fields)
  useEffect(() => {
    const h = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.('input, textarea')) e.preventDefault();
    };
    window.addEventListener('contextmenu', h);
    return () => window.removeEventListener('contextmenu', h);
  }, []);

  // Dropping files anywhere imports them
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length || e.defaultPrevented) return;
      e.preventDefault();
      importFiles(Array.from(e.dataTransfer.files));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const drag = (e: React.PointerEvent, onMove: (dx: number, dy: number) => void, cursor: string) => {
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    document.body.style.cursor = cursor;
    document.body.classList.add('resizing');
    followPointer(
      (ev) => onMove(ev.clientX - x0, ev.clientY - y0),
      () => {
        document.body.style.cursor = '';
        document.body.classList.remove('resizing');
      },
    );
  };

  const resizeTimeline = (e: React.PointerEvent) => {
    const h0 = layout.timelineH;
    drag(e, (_dx, dy) => layout.set({ timelineH: Math.min(window.innerHeight - 200, Math.max(150, h0 - dy)) }), 'row-resize');
  };
  // Drag a panel edge to resize it; drag it almost closed and it hides (like in CapCut / VS Code)
  const resizeLeft = (e: React.PointerEvent) => {
    const w0 = !layout.leftOpen ? 0 : photo ? Math.max(layout.leftW, 320) : (layout.leftTab === 'text' || layout.leftTab === 'stickers' || layout.leftTab === 'transitions' || layout.leftTab === 'audio') && window.innerWidth >= 1280 ? Math.max(layout.leftW, 430) : layout.leftW;
    drag(e, (dx) => {
      const w = w0 + dx;
      if (w < LEFT_MIN * 0.6) layout.set({ leftOpen: false });
      else layout.set({ leftOpen: true, leftW: Math.min(PANEL_MAX, Math.max(LEFT_MIN, w)) });
    }, 'col-resize');
  };
  const resizeRight = (e: React.PointerEvent) => {
    const w0 = layout.rightOpen ? layout.rightW : 0;
    drag(e, (dx) => {
      const w = w0 - dx;
      if (w < RIGHT_MIN * 0.6) layout.set({ rightOpen: false });
      else layout.set({ rightOpen: true, rightW: Math.min(PANEL_MAX, Math.max(RIGHT_MIN, w)) });
    }, 'col-resize');
  };

  // the "Texto" panel has its own menu on the left (like CapCut): it gets a bit more room on big screens
  const leftW = photo ? Math.max(layout.leftW, 320) : (layout.leftTab === 'text' || layout.leftTab === 'stickers' || layout.leftTab === 'transitions' || layout.leftTab === 'audio') && window.innerWidth >= 1280 ? Math.max(layout.leftW, 430) : layout.leftW;
  const cols = `${RAIL_W + (layout.leftOpen ? leftW : 0)}px 5px minmax(0, 1fr) 5px ${layout.rightOpen ? layout.rightW : 0}px`;

  // phones / narrow windows: the mobile editor
  if (compact)
    return (
      <MobileApp
        dialogs={
          <>
            {exportRequest && <ExportDialog clipId={exportRequest.clipId} clipIds={exportRequest.clipIds} onClose={() => requestExport(null)} />}
            <PasteAttributes />
            <ExportJobs />
            <LicensesDialog />
            <AboutDialog />
            <UrlDownloadDialog />
            <SettingsDialog />
            <TransitionPicker />
            <EraseDialog />
      <DrawDialog />
      <ConfirmDialog />
      <CollageDialog />
      <RetouchDialog />
      <CutoutDialog />
      <AutoEditDialog />
      <CoverDialog />
      <LiquifyDialog />
            <SuggestionsDialog />
            <Toast />
          </>
        }
      />
    );

  return (
    <div className={`app ${photo ? 'photo' : ''} ${cinema ? 'cinema' : ''}`} style={{ ['--timeline-h' as string]: `${layout.timelineH}px` }}>
      <TopBar onExport={() => requestExport({})} />
      <ProjectBar />
      <div className="workspace" style={{ gridTemplateColumns: cols }}>
        {photo ? <PhotoRail /> : <LeftPanel />}
        <div className="vsplit" title="Arrastra para cambiar el tamaño (doble clic: ocultar / mostrar)" onPointerDown={resizeLeft} onDoubleClick={() => layout.set({ leftOpen: !layout.leftOpen })}>
          {!layout.leftOpen && <button className="vsplit-tab left" title="Mostrar panel" onPointerDown={(e) => e.stopPropagation()} onClick={() => layout.set({ leftOpen: true })}>›</button>}
        </div>
        <Preview />
        <div className="vsplit" title="Arrastra para cambiar el tamaño (doble clic: ocultar / mostrar)" onPointerDown={resizeRight} onDoubleClick={() => layout.set({ rightOpen: !layout.rightOpen })}>
          {!layout.rightOpen && <button className="vsplit-tab right" title="Mostrar panel" onPointerDown={(e) => e.stopPropagation()} onClick={() => layout.set({ rightOpen: true })}>‹</button>}
        </div>
        {layout.rightOpen ? photo ? <PhotoSidebar /> : <Inspector /> : <div />}
      </div>
      {!photo && (
        <>
          <div className="splitter" title="Arrastra para cambiar la altura de la línea de tiempo" onPointerDown={resizeTimeline} />
          <Timeline />
        </>
      )}
      {exportRequest && <ExportDialog clipId={exportRequest.clipId} clipIds={exportRequest.clipIds} onClose={() => requestExport(null)} />}
      <PasteAttributes />
      <ExportJobs />
      <LicensesDialog />
      <AboutDialog />
      <UrlDownloadDialog />
      <SettingsDialog />
      <TransitionPicker />
      <EraseDialog />
      <DrawDialog />
      <ConfirmDialog />
      <CollageDialog />
      <RetouchDialog />
      <CutoutDialog />
      <AutoEditDialog />
      <CoverDialog />
      <LiquifyDialog />
      <SuggestionsDialog />
      <HomeScreen />
      <Toast />
    </div>
  );
}
