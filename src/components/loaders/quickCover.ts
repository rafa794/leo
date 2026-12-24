/**
 * Loader 1, «rápido» (his choice 23 Dec): waits up to ~3 s (opening a project or a tool, preparing the photo). The
 * whole editor shows blurred and darker behind it, getting sharper as the work advances (the look of «Preparando tus
 * clips» he liked), with a pill in the middle: a progress ring (the real % when there is one, a turning arc when not)
 * and what is being done. No long bar. Only the ✕ (`onClose`, default: what back does) and Android's back stay
 * active: taps wait.
 *
 * `quickCover(label, opts)` → `set(p, label?)` (0…1, never goes back), `done()` (up to 100 %, fades out) and
 * `cancel()` (gone at once). `quiet` ms: only shows if not done by then. `solid`: opaque, nothing behind it shows
 * (Maquillaje: the photo re-fitting under a see-through cover looked broken, his report 22 Dec). `sharpen: false`:
 * the editor stays blurred (the first seconds of a long job, WorkLoader). Shared by photo and, later, video.
 */
import { cancelPrepare } from '../../lib/prepOverlay';
import { pressBack } from '../../lib/backButton';

export type QuickCover = { set: (p: number, label?: string) => void; done: () => Promise<void>; cancel: () => void };

const RING = 2 * Math.PI * 9; // the ring's circle: r = 9 in a 24 × 24 box

let current: QuickCover | null = null;
export function quickCover(firstLabel: string, { quiet = 0, solid = false, onClose, sharpen = true }: { quiet?: number; solid?: boolean; onClose?: () => void; sharpen?: boolean } = {}): QuickCover {
  // never two at once: a new one replaces the one still showing (two stacked covers, his report 22 Dec), and takes
  // over «Preparando tus clips» (prepOverlay) at once, blurred already (it goes on from where the other one was)
  current?.cancel();
  const old = document.querySelector<HTMLElement>('.prep-cover');
  const taking = !!old;
  const from = old ? Math.min(0.9, Number(old.style.getPropertyValue('--prep')) || 0) : 0;
  if (taking) {
    cancelPrepare();
    document.querySelectorAll('.prep-cover').forEach((e) => e.remove());
    quiet = 0;
  }
  const app = document.getElementById('root');
  const cover = document.createElement('div');
  cover.className = solid ? 'prep-cover qk-cover solid' : 'prep-cover qk-cover';
  cover.setAttribute('role', 'status');
  cover.innerHTML =
    ('<button class="qk-close" type="button" aria-label="Cerrar" title="Cerrar"><svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>') +
    `<div class="qk-pill"><svg class="qk-ring" viewBox="0 0 24 24" width="22" height="22"><circle cx="12" cy="12" r="9" class="tr"/><circle cx="12" cy="12" r="9" class="fg" stroke-dasharray="${RING.toFixed(2)}" stroke-dashoffset="${RING.toFixed(2)}"/></svg><span></span><b translate="no"></b></div>`;
  const txt = cover.querySelector('span')!, pct = cover.querySelector('b')!, fg = cover.querySelector<SVGCircleElement>('.fg')!;
  // the ✕ is the one thing a tap reaches; everything else on the cover swallows the taps
  cover.addEventListener('pointerdown', (e) => e.stopPropagation());
  cover.querySelector('.qk-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    end();
    // (no `onClose`: the ✕ does what the phone's back does, so there is always a way out)
    if (onClose) onClose();
    else pressBack();
  });
  let label = firstLabel, target = Math.max(0.02, from), shown = from, vis = from, raf = 0, on = false, over = false, real = false;
  let lastBlur = -1, lastText = '', lastPct = -1;
  // drawn every frame, easing towards `shown`, so the blur never moves in steps; the DOM is only touched when what
  // it shows changes (a busy page must not pay for an unchanged cover)
  const draw = () => {
    vis = shown >= 1 && vis > 0.98 ? 1 : vis + (shown - vis) * (shown >= 1 ? 0.25 : 0.12);
    const sharp = sharpen ? vis : Math.min(vis, 0.15);
    if (app && !solid) {
      const b = Math.round(16 * Math.pow(1 - sharp, 1.4) * 4) / 4;
      if (b !== lastBlur) {
        lastBlur = b;
        app.style.filter = sharp >= 1 ? '' : `blur(${b}px) saturate(${(0.45 + 0.55 * sharp).toFixed(2)}) brightness(${(0.62 + 0.38 * sharp).toFixed(2)})`;
        cover.style.setProperty('--prep', sharp.toFixed(2));
      }
    }
    if (label !== lastText) txt.textContent = lastText = label;
    const n = real || shown >= 1 ? Math.floor(vis * 100) : -1;
    if (n !== lastPct) {
      lastPct = n;
      pct.textContent = n < 0 ? '' : `${n} %`;
      cover.classList.toggle('qk-spin', n < 0); // no real number yet: a turning arc, never an invented percentage
      fg.setAttribute('stroke-dashoffset', (RING * (1 - (n < 0 ? 0.25 : n / 100))).toFixed(2));
    }
    raf = requestAnimationFrame(draw);
  };
  const show = () => {
    if (on || over) return;
    // another cover still up («Preparando tus clips», prepOverlay.ts): wait for it, never two stacked
    if (document.querySelector('.prep-cover')) return void (late = window.setTimeout(show, 100));
    on = true;
    document.body.appendChild(cover);
    draw();
  };
  let late = taking || !quiet ? 0 : window.setTimeout(show, quiet);
  if (taking || !quiet) show(); // (at once: called before a paint, it is up in that very frame)
  // smooth: eases towards the known progress; with nothing new it still creeps on slowly (the blur only, never 100 %)
  const tick = window.setInterval(() => {
    const cap = target >= 1 ? 1 : Math.min(0.97, target + 0.25);
    shown = target >= 1 ? Math.min(1, shown + 0.15) : Math.max(shown, Math.min(cap, shown + Math.max((target - shown) * 0.15, (cap - shown) * 0.015)));
  }, 100);
  const end = () => {
    over = true;
    if (current === me) current = null;
    clearTimeout(late);
    clearInterval(tick);
    cancelAnimationFrame(raf);
    if (app) app.style.filter = '';
    cover.remove();
  };
  const me: QuickCover = {
    set(p: number, l?: string) {
      if (Number.isFinite(p) && p > 0) real = true;
      target = Math.max(target, Math.min(0.99, p));
      if (l) label = l;
    },
    /** up to 100 % (the picture gets sharp), then the pill fades out */
    async done() {
      if (over) return;
      clearTimeout(late);
      if (!on) return end();
      target = 1;
      shown = 1; // (the last stretch in ~0.3 s: it is ready, no reason to make her wait for the animation)
      label = 'Listo';
      // solid: fade at once — a CSS opacity transition runs on the compositor, so it ends on time even while the page
      // is busy (the cover stayed at «Listo 100 %» ~1.7 s on the S22, 22 Dec)
      if (solid) {
        cover.classList.add('done');
        await new Promise((r) => setTimeout(r, 260));
        return end();
      }
      // (its run to 100 % needs frames: a busy page paints few, so it is cut after 0.4 s whatever — his 3 s rule)
      const until = performance.now() + 400;
      while (vis < 1 && !over && performance.now() < until) await new Promise((r) => setTimeout(r, 50));
      cover.classList.add('done');
      await new Promise((r) => setTimeout(r, 260));
      end();
    },
    /** gone at once (the tool closed, or WorkLoader moves on to its dots) */
    cancel: end,
  };
  current = me;
  return me;
}
