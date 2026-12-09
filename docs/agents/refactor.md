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
### Phase 1 — styles and buttons (9 Dec 2026, 3 local commits after `d46c907`)
- **Dead CSS**: the 40 classes above re-checked (src, tests, electron, scripts, template-built names) and their rules
  deleted (75 rules; 3 selector lists trimmed).
- **Duplicate selectors merged** with a postcss script: a later block moves into the first one (or the other way) only
  when no rule in between with the **same specificity** sets a related property (shorthand / longhand / logical
  families). 28 merges; ~30 duplicates stay on purpose because the cascade needs them (`.modal`, `.app`, scrollbars,
  `.mk-studio-*` inside `@media`…). Longhands overridden by a later shorthand in the same block were dropped.
- **`.cta`** (in `styles.css` next to `.btn` / `.icon-btn`): the one pill call-to-action, with `:hover` and
  `:disabled` (panel-2 / muted). `.cta.sm` = compact. Replaced `erase-go`, `vt-go`, `integrate-go`, `lasso-ok`,
  `cp-ok`, `mk-studio-done`, `mk-byhand-open` (all `data-testid`s kept). `ccp-ok` (an icon button) became
  `icon-btn active`. `.mk-studio-top button` rules now skip `.cta` (they used to win on hover).
- **Tab strips**: `.segmented`, `.subtabs`, `.set-tabs` share one rule for buttons, `:hover` and `.active`; each keeps
  only its own padding / font-size.
- **Utility classes** (top of `styles.css`): `.ellipsis`, `.hrow` (flex row, centred, gap 8), `.fit-cover` (block
  img 100 % cover), `.overlay-fill` (absolute full-size, no pointer events), and spacing / text helpers that replaced
  75 static inline styles: `.m0 .mt0 .mb0 .mt8 .mt10 .mb6 .mb10 .wfull .flex-none .text-danger` (these use
  `!important` so they keep the strength the inline style had). Use them instead of new `style={{…}}`.
- Checked: tsc clean, unit 166/166 and e2e 38/38 after each commit; Android «Leo» built and installed on the emulator
  (video editor, photo editor, Integrar, Borrar objetos, Configuración compared with a build of `d46c907`). Not seen on
  the emulator: the makeup studio (the gallery picker didn't take the tap there). «Borrar objetos» shows a black photo
  on the emulator in **both** builds (pre-existing, probably no GPU).
- Not done / follow-ups: `.cp-row` is used by **two** components (ColourPicker and CaptionsPanel) and both CSS files
  style it — rename one. Remaining dynamic inline styles are real (positions, sizes, colours computed at runtime).
- Savings: `styles.css` 2 055 → 1 972 lines (194.1 → 185.6 KB), `mobile.css` 409 → 384 lines (38.9 → 37.2 KB);
  `src/` diff +162 / −273 lines.

### Phase 2 — dialogs and panels (9 Dec 2026, local commits after `bfe28c9`)
- **`components/Modal.tsx`**: the one dialog shell — backdrop (a press on it closes unless `canClose` is false), the
  `.modal` card and, with `title`, a head (h3 + ✕ «Cerrar», disabled while it can't close). Used by Exportar,
  Montaje automático, Collage, Portada, Licencias, Sugerencias, Acerca de (no title: its own floating ✕),
  Configuración, Pegar atributos, Proyectos, and Retrato / Quitar fondo (no title: `ToolHead` inside). The four head
  variants (`.row` + `h3.m0`, `.modal-head` + `b`, `.set-head`) are one `.modal-head` now (16 px title, ✕ 18 px).
  ConfirmDialog keeps its own `.confirm` card (different on purpose: alert dialog above everything).
- **`components/ToolHead.tsx`**: `ToolHead` = the head of a full-screen photo tool (✕ «Cerrar (se guarda)» · ↶ · ↷ ·
  title or spacer · the tool's own buttons as children), class `.tool-bar` (replaces `.doodle-head`,
  `.portrait-head`, `.doodle-title`); `HoldCompare` = press-and-hold «ver la foto original» (Cutout's icon is the eye
  now, like the others); `ToolTiles` = a row of icon-over-label tiles from a `Tile[]` (`attr` = the data-* test hook,
  `sep` = a `.tile-sep` line before it, `items` = the Retrato look `.portrait-items` / `.portrait-item` with the `on`
  dot). Used by Borrar objetos (both screens), Quitar fondo, Retrato (phone items), Dibujar, Remodelar. testids, data-*
  hooks, titles and the order of the buttons are unchanged (tiles now also get their label as tooltip).
- **`useToolSteps(close, steps, busy?)`** in `lib/leaveTool.ts` = `useLeaveTool(close)` + `useBack(back = last step,
  else close unless busy; ⌘Z / ⇧⌘Z = steps)`. Dibujar, Remodelar, Retrato, Quitar fondo use it; Borrar objetos keeps
  its own `useBack` (three levels: stroke → first screen → out).
- Not moved on purpose: FaceStudio's top bar (`.mk-studio-top`, a different full-screen studio look), the phone crop
  bar (✕ · reset · ✓), the «Mejorar» items in PhotoTools (press-and-hold / cancel handlers per item).
- **`.cp-row` clash fixed**: the captions panel's classes are `cap-*` now (`cap-phone`, `cap-row`, `cap-seg`,
  `cap-looks`, `cap-look`, `cap-adv`); `cp-*` belongs to ColourPicker only.
- Checked: tsc clean, unit 166/166, e2e 38/38 (before commit 1 and again with everything); «Leo» built and installed on
  the emulator; Remodelar, Pincel, Borrar objetos (both screens), Quitar fondo, Retrato, Exportar and Configuración
  opened on the phone layout over CDP (temporary debuggable build, then the normal APK reinstalled): heads, tiles,
  separators and the floating Retrato head look as intended. Borrar objetos showed the photo (not black) this time.
  Not seen on the emulator: Montaje automático, Portada, Collage (need a file pick), Licencias / Sugerencias /
  Proyectos (desktop) — covered by the e2e suite.
- Found, not caused by this phase: on phones, Retrato's hint bubble («No se ha encontrado ninguna cara…») sits behind
  the slider row, because `.retouch-status { bottom: 66px !important; }` (already in `d46c907`) beats
  `.portrait-float .retouch-status { bottom: calc(var(--dock) + 60px) }`. Only shows when no face is found. **Fixed**
  afterwards: the `.portrait-float` rule is `!important` too (checked on the emulator: the bubble sits above the dock).
- Savings: `src/` +335 / −402 lines ignoring whitespace (the shell markup of 15 dialogs → 2 small files of 160 lines);
  e.g. EraseDialog 1 069 → 981, LiquifyDialog 257 → 236, RetouchDialog 1 263 → 1 240. `styles.css` 1 972 → 1 968
  lines (5 head/separator rules replaced by `.tool-bar`, `.tool-bar-title`, `.tile-sep`).
