/**
 * The «getting sharp» waiting cover (his favourite, 22 Dec: the one of «Preparando tus clips»): the whole app shows
 * blurred and darker, and gets sharper as the percentage goes up, with a label, «N %» and a thin bar. Unlike the «IA»
 * cover it feels like progress, not like a wall. Taps wait until it is done.
 *
 * `progressCover(label)` → `set(p, label?)` (0…1, never goes back) and `done()` (runs up to 100 %, fades out). With
 * `quiet` ms, it only shows if not done by then (a fast job shows nothing at all).
 * Same look as lib/prepOverlay.ts (CSS `.prep-cover`).
 */
import { cancelPrepare } from './prepOverlay';

let current: { cancel: () => void } | null = null;
export function progressCover(firstLabel: string, { quiet = 0, solid = false }: { quiet?: number; solid?: boolean } = {}) {
  // never two at once: a new one replaces the one still showing (two stacked covers, his report 22 Dec), and takes
  // over «Preparando tus clips» (prepOverlay) at once, blurred already, instead of waiting for it (it stayed ~5 s
  // at «Listo» while the phone was busy, and Maquillaje's own cover then never came)
  current?.cancel();
  const old = document.querySelector<HTMLElement>('.prep-cover');
  const taking = !!old;
  // (it goes on from where the other one was, no jump in blur)
  const from = old ? Math.min(0.9, Number(old.style.getPropertyValue('--prep')) || 0) : 0;
  if (taking) {
    cancelPrepare();
    document.querySelectorAll('.prep-cover').forEach((e) => e.remove());
    quiet = 0;
  }
  const app = document.getElementById('root');
  const cover = document.createElement('div');
  // solid: opaque, nothing behind it shows (Maquillaje: the photo re-fitting under a see-through cover looked
  // broken, his report 22 Dec); it fades out whole at the end
  cover.className = solid ? 'prep-cover solid' : 'prep-cover';
  cover.innerHTML = '<div class="prep-label"><div class="prep-row"><span></span><b translate="no"></b></div><i><em></em></i></div>';
  const txt = cover.querySelector('span')!, pct = cover.querySelector('b')!, bar = cover.querySelector('em')!;
  let label = firstLabel, target = Math.max(0.02, from), shown = from, vis = from, raf = 0, on = false, over = false;
  // drawn every frame, easing towards `shown`, so the blur never moves in steps
  const draw = () => {
    vis = shown >= 1 && vis > 0.98 ? 1 : vis + (shown - vis) * (shown >= 1 ? 0.25 : 0.12);
    const soft = Math.pow(1 - vis, 1.4);
    if (app && !solid) app.style.filter = vis >= 1 ? '' : `blur(${(16 * soft).toFixed(2)}px) saturate(${(0.45 + 0.55 * vis).toFixed(3)}) brightness(${(0.62 + 0.38 * vis).toFixed(3)})`;
    cover.style.setProperty('--prep', vis.toFixed(3));
    txt.textContent = label;
    pct.textContent = `${Math.floor(vis * 100)} %`;
    bar.style.transform = `scaleX(${vis.toFixed(3)})`;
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
  // smooth: eases towards the known progress; with nothing new it still creeps on slowly (never 100 % before the end)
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
  const me = {
    set(p: number, l?: string) {
      target = Math.max(target, Math.min(0.99, p));
      if (l) label = l;
    },
    /** up to 100 % (the picture gets sharp), then the card fades out */
    async done() {
      if (over) return;
      clearTimeout(late);
      if (!on) return end();
      target = 1;
      shown = 1; // (the last stretch in ~0.3 s: it is ready, no reason to make her wait for the animation)
      label = 'Listo';
      // (its run to 100 % needs frames: a busy page paints few, so it is cut after 0.4 s whatever — his 3 s rule)
      // solid: fade at once — a CSS opacity transition runs on the compositor, so it ends on time even while the page
      // is busy making tiles (the cover stayed at «Listo 100 %» ~1.7 s on the S22, 22 Dec)
      if (solid) {
        cover.classList.add('done');
        await new Promise((r) => setTimeout(r, 260));
        return end();
      }
      const until = performance.now() + 400;
      while (vis < 1 && !over && performance.now() < until) await new Promise((r) => setTimeout(r, 50));
      cover.classList.add('done');
      await new Promise((r) => setTimeout(r, 260));
      end();
    },
    /** gone at once (the tool closed) */
    cancel: end,
  };
  current = me;
  return me;
}

