import { AUTHOR } from '../config/author';
import { isValidElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { useCompact } from '../store/layout';
import { APP_FONTS, getAppFont, getFontLook, loadAllFonts, setAppFont, setFontLook, type FontLook } from '../lib/appFont';
import { ToolSlider } from '../mobile/Tiles';
import { ChevronRight, Trash2, X } from 'lucide-react';
import { DEFAULT_PREFS, resetPrefs, setPrefs, usePrefs, type Prefs } from '../store/prefs';
import { EXPORT_FPS } from '../lib/fps';
import { LANGS, useLang } from '../i18n';
import { openLanguagePicker } from './LanguagePicker';
import { isNative } from '../lib/platform';
import { clearEngineNotes, engineNotes } from '../lib/engineLog';
import { clearScrubCache, scrubCacheBytes } from '../lib/scrubCache';
import { useDeviceTier } from '../lib/deviceTier';
import { THEMES } from '../lib/themes';
import { useEditor } from '../store/editor';
import { deleteProxies, needsProxy, proxiesSize, setProjectProxies, useProxies } from '../lib/proxies';
import { useBusy } from '../lib/busy';
import ShortcutsEditor from './ShortcutsEditor';
import Modal from './Modal';

let openFn: ((tab?: Tab) => void) | null = null;
/** Opens "Configuración" (gear button, Mac menu Leo → Configuración…, ⌘,). */
export function openSettings(tab?: 'edit' | 'keys' | 'performance' | 'storage' | 'general') {
  openFn?.(tab);
}
(window as unknown as { __orionShowSettings?: () => void }).__orionShowSettings = () => openSettings();

type Tab = 'edit' | 'keys' | 'performance' | 'storage' | 'general';
const TABS: { id: Tab; label: string }[] = [
  { id: 'edit', label: 'Editar' },
  { id: 'keys', label: 'Atajos' },
  { id: 'performance', label: 'Rendimiento' },
  { id: 'storage', label: 'Espacio' },
  { id: 'general', label: 'General' },
];

// subtitles (Whisper) and the voices of "Texto a voz" (Piper): downloaded once, kept by the browser
const MODELS_CACHES = ['transformers-cache', 'orion-voices-v1', 'orion-ai-v1']; // orion-ai-v1: LaMa, RIFE, Real-ESRGAN, MediaPipe models (lib/modelCache.ts)

function fmtBytes(b: number | null) {
  if (b === null) return '…';
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(b < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}

async function modelsBytes() {
  let total = 0;
  for (const name of MODELS_CACHES) {
    try {
      if (!(await caches.has(name))) continue;
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        const len = Number(res?.headers.get('content-length') ?? 0);
        total += len || (res ? (await res.clone().blob()).size : 0);
      }
    } catch {
      /* not available here */
    }
  }
  return total;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const compact = useCompact();
  const [explain, setExplain] = useState(false);
  if (compact) {
    // phones (Rafa 23 dic 2026): name on the left, the control on the right; the explanation is behind the name
    const inline = isValidElement(children) && children.type === Switch;
    return (
      <div className={`set-row m ${inline ? 'inline' : ''}`}>
        <button type="button" className="set-label" disabled={!hint} onClick={() => setExplain(true)}>
          {label}
        </button>
        <div className="set-ctl">{children}</div>
        {explain && hint && (
          <div className="set-explain" onClick={() => setExplain(false)}>
            <div className="set-explain-sheet" onClick={(e) => e.stopPropagation()}>
              <i className="set-explain-grip" />
              <div className="set-explain-head">
                <b>{label}</b>
                {inline && children}
              </div>
              {label === 'Imán' && (
                <div className="set-explain-art" aria-hidden="true">
                  <i className="track" />
                  <i className="ghost" />
                  <i className="clip" />
                  <i className="head" />
                  <i className="edge" />
                  <i className="ring" />
                </div>
              )}
              <p>{hint}</p>
            </div>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="set-row">
      <div className="set-label">{label}</div>
      <div className="set-ctl">
        {children}
        {hint && <div className="set-hint">{hint}</div>}
      </div>
    </div>
  );
}

/** a small landscape for the theme previews (no image file) */
const SCENE = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b3a67"/><stop offset=".55" stop-color="#f08a5d"/><stop offset="1" stop-color="#ffd79a"/></linearGradient></defs><rect width="300" height="200" fill="url(#s)"/><circle cx="210" cy="112" r="26" fill="#ffe3b0"/><path d="M0 140 L60 92 L110 130 L170 80 L240 136 L300 104 V200 H0Z" fill="#3a2a4a"/><path d="M0 170 L80 128 L150 166 L230 126 L300 160 V200 H0Z" fill="#1d1830"/></svg>')}")`;

/**
 * Phones: Tema opens a full-screen carousel — the photo editor drawn in each theme, swiped sideways (Rafa, 23 Dec 2026).
 */
function ThemeCarousel({ current, onPick, onClose }: { current: string; onPick: (id: string) => void; onClose: () => void }) {
  const [at, setAt] = useState(Math.max(0, THEMES.findIndex((t) => t.id === current)));
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strip.current;
    if (el) el.scrollLeft = at * el.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const t = THEMES[at];
  return (
    <div className="theme-car">
      <div className="theme-car-top">
        <button className="icon-btn" title="Cerrar" onClick={onClose}>
          <X size={22} />
        </button>
        <b>Tema</b>
        <span className="spacer" />
      </div>
      <div className="theme-car-strip" ref={strip} onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}>
        {THEMES.map((th) => (
          <div key={th.id} className="theme-car-slide">
            <div className="theme-mock" style={{ ...(th.vars as React.CSSProperties), background: `${th.vars['--bg'] ?? '#0c0c0d'} ${th.vars['--pattern'] ?? ''}` }}>
              <div className="tm-bar">
                <i className="tm-back" />
                <span className="spacer" />
                <i className="tm-export" />
              </div>
              <div className="tm-photo" style={{ backgroundImage: SCENE }} />
              <div className="tm-undo"><i /><i /></div>
              <div className="tm-sheet">
                <div className="tm-grip" />
                <div className="tm-title">Ajustar</div>
                <div className="tm-slider"><span>Brillo</span><div><em /><b /></div></div>
                <div className="tm-tiles">
                  {[0, 1, 2, 3].map((k) => <span key={k} className={k === 1 ? 'on' : ''}><i /><small /></span>)}
                </div>
              </div>
              <div className="tm-tools">{[0, 1, 2, 3, 4].map((k) => <i key={k} />)}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="theme-car-foot">
        <div className="theme-car-dots">{THEMES.map((th, i) => <i key={th.id} className={i === at ? 'on' : ''} />)}</div>
        <b className="theme-car-name">{t.name}</b>
        <span className="hint">{t.light ? 'Claro' : 'Oscuro'}</span>
        <button className="cta theme-car-use" style={{ background: t.vars['--accent'], color: t.vars['--on-accent'] }} disabled={t.id === current} onClick={() => (onPick(t.id), onClose())}>
          {t.id === current ? 'Es tu tema' : 'Usar este tema'}
        </button>
      </div>
    </div>
  );
}

function FontPick() {
  const [f, setF] = useState(getAppFont());
  const [look, setLook] = useState(getFontLook());
  useEffect(() => void loadAllFonts(), []);
  const upd = (p: Partial<FontLook>) => (setFontLook(p), setLook(getFontLook()));
  const WEIGHTS: Record<number, string> = { 300: 'Fina', 400: 'Normal', 500: 'Media', 600: 'Semi', 700: 'Negrita' };
  return (
    <div className="font-pick">
      <div className="font-grid">
        {APP_FONTS.map((x) => (
          <button key={x.id} className={`font-card ${f === x.id ? 'active' : ''}`} style={{ fontFamily: `${x.css}, system-ui` }} onClick={() => (setAppFont(x.id), setF(x.id))}>
            <b>Aa</b>
            <span>{x.name}</span>
          </button>
        ))}
      </div>
      <ToolSlider label="Tamaño" value={look.size} shown={`${look.size} %`} min={85} max={130} reset={100} onChange={(v) => upd({ size: Math.round(v) })} />
      <ToolSlider label="Grosor" value={look.weight} shown={WEIGHTS[look.weight] ?? String(look.weight)} min={300} max={700} step={100} reset={400} onChange={(v) => upd({ weight: v })} />
      <ToolSlider label="Espaciado" value={look.spacing} shown={look.spacing > 0 ? `+${look.spacing}` : String(look.spacing)} min={-4} max={8} reset={0} onChange={(v) => upd({ spacing: v })} />
    </div>
  );
}

function Switch({ on, onChange, id }: { on: boolean; onChange: (v: boolean) => void; id: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`set-switch ${on ? 'on' : ''}`} data-pref={id} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

/** Rendimiento: the last times something didn't use the phone's fast engine, and why (lib/engineLog.ts). */
function SlowPathList() {
  const [notes, setNotes] = useState(() => engineNotes().filter((n) => n.engine !== 'gpu').reverse());
  return (
    <Row label="Lo que fue por el camino lento" hint="Exportaciones que no pudieron usar el motor rápido del móvil, y por qué. Sirve para saber qué mejorar: no tienes que hacer nada.">
      {notes.length ? (
        <span className="set-inline">
          <button className="icon-btn" title="Borrar la lista" onClick={() => (clearEngineNotes(), setNotes([]))}>
            <Trash2 size={16} />
          </button>
        </span>
      ) : (
        <span className="hint">Todo fue por el motor rápido.</span>
      )}
      {notes.length > 0 && (
        <ul className="set-slow" data-testid="slow-path">
          {notes.slice(0, 20).map((n) => (
            <li key={n.at}>
              <b>{new Date(n.at).toLocaleString()}</b> · {n.reason}
            </li>
          ))}
        </ul>
      )}
    </Row>
  );
}

function NumberBox({ value, min, max, step = 1, unit, id, onChange }: { value: number; min: number; max: number; step?: number; unit: string; id: string; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text.replace(',', '.'));
    if (isFinite(v)) onChange(Math.min(max, Math.max(min, Math.round(v / step) * step)));
    else setText(String(value));
  };
  return (
    <span className="set-num">
      <input className="input" inputMode="decimal" data-pref={id} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />
      <span>{unit}</span>
    </span>
  );
}

function Choice<T extends string | number>({ value, options, id, onChange }: { value: T; options: { v: T; label: string }[]; id: string; onChange: (v: T) => void }) {
  return (
    <div className="set-seg" data-pref={id}>
      {options.map((o) => (
        <button key={String(o.v)} type="button" className={o.v === value ? 'active' : ''} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** "Configuración": the app's own settings, the same on computers, the web and phones. Changes apply at once. */
export default function SettingsDialog() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('edit');
  const p = usePrefs();
  const lang = useLang();
  const [carousel, setCarousel] = useState(false);
  const curTheme = THEMES.find((t) => t.id === p.theme);
  const [sizes, setSizes] = useState<{ models: number | null; total: number | null; scrub?: number | null; proxies?: number | null; render?: number | null }>({ models: null, total: null, scrub: null });
  const proxiesOn = useEditor((s) => s.settings.proxies !== false);
  const proxyCount = useEditor((s) => s.media.filter(needsProxy).length);
  const proxyDone = Object.keys(useProxies((s) => s.urls)).length;
  const proxyBusy = useBusy((s) => s.tasks.some((t) => t.id.startsWith('proxy-')));

  useEffect(() => {
    openFn = (t) => {
      if (t) setTab(t);
      setOpen(true);
    };
    return () => {
      openFn = null;
    };
  }, []);

  // what "Automática" measured on this device (lib/deviceTier.ts)
  const dt = useDeviceTier();
  const best = dt.measures.uhd ?? dt.measures.qhd ?? dt.measures.hd;
  const cls = dt.measures.uhd ? '4K' : dt.measures.qhd ? '2K' : 'HD';
  // computers: Automática is always the full quality (preview, fast drags and their picture cache)
  const computer = !(window.matchMedia?.('(pointer: coarse)').matches ?? false);
  const tierNote = computer
    ? 'Automática: en ordenador la vista previa usa siempre la máxima calidad, también al arrastrar rápido.'
    : !best
    ? ''
    : dt.tier === 'high'
      ? `Automática: este dispositivo decodifica ${best.fps} fotogramas por segundo con tus vídeos ${cls}, así que usa la calidad alta.`
      : dt.tier === 'low'
        ? `Automática: este dispositivo decodifica ${best.fps} fotogramas por segundo con tus vídeos ${cls}, así que usa una calidad más baja para ir fluido.`
        : `Automática: este dispositivo decodifica ${best.fps} fotogramas por segundo con tus vídeos ${cls}, así que usa la calidad media.`;
  const measure = () => {
    void modelsBytes().then((b) => setSizes((s) => ({ ...s, models: b })));
    void scrubCacheBytes().then((b) => setSizes((s) => ({ ...s, scrub: b })));
    void proxiesSize().then((b) => setSizes((s) => ({ ...s, proxies: b })));
    if (isNative) void import('../lib/nativeExport').then((m) => m.previewRenderSize()).then((b) => setSizes((s) => ({ ...s, render: b })));
    void (navigator.storage?.estimate?.() ?? Promise.resolve({ usage: 0 })).then((e) => setSizes((s) => ({ ...s, total: e.usage ?? 0 })));
  };
  useEffect(() => {
    if (open && (tab === 'storage' || tab === 'performance')) measure();
  }, [open, tab]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;

  const set = (patch: Partial<Prefs>) => setPrefs(patch);
  const touch = matchMedia('(pointer: coarse)').matches;
  const compact = touch || matchMedia('(max-width: 820px)').matches;

  return (
    <Modal onClose={() => setOpen(false)} backClass="settings-back" className="settings" role="dialog" label="Configuración" title="Configuración">
      <div className="set-tabs">
        {TABS.filter((t) => !(compact && t.id === 'keys')).map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} data-tab={t.id} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="set-body">
        {tab === 'edit' && (
          <>
            <Row label="Imán" hint="Al recortar o mover, los bordes se pegan a la aguja y a los bordes de otros clips.">
              <Switch id="magnet" on={p.magnet} onChange={(v) => set({ magnet: v })} />
            </Row>
            <Row label="Mostrar lazos de regalo" hint="Un lazo pequeño en las herramientas que en otros editores son de pago.">
              <Switch id="giftBows" on={p.giftBows} onChange={(v) => set({ giftBows: v })} />
            </Row>
            <Row label="Leo en las esperas largas" hint="Si algo tarda más de unos segundos, Leo corre abajo y salta cuando lo tocas.">
              <Switch id="leoGame" on={p.leoGame} onChange={(v) => set({ leoGame: v })} />
            </Row>
            {(touch || isNative) && (
              <Row label="Vibrar" hint="Una vibración muy corta al tocar un botón y cuando algo se pega (a la aguja o al valor normal de una barra).">
                <Switch id="vibrate" on={p.vibrate} onChange={(v) => set({ vibrate: v })} />
              </Row>
            )}
            <Row label="Reproducir el audio al mover la aguja" hint="Oyes el sonido mientras arrastras el cursor de reproducción.">
              <Switch id="scrubAudio" on={p.scrubAudio} onChange={(v) => set({ scrubAudio: v })} />
            </Row>
            {!touch && (
              <Row label="Avanzar o retroceder (⇧ + ← →)" hint="Con Mayúsculas y las flechas, la aguja salta estos fotogramas.">
                <NumberBox id="jumpFrames" value={p.jumpFrames} min={1} max={300} unit="fotogramas" onChange={(v) => set({ jumpFrames: v })} />
              </Row>
            )}
            <Row label="Duración de las fotos" hint="Lo que dura una foto al añadirla. Luego puedes alargarla o acortarla.">
              <NumberBox id="imageSeconds" value={p.imageSeconds} min={0.5} max={60} step={0.5} unit="s" onChange={(v) => set({ imageSeconds: v })} />
            </Row>
            <Row label="Quitar silencios · sensibilidad" hint="Más alto = más partes cuentan como silencio. En el móvil, «Suave» y «Agresivo» parten de aquí.">
              <NumberBox id="silenceSensitivity" value={Math.round(p.silenceSensitivity * 100)} min={0} max={100} step={5} unit="%" onChange={(v) => set({ silenceSensitivity: v / 100 })} />
            </Row>
            <Row label="Quitar silencios · pausa mínima" hint="Solo se quitan las pausas más largas que esto.">
              <NumberBox id="silenceMinPause" value={p.silenceMinPause} min={0.2} max={3} step={0.1} unit="s" onChange={(v) => set({ silenceMinPause: v })} />
            </Row>
            <Row label="Quitar silencios · margen" hint="Aire que se deja antes y después de cada frase.">
              <NumberBox id="silencePad" value={p.silencePad} min={0} max={0.5} step={0.02} unit="s" onChange={(v) => set({ silencePad: v })} />
            </Row>
            <Row label="Código de tiempo">
              <Choice
                id="timecode"
                value={p.timecode}
                onChange={(v) => set({ timecode: v })}
                options={[
                  { v: 'auto', label: 'Automático' },
                  { v: 'seconds', label: 'MM:SS' },
                  { v: 'frames', label: 'MM:SS:fotograma' },
                ]}
              />
            </Row>
            <Row label="Fotogramas por segundo al exportar" hint="«Como tus vídeos» usa el de la grabación (recomendado).">
              <select className="input" data-pref="exportFps" value={p.exportFps} onChange={(e) => set({ exportFps: Number(e.target.value) })}>
                <option value={0}>Como tus vídeos</option>
                {EXPORT_FPS.map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Aviso al terminar de exportar" hint="Un sonido corto (y una vibración en el móvil) cuando el vídeo está listo.">
              <Switch id="exportSound" on={p.exportSound} onChange={(v) => set({ exportSound: v })} />
            </Row>
          </>
        )}

        {tab === 'keys' && <ShortcutsEditor />}

        {tab === 'performance' && (
          <>
            <Row
              label="Proxies (este proyecto)"
              hint="Copias ligeras (540p en el móvil, 720p en el ordenador) de tus vídeos pesados (4K, 60 fps o largos), hechas solas en segundo plano. Editas con ellas y la vista previa va fluida; al exportar se usan siempre los originales, con toda su calidad. Ocupan como mucho 5 GB (se borran las más antiguas); puedes quitar un vídeo concreto con clic derecho en Medios."
            >
              <Switch id="proxies" on={proxiesOn} onChange={(v) => setProjectProxies(v)} />
            </Row>
            {proxiesOn && (
              <p className="hint set-note" data-testid="proxy-note">
                {proxyCount
                  ? `${Math.min(proxyDone, proxyCount)} de ${proxyCount} vídeos grandes con proxy${proxyBusy ? ' · creando el resto en segundo plano' : ''}.`
                  : 'Ningún vídeo de este proyecto es pesado: no hacen falta proxies.'}
              </p>
            )}
            <Row label="Calidad de la vista previa" hint="Con menos calidad el visor dibuja menos píxeles y va más suave en móviles y ordenadores modestos. No cambia el vídeo exportado.">
              <Choice
                id="previewQuality"
                value={p.previewQuality}
                onChange={(v) => set({ previewQuality: v })}
                options={[
                  { v: 'auto', label: 'Automática' },
                  { v: 'high', label: 'Alta' },
                  { v: 'medium', label: 'Media' },
                  { v: 'low', label: 'Baja' },
                ]}
              />
            </Row>
            {tierNote && (
              <p className="hint set-note" data-testid="tier-note">
                {tierNote}
              </p>
            )}
            <Row label="Nitidez al ampliar" hint="Cuando un vídeo o una foto se ve más grande que su resolución (con mucho zoom, o un vídeo 720p en un proyecto 4K), se amplía con AMD FSR 1: bordes limpios y algo más de nitidez, sin esperas. Igual en la vista previa y en el vídeo exportado.">
              <Switch id="sharpZoom" on={p.sharpZoom} onChange={(v) => set({ sharpZoom: v })} />
            </Row>
            <Row label="Acelerar la exportación por hardware" hint="Usa el codificador de vídeo del equipo: mucho más rápido. Desactívalo solo si una exportación sale con fallos.">
              <Switch id="hwEncode" on={p.hwEncode} onChange={(v) => set({ hwEncode: v })} />
            </Row>
            {/* «Lo que fue por el camino lento» (SlowPathList): a developer list, off the screen (Rafa, 23 Dec 2026); the notes stay in lib/engineLog.ts */}
          </>
        )}

        {tab === 'storage' && (
          <>
            <Row label="Espacio que usa Leo" hint="Proyectos, vídeos guardados dentro de ellos y modelos de IA. Todo está solo en este dispositivo.">
              <b className="set-size" data-size="total">{fmtBytes(sizes.total)}</b>
            </Row>
            <Row label="Modelos de IA descargados" hint="Los de subtítulos y las voces de «Texto a voz» se descargan la primera vez que los usas. Si los borras, se vuelven a descargar cuando hagan falta.">
              <span className="set-inline">
                <b className="set-size" data-size="models">{fmtBytes(sizes.models)}</b>
                <button className="icon-btn" title="Borrar los modelos" disabled={!sizes.models} onClick={() => void Promise.all(MODELS_CACHES.map((n) => caches.delete(n))).then(measure)}>
                  <Trash2 size={16} />
                </button>
              </span>
            </Row>
            <Row label="Proxies" hint="Copias ligeras de los vídeos para editar con fluidez (Rendimiento → Proxies). Si las borras, se vuelven a hacer en los proyectos que las usan.">
              <span className="set-inline">
                <b className="set-size" data-size="proxies">{fmtBytes(sizes.proxies ?? null)}</b>
                <button className="icon-btn" title="Borrar los proxies" disabled={!sizes.proxies} onClick={() => void deleteProxies().then(measure)}>
                  <Trash2 size={16} />
                </button>
              </span>
            </Row>
            {isNative && (
              <Row label="Copias de la vista previa" hint="Versiones ligeras de tus vídeos, para que la vista previa no dé tirones en los cortes. Se hacen solas en segundo plano y no afectan al vídeo exportado. Si las borras, se vuelven a hacer cuando haga falta.">
                <span className="set-inline">
                  <b className="set-size" data-size="render">{fmtBytes(sizes.render ?? null)}</b>
                  <button className="icon-btn" title="Borrar las copias de la vista previa" disabled={!sizes.render} onClick={() => void import('../lib/nativeExport').then((m) => m.clearPreviewRender()).then(measure)}>
                    <Trash2 size={16} />
                  </button>
                </span>
              </Row>
            )}
            <Row label="Caché de arrastre" hint="Imágenes pequeñas de tus vídeos para que la aguja vaya fluida aunque la arrastres muy rápido. Se hacen solas en segundo plano. Si la borras, se vuelve a hacer cuando haga falta.">
              <span className="set-inline">
                <b className="set-size" data-size="scrub">{fmtBytes(sizes.scrub ?? null)}</b>
                <button className="icon-btn" title="Borrar la caché de arrastre" disabled={!sizes.scrub} onClick={() => void clearScrubCache().then(measure)}>
                  <Trash2 size={16} />
                </button>
              </span>
            </Row>
          </>
        )}

        {tab === 'general' && (
          <>
            <Row label="Tema" hint="Los colores de Leo. Solo cambia cómo se ve el editor, no tus vídeos.">
              {compact ? (
                <button className="theme-open" data-pref="theme" onClick={() => setCarousel(true)}>
                  <span className="theme-swatch" style={{ background: `${curTheme?.vars['--bg'] ?? '#0c0c0d'}` }}>
                    <i style={{ background: curTheme?.vars['--panel'] ?? '#161617' }} />
                    <i style={{ background: curTheme?.vars['--accent'] ?? '#e0a15e' }} />
                  </span>
                  <b>{curTheme?.name ?? 'Leo'}</b>
                  <ChevronRight size={18} />
                </button>
              ) : (
              <div className="theme-grid" data-pref="theme">
                {[false, true].map((isLight) => (
                  <div key={String(isLight)} className="theme-group">
                    <span className="theme-group-name">{isLight ? 'Claros' : 'Oscuros'}</span>
                    <div className="theme-row">
                      {THEMES.filter((t) => t.light === isLight).map((t) => (
                        <button key={t.id} type="button" className={`theme-opt ${p.theme === t.id ? 'active' : ''}`} data-theme-id={t.id} onClick={() => set({ theme: t.id })} title={t.name}>
                          <span className="theme-swatch" style={{ background: `${t.vars['--bg'] ?? '#0e0e10'} ${t.vars['--pattern'] ?? ''}` }}>
                            <i style={{ background: t.vars['--panel'] ?? '#18181b' }} />
                            <i style={{ background: t.vars['--accent'] ?? '#22d3ee' }} />
                            <i style={{ background: t.vars['--grad-2'] ?? '#a855f7' }} />
                          </span>
                          <span className="theme-name">{t.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              )}
              {carousel && <ThemeCarousel current={p.theme} onPick={(id) => set({ theme: id })} onClose={() => setCarousel(false)} />}
            </Row>
            <Row label="Letra" hint="La letra de los menús y botones de Leo. No cambia los textos de tus vídeos ni fotos.">
              <FontPick />
            </Row>
            <Row label="Bienvenida" hint="Vuelve a mostrar las tarjetas del principio (luego te pedirá el idioma otra vez).">
              <button
                className="btn"
                onClick={() => {
                  localStorage.removeItem('orion.welcomed');
                  localStorage.removeItem('orion.lang');
                  setTimeout(() => location.reload(), 300); // (the WebView writes localStorage a moment later)
                }}
              >
                Ver la bienvenida otra vez
              </button>
            </Row>
            <Row label="Idioma">
              <button className="btn" onClick={() => openLanguagePicker()}>
                <span translate="no">{LANGS.find((l) => l.id === lang)?.flag} {LANGS.find((l) => l.id === lang)?.name}</span>
              </button>
            </Row>
            <Row label="Tu opinión" hint="¿Algo falla o echas algo en falta? Cuéntalo en el grupo de Telegram.">
              <button className="btn" data-testid="feedback-group" onClick={() => window.open(AUTHOR.feedbackGroup, '_blank', 'noopener')}>
                Enviar opinión en Telegram
              </button>
            </Row>
            <Row label="Restablecer la configuración" hint="Vuelve a dejar todas estas opciones como venían. No toca tus proyectos.">
              <button
                className="btn"
                data-testid="reset-prefs"
                disabled={JSON.stringify(p) === JSON.stringify(DEFAULT_PREFS)}
                onClick={() => {
                  resetPrefs();
                }}
              >
                Restablecer
              </button>
            </Row>
          </>
        )}
      </div>
    </Modal>
  );
}
