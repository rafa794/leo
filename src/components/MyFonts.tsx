import { Download, PenLine, Plus, Trash2 } from 'lucide-react';
import { deleteHandFont, exportTtf, useHandFonts } from '../lib/handFont';
import { openHandFont } from './HandFontEditor';
import { askConfirm } from './ConfirmDialog';
import type { TextClip } from '../types';

/** the font picker's «Mis fuentes» chip */
export const MINE_CAT = 'Mis fuentes';

/** «Mis fuentes»: the fonts made with your handwriting + «Crear con tu letra». */
export function MyFonts({ clip, onPick }: { clip: TextClip; onPick: (family: string) => void }) {
  const list = useHandFonts((s) => s.list);
  return (
    <div className="te-fonts hf-mine">
      <button className="te-font hf-new" data-testid="handfont-new" onClick={() => openHandFont(null)}>
        <Plus size={16} /> Crear con tu letra
      </button>
      {list.map((f) => (
        <div key={f.id} className={`hf-row ${clip.style.fontFamily === f.name ? 'active' : ''}`}>
          <button className="te-font" style={{ fontFamily: `"${f.name}", sans-serif` }} translate="no" onClick={() => onPick(f.name)}>
            {f.name}
          </button>
          <button className="icon-btn" title="Editar letras" onClick={() => openHandFont(f.id)}>
            <PenLine size={16} />
          </button>
          <button className="icon-btn" title="Guardar .ttf (para otras apps)" onClick={() => void exportTtf(f)}>
            <Download size={16} />
          </button>
          <button
            className="icon-btn"
            title="Borrar fuente"
            onClick={() =>
              void askConfirm({ title: `¿Borrar la fuente «${f.name}»? Los textos que la usan pasarán a una fuente normal.`, ok: 'Borrar', danger: true }).then((y) => void (y && deleteHandFont(f.id)))
            }
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {!list.length && <p className="hint">Escribe con tu propia letra: dibújala en la pantalla o haz una foto de una hoja escrita a mano.</p>}
    </div>
  );
}
