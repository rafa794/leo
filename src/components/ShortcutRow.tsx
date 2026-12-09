import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Captions, Clapperboard, Eraser, ImageIcon, Images, LayoutGrid, Smile, Sparkles } from 'lucide-react';
import { SHORTCUTS, type ShortcutId } from '../lib/homeShortcuts';

const ICONS: Record<ShortcutId, React.ReactNode> = {
  autoedit: <Clapperboard size={18} />,
  cover: <ImageIcon size={18} />,
  captions: <Captions size={18} />,
  retouch: <Smile size={18} />,
  enhance: <Sparkles size={18} />,
  cutout: <Eraser size={18} />,
};

/** The start screens' row of quick ways in (Montaje, Portada, Subtítulos, Retrato…), plus Collage / Editar en lote. */
export default function ShortcutRow({ onPick, onCollage, onBatch, disabled }: { onPick: (id: ShortcutId) => void; onCollage: () => void; onBatch: () => void; disabled?: boolean }) {
  // no scrollbar: a small floating arrow says there is more to the right (gone once at the end)
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => (el.removeEventListener('scroll', check), ro.disconnect());
  }, []);
  return (
    <div className="home-sc-wrap">
    <div className="home-shortcuts" data-testid="home-shortcuts" ref={row}>
      {SHORTCUTS.map((s) => (
        <button key={s.id} className="home-sc" data-start={s.id} disabled={disabled} onClick={() => onPick(s.id)}>
          <span className="home-sc-icon">{ICONS[s.id]}</span>
          <span>{s.label}</span>
        </button>
      ))}
      <button className="home-sc" data-start="collage" disabled={disabled} onClick={onCollage}>
        <span className="home-sc-icon">
          <LayoutGrid size={18} />
        </span>
        <span>Collage</span>
      </button>
      <button className="home-sc" data-start="batch" disabled={disabled} onClick={onBatch}>
        <span className="home-sc-icon">
          <Images size={18} />
        </span>
        <span>Editar en lote</span>
      </button>
    </div>
      {more && (
        <button className="home-sc-more" aria-label="Más" onClick={() => row.current?.scrollBy({ left: row.current.clientWidth * 0.7, behavior: 'smooth' })}>
          <ChevronRight size={18} />
        </button>
      )}
    </div>
  );
}
