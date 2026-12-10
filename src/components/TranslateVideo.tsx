import { useState } from 'react';
import { Languages } from 'lucide-react';
import { useEditor } from '../store/editor';
import { useBusy } from '../lib/busy';
import { TRANSLATE_LANGS, type Lang } from '../ai/translateRoute';
import { translateVideo } from '../lib/videoTranslate';
import { VOICES } from '../lib/tts';
import { captionTemplate } from '../lib/captionStyles';

/** «Traductor de vídeo» block of the captions panel (desktop and phone). */
export default function TranslateVideo({ model, look }: { model: string; look: string }) {
  const hasAudio = useEditor((s) => s.clips.some((c) => c.type === 'video' || c.type === 'audio'));
  const running = useBusy((s) => s.tasks.some((t) => t.id === 'video-translate'));
  const [from, setFrom] = useState<Lang>('es');
  const [to, setTo] = useState<Lang>('en');
  const [dub, setDub] = useState(false);
  const [duck, setDuck] = useState(true);
  const voices = VOICES.filter((v) => v.lang === to);
  const [voiceId, setVoiceId] = useState('');
  const voice = voices.find((v) => v.id === voiceId) ?? voices[0];

  const run = () => {
    const tpl = captionTemplate(look) ?? captionTemplate('classic')!;
    void translateVideo({ from, to, model, style: tpl.style, animation: tpl.animation, voice: dub ? voice ?? null : null, duck: dub && duck ? 0.2 : 1 });
  };
  const pick = (value: Lang, set: (l: Lang) => void) => (
    <select className="input" value={value} onChange={(e) => set(e.target.value as Lang)}>
      {TRANSLATE_LANGS.map((l) => (
        <option key={l.id} value={l.id}>
          {l.label}
        </option>
      ))}
    </select>
  );

  return (
    <details className="cap-adv translate-video">
      <summary>
        <Languages size={14} /> Traductor de vídeo
      </summary>
      <p className="hint mt0">Escucha el vídeo, traduce lo que se dice en tu dispositivo y pone los subtítulos traducidos. Puede leerlos con una voz.</p>
      <div className="cap-row">
        <span>Hablan en</span>
        {pick(from, setFrom)}
      </div>
      <div className="cap-row">
        <span>Traducir a</span>
        {pick(to, setTo)}
      </div>
      <div className="cap-row cap-extras">
        <button className={`chip ${dub ? 'active' : ''}`} onClick={() => setDub(!dub)}>
          🔊 Doblar con voz
        </button>
        {dub && (
          <button className={`chip ${duck ? 'active' : ''}`} onClick={() => setDuck(!duck)}>
            Bajar la voz original
          </button>
        )}
      </div>
      {dub && voices.length > 0 && (
        <div className="cap-row">
          <span>Voz</span>
          <select className="input" value={voice?.id} onChange={(e) => setVoiceId(e.target.value)}>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} · {v.desc}
              </option>
            ))}
          </select>
        </div>
      )}
      <button className="btn block" disabled={!hasAudio || running || from === to} onClick={run}>
        <Languages size={16} /> {running ? 'Traduciendo… (mira la tarjeta de progreso)' : 'Traducir vídeo'}
      </button>
      <p className="hint">La primera vez descarga el traductor (unos 110 MB por idioma, gratis y de código abierto). Sustituye los subtítulos que haya.</p>
    </details>
  );
}
