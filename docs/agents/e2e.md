# End-to-end suites (Dec 2026)

Playwright drives the real Electron app (built `dist/`) in a throwaway profile, with `ORION_E2E=1` so
`window.__orion` (store, player…) is available to check results. Shared code: `tests/app/helpers.ts`.
Media is synthetic (`scripts/make-e2e-media.mjs` → `tests/app/media/`, not in git, built on first use):
a moving orange disc (subject), a green square (object to erase), a voice with two long pauses, 120 BPM clicks.
Face tools (Retrato, Maquillaje) need a real face: they use `public/_test/photo.jpg` / `person.mp4` when present
and are skipped otherwise.

| Suite | What |
|---|---|
| `app.spec.ts` | the original broad pass (start, import, sliders, export, dialogs, phone basics…) — kept as is |
| `desktop-video.spec.ts` | timeline + clip tools + filters / effects / transitions + export (computers) |
| `desktop-ai.spec.ts` | every AI / smart tool on computers, from the «IA» tab and from Propiedades |
| `object-cut.spec.ts` | «Quitar fondo» › Animal u objeto on computers (downloads 77 MB) |
| `desktop-photo.spec.ts` | photo editor on computers |
| `desktop-content.spec.ts` | texts, shapes, stickers, music, voice-over, captions, translator (computers) |
| `phone-video.spec.ts` / `phone-photo.spec.ts` | the same features through the phone editor (412×900) |

Run: `npm run test:app` (all) or `npx vite build && npx playwright test tests/app/<suite>`.

## «Hecho» (done) for a tool

1. It can be **found**: reachable from the place the parity table (`docs/feedback/2026-12-ai/parity.md`) says.
2. It **opens** without console errors (`pageerror`).
3. Applying it **changes the result for real**: the viewer pixels change (`expectPictureChange`), or the clip / project
   state changes (store: keyframes, duration, effect, new clips…), or the audio changes (waveform / duration).
4. **Undo** brings the previous state back (one ⌘Z per tool).
5. It **survives a reload** (autosaved project; new fields in `lib/project.ts`).
6. The **export** of a project using it finishes with a valid MP4 (ffprobe duration ≥ expected).

AI tools download their model once (cached in the profile); their timeouts are long (up to 4 min). A tool that can't
work on synthetic media (no face) asserts the clear "no face" message instead of a change.
