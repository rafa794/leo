import { useEffect, useState } from 'react';
import { Coffee, Film, Globe, ImagePlus, Images, LayoutGrid, Settings, Trash2 } from 'lucide-react';
import { openSettings } from '../components/SettingsDialog';
import { deleteProject, listProjects, onProjectChange, type ProjectSummary } from '../lib/project';
import { openAbout } from '../components/AboutDialog';
import { openLanguagePicker } from '../components/LanguagePicker';
import { getLang } from '../i18n';

/** Phone start screen: a big "new project" button and your projects, like mobile editors. */
export default function MobileHome({
  onNew,
  onNewPhoto,
  onOpen,
  onCollage,
  onBatch,
}: {
  onNew: () => void;
  onNewPhoto: () => void;
  onOpen: (id: string) => void;
  onCollage: () => void;
  onBatch: () => void;
}) {
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  useEffect(() => {
    const load = () => listProjects().then((l) => setList(l.filter((p) => p.clips > 0)));
    load();
    return onProjectChange(load);
  }, []);
  const when = (t: number) => new Date(t).toLocaleDateString(getLang(), { day: 'numeric', month: 'short', year: 'numeric' });

  return (
    <div className="m-home">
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
      <div className="m-mini-row">
        <button className="home-mini-card" data-start="collage" onClick={onCollage}>
          <LayoutGrid size={18} /> Collage
        </button>
        <button className="home-mini-card" data-start="batch" onClick={onBatch}>
          <Images size={18} /> Editar en lote
        </button>
      </div>
      <h3 className="m-home-h">Proyectos</h3>
      {list && !list.length && <p className="hint m-home-empty">Aquí aparecerán tus proyectos. Se guardan solos mientras editas.</p>}
      <div className="m-projects">
        {list?.map((p) => (
          <div key={p.id} className="m-project" onClick={() => onOpen(p.id)}>
            <div className="cover">{p.cover ? <img src={p.cover} alt="" /> : null}</div>
            <div className="info">
              <b translate="no">{p.name}</b>
              <span className="hint">
                {p.photo ? <span className="photo-badge">Foto</span> : null} {when(p.updatedAt)}
                {p.photo ? '' : ` · ${p.clips} clips`}
              </span>
            </div>
            <button
              className="icon-btn"
              title="Borrar proyecto"
              onClick={(e) => {
                e.stopPropagation();
                if (confirm(`¿Borrar «${p.name}»? No se puede deshacer. (Tus vídeos originales no se borran.)`)) void deleteProject(p.id).then(() => setList((l) => l?.filter((x) => x.id !== p.id) ?? null));
              }}
            >
              <Trash2 size={17} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
