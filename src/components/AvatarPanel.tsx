import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Loader2, RefreshCw, UserRound } from 'lucide-react';
import { useEditor } from '../store/editor';
import { AV_SIZE, AVATAR_ACCS, AVATAR_BGS, AVATAR_CHARS, AVATAR_EXPRS, HAIR_COLORS, SKIN_TONES, drawAvatar, type AvatarSpec } from '../lib/avatars';
import { createAvatar, lastAvatarLook, resyncAvatar, restyleAvatar, voiceClips } from '../lib/avatarStore';
import { useBusy } from '../lib/busy';
import { useCompact } from '../store/layout';
import { newCanvas } from '../lib/canvas';
import { voiceOver } from '../lib/tts';
import { useRecorder } from '../lib/recordVoice';
import type { MediaClip } from '../types';
import { Colors } from './TextEditor';
import { Licence, Progress, useVoice, VoicePicker } from './TtsPanel';
import { RecordPanel } from './VideoTools';
import { useTts } from '../lib/tts';

/**
 * «Avatar que habla»: pick a character, give it a voice (typed text → Piper voice, the mic, or a clip already on the
 * timeline) and it lands on its own track, moving its lips to that voice. With an avatar selected the same panel
 * changes its look (a new picture per change, debounced) or listens to another voice.
 */

/** The phone sheet's ✓ (MobileApp): makes the avatar; false = keep the sheet open. */
export let avatarDone: (() => boolean) | null = null;
const strip = (s: AvatarSpec): AvatarSpec => ({ ...s, mouth: undefined, audioClipId: undefined, text: undefined });

function Tile({ label, on, src, onClick, data }: { label: string; on: boolean; src: string; onClick: () => void; data: Record<string, string> }) {
  return (
    <button className={`av-tile ${on ? 'active' : ''}`} title={label} onClick={onClick} {...data}>
      <img src={src} alt={label} draggable={false} />
      <span>{label}</span>
    </button>
  );
}

type Tab = 'char' | 'voice' | 'colors' | 'extras' | 'bg' | 'expr';
type Source = 'text' | 'mic' | 'clip';

/** Small still pictures of the characters (drawn once, shared). */
const thumbs = new Map<string, string>();
let scratch: HTMLCanvasElement | null = null;
function thumb(s: AvatarSpec) {
  const key = JSON.stringify(s);
  let url = thumbs.get(key);
  if (!url) {
    scratch ??= newCanvas(AV_SIZE, AV_SIZE);
    drawAvatar(scratch, s, 0.5, null);
    const small = newCanvas(128, 128);
    small.getContext('2d')!.drawImage(scratch, 0, 0, 128, 128);
    url = small.toDataURL();
    thumbs.set(key, url);
  }
  return url;
}

/** The chosen look, babbling, so you see the face move. */
function LivePreview({ spec }: { spec: AvatarSpec }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  useEffect(() => {
    const big = newCanvas(AV_SIZE, AV_SIZE);
    let raf = 0;
    const t0 = performance.now();
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 33) return; // 30 fps is plenty for a small preview
      last = now;
      const c = ref.current;
      if (!c) return;
      drawAvatar(big, specRef.current, (now - t0) / 1000, null, true);
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(big, 0, 0, c.width, c.height);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="av-preview" width={240} height={240} data-testid="avatar-preview" />;
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export default function AvatarPanel({ clip }: { clip?: MediaClip }) {
  const media = useEditor((s) => (clip ? s.media.find((m) => m.id === clip.mediaId) : undefined));
  const edit = !!(clip && media?.avatar);
  const [own, setOwn] = useState<AvatarSpec>(lastAvatarLook);
  const [pending, setPending] = useState<Partial<AvatarSpec>>({});
  const spec: AvatarSpec = edit ? { ...media!.avatar!, ...pending } : own;
  const [tab, setTab] = useState<Tab>('char');
  const [source, setSource] = useState<Source>('text');
  const [text, setText] = useState('');
  const choice = useVoice();
  const ttsJob = useTts((s) => s.busy.voiceover);
  const busy = useBusy((s) => s.tasks.some((t) => t.id.startsWith('avatar-')));
  const [working, setWorking] = useState(false);
  const allClips = useEditor((s) => s.clips);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const clips = useMemo(() => voiceClips(), [allClips]);
  const [pick, setPick] = useState<string>(() => {
    const st = useEditor.getState();
    const sel = voiceClips().find((c) => st.selectedIds.includes(c.id));
    return (edit ? media?.avatar?.audioClipId : undefined) ?? sel?.id ?? voiceClips()[0]?.id ?? '';
  });
  const mediaNames = useEditor((s) => s.media);

  // edits of an avatar on the timeline: wait until the taps pause, one undo step per burst
  const timer = useRef(0);
  const idle = useRef(0);
  const first = useRef(true);
  useEffect(() => setPending({}), [media?.id]);
  const set = (patch: Partial<AvatarSpec>) => {
    if (!edit) return setOwn((s) => ({ ...s, ...patch }));
    setPending((p) => ({ ...p, ...patch }));
    clearTimeout(timer.current);
    const all = { ...pending, ...patch };
    timer.current = window.setTimeout(() => {
      void restyleAvatar(clip!.id, all, first.current);
      first.current = false;
      clearTimeout(idle.current);
      idle.current = window.setTimeout(() => (first.current = true), 1500);
    }, 250);
  };

  // «Grabar»: when the recording lands on the timeline, the avatar is made with it
  const saved = useRecorder((s) => s.saved);
  const lastSaved = useRef(saved);
  useEffect(() => {
    if (saved && saved !== lastSaved.current && source === 'mic' && !edit) {
      const id = useEditor.getState().selectedIds[0];
      if (id) void createAvatar(id, own);
    }
    lastSaved.current = saved;
  }, [saved, source, edit, own]);

  const ready = source === 'text' ? !!text.trim() : source === 'clip' ? !!pick : false;
  const make = async () => {
    setWorking(true);
    try {
      if (source === 'text' && text.trim()) {
        const id = await voiceOver(text, choice.voice, choice.speed);
        if (id) await createAvatar(id, own, text);
      } else if (pick) await createAvatar(pick, own);
    } finally {
      setWorking(false);
    }
  };

  // phones: the sheet's ✓ makes the avatar (no big button). Without a voice yet it opens «Voz» instead of closing.
  const compact = useCompact();
  avatarDone = () => {
    if (edit || source === 'mic' || busy || working) return true;
    // typed text → that voice; otherwise the chosen (or first) clip with sound on the timeline
    if (ready || pick) {
      void make();
      return true;
    }
    setTab('voice');
    useEditor.getState().setStatus('Escribe lo que dirá, graba tu voz o elige un audio');
    return false;
  };
  useEffect(() => () => void (avatarDone = null), []);
  const look = (patch: Partial<AvatarSpec>) => thumb({ ...strip(spec), ...patch });

  const tabs: [Tab, string][] = [
    ['char', 'Personaje'],
    ['voice', 'Voz'],
    ['colors', 'Colores'],
    ['extras', 'Extras'],
    ['bg', 'Fondo'],
    ['expr', 'Gesto'],
  ];
  const clipName = (c: MediaClip) => mediaNames.find((m) => m.id === c.mediaId)?.name ?? 'Clip';
  const ClipList = (
    <div className="av-clips">
      {!clips.length && <p className="hint">No hay audios ni vídeos con sonido en la línea de tiempo.</p>}
      {clips.map((c) => (
        <button key={c.id} className={`av-clip ${pick === c.id ? 'active' : ''}`} onClick={() => setPick(c.id)} data-avatar-clip={c.id}>
          <AudioLines size={14} />
          <span className="ellipsis" translate="no">
            {clipName(c)}
          </span>
          <small>{`${fmt(c.start)} · ${fmt(c.duration)}`}</small>
        </button>
      ))}
    </div>
  );

  return (
    <div className="av-panel" data-testid="avatar-panel">
      <div className="av-top">
        <LivePreview spec={spec} />
      </div>
      <div className="subtabs">
        {tabs.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)} data-avatar-tab={id}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'char' && (
        <div className="av-grid">
          {AVATAR_CHARS.map((ch) => (
            <button
              key={ch.id}
              className={`av-tile ${spec.char === ch.id ? 'active' : ''}`}
              title={ch.name}
              data-avatar-char={ch.id}
              onClick={() => set({ char: ch.id, skin: undefined, hair: undefined, clothes: undefined, acc: undefined })}
            >
              <img src={thumb({ char: ch.id, bg: 'circle', bgColor: '#5b5f6e' })} alt={ch.name} draggable={false} />
            </button>
          ))}
        </div>
      )}

      {tab === 'colors' && (
        <>
          {[
            ['skin', 'Piel', SKIN_TONES],
            ['hair', 'Pelo', HAIR_COLORS],
            ['clothes', 'Ropa', null],
          ].map(([k, label, list]) => {
            const key = k as 'skin' | 'hair' | 'clothes';
            const def = AVATAR_CHARS.find((c) => c.id === spec.char)!;
            const v = spec[key] ?? def[key];
            return (
              <div key={key} className="te-colorprop">
                <div className="prop-head">
                  <span>{label as string}</span>
                </div>
                {list && (
                  <div className="te-colors">
                    {(list as string[]).map((c) => (
                      <button key={c} className={`te-swatch ${v.toLowerCase() === c ? 'active' : ''}`} style={{ background: c }} onClick={() => set({ [key]: c })} />
                    ))}
                  </div>
                )}
                <Colors id={`avatar-${key}`} value={v} onPick={(c) => c && set({ [key]: c })} />
              </div>
            );
          })}
        </>
      )}

      {tab === 'extras' && (
        <div className="av-grid">
          {AVATAR_ACCS.map(([id, label]) => (
            <Tile key={id} label={label} on={(spec.acc ?? (spec.char === 'abuela' ? 'gafas' : '')) === id} data={{ 'data-avatar-acc': id }} src={look({ acc: id })} onClick={() => set({ acc: id })} />
          ))}
        </div>
      )}

      {tab === 'bg' && (
        <>
          <div className="av-grid">
            {AVATAR_BGS.map(([id, label]) => (
              <Tile key={id} label={label} on={(spec.bg ?? 'none') === id} data={{ 'data-avatar-bg': id }} src={look({ bg: id })} onClick={() => set({ bg: id })} />
            ))}
          </div>
          {(spec.bg ?? 'none') !== 'none' && (
            <div className="te-colorprop mt10">
              <div className="prop-head">
                <span>Color del fondo</span>
              </div>
              <Colors id="avatar-bg" value={spec.bgColor ?? '#7c5cff'} onPick={(c) => c && set({ bgColor: c })} />
            </div>
          )}
        </>
      )}

      {tab === 'expr' && (
        <div className="av-grid">
          {AVATAR_EXPRS.map(([id, label]) => (
            <Tile key={id} label={label} on={(spec.expr ?? 'neutral') === id} data={{ 'data-avatar-expr': id }} src={look({ expr: id })} onClick={() => set({ expr: id })} />
          ))}
        </div>
      )}

      {tab === 'voice' && edit && (
        <>
          <p className="hint">El avatar mueve los labios con este audio. Si lo has recortado o quieres otro, elígelo y vuelve a sincronizar.</p>
          {ClipList}
          <button className="cta block mt10" disabled={!pick || busy} onClick={() => void resyncAvatar(clip!.id, pick)} data-testid="avatar-resync">
            {busy ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} Sincronizar con este audio
          </button>
        </>
      )}

      {tab === 'voice' && !edit && (
        <>
          <div className="subtabs">
            {(
              [
                ['text', 'Escribir'],
                ['mic', 'Grabar'],
                ['clip', 'Del proyecto'],
              ] as [Source, string][]
            ).map(([id, label]) => (
              <button key={id} className={source === id ? 'active' : ''} data-avatar-source={id} onClick={() => setSource(id)}>
                {label}
              </button>
            ))}
          </div>
          {source === 'text' && (
            <div className="tts-panel mt10">
              <textarea
                className="input te-input"
                rows={3}
                translate="no"
                data-testid="avatar-text"
                value={text}
                placeholder="Escribe lo que dirá el avatar…"
                onChange={(e) => setText(e.target.value)}
              />
              <VoicePicker {...choice} />
              {ttsJob && <Progress job={ttsJob} />}
              <Licence voice={choice.voice} />
            </div>
          )}
          {source === 'mic' && (
            <>
              <RecordPanel />
              <p className="hint">Pulsa, habla y para: el avatar se crea con tu voz en la aguja.</p>
            </>
          )}
          {source === 'clip' && <div className="mt10">{ClipList}</div>}
        </>
      )}

      {!edit && source !== 'mic' && !compact && (
        <button
          className="cta block mt10"
          data-testid="avatar-make"
          disabled={working || busy || (tab === 'voice' && (source === 'text' ? !text.trim() : !pick))}
          onClick={() => (tab !== 'voice' && (source === 'text' ? !text.trim() : !pick) ? setTab('voice') : void make())}
        >
          {working || busy ? <Loader2 size={15} className="spin" /> : <UserRound size={15} />} Crear avatar
        </button>
      )}
      {!edit && !compact && <p className="hint">Personajes dibujados por Leo: no se usa IA ni internet. Muévelo y cámbiale el tamaño como a un sticker; va unido a su voz.</p>}
    </div>
  );
}
