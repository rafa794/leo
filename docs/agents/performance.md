# Performance testing (phone speed of every feature)

Read this to measure, compare or improve Leo's speed on a real Android phone, or to continue the performance pass.
Speed fixes already made in Retrato / makeup are in `makeup.md` ("Speed on phones").

## Goal (Dec 2026 task, not finished)

1. Measure EVERY feature on the maintainer's Galaxy S22 (`SM-S901B`, adb serial `R5CWC1BDH1B`, Android 16):
   time to open / first content, tapping a tile or style (time to result), dragging each kind of slider (frame avg,
   p95, redraws/s, long tasks, time to full quality after lifting the finger), anything with a «loading». Numbers only.
2. Keep a dated baseline table (below) and the raw JSON in `tests/perf/` (`s22-YYYY-MM-DD.json`).
3. `npm run perf` before each release: same table, compared with `tests/perf/budgets.json`, exit 1 on a regression.
4. Vitest timing tests with generous budgets for the pure parts (`makeupFacePixels`, `renderRetouch` on a
   synthetic face, `retouchPixels`) in `tests/unit/perf.test.ts`, so `npm test` catches gross regressions. **Not written yet.**

## How to run it

1. Debuggable build (the WebView must be debuggable, CDP is how the script drives it):
   - back up `capacitor.config.json`, add `"webContentsDebuggingEnabled": true` inside `"android"`;
   - `npm run android:release && node scripts/android-install.mjs` (installs "Leo" on every adb device);
   - restore `capacitor.config.json` (`git checkout capacitor.config.json` if it had no other changes).
2. Phone on USB, screen on. Run in the BACKGROUND (it waits for the maintainer and can take minutes; a foreground
   run with no output looked hung):
   `node scripts/perf.mjs --serial R5CWC1BDH1B --no-fail --save tests/perf/s22-<date>.json > perf.log 2>&1`
3. The script restarts Leo (start-up numbers), then prints «Abre … un proyecto de FOTO con una cara» and waits
   (max 10 min) until the maintainer opens one; later «… un proyecto de VÍDEO con 2 clips o más».
   **The maintainer opens projects himself.** Never tap project cards from a script or CDP (the first button on a
   card is «Borrar proyecto»). Buttons inside the editor are fine.
4. At the end of each part it presses «Deshacer» until it is disabled (undo history resets when a project opens,
   max 100 steps), so the project goes back to how it was opened. If Leo crashes mid-run, nothing is undone: tell
   the maintainer to check his photo (filters / effects may have been saved).
5. Leave the DEBUGGABLE build installed on his phone (his rule, 25 Dec 2026: he keeps testing with it); only GitHub releases are normal builds. One app only: "Leo", never a separate dev app.

Options: `--only home,photo,video`, `--skip photo.aifx,retrato` (id prefixes), `--export` (also times an export;
the MP4 lands in DCIM/Leo on the phone, ask first), `--save file.json`, `--write-budgets` (budgets = value ×
1.6 + margin; redraws/s: value × 0.5, a minimum), `--no-fail`, `--port 9335`.

## How the script measures (`scripts/perf.mjs`)

- CDP over `adb forward tcp:<port> localabstract:webview_devtools_remote_<pid>`; injects `window.__pf`:
  rAF frame intervals (only while measuring), `longtask` observer, MutationObserver, visible loaders
  (`.ai-loader`, `.erase-loading`, `[class*=loading]`…), and hooks canvas / WebGL draw calls (a filter or slider only
  repaints the photo, no DOM change).
- **tap** = click via CDP, then `settle`: time until the last activity (mutation, long task, frame > 120 ms, loader,
  canvas draw) before 700 ms of quiet. `.content` variants = time until the tiles' images exist.
- **swipe** = real finger via `adb shell input swipe` across a slider / canvas (1–2 s). Coordinates: CSS px ×
  devicePixelRatio + an offset calibrated once with a swallowed adb tap (the WebView doesn't start at the screen
  edge on every phone/emulator). Reports frameAvg, frameP95, redrawsPerSec, longTasks, afterLift (from the real
  `pointerup` to the last redraw). Warns when a slider's value didn't change (something covered it).
- Samsung's adaptive refresh drops to ~24 Hz without a finger on the screen: frame times only mean something during
  adb swipes. Tool selectors: phone tool bar `.m-tool[data-tool=…]`, `.m-back` deselects a layer first, sheets
  `.m-sheet .look`, Retrato `.portrait-item[data-item=…]`, `[data-retouch-tab=…]`, `.portrait-dock .portrait-slider`,
  makeup `.mk-look`, `.portrait-opts .mk-tile`, `.mk-sw`, studio `[data-testid=photo-pad]` / `.mk-studio-live` /
  `.mk-studio-done`; video `.mt` (timeline), `.m-play`, `.joint`, `.mt-plus` (gallery `.gp`), export `.m-export`
  → `.modal .btn.primary.block` → `.export-jobs .ok`.
- Explore helpers used to map the DOM on the emulator (`emulator-5554`, also gets the debuggable build): dump visible
  ranges / buttons of a tool, then adapt the selectors. The emulator has no real GPU: its numbers aren't useful.
- Emulator runs (Dec 2026): `--only video` needs Leo already open (`am start -n app.orion.editor/.MainActivity`);
  photo sliders are steady there (16.7 ms), but video scrub / play vary 2–7× between runs of the same build, so compare
  two runs per build, never one.

## Known problems found (fix or work around)

- **Never read a big canvas, even a small piece of it (23 Dec, Borrar)**: drawing a 28 MP GPU canvas into a small
  `willReadFrequently` (CPU) canvas, or `createImageBitmap(canvas, {resize})` then reading it, reads ALL 28 MP back
  (0.4–0.5 s); `getImageData` of 96 px patches straight off the 28 MP canvas cost 0.66 s. Draw into a small **GPU**
  canvas (no `willReadFrequently`, ≥ 512 px) and read only that one. The first read right after heavy GPU drawing
  waits for the GPU (MagicTouch's JPEG is made 0.7 s after the picture changes). Pixel loops over the photo's size
  (selection, dilation, blending) belong on a ≤ 640 px crop in a worker, or on the GPU as canvas compositing.

- **Main-thread traps found closing Retrato (23 Dec)**, all measured on the S22 with a CPU profile split by the page's own
  long tasks (harness `cprof4.mjs`, counts the browser's «(program)» time too — leaving it out hid the biggest blocks):
  `createImageBitmap(blob, crop / resize)` on the page decodes in the background but **crops and shrinks on the main
  thread** (0.15–0.3 s a photo: use `bitmapOffPage`, lib/bitmapOff.ts); `createImageBitmap(<img>, resize)` and the first
  `drawImage` of a big `<img>` decode / shrink it on the page; the first `readPixels` after a GPU pass waits for the GPU
  (wait on a `fenceSync` between pauses); one big `postMessage` of bytes (send in parts); `loseContext` of several
  contexts at once; the first use of a WebGL context compiles its shaders (~25–55 ms: give it a task of its own).
- **More of them, closing Remodelar / Quitar fondo (23 Dec)**: any GL call that frees GPU memory (`texImage2D` to 1×1,
  `loseContext`) right after a tool closes waits for the GPU still drawing the closing picture (~40 ms each): don't shrink
  textures of a context you are about to lose, and lose contexts one per task. An awaited `createImageBitmap(canvas)` often
  resolves **in the same task**: put a `setTimeout(0)` after it when the rest must be a task of its own. `stageMedia`
  base64-encodes on the page: ≤ 256 KB a piece (512 KB ≈ 45 ms). Not part of a close but seen 8 s after one: Retrato's face
  prefetch (`prefetchFaces`) held the page 0.3–0.6 s once after 8 s without touching an edited photo: the web MediaPipe's
  cold first run (one wasm call, can't be split). Fixed 23 Dec: the prefetch finds faces natively from the file
  (`detectFacesOffPage`, JPEG made in the bitmap worker; Retrato opened by hand stays web, faster when someone waits),
  its look tiles and makeup warm-up go in 12 ms pieces, the masks one product at a time (all at once: one ~250 ms step).
  Then (23 Dec, later) the makeup steps themselves: `buildFaceSteps` (a step between products' masks; all at once
  ~320 ms), the GPU pass's float maps interleaved ahead with no GL call in between (`prepMakeupPass`) and its pixels
  taken after a fence (`gpuPassSteps`), the lash layers drawn ahead a few hairs a step on a software canvas
  (`warmLashesSteps`: the cost was drawing every hair when the layer was first read, not its 0.4 px blur). S22, project
  opened + Remodelar closed + 20 s still: worst task 91 ms (was 336), the rest 52–65 ms: single mask blurs
  (`blurRaster` on the CPU, 22–49 ms) and the GC. Then the masks' blurs in steps too (`blurRasterSteps`, a step every
  96 rows / columns, lips / lip liner masks included): **one task of 50–53 ms in the whole run**, CPU or GPU blur.
  **Trap (froze Maquillaje on a look's tap, 23 Dec, fixed)**: a WebGL fence's state only changes between the
  browser's tasks, so a step that waits on one (`yield` until `clientWaitSync` says done) never ends when the steps are
  run in one go (`runSteps`): check `syncRuns` and read back directly there. Measure the sync paths (taps in the
  dialogs) too, not only the background ones.
  Trap: the S22 had `orion.gpuBlur = '0'` left in Leo's storage by an old comparison, so every mask blur ran on the
  CPU there (cleared 23 Dec): check `localStorage` for `orion.*` switches before trusting a phone's profile. Trap: a 2D canvas runs its drawing when first read, so the cost of
  hundreds of strokes shows up in `getImageData`; force pieces with a 1-pixel read between batches.

- **Leo closed when Retrato saved** («Cerrar (se guarda)») after ~15 tools in one session: probably memory piling
  up. Next run: in short parts with a Leo restart between them (`--only photo --skip retrato,makeup`, then
  `--only photo --skip photo.` for Retrato + Maquillaje, then `--only video`).
- Script: `retrato.retouch.smooth` slider didn't move (value unchanged; check what covers it / that «Suavizar»
  is the picked item). `photo.filters.open` settle is long (4.5 s) because tiles keep rendering.

## Baseline — Galaxy S22, 7 Dec 2026, 0.1.11 (release APK, debuggable WebView)

Raw: `tests/perf/s22-2026-12-07.json`. ms unless noted; frames = during a real swipe.

| Area | Measure | S22 |
|---|---|---|
| Start | cold start (am start) / first paint / project list | 354 / 744 / 302 ms |
| Filtros | open (thumbnails / settled) | 757 ms / 4.5 s (750 ms freeze) |
| Filtros, Efectos | first tile / next tiles | ~830 ms / 20–35 ms |
| Filtros, Efectos, Texturas, Marco | intensity slider | 9–10 ms avg, p95 16–18, ~46 redraws/s |
| Efectos IA | open / tap tile | 391 ms / **crash** |
| Texturas · Marco · Stickers | open | 646 · 231 · 598 ms |
| Ajustar, Niveles, Curvas | open / slider | 80–300 ms / 9–10 ms avg, p95 12–16, 87–105 redraws/s |
| Texto | open / text effects / templates | 157 / 622 ms / 1.9 s (686 ms freeze) |
| Pincel | stroke | **332 ms avg, p95 1.2 s, 2.5 redraws/s** |
| Remodelar | open / stroke | 1.7 s / 23 ms avg, p95 46, 41 redraws/s |
| Borrar | open / stroke / result after lift | 1.9 s / 20 ms avg, p95 64 / 2.3 s |
| Quitar fondo | open / AI cut-out / close | 126 ms / 6.1 s / 1.6 s |
| Retrato | open / Automático | 610 / 637 ms (425 ms freeze) |
| Retrato | Ojeras slider / after lift | 43 ms avg, 23 redraws/s / 3 s |
| Rostro | Cara, Ojos sliders | 37–40 ms avg, p95 73–83, ~20 redraws/s |
| Luz | slider | **191 ms avg, 4 redraws/s** |
| Maquillaje, video, export | — | not measured yet (crash above) |

## S22 photo pass, 22 Dec 2026 (night) — `perf.mjs --only photo`, two runs (Texto skipped: its open waits for a panel
that no longer appears, «Selecciona un texto» → 30 s timeout and the rest «no encontrado»; fix the script)

| Tool | Numbers |
|---|---|
| Filtros / Efectos / Efectos IA / Texturas / Marco | open 0.27–1.3 s; first tile 1.1 s (Filtros), **10.1 s** (Efectos IA, first AI model run), next 11–58 ms; intensity ~45 redraws/s, no long tasks |
| Ajustar / Niveles / Curvas | open 0.23–0.33 s; 87–107 redraws/s |
| Pincel | open 98 ms; stroke 84 redraws/s (was 2.5); close 2.5 s (block 326 ms) |
| Remodelar | open 1.1 s; stroke 78/s; close 2.8 s (block 421 ms) |
| Borrar | open 0.61 s (was 1.9); stroke 58/s; close 9 ms |
| Quitar fondo | open 0.44 s; close 4.0 s (block 570 ms) |
| Retrato | **open 10.5 s**; Automático 0.66 s; sliders (Suavizar, Ojeras, Cara, Ojos, Luz) **3–5 redraws/s, ~140 ms a frame**, 0.3–0.6 s after lift; close 6.8 s (block 627 ms) |
| Retrato, 23 Dec (after) | open: face 13 ms (prefetched), first native frame ~0.6 s (no longer waits for the makeup look tiles); sliders all native: Suavizar 99, Cara 46, Luz 27 frames/s (`__orionNativeRetouch.drawn`), page draws 0; close 0.13–0.35 s, then 5–6 long tasks ≤ 541 ms (background save). The 22 Dec «3–5 redraws/s» counted page draws, not the native picture |
| Retrato, 23 Dec (close + sliders) | sliders measured right (the native counter's **change** while the finger moves, `lfps.mjs`): Luz 55–57, Cara 40–56, Suavizar 56–58 frames/s = the rate `adb input swipe` sends (page = native); the GPU draws the whole chain at 120/s, the screen's ceiling (`gbench.mjs`). The «Luz 27» was `rp2.mjs` dividing the native counter **since opening** by the run's time. Close: dialog gone in 0.10–0.22 s, then 4 long tasks of 52–62 ms (before 6–9, up to 300–629 ms); save.bake 1.4 s + save.replace 1.2 s, all in the background |
| Closes, 23 Dec (Remodelar / Pincel / Quitar fondo) | profile of each close (`cprof4.mjs` adapted: tool, one stroke / Recorte, close). Today before any change (Retrato's fixes already in): Remodelar 209 (full-size `warpGL` on the page) + 67 (`releaseWarpGL`) + 53 ms (`stageMedia`); Pincel none over 50; Quitar fondo 84 (thumbnail's `toDataURL` in the tap's task) + 64 ms (`stageMedia`). After: **no task over 50 ms in all three** (Remodelar saves natively, `composePhoto` with its field) |
| Mejorar, 23 Dec (12 MP, 4000×3000) | quick: result on screen 1.0–1.4 s first run, 0.6–0.8 s after (4 long tasks ≤ 355–750 ms on the first, model / shader warm-up), file encoded in a worker 0.5 s; dragging the photo 8.4–8.5 ms a frame (120/s) before AND after; app memory 700 MB → ~770 MB and flat over 4 runs in a row (`dumpsys meminfo`, TOTAL PSS). «Más calidad con IA» ×2: 147 s, result 4096×3072 (was ~7300×5480 allowed). The leak's size before the fix was NOT measured (worked out from the code: ~4 × 48 MB of GPU buffers per 12 MP run kept for good). Script: scratchpad `m.mjs` (start / open / drag / enhance / mem) |
| Efectos IA, 23 Dec | first effect on a photo, Leo just started: 1.27 s (model load 0.57 + finding 0.49); panel open 4 s first: 0.97 s (model preloaded). Not the «10.1 s» above any more |
| Maquillaje | open 8.7 s by this script (it waits for many tiles, run right after Retrato; the opening film: 5 tiles at 1.35 s); looks 12–21 ms; sliders show 0 redraws/s = drawn by the native picture, which the script can't see (not judged) |

Older Maquillaje numbers (previous sessions, see `makeup.md`): 35 look tiles ~0.47 s after tapping Maquillaje,
Labios slider 13–16 ms frames, Looks intensity 20–30 ms.

## Memory pass (7 Dec 2026, evening) — where it stands

Measured over wireless adb (`adb connect <ip:port>` from Ajustes → Depuración inalámbrica; the port changes when the
phone leaves the network). `perf.mjs` now records `<id>.mem` after each tool: the WebView page's PSS and the app
process's PSS with its graphics share (the WebView's GPU memory lives in the APP process); `--diag` adds `<id>.gc.mem`
after a forced GC. A 1 s sampler (`dumpsys meminfo` of both processes + MemAvailable) shows peaks between steps.

- The S22 has ~2.4 GB really free with Leo closed (Android + Samsung + other apps use ~5.4 of 7.4 GB). Android kills
  Leo (`dumpsys activity exit-info app.orion.editor` → `LOW_MEMORY`, the APP process, Leo on screen) near 1.7–2 GB.
- Photo tools (part A): no crash. Graphics memory grew 620 → 1259 MB and stayed (Pincel, Remodelar, Borrar).
- Much of the growth is garbage not collected yet (after a forced GC: Retrato closed page 500 → 285 MB, app 845 → 538).
- Fixes made (not committed, not yet confirmed to stop the crash):
  - `src/lib/toolMemory.ts`: `useToolMemory()` in every tool editor (Retrato, FaceStudio, Remodelar, Borrar, Pincel,
    Quitar fondo) shrinks the canvases the tool put on the page when it closes; `onToolRelease()` releasers run when
    the last tool closes: GPU contexts of retouch / makeup / warp lost (`drop*GL`), makeup memos, face prefetch, idle
    AI workers (cutout, LaMa, upscale) terminated. Retrato's save calls `releaseToolMemory()` first.
  - `faceArt.ts` temp canvases zeroed per stroke; makeup memos capped (pixelMemo 7 → 3, maskMemo 49 → 17).
  - `bakeRetouch` crops round hand-painted strokes instead of doing the whole photo.
  - Result: app memory during Maquillaje 650–850 → 400–650 MB.
- **Still crashing: Retrato / Maquillaje save** («Cerrar (se guarda)» after makeup + Cejas + Maquillar a mano): the
  page jumps 740 MB → 2.15 GB in ~20 s. When the face fills most of the photo `bakeRetouch` falls back to
  `renderRetouch` on the WHOLE photo at full size (crop > 70 %), and that pass allocates ~1.5 GB. Next step: make the
  full-size pass tile-based (or cap its working size), check the photo's resolution, then re-run part B.
- Save fix 2 (7 Dec, night; **not measured on the phone yet**): «Maquillar a mano» / eraser drew on whole-photo layers
  (`paintLayer` W × H, plus Skia's blur) and copied the whole photo for the eraser; now only the strokes' box. The skin
  pass (`colourGL`) reads the GPU back in ~8 MB row bands instead of two full-size copies. Same pixels (unit test:
  face filling the photo + paint + eraser, identical to the whole-photo pass; full-size canvases 8 → 6).
- **Fixed (run B7, 22:17):** the full-size save no longer crashes. `renderRetouch(…, once)` on a photo over
  `retouchDebug.bigPass` (8 MP) runs colour + makeup on a ≤ 8 MP copy and adds only their CHANGE back at full size,
  band by band (`leanColour`); the shape changes still warp at full size. Retrato + every makeup product + Cejas +
  Maquillar a mano + save: no crash; page peak while saving 2.15 GB → 1.28 GB (app 855 MB); Retrato close 10 s,
  Maquillaje close 13 s. Still over the 1 GB goal: next, the colour pass at full size and the copies in `bakeRetouch`.
- **Cejas faster (run «cejas», 22:4x):** `drawFaceArt` (brow styles + Maquillar a mano) now works only on the box of
  its strokes (+ room for the blurs), not the whole face + 35 %. Slider 451 ms → 54 ms/frame (1.4 → 16.5 redraws/s),
  after lift 1.4 s → 0.39 s, style 2.3 → 0.84 s, open 8.7 → 4.0 s.
- **Cejas open (run «cejas2»):** the grain was a pattern `fillRect` per brow hair (~100 per style × 12 tiles = 2.4 s
  of 5 s, found with the CDP Profiler); now tiled once per call and copied per stroke (same pixels). Open 4.0 → 1.27 s
  (tiles visible at 0.97 s), style 0.58 s, after lift 0.23 s.
- **Luz (runs «luz», «luz2»):** face weights cached per size (`portraitLight.ts`, ~80 % of each frame in the
  Profiler) and Luz applied on the half-size drag copy instead of the full view (`RetouchDialog` `lightBuf`). Slider
  179 → 94 ms/frame (4 → 8.1 redraws/s), after lift 0.43 s.
- **Luz on the GPU (run «luz3»):** `portraitLightGL.ts` = the same maths in one WebGL2 pass for preview sizes (≤ 4 MP,
  ≤ 4 faces); the CPU loop stays the reference, the fallback (no WebGL2) and the save path. Slider 42 ms/frame
  (21 redraws/s), after lift 0.18 s. GPU vs CPU look not compared by a test (no WebGL in Node): check on the phone.
- Slow points confirmed (fresh Leo): Cejas (browMakeup) open 9–11 s, slider 370–395 ms/frame (1 redraw/s); Retrato
  open 4–7.7 s, close 12–23 s; Luz slider ~185–198 ms/frame; Maquillar a mano open ~5 s, 2.8 s after lift.
- Part B raw JSON: `tests/perf/s22-2026-12-07-partA.json` (photo tools), `-partB*.json` (Retrato + Maquillaje runs).
  The makeup colour step isn't found by the script (selector to fix). Video not measured yet.

## To do (for whoever continues)

1. Run the missing parts (Maquillaje with every product / style / colour / Maquillar a mano; video: scrub, play,
   transitions, filters, text, music, import picker; export only with the maintainer's OK). Merge into the JSON
   and the table above.
2. `node scripts/perf.mjs … --write-budgets` once the numbers are complete; add `"perf": "node scripts/perf.mjs"`
   to package.json.
3. `tests/unit/perf.test.ts` (Vitest, generous budgets, CPU paths only).
4. Typecheck, install the normal build, report honestly what was / wasn't measured.

### Pincel (7 Dec 2026)
- Stroke layer cropped to the stroke's box; live preview canvas sized to the screen (not the photo).
- S22: frame 338 → 12.9 ms (2 → 75 redraws/s), open 3.9 → 3.4 s, close 1.6 → 0.2 s.
  afterLift 1138 → 11 ms: the shown ink is a screen-size canvas (strokes added one by one, not all replayed); the
  full-size ink lives off screen and is drawn only when saving. Final run: frame 10.9 ms (90/s), open 1.6 s.

### Maquillar a mano (7 Dec 2026)
- After a stroke the studio waited ≈0.24 s for renderRetouch and ≈0.26 s for a JPEG encode/decode of the pad.
  Now the open studio gets the rendered canvas itself (`FacePad.pic`, drawn by `PadCanvas`); the JPEG stays only for
  the small thumbnail. `applyMakeup` keeps the last face's pixel-products pass (`pixPassMemo`, key = params without
  hand strokes), so a stroke doesn't redo foundation / blush… (helps most with many products on).
- The pad canvas is kept (`pad.pic`) also while only the thumbnail shows, so opening the studio doesn't render again;
  after the studio the thumbnail draws that canvas (url `live:n`) until the next JPEG.
- S22, all 13 products on: afterLift 2.8 s → 0.48 s, open 5.4 → 2.5 s (the studio shows in 26 ms; the rest is the
  previous product's background work settling), close 2.6 → 0.9 s, drawing 67/s.

### Retrato save (8 Dec 2026)
- Test photo 4111×6870 (28 MP), face big enough that bakeRetouch takes the whole-photo (lean) path.
- Split before: bake 4.0 s, Luz 3.0 s (CPU, full size), JPEG + import 2.5 s.
- Now: `addSmallChange` (faceRetouch.ts) is the shared "small copy + upscaled delta" pass (row-cached bilinear,
  per-column indices precomputed); Luz rides in the same small pass when bakeRetouch goes lean (`extra`), otherwise
  it runs on a ≤3.9 MP copy (GPU path) + delta. Note Luz is then applied before the warp (smooth, not visible).
- S22: save 10.5 → 7.7 s (bake + Luz 7.2 → 4.4 s). Left: JPEG encode + re-import 2.4 s, makeup on the 8 MP copy 1.1 s.
- Later the same day: the style tiles kept being made during the save's async steps (≈2 s): `apply()` now sets
  `editUntil = Infinity` so `renderTiles` waits; Luz inside the 8 MP small pass goes through a further ≤3.9 MP copy
  (GPU) — 1 s → 0.4 s. Same 28 MP photo: close 11.0 → 7.4 s (JPEG encode 2.4 s is now the biggest part).
- Retrato's save now runs in the background (busy card «Aplicando retoque…», `apply()` closes the dialog first;
  `bakeRetouchAsync` + `addSmallChangeAsync` pause every ~40 ms). perf records `retrato.saveBackground`.
  S22, 28 MP: Retrato closes at once; the editor still has one ≈2 s freeze (full-size warp on the GPU + its readback,
  the editor's redraw of the new 28 MP picture); the photo is replaced ≈5–6 s after closing.

### Maquillaje save: no long freeze (8 Dec 2026, afternoon)
- The 4.8 s block was the makeup pixel products on the ≤ 8 MP lean copy, one synchronous call (the face region of
  that copy is > 4 MP, so the GPU path is skipped and the CPU loop runs). Now the chain is generators that yield:
  `makeupFacePixelsSteps` (between its maps, each resampled mask, every 16 rows of the pixel loop),
  `applyMakeupSteps`, `renderRetouchSteps` (after the colour pass when `once`) and `smallChangeSteps` takes a
  generator `run`. The sync functions (`makeupFacePixels`, `applyMakeup`, `renderRetouch`) drive the same generator
  with `runSteps`, so the pixels are identical (unit test: `bakeRetouchAsync` == `bakeRetouch`, lean path forced).
- A `once` save no longer passes `pixSrc` to the makeup: its memos were two more face-size copies.
- `perf.mjs` colour step: the «Personalizar» button was looked up with the visibility filter and was scrolled off
  after the slider swipe; now found in the DOM and scrolled into view (checked by hand on the S22, not yet re-run).
- S22 (`tests/perf/s22-2026-12-08-makeup2.json`, same command as the morning run): makeup.close 15.6 → 9.9 s, max
  block 4.8 → 1.4 s; retrato.close block 2.9 → 0.94 s (6.6 s); makeup.studio.open page memory 1.10 → 0.91 GB;
  makeup.open 5.7 s (block 0.68 s); Cejas slider unchanged (13.6 redraws/s, 1.29 s of long tasks).
- Left: the ~1.4 s block (full-size warp on the GPU + readback / the new picture's redraw), the JPEG encode, page
  memory during the save not sampled by the script; Cejas slider not touched.

### Maquillaje save 2 (8 Dec 2026, evening)
- `bakeRetouch` is now a generator (`bakeRetouchSteps`); `bakeRetouchAsync` drives it with a pause every ~40 ms. The
  crop-round-the-face path (crop ≤ BIG_PASS) used to run colour + makeup in one go; the LeanNeeded / leanPre
  rethrow trick is gone (Luz rides along as an explicit `extra`). Unit test: async == sync on both paths.
- `replacePicture` encodes big canvases in a worker (`encode.worker.ts`, ImageBitmap → OffscreenCanvas.convertToBlob),
  freeing the canvas at once. `importFile` makes photo thumbnails with `createImageBitmap(file, resize…)`; the player
  draws a photo only after `img.decode()` (the previous picture stays on screen meanwhile).
- `perf.mjs` now records `<id>.memPeak` (page PSS sampled every ~0.3 s during the save) and the save's steps
  (`performance.measure('save.bake' | 'save.replace')`), for `retrato.close` and `makeup.close`.
- S22 (`tests/perf/s22-2026-12-08-makeup3.json`): retrato.close 6.9 s, block 0.94 → 0.85 s, page peak 0.82 GB
  (bake 4.8 s, replace 1.0 s); makeup.close 9.9 → 9.7 s, block 1.40 → 1.35 s, **page peak 1.21 GB** (bake 7.5 s,
  replace 1.0 s). The colour step works now: 12 of 13 products (concealer: no «Personalizar» swatches found).
- `perf.mjs --profile <file>` saves a CPU profile of `makeup.close` (Profiler, 0.5 ms sampling). Found the 1.5 s step:
  `drawFaceArt` (brow styles + «Maquillar a mano») ran in one go inside the makeup generator. Now `drawFaceArtSteps`
  yields after each stroke, each layer read, each blur and every 64 K pixels (sync form drains it: same pixels).
- S22 after that (`tests/perf/s22-2026-12-08-makeup5.json`): makeup.close block 1.35 → **0.89 s** (11.4 s total, page
  peak 1.21 GB); retrato.close block 0.86 s, 7.0 s, peak 0.82 GB. Total time not shorter (8.9 s bake, 1.2 s replace).
- Still left (from the profile, in order): (1) 0.77 s `getImageData` at the start of `smallChangeSteps`: it flushes the
  28 MP → 8 MP `drawImage` downscale (one op; banding it would change pixels at the seams); (2) 0.55 s when the new
  photo is first drawn: `colorPass.prepare` → `createImageBitmap(img)` 0.34 s + `restore` 0.21 s (the full image drawn
  once before the small copy exists); (3) 0.49 s in the GPU colour pass readback (`readPixels`, bands of 8 MB). Page
  peak in Maquillaje still ~1.2 GB: not attacked yet.

### Maquillaje: fluid while working, the wait goes to the loader (8 Dec 2026, night)
- Maintainer's rule: a long wait before / after (with the loader and its %) is fine; while working there must be no
  hitches. The save's % used to sit at 0 for ~9 s: now it moves with time against the last save's ms per pixel
  (`saveRate`, localStorage `orion.retouchSaveRate`, default 0.3 µs/px), 0.86 after the bake, 0.9 while encoding.
- Profiles of taps (`perf.mjs --profile-steps makeup.look1,makeup.contour.style`): each tap's full-quality frame ran
  `renderRetouch` → `makeupFacePixels` in one go (~350 ms). Now `renderRetouchAsync` (12 ms slices, dropped when a
  newer change comes) draws it; the half-size frame still answers at once. Preview makeup now also goes through
  `applyMakeupSteps` (same pixels; unit test).
- S22 over wifi adb (`tests/perf/s22-2026-12-08-makeup7.json`, also includes the new «Maquillar a mano» layout):
  every look / style / colour tap now has no long task over 200 ms (before 250–600 ms each), except brow style 224 ms;
  makeup.close 9.1 s, block 0.89 → 0.52 s, page peak 1.26 GB; retrato.close 6.8 s, block 0.93 s, peak 0.89 GB.
  Left: makeup.studio.open block 0.99 s, retrato.retouch.auto 0.47 s, brow slider 10.7 redraws/s, Maquillaje save
  memory > 1 GB. With `--only photo` Leo must already be running (the script doesn't start it).

### Quitar fondo (8 Dec 2026)
- Measured: «Recorte» (MODNet, 512 × 864 input for a 1600 px photo) is ~4 s of pure model time in the worker; the main
  thread part is ~40 ms. The fp32 model is no faster than the int8 one (same 1.5 s on a Mac core): time ∝ input pixels.
- Android WebView never becomes `crossOriginIsolated` (tried COOP + COEP `credentialless` and `require-corp` from
  `shouldInterceptRequest`: headers arrive, still no SharedArrayBuffer), so ONNX runs on one core. Don't retry.
- Fix: when the tool opens and MODNet is downloaded, «Recorte» is worked out in the background (`pre` in
  `CutoutDialog.tsx`, not for «Borrador»); tapping it uses that result. Emptiness check reads the matte
  (`maskCoverage`) instead of reading the 1600 px mask back.
- S22: tap → result 5.4 s → 0.34 s (when tapped ≥4 s after opening; earlier, the rest of the 4 s). Raw:
  `tests/perf/s22-2026-12-08-cutout.json`. «open» in the script now reads 4.3 s because it waits for that background
  work; the buttons show in ~15 ms. A 1.1 s long task was seen once when the background result arrives: not explained
  yet (main-thread part measures ~40 ms; maybe GC) — check next time.

### Filtros: open (8 Dec 2026)
- Cause found by CPU profile (CDP, cold open right after the photo project opens): not Filtros itself but Retrato's
  background prefetch (`prefetchFaces` in `RetouchDialog.tsx`: MediaPipe face detection ~0.9 s of one-thread wasm,
  13 look tiles, makeup maps `renderRetouch(WARM_ALL)` ~1.2 s), which starts when a photo opens and ran on top of the
  Filtros sheet. A second open of Filtros in the same session had no long task at all.
- Fix: the prefetch steps aside (`whenQuiet` / `quietUntil`) while a phone tool sheet (`.m-sheet`) is open and until
  2 s after the last tap / click / key; once Retrato or Maquillaje asks for the faces (`wanted`) it stops waiting.
  Also the Filtros tiles are now made in ≤8 ms slices outside React's render (`useLazyThumbs` in
  `MediaInspector.tsx`, `peekThumb` in `lookPreview.ts`) instead of all in one render.
- First filter tap: `colorPass.run` uploaded the full photo (`texImage2D` 387 ms for the 28 MP test photo). Now
  `colorPass.prepare` (called from `render.ts` on every draw, cheap) makes a ≤1.5× screen-size copy of a still photo
  off the main thread (`createImageBitmap` with resize) and `run` uploads that when it's at least the output size;
  export / big zoom still use the full picture. `u.px` stays 1 / source size, so sharpen / blur look the same.
- S22 (perf script, Filtros only, same photo): open settled 4.9 s → 0.5 s (content 1.95 → 0.49 s, worst block
  830 → 207 ms); first tile 873 → 69 ms (block 416 ms → none); next tiles 20–40 ms; intensity slider unchanged
  (9.8 ms avg). Raw: `tests/perf/s22-2026-12-08-filters.json`. Other tools that turn on the colour pass (Ajustar,
  Efectos…) should gain the same on their first change: not measured.

### Efectos IA closed Leo (8 Dec 2026)
- Cause: `cutout()` (`ai/segmenter.ts`) sent the full picture (28 MP photo) to MediaPipe on every redraw, and some
  effects are animated (constant redraws): the WebView renderer reached ~2.1 GB in ~12 s and Android killed it
  (MainActivity then recreates the page, so it looked like Leo closed / restarted).
- Fix: the segmenter gets a ≤ 512 px copy (the model works at 256 px anyway); a still picture (`ImageBitmap` /
  `HTMLImageElement`) is segmented once and its mask reused while the same image object is drawn.
- S22: all 34 styles tapped one by one, no crash, renderer 260–450 MB. Perf (`tests/perf/s22-2026-12-08-aifx.json`):
  open 668 ms, first tile 820 ms, next 31–829 ms.
- Intensity slider: `render.ts` draws Efectos IA at the size the picture is shown (`fit × 1.25`, never above the source;
  export size when exporting) instead of the full photo. S22 (`tests/perf/s22-2026-12-08-aifx2.json`): frame
  166 → 10 ms, 5 → 44 redraws/s, long tasks 1.6 s → 0, afterLift 181 → 0 ms. First tile measured 2.7 s (1.1 s block)
  in that run vs 0.8 s before: probably the segmenter loading cold after the restart — check next time.
- Not checked: edge quality of the person by eye; videos with Efectos IA (same code path, only the smaller input).

### Borrar: loop, tap, «Eliminar» (23 Dec 2026, S22, 28 MP photo, `lz.mjs` / `el.mjs` in the session scratchpad)
| Step | Before | After |
|---|---|---|
| «Lazo» round a person, release → ready | one 12.6 s task (contrastMap at 28 MP; ~1 min when regionPick dilated at full size) | 0.1–0.4 s, no task > 50 ms (MagicTouch fallback, 5 points: ~3.5 s, page free) |
| «Tocar objeto» on a person | ~2.3 s per tap: 0.8 s getImageData + 0.4 s JPEG in the tap + 0.45 s repeated warm call + 0.6–0.7 s mask enlarged to 28 MP; model itself 235–270 ms | ready ~0.3 s after the tap (model + bridge), no task > 50 ms |
| «Eliminar» (Avanzado, a person) | 7.8 s, tasks of 6.1 s + 1.1 s (loader jumping) | 1.5 s, tasks ≤ 96 ms; one 0.39 s gap without frames at the start (GPU busy: the 28 MP copy, not the page) |
| Clonar stroke | — | 59 drawn/s, no long task (first stroke: one 0.33 s gap) |
| Borrar › Pincel stroke | 6–25 drawn/s, 0.6–0.8 s holes, 0.25–0.46 s task on release (`hasPaint` read the 28 MP mask) | 110–116 drawn/s (120 Hz), no long task; the 28 MP mask is off screen, the stroke drawn live only on a ≤ 2048 px copy and onto the mask in one path on release |

### Borrar: open and result (8 Dec 2026)
- Open: the photo is decoded with `createImageBitmap` (off the main thread) in `sourceFrame` (`objectRemoval.ts`),
  `EraseDialog` keeps that canvas as the working picture (no copy) and only copies the «work» picture for
  Clonar / Mosaico / Desenfoque.
- Result after lifting the finger: «is anything painted?» read the full-size mask (`getImageData` of the whole photo +
  a loop); now `hasPaint()` reads a ≤256 px copy. `maskBytes()` (full size) is only used for «Eliminar».
- S22 (`tests/perf/s22-2026-12-08-erase.json`): open 1.9 → 0.77 s, afterLift 2.3 s → 0 ms, stroke 13.8 ms avg
  (p95 44). Still 2 long tasks during the stroke (max 217 ms): probably `pushHistory` (full-size mask `getImageData`
  on finger down) — next to fix. Not checked: «Eliminar» itself, undo, Clonar / Mosaico / Desenfoque by hand, by eye.

### Transiciones: open (8 Dec 2026)

- The 11.5 s for `video.transition.open` was mostly the script: the phone picker is `.tp` (TransitionPicker), not an
  `.m-sheet`, so the "3+ tiles" wait never matched. Fixed in `perf.mjs` (`.tp canvas`, pick `.tp .tr-pick`).
- Measured by hand over CDP before the fix: picker on screen in ~150 ms, tiles < 1 s, no long tasks. The real cost
  was the first open (gl catalog JSON + stills sprite): `Joints` now preloads both 1.5 s after a cut is on screen
  (`preloadTransitionThumbs` in `TransitionGallery.tsx`).
- S22 after: `video.transition.open` **28 ms** (tiles 26 ms), was 11 542 ms. `video.transition.pick` shows
  «tiempo agotado» (30 s): picking plays the cut, so the screen never goes quiet — not a real slowness. Same pattern
  for `video.text.*` / `video.music.*` (30 s timeouts with content in ~330–390 ms): to look at, likely ongoing redraws.
- Phone UX: no dim veil behind the picker and max height 62vh, so the video stays visible above (like CapCut).
  Tiles now show two own drawn scenes (sunset → sunny day with city and pitch) instead of A/B letters; the scene code
  is duplicated in `scripts/transitions.mjs` and `TransitionGallery.tsx` (keep in sync, rerun the script).
- Animated tiles (maintainer's wish, like CapCut): only tiles on screen play (IntersectionObserver), one loop at
  ~15 fps. "gl:" tiles play pre-rendered FRAMES (14 per tile, 8 tiles per batch into one WebGL canvas, ONE read back
  per batch — every read back from WebGL stalls ~70 ms on the S22, so a copy per tile per frame was hopeless);
  strips cached (max 80, ~270 KB each). `glMix(…, still, at)` reuses the A/B textures and can draw into a cell.
  Still, with the picker open the main thread is ~full: the profile shows (program) = the browser repainting ~24
  changing canvases (our JS is < 5 %). Panel opens in ~140 ms anyway and the loop stops when it closes. The
  maintainer saw it on the S22 and likes it as it is; if a slower phone stutters, animate fewer tiles at a time.

### The whole photo editor (20 Dec 2026, S22, 28 MP photo)

Redraws/s with a real finger; «lift» = finger up → result. How each was fixed: native-inventory.md, block 6. Before = the same day, same phone.

| Tool | Before | After |
|---|---|---|
| Close Quitar fondo / Pincel / Borrar / Remodelar | 17.2 / 15.6 / ~15 / 8.3 s | 1.5 / 0.9 / 3.9 / 2.3 s |
| Maquillar a mano: painting | 74–119/s | same |
| … lift: liner, lips | 0.55–0.9 s frozen | 0.02 s |
| … lift: first stroke / finger / remover | 0.8 s / 1.1 s frozen / (shown late) | 0.4 s / 0.7 s, page free / 0.7 s |
| Ajustar: first touch | 0.55–1.1 s frozen | 0.12 s |
| Efectos IA: first tile | 1.4 s frozen | no long task (1.2 s to show) |
| Perspectiva «Vertical» | 22/s | 85–87/s |
| Borrar › Clonar / Mosaico / Desenfoque | 3–13/s, Leo killed (LOW_MEMORY) | 46–69/s |
| Borrar: first stroke | 0.37 s | ~0.2 s |
| Retrato: Automático, Suavizar, Luz, Cejas / Cara | 40–48 / 75–86/s | 40–48 (the slider's limit) / 85–88/s |
| Look + any product | 26–45/s | 28–42/s |
| Intensity of looks 6 / 30 / 50 | 30–35 / – / 14–23/s | 37 / 31–33 / 25–27/s (19/s in a drag started < 2 s after tapping look 50) |
| A 28 MP photo as a layer: move | – | 108–114/s |
| Work in the background after closing a tool | 10–15 s, blocks up to 0.75 s | 3–4 s, blocks up to 0.5 s |
| Ajustar, Niveles, Curvas / Cambiar color, Pincel de ajustes | 47–113 / 47–57/s | not touched |
| Filtros, Efectos, Texturas, Marco / Efectos IA | 39–48 / 37–47/s | not touched |
| Enderezar, Girar, Recortar, Lienzo / texts, stickers | 36–111 / 63–101/s | not touched |

Same evening, second pass (S22; result on screen at once, see `draftPicture.ts`):

| Measure | Before | After |
|---|---|---|
| Close Retrato / Maquillaje with the retouch visible | ~4 s | 0.05–0.08 s (file 5–6 s later on a PNG, web path) |
| Close Remodelar / Quitar fondo / Borrar | 2.4 / 1.5–2.1 / 3.6 s | 0.05 / 0.1 / 0.23 s (file after ~2 s) |
| Close Pincel | 0.9 s | 0.06 s (file after 1.2 s) |
| Open Maquillaje (looks shown) | 0.5 s | 0.5–0.6 s |
| Open Maquillaje right after saving it | – | **7.6 s** on a PNG photo: it waits for the full-size file. Next thing to fix: open tools on the screen copy |
| Maquillar a mano, lift: first stroke / remover / finger | 0.4 / 0.7 / 0.7 s | 0.15 / 0.1 / 0.18 s |

Not measured on the phone: resizing a layer by its corner (the script missed the handle), the text style sliders.

### Filtros / Efectos / Efectos IA open (21 Dec 2026, S22, cold start, `meas.mjs` in the harness)
| Measure | Before | After |
|---|---|---|
| Efectos IA open, first time | 0.36 s, 3 freezes = 1.06 s (worst 0.33–0.51) | tiles one per frame: worst 0.13 s; tiles kept between sessions (`leo.aiFxTiles.v1`): later opens 0.05–0.08 s, no freeze |
| Efectos IA, tap an effect | 0.85 s | same: ~70 ms of page work, the rest is the native model on the GPU (already the best place) |
| Efectos open | 0.10–0.16 s, no freeze | same |
| Filtros open | 0.5–0.7 s, one freeze ~0.28 s (cold only) | same — cause NOT found: the JS profile has only ~110 ms of tiles in slices. Tried and dropped: warming the LUT / effect passes ahead, decoding the base off the thread with createImageBitmap (first tile 0.6 → 1.6 s, freeze unchanged). Next idea: a trace (not a CPU profile) of the sheet's first paint / raster |
Still under 30/s: the intensity of look 50 (21 Dec: lashes no longer blur or read back per moving frame, drawEyeVectors 473 → 141 ms a swipe, but still 22–26/s on the cut-out test photo; what is left per frame: uploading the 383×640 CPU canvas to the view ~7 ms, browColourOf, quickBrows; tried and dropped: no smoothing on the scale-up, the 7 ms is the CPU canvas flushing its pending work, not the scaling; the real fix is mixing brows / face art / lashes on the GPU). Still over 0.1 s: one block of ~0.5 s (faces found again) 1–3 s after closing a tool.
Tapping a look (21 Dec, S22, profile of looks 50, 6, 20): ~0.5 s of work per look, NOT mostly brows / art / lashes. Split:
the pixel makeup's masks and float uploads (`makeupFacePixelsSteps`: buildFace/memo ~120 ms a look, `upFloat` interleave
+ RGBA32F upload ~50 ms) ≈ 300 ms; brows + face art + lashes (`warpBrows`, `drawFaceArtSteps`, `drawEyeVectors`) ≈ 150 ms.
Then the brow-slider preparation (`prepareBrows`, ~10 steps of 70–120 ms from 250 ms after) makes the next 1–2 s stutter.
Done: `browCover` probes the light once per photo + face (`faceLight` 210 → 12 ms). Then: the mask cache (`maskMemo`) keeps
the 24 most recently used instead of clearing all at 16 (every look rebuilt its masks and their resampled grids), and only
the 3 brow shape steps nearest the strength are prepared after a look (not all 10). Profile of looks 50, 6, 20:
applyMakeupSteps 1.42–1.52 s → 0.81 s, makeupFacePixelsSteps 0.95 → 0.41 s, prepareBrows 0.75 → 0.2 s; look 50's slider
27–29/s after the first swipe (that one 21/s: far shape steps are made under the finger). Tried and dropped: starting
`prepareBrows` 1.2 s later (not provable: "time until smooth" varies ±1 s between runs). Moving the strokes to the GPU
would save at most the ~150 ms.
Native picture vs page (21 Dec, S22, `__orionMakeupBench` = `lib/makeupBench.ts` + `MakeupBench.java`, look 50's
pixel makeup pass, region 690×775, 120 frames with a changing strength, both waiting for the screen): **web 62 fps**
(9.7 ms a frame: upload the region, shader, read back, putImageData on a page canvas) vs **native 118 fps** (5.5 ms:
data sent once, only the strength per frame, drawn on a GL view; the S22 screen is 120 Hz). The slider itself is
27–29/s because of the CPU parts (brows / art / lashes, the CPU canvas flush), so the win needs those on the GPU too.

## Proxies (item 25, Dec 2026)

- **Rejected as default on 9 Dec 2026**: on the phone making a proxy took ~1 min even for a short clip, the busy card covered the preview, and after it finished the preview went blank (cause not found). Back to opt-in (`!!settings.proxies`). Rule: every UI must be mobile friendly; improve fluidity without proxies.
- `lib/proxies.ts`: a video gets one only if it is bigger than the
  proxy AND heavy (short side > 1080, > 5 min, or > 12 Mbit/s, which catches 1080p60 without reading the fps).
  540p / 1.5 Mbit/s on phones (`pointer: coarse`), 720p / 2.5 Mbit/s on desktop. One mediabunny Conversion at a
  time, busy card `proxy-<id>`. OPFS `orion-px-<id>.mp4`, trimmed to 5 GB oldest-first (never a file in use).
- Only `previewUrl` (player `<video>`) and `previewFile` (scrubber) read them; export / thumbnails / AI use
  `m.file`. The phone uses the same `Preview` + player + scrub, so nothing phone-specific is needed.
- Not measured yet on the S22: add a `video.scrub` swipe over a 4K clip to `scripts/perf.mjs` with and without proxy.

## Right after importing (item 25, 9 Dec 2026, S22, 21:36 1080×1920 video)

Measured with CDP (`Runtime.evaluate` with `userGesture: true`, needed for the gallery's «Añadir» → file input) + adb
swipes 2.5 s after «Añadir»; the CPU profile (`Profiler.start`) showed the culprit.
- Filmstrip thumbnails used mediabunny's `canvasesAtTimestamps` on the main thread: the async iterator decodes AHEAD,
  so `whenFree()` didn't stop it, and `copyFrameIfNeeded` + `drawImage` of 1080p frames cost ~1.5 s in 4 s. Now
  `thumbs.worker.ts`: one key frame per thumbnail (`getKeyPacket` + decode + flush), asked one at a time from
  `media.ts` (old path kept as fallback). Result: 16 → 62–69 live scrub frames, p95 142 → 17 ms.
- The scrub cache took ~5 min for this video (and pauses while dragging). The worker now first runs a quick pass
  (`quickPass` in `scrubCache.worker.ts`): 256 key frames in bit-reversed order (coarse → fine over the whole video),
  quarter-size JPEG, published as `<key>-q` after 16/32/64/128 pictures (`type: 'quick'`); `scrubCache.ts` uses it
  until the full cache is done (decoded pictures are dropped on each new index: numbers change). ~10 s to the
  first 16, ~20 s to 128. Its first ~10 s are mostly the 2.5 s debounce + the phone's tier measurement.
- Phone pinch for tests: CDP `Input.dispatchTouchEvent` with two touch points on `.mt`.
- **Measure DISTINCT pictures, not draws** (`scrubStats.distinct`): a fast drag drew 70 times but showed 1–3 different
  pictures. Test: zoomed-out timeline (CDP pinch), 2 adb swipes of 800 px in 0.6 s at 2/4/6/10/20 s after «Añadir».
- Gallery files on Android: ~60 ms latency per small read (5.5 GB file), 70 MB/s for big reads; one mediabunny Input
  reads one thing at a time, parallel reads overlap. The quick pass uses 4 Inputs × 8 reads in flight, decodes key
  frames back to back (queue up to 16: MediaCodec holds outputs), starts 16 coarse then fills outwards from the
  playhead (`focus` messages from `cachedFrame`), publishing about once a second. ~25–35 key frames/s.
- `warmScrub` opens the live scrub decoder when a video is added; cache build waits 0.5 s (was 2.5 s).
- Result (S22, 21:36 video, first import): distinct pictures per fast drag 1–3 → 4–12; quick pass starts at 2.4 s.
  A second open uses the stored cache from the start.

## 5K preview and memory (Dec 2026, feedback items 11–12)

- Preview **proxies are ON by default** (`settings.proxies !== false`, `lib/proxies.ts`): any video > 1080p (or long /
  high-bitrate) gets a 720p (phone 540p) background copy that the player and scrubber decode instead of the original.
  Decoding 5312×4648 HEVC/H.264 frame by frame was the cause of the stutter. Export always uses the originals.
  Projects that switched proxies off (`false`) keep them off; old projects (`undefined`) now get them.
- Electron sets `--max-old-space-size` to 3/4 of the system RAM (min 4 GB, no upper cap; 32 GB Mac → 24 GB). Video frames, GPU textures and WebCodecs buffers live outside this heap and were never capped by it in `electron/main.cjs`.
  Android already has `android:largeHeap="true"`. Not measured on a real 5K file yet.

## Hundreds of tiny clips (11 Dec 2026) — fix written, NOT measured on the phone yet

Found by reading the code (no before numbers from the S22 yet):
- The player opened one `<video>` per clip from −6 s to +3 s around the playhead: 0.3 s pieces («Quitar silencios») =
  ~30 hardware decoders of the same file, the likely crash. Now `assignSlots` / `slotOwners` (`lib/timeline.ts`):
  pieces of one file take turns on 3 elements, max 4 videos open on phones (8 on computers). The next piece starts
  playing silently 0.15 s before its cut (`LEAD` in `player.ts`), seeked before that; no pre-roll seeks while dragging.
- `MobileTimeline` mounted every clip, thumbnail, transition button and ruler tick. Now only ±2 screens around
  `viewT` (`rowClips`); transition buttons that would overlap wait for a zoom in. The touched clip can be unmounted
  mid-swipe, so `touchend` is also listened to on the touched node.
- To do: measure the S22 (project with hundreds of cuts): memory, distinct frames per drag, stalls at cuts.
  The desktop `Timeline.tsx` still mounts everything.
