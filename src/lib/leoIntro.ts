/**
 * The opening (Rafa 23 Dec 2026, 2nd version): on phones, once per launch. A golden line draws itself, Leo (the
 * loader's pixel-art dog) runs in along it and stops in the middle, «Leo» rises under him with a soft glow, then
 * everything fades into the app (~1.6 s). The running dog is a tiny lazy module (leoGame.ts).
 * Plain DOM + CSS (styles.css «Opening»), drawn before React; skipped when the system asks for reduced motion.
 */
export function playLeoIntro() {
  if (!matchMedia('(max-width: 820px)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.createElement('div');
  el.className = 'leo-intro v2';
  el.innerHTML =
    '<i class="leo-intro-glow"></i><div class="leo-intro-col"><div class="leo-intro-dog"><div class="wk-leo"></div></div>' +
    '<i class="leo-intro-line"></i><b>Leo</b><small>editor de foto y vídeo</small></div>';
  document.body.append(el);
  const host = el.querySelector<HTMLElement>('.wk-leo')!;
  let game: { destroy: () => void } | null = null;
  void import('../components/loaders/leoGame').then(({ createLeoGame }) => {
    if (el.isConnected) game = createLeoGame(host, { obstacles: false });
  });
  setTimeout(() => el.classList.add('out'), 1500);
  setTimeout(() => (game?.destroy(), el.remove()), 1950);
}
