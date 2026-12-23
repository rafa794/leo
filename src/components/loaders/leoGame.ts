/**
 * Leo the dog, for loader 2's little game («Toca para que Leo salte»), taken from the pixel-art mascot of Rafa's store
 * page (Rafa Store/leo.js): ONLY his body, the pixelation, running and jumping (no speech bubbles, no scenes, nothing
 * that touches the page). A hidden, articulated SVG skeleton (legs with inverse kinematics, ears and tail on springs)
 * is redrawn 13 times a second on a 96 × 80 grid with a fixed palette, a one-pixel outline and a hand-set face, shown
 * with `image-rendering: pixelated`.
 *
 * Obstacles (a bone, a stone, a cone) come from the right to be jumped; a hit = a stumble and the count back to 0
 * (best kept in `orion.leoBest`).
 *
 * Fluidity (his rule): every frame only does arithmetic (the springs, where the obstacles are); the SVG and the pixels
 * are touched 13 times a second (a few ms each), the jump moves the canvas with a CSS transform and the obstacles slide
 * with Web Animations. Loaded only when the game shows.
 */

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const f1 = (n: number) => n.toFixed(1);

type Pose = Record<string, number | number[] | string>;
const POSE: Record<string, Pose> = {
  pie: { hx: -44, hy: -74, cx: 36, cy: -80, kx: 62, ky: -134, kr: 0, rn: [-48, 0], rf: [-34, 0], fn: [40, 0], ff: [28, 0], cola: -62, amp: 16, vel: 9, boca: 0, ojos: 'abre', parp: 0, oi: 0, od: 0 },
  agacha: { hx: -42, hy: -52, cx: 34, cy: -54, kx: 62, ky: -100, kr: 6, cola: -50, amp: 6, vel: 10 },
  vuela: { hx: -46, hy: -78, cx: 36, cy: -88, kx: 66, ky: -138, kr: -8, rn: [-94, -30], rf: [-82, -26], fn: [86, -44], ff: [74, -38], cola: -30, amp: 5, vel: 12, oi: 30, od: -30 },
};
const N = ['hx', 'hy', 'cx', 'cy', 'kx', 'ky', 'kr', 'cola', 'amp', 'vel', 'boca', 'parp', 'oi', 'od'] as const;
const LEGS = ['rn', 'rf', 'fn', 'ff'] as const;
const PAL = ['#dc954c', '#9c5626', '#b06f30', '#fff4e0', '#e0312f', '#ffcb3c', '#1a1010', '#f0737f'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
const COLORS = '--pelo:#dc954c;--cabeza:#dc954c;--oreja:#9c5626;--lejos:#b06f30;--pata:#dc954c;--blanco:#fff4e0;--calcetin:#fff4e0;--linea:#2b1710;--tinta:transparent;--nariz:#1a1010;--rosa:#f0737f;--collar:#e0312f;--ojo:#1a1010';

const pata = (n: string) =>
  `<g id="lg-p${n}"><path class="ol a"/><path class="ol b"/><g class="${n[1] == 'n' ? 'felpa' : ''}"><path class="m a"/><path class="m b"/></g><path class="so"/><path class="c"/><g class="pie"><path d="M-11 1C-13 -9 -5 -14 4 -13C14 -12 19 -6 18 1C17 4 -10 4 -11 1Z" fill="var(--calcetin)" stroke="var(--tinta)" stroke-width="2.6"/><path d="M5 -1V-5.500M11 -1V-5" stroke="#b89c86" stroke-width="1.700" stroke-linecap="round"/></g></g>`;
// (Rafa Store's drawing, ids prefixed «lg-»; the shadow, the page clip and the props are left out)
const DRAWING = `<svg viewBox="-160 -250 320 320" xmlns="http://www.w3.org/2000/svg" width="320" height="320" style="${COLORS}">
<g id="lg-raiz"><g>
<g id="lg-cola"><path class="ol"/><path class="m"/><path class="p"/></g>
${pata('rf')}${pata('ff')}
<g class="felpa"><path id="lg-cuerpo" fill="var(--pelo)" stroke="var(--tinta)" stroke-width="4"/></g>
<g id="lg-pecho"><path d="M-6 -40C26 -44 50 -20 46 14C42 40 14 50 -10 40C2 26 -4 12 4 0C-6 -10 -14 -24 -6 -40Z" fill="var(--blanco)"/></g>
${pata('rn')}${pata('fn')}
<g id="lg-cab"><g transform="scale(.44) translate(-200 -178)">
 <g id="lg-collar"><path d="M140 258Q204 304 264 252" fill="none" stroke="var(--tinta)" stroke-width="30" stroke-linecap="round"/><path d="M140 258Q204 304 264 252" fill="none" stroke="var(--collar)" stroke-width="20" stroke-linecap="round"/><path d="M146 256Q204 296 258 250" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="5" stroke-linecap="round"/><g id="lg-chapa"><circle cx="204" cy="300" r="16" fill="#ffd257" stroke="#b27a0c" stroke-width="3"/><path id="lg-chapaL" d="M199 292V307H209" fill="none" stroke="#8a5a00" stroke-width="4" stroke-linecap="round"/></g></g>
 <g class="felpa"><path d="M188 63C172 50 180 36 192 42C190 26 208 26 208 40C222 30 232 46 216 63C272 68 302 112 300 170C300 190 306 198 310 208C302 208 298 210 294 214C280 254 246 276 200 276C154 276 120 254 106 214C102 210 98 208 90 208C94 198 100 190 100 170C98 112 136 66 200 62Z" fill="var(--cabeza)" stroke="var(--tinta)" stroke-width="9"/></g>
 <g id="lg-cara"><g class="felpa"><path d="M162 72C178 64 226 62 242 72C252 94 224 112 220 136C217 158 230 168 248 184C260 196 264 210 262 224L138 224C136 208 142 196 154 184C172 170 183 158 181 136C178 112 154 96 162 72Z" fill="var(--blanco)"/></g>
  <g id="lg-cejas" fill="none" stroke="var(--linea)" stroke-width="8" stroke-linecap="round" opacity=".75"><path d="M130 126Q146 114 162 123"/><path d="M240 123Q256 114 272 126"/></g>
  <g id="lg-ojos">${[150, 252].map((x) => `<g class="ojo" transform="translate(${x} 162)"><g class="abre"><ellipse rx="18.500" ry="22" fill="var(--ojo)"/></g></g>`).join('')}</g></g>
 <g id="lg-hocico"><path id="lg-boca" fill="#5b1b22" stroke="var(--linea)" stroke-width="5"/><path id="lg-lengua" fill="#f08a92"/><path id="lg-lenguaR" fill="none" stroke="#cf626d" stroke-width="3.500" stroke-linecap="round"/>
  <g class="felpa"><path d="M200 182C226 178 262 190 264 222C266 246 234 254 214 246C208 243 204 240 201 236C198 240 194 243 188 246C168 254 136 246 138 222C140 190 174 178 200 182Z" fill="var(--blanco)"/></g>
  <path id="lg-nariz" d="M168 196C168 180 184 176 201 176C218 176 234 180 234 196C234 212 216 224 201 224C186 224 168 212 168 196Z" fill="var(--nariz)" stroke="var(--tinta)" stroke-width="4"/></g>
 <g id="lg-orI"><g class="felpa"><path d="M128 92C86 78 54 122 46 186C40 240 56 284 86 282C118 280 132 230 138 186C142 150 152 118 128 92Z" fill="var(--oreja)" stroke="var(--tinta)" stroke-width="9"/></g></g>
 <g id="lg-orD"><g class="felpa"><path d="M272 92C314 78 346 122 354 186C360 240 344 284 314 282C282 280 270 230 262 186C258 150 248 118 272 92Z" fill="var(--oreja)" stroke="var(--tinta)" stroke-width="9"/></g></g>
</g></g>
</g></g></svg>`;

const ik = (ax: number, ay: number, bx: number, by: number, l1: number, l2: number, s: number) => {
  const dx = bx - ax, dy = by - ay, d = clamp(Math.hypot(dx, dy), 8, l1 + l2 - 0.5), g = Math.atan2(dy, dx), a = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  return [ax + l1 * Math.cos(g + s * a), ay + l1 * Math.sin(g + s * a), ax + d * Math.cos(g), ay + d * Math.sin(g)];
};

/** Puts Leo, running, in `host`; `jump()` on a tap; `destroy()` takes everything away. */
/** `obstacles: false` = only Leo running (the welcome cards, the opening): no obstacles, no count. */
export function createLeoGame(host: HTMLElement, { obstacles: withObstacles = true }: { obstacles?: boolean } = {}) {
  const box = document.createElement('div');
  // the skeleton: laid out (getCTM needs it) but never seen, and kept out of the page's layout
  box.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;contain:strict';
  box.innerHTML = DRAWING;
  const svg = box.firstElementChild as SVGSVGElement;
  const pix = document.createElement('canvas');
  pix.width = 96;
  pix.height = 80;
  pix.className = 'wk-leo-pix';
  // the ground going by (a CSS transform animation: the compositor's, not this page's)
  const ground = document.createElement('div');
  ground.className = 'wk-ground';
  ground.innerHTML = '<i></i>';
  const score = document.createElement('div');
  score.className = 'wk-score';
  host.append(box, ground, pix, score);
  const q = <T extends Element = SVGGraphicsElement>(s: string, r: ParentNode = svg) => r.querySelector(s) as T;
  const qa = (s: string, r: ParentNode = svg) => [...r.querySelectorAll<SVGGraphicsElement>(s)];
  const E = (id: string) => q(`#lg-${id}`);
  const patas: Record<string, SVGGElement> = { rf: E('prf') as SVGGElement, ff: E('pff') as SVGGElement, rn: E('prn') as SVGGElement, fn: E('pfn') as SVGGElement };
  for (const [k, g] of Object.entries(patas)) {
    const lejos = k[1] == 'f', trasera = k[0] == 'r', col = lejos ? 'var(--lejos)' : 'var(--pata)';
    const s = (c: string, w: number, st: string) => q(c, g).setAttribute('style', `fill:none;stroke:${st};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round`);
    s('.ol.a', 27, 'var(--tinta)'); s('.ol.b', trasera ? 46 : 33, 'var(--tinta)'); s('.m.a', 20, col); s('.m.b', trasera ? 39 : 26, col); s('.so', 5, '#6b3d18'); s('.c', 17, 'var(--calcetin)');
    q<SVGElement>('.so', g).style.opacity = '.14';
  }
  const st = (p: Element, w: number, c: string) => p.setAttribute('style', `fill:none;stroke:${c};stroke-width:${w};stroke-linecap:round`);
  st(q('#lg-cola .ol'), 20, 'var(--tinta)'); st(q('#lg-cola .m'), 14, 'var(--pata)'); st(q('#lg-cola .p'), 12, 'var(--calcetin)');

  // ---------- state ----------
  const T: Record<string, any> = {}, C: Record<string, any> = {};
  let suave = 12;
  const pon = (n: string, extra: Pose = {}) => void Object.assign(T, structuredClone({ ...POSE.pie, ...POSE[n], ...extra }));
  pon('pie', { amp: 20, vel: 12, boca: 0.6 });
  for (const k of N) C[k] = T[k];
  for (const k of LEGS) C[k] = [...T[k]];
  let fase = 0, aire = false, alto = 0, aplasta = 0, vAplasta = 0, parpadeo = 2, tiempo = 0, tPix = 1, last = performance.now(), raf = 0, gone = false;
  const mira = { x: 0.75, y: 0.1, tx: 0.75, ty: 0.1 }, oreja = { i: 0, vi: 0, d: 0, vd: 0 }, ant = { x: 0, y: 0 };
  const P = { hx: 0, hy: 0, cx: 0, cy: 0, kx: 0, ky: 0 };
  // what he does when not jumping (the welcome cards move him around): run on the spot, stand, sniff the floor, sit
  let modo: 'run' | 'stand' | 'sniff' | 'sit' = 'run';
  const corriendo = () => !aire && modo === 'run';

  // ---------- every frame: arithmetic only ----------
  const step = (dt: number) => {
    tiempo += dt;
    const k = 1 - Math.exp(-suave * dt);
    for (const n of N) C[n] = mix(C[n], T[n], k);
    // running on the spot (the store's «anda» at a run, slowed so 13 pictures a second still read as a gait)
    if (corriendo()) {
      fase += dt * 11;
      for (const [n, b, f] of [['rn', -46, 0], ['fn', 40, Math.PI], ['rf', -36, Math.PI], ['ff', 30, 0]] as const) {
        const a = fase + f;
        T[n] = [b + Math.cos(a) * 30, -Math.max(0, -Math.sin(a)) * 18];
      }
      T.kr = Math.sin(fase * 2) * 2;
    } else if (!aire && modo === 'sniff') {
      // nose on the floor, little sniffs
      T.kr = 10 + Math.sin(tiempo * 14) * 3;
      mira.ty = 0.7;
    }
    for (const n of LEGS) {
      const kk = corriendo() ? 1 - Math.exp(-40 * dt) : k;
      C[n][0] = mix(C[n][0], T[n][0], kk);
      C[n][1] = mix(C[n][1], T[n][1], kk);
    }
    const resp = Math.sin(tiempo * 2.6) * 1.3, bob = corriendo() ? Math.abs(Math.sin(fase)) * 4 : 0;
    P.hx = C.hx; P.hy = C.hy - bob * 0.8; P.cx = C.cx; P.cy = C.cy - bob - resp; P.kx = C.kx; P.ky = C.ky - bob * 1.4 - resp * 1.4;
    const km = 1 - Math.exp(-9 * dt);
    mira.x = mix(mira.x, mira.tx, km); mira.y = mix(mira.y, mira.ty, km);
    // ears: a spring that answers the head's movement
    const kX = P.kx * 0.4, kY = -alto + P.ky * 0.4, vx = clamp((kX - ant.x) / dt, -900, 900), vy = clamp((kY - ant.y) / dt, -900, 900);
    ant.x = kX; ant.y = kY;
    for (const [a, v, obj] of [['i', 'vi', C.oi + vx * 0.035 + vy * 0.05], ['d', 'vd', C.od + vx * 0.035 - vy * 0.05]] as const) {
      oreja[v] += ((obj - oreja[a]) * 170 - oreja[v] * 11) * dt;
      oreja[a] = clamp(oreja[a] + oreja[v] * dt, -65, 65);
    }
    vAplasta += (-aplasta * 260 - vAplasta * 15) * dt;
    aplasta += vAplasta * dt;
    parpadeo -= dt;
    if (parpadeo < -0.14) parpadeo = rnd(1.6, 4.5);
  };

  // ---------- 13 times a second: the skeleton, then the pixels ----------
  const draw = () => {
    const { hx, hy, cx, cy, kx, ky } = P;
    const resp = Math.sin(tiempo * 2.6) * 1.3;
    const L = Math.hypot(cx - hx, cy - hy), an = (Math.atan2(cy - hy, cx - hx) * 180) / Math.PI, rh = 31, rc = 35 + resp * 0.5;
    const d = `M${-rh} 0C${-rh} ${-rh * 0.75} ${-rh * 0.5} ${-rh} 0 ${-rh}C${f1(L * 0.35)} ${-rh * 0.86} ${f1(L * 0.65)} ${-rc} ${f1(L)} ${-rc}C${f1(L + rc * 0.6)} ${-rc} ${f1(L + rc)} ${-rc * 0.55} ${f1(L + rc)} 0C${f1(L + rc)} ${rc * 0.6} ${f1(L + rc * 0.55)} ${rc} ${f1(L)} ${rc}C${f1(L * 0.65)} ${rc * 0.88} ${f1(L * 0.35)} ${rh * 0.72} 0 ${rh}C${-rh * 0.55} ${rh} ${-rh} ${rh * 0.6} ${-rh} 0Z`;
    E('cuerpo').setAttribute('d', d);
    E('cuerpo').setAttribute('transform', `translate(${f1(hx)} ${f1(hy)}) rotate(${f1(an)})`);
    E('pecho').setAttribute('transform', `translate(${f1(cx)} ${f1(cy)}) rotate(${f1(an * 0.6)})`);
    for (const [n, g] of Object.entries(patas)) {
      const tras = n[0] == 'r', lejos = n[1] == 'f', ax = tras ? hx + (lejos ? 8 : -2) : cx + (lejos ? 6 : -4), ay = tras ? hy + 6 : cy + 14, p = C[n];
      const [nx, ny, bx, by] = ik(ax, ay, p[0], p[1] - 7, 34, 36, tras ? -1 : 1), qx = mix((ax + bx) / 2, nx, 1.25), qy = mix((ay + by) / 2, ny, 1.25);
      const en = (t: number) => [(1 - t) ** 2 * ax + 2 * (1 - t) * t * qx + t * t * bx, (1 - t) ** 2 * ay + 2 * (1 - t) * t * qy + t * t * by];
      const a = `M${f1(ax)} ${f1(ay)}Q${f1(qx)} ${f1(qy)} ${f1(bx)} ${f1(by)}`, [mx, my] = en(tras ? 0.34 : 0.3), b = `M${f1(ax)} ${f1(ay)}L${f1(mx)} ${f1(my)}`;
      q('.ol.a', g).setAttribute('d', a); q('.m.a', g).setAttribute('d', a); q('.ol.b', g).setAttribute('d', b); q('.m.b', g).setAttribute('d', b);
      const [sx, sy] = en(0.66), [tx, ty] = en(0.84);
      q('.c', g).setAttribute('d', `M${f1(sx)} ${f1(sy)}L${f1(tx)} ${f1(ty)}L${f1(bx)} ${f1(by)}`);
      q('.so', g).setAttribute('d', lejos ? '' : `M${f1(en(0.3)[0] - 9)} ${f1(en(0.3)[1])}L${f1(sx - 8)} ${f1(sy)}`);
      const up = clamp(-p[1] / 40, 0, 1);
      q('.pie', g).setAttribute('transform', `translate(${f1(bx)} ${f1(by + 7)}) rotate(${f1(up * (tras ? -30 : 34))})`);
    }
    // the tail, its tip a little late
    const ca = ((C.cola + Math.sin(tiempo * C.vel) * C.amp) * Math.PI) / 180, cb = ((C.cola - 26 + Math.sin(tiempo * C.vel - 0.9) * C.amp * 1.7) * Math.PI) / 180, qx = hx - 24, qy = hy - 12;
    const mx = qx - Math.cos(ca) * 26, my = qy + Math.sin(ca) * 26, ex = mx - Math.cos(cb) * 26, ey = my + Math.sin(cb) * 26, cd = `M${f1(qx + 6)} ${f1(qy + 4)}Q${f1(mx)} ${f1(my)} ${f1(ex)} ${f1(ey)}`;
    q('#lg-cola .ol').setAttribute('d', cd); q('#lg-cola .m').setAttribute('d', cd);
    q('#lg-cola .p').setAttribute('d', `M${f1(mix(mx, ex, 0.62))} ${f1(mix(my, ey, 0.62))}L${f1(ex)} ${f1(ey)}`);
    E('cab').setAttribute('transform', `translate(${f1(kx)} ${f1(ky)}) rotate(${f1(C.kr + mira.x * 5 * (1 - Math.abs(mira.y)))})`);
    E('cara').setAttribute('transform', `translate(${f1(mira.x * 14)} ${f1(mira.y * 11)})`);
    E('hocico').setAttribute('transform', `translate(${f1(mira.x * 25)} ${f1(mira.y * 18)})`);
    E('orI').setAttribute('transform', `translate(${f1(-14 - mira.x * 9)} ${f1(-mira.y * 6)}) rotate(${f1(oreja.i)} 124 96)`);
    E('orD').setAttribute('transform', `translate(${f1(14 - mira.x * 9)} ${f1(-mira.y * 6)}) rotate(${f1(oreja.d)} 276 96)`);
    const bo = C.boca, bh = bo * 34;
    E('boca').setAttribute('d', bo < 0.04 ? '' : `M164 236Q201 254 238 236Q240 ${f1(246 + bh)} 201 ${f1(250 + bh)}Q162 ${f1(246 + bh)} 164 236Z`);
    const lj = Math.sin(tiempo * 11) * 3 * bo;
    E('lengua').setAttribute('d', bo < 0.04 ? '' : `M182 ${f1(244 + bh * 0.3)}Q201 ${f1(238 + bh * 0.2)} 220 ${f1(244 + bh * 0.3)}L219 ${f1(250 + bh * 1.15 + lj)}Q201 ${f1(266 + bh * 1.25 + lj)} 183 ${f1(250 + bh * 1.15 + lj)}Z`);
    E('lenguaR').setAttribute('d', bo < 0.04 ? '' : `M201 ${f1(248 + bh * 0.3)}V${f1(248 + bh * 1.1 + lj)}`);
    E('chapa').setAttribute('transform', `rotate(${f1(clamp(-(P.kx - ant.x) * 0.04, -35, 35))} 204 286)`);
    E('raiz').setAttribute('transform', `scale(${(1 + aplasta * 0.5).toFixed(3)} ${(1 - aplasta).toFixed(3)})`);
    pixela();
  };

  // ---------- pixels (the store's pixela(), without the page clip) ----------
  const pc = pix.getContext('2d', { willReadFrequently: true })!;
  let piezas: { e: SVGGraphicsElement; f: string | 0; k: string | 0; w: number; pecho: boolean }[] | null = null;
  const lista = () =>
    qa('path,ellipse,circle')
      .filter((e) => !e.closest('#lg-ojos,#lg-cejas') && !e.closest('[opacity],[stroke-opacity]') && !e.matches('.so,.ol,#lg-nariz,#lg-boca,#lg-lengua,#lg-lenguaR,#lg-chapaL,[stroke="#b89c86"]') && !(e.closest('#lg-hocico') && !e.closest('.felpa')))
      .map((e) => {
        const c = getComputedStyle(e), f = c.fill, k = c.stroke;
        return { e, f: f == 'none' ? 0 : f, k: k == 'none' || k == 'rgba(0, 0, 0, 0)' ? 0 : k, w: parseFloat(c.strokeWidth) || 1, pecho: !!e.closest('#lg-pecho') } as const;
      });
  const pixela = () => {
    if (!piezas) piezas = lista();
    const K = 0.2, g = pc;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, 96, 80);
    g.lineCap = g.lineJoin = 'round';
    const base = new DOMMatrix().scale(K).translate(240, 250).translate(-160, -250), M = (e: SVGGraphicsElement) => base.multiply(DOMMatrix.fromMatrix(e.getCTM() ?? undefined));
    for (const z of piezas) {
      g.save();
      if (z.pecho) {
        const c = E('cuerpo');
        g.setTransform(M(c));
        g.clip(new Path2D(c.getAttribute('d') ?? ''));
      }
      const m = M(z.e), esc = Math.hypot(m.b, m.d) || K;
      g.setTransform(m);
      let p: Path2D;
      if (z.e.tagName == 'path') {
        const d = z.e.getAttribute('d');
        if (!d) { g.restore(); continue; }
        p = new Path2D(d);
      } else {
        p = new Path2D();
        const a = (n: string) => +(z.e.getAttribute(n) || 0), rr = a('r');
        p.ellipse(a('cx'), a('cy'), rr || a('rx'), rr || a('ry'), 0, 0, 7);
      }
      if (z.f) { g.fillStyle = z.f; g.fill(p); }
      if (z.k) { g.strokeStyle = z.k; g.lineWidth = Math.max(z.w, 1.1 / esc); g.stroke(p); }
      g.restore();
    }
    // palette, outline and light
    const im = g.getImageData(0, 0, 96, 80), d = im.data, t = new Int8Array(7680).fill(-1);
    for (let i = 0; i < 7680; i++) {
      if (d[i * 4 + 3] < 120) continue;
      let b = 1e9;
      PAL.forEach((c, n) => { const q2 = (c[0] - d[i * 4]) ** 2 + (c[1] - d[i * 4 + 1]) ** 2 * 1.4 + (c[2] - d[i * 4 + 2]) ** 2; if (q2 < b) { b = q2; t[i] = n; } });
    }
    const pone = (x: number, y: number, c: number[]) => { if (x < 0 || y < 0 || x > 95 || y > 79) return; const i = (y * 96 + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; };
    const hay = (x: number, y: number) => x >= 0 && y >= 0 && x < 96 && y < 80 && t[y * 96 + x] >= 0, BR = [43, 23, 16], NE = [26, 16, 16], BL = [255, 255, 255];
    for (let y = 0; y < 80; y++)
      for (let x = 0; x < 96; x++) {
        const n = t[y * 96 + x];
        if (n >= 0) {
          let c = PAL[n];
          if (n == 0 && !hay(x, y - 1)) c = [246, 190, 120]; else if (n == 0 && !hay(x, y + 1)) c = [184, 112, 48]; else if (n == 3 && !hay(x, y + 1)) c = [222, 196, 164]; else if (n == 1 && !hay(x, y - 1)) c = [190, 116, 58];
          pone(x, y, c);
        } else if (hay(x - 1, y) || hay(x + 1, y) || hay(x, y - 1) || hay(x, y + 1)) pone(x, y, BR);
        else d[(y * 96 + x) * 4 + 3] = 0;
      }
    // the face, pixel by pixel
    const en = (e: SVGGraphicsElement, x: number, y: number) => { const p = M(e).transformPoint(new DOMPoint(x, y)); return [Math.round(p.x), Math.round(p.y)]; };
    qa('.ojo').forEach((o) => {
      const [x, y] = en(o, 0, 0);
      if (parpadeo < 0) { pone(x - 1, y, NE); pone(x, y, NE); pone(x + 1, y, NE); }
      else { for (let a = -1; a < 1; a++) for (let b = -1; b < 2; b++) pone(x + a, y + b, NE); pone(x, y - 1, BL); }
    });
    const [nx, ny] = en(E('hocico'), 201, 198);
    for (let a = -2; a < 2; a++) { pone(nx + a, ny, NE); if (a > -2 && a < 1) pone(nx + a, ny + 1, NE); }
    pone(nx - 1, ny, [120, 96, 92]);
    const ab = C.boca;
    if (ab > 0.15) {
      const l = 1 + Math.round(ab * 2);
      for (let a = -2; a < 2; a++) pone(nx + a, ny + 3, NE);
      for (let b = 0; b < l; b++) { pone(nx - 1, ny + 4 + b, [240, 115, 127]); pone(nx, ny + 4 + b, [240, 115, 127]); }
    } else { pone(nx - 3, ny + 2, NE); pone(nx - 2, ny + 3, NE); pone(nx - 1, ny + 3, NE); pone(nx, ny + 3, NE); pone(nx + 1, ny + 3, NE); pone(nx + 2, ny + 2, NE); }
    g.putImageData(im, 0, 0);
  };

  // ---------- the jump (the store's «salta», straight up) ----------
  let salto = 0; // seconds into the jump; < 0 = crouching first
  const JUMP = 0.6, HIGH = 42; // s, css px
  const jump = () => {
    if (aire || gone) return;
    aire = true;
    salto = -0.06;
    suave = 16;
    pon('agacha');
    mira.ty = -0.3;
  };
  const air = (dt: number) => {
    if (!aire) return;
    salto += dt;
    if (salto < 0) return;
    if (T.hy !== POSE.vuela.hy) { suave = 20; pon('vuela'); }
    const p = Math.min(1, salto / JUMP);
    alto = Math.sin(p * Math.PI) * HIGH;
    if (p > 0.7) Object.assign(T, { rn: [-30, 0], rf: [-20, 0], fn: [56, -6], ff: [44, -4] });
    if (p >= 1) {
      aire = false;
      alto = 0;
      vAplasta = 5;
      suave = 12;
      mira.ty = 0.1;
      pon('pie', { amp: 20, vel: 12, boca: 0.6 });
    }
  };

  // ---------- obstacles coming from the right (his request 23 Dec): jump them ----------
  // Each one slides with a Web Animation (the compositor's: smooth even while the page works); where it is comes from
  // the clock, so the hit test needs no reading of the page. A hit: Leo stumbles and the count starts again.
  const SPEED = 120; // css px a second, the ground's too
  const FEET = [84, 108]; // Leo's feet on the field (css px), a little forgiving: it's a game to wait with
  type Ob = { el: HTMLElement; t0: number; w: number; h: number; from: number; done: boolean };
  const obs: Ob[] = [];
  let next = performance.now() + 900, count = 0, best = Number(localStorage.getItem('orion.leoBest')) || 0, tropiezo = 0;
  const showScore = () => (score.textContent = best ? `${count} · récord ${best}` : String(count));
  showScore();
  const spawn = (now: number) => {
    const s = SPRITES[Math.floor(Math.random() * SPRITES.length)];
    const el = document.createElement('img');
    el.className = 'wk-ob';
    el.src = s.url;
    el.alt = '';
    el.style.width = `${s.w}px`;
    el.style.top = `${100 - s.h}px`;
    const from = host.clientWidth || 300;
    host.append(el);
    const ms = ((from + s.w) / SPEED) * 1000;
    el.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${-s.w}px)` }], { duration: ms, easing: 'linear', fill: 'forwards' });
    obs.push({ el, t0: now, w: s.w, h: s.h, from, done: false });
  };
  const obstacles = (now: number) => {
    if (now >= next) {
      spawn(now);
      next = now + 1300 + Math.random() * 1300;
    }
    for (let i = obs.length - 1; i >= 0; i--) {
      const o = obs[i];
      const x = o.from - ((now - o.t0) / 1000) * SPEED;
      if (x < -o.w) {
        o.el.remove();
        obs.splice(i, 1);
        continue;
      }
      if (o.done) continue;
      if (x < FEET[1] && x + o.w > FEET[0] && alto < o.h - 5) {
        // a hit: a stumble, the obstacle knocked away, the count back to 0
        o.done = true;
        o.el.classList.add('hit');
        vAplasta = -7;
        tropiezo = 0.35;
        count = 0;
        showScore();
      } else if (x + o.w < FEET[0]) {
        o.done = true;
        count++;
        if (count > best) {
          best = count;
          localStorage.setItem('orion.leoBest', String(best));
        }
        showScore();
      }
    }
  };

  let lastY = -1;
  const loop = (now: number) => {
    if (gone) return;
    const real = Math.min(0.1, (now - last) / 1000) || 0.016, dt = Math.min(0.04, real);
    last = now;
    air(real); // (the jump on the clock, like the obstacles, so a busy page can't make him miss)
    if (withObstacles) obstacles(now);
    if (tropiezo > 0 && (tropiezo -= real) <= 0) mira.ty = 0.1;
    step(dt);
    const y = Math.round(alto);
    if (y !== lastY) pix.style.transform = `translateY(${-(lastY = y)}px)`;
    if ((tPix += dt) > 1 / 13) {
      tPix = 0;
      draw();
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  const setMode = (m: typeof modo, look?: { x: number; y: number }) => {
    modo = m;
    suave = 10;
    if (m === 'run') pon('pie', { amp: 20, vel: 12, boca: 0.6 });
    else if (m === 'stand') pon('pie', { amp: 22, vel: 14, boca: 0.5 });
    else if (m === 'sniff') pon('agacha', { amp: 26, vel: 16, boca: 0, hy: -48, ky: -86, kx: 70 });
    else pon('agacha', { amp: 10, vel: 8, boca: 0.3, hy: -40, cy: -44 });
    if (look) ((mira.tx = look.x), (mira.ty = look.y));
    else if (m !== 'sniff') ((mira.tx = 0.75), (mira.ty = 0.1));
  };

  return {
    jump,
    setMode,
    destroy() {
      gone = true;
      cancelAnimationFrame(raf);
      box.remove();
      ground.remove();
      pix.remove();
      score.remove();
      for (const o of obs) o.el.remove();
    },
  };
}

// ---------- obstacle sprites: pixel art like Leo, 2 css px a pixel ----------
const OB_PAL: Record<string, string> = { K: '#2b1710', W: '#f6ecd6', G: '#8a8f98', g: '#c3c8cf', O: '#f07a2b', w: '#ffffff' };
const OB_ART = [
  // a bone
  ['.KK....KK.', 'KWWKKKKWWK', 'KWWWWWWWWK', 'KWWKKKKWWK', '.KK....KK.'],
  // a stone
  ['..KKKK..', '.KggGGK.', 'KgGGGGGK', 'KGGGGGGK', 'KGGGGGGK', 'KKKKKKKK'],
  // a cone
  ['...K...', '..KOK..', '..KOK..', '.KwwwK.', '.KOOOK.', 'KwwwwwK', 'KOOOOOK', 'KKKKKKK'],
];
const SPRITES = OB_ART.map((rows) => {
  const c = document.createElement('canvas');
  c.width = rows[0].length;
  c.height = rows.length;
  const g = c.getContext('2d')!;
  rows.forEach((r, y) => [...r].forEach((ch, x) => ch !== '.' && ((g.fillStyle = OB_PAL[ch]), g.fillRect(x, y, 1, 1))));
  return { url: c.toDataURL(), w: c.width * 2, h: c.height * 2 };
});
