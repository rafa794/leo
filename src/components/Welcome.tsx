import { useRef, useState } from 'react';
import GiftBow from './GiftBow';

const SEEN = 'orion.welcomed';
/** shown once, on a fresh install (before the language is picked) */
export const welcomeDue = () => {
  try {
    return !localStorage.getItem(SEEN);
  } catch {
    return false;
  }
};

/** Slide 1: a present opening, a heart rising out of it */
const ArtFree = () => (
  <svg viewBox="0 0 160 130" className="wl-art">
    <circle cx="80" cy="68" r="56" className="wl-halo" />
    <g className="wl-heart">
      <path d="M80 44c-6-11-23-8-21 6 1 9 13 16 21 22 8-6 20-13 21-22 2-14-15-17-21-6Z" />
    </g>
    <rect x="44" y="72" width="72" height="44" rx="6" className="wl-box" />
    <rect x="38" y="62" width="84" height="14" rx="4" className="wl-lid" />
    <rect x="75" y="62" width="10" height="54" className="wl-ribbon" />
    <circle cx="36" cy="40" r="2.5" className="wl-spark" />
    <circle cx="128" cy="34" r="2" className="wl-spark s2" />
    <circle cx="132" cy="92" r="2.5" className="wl-spark s3" />
  </svg>
);
/** Slide 2: the phone does the work: a chip glowing inside it, a shield, the cloud crossed out */
const ArtLocal = () => (
  <svg viewBox="0 0 160 130" className="wl-art">
    <circle cx="80" cy="68" r="56" className="wl-halo" />
    <g className="wl-cloud">
      <path d="M118 30a10 10 0 0 0-19-3 8 8 0 0 0-2 16h21a7 7 0 0 0 0-13Z" />
      <path d="M96 24 126 50" className="wl-cross" />
    </g>
    <rect x="52" y="26" width="52" height="92" rx="10" className="wl-phone" />
    <rect x="58" y="36" width="40" height="66" rx="4" className="wl-display" />
    <rect x="68" y="56" width="20" height="20" rx="3" className="wl-chip" />
    <path d="M72 56v-5M78 56v-5M84 56v-5M72 81v-5M78 81v-5M84 81v-5M68 60h-5M68 66h-5M68 72h-5M93 60h-5M93 66h-5M93 72h-5" className="wl-pins" />
    <path d="M38 78l12-5 12 5v9c0 8-6 13-12 15-6-2-12-7-12-15Z" className="wl-shield" />
    <path d="M44 87l4 4 7-8" className="wl-tick" />
  </svg>
);

export default function Welcome({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0);
  const x0 = useRef<number | null>(null);
  const done = () => {
    try {
      localStorage.setItem(SEEN, '1');
    } catch {
      /* private mode: shows again next time, harmless */
    }
    onDone();
  };
  const slides = [
    {
      art: <ArtFree />,
      title: 'Leo es gratis. De verdad.',
      text: 'Sin anuncios, sin cuenta, sin marca de agua y sin versión «Pro». Quiero que todas las herramientas lleguen a todo el mundo, gratis y de forma segura.',
    },
    {
      art: <ArtLocal />,
      title: 'Todo pasa en tu móvil',
      text: 'Tus fotos y vídeos no se suben a ningún sitio. La IA funciona con la potencia de tu dispositivo, sin depender de grandes plataformas, y está optimizada para ir bien en móviles normales.',
    },
    {
      art: (
        <div className="wl-bows">
          {(
            [
              ['silver', 'Extras', 'Filtros, efectos, máscaras…', 1],
              ['pink', 'Inteligencia artificial', 'Quitar fondo, borrar, subtítulos…', 2],
              ['gold', 'Maquillaje', 'Maquillar a mano, looks, tutoriales', 3],
            ] as const
          ).map(([t, name, ex, n]) => (
            <div key={t} className="wl-bow-row" style={{ ['--d' as string]: `${n * 0.15}s` }}>
              <span className="wl-bow">
                <GiftBow tier={t} />
              </span>
              <span className="wl-bow-txt">
                <b>{name}</b>
                <small>{ex}</small>
              </span>
              <span className="wl-bar">
                <i style={{ width: `${n * 33.3}%` }} data-tier={t} />
              </span>
            </div>
          ))}
          <div className="wl-bow-axis">
            <span>menos trabajo</span>
            <span>más trabajo</span>
          </div>
        </div>
      ),
      title: 'Cada lazo, un regalo',
      text: 'En otros editores estas herramientas son de pago. Aquí llevan un lazo, y su color cuenta cuánto trabajo hay detrás de cada una.',
    },
  ];
  const s = slides[i];
  const last = i === slides.length - 1;
  return (
    <div
      className="wl-screen"
      onPointerDown={(e) => (x0.current = e.clientX)}
      onPointerUp={(e) => {
        if (x0.current == null) return;
        const dx = e.clientX - x0.current;
        x0.current = null;
        if (dx < -50 && !last) setI(i + 1);
        else if (dx > 50 && i) setI(i - 1);
      }}
    >
      <button className="wl-skip" onClick={done}>
        Saltar
      </button>
      <div className="wl-slide" key={i}>
        <div className="wl-art-wrap">{s.art}</div>
        <h1>{s.title}</h1>
        <p>{s.text}</p>
      </div>
      <div className="wl-foot">
        <div className="wl-dots">
          {slides.map((_, k) => (
            <button key={k} className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`${k + 1}`} />
          ))}
        </div>
        <button className="wl-next" onClick={() => (last ? done() : setI(i + 1))}>
          {last ? 'Empezar' : 'Siguiente'}
        </button>
      </div>
    </div>
  );
}
