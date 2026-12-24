import { useEffect, useState } from "react";
import WorkLoader from './loaders/WorkLoader';
import { AudioLines, Download, Loader2, Play, Star } from "lucide-react";
import {
  previewVoice,
  useTts,
  voiceById,
  voiceDownloaded,
  voiceOver,
  voiceText,
  VOICE_LANGS,
  VOICES,
  type Voice,
} from "../lib/tts";
import { toggleFav, useTextFavs } from "../lib/textPresets";
import { getLang } from "../i18n";
import type { TextClip } from "../types";
import { useEditor } from "../store/editor";
import Range from "./Range";

/**
 * "Texto a voz": the bank of free voices (lib/tts.ts), used two ways:
 *  - TtsPanel: the selected text speaks (the voice goes on an audio track under it; the text stays on screen)
 *  - VoiceOverPanel ("Voz en off"): type something and only the voice goes on the timeline, at the playhead
 */

const LAST = "orion.ttsVoice";
const remembered = () => {
  try {
    return localStorage.getItem(LAST) ?? "";
  } catch {
    return "";
  }
};

/** The chosen voice and speed (the last voice used is remembered). */
import { useCompact } from "../store/layout";

export function useVoice(initial?: string, initialSpeed = 1) {
  const start =
    voiceById(initial ?? remembered()) ??
    VOICES.find((v) => v.lang === getLang()) ??
    VOICES[0];
  const [voice, setVoice] = useState<Voice>(start);
  const [speed, setSpeed] = useState(initialSpeed);
  const pick = (v: Voice) => {
    setVoice(v);
    try {
      localStorage.setItem(LAST, v.id);
    } catch {
      /* fine */
    }
  };
  return { voice, pick, speed, setSpeed };
}

/** The voice bank: languages, voices (hear them with ▶, star them), speed. */
export function VoicePicker({
  voice,
  pick,
  speed,
  setSpeed,
}: ReturnType<typeof useVoice>) {
  const favs = useTextFavs((s) => s.favs);
  const compact = useCompact();
  const busy = useTts((s) => s.busy);
  const ready = useTts((s) => s.ready);
  const [lang, setLang] = useState<Voice["lang"] | "fav">(voice.lang);
  const [have, setHave] = useState<Record<string, boolean>>({});
  useEffect(() => {
    void Promise.all(
      VOICES.map(async (v) => [v.model, await voiceDownloaded(v)] as const),
    ).then((r) => setHave(Object.fromEntries(r)));
  }, [ready.length]);
  const shown =
    lang === "fav"
      ? VOICES.filter((v) => favs.includes(`voice:${v.id}`))
      : VOICES.filter((v) => v.lang === lang);
  return (
    <>
      <div className="chips look-cats">
        <button
          className={`chip ${lang === "fav" ? "active" : ""}`}
          title="Tus voces favoritas"
          onClick={() => setLang("fav")}
        >
          <Star size={12} />
        </button>
        {VOICE_LANGS.map((l) => (
          <button
            key={l.id}
            className={`chip ${lang === l.id ? "active" : ""}`}
            data-voice-lang={l.id}
            translate="no"
            onClick={() => setLang(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
      {!shown.length && (
        <p className="hint">Marca voces con la estrella para tenerlas aquí.</p>
      )}
      {compact ? (
        // phones: a row of round voices (tap = choose and hear it), like the apps people know
        <div className="tts-row" data-testid="tts-row">
          {shown.map((v) => {
            const pb = busy[`preview:${v.id}`];
            return (
              <button
                key={v.id}
                className={`tts-face ${voice.id === v.id ? "active" : ""}`}
                data-voice={v.id}
                onClick={() => {
                  pick(v);
                  void previewVoice(v).catch(() => undefined);
                }}
              >
                <span className={`tts-disc ${/mujer/i.test(v.desc) ? "f" : ""}`}>
                  {pb ? <Loader2 size={16} className="spin" /> : v.name.slice(0, 1)}
                  {!have[v.model] && <Download size={10} className="tts-disc-dl" />}
                </span>
                <span className="tts-face-name" translate="no">{v.name}</span>
              </button>
            );
          })}
        </div>
      ) : (
      <div className="tts-voices">
        {shown.map((v) => {
          const pb = busy[`preview:${v.id}`];
          const fav = favs.includes(`voice:${v.id}`);
          return (
            <button
              key={v.id}
              className={`tts-voice ${voice.id === v.id ? "active" : ""}`}
              data-voice={v.id}
              onClick={() => pick(v)}
            >
              <span className="tts-name" translate="no">
                {v.name}
              </span>
              <span className="tts-desc">{v.desc}</span>
              <span className="tts-tools">
                <span
                  role="button"
                  className="tts-play"
                  title={
                    have[v.model]
                      ? "Escuchar"
                      : `Escuchar (descarga ${v.mb} MB la primera vez)`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    pick(v);
                    void previewVoice(v).catch((err) =>
                      useEditor
                        .getState()
                        .setStatus(
                          `No se pudo escuchar la voz: ${err instanceof Error ? err.message : String(err)}`,
                        ),
                    );
                  }}
                >
                  {pb ? (
                    <Loader2 size={13} className="spin" />
                  ) : (
                    <Play size={13} fill="currentColor" />
                  )}
                </span>
                {!have[v.model] && (
                  <span
                    className="tts-dl"
                    title={`Se descarga una vez (${v.mb} MB)`}
                  >
                    <Download size={11} />
                  </span>
                )}
                <span
                  role="button"
                  className={`te-fav static ${fav ? "on" : ""}`}
                  title={fav ? "Quitar de favoritas" : "Favorita"}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFav(`voice:${v.id}`);
                  }}
                >
                  <Star size={12} fill={fav ? "currentColor" : "none"} />
                </span>
              </span>
            </button>
          );
        })}
      </div>
      )}
      {compact ? (
        <div className="subtabs tts-speed">
          {([[0.8, "Lenta"], [1, "Normal"], [1.25, "Rápida"], [1.5, "Muy rápida"]] as [number, string][]).map(([v, l]) => (
            <button key={v} className={Math.abs(speed - v) < 0.01 ? "active" : ""} onClick={() => setSpeed(v)}>
              {l}
            </button>
          ))}
        </div>
      ) : (
      <div className="field te-slider">
        <label>
          Velocidad <b>{`${speed.toFixed(2)}×`}</b>
        </label>
        <Range
          min={0.5}
          max={2}
          step={0.05}
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          onDoubleClick={() => setSpeed(1)}
        />
      </div>
      )}
    </>
  );
}

export function Progress({
  job,
}: {
  job: { stage: "download" | "speak"; p: number };
}) {
  const [hidden, setHidden] = useState(false); // «Seguir editando»: the voice goes on, this line shows it
  return (
    <div className="track-run">
      <div className="row" style={{ alignItems: "center", gap: 8 }}>
        <Loader2 size={14} className="spin" />
        <span>
          {job.stage === "download"
            ? `Descargando la voz… ${Math.round(job.p * 100)} %`
            : "Creando la voz…"}
        </span>
      </div>
      {!hidden && (
        <WorkLoader
          label={job.stage === "download" ? "Preparando la voz…" : "Creando la voz…"}
          progress={job.stage === "download" ? job.p : undefined}
          onCancel={null}
          onHide={() => setHidden(true)}
        />
      )}
    </div>
  );
}

export const Licence = ({ voice }: { voice: Voice }) => (useCompact() ? null : <LicenceText voice={voice} />);
const LicenceText = ({ voice }: { voice: Voice }) => (
  <>
    <p className="hint">{`Cada voz se descarga una vez (${voice.mb} MB) y luego funciona sin internet. Todo se crea en tu dispositivo.`}</p>
    <p className="hint">{`Voz «${voice.name}»: licencia ${voice.license} (Piper, voces libres; créditos en Licencias).`}</p>
  </>
);

/** The selected text speaks: its voice goes on an audio track under it. */
export default function TtsPanel({ clip }: { clip: TextClip }) {
  const choice = useVoice(clip.tts?.voice, clip.tts?.speed ?? 1);
  const job = useTts((s) => s.busy[`text:${clip.id}`]);
  return (
    <div className="tts-panel">
      <VoicePicker {...choice} />
      {job ? (
        <Progress job={job} />
      ) : (
        <button
          className="btn primary block"
          data-testid="tts-make"
          disabled={!clip.text.trim()}
          onClick={() => void voiceText(clip.id, choice.voice, choice.speed)}
        >
          <AudioLines size={15} />{" "}
          {clip.tts ? "Volver a crear la voz" : "Crear la voz"}
        </button>
      )}
      <p className="hint">
        La voz lee este texto y se pone en una pista de audio, debajo de él.
        ¿Solo la voz, sin texto en pantalla? Usa «Voz en off» (en Audio).
      </p>
      <Licence voice={choice.voice} />
    </div>
  );
}

let draft = "";

/** "Voz en off": a voice from what you type, at the playhead, without any text on screen. */
export function VoiceOverPanel() {
  const choice = useVoice();
  const [text, setText] = useState(draft);
  const job = useTts((s) => s.busy.voiceover);
  return (
    <div className="tts-panel voiceover">
      <textarea
        className="input te-input"
        rows={4}
        translate="no"
        data-testid="voiceover-text"
        value={text}
        placeholder="Escribe lo que dirá la voz…"
        onChange={(e) => setText((draft = e.target.value))}
      />
      <VoicePicker {...choice} />
      {job ? (
        <Progress job={job} />
      ) : (
        <button
          className="btn primary block"
          data-testid="voiceover-make"
          disabled={!text.trim()}
          onClick={() => void voiceOver(text, choice.voice, choice.speed)}
        >
          <AudioLines size={15} /> Crear voz en off
        </button>
      )}
      <p className="hint">
        Solo se oye: va en una pista de audio, en la aguja, y no sale ningún
        texto en pantalla. Para que el texto también se vea, añade un texto y
        usa su pestaña «Texto a voz».
      </p>
      <Licence voice={choice.voice} />
    </div>
  );
}
