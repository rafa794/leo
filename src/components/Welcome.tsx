import { useEffect, useRef, useState } from 'react';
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

/**
 * Leo (the loader's pixel-art dog) running on the floor under the cards, small and quiet: a present, a phone, a ball
 * next to him by card (Rafa, 23 Dec 2026). One Leo for all three cards, so he keeps running between them.
 */
function WelcomeLeo() {
  const stage = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const thing = useRef<HTMLSpanElement>(null);
  const game = useRef<{ jump: () => void; setMode: (m: 'run' | 'stand' | 'sniff' | 'sit', look?: { x: number; y: number }) => void; destroy: () => void } | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let off = false;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    void import('./loaders/leoGame').then(({ createLeoGame }) => {
      if (off || !host.current) return;
      game.current = createLeoGame(host.current, { obstacles: false });
      setReady(true);
    });
    return () => ((off = true), game.current?.destroy());
  }, []);
  // ONE scene under all the cards, never restarted (Rafa, 24 Dec 2026): Leo runs to the ball, picks it up, carries it
  // back, throws it, then stays playing with it (nudges, little pounces), calm
  useEffect(() => {
    const g = game.current, st = stage.current, dog = host.current, it = thing.current;
    if (!ready || !g || !st || !dog || !it) return;
    let stop = false;
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const W = st.clientWidth, DOG = 119; // his drawn width (192 px × 0.62)
    const B0 = it.offsetLeft; // the ball's place in the CSS
    let x = -DOG, left = false, bx = 0, by = 0, turn = 0;
    const at = (p: number, l: boolean) => (l ? `translateX(${p + DOG}px) scale(-.62, .62)` : `translateX(${p}px) scale(.62)`);
    const move = async (to: number, ms: number) => {
      const l = to < x;
      const a = dog.animate([{ transform: at(x, l) }, { transform: at(to, l) }], { duration: ms, easing: 'ease-in-out', fill: 'forwards' });
      x = to;
      left = l;
      await a.finished.catch(() => undefined);
    };
    const face = (l: boolean) => {
      left = l;
      dog.animate([{ transform: at(x, l) }], { duration: 1, fill: 'forwards' });
    };
    const ball = (ax: number, ay: number, ms: number, easing = 'cubic-bezier(.2,.7,.3,1)') => {
      const nx = ax - B0, nturn = turn + ((nx - bx) / 50) * 360;
      const a = it.animate([{ transform: `translate(${bx}px, ${by}px) rotate(${turn}deg)` }, { transform: `translate(${nx}px, ${ay}px) rotate(${nturn}deg)` }], { duration: ms, easing, fill: 'forwards' });
      bx = nx;
      by = ay;
      turn = nturn;
      return a.finished.catch(() => undefined);
    };
    const mouth = (px: number, l: boolean) => (l ? px + DOG * 0.1 : px + DOG * 0.84);
    const clampX = (v: number) => Math.max(10, Math.min(W - 26, v));
    void (async () => {
      dog.style.transform = at(x, false);
      g.setMode('run');
      await move(B0 - DOG * 0.84, 1700); // to the ball
      if (stop) return;
      g.setMode('sniff');
      await wait(500);
      await ball(mouth(x, false), -30, 220, 'ease-out'); // picks it up
      if (stop) return;
      g.setMode('run');
      const home = W * 0.04;
      await Promise.all([move(home, 1500), ball(mouth(home, true), -30, 1500, 'ease-in-out')]); // carries it back
      if (stop) return;
      face(false);
      void ball(mouth(home, false), -30, 1);
      g.setMode('stand', { x: 1, y: 0 });
      await wait(400);
      g.jump(); // and throws it
      await ball(clampX(W * 0.62), 0, 900);
      // then plays with it, calmly
      for (let n = 0; !stop; n++) {
        g.setMode('run');
        const bAbs = B0 + bx;
        const goLeft = bAbs < x + DOG * 0.5;
        await move(goLeft ? bAbs + 14 - DOG * 0.1 : bAbs - DOG * 0.84, 1200);
        if (stop) break;
        g.setMode('sniff');
        await wait(700);
        if (stop) break;
        if (n % 3 === 2) g.jump(); // now and then a little pounce
        const dir = goLeft ? -1 : 1;
        let to = bAbs + dir * (50 + Math.random() * 50);
        if (to < 14 || to > W - 26) to = bAbs - dir * 60;
        await ball(clampX(to), 0, 800); // a nudge with his nose
        g.setMode('stand', { x: to > x ? 1 : -1, y: 0.1 });
        await wait(1300);
      }
    })();
    return () => {
      stop = true;
      dog.getAnimations().forEach((a) => a.cancel());
      it.getAnimations().forEach((a) => a.cancel());
    };
  }, [ready]);
  return (
    <div className="wl-stage" ref={stage} aria-hidden onClick={() => game.current?.jump()}>
      <i className="wl-floor" />
      <span className="wl-prop ball" ref={thing} />
      <div className="wk-leo wl-leo" ref={host} />
    </div>
  );
}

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
      title: 'Leo es',
      hi: 'gratis.',
      text: 'Sin anuncios, sin marca de agua, sin versión «Pro».',
    },
    {
      art: <ArtLocal />,
      title: 'Tus fotos se quedan',
      hi: 'contigo.',
      text: 'Nada sale de tu móvil. Lo que editas es solo tuyo.',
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
            </div>
          ))}
        </div>
      ),
      title: 'Cada lazo,',
      hi: 'un regalo.',
      text: 'En otros editores estas herramientas son de pago. Aquí llevan un lazo.',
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
        <h1>
          {s.title}
          <br />
          <em>{s.hi}</em>
        </h1>
        <p>{s.text}</p>
        <div className="wl-art-wrap">{s.art}</div>
      </div>
      <WelcomeLeo />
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
