import { useState } from 'react';
import { Activity, ArrowLeft, AudioWaveform, Eraser, FileText, Focus, Lightbulb, Mic, Move, Proportions, Scan, Scissors, Sparkles, Spline, UserRound, Wind, type LucideIcon } from 'lucide-react';
import { useEditor } from '../store/editor';
import { isMediaClip, type MediaClip } from '../types';
import AvatarPanel from './AvatarPanel';
import MotionPanel from './MotionPanel';
import RelightPanel from './RelightPanel';
import MediaInspector from './MediaInspector';
import { openEraser } from './EraseDialog';
import { BeatsPanel, CameraFollowPanel, CurvePanel, ReframePanel, SilenceQuickPanel, TranscriptPanel, VoiceEnhancePanel, VoicePanel } from './VideoTools';

/** Desktop «Herramientas» tab: the clip tools the phone bottom bar lists, in one visible place.
 *  Each entry reuses the same panel as the phone sheet and acts on the selected clip. */
type Entry = { id: string; label: string; hint: string; clip?: 'video' | 'media' | 'audio'; noClip?: boolean; short: string; icon: LucideIcon };
const ENTRIES: Entry[] = [
  { id: 'avatar', short: 'Avatar', icon: UserRound, label: 'Avatar que habla', hint: 'Crea un avatar que dice tu texto', noClip: true },
  { id: 'motion', short: 'Movimiento', icon: Move, label: 'Movimiento IA', hint: 'Da movimiento a una foto o clip', clip: 'media' },
  { id: 'follow', short: 'Seguir cámara', icon: Focus, label: 'Seguir cámara', hint: 'La cámara sigue a la persona', clip: 'video' },
  { id: 'light', short: 'Iluminación', icon: Lightbulb, label: 'Iluminación', hint: 'Cambia la luz del vídeo', clip: 'video' },
  { id: 'blur', short: 'Desenfoque', icon: Wind, label: 'Desenfoque de movimiento', hint: 'En Efectos → Desenfoque de movimiento', clip: 'media' },
  { id: 'erase', short: 'Borrar objetos', icon: Eraser, label: 'Borrar objetos', hint: 'Quita algo del vídeo o la foto', clip: 'media' },
  { id: 'bg', short: 'Quitar fondo', icon: Scan, label: 'Quitar fondo', hint: 'Recorta a la persona', clip: 'media' },
  { id: 'aifx', short: 'Efectos IA', icon: Sparkles, label: 'Efectos IA', hint: 'Estilos con IA', clip: 'media' },
  { id: 'reframe', short: 'Reencuadre', icon: Proportions, label: 'Reencuadre', hint: 'Cambia el formato siguiendo la acción', noClip: true },
  { id: 'curve', short: 'Curva', icon: Spline, label: 'Curva de velocidad', hint: 'Cámara lenta y rápida', clip: 'video' },
  { id: 'voice', short: 'Voz', icon: AudioWaveform, label: 'Efectos de voz', hint: 'Cambia la voz', clip: 'audio' },
  { id: 'enhance', short: 'Mejorar voz', icon: Mic, label: 'Mejorar voz', hint: 'Quita ruido de fondo', clip: 'audio' },
  { id: 'silence', short: 'Silencios', icon: Scissors, label: 'Quitar silencios', hint: 'Corta las pausas', noClip: true },
  { id: 'transcript', short: 'Transcripción', icon: FileText, label: 'Editar por transcripción', hint: 'Borra frases desde el texto', clip: 'audio' },
  { id: 'beats', short: 'Ritmo', icon: Activity, label: 'Ritmo', hint: 'Marca los golpes de la música', clip: 'audio' },
];

export default function AiToolsPanel() {
  const [open, setOpen] = useState<string | null>(null);
  const sel = useEditor((s) => (s.selectedIds.length === 1 ? s.clips.find((c) => c.id === s.selectedIds[0]) : undefined));
  const clip = sel && isMediaClip(sel) ? (sel as MediaClip) : undefined;
  const entry = ENTRIES.find((e) => e.id === open);
  const fits = (e: Entry) => e.noClip || (clip && (e.clip !== 'video' || clip.type === 'video') && (e.clip !== 'media' || clip.type !== 'audio'));

  if (entry) {
    const need = !entry.noClip && !clip;
    return (
      <div className="ai-tools">
        <button className="btn ghost" onClick={() => setOpen(null)}>
          <ArrowLeft size={16} /> {entry.label}
        </button>
        {need && <p className="hint">Selecciona un clip en la línea de tiempo.</p>}
        {!need && !fits(entry) && <p className="hint">Esta herramienta no sirve para este tipo de clip.</p>}
        {fits(entry) && body(entry.id, clip)}
      </div>
    );
  }
  return (
    <div className="ai-tools">
      <p className="hint">{clip ? 'Herramientas para el clip seleccionado.' : 'Selecciona un clip en la línea de tiempo para usarlas.'}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
      {ENTRIES.map((e) => (
        <button
          key={e.id}
          className="btn ghost ai-tools-item"
          title={`${e.label}: ${e.hint}`}
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', height: 'auto', minHeight: 0, padding: '10px 4px', gap: 6, whiteSpace: 'normal', fontSize: 12, textAlign: 'center' }}
          onClick={() => (e.id === 'erase' && clip ? openEraser(clip.id) : setOpen(e.id))}
        >
          <e.icon size={22} />
          {e.short}
        </button>
      ))}
      </div>
    </div>
  );
}

function body(id: string, clip?: MediaClip) {
  if (id === 'avatar') return <AvatarPanel key="new" />;
  if (id === 'reframe') return <ReframePanel />;
  if (id === 'silence') return <SilenceQuickPanel />;
  if (!clip) return null;
  switch (id) {
    case 'motion': return <MotionPanel clip={clip} />;
    case 'follow': return <CameraFollowPanel key={clip.id} clip={clip} />;
    case 'light': return <RelightPanel clip={clip} />;
    case 'blur': return <MediaInspector key={`${clip.id}-fx`} clip={clip} only="effects" />;
    case 'aifx': return <MediaInspector key={`${clip.id}-ai`} clip={clip} only="aifx" />;
    case 'bg': return <MediaInspector key={`${clip.id}-bg`} clip={clip} only="video" videoSub="bg" />;
    case 'erase': return <p className="hint">Se abre en una ventana.</p>;
    case 'curve': return <CurvePanel clip={clip} />;
    case 'voice': return <VoicePanel clip={clip} />;
    case 'enhance': return <VoiceEnhancePanel clip={clip} />;
    case 'transcript': return <TranscriptPanel key={clip.id} clip={clip} />;
    case 'beats': return <BeatsPanel clip={clip} />;
  }
  return null;
}
