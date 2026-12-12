# Status — one line per area

State only, no history (that's `git log`). Update your area's line when you finish. Last update: **11 Dec 2026**.

- **Release**: 0.1.13 is the last one published. `main` is ahead of `origin/main` (not pushed); publish only when he asks.
- **Branches**: everything is merged into `main` except `claude/project-thread-w5t4a8` (1 Dec photo redesign, replaced by 0.1.10: don't merge).
- **Tests**: 225 unit tests pass (vitest 5). End-to-end not run since the 11 Dec merges.
- **Phone video editor**: the 27-item list is in `docs/feedback/2026-12-video/README.md` (Estado). Pending: 12 (subtitles with an accent), more stickers / memes (19).
- **Phone export / preview (12 Dec)**: export crash FIXED and verified on the S22 (89 s 1080p30 project exported in 79 s, renderer ~300 MB steady, no crash). Cause: mediabunny streaming sinks (`canvasesAtTimestamps` / `canvases`) let the hardware decoder run ahead until lmkd killed the WebView; `createPuller` in `exporter.ts` now runs its own `VideoDecoder` loop (max 4 packets queued, 6 frames kept, frames ≤1.25× the export size). Also: no proxies on phones, phone export cover = plain bar card, jobs pill compact so «Exportar» stays visible, export pauses scrub cache / frees scrub frames. NEXT (his decisions, 12 Dec, phone only): (1) preview capped at 1080p, same quality dragging and stopped, measure >30 distinct fps on the S22 and drop to 720p if not; Ajustes «Calidad de la vista previa» Baja/Media/Alta, default Media on phones, max on computers; GPU by default with CPU fallback. (2) CapCut-like export: top-bar chip opens resolution / fps / bitrate (+ size estimate) / «Flujo óptico»; full-screen progress with the real %. (3) Android background: project not reloaded when leaving the app; exports continue via a foreground service with a «Exportando N %» notification.
- **Performance**: projects with hundreds of tiny clips fixed (`performance.md`), NOT measured on the S22; the desktop `Timeline.tsx` still mounts every clip.
- **Makeup**: the studio opens without freezing (sliced first render), NOT measured on the S22.
- **Texts**: «Crear con tu letra» ✕ / ✓ fixed on Mac; «Dibujar con el móvil» (QR) merged, NOT tried with a real phone. Its web version needs the `workers/hand-signal` worker deployed + the Pages binding `HAND_SIGNAL`.
- **Import**: «Descargar desde URL» merged (computers and Android). Before Google Play: its rules usually forbid YouTube downloaders, ask him about leaving it out of that build.
- **Web**: AI on the GPU and the iPhone «Añadir a pantalla de inicio» hint merged, not deployed.
- **Photo editor / effects**: nothing known to be pending.
