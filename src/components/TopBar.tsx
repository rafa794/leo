import { useOpenToolSteps } from '../lib/backButton';
import JobsPill from './JobsPill';
import { useLayoutEffect, useRef, useState } from 'react';
import { ReframePanel } from './VideoTools';
import { Coffee, Download, Globe, House, Proportions, Redo2, Settings, Undo2 } from 'lucide-react';
import { openHome } from './HomeScreen';
import { saveNow } from '../lib/project';
import { openSettings } from './SettingsDialog';
import { openLanguagePicker } from './LanguagePicker';
import { useLang } from '../i18n';
import { useCompact } from '../store/layout';
import { openAbout } from './AboutDialog';
import { useEditor } from '../store/editor';
import { markFormatChosen, originalSize } from '../lib/autoFormat';

export const FORMATS = [
  { label: '16:9 · YouTube', w: 1920, h: 1080 },
  { label: '9:16 · TikTok / Reels / Shorts', w: 1080, h: 1920 },
  { label: '1:1 · Instagram', w: 1080, h: 1080 },
  { label: '4:5 · Instagram feed', w: 1080, h: 1350 },
];

export default function TopBar({ onExport }: { onExport: () => void }) {
  const [reframeOpen, setReframeOpen] = useState(false);
  const lang = useLang();
  const compact = useCompact(); // phone: short format names so the bar fits
  const settings = useEditor((s) => s.settings);
  const setSettings = useEditor((s) => s.setSettings);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const hasClips = useEditor((s) => s.clips.length > 0);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const toolSteps = useOpenToolSteps(); // a tool with steps is open: these are its ↶ ↷ (like ⌘Z)
  useEditor((s) => s.clips); // the original size depends on the first video
  const orig = originalSize();
  const isOrig = !!orig && orig.width === settings.width && orig.height === settings.height;
  const preset = FORMATS.findIndex((f) => f.w === settings.width && f.h === settings.height);
  const current = isOrig ? -2 : preset;

  // The project name / "Proyectos" sit centred over the bar (ProjectBar): they must end where these buttons start,
  // whatever their width (language, buttons added later…). A fixed reserve once hid the Configuración gear.
  const head = useRef<HTMLElement>(null);
  const firstRight = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const h = head.current;
    const b = firstRight.current;
    if (!h || !b) return;
    const measure = () => {
      const right = Math.ceil(h.getBoundingClientRect().right - b.getBoundingClientRect().left + 12);
      document.documentElement.style.setProperty('--topbar-right', `${right}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(h);
    for (const el of Array.from(h.children)) ro.observe(el);
    return () => ro.disconnect();
  }, [compact]);

  return (
    <header className="topbar" ref={head}>
      <div className="logo">
        <img className="logo-face" src="./leo-face.svg" alt="" draggable={false} /> Leo
      </div>
      <div className="row" style={{ flex: 'none', gap: 2, marginLeft: 12 }}>
        {!compact && (
          <button className="icon-btn" title="Inicio: editar otro vídeo o foto, tus proyectos" data-testid="go-home" onClick={() => void saveNow().finally(openHome)}>
            <House size={17} />
          </button>
        )}
        <button className="icon-btn" title="Deshacer (⌘Z)" disabled={toolSteps ? !toolSteps.can : !canUndo} onClick={() => (toolSteps ? toolSteps.undo() : undo())}>
          <Undo2 size={17} />
        </button>
        <button className="icon-btn" title="Rehacer (⇧⌘Z)" disabled={toolSteps ? !toolSteps.canRedo : !canRedo} onClick={() => (toolSteps ? toolSteps.redo() : redo())}>
          <Redo2 size={17} />
        </button>
      </div>
      <div className="spacer" />
      <button ref={firstRight} className="icon-btn settings-btn" title="Configuración (⌘,)" onClick={() => openSettings()}>
        <Settings size={16} />
      </button>
      <button className="icon-btn lang-btn" title="Idioma · Language" onClick={() => openLanguagePicker()}>
        <Globe size={16} />
        <span translate="no">{lang.toUpperCase()}</span>
      </button>
      <span className="hint">Formato</span>
      <select
        className="input"
        value={current}
        onChange={(e) => {
          markFormatChosen();
          const v = Number(e.target.value);
          if (v === -2 && orig) return setSettings({ width: orig.width, height: orig.height });
          const f = FORMATS[v];
          if (f) setSettings({ width: f.w, height: f.h });
        }}
      >
        {orig && <option value={-2}>{compact ? 'Original' : settings.mode === 'photo' ? `Original de la foto · ${orig.width}×${orig.height}` : `Original del vídeo · ${orig.width}×${orig.height}`}</option>}
        {current === -1 && <option value={-1}>{compact ? `${settings.width}×${settings.height}` : `Personalizado · ${settings.width}×${settings.height}`}</option>}
        {FORMATS.map((f, i) => (
          <option key={f.label} value={i}>
            {compact ? f.label.split(' · ')[0] : f.label}
          </option>
        ))}
      </select>
      {settings.mode !== 'photo' && hasClips && (
        <div className="reframe-pop-wrap">
          <button className="icon-btn" title="Reencuadre automático (9:16, 1:1, 4:5) siguiendo a las personas y al balón" data-testid="reframe-btn" onClick={() => setReframeOpen(!reframeOpen)}>
            <Proportions size={16} />
          </button>
          {reframeOpen && (
            <div className="reframe-pop" onPointerLeave={() => setReframeOpen(false)}>
              <b>Reencuadre automático</b>
              <ReframePanel />
            </div>
          )}
        </div>
      )}
      <button className="coffee-btn" title="Leo es gratis. Si te ayuda, invítame a un café" onClick={() => openAbout()}>
        <Coffee size={15} />
        <span>Invítame a un café</span>
      </button>
      <JobsPill />
      <button className="btn primary top-export" onClick={onExport} disabled={!hasClips} title="Exportar">
        {/* phones: the icon alone (the word was cut by the format menu next to it, Rafa 26 Dec) */}
        <Download size={16} /> <span className="export-word">Exportar</span>
      </button>
    </header>
  );
}
