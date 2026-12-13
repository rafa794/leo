import { useMemo, useState } from 'react';
import { DEFAULT_TEXT_STYLE, useCaptionEdit, useEditor } from '../store/editor';
import { CAPTION_CATS, CAPTION_TEMPLATES, keywordIndex, type CaptionTemplate } from '../lib/captionStyles';
import { textThumb } from './textThumbs';
import type { Karaoke, TextClip } from '../types';

/** The colours offered for the word being said, the block behind it and the keywords. */
export const CAPTION_COLOURS = ['#facc15', '#22c55e', '#ef4444', '#38bdf8', '#f472b6', '#fb923c', '#a78bfa', '#a3e635', '#ffffff', '#000000'];

// textThumb keeps its own cache (and redraws once the font has arrived); the last word shows highlighted
const thumbOf = (t: CaptionTemplate) => textThumb(t.style.karaoke?.mode === 'one' ? 'Hola' : 'Hola qué tal', { ...DEFAULT_TEXT_STYLE, uppercase: true, ...t.style }, 150, 70);

/** Categories (plain-word tabs) + a grid of template tiles. */
export function CaptionTemplateGrid({ value, onPick }: { value?: string; onPick: (t: CaptionTemplate) => void }) {
  const [cat, setCat] = useState<string>(() => CAPTION_TEMPLATES.find((t) => t.id === value)?.cat ?? CAPTION_CATS[0]);
  const shown = useMemo(() => CAPTION_TEMPLATES.filter((t) => t.cat === cat), [cat]);
  return (
    <div className="cap-tpl">
      <div className="chips look-cats cap-tpl-cats">
        {CAPTION_CATS.map((c) => (
          <button key={c} className={`chip ${cat === c ? 'active' : ''}`} onClick={() => setCat(c)}>
            {c}
          </button>
        ))}
      </div>
      <div className="cap-tpl-grid">
        {shown.map((t) => (
          <button key={t.id} className={`cap-look ${value === t.id ? 'active' : ''}`} title={t.name} data-caption-tpl={t.id} onClick={() => onPick(t)}>
            <img src={thumbOf(t)} alt="" draggable={false} />
            <span>{t.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** phones: one row of looks (the chosen one first, then the first category); «›» opens the full grid */
export function CaptionTemplateStrip({ value, onPick }: { value?: string; onPick: (t: CaptionTemplate) => void }) {
  const list = useMemo(() => {
    const first = CAPTION_TEMPLATES.filter((t) => t.cat === CAPTION_CATS[0]).slice(0, 10);
    const cur = CAPTION_TEMPLATES.find((t) => t.id === value);
    return cur && !first.includes(cur) ? [cur, ...first] : first;
  }, [value]);
  return (
    <div className="cap-looks">
      {list.map((t) => (
        <button key={t.id} className={`cap-look ${value === t.id ? 'active' : ''}`} title={t.name} data-caption-tpl={t.id} onClick={() => onPick(t)}>
          <img src={thumbOf(t)} alt="" draggable={false} />
          <span>{t.name}</span>
        </button>
      ))}
    </div>
  );
}

function Swatches({ value, onPick }: { value?: string; onPick: (c: string) => void }) {
  return (
    <div className="cap-swatches">
      {CAPTION_COLOURS.map((c) => (
        <button key={c} className={value?.toLowerCase() === c ? 'active' : ''} style={{ background: c }} title={c} onClick={() => onPick(c)} />
      ))}
    </div>
  );
}

const MODES: [Karaoke['mode'] | 'none', string][] = [
  ['none', 'Sin'],
  ['color', 'Color'],
  ['pop', 'Pop'],
  ['box', 'Bloque'],
  ['bounce', 'Salto'],
  ['fill', 'Relleno'],
  ['reveal', 'Aparecer'],
  ['one', 'Una palabra'],
];

/** Editing a generated caption: template, word by word, keywords, and «solo este subtítulo». */
export function CaptionStylePanel({ clip }: { clip: TextClip }) {
  const onlyThis = useCaptionEdit((s) => s.onlyThis);
  const update = (style: Partial<TextClip['style']>) => useEditor.getState().updateClip(clip.id, { style: { ...clip.style, ...style } });
  const K = clip.style.karaoke;
  const kwOn = !!clip.style.wordColors && Object.keys(clip.style.wordColors).length > 0;
  const kwColour = kwOn ? Object.values(clip.style.wordColors!)[0] : '#facc15';
  // keywords: every caption gets its own word (or this one only)
  const setKeywords = (colour: string | null) => {
    const st = useEditor.getState();
    st.checkpoint?.();
    const targets = onlyThis ? [clip] : st.clips.filter((c): c is TextClip => c.type === 'text' && !!c.caption);
    for (const c of targets) {
      const i = colour ? keywordIndex(c.text) : -1;
      st.updateClip(c.id, { style: { ...c.style, wordColors: i >= 0 ? { [i]: colour! } : undefined } }, false);
    }
  };
  return (
    <div className="cap-edit">
      <div className="cap-scope">
        <button className={!onlyThis ? 'active' : ''} onClick={() => useCaptionEdit.setState({ onlyThis: false })}>
          Todos los subtítulos
        </button>
        <button className={onlyThis ? 'active' : ''} data-testid="caption-only-this" onClick={() => useCaptionEdit.setState({ onlyThis: true })}>
          Solo este
        </button>
      </div>
      <CaptionTemplateGrid onPick={(t) => update(t.style)} />
      <div className="cap-sec">
        <b>Palabra a palabra</b>
        <div className="chips">
          {MODES.map(([m, label]) => (
            <button key={m} className={`chip ${(K?.mode ?? 'none') === m ? 'active' : ''}`} onClick={() => update({ karaoke: m === 'none' ? undefined : { color: K?.color ?? '#facc15', box: K?.box, mode: m } })}>
              {label}
            </button>
          ))}
        </div>
        {K && (
          <>
            <span className="cap-lbl">{K.mode === 'box' ? 'Color del bloque' : 'Color de la palabra'}</span>
            <Swatches value={K.mode === 'box' ? K.box ?? K.color : K.color} onPick={(c) => update({ karaoke: K.mode === 'box' ? { ...K, box: c } : { ...K, color: c } })} />
          </>
        )}
      </div>
      <div className="cap-sec">
        <b>Palabras clave</b>
        <div className="chips">
          <button className={`chip ${!kwOn ? 'active' : ''}`} onClick={() => setKeywords(null)}>
            No
          </button>
          <button className={`chip ${kwOn ? 'active' : ''}`} onClick={() => setKeywords(kwColour)}>
            Resaltar
          </button>
        </div>
        {kwOn && <Swatches value={kwColour} onPick={(c) => setKeywords(c)} />}
      </div>
    </div>
  );
}
