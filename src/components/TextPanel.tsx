import { useEditor } from '../store/editor';
import { TEXT_TEMPLATES } from '../lib/textStyles';
import { textThumb, useFontTick } from './textThumbs';
import { previewAnim } from './TextEditor';
import type { TextClip } from '../types';
import { t } from '../i18n';


/** "Texto" panel: add a plain text or start from a template (all free; edit everything afterwards). */
export default function TextPanel() {
  useFontTick();
  const addText = useEditor((s) => s.addText);
  return (
    <>
      <div className="panel-title">Texto</div>
      <div className="panel-body">
        <button className="btn block primary" style={{ marginBottom: 14 }} data-testid="add-text" onClick={() => addText(t('Escribe aquí'))}>
          + Añadir texto
        </button>
        <div className="te-grid wide">
          {TEXT_TEMPLATES.map((p) => (
            <button key={p.name} className="te-tile" data-template={p.name} title={`Añadir "${p.name}" en la posición del cursor`} onClick={() => {
                addText(t(p.text), p.style, p.anim);
                // show its entrance once, and stay where the text can be seen
                const s = useEditor.getState();
                const added = s.clips.find((c) => c.id === s.selectedIds[0]) as TextClip | undefined;
                if (added && p.anim?.in) previewAnim(added, 'in', p.anim.in.dur);
              }}>
              <span className="te-tile-pic">
                <img src={textThumb(t(p.text), p.style, 180, 96)} alt="" draggable={false} />
              </span>
              <span className="te-tile-name">{p.name}</span>
            </button>
          ))}
        </div>
        <p className="hint" style={{ marginTop: 14 }}>
          El texto se añade donde está el cursor de reproducción. Cambia su fuente, estilo, efectos, animaciones y burbujas en sus propiedades, y muévelo arrastrándolo en el visor.
        </p>
      </div>
    </>
  );
}
