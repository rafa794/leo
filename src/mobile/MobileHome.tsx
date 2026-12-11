import { useEffect, useState } from 'react';
import { Check, CheckCheck, Coffee, Film, Globe, ImagePlus, Settings, Trash2, X } from 'lucide-react';
import { askConfirm, useMultiSelect } from '../components/ConfirmDialog';
import { openSettings } from '../components/SettingsDialog';
import { deleteProject, listProjects, onProjectChange, type ProjectSummary } from '../lib/project';
import { openAbout } from '../components/AboutDialog';
import { openLanguagePicker } from '../components/LanguagePicker';
import { getLang } from '../i18n';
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
  onOpen: (id: string) => void;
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

  return (
    <div className="m-home">
      <IosInstallHint />
      <header className="m-home-top">
        <div className="logo">
          <div className="logo-dot">◆</div> Leo
        </div>
        <span className="spacer" />
        <button className="icon-btn settings-btn" title="Configuración" onClick={() => openSettings()}>
          <Settings size={20} />
        </button>
        <button className="icon-btn" title="Idioma · Language" onClick={() => openLanguagePicker()}>
          <Globe size={20} />
        </button>
        <button className="icon-btn m-coffee" title="Invítame a un café" onClick={() => openAbout()}>
          <Coffee size={20} />
        </button>
      </header>
      {/* like InShot: pick what to edit */}
      <div className="m-new-row">
        <button className="m-new" data-start="video" onClick={onNew}>
          <span className="m-new-icon">
            <Film size={26} />
          </span>
          <b>Editar vídeo</b>
          <span className="hint">Vídeos, fotos y música en una línea de tiempo</span>
        </button>
        <button className="m-new photo" data-start="photo" onClick={onNewPhoto}>
          <span className="m-new-icon">
            <ImagePlus size={26} />
          </span>
          <b>Editar foto</b>
          <span className="hint">Recorta, ajusta, filtros, textos, stickers e IA</span>
        </button>
      </div>
      <ShortcutRow onPick={onShortcut} onCollage={onCollage} onBatch={onBatch} />
      {ms.active ? (
        // several projects picked (long press): how many, all, delete, done
        <div className="m-select-bar">
          <button className="icon-btn" title="Cancelar" onClick={() => ms.setSel(null)}>
            <X size={20} />
          </button>
          <b>{ms.sel!.size === 1 ? `1 seleccionado` : `${ms.sel!.size} seleccionados`}</b>
          <span className="spacer" />
          <button className="icon-btn" title="Seleccionar todo" onClick={() => ms.setSel(new Set(list?.map((p) => p.id)))}>
            <CheckCheck size={20} />
          </button>
          <button className="icon-btn danger" title="Borrar" data-testid="delete-selected" onClick={() => void removeMany([...ms.sel!])}>
            <Trash2 size={20} />
          </button>
        </div>
      ) : (
        <h3 className="m-home-h">Proyectos</h3>
      )}
      {list && !list.length && <p className="hint m-home-empty">Aquí aparecerán tus proyectos. Se guardan solos mientras editas.</p>}
      <div className={`m-projects ${ms.active ? 'selecting' : ''}`}>
        {list?.map((p) => (
          <div key={p.id} className={`m-project ${ms.sel?.has(p.id) ? 'picked' : ''}`} {...ms.bind(p.id, () => onOpen(p.id))}>
            <div className="cover">
              {p.cover ? <img src={p.cover} alt="" draggable={false} /> : null}
              {ms.active && <span className="pick-dot">{ms.sel?.has(p.id) && <Check size={14} />}</span>}
            </div>
            <div className="info">
              <b translate="no">{p.name}</b>
              <span className="hint">
                {p.photo ? <span className="photo-badge">Foto</span> : null} {when(p.updatedAt)}
                {p.photo ? '' : ` · ${p.clips} clips`}
              </span>
            </div>
            {!ms.active && (
              <button
                className="icon-btn"
                title="Borrar proyecto"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  void removeMany([p.id]);
                }}
              >
                <Trash2 size={17} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
