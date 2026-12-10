import { Blend, Bot, Captions, Languages, Film, Music, PanelLeftClose, PanelLeftOpen, Sticker, Type } from 'lucide-react';
import { useLayout } from '../store/layout';
import { usePhotoMode } from '../lib/photoMode';
import MediaPanel from './MediaPanel';
import AudioPanel from './AudioPanel';
import StickersPanel from './StickersPanel';
import TextPanel from './TextPanel';
import CaptionsPanel from './CaptionsPanel';
import TransitionsPanel from './TransitionsPanel';
import TranslateVideo from './TranslateVideo';
import AiToolsPanel from './AiToolsPanel';

const TABS = [
  { id: 'media', label: 'Multimedia', icon: Film },
  { id: 'tools', label: 'Herramientas IA', icon: Bot },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'text', label: 'Texto', icon: Type },
  { id: 'stickers', label: 'Stickers', icon: Sticker },
  { id: 'captions', label: 'Subtítulos', icon: Captions },
  { id: 'translate', label: 'Traductor', icon: Languages },
  { id: 'transitions', label: 'Transiciones', icon: Blend },
] as const;

/** what a photo can use: pictures to put on it, texts, stickers (no audio, captions or transitions) */
const PHOTO_TABS = new Set(['media', 'text', 'stickers']);

export default function LeftPanel({ sheet = false }: { sheet?: boolean }) {
  const photo = usePhotoMode();
  const tab0 = useLayout((s) => s.leftTab);
  const tab = photo && !PHOTO_TABS.has(tab0) ? 'text' : tab0;
  const setTab = (t: (typeof TABS)[number]['id']) => useLayout.getState().set({ leftTab: t });
  const open = useLayout((s) => s.leftOpen) || sheet;
  const setLayout = useLayout((s) => s.set);
  if (sheet)
    return (
      <div className="left-content sheet-content">
        {tab === 'media' && <MediaPanel />}
        {tab === 'audio' && <AudioPanel />}
        {tab === 'text' && <TextPanel />}
        {tab === 'stickers' && <StickersPanel />}
        {tab === 'captions' && <CaptionsPanel />}
        {tab === 'transitions' && <TransitionsPanel />}
        {tab === 'translate' && <TranslateVideo />}
        {tab === 'tools' && <AiToolsPanel />}
      </div>
    );
  return (
    <aside className={`panel left ${open ? '' : 'collapsed'}`}>
      <nav className="left-tabs">
        {TABS.filter((t) => !photo || PHOTO_TABS.has(t.id)).map((t) => (
          <button
            key={t.id}
            className={`left-tab ${open && tab === t.id ? 'active' : ''}`}
            data-left-tab={t.id}
            title={open && tab === t.id ? 'Clic otra vez para ocultar el panel' : t.label}
            onClick={() => {
              // clicking the open tab again hides the panel, to give the preview more room
              if (open && tab === t.id) setLayout({ leftOpen: false });
              else {
                setTab(t.id);
                setLayout({ leftOpen: true });
              }
            }}
          >
            <t.icon size={20} />
            {photo && t.id === 'media' ? 'Fotos' : t.label}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button className="left-tab" title={open ? 'Ocultar panel' : 'Mostrar panel'} onClick={() => setLayout({ leftOpen: !open })}>
          {open ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
        </button>
      </nav>
      <div className="left-content" hidden={!open}>
        {tab === 'media' && <MediaPanel />}
        {tab === 'audio' && <AudioPanel />}
        {tab === 'text' && <TextPanel />}
        {tab === 'stickers' && <StickersPanel />}
        {tab === 'captions' && <CaptionsPanel />}
        {tab === 'transitions' && <TransitionsPanel />}
        {tab === 'translate' && <TranslateVideo />}
        {tab === 'tools' && <AiToolsPanel />}
      </div>
    </aside>
  );
}
