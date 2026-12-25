// One sizing rule for EVERY phone panel (Rafa 25 Dec 2026): a panel is as tall as its content needs, so tile names
// are never cut, up to FIT_MAX of the screen; a panel that wouldn't fit even then (a big catalog) stays at the shared
// --sheet-h and scrolls. It writes `--fit-h` on the panel; the CSS of .m-sheet / .tp reads it.
const PANELS = '.m-sheet:not(.up), .tp';
const FIT_MAX = 0.6;

function overflow(el: HTMLElement): number {
  let extra = 0;
  for (const d of el.querySelectorAll<HTMLElement>('*')) {
    const over = d.scrollHeight - d.clientHeight;
    if (over > 1 && d.clientHeight > 0) {
      const oy = getComputedStyle(d).overflowY;
      if (oy === 'auto' || oy === 'scroll') extra = Math.max(extra, over);
    }
  }
  return extra;
}

function fit(el: HTMLElement) {
  const before = el.style.getPropertyValue('--fit-h');
  el.style.removeProperty('--fit-h'); // measured at its normal size (it shrinks back when content goes away)
  const need = el.getBoundingClientRect().height + overflow(el);
  const extra = need - el.getBoundingClientRect().height;
  const v = extra > 1 && need <= window.innerHeight * FIT_MAX ? `${Math.ceil(need)}px` : '';
  if (v) el.style.setProperty('--fit-h', v);
  else if (before && !v) el.style.removeProperty('--fit-h');
}

/** Installed once by the phone app: re-fits the open panels whenever their content changes. */
export function installPanelFit(): () => void {
  let raf = 0;
  const run = () => {
    raf = 0;
    if (document.documentElement.classList.contains('sheet-drag')) return;
    document.querySelectorAll<HTMLElement>(PANELS).forEach(fit);
  };
  const schedule = () => {
    if (!raf && document.querySelector(PANELS)) raf = requestAnimationFrame(run);
  };
  // only changes inside (or of) a panel count: the timeline redraws often while playing
  const mo = new MutationObserver((recs) => {
    for (const r of recs) {
      const t = r.target as Element;
      if (t.closest?.(PANELS) || [...r.addedNodes, ...r.removedNodes].some((n) => n instanceof Element && (n.matches(PANELS) || !!n.querySelector(PANELS)))) return schedule();
    }
  });
  mo.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('sheet-drag-end', schedule);
  return () => {
    mo.disconnect();
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('sheet-drag-end', schedule);
  };
}
