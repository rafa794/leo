import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, Trash2 } from 'lucide-react';
import { DEFAULT_TEXT_STYLE, useEditor } from '../store/editor';
import { EFFECT_CATS, effectInfo, effectLabel, effectsIn, TEMPLATE_CATS, templatesIn, TEXT_EFFECTS, TEXT_TEMPLATES, type TextTemplate } from '../lib/textStyles';
import { deletePreset, useTextFavs } from '../lib/textPresets';
import { textThumb, useFontTick } from './textThumbs';
import { effectThumb, previewAnim, templateAnim, templateThumb, Tile } from './TextEditor';
import CaptionsPanel from './CaptionsPanel';
import { VoiceOverPanel } from './TtsPanel';
import type { TextClip } from '../types';
import { t } from '../i18n';

/**
 * "Texto" (left panel), like CapCut: Agregar texto · Tuyos · Efectos de texto · Plantillas · Subtítulos automáticos.
 * Clicking an effect or a template adds a NEW text with it at the playhead (to change an existing text, use the
 * panel on the right). Wide enough: a menu on the left; narrow (phones): menus as chips on top.
 */

type Section = 'add' | 'mine' | 'effects' | 'templates' | 'captions' | 'voice';
let lastSection: Section = 'add';
let lastEffectCat = EFFECT_CATS[0];
let lastTemplateCat = TEMPLATE_CATS[0];
let lastMine: 'favs' | 'presets' = 'favs';

/** Adds a text and, if it has an entrance, plays it once (the playhead ends where the text can be seen). */
function addAndShow(text: string | undefined, style: Partial<TextClip['style']>, anim?: TextClip['anim']) {
  // no text = a sample in the app's language, selected: typing replaces it
  useEditor.getState().addText(text ?? t('Escribe aquí'), style, anim, text === undefined);
  const s = useEditor.getState();
  const added = s.clips.find((c) => c.id === s.selectedIds[0]) as TextClip | undefined;
  if (added && anim?.in) previewAnim(added, 'in', anim.in.dur);
}
const addTemplate = (p: TextTemplate) => addAndShow(t(p.text), p.style, p.anim);
const addEffect = (id: string) => addAndShow(undefined, { ...effectInfo(id)?.patch, effect: id });

export default function TextPanel() {
  useFontTick();
  const wrap = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide((w) => (w ? el.clientWidth >= 380 : el.clientWidth >= 420))); // hysteresis: a scrollbar coming and going must not flip it
    ro.observe(el);
    setWide(el.clientWidth >= 420);
    return () => ro.disconnect();
  }, []);
  const [section0, setSection0] = useState<Section>(lastSection);
  const section: Section = !wide && section0 === 'add' ? 'templates' : section0;
  const setSection = (s: Section) => setSection0((lastSection = s));
  const [effectCat, setEffectCat0] = useState(lastEffectCat);
  const setEffectCat = (c: string) => setEffectCat0((lastEffectCat = c));
  const [templateCat, setTemplateCat0] = useState(lastTemplateCat);
  const setTemplateCat = (c: string) => setTemplateCat0((lastTemplateCat = c));
  const [mine, setMine0] = useState(lastMine);
  const setMine = (m: typeof mine) => setMine0((lastMine = m));
  const [q, setQ] = useState('');
  const photo = useEditor((s) => s.settings.mode === 'photo');

  const sections: [Section, string, string[] | null][] = [
    // phones: no «Agregar texto» (the Texto tool already put a text on the timeline, item 31)
    ...(wide ? ([['add', 'Agregar texto', null]] as [Section, string, string[] | null][]) : []),
    // phones: "Tuyos" is one list (favourites + your styles), no tabs inside tabs
    ['mine', 'Tuyos', wide ? ['favs', 'presets'] : null],
    ['effects', 'Efectos de texto', EFFECT_CATS],
    ['templates', 'Plantillas de texto', TEMPLATE_CATS],
    ...(photo
      ? []
      : ([
          ['captions', 'Subtítulos automáticos', null],
          ['voice', 'Voz en off', null],
        ] as [Section, string, string[] | null][])),
  ];
  const subLabel = (s: Section, c: string) => (s === 'mine' ? (c === 'favs' ? 'Favoritos' : 'Mis estilos') : c);
  const subOn = (s: Section, c: string) => (s === 'mine' ? mine === c : s === 'effects' ? effectCat === c : templateCat === c);
  const pickSub = (s: Section, c: string) => {
    setSection(s);
    setQ('');
    if (s === 'mine') setMine(c as typeof mine);
    if (s === 'effects') setEffectCat(c);
    if (s === 'templates') setTemplateCat(c);
  };

  const nav = wide ? (
    <nav className="tp-nav">
      {sections.map(([id, label, subs]) => (
        <div key={id} className="tp-nav-group">
          <button className={`tp-nav-item ${section === id ? 'active' : ''}`} data-text-section={id} onClick={() => (setSection(id), setQ(''))}>
            <span>{label}</span>
            {subs && (section === id ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
          </button>
          {subs &&
            section === id &&
            subs.map((c) => (
              <button key={c} className={`tp-nav-sub ${subOn(id, c) ? 'active' : ''}`} data-text-cat={c} onClick={() => pickSub(id, c)}>
                {subLabel(id, c)}
              </button>
            ))}
        </div>
      ))}
    </nav>
  ) : (
    <>
      <div className="chips look-cats">
        {sections.map(([id, label]) => (
          <button key={id} className={`chip ${section === id ? 'active' : ''}`} data-text-section={id} onClick={() => (setSection(id), setQ(''))}>
            {label}
          </button>
        ))}
      </div>
      {sections.find((x) => x[0] === section)?.[2] && (
        <div className="chips look-cats">
          {sections
            .find((x) => x[0] === section)![2]!.map((c) => (
              <button key={c} className={`chip ${subOn(section, c) ? 'active' : ''}`} data-text-cat={c} onClick={() => pickSub(section, c)}>
                {subLabel(section, c)}
              </button>
            ))}
        </div>
      )}
    </>
  );

  return (
    <>
      <div className="panel-title">Texto</div>
      <div className={`panel-body text-panel ${wide ? 'wide' : ''}`} ref={wrap}>
        {nav}
        <div className="tp-content">
          {(section === 'effects' || section === 'templates') && (
            <div className="te-search">
              <Search size={14} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t(section === 'effects' ? 'Buscar efectos' : 'Buscar plantillas')} />
            </div>
          )}
          {section === 'add' && (
            <>
              <div className="te-grid wide">
                <Tile id="default-text" wide img={textThumb(t('Texto predeterminado'), { ...DEFAULT_TEXT_STYLE })} label="Texto predeterminado" onClick={() => addAndShow(undefined, {})} />
              </div>
              {wide && <p className="hint">Se añade en la aguja con un texto de ejemplo: escribe y se sustituye. Cambia su fuente, estilo, efectos, animaciones, voz… en el panel de la derecha, y muévelo arrastrándolo en el visor.</p>}
            </>
          )}
          {section === 'effects' && (
            <div className="te-grid">
              {(q ? TEXT_EFFECTS.filter((e) => effectLabel(e, t).toLowerCase().includes(q.toLowerCase())) : effectsIn(effectCat)).map((e) => (
                <Tile key={e.id} id={e.id} fav={`effect:${e.id}`} label={effectLabel(e, t)} img={effectThumb(e.id)} onClick={() => addEffect(e.id)} />
              ))}
            </div>
          )}
          {section === 'templates' && (
            <div className="te-grid wide">
              {(q ? TEXT_TEMPLATES.filter((p) => (t(p.label ?? p.name) + ' ' + t(p.text)).toLowerCase().includes(q.toLowerCase())) : templatesIn(templateCat)).map((p) => (
                <Tile key={p.name} id={p.name} fav={`template:${p.name}`} wide lazy={() => templateThumb(p)} anim={templateAnim(p)} label={p.label ?? p.name} onClick={() => addTemplate(p)} />
              ))}
            </div>
          )}
          {section === 'mine' && <Mine which={wide ? mine : 'all'} />}
          {section === 'voice' && <VoiceOverPanel />}
          {section === 'captions' && (
            <div className="tp-captions">
              <CaptionsPanel />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** "Tuyos": what you starred, and your saved looks (phones: both in one list). */
function Mine({ which }: { which: 'favs' | 'presets' | 'all' }) {
  const favs = useTextFavs((s) => s.favs);
  const presets = useTextFavs((s) => s.presets);
  const presetGrid = (
    <div className="te-grid wide">
      {presets.map((p) => (
        <div key={p.id} className="tp-preset">
          <Tile id={p.id} wide img={textThumb(p.name, { ...DEFAULT_TEXT_STYLE, ...p.style })} label={p.name} onClick={() => addAndShow(p.name, p.style, p.anim)} />
          <button className="icon-btn sm tp-del" title="Borrar este estilo" onClick={() => deletePreset(p.id)}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
    </div>
  );
  if (which === 'presets')
    return presets.length ? (
      presetGrid
    ) : (
      <p className="hint">Aún no has guardado estilos. Selecciona un texto y pulsa «Guardar como predefinido» en el panel de la derecha.</p>
    );
  const effects = TEXT_EFFECTS.filter((e) => favs.includes(`effect:${e.id}`));
  const templates = TEXT_TEMPLATES.filter((p) => favs.includes(`template:${p.name}`));
  const all = which === 'all';
  if (!effects.length && !templates.length && (!all || !presets.length))
    return all ? <p className="tp-empty">☆ Aún nada tuyo</p> : <p className="hint">Marca efectos y plantillas con la estrella (☆) para tenerlos aquí.</p>;
  return (
    <>
      {all && presets.length > 0 && presetGrid}      {templates.length > 0 && (
        <div className="te-grid wide">
          {templates.map((p) => (
            <Tile key={p.name} id={p.name} fav={`template:${p.name}`} wide lazy={() => templateThumb(p)} anim={templateAnim(p)} label={p.label ?? p.name} onClick={() => addTemplate(p)} />
          ))}
        </div>
      )}
      {effects.length > 0 && (
        <div className="te-grid">
          {effects.map((e) => (
            <Tile key={e.id} id={e.id} fav={`effect:${e.id}`} label={effectLabel(e, t)} img={effectThumb(e.id)} onClick={() => addEffect(e.id)} />
          ))}
        </div>
      )}
    </>
  );
}
