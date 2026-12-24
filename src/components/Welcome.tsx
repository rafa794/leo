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
    // the ball only moves when Leo touches it (Rafa, 24 Dec 2026): carried in his mouth, thrown, nudged with his nose
    const ball = (frames: { x: number; y: number }[], ms: number, easing = 'cubic-bezier(.2,.7,.3,1)') => {
      const start = { x: bx, y: by, r: turn };
      const last = frames[frames.length - 1];
      const nx = last.x - B0, nturn = turn + ((nx - bx) / 50) * 360;
      const kf = [{ transform: `translate(${start.x}px, ${start.y}px) rotate(${start.r}deg)` }, ...frames.map((f, i) => ({ transform: `translate(${f.x - B0}px, ${f.y}px) rotate(${start.r + ((nturn - start.r) * (i + 1)) / frames.length}deg)` }))];
      const a = it.animate(kf, { duration: ms, easing, fill: 'forwards' });
      bx = nx;
      by = last.y;
      turn = nturn;
      return a.finished.catch(() => undefined);
    };
    // where his nose is (the black nose pixels, his face in profile): 83 px from his left looking right, 36 px
    // mirrored (his ear sticks out 10 px further: never measure the outline); his mouth ~22 px above the resting ball
    const nose = (px: number, l: boolean) => (l ? px + 36 : px + 83);
    const P = { x: 1, y: 0.2 }; // his face in profile while he plays (the ball at his nose, not his ear)
    const BALL = 16, MOUTH_Y = -22;
    const inMouth = (px: number, l: boolean) => ({ x: l ? nose(px, l) - BALL + 7 : nose(px, l) - 7, y: MOUTH_Y });
    const clampX = (v: number) => Math.max(8, Math.min(W - BALL - 8, v));
    // a quick lunge of his head forward (the touch), then back
    const lunge = (l: boolean) => dog.animate([{ transform: at(x, l) }, { transform: at(x + (l ? -7 : 7), l) }, { transform: at(x, l) }], { duration: 260, easing: 'ease-out' });
    void (async () => {
      dog.style.transform = at(x, false);
      g.setMode('run', P);
      await move(B0 - 84, 1700); // nose to the ball
      if (stop) return;
      g.setMode('sniff', { x: 1, y: 0.7 });
      await wait(450);
      if (stop) return;
      lunge(false);
      await ball([inMouth(x, false)], 200, 'ease-out'); // picks it up in his mouth
      g.setMode('run', P);
      const home = W * 0.04 + 40;
      const carry = (to: number, ms: number, l: boolean) =>
        Promise.all([move(to, ms), it.animate([{ transform: `translate(${bx}px, ${by}px) rotate(${turn}deg)` }, { transform: `translate(${inMouth(to, l).x - B0}px, ${MOUTH_Y}px) rotate(${turn}deg)` }], { duration: ms, easing: 'ease-in-out', fill: 'forwards' }).finished.catch(() => undefined)]).then(() => void ((bx = inMouth(to, l).x - B0), (by = MOUTH_Y)));
      void ball([inMouth(x, true)], 120); // (turns round with it)
      face(true);
      await carry(home, 1500, true); // carries it back
      if (stop) return;
      face(false);
      void ball([inMouth(x, false)], 120);
      g.setMode('stand', { x: 1, y: 0 });
      await wait(450);
      if (stop) return;
      g.jump(); // and throws it: an arc, then it rolls
      const land = clampX(W * 0.62);
      await ball([{ x: (B0 + bx + land) / 2, y: -46 }, { x: land, y: 0 }], 700, 'linear');
      await ball([{ x: clampX(land + 24), y: 0 }], 500);
      // then plays with it, calmly: goes to it, sniffs, nudges it with his nose the way he faces
      for (let n = 0; !stop; n++) {
        const bAbs = B0 + bx;
        const tossNow = n % 3 === 1 && bAbs > 130; // his toss: he goes round to face it from the left
        const l = !tossNow && bAbs + BALL / 2 < x + 59; // the ball is behind him
        g.setMode('run', P);
        await move(l ? bAbs + BALL - 36 : bAbs - 84, 1100);
        if (stop) break;
        g.setMode('sniff', { x: 1, y: 0.7 });
        await wait(600);
        if (stop) break;
        // room ahead? else he turns and pushes it back the other way
        let dir = l ? -1 : 1;
        if (!tossNow && ((dir < 0 && bAbs < 70) || (dir > 0 && bAbs > W - 70))) {
          // no room ahead: he hops over it to the other side and pushes it back
          g.setMode('run', P);
          g.jump();
          await move(dir > 0 ? bAbs + BALL - 36 : bAbs - 84, 700);
          dir = -dir;
          face(dir < 0);
          g.setMode('sniff', { x: 1, y: 0.7 });
          await wait(350);
          if (stop) break;
        }
        // now and then (like Rafa's dog): picks it up facing right, a jerk of the neck, and tosses it back over his head
        if (tossNow) {
          face(false);
          lunge(false);
          await ball([inMouth(x, false)], 200, 'ease-out');
          g.setMode('stand', P);
          await wait(350);
          if (stop) break;
          const base = at(x, false);
          await dog.animate([{ transform: base }, { transform: `${base} rotate(5deg)` }], { duration: 220, easing: 'ease-out' }).finished.catch(() => undefined); // winds up, head down
          if (stop) break;
          void dog.animate([{ transform: `${base} rotate(5deg)` }, { transform: `${base} rotate(-9deg)` }, { transform: base }], { duration: 420, easing: 'cubic-bezier(.3,1.4,.5,1)' }); // the jerk up and back
          const back = clampX(x - 70 - Math.random() * 40);
          await ball([{ x: x + 40, y: -70 }, { x: back, y: 0 }], 750, 'cubic-bezier(.3,.6,.6,1)');
          g.setMode('stand', { x: -1, y: 0.2 }); // looks where it went
          await wait(1100);
          continue;
        }
        lunge(dir < 0);
        if (n % 3 === 2) g.jump(); // now and then a pounce
        await ball([{ x: clampX(bAbs + dir * (45 + Math.random() * 45)), y: 0 }], 750); // the push
        g.setMode('stand', { x: dir, y: 0.1 });
        await wait(1200);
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
  const [dx, setDx] = useState(0);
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
  const last = i === slides.length - 1;
  return (
    <div
      className="wl-screen"
      onPointerDown={(e) => ((x0.current = e.clientX), setDx(0))}
      onPointerMove={(e) => {
        if (x0.current == null) return;
        let d = e.clientX - x0.current;
        if ((d > 0 && !i) || (d < 0 && last)) d /= 3; // a little give at the ends
        setDx(d);
      }}
      onPointerUp={(e) => {
        if (x0.current == null) return;
        const d = e.clientX - x0.current;
        x0.current = null;
        setDx(0);
        if (d < -50 && !last) setI(i + 1);
        else if (d > 50 && i) setI(i - 1);
      }}
      onPointerCancel={() => ((x0.current = null), setDx(0))}
    >
      <button className="wl-skip" onClick={done}>
        Saltar
      </button>
      {/* the cards follow the finger while dragging (Rafa, 24 Dec 2026), then settle on the next one */}
      <div className="wl-viewport">
        <div className={`wl-track ${dx ? 'dragging' : ''}`} style={{ transform: `translateX(calc(${-i * 100}% + ${dx}px))` }}>
          {slides.map((sl, k) => (
            <div className="wl-slide" key={k} aria-hidden={k !== i}>
              <h1>
                {sl.title}
                <br />
                <em>{sl.hi}</em>
              </h1>
              <p>{sl.text}</p>
              <div className="wl-art-wrap">{sl.art}</div>
            </div>
          ))}
        </div>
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
