# Status — one line per area

State only, no history (that's `git log`). Update your area's line when you finish. Last update: **11 Dec 2026**.

- **Release**: 0.1.13 is the last one published. `main` is ahead of `origin/main` (not pushed); publish only when he asks.
- **Branches**: everything is merged into `main` except `claude/project-thread-w5t4a8` (1 Dec photo redesign, replaced by 0.1.10: don't merge).
- **Tests**: 225 unit tests pass (vitest 5). End-to-end not run since the 11 Dec merges.
- **Phone video editor**: the 27-item list is in `docs/feedback/2026-12-video/README.md` (Estado). Pending: 12 (subtitles with an accent), more stickers / memes (19).
- **Performance**: projects with hundreds of tiny clips fixed (`performance.md`), NOT measured on the S22; the desktop `Timeline.tsx` still mounts every clip.
- **Makeup**: the studio opens without freezing (sliced first render), NOT measured on the S22.
- **Texts**: «Crear con tu letra» ✕ / ✓ fixed on Mac; «Dibujar con el móvil» (QR) merged, NOT tried with a real phone. Its web version needs the `workers/hand-signal` worker deployed + the Pages binding `HAND_SIGNAL`.
- **Import**: «Descargar desde URL» merged (computers and Android). Before Google Play: its rules usually forbid YouTube downloaders, ask him about leaving it out of that build.
- **Web**: AI on the GPU and the iPhone «Añadir a pantalla de inicio» hint merged, not deployed.
- **Photo editor / effects**: nothing known to be pending.
