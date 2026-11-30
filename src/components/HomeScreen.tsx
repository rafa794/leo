import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { ArrowRight, Coffee, Film, Globe, ImagePlus, Images, LayoutGrid, Settings, Trash2 } from 'lucide-react';
import { startCollage } from './CollageDialog';
import { startBatch } from '../lib/batch';
import { useEditor } from '../store/editor';
import { currentProject, deleteProject, listProjects, newProject, onProjectChange, openProject, type ProjectSummary } from '../lib/project';
import { newPhotoProject } from '../lib/photoMode';
import { openSettings } from './SettingsDialog';
import { openLanguagePicker } from './LanguagePicker';
import { openAbout } from './AboutDialog';
import { getLang } from '../i18n';

/**
 * Start screen (computers), outside both editors — like the language screen: "Editar vídeo" / "Editar foto" and your
 * projects. Shown every time Leo opens (the last project is loaded behind it, so "Seguir editando" is instant) and
 * from the editors' "Inicio" button. Phones have their own (mobile/MobileHome.tsx).
 */
export const useHome = create<{ open: boolean }>(() => ({ open: true }));
export const openHome = () => useHome.setState({ open: true });
const close = () => useHome.setState({ open: false });

export default function HomeScreen() {
  const open = useHome((s) => s.open);
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const load = () => listProjects().then((l) => setList(l.filter((p) => p.clips > 0)));
    load();
    return onProjectChange(load);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && currentProject() && close();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  if (!open) return null;

  const run = async (f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await f();
      close();
    } catch (e) {
      useEditor.getState().setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const editVideo = () =>
    run(async () => {
      const s = useEditor.getState();
      // an empty video project is already open: use it
      if (s.clips.length || s.media.length || s.settings.mode === 'photo') await newProject();
    });
  const editPhoto = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => {
      const f = input.files?.[0];
      if (f) void run(() => newPhotoProject(f));
    };
    input.click();
  };
  const cur = currentProject();
  const when = (t: number) => new Date(t).toLocaleDateString(getLang(), { day: 'numeric', month: 'short', year: 'numeric' });

  return (
    <div className="home-screen" data-testid="home">
      <div className="home-inner">
        <header className="home-top">
          <div className="lang-logo">
            <div className="logo-dot">◆</div> Leo
          </div>
          <span className="spacer" />
          <button className="icon-btn" title="Configuración" onClick={() => openSettings()}>
            <Settings size={18} />
          </button>
          <button className="icon-btn" title="Idioma · Language" onClick={() => openLanguagePicker()}>
            <Globe size={18} />
          </button>
          <button className="icon-btn" title="Invítame a un café" onClick={() => openAbout()}>
            <Coffee size={18} />
          </button>
        </header>
        <h1>¿Qué quieres editar?</h1>
        <p className="hint">Gratis, sin cuenta y en tu equipo: nada se sube a internet.</p>
        <div className="home-cards">
          <button className="home-card" data-start="video" disabled={busy} onClick={() => void editVideo()}>
            <span className="home-card-icon">
              <Film size={30} />
            </span>
            <b>Editar vídeo</b>
            <span>Vídeos, fotos y música en una línea de tiempo</span>
          </button>
          <button className="home-card" data-start="photo" disabled={busy} onClick={editPhoto}>
            <span className="home-card-icon">
              <ImagePlus size={30} />
            </span>
            <b>Editar foto</b>
            <span>Recorta, ajusta, filtros, textos, stickers y herramientas con IA</span>
          </button>
        </div>
        <div className="home-mini">
          <button className="home-mini-card" data-start="collage" disabled={busy} onClick={() => startCollage(close)}>
            <LayoutGrid size={18} /> Collage
          </button>
          <button className="home-mini-card" data-start="batch" disabled={busy} onClick={() => startBatch(close)}>
            <Images size={18} /> Editar en lote
          </button>
        </div>
        {list && list.length > 0 && (
          <>
            <h3 className="home-h">Tus proyectos</h3>
            <div className="home-projects">
              {list.map((p) => (
                <div
                  key={p.id}
                  className={`home-project ${p.id === cur?.id ? 'current' : ''}`}
                  data-testid={p.id === cur?.id ? 'home-continue' : undefined}
                  onClick={() => void run(() => (p.id === cur?.id ? Promise.resolve() : openProject(p.id)))}
                >
                  <div className="cover">
                    {p.cover ? <img src={p.cover} alt="" /> : null}
                    {p.id === cur?.id && (
                      <span className="home-continue">
                        Seguir editando <ArrowRight size={13} />
                      </span>
                    )}
                  </div>
                  <div className="info">
                    <b translate="no">{p.name}</b>
                    <span className="hint">
                      <span className={p.photo ? 'photo-badge' : 'video-badge'}>{p.photo ? 'Foto' : 'Vídeo'}</span> {when(p.updatedAt)}
                    </span>
                  </div>
                  <button
                    className="icon-btn sm home-del"
                    title="Borrar proyecto"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(`¿Borrar «${p.name}»? No se puede deshacer. (Tus vídeos originales no se borran.)`))
                        void deleteProject(p.id).then(async () => {
                          if (p.id === cur?.id) await newProject();
                          setList((l) => l?.filter((x) => x.id !== p.id) ?? null);
                        });
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
