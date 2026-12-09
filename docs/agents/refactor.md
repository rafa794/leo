# Code refactor (Dec 2026, in progress)

Read this before working on the refactor. Goal from the maintainer: less and more uniform code (shared styles,
buttons, panels, dialogs, helpers), written like a team of developers would, **without losing any logic and without
changing how fluid the app feels**.

## Decisions (maintainer, 9 Dec 2026)
- Scope: everything, in phases, each phase in its own local commit (no push until he asks).
- Look: **homogenise** — buttons / panels that look slightly different today may end up looking the same, on purpose.
  Layout, sizes of touch targets and fluidity must not change.
- Verification per phase: `npx tsc --noEmit -p .`, `npm test` (unit), `npm run test:app` (38 Electron e2e tests) and,
  for the phone, the Android **emulator** (`Medium_Phone_API_35`; the maintainer may not have his phone with him).
  Compare against the baseline below; fix any regression before moving on.
- Don't refactor while other sessions are editing the same checkout (one session per set of files).
- Realistic target: 10–20 % less code. Data tables (stickers, makeup, textures, text styles) are content, not
  duplication. Fewer source lines barely change runtime memory; the win is maintainability and a smaller bundle.

## Baseline (commit `22aee78`)
- Unit: 35 files, 166 tests pass. E2E: 38/38 pass (the suite was updated to the current UI in `22aee78`).
- Phone speed: `tests/perf/s22-2026-12-08*.json` (S22) and `perf-emu*.log` (emulator, git-ignored). See `performance.md`.

## Findings (measured 9 Dec 2026)
- `src/styles.css` 192 KB / 2 035 lines (~1 760 rules), `src/mobile/mobile.css` 39 KB.
- 40 CSS classes never used anywhere (checked against src, tests, electron, scripts and template-built names such as
  `tone-${x}`, `lip-${x}`, `mk-styles-${x}`, `retouch-${x}`, `s${n}`): field-label tl-empty muted-clip lib-cat kf-bar
  kf-row kf-label kf-toggle mobile-nav support-btn erase-stage hidden-strokes erase-modes erase-quality te-case te-sep
  te-subs start-choice start-cards start-card home-mini home-mini-card sticker-panel portrait-ok zoom-reset sq-card
  sq-go vt-seg vt-shape mk-pad mk-auto mk-photo-pad mk-pad-open mk-pad-cta fs-pad mt-multibar m-formats m-mini-row
  m-crop-ratios m-crop-ok. **Re-check before deleting** (code may have changed since).
- 84 selectors defined more than once (e.g. `.modal`, `.modal-back`, `.app.compact .project-bar` ×4, scrollbar rules);
  37 identical declaration blocks (cover-image, ellipsis, flex-row-gap-8, full-size overlay canvas…).
  Merging is only cascade-safe when no rule in between sets the same property.
- Buttons: `.btn` / `.icon-btn` / `.chip` cover most uses, but ~100 one-off button classes exist. Same-look families:
  pill CTAs `erase-go`, `vt-go`, `integrate-go`, `cp-ok`, `ccp-ok`, `lasso-ok`, `mk-studio-done`; disabled state
  copied three times (`erase-go:disabled`, `vt-go:disabled`, `sq-go:disabled`); active tab copied in `.segmented`,
  `.subtabs`, `.set-tabs`.
- 279 inline `style={{…}}` (most in MediaInspector 29, Timeline 27, MobileTimeline 23, ExportDialog 16).
- 14 `*Dialog.tsx` with a similar shell (head with ✕ / undo / redo / title, tool tiles, `useBack`, loader).
- 44 components with their own pointer-drag handling.

## Phases
1. **Styles and buttons**: drop dead CSS, merge duplicate selectors safely, shared utility classes for the repeated
   blocks, one CTA button class (+ disabled state), one active-tab rule; repeated inline styles → classes.
2. **Dialogs and panels**: a shared dialog shell / head component and tool-tile row used by the editors' dialogs.
3. **Logic (`lib/`, `store/`)**: shared pointer-drag hook, duplicated helpers (canvas copy, clamp, mask utils…).
Each phase: own commit(s), all checks above, note here what was done.

## Done
- (nothing yet)
