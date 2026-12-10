import { useState } from 'react';
import { Languages } from 'lucide-react';
import { useEditor } from '../store/editor';
import { useBusy } from '../lib/busy';
import { TRANSLATE_LANGS, type Lang } from '../ai/translateRoute';
import { translateVideo } from '../lib/videoTranslate';
import { VOICES } from '../lib/tts';
import { captionTemplate } from '../lib/captionStyles';
import { savedWhisperModel } from '../ai/captions';
import { CaptionTemplateGrid } from './CaptionLooks';

/** phone sheet ✓: runs the translation (if it can) and lets the sheet close */
export let translateDone: (() => boolean) | null = null;

/** «Traductor» tool (desktop left tab and phone sheet): Whisper → on-device translation → captions, optional dub. */
export default function TranslateVideo({ phone = false }: { phone?: boolean }) {
  const hasAudio = useEditor((s) => s.clips.some((c) => c.type === 'video' || c.type === 'audio'));
  const running = useBusy((s) => s.tasks.some((t) => t.id === 'video-translate'));
  const [from, setFrom] = useState<Lang>('es');
  const [to, setTo] = useState<Lang>('en');
  const [look, setLook] = useState('classic');
  const [dub, setDub] = useState(false);
  const [duck, setDuck] = useState(true);
  const voices = VOICES.filter((v) => v.lang === to);
  const [voiceId, setVoiceId] = useState('');
  const voice = voices.find((v) => v.id === voiceId) ?? voices[0];
  const can = hasAudio && !running && from !== to;

  const run = () => {
    const tpl = captionTemplate(look) ?? captionTemplate('classic')!;
    void translateVideo({ from, to, model: savedWhisperModel(), style: tpl.style, animation: tpl.animation, voice: dub ? voice ?? null : null, duck: dub && duck ? 0.2 : 1 });
  };
  translateDone = () => (can && run(), true);

  const tabs = <T extends string>(items: { id: T; label: string }[], value: T, set: (v: T) => void) => (
    <div className="subtabs">
      {items.map((l) => (
        <button key={l.id} className={value === l.id ? 'active' : ''} onClick={() => set(l.id)}>
          {l.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="translate-video">
      {!phone && <p className="hint mt0">Traduce lo que se dice y pone subtítulos. Todo en tu dispositivo.</p>}
      <span className="hint">Hablan en</span>
      {tabs(TRANSLATE_LANGS, from, setFrom)}
      <span className="hint">Traducir a</span>
      {tabs(TRANSLATE_LANGS, to, setTo)}
      <div className="subtabs">
        <button className={dub ? 'active' : ''} onClick={() => setDub(!dub)}>🔊 Doblar</button>
        {dub && (
          <button className={duck ? 'active' : ''} onClick={() => setDuck(!duck)}>Bajar original</button>
        )}
      </div>
      {dub && voices.length > 1 && tabs(voices.map((v) => ({ id: v.id, label: v.name })), voice?.id ?? '', setVoiceId)}
      <CaptionTemplateGrid value={look} onPick={(t) => setLook(t.id)} />
      {!phone && (
        <button className="btn block" disabled={!can} onClick={run}>
          <Languages size={16} /> {running ? 'Traduciendo…' : 'Traducir vídeo'}
        </button>
      )}
      {!hasAudio && <p className="hint">Añade primero un vídeo o audio.</p>}
      {from === to && <p className="hint">Elige otro idioma.</p>}
      <p className="hint">La primera vez descarga el traductor (~110 MB por idioma).</p>
    </div>
  );
}
