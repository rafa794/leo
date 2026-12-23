/**
 * The opening (Rafa 23 dic 2026): on phones, once per launch, Leo's pixel face slides in from the side with a small
 * turn, «Leo» appears beside it, then everything fades into the app (~1.4 s). Plain DOM + CSS (styles.css «Opening»),
 * drawn before React so it covers the first paint; skipped when the system asks for reduced motion.
 */
export function playLeoIntro() {
  if (!matchMedia('(max-width: 820px)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.createElement('div');
  el.className = 'leo-intro';
  el.innerHTML = '<div class="leo-intro-row"><img src="./leo-face.svg" alt=""><b>Leo</b></div>';
  document.body.append(el);
  setTimeout(() => el.classList.add('out'), 1150);
  setTimeout(() => el.remove(), 1600);
}
