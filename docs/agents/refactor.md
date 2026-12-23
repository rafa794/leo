# Code refactor (Dec 2026, four phases done)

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
- **Tab strips**: superseded on 9 Dec 2026 by the "Section tabs" rule (underlined words, end of `styles.css`), which
  covers `.segmented`, `.subtabs`, `.set-tabs` and every other section / category row — see `phone-and-donations.md`.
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

### Phase 3 — logic in `lib/` and `store/` (9 Dec 2026, local commits `c5a8566`, `0d44c0d`)
- **Shared helpers — use these instead of new copies:**
  - `lib/canvas.ts`: `newCanvas(w, h)` (replaced 80 copies of createElement + width + height, and the local
    `canvas()` helpers of aiEffects / aiUpscale / integrate / textures / render / textDraw), `copyCanvas(src, readBack)`
    (`readBack = true` = `willReadFrequently`, for pictures read back many times: makeup passes, Retrato's Luz copy),
    `canvasBlob(c, type, quality)` (toBlob as a promise, null when it can't encode).
  - `lib/util.ts`: `clamp01`, `smoothstep` (were copied in makeup, faceRetouch, faceArt, gl, textStyles) and `sleep(ms)`.
    `textDraw.ts` keeps its own `clamp` on purpose (different result when min > max) and `autoAdjust.ts` its rounding one.
  - `lib/pointer.ts`: `followPointer(move, end?, { on?, cancel? })` = one drag after a pointerdown (listeners on
    `window`, or on `on` = the element holding the pointer capture; `cancel: true` also ends on pointercancel; returns
    `stop()` that ends without `end`). `unitPos(el, ev)` = pointer as 0…1 of an element, clamped. Used by the panel
    resizers (App), media marquee, track box, viewer (middle-button pan, rotate handle, move / corner drag with
    `cancelDrag`, cinema scrub), ZoomStage pan, Portada, Quitar fondo «Mover», Pincel's colour bar, both colour pickers.
    Each call keeps the events it listened to before (pointercancel only where it was handled).
- **Dead code**: 25 exports nothing used (checked against src, tests, electron, scripts) deleted with what only they
  used (`applyMakeup`, `eraseInImage`, `hairMask`, `coverFromProject`, `brokenGlTransitions`, `transitionName`…), plus
  unused imports / locals. 194 exports only used inside their own file are plain declarations now. Left on purpose:
  `MediaInspector`'s `media` subscription (dropping it changes when the panel re-renders), `gl.ts` `prog` and
  `scrub.worker.ts` `track` fields (they keep a reference alive). `CompoundLevel` / `CompoundContent` stay exported
  (the compound-clip work may need them).
- Not changed: algorithms, GL shaders, data tables, `whenFree()` / `busy` / timeout fallbacks. `store/editor.ts` only
  lost `export` on local types (its clip updates already go through `updateClip`).
- Checked: tsc clean, unit 166/166 and e2e 38/38 after each commit (one e2e run before the commits failed once on
  «fonts that ship with the app»: `document.fonts.check('Pacifico')` timed out, passed on the next two runs — flaky,
  not related). Speed on the emulator (`Medium_Phone_API_35`, debuggable builds of `8fccad8` vs `0d44c0d`, full
  `scripts/perf.mjs` run each + a second `--only video` run each): photo sliders identical (16.7 ms frames, p95 19–22),
  tool opening within noise; video scrub / play numbers vary 2–7× between two runs of the SAME build on the emulator
  (scrub avg 23 / 177 ms base, 36 / 82 ms after), so no regression is visible there. Raw JSON was kept out of git.
  Normal «Leo» APK reinstalled on the emulator afterwards (only `app.orion.editor` installed). Not tried on a phone.
- Savings: `src/` +467 / −729 lines ignoring whitespace (112 files).

### Phase 4 — Timeline and phone editor files (9 Dec 2026, after base commits `c88f16b`, `a535388`, `c711952`)
Left out of phase 3 because video sessions were editing them. The base commits hold the work other sessions / an
editor outside Claude had left uncommitted, so this pass starts from a clean tree.
- **Drags on `followPointer`**: `Timeline.tsx` (keyframe diamond, ruler scrub, marquee, volume line, clip move / trim),
  `MobileTimeline.tsx` (edge trim, keyframe diamond, the long-press wait, and the mouse branch of the clip drag — its
  touch branch keeps its own touchmove / touchend listeners), `MobileApp.tsx` (sheet height, uses the pointerup
  event). Same events as before: the desktop timeline never listened to pointercancel, the phone ones did (`cancel:
  true`). Magnets, playhead snapping, `buzz()` and scrub code untouched.
- **`panCover(e, src, frame, from, set, cancel?)`** in `lib/pointer.ts`: the cover-fit pan shared by «Portada» on
  computers (`CoverDialog`, no pointercancel, as before) and phones (`CoverPicker`, with pointercancel). Captures the
  pointer like both did.
- **Scan of `src/mobile/*`**: `CoverPicker`'s full-size export canvas uses `newCanvas` / `canvasBlob`; no other
  hand-made canvases there. Dead code out: imports `FlipHorizontal2`, `Disc`, `showVoiceOver`, `clipUnderPlayhead`
  (MobileApp), `Combine`, `ListChecks` (MobileTimeline); exports nothing used any more: `showVoiceOver` (AudioPanel,
  orphaned when «Voz en off» left the phone tools bar), `clipUnderPlayhead` (VideoTools); `GalleryItem` is local now.
- **e2e fix**: «voice isolation» clicked the panel's «Original» button by name; the new «Mejorar voz» panel has
  another «Original», so it now clicks `[data-voice="none"]`.
- Checked: tsc clean, unit 173/173, e2e 38/38. Emulator `Medium_Phone_API_35`, debuggable builds of `c88f16b`
  (before) and this pass (after), `perf.mjs --only video` (scrub + play) twice each: scrub frame avg 182 / 126 ms
  before, 111 / 119 after (redraws 3.6 / 4.3 → 8.2 / 7 per s); play 48 / 71 ms before, 53 / 56 after — emulator noise,
  no regression. The perf swipe scrolls the timeline (`.mt`); the trim / keyframe / hold drags themselves are covered by
  the e2e suite, not by the perf run. Normal «Leo» APK reinstalled on the emulator (only `app.orion.editor`). Not
  tried on a phone.
- Savings: `src/` +63 / −128 lines ignoring whitespace (9 files).

### Loaders (23 Dec 2026, photo editor first)
- **Two shared loaders in `src/components/loaders/`**, use these for any new wait: `quickCover()` / `<QuickLoader>`
  (≤ ~3 s; replaces `lib/progressCover.ts`, which now only re-exports it) and `<WorkLoader>` (AI / long jobs: loader 1
  for the first 3 s, then breathing photo-coloured dots, Cancelar, Leo's obstacle game under them). `lib/backButton.ts`
  `pressBack()` = what the phone's back does (their ✕ / Cancelar default). Every blocking wait (photo and video) uses only these;
  `AiLoader`, `BarLoader`, `loadingTips.ts` and the old bar's CSS were deleted (23 Dec). `onCancel={null}` = a job that
  can't be stopped («Seguir editando» instead). Non-blocking: `JobProgress` (in-panel line) and small rings.

### Still pending
- The viewer's two-finger pinch (`Preview.tsx` ~350) keeps its own listeners: its end only stops when fewer than two
  fingers are left. The phone timeline's touch clip drag and its pinch zoom (touchmove / touchend) stay as they are.

### Total of the four phases
`src/` +1 027 / −1 532 lines (−505 net, ignoring whitespace), `styles.css` 2 055 → 1 968 lines (194 → 186 KB) after
phase 1–3 (it has grown since with new features), `mobile.css` 409 → 384. `src/` is ~120 000 lines with the data
tables and catalogs, so the net cut is well under the 10–20 % first hoped for: most of the size is content (stickers,
looks, textures, text styles, catalogs) and code that is already specific. The gain is uniformity: one dialog shell,
one tool head, one CTA, one drag helper (no hand-written pointer listeners left in the editors' drags), one set of
canvas / maths helpers.
