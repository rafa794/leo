import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, ChevronRight, Coffee, Film, Globe, ImagePlus, LayoutGrid, Plus, Settings, Trash2, X } from 'lucide-react';
import { askConfirm, useMultiSelect } from '../components/ConfirmDialog';
import { openSettings } from '../components/SettingsDialog';
import { deleteProject, listProjects, onProjectChange, type ProjectSummary } from '../lib/project';
import { openAbout } from '../components/AboutDialog';
import { openLanguagePicker } from '../components/LanguagePicker';
import { getLang } from '../i18n';
import { buzz } from '../components/Preview';
import ShortcutRow from '../components/ShortcutRow';
import IosInstallHint from './IosInstallHint';
import type { ShortcutId } from '../lib/homeShortcuts';

/** Phone start screen: a big "new project" button and your projects, like mobile editors. */
export default function MobileHome({
  onNew,
  onNewPhoto,
  onOpen,
  onCollage,
  onBatch,
  onShortcut,
}: {
  onNew: () => void;
  onNewPhoto: () => void;
  onOpen: (id: string, p?: ProjectSummary) => void;
  onCollage: () => void;
  onBatch: () => void;
  onShortcut: (id: ShortcutId) => void;
}) {
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  useEffect(() => {
    const load = () => listProjects().then((l) => setList(l.filter((p) => p.clips > 0)));
    load();
    return onProjectChange(load);
  }, []);
  const ms = useMultiSelect();
  const removeMany = async (ids: string[]) => {
    const one = ids.length === 1 ? list?.find((p) => p.id === ids[0]) : undefined;
    const ok = await askConfirm({
      title: one ? `¿Borrar «${one.name}»?` : `¿Borrar ${ids.length} proyectos?`,
      message: 'No se puede deshacer. Tus vídeos y fotos originales no se borran.',
      ok: 'Borrar',
      danger: true,
    });
    if (!ok) return;
    for (const id of ids) await deleteProject(id);
    setList((l) => l?.filter((x) => !ids.includes(x.id)) ?? null);
    ms.setSel(null);
  };
  const when = (t: number) => new Date(t).toLocaleDateString(getLang(), { day: 'numeric', month: 'short', year: 'numeric' });

  // Rafa 23 dic 2026 (canvas «Leo · Propuesta de diseño móvil»): the home only offers Vídeo · Foto · Collage as rows;
  // the projects live inside each one (a grid with «Nuevo …» first). Nothing of that kind yet → straight to new, like InShot.
  const [inside, setInside] = useState<'video' | 'photo' | null>(null);
  // pinch the grid like the phone's gallery: apart = bigger (fewer columns), together = smaller (Rafa, 23 Dec 2026)
  const [cols, setCols] = useState(() => Math.min(5, Math.max(1, Number(localStorage.getItem('orion.homeCols')) || 2)));
  useEffect(() => localStorage.setItem('orion.homeCols', String(cols)), [cols]);
  const pinchFrom = useRef<number | null>(null);
  const gap = (t: React.TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const pinch = {
    onTouchStart: (e: React.TouchEvent) => void (e.touches.length === 2 && (pinchFrom.current = gap(e.touches))),
    onTouchMove: (e: React.TouchEvent) => {
      if (e.touches.length !== 2 || pinchFrom.current == null) return;
      const k = gap(e.touches) / pinchFrom.current;
      if (k > 1.35 || k < 0.74) {
        setCols((c) => Math.min(5, Math.max(1, c + (k > 1 ? -1 : 1))));
        pinchFrom.current = gap(e.touches); // one step per stretch, keep pinching for more
        buzz();
      }
    },
    onTouchEnd: () => void (pinchFrom.current = null),
  };
  const videos = list?.filter((p) => !p.photo) ?? [];
  const photos = list?.filter((p) => p.photo) ?? [];
  const count = (n: number) => (n === 1 ? '1 proyecto' : n ? `${n} proyectos` : 'Empieza uno');
  const top = (
    <header className="m-home-top">
      {inside ? (
        <button className="icon-btn" title="Volver" onClick={() => (setInside(null), ms.setSel(null))}>
          <ArrowLeft size={22} />
        </button>
      ) : (
        <img className="m-leo-face" src="./leo-face.svg" alt="" draggable={false} />
      )}
      <b className="m-wordmark">{inside === 'video' ? 'Vídeos' : inside === 'photo' ? 'Fotos' : 'Leo'}</b>
      <span className="spacer" />
      {!inside && (
        <>
          <button className="icon-btn settings-btn" title="Configuración" onClick={() => openSettings()}>
            <Settings size={20} />
          </button>
          <button className="icon-btn" title="Idioma · Language" onClick={() => openLanguagePicker()}>
            <Globe size={20} />
          </button>
          <button className="icon-btn m-coffee" title="Invítame a un café" onClick={() => openAbout()}>
            <Coffee size={20} />
          </button>
        </>
      )}
    </header>
  );
  if (!inside)
    return (
      <div className="m-home">
        <IosInstallHint />
        {top}
        <div className="m-home-rows">
          <button className="m-new m-home-row" data-start="video" onClick={() => (videos.length ? setInside('video') : onNew())}>
            <span className="m-new-icon">
              <Film size={26} />
            </span>
            <span className="m-row-text">
              <b>Vídeo</b>
              <span className="hint">{count(videos.length)}</span>
            </span>
            <ChevronRight size={20} className="m-row-go" />
          </button>
          <button className="m-new m-home-row photo" data-start="photo" onClick={() => (photos.length ? setInside('photo') : onNewPhoto())}>
            <span className="m-new-icon">
              <ImagePlus size={26} />
            </span>
            <span className="m-row-text">
              <b>Foto</b>
              <span className="hint">{count(photos.length)}</span>
            </span>
            <ChevronRight size={20} className="m-row-go" />
          </button>
          <button className="m-new m-home-row" data-start="collage" onClick={onCollage}>
            <span className="m-new-icon">
              <LayoutGrid size={26} />
            </span>
            <span className="m-row-text">
              <b>Collage</b>
              <span className="hint">Varias fotos en una</span>
            </span>
            <ChevronRight size={20} className="m-row-go" />
          </button>
        </div>
        <h3 className="m-home-h">Atajos</h3>
        <ShortcutRow onPick={onShortcut} onCollage={onCollage} onBatch={onBatch} />
      </div>
    );
  const shown = inside === 'video' ? videos : photos;
  return (
    <div className="m-home">
      {top}
      {ms.active && (
        // several projects picked (long press): how many, all, delete, done
        <div className="m-select-bar">
          <button className="icon-btn" title="Cancelar" onClick={() => ms.setSel(null)}>
            <X size={20} />
          </button>
          <b>{ms.sel!.size === 1 ? `1 seleccionado` : `${ms.sel!.size} seleccionados`}</b>
          <span className="spacer" />
          <button className="icon-btn" title="Seleccionar todo" onClick={() => ms.setSel(new Set(shown.map((p) => p.id)))}>
            <CheckCheck size={20} />
          </button>
          <button className="icon-btn danger" title="Borrar" data-testid="delete-selected" onClick={() => void removeMany([...ms.sel!])}>
            <Trash2 size={20} />
          </button>
        </div>
      )}
      <div className={`m-pgrid c${cols} ${ms.active ? 'selecting' : ''}`} style={{ '--cols': cols } as React.CSSProperties} {...pinch}>
        <button className="m-pnew" data-start={inside === 'photo' ? 'photo' : 'video'} onClick={inside === 'photo' ? onNewPhoto : onNew}>
          <Plus size={32} />
          <b>{inside === 'photo' ? 'Nueva foto' : 'Nuevo vídeo'}</b>
        </button>
        {shown.map((p) => (
          <div key={p.id} className={`m-pcell ${ms.sel?.has(p.id) ? 'picked' : ''}`} {...ms.bind(p.id, () => onOpen(p.id, p))}>
            <div className="cover">
              {p.cover ? <img src={p.cover} alt="" draggable={false} /> : null}
              {ms.active && <span className="pick-dot">{ms.sel?.has(p.id) && <Check size={14} />}</span>}
            </div>
            <b translate="no">{p.name}</b>
            <span className="hint">{when(p.updatedAt)}{p.photo ? '' : ` · ${p.clips} clips`}</span>
          </div>
        ))}
      </div>
      <p className="hint m-home-empty">Mantén pulsado un proyecto para elegir varios y borrarlos.</p>
    </div>
  );
}
