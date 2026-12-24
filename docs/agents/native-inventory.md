# Native Android inventory (15 Dec 2026, phase 1 — inventory only, no app code changed)

## Hand-over — read this first (keep it current: update it after every step, not only at the end)

<<<<<<< HEAD
**Loaders (23 Dec)**: photo waits use the two shared loaders in `src/components/loaders/` (photo-editor.md «Two loaders
only»); every project opens with loader 1 (`prepOverlay.prepare`: «Preparando foto» / «Preparando tus clips» / «Mezclando el
sonido», same 8 s rule); video AI covers and export use loader 2 too.
=======
**Borrar fluido (23 Dec, branch `claude/foto-borrar-81edd2`)**: the loop / tap selections and LaMa's blend no longer
loop over the photo on the page: small crop in a worker + GPU compositing (photo-editor.md «Borrar, how it stays
fluid»; numbers in performance.md). Native GPU was not needed: the work is tiny once it runs at the model's / a crop's
size, and sending the photo over the bridge would cost more. MagicTouch stays native (235–270 ms on the S22).
>>>>>>> claude/foto-borrar-81edd2

**Retrato fluido (23 Dec)**: Retrato's sliders already ran on the native picture (RetouchView: skin, shape warp, Luz);
opening waited for Maquillaje's look tiles made on the CPU — now Retrato ends its cover on the face alone and the tiles
start 3 s later (or when Maquillaje opens). Closing (23 Dec): the stand-in is the native frame (`RetouchView.snap`),
photo copies are cropped / shrunk in a worker (`bitmapOff.ts`; on the page Chromium does only the decoding off the main
thread), the save's GPU passes wait on fences between pauses and are read in bands, big bytes go to native in 2 MB parts
(PhotoSave joins them): after closing no task over ~60 ms. Luz was never at 27 frames/s (a measuring error: `rp2.mjs`
divides the native counter since opening): ~55/s with adb's swipe, 120/s possible; nothing left there. Numbers:
performance.md. Trap: a build from a git
worktree needs the ignored `public/mediapipe-wasm/` (and `android/app/ncnn`, `opencv`, `local.properties`) copied in,
or the web face detector hangs forever and Retrato does nothing.

**Cierres de foto (23 Dec)**: closing Remodelar, Pincel and Quitar fondo leaves no main-thread task over 50 ms (S22;
were 421 / 326 / 570 ms on 22 Dec). Remodelar's full-size file is warped natively (`openPhoto` + `composePhoto(W, H, [],
field)`, web warp as fallback); the closed tool's GPU contexts are lost one per task without shrinking first; the new
picture's thumbnail is its own task; `stageMedia` in 256 KB pieces. Retrato's face prefetch (8 s after an edit with no
touch) found the face with the web MediaPipe cold (0.3–0.6 s block): now natively from the file (`detectFacesOffPage`),
tiles / makeup warm-up sliced, and the makeup steps finer (masks one product a step, GPU pass behind a fence, lash
layers drawn a few hairs a step, mask blurs every 96 rows): opening a project + Remodelar + 20 s still = one task of
50–53 ms (was up to 336 + the 0.3–0.6 s face search). The S22 had a leftover `orion.gpuBlur = '0'` (cleared). A look's tap in Maquillaje froze the page after these changes (fence wait under `runSteps`): fixed, checked on the S22 (looks apply, ✕ closes in 0.46 s); seen there: long tasks of 50–177 ms while a look applies and one of ~660 ms after closing Maquillaje (not looked into). `tests/unit/perf.test.ts` failed since 21 Dec (its fake ImageData): fixed, 8/8. Not tried by hand. The test project «Proyecto 22 dic
23:15» keeps the test edits of earlier builds (reinstalling clears the undo history).

A session can expire at any moment; the next one (Claude, Copilot, Codex) must be able to go on from here alone.

**Last stop (22 Dec 2026, start the next session HERE)**
- Done and committed (last `3f4e66a`, 22 local commits **not pushed**, push only when he asks): native retouch picture
  (`RetouchView.java` + `lib/nativeRetouch.ts`, on by default, `orion.nativeRetouch='0'` turns it off) covering pixel
  makeup, skin/colour, brows with shape, face art, liner/lashes, drawn strokes, face shape warp, Luz, brush / lip pencil /
  eraser, several faces. Exact vs web (look 50 mean 0.09; Retrato max 1). Efectos IA tiles one per frame + cached
  (`leo.aiFxTiles.v1`). Looks apply 1.42 → 0.81 s.
- Open:
  1. **Measured on the S22 (22 Dec, 10:16, his photo project 927×1644 on screen)** — open / apply:
     Mejorar 0.6 s / **2.74 s, 1.6 s of main thread blocked (worst freeze 624 ms)**; Ampliar IA 1.5 s / **28.4 s** (1:1);
     Quitar fondo 2.0 s (MODNet runs early on open) / Recorte 1.1 s, **Preciso ~5 s every time**; Texto 1.7 s (**750 ms
     of long tasks**, 52 canvas tiles) / templates 0.1–0.23 s (fine). Next: smooth Ampliar IA, then Preciso, Mejorar's
     jank, Texto open (web+GPU or native+GPU, whichever measures faster; no bridge round trips per frame).
     Harness: `topen.mjs <ids>` (open), `tapply.mjs '<button re>'` (apply), `q.mjs '<js>'`; wrap every call in
     `perl -e 'alarm N; exec @ARGV'` (macOS has no `timeout`). **Cause of the old 300 s hang: Leo in the background
     (WebView paused, evaluate never answers)** — check `dumpsys window | grep mCurrentFocus`, `am start` brings it back.
     - **Ampliar IA DONE (22 Dec)**: the 28.4 s was a bad first run; real numbers (2252×4000 photo, «Libre», 12 windows
       of 512): cold 15.8 s, warm 12.75 s = per window 670 ms GPU + ~200 ms bridge (base64 1.4 MB in, 4 MB out) + ~150 ms
       page. Now **one native call** (`NativeAiPlugin.expandFill` ← `nativeAi.ts expandFillNative` ← `aiExpand.ts
       fillOutside`) on the LaMa GPU session the eraser worker already has open (`gpuSids`, no second copy of the model):
       **warm 9.7–10.5 s, cold ~13.5 s**, now model-bound (8.5 s of it). Same picture as the web path (mean 0.23/255,
       0 % > 8; native run-to-run identical). `orion.expandNative='0'` = the old per-window path.
       **Bug found and fixed on the way (all platforms)**: the web fill came out BLACK away from the photo (the empty
       border pixels have alpha 0, so the canvas dropped the fill's colour); `fillOutside` now makes them opaque first.
       Harness: `expprof.mjs` (timeline of native calls), `expcmp.mjs` (native vs web on screen). Build with the
       unrelated uncommitted WIP stashed (see below).
     - **Preciso: model kept open (22 Dec)**: every mode switch («Ninguno», Recorte → Preciso) aborted the finished job's
       controller and its leftover listener killed the cutout worker → ISNet reopened each time (3.6 s warm, 9–11 s
       cold). `cutout.ts autoMask` now only stops a job still pending. S22: Preciso again **5.4 → 1.75–1.97 s**. Left:
       its run = 0.52 s GPU + ~0.9 s bridge (16.8 MB of normalised floats, not u8) + 260–450 ms long tasks on the page.
     - **Bridge: normalised pictures as bytes (22 Dec)**: `RunOpts.norm` (ortSession.ts) sends a (b/255 − mean)/std
       planar feed as its bytes + mean/std (`q: 'u8n'`, `feedBuffer` in NativeAiPlugin rebuilds the floats). ISNet
       16.8 → 4.2 MB; Preciso **1.8 → 1.1 s**, long tasks 260–450 → 55–70 ms. Any worker can pass `norm` the same way.
     - **Mejorar on the GPU (22 Dec)**: `quickEnhanceClip` read the whole 9 MP back (getImageData 520 ms + loop 270 ms
       + `hasAlpha` 307 ms on a JPEG). Now clarity + levels in one WebGL2 pass (`clarityGpu`), levels from a ¼ copy,
       no alpha scan for JPEGs. S22: **2.74 s (1.6 s blocked) → 1.2 s (0.3–0.65 s of long tasks)**, same picture
       (PSNR 64.7 dB vs the CPU path, `orion.enhanceGpu='0'`). Harness `upprof.mjs`, `upcmp.mjs`.
     - **Texto open (22 Dec, re-measured)**: the 1.7 s / 750 ms of the baseline doesn't come back (cold after a restart
       0.25 s, one 165 ms task; warm 0.33 s, 131 ms): it was the first-ever thumbnails, now cached. Nothing changed.
     - **Filtros cold-open freeze (22 Dec, investigated, NOT changed)**: now one long task of **99–127 ms** cold (was
       ~0.28 s). Every WebGL2 and 2D call timed (`glcold.mjs` wraps them all): none > 3 ms, so it is NOT the GPU,
       uploads or shader compile. What's left is page JS: `lookThumb` (lookPreview.ts:106, ~80 ms, of it `toDataURL`
       ~43 ms for the tiles) + `makeLut` ~17 ms + the viewer redraw. Next idea if he still feels it: tiles as
       canvases / `toBlob` off the first frame instead of `toDataURL`. `openprof.mjs <tool>` = profiled open.
     - **Pass over the other photo tools, open (22 Dec, his «chica» project, `tooltour.mjs`)**: Recortar, Girar,
       Perspectiva, Tamaño, Ajustar, Cambiar color, Efectos, Máscara, Fondo, Stickers, Pincel: no long task > 110 ms.
       Fixed: **Texturas** made its ~30 tiles in one go (326 + 424 ms) → one per frame, 0 long tasks; **Niveles /
       Curvas / Pincel de ajustes** drew the full photo to get a small copy (decode on the main thread; and
       createImageBitmap of an <img> is ALSO main-thread on this WebView) → `photoEdit.ts smallPicture` decodes the
       file shrunk off the thread: 177 → 70, 150 → 66, 217 → 94 ms. Remodelar / Borrar / Marco settle in 1.4–2.2 s but
       without blocking (animations / model loading).
     - **Sliders dragged with real adb swipes (22 Dec, `slides.mjs`)**: Ajustar 86–91 redraws/s, Niveles 100–115,
       Cambiar color 45, Texturas 47, Efectos 46; no long task while dragging, first change ≤ 137 ms. Fluid, no change.
       Not measured: Curvas (no slider, its curve is dragged), Remodelar / Borrar / Pincel strokes (he checks by eye).
     - Next: he checks by eye the drawn strokes on the native picture (item 3). Photo pass otherwise done; then block 7.
     - **Maquillaje, his report (22 Dec, 11:40)**: (a) a tap (look, Corrector, Pestañas, Labios…) shows a half-size web
       frame, then the sharp one ~0.5–1.4 s later. **Tried and REVERTED (12:00)**: sending taps to the native picture
       (`toNative(small)` in `drawNext`). On his phone it was worse: the answer waited for the sharp frame (slower
       than the quick blurry one), and the native picture showed misplaced OVER the panels (a second photo) on opening
       and after tapping looks; a 900 ms «view settled» guard didn't fix it. Taps are back to quick copy → sharp
       (`overlay.mjs` checks that the native picture isn't over the panels: 0/15 skin pixels after 4 looks).
       Lesson: the native view is only safe while a finger drags (its place is known then); the blur → sharp step needs
       another way (e.g. the sharp frame sooner on the web, or the native view placed by the same layout pass as the canvas).
       (b) The «IA» cover on opening: faces now kept on the device (`leo.faces.v1`, last 30 photos; `storedFaces` /
       `keepFaces`), no detection after reopening; the cover still waits for the first 8 look tiles: 2.07 → 1.70 s
       cold. (c) Look taps: 57 ms once the tiles are done (the ~1.2 s of long tasks right after opening are the tiles
       still being made). (d) **Open**: entering Corrector (the tabs with guides) runs `primePadMemo` (RetouchDialog
       ~1020): `drawFaceArtSteps` slices of up to ~330 ms (getImageData + boxBlur on the CPU in faceArt.ts) = ~1.1 s
       of stutter. Fix = finer yields inside faceArt's generator or its masks on the GPU.
       Harness: `mkmeas.mjs` (OPEN=1 cover time; taps → page repaints), `mkprof.mjs` (TAB, IDX), `overlay.mjs`.
     - **ONE picture, native, for Retrato / Maquillaje on Android (his decision, 22 Dec 12:15: «el trabajo doble es
       tonto»)**: the web computing the same frame on the CPU next to the native GPU one is gone on Android.
       (1) `RetouchView` is now BEHIND the WebView (no `setZOrderOnTop`, added at index 0, WebView background
       transparent, cleared to the stage colour the page sends in `place.bg`); the page opens a hole while a native frame
       shows: `html.native-hole` (styles.css) makes body / .m-app / the retouch modal / its .zoom-stage transparent,
       hides the editor under the dialog and the page's own picture. Panels, guides, buttons stay on top by
       construction (the misplaced-over-the-panels bug can't happen). `hideNativeRetouch` removes the hole (the page
       draws: compare, no face, Luz cases native can't do, the studio). (2) The page follows the photo's place every
       screen frame while the hole is open (`follow` in nativeRetouch.ts, one `place` per change; Java redraws on place).
       (3) `drawNext` sends every frame to native (opening, taps, drags); the web paints only when `toNative` says no.
       (4) Faster bridge: table base64 (`b64`, was String.fromCharCode + btoa, ~0.75 s a look), only changed pass
       textures sent (`"="` = keep, `sentTex`), the region maps t2 / t3 as bytes (`q2`/`q3 = "u8"`, RGBA8 in Java).
       S22, look tap → native frame: 1.7–2.9 s (first try) → **0.33–0.49 s** (first look after opening ~1.5 s);
       native vs web exact frame mean 0–0.01, off8 ≤ 0.03 %. Checked by screenshots (`nathole.mjs`: hole on, photo seen
       in the centre, tab area not covered). **He must try it by eye** (taps, drags, zoom / pan, Corrector studio).
       Next for speed: the first look (1.5 s: what is sent the first time), then the page's own work per look
       (makeupInputs on the CPU ~150 ms) — ideally those maps made on the GPU natively.
     - **Lower still (22 Dec, 12:44, «sigue bajando»)**: (a) big buffers deflated before base64 (`pack`: the browser's
       CompressionStream; Java `buf` inflates `"z:…"`): a look's pass 5–11 MB → 0.2–1.2 MB. (b) Every look's liner /
       lashes / brows / face art made and sent AHEAD while nobody touches (`prewarmLooks` in RetouchDialog →
       `nativeRetouchLayers` → `sendLayers`, once per photo / faces; eye cache 20 → 80 entries, keys are style + place):
       a tap no longer sends eye layers (they were 100–150 ms each of page CPU + bridge). (c) The clip frame found once
       per view (`placeArgs`; getComputedStyle up the tree each screen frame was ~40 ms a tap). S22, look tap → native
       frame: **0.26–0.38 s** (was 0.33–0.49 / 0.65–0.73 with new eyes); first look after opening ~0.87 s (t1 / t4 are
       light floats, they don't compress). Native vs web mean 0, off8 ≤ 0.01. What's left per tap: ~150–270 ms of
       page work before the pass (React re-render of the dialog + makeupInputs on the CPU) + 25–60 ms bridge.
       The real next step: the makeup maps (makeupInputs) computed natively on the GPU from the look's parameters, so a
       tap sends only numbers. Harness: `lookbd.mjs` (per-tap timeline of native calls).
     - **Maps by id, put together on the GPU (22 Dec, 12:52, «hazlo»)**: a pass's 14 maps (lr lg lb skin · 8 product
       masks · lashes / mascara) each go to native ONCE as a one-channel texture (`RetouchView.map`, R8 for 0…1 masks,
       R32F for the light; `nativeRetouch.ts sendMaps` / `mapId`: the mask's memo key from `buildFace` + region =
       `mapKey`, so a rebuilt mask reuses its texture); a pass sends `ids` and native packs the shader's 4 textures with
       a small GPU pass (`PACK`, `packMaps`, needs GL_EXT_color_buffer_float, else "nofloat" → `mapsOff`, old way).
       The look prewarm also sends each look's maps (`nativeRetouchMaps(makeupInputs(q).inps)`). Result on the S22,
       after the prewarm (~40 s idle the first time per photo): a look tap sends **no map**: pass 3–10 ms, the draw
       asked **55–73 ms** after the tap (was 0.26–0.38 s). Native vs web exact: mean 0–0.07, off8 ≤ 0.24 %.
       Not yet faster: a look tapped before the prewarm reached it (its masks go then, ~0.6 MB), the page's own
       makeupInputs per tap (masks from the memo; the lips mask isn't cached: rebuilt + sent each tap, small).
       The maps themselves are still drawn by the page (buildFace, CPU) — but ahead of time, not on the tap.
     - **Maquillaje's «IA» cover on first open (22 Dec, 13:12, his report: half-blurred background, the photo «floating»
       before the panel)**: filmed with `adb screenrecord` + frame metrics (`openmk.mjs` timeline, `/tmp/mk*.mp4`).
       (1) The cover waited for the first 8 look TILES, not only the face: opened right after the photo (before the
       background prefetch finished) it stayed **6.7 s**. Now it shows only while the face is being found
       (`!faces`; the tiles fill in by themselves): **~0.1–0.5 s**. (2) It was half see-through: phones switch every
       backdrop blur off (`* { backdrop-filter: none !important }`, for pinch / paint), AND the CSS build keeps only
       `-webkit-backdrop-filter`, which Chromium / the Android WebView ignores (so no backdrop blur in the built app
       works at all — desktop Electron too, probably: check before relying on one). The cover's blur is now inline in
       `AiLoader.tsx` (`blur(28px)`) + a darker background on phones: frame sharpness behind it 363–420 → 214–225.
       (3) Found on the way: the faces kept on the device (`storedFaces` / `keepFaces`) and the `nativeRetouchMaps`
       import were LOST from the commits: edits made with `sed` in the terminal were overwritten by the IDE's open
       buffer (IntelliJ) before `git add`. **Never edit open source files with sed/python; use the edit tools.**
       Fixed again. Still to do (his question): the app has several loaders (this «IA» cover; a blue bar with a
       blur that clears…): list them and unify.
     - **Opening cover = the «getting sharp» one (22 Dec, 13:27, his choice: tiles must not trickle in; if a wait is
       needed, the blur-that-clears with %, not the paralysing «IA» one)**: `lib/progressCover.ts` (same look as
       prepOverlay.ts «Preparando tus clips», reusable: `set(p, label)`, `done()`, `quiet` ms) in RetouchDialog until the
       face AND the 5 tiles on screen are made («Buscando la cara» → «Preparando los looks», max 8 s; nothing if < 250 ms).
       The «IA» cover only for the model's first download. The native picture's hole waits for the cover (it can't be
       blurred with the app). The background prefetch and the dialog made the SAME tiles twice when she entered early:
       `tileJobs` shares one job per tile. S22, entering 2.5 s after opening the photo (faces not stored): cover gone at
       **4.75 s** (was 6.7 s); entering again: no cover, all 57 tiles there. Answers to him: face finding is native GPU
       (MediaPipe) already; the look TILES are made on the CPU (`renderRetouch` on a 160 px crop: colour pass with the
       look's blush + makeup, ~150 ms each, ~430 ms when the first native frame and the prefetch run too). Next to make
       the cover unnecessary: tiles on the native GPU (one call: each look's pass ids / uniforms / layers, already sent by
       the prewarm, rendered at tile size off-screen, JPEGs back).
     - **Look tiles on the native GPU — DONE, committed `493e9fb` (22 Dec, 15:30)**. Why `Native.tiles` never ran:
       `nativeRetouchReady()` asked for `sentMapsBy[0]`, but a photo opened without makeup sends no makeup pass, so it
       was never true (the 3 s wait always timed out). Fix: tiles send their own hash/lash (`'='` only when native
       already holds the same), ready = `opened && sentBase && sentMasks`. Measured (S22): native GPU ~0.1 s per batch
       of 8, but on opening the first native frame needs ~3 s and the first batch's maps ~2.2 s → cover **6.8 s**, so
       **the wait was removed**: native tiles only when the picture already holds the photo (e.g. after an edit);
       opening uses CPU tiles again, cover **4.9–5.2 s**. Native vs CPU tiles: same colour (channel means ±0.2), mean
       diff 3.2/255, PSNR 32 dB (just over the 3/255 / 40 dB rule; looks like crop resampling — not fixed yet).
       Diagnostics: `__orionNativeRetouch.tiles` (why each batch ran / stopped, prep and send+gpu ms). Possible next
       win: send base + masks + the first 5 looks' maps ahead while the faces are found, so native tiles could beat
       the CPU on opening. Harness: `tilesrun.sh` (clears `leo.faces.v1`, restarts Leo, runs `tiles.mjs`: cover
       from/gone (`.prep-cover`, not `.ai-loader`), tile count, data-URL tiles; `SHOT=tag` saves the first 5 tiles to
       `/tmp/tile<tag>-<k>.jpg`). A run with cover < 1.5 s is a bad run (faces not cleared), ignore it. After
       `build3.sh` Leo is not running: `am start` it before `tilesrun.sh`. Build: stash the 4 foreign WIP files,
       `build3.sh` with `SER=R5CWC1BDH1B`, `stash pop`, `git checkout public/licenses.json`.
     - **Covers + first native frame (22 Dec, 16:47, commits `b891e80`, `9bfeb14`)**. Names (to avoid confusion):
       «portada que se aclara» = `progressCover` / `prepOverlay` (CSS `.prep-cover`, blur that clears with %);
       «portada IA» = `AiLoader`. Bug he saw: two covers stacked — «Preparando tus clips» (project open) was still up
       when Maquillaje's opened its own. Now `progressCover` cancels a previous one, waits while any `.prep-cover` is
       up, and RetouchDialog opens at most one per dialog (`coverOver`). First native frame, measured by phase
       (`__orionNativeRetouch.tiles`: open / pixels / pack / base / masks): deflating the 766×1280 photo cost
       1.6–1.8 s (CompressionStream while the CPU tiles run); now photo and skin masks go as binary messages
       (`sendBytes` in nativePhotoSave.ts → `PhotoSave.takeBytes`, `id` / `aId` / `bId` in RetouchView base / masks):
       base + masks ~2.3 → ~1 s, open 0.3–0.5 s. Cover 4.3–4.9 s. Next: native tiles on opening could now pay off
       (send maps of the first 5 looks in binary too: they are the other ~2.2 s), `tilesrun.sh` prints `covers`.
     - **Native tiles on opening, 8 per batch (22 Dec, 17:10, his «pon 8 looks»)**: every buffer native retouch sends
       (photo, masks, maps, brows / art / eyes layers, hash / lash) goes as a binary message when the WebView can
       (`pack` → `"#<id>"`, `RetouchView.buf` → `PhotoSave.takeBytes`); else deflate + base64 as before. RetouchDialog
       starts the native tiles as soon as `nativeRetouchReady()` (~2.4–3.5 s after the tap), in parallel; the CPU only
       makes the first 8 (racing it) and, after native, whatever is missing. `orion.nativeTiles='0'` = CPU only (set it
       AFTER Leo starts: tiles.mjs `NT=0|1`). S22, 3 alternating runs each: all tiles **19.3–20.3 → 13.5–14.3 s**, long
       tasks **14.3–15.0 → 10.2–10.6 s** (~90 → ~35 tasks); cover about the same (4.8–8.5 s, noisy: «Preparando tus
       clips» is still up when the script taps 2.5 s after opening the project). First native batch: maps 0.2–0.9 s
       (16–21 new), layers 0.5–1 s, then ~0.1 s GPU. Still heavy: the CPU's own ~1 s long tasks (max 1.0–1.5 s) and
       the page's prep per look (`retouchNative` + `makeupInputs` + layers, up to ~0.7 s a batch).
     - **He found that worse by hand (22 Dec, 17:15). His rule now: Maquillaje's cover ≤ 3 s; when it ends the face and
       the first 5 tiles are there; the rest load without her noticing.** Done (`RetouchDialog`): `prefetchFaces` (photo
       open) makes only the first 5 tiles; the dialog makes the first 5 (cache hits), then the rest in batches of 4
       (native GPU only if its picture is ALREADY ready, else CPU) only while nobody touches (`lastInput` now also
       counts touchstart / touchmove — NOT `scroll`, which fires by itself and stalled the prefetch; `quiet()` in the
       tiles effect). Cover cap 8 → 3 s. S22 (`tiles.mjs WAIT=<ms>` = delay between opening the project and tapping):
       WAIT 6000 / 10000 → **first 5 tiles 0.75–0.86 s after the tap, no cover at all**; all 57 at 11.6–14.6 s in
       the background. WAIT 2500 → «Preparando tus clips» (project open) is still up until ~4.4–6 s, the tiles come
       at ~6 s under it. Left: background long tasks up to ~1 s each (a tap then may wait up to 1 s) — next thing to cut.
       Script fixed: `fiveAt` is now measured from the tap (it used to start after the cover wait = a fake 8.2 s).
     - **GPU look tiles: step 1 kept, step 2 dropped (22 Dec, 23:30)**. Step 1 (`1b9138c`, no canvas read-backs)
       measured again on the S22 (WAIT=300, faces cleared): dialog at +0.36 s, 5 tiles at **+1.35 s** — goal met.
       Step 2 (whole tile on the GPU, `makeupTileGL.ts`, ~480 lines) was right (max 1/255 vs CPU) and 30–99 ms a tile
       vs 75–95 on the CPU, but the opening got worse: dialog at +1.6–1.9 s, tiles at +2.7–2.9 s, cover ~2.5 s (likely
       its cold shader compile at photo open). His decision: drop it. Kept only in `git stash` («copilot step2 GPU
       tiles»), not in main. Don't redo it unless the compile is moved off the opening and measured first.
     - **RESUME HERE (22 Dec, night)**: `lib/gpuBlur.ts` — the face-mask / makeup-map box blurs (`blurRaster`,
       `boxBlur`) run on WebGL2 (R32F ping-pong, sync `readPixels`, CPU fallback, `orion.gpuBlur = '0'` turns it off,
       shader warmed in `prefetchFaces`, debug `window.__orionGpuBlur`). S22: identical to the CPU (max diff 1/255 on a
       rounding tie), but only ~1.5× faster per blur (16–52 ms vs 26–78 ms: the float read-back costs about what is
       saved). The solid cover now fades at once on `done()` (CSS opacity on the compositor: it ended 1.7 s late while
       the page made tiles). Measured: cover on screen 1.2–1.6 s; entering 0.3 s after opening → 5 tiles at +3.3 s
       (was +4.8 s), at 1.5 s → under the cover. Next big gain needs the whole tile (masks + makeup) on the GPU with no
       read-back, or the native picture's first frame (+3.0 s, «hole») out of the way.
     - **RESUME HERE (22 Dec, late)**: cover capped by `COVER_MAX` = 1300 ms (+ run to 100 % / fade ≈ 2 s on screen,
       measured 1.9–2.0 s) and the face prefetch (RetouchLazy) starts 300 ms after a photo opens (was 1500).
       Native FaceLandmarker stays off: measured 19 Dec slower cold (4.1 s vs web 2.3 s). S22: entering 1.5 s after
       opening → 5 tiles under the cover at +0.6 s; entering at 0.3 s → the cover goes at +2.4 s with tiles still
       missing, they come at +4.8 s (the cold first tile, `buildFace` masks / `blurRaster` / `boxBlur`, ~1.6 s on the
       main thread). Next: that cold work to a worker (OffscreenCanvas) or makeupGL, then the hole / native first
       frame (+3.2 s) that delays the tiles' paint.
     - **RESUME HERE (22 Dec, evening)**: measured on the S22 (mkfilm, WAIT=300, faces cleared). His report: the
       see-through cover let the photo be seen re-fitting under it, and Maquillaje showed before the cover. Done:
       `progressCover(…, { solid: true })` (opaque `--bg`, no blur on #root, fades out whole) put up in a
       `useLayoutEffect` with no quiet → it is the first thing seen; warm-up (`renderRetouch` WARM_ALL) and the
       «Maquillar a mano» pad cut moved to `idleAfter()` (1.5 s / 1.2 s + requestIdleCallback). Film: cover from
       +0.47 s, 5 tiles there before it fades, panel complete at +5.4 s. **Still > 3 s**: face detection (MediaPipe
       WASM, ~1.3 s CPU, faces at +2.0–2.7 s after the dialog) + first cold tile (~1.6–2 s, `buildFace` masks /
       `blurRaster` / `boxBlur`). Next: (1) detect with native vision (or start the face prefetch earlier / keep the
       detector warm), (2) move the first tile's masks to a worker or the GPU, (3) the 17:36 entry's (d) is settled
       by the opaque cover.
     - **RESUME HERE (22 Dec, 17:36) — his hand test still bad**: open the project and go straight into Maquillaje →
       (1) dark/black moment before the cover, (2) cover lasts > 3 s, (3) it ends before the first 5 tiles are there.
       Reproduced with `mkfilm.mjs` (screenrecord to /tmp/mkfilm.mp4 + page timeline + `__orionNativeRetouch.tiles`;
       run: clear `leo.faces.v1`, force-stop + start Leo, `WAIT=300 SER=R5CWC1BDH1B node mkfilm.mjs`). Cause 1 found:
       «Preparando tus clips» (prepOverlay) was still up, stuck at «Listo 80–100 %» for ~5 s (its finish animation
       needs frames the busy page doesn't paint), and Maquillaje's cover waited for it, then the 3 s were over → none.
       **Uncommitted fix in the tree** (progressCover.ts): a new cover takes over at once (`cancelPrepare()`, old
       `.prep-cover` removed, starts at its `--prep` value, no quiet) — measured: «Buscando la cara» from 0.9 s. Also
       timing logs in RetouchDialog (`dialog @`, `faces @`, `first 5 @… in …`). Measured with it (tap at 11.5 s abs):
       faces at +0.9 s (from the prefetch), but **the first 5 CPU tiles took 4.7 s** (main thread busy: native first
       frame — base 1.9 s — prefetch warm, etc.), cover gone at 5.7 s (the 3 s cap's `done()` itself waits for frames),
       tiles at 7.4 s. Next: (a) don't start the native picture / prewarm / prefetch WARM_ALL until the first 5 tiles
       are made (they compete); (b) make the cover's end not depend on rAF (cap = hard remove at 3 s); (c) if 5 tiles
       still can't be ready in 3 s, make them first on the GPU-free path in a worker or lower their size; (d) check
       by video what the «black» is (likely the native hole / stage colour before the photo is drawn). Commit each step.
       **Progress (17:44)**: (b) done — `progressCover.done()` cuts its run to 100 % after 0.4 s. (a) done —
       `openingRef` / `endOpening()` in RetouchDialog: `drawNext` doesn't use the native picture until the first 5
       tiles (or 3 s); module flag `dialogOpening` makes the prefetch's WARM_ALL wait too. Not enough: per-tile log
       (`tile <id> made|shared|cache wait … make …` in `__orionNativeRetouch.tiles`) shows **the FIRST tile takes
       ~3 s** (cold: the face's masks / maps built for the first time, on the main thread), the other four
       0.02–0.5 s. That 3 s block is what freezes the cover (it can't paint) and makes it end late (~4.6–5.6 s). Also
       `warmBrows` still calls `toNative(small, true)` during the opening (job start warm1 at +2 s) — gate it too.
       Next: profile that first tile (CDP Profiler via h.mjs `send`) and split / move its cold work (to the prefetch
       right after the faces, in slices with yields, or to the GPU).
       **Profile (17:45, `mkprofopen.mjs` + `symprof.mjs` with the hidden maps of build3.sh)** of entering right after
       opening the project, 6 s: CPU makeup `renderRetouchSteps` / `makeupFacePixelsSteps` 2.3–3.1 s (`boxBlur`
       ~1.1 s) — mostly the Maquillaje warm-up effect (`renderRetouch(half / small, WARM_ALL)` 300 ms after opening),
       face thumbnails `useMemo` `toDataURL` 0.77 s, «Maquillar a mano» pad cut 0.72 s, `warmMakeupGL` 0.61 s
       (prefetch), `toNative` from `warmBrows` 0.43 s, face mesh `blurRaster` 0.67 s (`buildFace` masks).
       **Done, NOT MEASURED (phone disconnected at 17:46)**: `opened` state (set by `endOpening`) gates the face
       thumbnails, the WARM_ALL warm-up effect, the pad cut and `warmBrows`' native call. Next: reconnect the S22,
       `build3.sh`, run `mkfilm.mjs` (WAIT=300) twice and compare `first 5 … in …` (was 4.5–5.6 s) and the cover end
       (was 4.6–5.6 s); then the black moment (video).
     - **Uncommitted WIP in the tree that is NOT ours** (he doesn't know what it is either, 22 Dec) (segmenter.ts, MediaInspector.tsx — it breaks `tsc`:
       `aiFxThumbReady` import removed but still used —, RetouchLazy.tsx, lookPreview.ts): left untouched; builds are made
       with `git stash push -- <those 4>` and `git stash pop` after. Ask him what it is.
  2. Filtros cold open: see item 1 (now ~0.1 s, page JS only).
  3. He still has to check by eye the drawn strokes (brush, eraser, liner, lips) on the native picture.
  4. Then a full pass over every photo tool, then block 7.
- Phone: cable `R5CWC1BDH1B` (wifi `192.168.1.129:<port>` when he enables it); debuggable build installed, never uninstall.
- Harness: `~/Library/Application Support/Claude/side-session-notes/fotos-fluidas/` (`build3.sh` with `SER=`, `openp.mjs`,
  `meas.mjs` PROF=1, `apply.mjs`, `cmp.mjs`, `cmpr.mjs`, `brush.mjs`). Shell: `set +H`; don't paste long scripts in the
  terminal, edit files with tools.

**His decisions (15 Dec 2026)**
- Architecture (a): **everything native on Android except the interface** (WebView = what you see). Desktop / web unchanged.
- **GPU for anything that must be fast, whenever the phone has a usable GPU.** Native CPU only when there is no usable
  GPU (no Vulkan / GLES 3, the crash guard turned it off) or the work is CPU by nature (sound, parsing, network, disk).
  Every time something doesn't run on the GPU (or falls to the web engine) it is **recorded with its reason in one
  place** (logcat + a list in Configuración › Rendimiento); no warnings to the user.
- Preview fallback: **whatever is fastest** = native at a lower quality, never the old web engine.
- When a native path matches the web one (measured), **the web path is removed from Android** (stays for desktop / web).
- "Same result" = **equal to the eye, checked with numbers** (frame diff ≤ 3/255 mean, PSNR > 40 dB; sound RMS ≤ 0.5 dB).
- Photo, Retrato and Maquillaje are in the plan from the start.
- Refactor (he asked for the best approach; this is the one in use unless he says otherwise): **refactor each piece
  right before moving it native, in its own commit** (refactor commit, then feature commit), following the
  "How to add anything to the native engine" rules in `native-engine.md`. No up-front diagnosis of the whole app (it
  would go stale as native replaces code). Cross-cutting pieces (the one fallback register, bridge helpers) are done
  when the first phase needs them.
- **Don't over-native (15 Dec, his words: "lo que quiero es velocidad usando la GPU").** The goal is speed: the video
  engine (decode, effects, compositing, encode, later preview) on the GPU; the WebView UI stays, like other editors.
  Phase 2 does **not** need 100 %: move a web fall-back native only when it is common or shows up in `orion.engineLog`
  of his real projects. Rare cases (blend on an overlay video, decoration under two overlay videos, stretch / flash on
  a compound, transition edge cases, transparent background) stay web, noted with their reason.
- **Testing, his words (15 Dec): don't over-test.** One native export on the emulator per change: check it is fast and
  that it looks like the preview (a few frames looked at / a quick box check). No PSNR studies vs the web exporter, no
  web reference exports unless something looks wrong; a pixel off vs the WebView doesn't matter. Unit tests only for
  tricky maths.
- **GPU work on his phone: by blocks (19 Dec, replaces the 15 Dec "before moving on" rule).** Build a whole block
  native, check it on the emulator (pictures only), then one short smoke test on the S22 (adb wireless,
  `192.168.1.129:<port>` he gives; signed build, never uninstall: his projects live in the app) and go on; the long
  checks wait for the end (status.md list). The emulator's GPU is translated and its decoders are software: its frame
  rates mean nothing.
- **Block order (19 Dec, his yes)**: 1 MediaPipe native (Retrato, Maquillaje, Iluminación analysis, Reencuadre /
  Seguir cámara, MagicTouch, scrubbing matte) → 2 animals / objects (EfficientTAM, see below) → 3 OpenCV native (stabiliser analysis,
  Seguimiento, Seguir cámara «Recuadro») → 4 Borrar en vídeo as one native job → 5 Traducir vídeo, LaMa on the GPU, rest
  of AI → 6 photos (makeup save memory, Retrato / Luz sliders) → 7 rare export cases still web.
  **Where it stands (19 Dec, late night): blocks 1 to 4 done, `lama_fft` uploaded to `ai-gpu-1`; «real background» for Borrar en
  vídeo (moving camera: `realbg.cpp` + `RealBackground.java`, plan `real` in objectRemoval.ts) WORKS on the S22 (19 Dec, 19:40, see
  «Where it stands»); faster (33 → 20 s) and HDR clips handled (19 Dec, 20:30). All its picture work on the GPU since (10 → 6 s native). Open: the job crawls while Leo is in the
  background (see «Where it stands»). Block 5 closed (20 Dec). Block 6 (photos) done 20 Dec (below).**
- **HAND-OVER 21 Dec — native picture for Retrato / Maquillaje sliders (his choice after a test: native GL view 118 fps vs
  WebGL + page canvas 62 for the same makeup pass, `performance.md`).** Plan: (1) a native GL view over the photo draws the
  skin-pass picture + the pixel makeup with makeupGL's own shader while a finger drags; (1b) the skin / colour pass natively
  (the look strength moves it too: today the base is frozen for the drag, the skin follows on release); (2) brows / face art /
  lashes / liner as native shaders; (3) shape changes (warp) and Luz; then the full-size save on the same shaders.
  **Step 1 DONE, behind `localStorage['orion.nativeRetouch'] = '1'` (off by default: brows / art / lashes are missing mid-drag
  until step 2).** Files: `lib/nativeRetouch.ts` (queue: one frame in flight, newest wins; sends the base picture / the look's
  maps only when they change, then only uniforms), `RetouchView.java` (GLSurfaceView on top of the WebView, clipped to the
  photo's frame, hidden = moved off screen; photo-size FBO: base, then the makeup shader over the face region with
  uOff = −region corner, then shown flipped and premultiplied), `makeup.ts makeupInputs` (the pass's inputs without running
  it, `collectPass`), `faceRetouch.ts retouchBase` (the picture before the makeup + a key; null with a shape change),
  `makeupGL.ts passTextures / passUniforms`. Hooked in `RetouchDialog.tsx draw` (lagMs > 0, no Luz, one face); `paint` hides it.
  Measured (S22, look 50, `nret.mjs` in the harness): 72 frames asked, 72 drawn natively, **33.6/s, 2.7 ms native draw**;
  the limit is now the page computing the inputs per frame (retouchBase + makeupInputs), not native. Not yet looked at by eye
  on the phone (screenshot `nret-1.png` in the harness). Test-only: `MakeupBench.java` / `lib/makeupBench.ts`.
  **Step 1b DONE (21 Dec): the skin / colour pass runs natively too** — `RetouchView.java` compiles faceRetouch's BILATERAL /
  FINAL shaders as they are (`RETOUCH_SHADERS`), the photo goes once premultiplied with mipmaps, the masks once
  (`retouchNative` gives masks + uniforms; null with a shape change); makeupGL's shader is patched (`makeupFrom`) to read its
  pixels from the colour result (upright, premultiplied) instead of a region upload. `draw` no longer waits for the screen:
  native always draws the newest values (waiting for one bridge round trip a frame capped it at ~34/s). S22, look 50: 68 of
  71 slider values drawn natively, 1.3 ms each; the page's own work is ~21 ms for the whole swipe. The cap is now the
  slider's own steps (~70 values in a 1.5 s swipe). NEXT = step 2 (brows / face art / lashes / liner natively).
  **Step 2a DONE (21 Dec): brows natively.** `faceArt.ts pickBrows` (the shape-step choice, shared with quickBrows) →
  `browLayers` gives each prepared cover + strength + colour; `denseBrow` turns a cover into box textures (fill, hairs, shade,
  around | lit), sent once by id (`brow`); `RetouchView` mixes them with browPixel's maths (`browShader`, built from makeupGL's
  own lum / ss / setLum / pigment), reading a copy of the picture (`fbo2`). `makeupInputs` now also gives each face's light
  and runs for looks without pixel products. S22, look 50: 69 / 73 values drawn, 1.2 ms; 5 shape steps sent in the swipe.
  NOT native yet: shaped styles' hair moves (`moveBrow`), face art (`mixStage`), lashes / liner (`drawEyeVectors`), lip art.
  NEXT = 2b face art (ArtStage layers + productPixel), 2c lashes / liner.
  **Step 2b DONE (21 Dec): face art + hand-painted strokes natively.** `faceArt.ts artLayers` (quickArt's stages, dense: aux1
  shade/vol/around/lit, aux2 spec/low, one RGBA8 per layer + channel id `CH_ID`), sent once by id (`art`); `RetouchView`
  `artShader` = productPixel per channel (base uses makeup.ts's own `foundation` with the ±12 % rule, not makeupGL's), one pass
  per layer reading a snapshot (`snapshot()`), mixStage's strength curve. `makeupInputs` also gives each face's skin mean.
  S22 (wifi adb 192.168.1.129:44839), look 50: 67 / 69 values drawn, 1.2 ms; 7 covers / stages sent in the swipe.
  NEXT = 2c lashes / liner (`drawEyeVectors`: quickLashes' log layer can go as a texture; the liner is vector strokes), lip art;
  then shaped brows' hair moves, then step 3 (shape changes, Luz). Not looked at by eye yet.
  **Step 2c DONE (21 Dec): liner + lashes natively.** `makeup.ts eyeLayers` (both eyes): liner = each shape's blurred coverage
  (clipped off the eye, up to 4 shapes, one per channel, strengths `ks`), laid over in the liner colour at liner·k; lashes =
  `lashLog` (quickLashes' blurred full-strength layer as logs; `drawLashHairs` shared with drawEyeVectors), the picture ×
  exp(log·strength). Sent once by key (`eye`), `RetouchView` EYE shader. S22 look 50: 68 / 70 drawn, 1.4 ms.
  Left before switching it on: «Dibujar delineado» / «Dibujar labios» strokes, shaped brows' hair moves (`moveBrow`), the
  eraser of «Maquillar a mano», several faces, step 3 (shape, Luz); and a by-eye comparison with the web frame.
  **His goal (21 Dec): what the finger sees while dragging IS the final frame** (no preview that changes on release). Done:
  native draws the full preview copy (`small`, not the half one; `draw(web, lag, nativeSrc)`); everything is sent ahead
  while nobody touches (`toNative(small, true)` after each prepareBrows step: photo, masks, maps, every brow shape step,
  art, eyes — no upload mid-drag); shaped brows' hair moves natively (`MOVE` shader = moveBrow). Exactness test
  `cmp.mjs` (harness) / `__orionRetouchCompare` (native `read` vs the web's exact render of the same values), S22 766×1280:
  look 50 mean 0.09 / 0.18 % off by > 8 (max 49), look 6 0.25 / 0.05 %, look 20 0.34 / 0.3 % (worst at the eyes: liner /
  lash blur). Drag: 72 / 73 values drawn, ~1.7 ms. Left: drawn liner / lip strokes, «Maquillar a mano» eraser, several
  faces, step 3 (shape, Luz), the eyes' small difference, then on by default.
  Drawn strokes (21 Dec): «Dibujar delineado» and «Dibujar labios» liner-engine strokes are native — `eyeArtLayer` (split
  out of drawEyeArt, which only lays it on at globalAlpha = strength) is made once (`artLayerMemo`) and laid over in EYE
  kind 2 (exact: mix by strength × alpha). NOT tested on the phone with strokes (no look has them). Still web (the frame
  drawn by the page, so a snap on release): «Maquillar a mano» brush / eraser and the lip pencil / fill strokes
  (`webOnlyPaint`; paintLayer + pigment needs the blurred lightness of the frame, the eraser the pre-makeup picture =
  native colTex), several faces, shape changes, Luz.
  **Shape changes + Luz native (21 Dec).** Shape: `retouchNative` gives the exact frame's own warp grid (fieldFor, full
  precision), sent as the box of moving nodes only (`field`, texSubImage), `WARP` shader = liquify warpPixels, last before
  Luz. Luz: `portraitLight.lightInputs` runs applyLight with `captureLight` (lightGL hands over its inputs), the native view
  compiles portraitLightGL's FS with its row flip removed; maps sent when they change (`lightMap`), applied last. Test
  `cmpr.mjs` (Retrato items; `SEC=Luz` for the Luz tab): Papada 55 / 61 frames, Luz de cara 62 / 62, Contraluz 60 / 62, all
  max difference 1 / 255 against the web's exact frame (+ Luz). Left: «Maquillar a mano» brush / eraser + lip pencil
  (`webOnlyPaint`), several faces, the eyes' small difference, then on by default.
  **Brush / lip pencil / eraser native (21 Dec, NOT tested with strokes on the phone: the script can't draw them).**
  `makeup.ts paintLayers`: the brush layer and the lip pencil / fill layer (paintLayer, made once per strokes, each scaled by
  its own slider natively: an approximation where strokes overlap, the web bakes o × strength per stroke) and the eraser
  mask. `RetouchView.paintPass`: the frame's lightness in the box blurred like boxBlur (triangle of radius 2r, two passes,
  clamped to the box), pigment(col, lum/lr, C·light, a, 0.7); the eraser puts colTex (pre-makeup) back. `webOnlyPaint` no
  longer used. Left: several faces, the eyes' small difference, his by-eye test (strokes!), then on by default.
  **21 Dec, evening — ON BY DEFAULT on Android** (he tested it by eye and liked it; `orion.nativeRetouch = '0'` turns it off,
  any failure → the page for the session, noted in the engine log). Also done: several faces (native keeps a makeup texture
  set per face, `pass({idx})` / `draw({passes})`; overlapping faces' regions may differ slightly), lashes identical on release
  (drawEyeVectors now ALWAYS uses quickLashes' log layer, the save too: look 6 max 8, look 20 mean 0.34 → 0.02), toNative
  wrapped in try/catch (an exception = the page draws the frame, reason in `__orionNativeRetouch.err`). Not done, on purpose:
  Mejorar / Ampliar IA / Integrar opening at once (they are AI actions on the real pixels: doing them on the screen copy too
  would double their cost; they wait for the previous tool's file, then run once). The «faces found again» block after a
  tool: prefetchFaces now reuses the faces of an edit that moved nothing (`sameLayout`), as the dialog already did.
  Next for photos: his test of drawn strokes (brush, eraser, liner, lips) and several faces; then block 7.
- **Block 6, photos — MEASURED on the S22 (20 Dec); ALL FOUR PARTS + the rest of the photo editor DONE, waiting for his try by
  hand. NEXT = block 7.** His scope (20 Dec): all four — 1 leak, 2 MagicTouch + hair / person, 3 sliders, 4 save —
  **native on the GPU wherever possible**, the makeup save native directly (not the web in tiles), and no lower sharpness while dragging.
  28 MP Pexels photo (4111×6870), test project
  «PRUEBA fotos bloque 6» (may be deleted when the block ends), Leo just started, phone cool.
  - **Leak (found, not fixed)**: closing a tool terminates the AI worker but nobody sends `op: 'close'`, so the native model stays. Borrar
    with LaMa 3 times, closing it each time: GPU memory 0.46 → 1.55 GB, Leo 1.0 → 2.1 GB. With ~1.5 GB kept, every slider is ~2× slower.
  - Masks in the WebView: MagicTouch opening 2.1 s + first tap 4.3 s, then 0.4–0.5 s (28 MP input 0.6–0.8 s); hair / person first 6.3 s, then
    0.8 s. Smaller input (512) barely helps: 0.62 s, 0.38 s. What hurts is the first time. Native not measured.
  - Sliders, redraws/s: makeup products 34–43, Cejas 12, Retrato 12–14, Luz 13 (on top of the other retouches). Luz alone: page thread ~67 % idle.
  - Save: Retrato bake 4.7 s + replace 0.9 s, page peak 0.89 GB; Maquillaje (all products) bake 10.9 s + replace 1.7 s, peak 1.17 GB.
  - **Part 1 DONE (S22)**: `LeoWorker.terminate` (nativeAi.ts) closes the worker's native models, and each ncnn `Model` (leogpu.cpp) has its own
    GPU allocators (ncnn's shared pool never gives memory back). Borrar 3 times: 1.55 → 0.29 GB after closing. The other ncnn users
    (RVM, EfficientTAM, voice, Borrar en vídeo, slow motion) still use the shared pool: not measured.
  - **Part 2 DONE (S22)**: `photoMasks` (NativeVisionPlugin) ← `nativePhotoMasks` (nativeVision.ts) ← `selectAt` / `portraitMasks`; made ready
    when the tool opens (only if the model is already downloaded). First tap 6.4 → 0.33 s, then 0.2 s (28 MP 0.38, same as web); hair / person
    6.3 → 0.34 s, then 0.3 (web 0.48). Same cut-out (IoU 0.997). **On the processor**: MediaPipe's GPU engine can't run the selfie model and
    can't read MagicTouch's mask back (reasons in the Java comment). Not tried: a real tap in Borrar / Quitar fondo, the first download.
  - **Part 4 DONE (S22, 20 Dec)**: 28 MP, every product: 12.6 → ~4 s (layers 2.5–3.0, GPU 0.4–0.6, JPEG 0.25, import 0.25); Retrato 5.6 → ~3.3 s; page
    peak 1172 → 885 MB (Retrato 794). Same picture (45–50 dB against the old save, looked at). How: `retouchLayers` (faceRetouch.ts) reads a copy
    ≤ 8 MP straight from the file, runs the same passes and gives back only what CHANGED (signed RGB) + Luz as a second layer + the shape
    field → `nativePhotoSave.ts` → `PhotoSave.java` (decode by ImageDecoder, EXIF + sRGB) → `cpp/photosave.cpp` (one GLES pass at full size, in
    place) → JPEG. Pixels go over as binary web messages (`window.leoBytes`: 4-byte id + bytes), not base64: reuse it. PNG, Android < 9,
    photos over the GPU's texture size or a failure → the web save (`orion.nativePhoto = '0'` forces it).
    The looks stay written once (decided instead of porting them: the slow half was not the shader). Makeup maps: the masks are drawn ≤ 420 px across a
    face, so above 1.3 MP they are worked out every `mk` pixels and read smoothly by the shader (makeup.ts `MAP_PIXELS`, makeupGL.ts `map`); the
    mascara map keeps full detail, only round the eyes. Not tried: Luz + makeup together, several faces, hand painting + eraser, a
    sideways (EXIF) photo, a small face in a big photo. Test hook: `window.__orionPhoto` (r, n, m) with `orion.debug = 1`.
  - **Part 3 DONE (S22, 20 Dec): every slider ≥ 25 redraws/s but one.** Photo redraws/s with real swipes, before → after: Automático 10 → 40, Suavizar 8 → 43,
    Cara 11 → 75–86, Luz 11 → 40, Cejas 14 → 43, Labios 44 → 48; a whole look on + any product 8–15 → 26–45; intensity of a look 25 → 30–35;
    **intensity of look 50 (face art + shaped brows) 14–23: the slow one left** (a brow shape step ~30 ms, `browCover`). ~45 is the slider's own
    limit (one redraw per unit). Same sharpness while moving; a moving frame and the final one differ by ≥ 64 dB (brow styles 42–63 dB).
    **It stayed in the WebView on purpose**: the passes were on the GPU already; what cost was redrawing and reading back, not the maths.
    Why it was slow: «Automático» has a touch of brows, and ~100 blurred hairs were drawn again on every frame, for every slider. Now, only for moving
    frames (`lagMs > 0`; the frame after the finger lifts is the old exact one): `quickArt` / `browCover` / `mixStage` (faceArt.ts) prepare brows, face
    art and hand painting once and only mix their pixels; all passes share pixels in memory (`pixelBoard`, `stillPixels` in canvas.ts);
    the GPU passes are collected when ready (`ColourJob`, `MakeupJob`: pixel buffer + fence), never waited for; the shape field is kept and coarser.
    **Traps**: reading a canvas somebody has just drawn on costs 5–20 ms on the S22 even when it is a software one; `getError` and `readPixels` stop
    the page until the GPU is done; `perf.mjs` redraws/s are lower than a light counter's. Scripts: side-session-notes/bloque-6-b (`diag.mjs`, `diag2.mjs`).
    Not tried: several faces, hand painting + sliders, a phone without a GPU.
  - **A hot phone (45 °C) doubles these times**: check `dumpsys battery` before comparing runs.
  - **Rest of the photo editor (20 Dec, afternoon) — DONE, measured on the S22** (28 MP, fresh Leo, 27–32 °C; table in performance.md). How:
    - **Closing a tool** (Remodelar, Pincel, Quitar fondo, Borrar, every `replacePicture`): the wait was the WebView's PNG / JPEG encoder on one
      core. `encodeOnPhone` (nativePhotoSave.ts) reads the canvas in 512-row bands → `leoBytes` → `photoencode.cpp`: each band filtered and
      deflated on its own core, pieces joined (sync flush, `adler32_combine`); JPEG = the bands in one Bitmap. Same pixels as `toBlob`
      (28 MP PNG and JPEG compared: max difference 0). Any failure → the web encoder. Use `encodePicture` for any big canvas → file.
    - **Closing is instant in every photo tool (20 Dec, evening; `draftPicture.ts`)**: `replacePicture` / `pictureSoon` put the result in the project
      at once (one undo step) as media with url `pending:<id>`, drawn from a screen-size copy (`standInOf`, player.ts); its full-size file
      replaces it in the SAME media item when written (opened first: an empty file once hid behind the copy). **Whoever needs the real pixels must
      await**: `settled(media)`, `settledUrl(url)` (already in `sourceFrame`, `loadPicture`, the exports) or `picturesSettled()` (`saveNow`: a copy
      is never stored). Never read `media.file` / `media.url` of a photo without it. S22: tools close in 0.05–0.23 s; file there 2–6 s later.
    - **Tools open at once after another one, and the full-size photos queue behind (his idea, 20 Dec: nobody waits while editing; an export may)**:
      `openFrame` (objectRemoval.ts) gives the screen copy + the photo's REAL size while its file is pending (`draft`). A tool must then work in
      fractions / real-size units and repeat its work on `sourceFrame(clip, media, 0)` inside `make` (it awaits the tool before, so they run in order):
      Remodelar (its field), Quitar fondo (its mask), Retrato / Maquillaje (its settings; the pad swaps to the real pixels when they come),
      Recortar / Girar (the geometry), Borrar (`Done` steps: strokes as segments, «Eliminar» as mask + quality, `redoOn`). Still waiting for the file:
      Pincel de ajustes, Mejorar, Ampliar IA, Integrar, Ajuste automático. Faces are kept through edits that move nothing (`sameLayout`, `shapeChanged`).
    - **Stepping aside**: `freeHands()` (hands.ts) between short pieces of work waits (≤ 0.4 s each time) while the screen is touched; `inAHurry` (exports,
      leaving the project) turns it off. The autosave waits for the files without hurrying them: an edit isn't stored until then.
    - PNG photos retouched natively too (`PhotoSave.save({png})`, bands on all cores). Lashes on a see-through photo filled the background: fixed.
    - **Finger / remover / first stroke**: `RubbedPart` (faceArt.ts) redraws only the rubbed box from the face without paint, only when the face has
      nothing but hand painting (else: full render in slices); the face model's light every 4 px (`lightMap`).
    - After an edit the faces are looked for again only after 8 s without touching (`madeNow`); the look tiles of before the edit show meanwhile.
    - Fixed on the way: «Automático» alone was lost when closing Retrato (no undo step); exporting two 28 MP photos could fail in `decode()`.
    - **Maquillar a mano**: a lift re-rendered the whole face in one go for the first stroke, liner, lips, finger and remover. `handStrokes.ts` says
      which new strokes can go on top of the last render (liner / lips too: they are its last things, `drawNewHandArt`); the rest renders
      in slices and goes on to the end when another stroke comes (`padRun`). Fast vs full render: max 4 / 255. The 20 Dec morning
      changes had not slowed it (old build measured again: same numbers) nor changed its picture (mean difference ≤ 0.013 / 255).
    - **Sliders**: Android sends `pointercancel` as soon as a finger slides on a range input, so «no finger down» was true in the middle of a drag and
      full-quality frames were drawn under it: count `touches`, never pointers. Shaped brows (look 50): `prepareBrows` while nobody touches.
    - **Ajustar first touch**: `colorPass.warm`: the program compiled on the side (KHR_parallel_shader_compile) and ONE REAL DRAW on the same
      context, when nobody touches after a photo opens. Compiling alone is not enough: the driver finishes at the first draw.
    - **Efectos IA / automatic Quitar fondo on photos**: people found natively (`findInPhoto`, segmenter.ts), never loading MediaPipe in the page;
      `peopleReady` before exporting a photo.
    - **Perspectiva**: `perspectiveGL.ts` (GPU vs CPU pixels: max 1 / 255; a few edge pixels on see-through pictures). **Borrar**: undo by 512-px tiles
      copied GPU → GPU (full copies made Android kill Leo), hand tools as one round-capped line, the loupe draws only its part.
    - **Traps**: scripts that touch his phone must check Leo is in front (`onlyLeo` in `h.mjs`: taps once landed in his Instagram); an IDE with old copies
      open wrote them over committed files twice (check `git diff` before building).
    - Measuring tools: side-session-notes/fotos-fluidas (`h.mjs` harness, `all.mjs`, `studio.mjs`, `closes.mjs`, `look.mjs`, `prof2.mjs`, `build2.sh`).
- **Block 5, Traducir vídeo + photo LaMa + music phrase search — DONE (19 Dec), measured on the S22.**
  His choices: all of it, «Avanzado» first in Borrar, compare the two translators, the phonemizer of Texto a voz stays web.
  - **Photo LaMa (Borrar «Avanzado», Expandir)**: `lama` in `GPU_MODELS` = the `lama_fft` files of block 4 through the normal
    bridge (`gpuLoad` adds `leofft.h`, keeps compiled shaders per model in a cache file). S22: 10–15 s → **1.2 s** a fill
    (model 0.7; opening 3 s). **Trap**: the GPU graph wants the hole already EMPTY (zeros) in the picture, or the fill comes out
    white; its result is 0…1, the ONNX one 0…255. Fixed, picture checked on the S22 (opening 3.5 s, each fill 1.1 s). The page downloads the
    97 MB first (`lamaHere`, real progress), never with the 90 s limit of `createSessionLazy`.
  - **Traducir vídeo**: Firefox Translations models (Mozilla, MPL-2.0, «base-memory», ~24 MB per direction, only to / from English,
    `firefoxRoute`) on our own engine, `cpp/words.h` (~300 lines, no library: file reader, SentencePiece, network in 8 bits, NEON dot
    product with fall-backs; one line per thread) ← `words.cpp` ← `Words.java` ← `translateNative`. Processor on purpose: word by word, the GPU gains nothing.
    12 lines: web on the S22 es→en 7.0 s, es→pt 20.2 s; **native on the S22 0.18 / 0.42 s**; 600 lines 7.4 s.
    Text clearly better than Opus-MT («espinilleras»: «shinhouses» → «shin guards»; «¿Y vosotros?» was lost).
    Tokenizer = official sentencepiece on 2885 lines; all 10 directions tried on the Mac. `orion.wordsNative = '0'` = web.
    Tried and dropped: Opus-MT on ONNX Runtime (S22 3.7 / 10 s; 90 % of it was turning the 65 001-word table into floats each word,
    rewriting that step as MatMulInteger gave 5.5× on the Mac, same words); **slimt** (garbled text with these models: it misses their
    layout). ML Kit: not open source. Pt comes out partly European («mostrar-vos»); Opus had a pt_br switch.
    The whole job (`translateVideo`, what the button calls) on 47 s of synthetic speech: 19.2 s to English, 16.7 s to Portuguese, nearly
    all of it Whisper listening. Cancel: 20 ms while translating, 4.5 s while Whisper listens (nothing is added). Not tried: a tap
    on the real button, real recordings. The dub sounds good to him (20 Dec). **What Whisper
    heard is kept** (`src/ai/heard.ts`, in memory, all platforms; found by the sound's loudness print, so an edit listens again and a
    dub's «Bajar original» doesn't): second language on the S22 17 → 0.8 s, also after a dub, whose voice is no longer listened to.
    47 s of speech from a cold start: captions 22 s, with dub 25.6 s: what is left is Whisper.
    Parakeet v3 tried instead of Whisper and rejected (20 Dec, effects-ai.md). Starting to listen when Subtítulos opens: he said no.
  - **Buscar música con IA**: CLAP text model on ONNX Runtime (`nativeSessionFrom`: the native side downloads it). S22: each search 236 →
    28 ms, same numbers; opening 0.5 s; model downloaded once more (125 MB).
  - **Texto a voz and the dub: the heavy half on the GPU** (20 Dec, `Voice.java`, `cpp/voicesplit.h`, `cpp/voice.cpp`, `lib/tts.ts` `speakHere`).
    The phone cuts each Piper voice in two once after downloading it: `front.onnx` (text → how the voice moves; ONNX Runtime, processor,
    2 lines at once × 2 threads) and `dec.param/.bin` (HiFi-GAN decoder, 61–93 % of the work, only convolutions; ncnn, GPU). Works for any voice whose
    decoder is named `/dec/` (4 tried on the Mac, x_low / medium / high / several people: 114–122 dB against the original); others → page way.
    S22, 12 lines = 39 s of sound: decoder **GPU 0.6–0.9 s, ncnn processor 13–16 s** (so without a GPU: page way, ORT); all 12 lines 2.5–3.3 s. 15-line dub
    **17 → 2.4–2.8 s** (+ phonemes, opening 1–3.5 s, done while Whisper listens). One phrase 0.48 → 0.27 s. Numbers in 32 bits: 16 is only 0.2 s faster and
    42 dB from the original instead of 56. A line's length is known after the first half, so too long lines are prepared twice but sound once
    (before: all of it twice). Phonemizer: still the page's WASM, all lines in one go. The voice leaves memory after a minute unused.
    Tests: `orion.voiceNative = '0'` (page), `orion.voiceCpu = '1'`, `orion.voiceHalf = '1'`. Voices used before are downloaded once more.
    A second dub now replaces the first (both sounded at once, and the original was turned down again each time).
  - Measuring: `__orionAiBench(['translate' | 'translate2' | 'music' | 'voice' | 'lama'])`. Idea: the same engine as WebAssembly would
    give computers the better translations too.
- **Block 4, Borrar en vídeo — DONE (19 Dec).** `eraseInVideo` (`objectRemoval.ts`: makes the masks, `erasePlan`) → `nativeErase`
  (`nativeAi.ts`: bridge, cancel, hold while playing, web fall-back noted as `ai:erase`) → `EraseVideo.java` (decode, encode, sound
  copied) → `cpp/lama.cpp` (LaMa + the sums on the pictures). **GPU: LaMa. Processor: cutting out, change check and
  blending of the painted area only.** Decoding / encoding on the video chip. The picture stays YUV and unturned; only pixels under the painted area change.
  **S22, 4.8 s 1080×1920, a 280×100 logo, web → native**: still camera (1 fill, 143 reused) 25 s → 5.0 s (+ loading the model, 2–7 s,
  done while he paints); moving camera (142 fills) ~17 s a fill, 11 fills took 192 s with one 84 s page freeze, so ~40 min
  (worked out, not run) → **33 s**, longest page stall 0.36 s (but ~140 gaps of 50–110 ms: the GPU is busy).
  **How LaMa got on the GPU**: pnnx had turned its Fourier parts into ~3000 little layers (out of memory). `scripts/lama/mk.py` builds a
  small graph with two layers of our own (`cpp/leofft.h`, GPU + processor). A fill at 512: ONNX on the processor 9.5–11 s, ncnn
  processor 3.3–5.7 s, **GPU 0.69 s**; 384 0.38 s; 256 0.17–0.23 s. Fill against the ONNX one: mean 2.7 / 255 on grass, the hardest;
  with half precision sums 8 and no faster, so full sums. Only `winograd43`: ncnn prepares three kinds, load 5–8 → 2–4 s.
  **Two plans**: a first pass counts the pictures that need a fill; ≤ 10 → 512 as photos; more → a closer crop at 256 (384 for big
  areas). Proposed to him with pictures (he asked what we suggest); he hasn't judged it on the phone yet.
  **Same result?** Still clip by eye the same; inside the fill mean 8.7 / 255 from the web one (grain, video compression), outside 2.3
  (native is closer to the original: 1.2 against 2.4).
  **Not native → page**: HDR / 10 bit, sound that can't be copied. `orion.eraseNative = '0'`, `orion.eraseCpu = '1'` for tests.
  `lama_fft.ncnn.param` / `.bin` (97 MB, made by mk.py) are on the GitHub release `ai-gpu-1` (19 Dec).
  **Next idea, his question (the fill looks blurry)**: moving camera → take the REAL background from other pictures (OpenCV alignment)
  and LaMa only for what is never seen. Tried on the Mac with the dog clip: one picture 97 % found, mean error to the truth 30 → 14, but 76 %
  and 29 % in two others (the prototype is crude: hard seams, no blending). Stable Diffusion inpainting only makes sense for
  photos / still camera; not tried. (LaMa on the GPU for photos: done in block 5, see below.)
- **Block 3, OpenCV native — DONE (19 Dec).** Estabilizador analysis, Seguimiento and Seguir cámara «Recuadro».
  `lib/nativeCv.ts` (bridge, hold while playing, cancel, web fall-back noted as `ai:stabilize` / `ai:track`) →
  `NativeVisionPlugin` `cvStabilize` / `cvTrack` / `cvCancel` / `cvHold` → `CvTrack.java` (decoder, jobs) → `cpp/leocv.cpp` (sums; keep
  alike with `ai/stabilize.worker.ts` and `ai/tracking.ts`, which computers and the web still use).
  **The stabiliser runs on the GPU** (`cpp/cvgpu.h`, GLES 3.1 compute: corners and following them; only the final fit is on the
  processor), tried at his request after a processor version. S22, same build, same clip, taking turns: **GPU 1.3–1.6 s, processor
  2.4–3.5 s**; just reading the video is 1.2 s. Moving only the corners gave 2.5 s; all of it, waiting for the GPU between
  pictures, 2.4 s; with the GPU on its own thread while the next picture is read, 1.5 s. Path at most 15 px of 1920 from the
  processor's. No GLES 3.1 or a failure half way → the processor, noted as `ai:stabilize`; `orion.cvCpu = '1'` forces it.
  **Seguimiento and Recuadro follow on the processor** (decoding on the video chip, the object detector on the GPU): small
  pictures, few points, each picture needs the one before. Not tried on the GPU.
  **S22, dog clip 4.9 s 1080×1920, web → native**: Estabilizador 19–31 s → 1.3–1.6 s; Recuadro 3.8–5.3 → 1.3–1.7 s;
  Seguimiento without the detector 6–7.3 → 1.4–1.7 s, with it 12–17 → 3.8–5.0 s (the detector is most of it). The page never
  stalled for long either way (worst 0.3 s; web with the detector 1.8 s).
  **Same result**: stabiliser path (processor version) at most 8.6 px off on 1080×1920; Recuadro ≤ 3 % of the picture; Seguimiento ≤ 2.2 %; with
  the detector ≤ 6 % on a clear case, but up to 23 % on a doubtful one (half the dog in the box, score 0.45): the detector
  accepts it in one engine and not in the other. Checked by numbers, not by eye.
  **Own threads, not OpenCV's**: inside one picture its threads lose more than they win on big + little cores (corners 1
  thread 16 ms, 4 → 29, 8 → 57). `setNumThreads(1)` and several pictures at once: 6.3 → 2.3–3.0 s.
  **Decoder**: `CvTrack.decode` gives the picture SHOWN at a time (last one before it), like the page;
  `NativeVisionPlugin.decode` gives the first one after it.
  **What Seguimiento sees**: JS sends where each picture lands (`placeOf`, the same steps as `drawMedia`: keep alike). Web path,
  noted: compounds, photos, gaps, overlays over the video, cut-outs, masks, blends, AI effects, project frame.
  **EfficientTAM for it: no (his choice)**: ~250 ms a picture = ~37 s for 5 s.
  **Library**: opencv-mobile v38 4.14.0 (nihui, Apache-2.0), his yes: `opencv-mobile-4.14.0-android.zip` from its GitHub release,
  sha256 `2169b7cf…bbc9f`, `sdk/` unpacked into `android/app/opencv/` (not in git, like ncnn). 4.5 MB in the APK. Built
  with a newer NDK: `__hash_memory` in leocv.cpp fills the gap until ours goes up.
  **Seen, not changed (web too)**: with the detector, drawing the box on a part of something moves the text towards the
  middle of the whole thing (`fuse` in `ai/detector.ts` corrects the tapped picture as well).
- **One APK per processor (his decision, 19 Dec)**: builds are arm64 only (425 → 167 MB); `-Pabi=armeabi-v7a` (124 MB, builds, not
  run anywhere), `x86_64`, `x86`, or several with commas. The `.aab` has all four. **Pending for the next release**: offer the others
  (32 bit phones, x86, emulator) as options on the website, and `release.mjs` only makes the arm64 one.
- **Block 2, cutting out animals / objects — DONE (19 Dec), on Android and computers.** «Quitar fondo» on a video: Persona
  (as before) / Animal u objeto (tap it). How it works:
  `lib/objectTrack.ts` (job: card, cancel; native or worker) → `lib/objectMask.ts` (the one store of masks: look-up by source
  time, edge, IndexedDB `<project>:mask:<key>`) ← page drawing (`render.ts`), native preview + export
  (`ObjectTrack.java` `Masks`, used by `RemoveBgPass`; JS and Java do the same sums: keep them alike). The clip only holds
  `cutObject` {key, media, x, y, t, rev, part, off}; clips are saved whole, so `toRecord` didn't need it.
  **Every 2nd picture or all → both**: round 1 = every 2nd one, forwards and backwards from the tap, usable at once;
  round 2 = the rest, each looking at BOTH neighbours (`between`): 97 % like following them all, averaging masks 83 %.
  The tapped picture is redone in round 2 (seen alone it came out half transparent).
  **Which of the model's 3 masks for the tap**: the whole thing (the first), not the best scored (a tap on the harness kept
  only the harness), unless a part scores > 0.85 and 0.25 more than the whole (a plain disc: its whole was half the
  background). «Entero / Solo esa parte» lets him choose.
  **Times, clip of 4.9 s at 30 fps**: S22 ~250 ms a picture → usable 21–23 s after the tap, finished at ~44 s (first time
  ever + 12 s: 48 MB and shaders); export 1.5 s; dragging 12 ms a picture. Mac M2 Pro: WebGPU 72 ms a picture, usable at
  ~10 s, done at ~16 s; processor 365 ms (4 threads). Masks ~1.4 KB a picture. The job waits while he plays or drags.
  **Traps found**: in the preview the times a pass gets count from the start of its UNIT (several same-speed clips can share
  one) or of its overlay track, and the first picture seen can be a later one (project opened mid-clip). "First seen =
  start" shifted every keyframe, animated mask / opacity and timed effect there (seen on the S22, fixed 19 Dec:
  `GpuPass.origin`, filled in by `NativeExportPlugin` when the units are made; null = export). A new timed pass must use it.
  Checked on the S22: main clip, overlay, 2nd clip of a unit, opacity; NOT a clip next to a transition;
  a paused `<video>` can show the neighbouring frame (mediaTime of requestVideoFrameCallback tells which).
  **Not checked**: the processor path on a phone, clips of minutes, HDR / 10 bit video, «Solo esa parte» and a tap on a
  plain object on the phone (same rule as the computer, which is tested: `tests/app/object-cut.spec.ts`), Windows.
  How it got there:
  There was no web path to port: EdgeTAM was never in Leo (only bench tests on 18 Dec). Today «Quitar fondo» on an animal
  = RVM = nothing is kept. So this is a **new feature**.
  **His answers**: «Quitar fondo» gets two modes, **Persona** (as now) / **Animal u objeto** (tap it, Leo follows it);
  worked out **once per clip in the background** (card, cancel), saved, then preview, dragging, pause and export all read
  the same masks; **Android and computer, not the web** (the web says so).
  **Model: EfficientTAM-Ti 512** (Apache-2.0, yformer/EfficientTAM; ONNX egordm/efficienttam-ti-512), not EdgeTAM: made for
  512 px, same or better masks on his dog and backpack clips, ~3× less work. Memory fixed to first + last 2 pictures,
  pointers first + last 3: same result. Tried and dropped (lose quality): windows of 16, pooled memory, tracking every
  4th picture. In-between pictures made by averaging masks only match 92 % on a fast dog.
  **S22, ms a picture**: first ncnn graphs 930 on the GPU, ~380 on the processor (cold; 674 in a long run) → now **~260 on
  the GPU in a run of 60** (190 cold), so ~39 s for 5 s at 30 fps, ~20 s following every 2nd picture. Masks against the original model: dog 96 %
  overlap (worst picture 78 %), backpack 98 %. First load on a phone 8–11 s (shaders compiled), then 1.4 s.
  **What made the GPU slow (useful for every transformer)**: this ncnn has no Vulkan `MatMul` (it runs on the processor
  with copies); `InnerProduct` is ~10× slower than the same thing as a 1×1 `Convolution` (216 → 22 ms); `Permute` between
  layers. Solved with two own layers, `LeoAtt` (attention, windows) and `LeoLN`. Traps: a `MemoryData` read through
  `Permute` gave wrong numbers from the second run on (cause not found; tables are stored turned instead); half-precision
  sums drift and lose half the dog after ~25 pictures → `use_fp16_arithmetic = false`, same speed; push constants must be
  called `parameter`, and ncnn adds the local-size line itself; `ncnn::resize_bilinear` crashed, own one used.
  **Files**: `android/app/src/main/cpp/etam.h` (tracker, called from `leogpu.cpp`), `leoatt.h` (the two layers),
  `scripts/etam/mk.py` (makes the graphs). Model files (48 MB), bench `et.cpp`, pictures: shared notes folder of session
  `local_b4ee3464…`, `efficienttam/` (`model/` is what the app must download).
  **Model uploaded** (19 Dec, his yes) to the release `ai-gpu-1`: 13 files `etam_*` (48 MB), downloaded back and identical.
- **Block 1, MediaPipe native — his answers (19 Dec)**: engine = **official MediaPipe Tasks for Android**
  (`com.google.mediapipe:tasks-vision`, Apache-2.0, same models → same results, GPU delegate); **photos first**
  (Retrato / Maquillaje / Integrar = FaceLandmarker, MagicTouch = InteractiveSegmenter, Retrato hair / person masks =
  ImageSegmenter selfie_multiclass), then video analyses (Iluminación 6 fps FaceLandmarker, Seguir cámara / Seguimiento
  / Reencuadre = ObjectDetector + FaceDetector at 4–30 fps); **scrubbing matte = RVM** (already native, same as pause /
  preview / export; he asked which is better and agreed). Today's uses: `ai/segmenter.ts` (ImageSegmenter, `cutout` for
  render.ts, `portraitMasks`), `ai/detector.ts` (ObjectDetector efficientdet_lite0, FaceDetector blaze_face_short_range),
  `ai/magicTouch.ts` (InteractiveSegmenter), `lib/faceRetouch.ts` (FaceLandmarker face_landmarker.task, numFaces 5,
  `detectFaces` / `detectLandmarks`); callers RetouchDialog, integrate.ts, relight.ts, cameraFollow.ts, tracker.ts,
  videoTools.ts, CutoutDialog / EraseDialog / cutout.ts.
  **Step 1 done (19 Dec): MediaPipe Tasks 1.2.3 in the app** (`app/build.gradle`), **its usage logging to Google cut
  out**: tasks-core always builds `TasksStatsProtoLogger` → `RemoteLoggingClient` → datatransport / CCT (log source
  `COREML_ON_DEVICE_SOLUTIONS`), not optional, not caught. The 3 datatransport artifacts are excluded and 8 do-nothing
  classes with the same names live in `android/app/src/main/java/com/google/android/datatransport/` (only the
  signatures RemoteLoggingClient uses; checked with javap). If another library ever needs real datatransport, the
  build's duplicate-class check fails: then patch MediaPipe's factory instead. APK 353.6 → 424.6 MB (all 4 ABIs:
  `libmediapipe_tasks_jni.so` arm64 16 MB); the web's `mediapipe-wasm` (29 MB in assets) can leave the Android build
  once nothing uses it there.
  **Step 2 (19 Dec, S22): FaceLandmarker native** (`NativeVisionPlugin.java` `faceLandmarks`, `lib/nativeVision.ts`,
  hooked in `faceRetouch.ts runDetect`; model downloaded once to files/mediapipe/; debug hook `window.__orionFaces`
  with `orion.debug = 1`; test script `/tmp/s22fx/faces3.mjs`, run with `lim.sh`). Same result: frontal portrait
  1067×1600, 478 points, mean 0.44 px / max 1.1 px apart on a 516 px face. **Not faster for photos**: native 4.1 s
  first (3.5 s GPU warm-up), then 133–151 ms (model 56–81 ms + JPEG over the bridge); web 2.3 s first, then 63–68 ms.
  → **off by default** (`orion.nativeVision = '1'` turns it on); asked him whether to keep photos on the web and do the
  video analyses as one native job (decode + detect natively, nothing over the bridge). The engine-log line
  "UnknownHostException storage.googleapis.com" came from a first try while the phone had no DNS.
  **His decision (19 Dec, after "why must anything cross?")**: video analyses become ONE native job each (decode with
  MediaCodec + MediaPipe in Java, only numbers go back to the page): Iluminación first, then Seguir cámara /
  Seguimiento / Reencuadre. Photos: native reads the gallery file itself when the picture is untouched (else the
  page's pixels); the whole photo editor native = block 6.
  **Step 3 (19 Dec, S22): Iluminación analysis = one native job** (`NativeVisionPlugin.faceTrack`: `sampleFrames` =
  MediaCodec decode going forward, only the sampled frames turned to a 480-wide ARGB picture straight from the YUV
  planes, rotation applied; face mesh on the GPU; only the points go back; `relight.ts analyzeRelight` builds the same
  track from them; web path when the media has no gallery uri or native fails). His clip «Proyecto 18 dic 02:00»
  (1000304648, 3.5 s, 23 frames at 6 fps): same track (mean 0.005 of the frame width apart); web 3.8 s → native 5.4 s
  the first time (≈ 3 s GPU warm-up of the face model), **1.6 s after** (decode ~0.9 s, model 27 ms a frame).
  MediaMetadataRetriever was 500–600 ms a frame (by time or by index): don't use it for this. Next: warm the face
  model when the Iluminación panel opens; then Seguir cámara / Seguimiento / Reencuadre (ObjectDetector +
  FaceDetector) the same way. Test: `/tmp/s22fx/relight18.mjs` (+ `gen18.js`, `clean2.mjs`, `lim.sh`).
  **Step 4 (19 Dec, S22): Seguir cámara (Cara / Cuerpo) + Reencuadre = one native job each**
  (`NativeVisionPlugin.detectTrack`: same decoder, FaceDetector / ObjectDetector with the web's options; boxes back in
  the web's `Detection` shape; `nativeDetections` in nativeVision.ts; the web detector is only loaded when native can't
  run). Same clip (3.5 s, 21 frames): Cara web 3.0 s → native 1.4 s warm (1.7 s first), Cuerpo web 4.6 s → native
  2.6 s (3.9 s first); camera keys the same (x 0.1–0.5 % apart, y equal). Reencuadre uses the same path, NOT measured.
  Still web: Recuadro mode and «Seguimiento» (OpenCV point tracker on the composited timeline = block 3), photos.
  Test: `/tmp/s22fx/follow18.mjs`.
  **Step 5 (19 Dec, S22): dragging the playhead with «Quitar fondo» / «Efectos IA» = RVM** (`cutoutStill` with `drag`,
  `RemoveBgPass.drag`: 320 px, one run carried on from the picture before, three when the clip or picture changes;
  `lib/pausedMatte.ts dragCut`). The page never waits: it shows the last picture that HAS its matte, the two together,
  and asks for the newest when one ends; letting go keeps it until the paused 512 px matte comes. MediaPipe's
  segmenter is now loaded by `cutout` only when native can't. 8 s sweep, same clip (about a third of it past the
  clip's end, so real rates are higher): web 1.4–1.9 pictures/s, page stopped 360–470 ms at a time → native
  4.3–6.6 cut-outs/s, longest stop 70–80 ms (220 ms once, first drag); 77–115 ms each (47–61 native). Without a
  cut-out: 24. If more is wanted: two pictures in flight (the bridge's ~30 ms overlaps the model).
  Test: `/tmp/s22fx/scrub19.mjs`, `rel19.mjs`.
  **Step 6, photos from the gallery file: NOT built, decided on the numbers.** The native face mesh alone (56–81 ms,
  nothing over the bridge) already takes as long as the whole web path (63–68 ms), before reading the file; so faces
  in photos stay web. MagicTouch and hair / person masks on photos were not measured: with block 6.
  **Block 1 script checks on the S22 with the final build: Iluminación 3.7 → 1.7 s, Cara 2.5 → 1.1 s, Cuerpo 3.9 →
  2.3 s, same results as web, no fallback logged.** Left: his ~10 min by hand. **Next: block 2, EdgeTAM.**
- Measure before / after on his S22 over adb (USB serial `R5CWC1BDH1B` or wireless); `adb` is in
  `~/Library/Android/sdk/platform-tools/`. Android Java builds need JDK 21 (`JAVA_HOME=/opt/homebrew/opt/openjdk@21`).
- No push / tags / releases unless he asks. No AI co-author lines.

**Order of work** (his choice, one phase at a time, each installable over «Leo»): 1 his bug list
(`docs/feedback/2026-12-android/README.md` items 2–8) → 2 export 100 % native (no silent fallback) → 3 export in the
background (foreground service + notification) → 4 native preview → 5 native sound (mix, Mejorar voz) → then AI left in
the WebView, photo / Retrato / Maquillaje (see «Plan in small phases» at the end).

**Where it stands** (newest first)
- 19 Dec, 21:00 (later session) — **Real background: all the picture work on the GPU** (`cpp/bggpu.h`, GLES 3.1). The decoder's
  YUV goes up and only the filled box comes back, as YUV. One GL context on one thread (`gl` in EraseVideo.job) for the whole
  job: gpuOpen → gpuLink (grey copy, corners, LK; keys kept as textures) → gpuReal → rest / drawn → gpuFrame / gpuRead (3
  pictures on the way). The last pass reuses the corners of the camera pass; medians, the soft field, the map, the cubic
  remap and `spread()` are shaders, no reads in between (for a picture, both keys are mixed first and spread once: it's linear).
  Keys: views that can't show anything new of the hole (by the camera's move) are left out: ~370 → 215 views laid.
  S22, same 6.2 s clip, Leo in front: **native job 9.6–10.4 → 5.7–6.7 s** (camera 1.3–1.9, keys 1.6 → 1.05, LaMa ~0.9, last
  pass 4.9 → ~2 s = the decoder + encoder); in the page 15–20 → 10–13 s with the model's load (2–4 s). HDR clip: 14.5 s
  in all (job 5.7 + 1.9 to make it SDR). Same picture: PSNR 51 dB whole, 44.7 dB in the hole (41 on the HDR clip), 3 frames looked at.
  **Fall-back**: any GL failure throws "gpu" and the whole job runs again on the processor (`orion.cvCpu = '1'` forces it, 16.8 s
  native on the S22). It happened for real while testing (shader errors) and the video came out fine. The emulator's
  GLES can't run the GPU way: it always falls back, so shaders are only testable on a phone (log tags LeoErase, LeoVision).
  Measuring: Android KILLS Leo (LOW_MEMORY) or slows it ×2 when it isn't in front; check `mCurrentFocus`. NOT tried: turned /
  landscape clips, a big hole, long clips, other phones. Open: the foreground service for the background (only if he asks).
- 19 Dec, 21:15 — **Real background: the camera pass on the GPU** (his rule: GPU wherever it can, processor only as fall-back).
  realbg.cpp uses the stabiliser's `GpuCorners` (cvgpu.h) on link's thread, one picture ahead (link(t) starts t's corners,
  reads t − 1's, finishes the move t − 2 → t − 1, starts t − 1 → t; `linkEnd` finishes the last). Any GPU failure throws
  "gpu" and EraseVideo runs the pass again on the processor; `orion.cvCpu = '1'` forces the processor (log: `camera (GPU)`).
  S22: camera 3.2 → 2.7 s (a version waiting for the GPU every picture: 3.3 s, no gain). Same picture (4 frames).
  **Still on the processor, next to move to the GPU**: (1) `frame()` in the last pass, ~80–110 ms a picture of CPU (two
  `place()`: remap by the camera's move, LK between the picture and the warped key, the soft field = Gaussian sums over
  every corner, the per-pixel map, cubic remap, `spread()`), 15–21 s of CPU = ~4.8–6 s wall on 6 threads; (2) `real()` for
  the keys, 2.3 s (same `place()` + `lay()`); (3) YUV ↔ RGB of the region (`regionOut` / `regionIn` in lama.cpp, per pixel
  with the rotation switch): ~20 ms a picture, 4 s of CPU in the last pass and most of the camera pass's `add` time.
  Decode + encode floor ≈ 2–2.5 s. Measuring tip: Leo must stay in front (he uses the phone meanwhile → numbers ×2–40).
- 19 Dec, 20:30 — **Borrar en vídeo, real background: 33 → 20 s; HDR clips native.** Same 6.2 s pan on the S22, measured with
  the phase timings now in the log (`times ms: …` line, `eraseTimes` / `nativeTimes` in the page). (1) The camera pass was
  one thread (OpenCV's `add`: corners + pyramids + LK + RANSAC, ~30 ms a picture): now `prep(t)` (grey copy, corners,
  pyramid; any thread, a ring of 8 in realbg.cpp) runs on the job's pool and `link(t)` (LK on the ready pyramids + RANSAC)
  in order on one thread, at most FLY = 6 pictures on the way: camera 6.2 → 3.2 s. (2) Pool 4 → 6 threads: last pass
  7.0 → 4.8 s (`frame()` ≈ 80 ms a picture of CPU, mostly `place()`: the soft field's Gaussian sums over every corner;
  next thing to speed up if needed). `spread()` vectorised (no measurable change). Native job 19 → 12.4 s; in the page
  20 s from the call, of which ~5 s model load (done while he paints in real use) → **~15 s for him**. Same picture as
  before (4 frames compared). (3) **HDR / 10 bit**: `EraseVideo.run` first makes a…b ordinary with Media3 Transformer
  (`HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL`, like the export, 40 Mbps H.264, no sound), then the job reads that copy;
  sound from the original. His 6.2 s HDR10+ HEVC clip: +2.9 s, 24 s in all (3 s of that was staging a fetched file, not in
  real use), colours like the export. The erased clip becomes SDR: nothing lost, every export is SDR anyway.
  **Found: with Leo in the background the native job crawls** (encoder `put` waits: 600 s instead of 13 s while he was in
  another app). Not fixed: a foreground service (like the export's) during the job would be the fix.
- 19 Dec, 19:40 — **«Fondo real» tried on the S22** (driven over CDP, no hands): 6.2 s 1080×1920 30 fps pan in a karting
  hall (his HDR clip turned SDR H.264 on the Mac), 280×100 box at mid-left. **41 s in all** = model load 5.3 s + native job
  30.5 s (camera 8.8 s, keys 3.5 s, drawn 2.7 s, LaMa once 1.9 s at 512, rest decode / encode) + ~5 s masks / finish. Area
  792×888, a key every 8 frames, 37 % never seen on the first key only → 1 LaMa fill, 185 frames real background. Before
  (LaMa on every moved frame) this clip would take ~40 min. Looks clean on 4 frames (no smudge; the karts / tyres behind
  are rebuilt). The original HDR10 HEVC clip: refused natively («HDR or 10 bit video»), the web fall-back runs instead.
  Output re-encoded at ~0.35 bit/pixel (≈22 Mbps at 1080p30), key every 1 s.
- 18 Dec, 22:25 — **Exports go to `DCIM/Leo`** (his yes; Samsung's gallery doesn't show Documents): videos and pictures
  only (`saveFile` in platform.ts, `galleryDir()` in NativeExportPlugin, then a media scan), other files stay in
  Documentos/Leo (Android refuses them in DCIM). A folder in the phone's root would need «all files access»: not done.
  Notification text changed in Spanish: en / fr / pt keys to redo in the next translation pass.
- 24 Dec — **Efectos IA › Cara native (video export + preview)**: `FaceFx.java`, faces per frame by a VIDEO-mode
  MediaPipe landmarker on its own thread inside the pass (details, numbers and what is open: effects-ai.md «Cara»).
  Lesson: MediaPipe's GPU delegate inside a Media3 export waits for Media3's GPU (~75 ms vs 14 ms alone).
- 19 Dec, 00:16 — **HAND-OVER. Efectos IA on video tried on the S22: export, preview and pause; pause jump
  fixed.** His person clip (1000302039, 1080p30), test projects made and deleted (scripts in `/tmp/s22fx`, copied from
  session local_bad2828f…; `rec.mjs` = screen recording of play → pause, `ana.py` = what changes after the pause).
  (1) **Times, 5 s with «Línea»**: web **62.5 s** (this time really web: no LeoRemoveBg lines) → native **12.6–12.9 s**.
  The 32 effects (16 s, 32 pieces of 0.5 s) 47 s native; keyframed intensity 4.9 s; all native, no web reason logged.
  NOTE: `orion.nativeCutout = '0'` set right before the app is killed is lost (WebView localStorage not yet written):
  set it after the app opens (exp.mjs fixed); earlier "web" runs made that way were native.
  (2) **Same look**: native export = source frame for frame; the WEB exporter is 1 frame ahead of the source
  (old, not from this work). Aligned, web vs native differ on 2.5–6 % of the picture, all of it along the person's
  outline (web cuts with MediaPipe, native with RVM); elsewhere 0.2–0.5 %. All 32 effects change the picture
  (subtle ones — ghost, sparkle, bubbles, rays — 1–4 % with strong pixels).
  (3) **Preview with «Línea»**: 31–34 pictures/s, longest gap 33 ms, moving 0.2–0.25 s after play.
  (4) **Pause jumped back 3 frames** (~0.1 s; 45 % of the video box changed 0.6 s after pausing): the page drew the
  paused frame at its own extrapolated clock, behind the native picture. Fix: `previewPause` answers `{t}` =
  `NativePreview.shownTime()` (time of the last frame the main lane really showed); `player.pause()` keeps the native
  picture until then, sets the playhead there, then `deactivate()`. After: paused frame = last playing frame, nothing
  visible changes after the pause (max change 0.3 vs 13.2 before).
  Still open: photos with an effect and effects on a compound go web; (scrubbing: RVM since step 5); EdgeTAM;
  the web exporter's 1-frame lead. RVM credited (his yes, 19 Dec) in `scripts/licenses.mjs` (regenerates public/licenses.json at every build; that file itself not committed: someone else's change in it).
- 18 Dec, 23:50 — **HAND-OVER (superseded by the entry above). «Efectos IA» on video native (all 32) + the paused frame's matte. Tried ONLY on the
  emulator; the S22 is still to do** (he was out, without the phone).
  `AiFx.java` = `drawAiFx` on the GPU, fed by the matte of `RemoveBgPass` (one model run a frame, shared with removeBg):
  layer ≤ 960 px (one shader per effect) → last shader frame + layer + person. Ornaments (dots, fire, sparkle, hearts,
  stars, bubbles, confetti, rays, doodle) are drawn with android.graphics on a bitmap from the matte's outline, the
  same calls as the canvas. `aiFxOf` in nativeExport.ts sends colour, intensity (also keyframed), the clip's clock and
  the web version's picture size (`ew` × `eh`: every size is in those pixels, so preview = export).
  Compared with the web export, same frames, 32 effects: they look the same (pictures: shared notes folder of session
  local_bad2828f…, `efectos-ia/cmp*.png`; scripts next to them, `gen2.js` + `exp.mjs`). Also fine: effect + removeBg, two exports
  in a row, keyframed intensity. Still web, with its reason logged: a **photo** with an effect, an effect on a compound.
  **Paused frame**: `lib/pausedMatte.ts` asks native (`NativeAi.cutoutStill`, RVM at 512) for the matte of the frame on
  screen; after playing, the native picture stays up to 1.5 s until it comes. MediaPipe stays for scrubbing, photos,
  desktop and as the fallback, so MediaInspector still downloads it.
  **To do on the S22**: (1) times: the old "64.9 s web" was measured with `outline`, an id that doesn't exist (the web ran the
  matte and drew nothing): measure the web again with `line` (`orion.nativeCutout = '0'`) and native twice; (2) the
  preview's pictures/s (logcat `LeoRemoveBg … effect X n ms`); (3) **playing → pause: no jump, the hold never seen working**
  (on the emulator the native preview gives up after 2 s: the model is too slow there).
  **Emulator with the Mac's GPU**: `emulator -avd Leo_Bg -port 5570 -gpu host` (headless ones draw on the processor). Its Vulkan
  is MoltenVK: RVM with half-float sums killed the whole emulator → `halfMath()` in leogpu.cpp. RVM there ≈ 0.9 s a
  frame (S22 0.07), on its processor no faster: use it for pictures, not times.
- 18 Dec, 22:15 — **HAND-OVER (superseded by the entry above). «Quitar fondo» in video native in export AND preview, tried on the S22.**
  5 s 1080p clip with a person, S22: **export 55.5 s → 10–11 s** (RVM 70–75 ms a frame; +4.6–9 s only the first time on
  a phone), **preview 1.5–3 → 25 pictures/s** (= the source's 24 fps), picture moving 0.14–0.2 s after play. 7 exports in
  one go fine, also after a cancel. Landscape with a person: right. Edges (curls, shoulders, straps) are sharp against the
  source → **no guided refine pass needed** (step 2 closed). A still photo with removeBg goes to the web exporter (4 s).
  How: `RemoveBgPass(preview)`: long side 512 (export) / 320 (preview), sides in multiples of 32, **landscape is no
  longer turned** (the net is fully convolutional; the param has no fixed sizes); a first frame or a jump (> 0.4 s) runs
  three times on a clean state; the preview reuses the matte when the last run was < 60 ms ago (every 2nd frame).
  `leogpu.cpp` keeps the compiled Vulkan pipelines (`files/rvm-<fingerprint>.pipelines`): load 7.6 s → 0.2–0.4 s.
  `videoCutoutReady()` downloads AND loads it (`NativeAi.loadCutout`) before the preview gets its project, with a card
  (busy.ts «cutout-model»): loading inside the player's GPU thread made Media3 time out («Error processing video frames»).
  **Hang**: with the first build, the second export in one session stopped for ever at 20 % in 2 of 3 tries (after 90 s
  the web exporter took over: "it went back and is slow"). Since every RVM call runs on one long-lived thread
  (`leo-rvm`) 7 of 7 worked. The cause (a run from a new thread after the old one ended) is a guess, not proven:
  if it comes back, look at MODNet / MediaPipe using the GPU at the same time.
  **Still open**: (1) **paused, the page draws the frame with the old MediaPipe matte** (`ai/segmenter.ts cutout`, holes in
  neck / backpack), so the picture changes on pause: ask native for the RVM matte of the paused frame and redraw when it
  comes; same for the model note in `MediaInspector.tsx` (it still downloads MediaPipe). (2) opening a project with
  Quitar fondo right after a phone system update waits ~9 s once (pipelines compiled again). (3) Efectos IA as shaders
  on this matte, EdgeTAM for animals / objects (RVM finds no dogs, nor people far away as on a football pitch),
  RVM in `public/licenses.json` (ask him: that file has someone else's change).
- 18 Dec, 18:25 — **HAND-OVER (superseded by the entry above). Candidates measured on the S22 (GPU, fp16, ncnn), still NO app code.**
  Work folder (temporary, copy what matters): `/private/tmp/claude-501/s/399276864884/scratchpad/` — `w/` EdgeTAM
  (`mkmatt.py` builds the memory attention by hand; `b2` / `b2.cpp` = multi-input phone bench, usage in its header;
  phone copies in `/data/local/tmp/et`), `rvm/` (RVM at 512×288 portrait, `cmp.py` quality / flicker).
  **Bugs found in ncnn's Vulkan layers** (CPU is right): `RotaryEmbed` gives wrong numbers on the GPU (both modes) →
  done as two `InnerProduct` (W and the pair-rotated W) + `BinaryOp` with full-width cos / sin; `SDPA` is ~3× slower
  than `MatMul` (transB) + `Softmax` + `MatMul` (4096 tokens: 305 → 107 ms). After both: S22 output = original
  (mean diff 0.2 % fp32 path, ~3 % fp16).
  **EdgeTAM on the S22**: vision encoder ≈ 0.2 s / frame; memory attention 1.5 s → **0.77 s** (7 memories) / 0.65 s
  (2): its self-attention over 64×64 tokens dominates. Memory encoder and mask decoder still have `torch.gt` /
  `Tensor` ops pnnx didn't convert (not measured). ≈ 1 s+ a frame at 1024 → 5 s clip ≈ 2.5–3 min: slower than today's
  web (66 s). Ways out (his call): run it at 512 (32×32 tokens, ~4–10× less, RoPE tables to rebuild), track every
  2nd–3rd frame + light edge pass in between, or only for export.
  **RVM vs MODNet** (Mac, original models, his clips, 512×288): S22 GPU RVM ≈ 90 ms / frame (CPU 105), MODNet 78–101.
  Person: same area (24 %), flicker RVM 0.36 % vs MODNet 0.56 % of the picture per frame. Dog: RVM nothing (right:
  people only), MODNet 7 % in flickering bits (3.7 %). → RVM for people. Note: Python ncnn on the Mac gives a wrong
  MODNet (0.016 vs 0.24 mean); the phone GPU one was checked before — compare with ONNX Runtime on the Mac.
  **His answer 18:27: people → RVM.** EdgeTAM: he asked why so slow on the GPU (explained: ~35 G operations a frame,
  self-attention over 4096 points; the authors' 16 fps is on Apple's Neural Engine). He asked for the best option →
  plan told to him: (1) build Quitar fondo native with RVM (people) + Efectos IA on top, (2) then EdgeTAM at half size
  (32×32 tokens, RoPE rebuilt) + track every 2nd frame with the edge refined in between, shown to him with numbers
  before it goes in the app.
  **21:21 — RVM uploaded (he said yes)** to release `ai-gpu-1` as `rvm.ncnn.param` / `rvm.ncnn.bin` (7 508 828 bytes;
  fixed 512×288 portrait, inputs in0 = picture 0…1 RGB, in1–in4 = recurrent states 16/20/40/64 ch at 1/2…1/16; outputs
  out0 fgr, out1 alpha, out2–out5 next states; downsample_ratio folded to 1). Uploaded as rafa794 with
  `GH_TOKEN=$(gh auth token -u rafa794)` — the active gh account on this Mac is NOT his, never use it. To do: add RVM
  (GPL-3.0, PeterL1n/RobustVideoMatting) to `public/licenses.json` once that file's other uncommitted change is his.
  Next: step 1, RVM in `leogpu.cpp` with its state per clip.
  **21:27 — step 1–3 code in, builds (release APK), NOT yet run on the S22** (wireless port changed, asked him):
  `leogpu.cpp` rvmLoad / rvmNew / rvmRun / rvmFree (one net for the app, state per piece, mutex);
  `RemoveBgPass.java` (GpuPass: small 288×512 draw → glReadPixels → RVM → matte texture → alpha; landscape turned for
  the model; logs `LeoRemoveBg` ms a frame); `NativeExportPlugin` adds it right after the background capture (before
  colour / crop, like render.ts) and asks the background pass for the holes; `nativeAi.ts videoCutoutReady()` (download
  once, `orion.nativeCutout = '0'` off); `nativeExport.ts`: `stageForNative` sets `videoCutout`, `unsupported()` lets
  removeBg through only then, Seg.removeBg; native preview still refuses removeBg (step 4). Not done: aiFx, guided edge
  refine (matte is only bilinear-scaled), export progress label for the download.
- 18 Dec, 18:00 — **HAND-OVER (superseded by the entry above). Quitar fondo in video: measured and researched, NO code yet; waiting for his answers.**
  Today on the S22, 5 s clip 1080p30 (web exporter vs the same clip without it, native): person 55.5 s vs 1.4 s, dog
  65.8 s vs 2.5 s, an Efecto IA (`outline`) 64.9 s. Preview (web): 1.5–2 new pictures/s (counted with a 16 px copy per
  screen frame, which costs a little itself). Cutout today: holes in the head, the dog's shadow instead of the dog.
  **ncnn + Vulkan on the S22, models Leo already has** (ms per frame, CPU upload included, first load compiles ~8 s):
  ISNet 384 = 76–109, 512 = 126–161, 640 = 187–222, 1024 = 436–505; MODNet 288×512 = 78–101, 384×672 = 131–156
  (native CPU: ISNet 384 ≈ 150, MODNet 288×512 ≈ 124). ISNet runs at other sizes by scaling the `Interp` sizes in its param.
  **Quality on his clips**: MODNet very good on people (curly hair, no holes), useless on the dog. ISNet changes its mind
  about the subject between frames (shadow, leash, half transparent) even at 1024 → "salient object" models can't do
  animals / objects in video: it needs a tap + a tracker with memory.
  **Candidates**: RVM mobilenetv3 (people, recurrent = no flicker, GPL-3.0, 7.5 MB fp16 / 15 MB, ncnn ships an example
  `examples/rvm.cpp`); **EdgeTAM** (Meta, Apache-2.0, tap once and track anything, ONNX with memory at
  `jax-image-tools/edgetam-video-onnx`, 65 MB fp32 in four graphs, 16 fps on an iPhone 15 Pro Max per its authors,
  **not measured on Exynos**; its mask is hard-edged, so the edge needs a refine pass). Ruled out: MatAnyone 1 / 2
  (S-Lab licence, non-commercial), RMBG-2.0 (CC-BY-NC). Scripts (`gen.js`, `base.mjs`, `clean.mjs`, `bench.cpp`,
  `prep.py`) are in the shared notes folder of session `local_d4df760c…`.
  **His answers (18 Dec, 18:15):** people → measure MODNet AND RVM on the S22, keep the better; animals / objects → yes,
  download EdgeTAM and measure it on the S22 first; export → best quality, time is secondary; phone → same port.
  Open bug in the bench: an attention output comes with one extra dimension and the next layer reads it wrong (fix in
  `bench.cpp` / param before measuring).
- 18 Dec, 17:45 — **HAND-OVER (superseded by the entry above). Native export tried on the S22 feature by feature** (test projects made in IndexedDB,
  exported, frames compared with the paused editor; scripts in the shared notes folder `s22-export-cases/`). Same as the
  editor: overlay videos (turn, opacity, keyframes, speed, two at once, text in front, across a transition), 13 blend
  modes, photos (zoom, turn, blur), blur / wipe / iris / zoom-blur / shrink animations, enlarging, colour / gradient /
  blurred backgrounds, compounds with REC / VHS and transitions, motion blur (export only: the paused editor doesn't
  show it), stabiliser (made-up data, looked at once), 24 pieces / 5 min 36 s (exported in the background, notification
  shown; joins by eye, sound not listened to), cancel (stops, no half file, next export starts).
  **Found and fixed**: (1) since Media3 1.11 (17 Dec) **every project with its sound untouched failed natively and went to
  the web exporter** (`experimentalSetForceAudioTrack` + old sequence builder throws): 3 s clip 3.7 → 1.5 s; (2) decorations
  (REC…) missing for the first second or so when the project had no texts / stickers (the GPU didn't wait: `Overlays.start`
  `deco`); (3) exporting again **wrote over the earlier video and a cancel deleted it** → «name (2).mp4» (`free`); the web
  exporter's `platform.ts` save not checked; (4) HDR camera clips with an effect too bright while paused (`gl.ts` `VIA_2D`);
  (5) a jump to another HDR clip while paused could keep the old frame (`player.ts` `seeked`).
  **NEXT: Quitar fondo in video native, then Efectos IA (D15 / H7). His answers (18 Dec)**: first Quitar fondo, Efectos IA
  after it (they share the cutout); quality = fast while editing, better edges / hair when exporting; it must cut out
  **people, animals and objects** (today: people only). Not started. Today: `src/ai/segmenter.ts` (MediaPipe in the
  WebView) → `render.ts` (`removeBg` / `aiFx`) → `lib/aiEffects.ts` `drawAiFx`; one clip with either sends the WHOLE
  export to the web exporter (`unsupported()` in `nativeExport.ts`) and the preview to the web. Order: measure today on
  the S22 → research (official docs, open-source editors, free licences compatible with GPL-3.0) → propose the models
  with numbers → build → same frame-by-frame check as above.
- 18 Dec, evening — **HAND-OVER (superseded by the entry above). Silent stretches after an edit fixed (he found it: speed 0.5× → 1× on a
  «Mejorar voz · Potente» clip, first 10 s mute for good).** Cause: a late `mixClean` (main thread busy making players)
  deleted the next pass's mix file while it was being written; it was made again empty but for that pass, and the page
  still counted the earlier stretch as there. Now: `mixClean` is waited for, leaves files newer than its call and the
  ones being written (`mixWriting`); each mix keeps its own list of what its file holds (two can run at once);
  `mixFile` / `mixNative` fail instead of going on with a missing file (→ all mixed again). S22, test copy, 14 speed
  changes calm and in bursts: no lost stretch; final mix = the voice render sample by sample. Also: play waits up to
  1.2 s for native's first sound after an edit (`soundSoon`; it played the page's sound, without the voice effect, until
  the next pause), and with an AI voice effect the whole mix takes over while playing (one ~0.3 s stop); a play before
  the quick mix's stretch hands over as soon as the next has it (`mixFrom`, not tested by itself). Measured: native
  sound 0.5–2 s after play in 3 of 4 plays pressed 0.1–0.7 s after an edit, over ~1.6 s later in the other; voice not
  cached: 10.6 s. Test trick: copy a project's IndexedDB record under another id, delete it after.
- 18 Dec, afternoon — **HAND-OVER (superseded by the entry above). Part B: voice effects native (F5), installed and tried on the S22.**
  `VoiceFx.java` (plugin `voiceFx`): decode (`NativeMix.Source`) → 48 kHz → RNNoise 0.2 in C (`cpp/rnnoise/`, fetched
  at the first build, SHA-256 pinned; `shim/os_support.h` because the release lacks it) → GTCRN on ORT Java (Potente)
  → studio chain (port of voiceEnhance.ts) → `leo-vfx-*.f32` in the cache (400 MB, oldest out first), read by
  `NativeMix`. Used by `nativeMixPieces` for isolate / remove-voice / enhance / enhance-pro; files ≤ 10 min whole, longer
  in 60 s windows. The page's path stays as fallback (`orion.nativeVoice = '0'`, or native fails → engine log).
  **S22, 76.8 s of sound, first time (native vs page)**: Normal 3.3 vs 27.7 s, Aislar 2.2 vs 29.5 s, Quitar 2.3 vs
  30.9 s, Potente 9.6 s (page not timed here: its result was cached). **Sound vs the page** (RMS per 20 ms): Potente
  p95 0.45 dB (worst 3.84); the other three are NOT equal (p95 13.6 / 23.8 / 8.9 dB): the page's wasm is a later
  RNNoise commit (`70f1d256`) with another model. **His decision: keep the native one, don't match the page.** Not
  listened to by ear yet. **GTCRN engines (his B3)**: cpu 4.9 s, xnnpack 5.0 s, NNAPI ~148 s for the whole process →
  cpu; a real GPU path (ncnn + Vulkan) was not tried. 4 stretches in parallel: 6 → 4 s but p95 0.59 dB, dropped.
  Debug: `__leoVoiceAB(eps, mode)`; `orion.voiceEp` picks the engine. **Checked with the last build** («14 dic 21:30», Potente, `leo-vfx-*` wiped): editor usable at
  7.7 s, the improved voice in at ~12 s (`engineLog` empty); a play started before that keeps the page's ORIGINAL voice
  until the next pause. Export: 23 pieces mixed natively in 1.3 s with the cached voice, no fallback; the whole export
  took 27.5 s (245 overlay pictures drawn until 12.9 s; not compared with an earlier run of this project). **To do**:
  he listens to Normal / Aislar / Quitar; sources > 10 min (60 s windows) not tried. RNNoise's BSD notice for the C build must be checked in `public/licenses.json` (someone
  else's uncommitted change there). `native-engine.md` has an uncommitted change that isn't ours.
- 18 Dec, midday — **HAND-OVER (superseded by the entry above). Part A fixes in (A1 + A2 + A3, his answers above), built and checked on the S22.**
  (1) **Preview mix without PCM through the page** (`writeChunkedMix`): the old path wrote a whole-project scratch WAV
  natively, read ALL of it back into the page (55 MB for a 286 s project with songs), then sent chunks back in
  base64: a 2-chunk first pass took ~4 s, the whole mix 15 s. Now native mixes straight into the new live file (runs
  of neighbouring chunks in one call) and chunks already in the previous file are kept (`kept`): «15 dic 12:00» first
  part 0.9 s, whole 3.3 s (was 3.9 / 14.9 s); most projects 0.6–2.4 s. (2) **«Preparando tus clips» always checks**
  (`prepOverlay.ts`): a project prepared before shows the cover only if not ready after 400 ms; ready = copies done +
  first sound part (`nativePreview.soundStarted`); **cap 6.5 s + fast reveal ⇒ ≤ 8 s (his rule)**: opens measured
  2–3.5 s warm, ≤ 7.8 s cold. (3) **Parking** (`NativePreview.park`, plugin `previewPark`, page `parkSoon` on paused
  playhead moves / the stop at the end): play is a resume instead of a seek — starts 106–238 ms in every project (were
  60–450 ms); at the end it parks at 0. (4) **No reload when native would get the same** (`ensure`: same args + same
  clips / tracks / media files): a reload after open (media metadata written) dropped the mixed sound and the page
  played it. (5) **A change of speed starts a new preview unit** (`NativeExportPlugin`, seq mode): a speed change inside
  one sequence stalled 440–470 ms («11 dic 21:10» 0.44× → 1×), now 84 ms warm (221 ms on the very first play while the
  light copies of the new units are made). Start logs per player (`start unit / overlay: state … at N ms`, `play:
  resume / seek first`). Left: «18 dic 02:00» (3.7 s project) — a scripted replay after the end re-buffers ~1.5 s mid-play
  (page seek while playing?), not looked into; Mejorar voz projects' mix still 5 s (Part B). **Part B started, not
  built**: `VoiceFx.java` (decode → 48 kHz → RNNoise JNI → GTCRN on ORT Java cpu / xnnpack / nnapi → studio chain ported
  1:1 from voiceEnhance.ts → `leo-vfx-*.f32` cached), `Rnnoise.java`, `cpp/rnnoise_jni.c`; waiting for his OK to
  download rnnoise-0.2.tar.gz (xiph) for the C sources + model; then CMake target `leornnoise`, plugin method, JS
  `nativeMixPieces` calling it (keep `leo-vfx-` files: `dropFxFiles` must skip them), compare vs the web output.
- 18 Dec, night (3) — **HAND-OVER (superseded by the entry above). Preview measured on the S22 (debug build, 720 p), no code change yet.**
  `scripts/preview-check.mjs` now also prints the open wait (until `.prep-cover` is gone), fps per second (median /
  lowest, from the `LeoPreview` "frames in the last ~1 s" lines), cut first-frame times, transitions in view, battery
  °C, and `--heat 300` (one project, 10 s runs for 300 s + thermal status). Results, 15 projects × cold / warm:
  (1) **steady state is fine**: 30–32 fps for 30 fps footage at 720 p (the 15 fps project is a 0.5× clip), sound vs
  picture p95 10–35 ms, start 60–220 ms in most projects. (2) **heat is not a problem**: 5 min of a 4K source at 720 p,
  31 fps all along, thermal status 0, AP 29 °C at the end (so no 540 / 360 A/B run). Frame gaps of 59 ms (one late
  frame per second) showed in nearly every project only in the first pass (phone at 36–38 °C after many cold starts),
  34 ms when cool; 3/27 heat runs had one 92–108 ms gap. (3) **start > 300 ms**: «14 dic 21:30» (3 units, 1 overlay
  track, 1 transition, Mejorar voz) 339–453 ms every run; «11 dic 21:10» (speed clips, 26 media) 303–425 ms + a
  167 ms gap; and intermittent **1.6–2.0 s starts** on a warm play (3 of ~40 runs: «18 dic 02:00», «15 dic 16:34»,
  «9 dic 23:00»; «18 dic 02:00» fell to the web preview on that warm play). Cut first frames 50–80 ms (no freeze).
  (4) **open wait**: first open after the sound cache is cold 15–27 s for projects with long songs (286 + 246 s) or a
  big 89 s 2468×2160 file (mix 15–25 s), 3–7 s otherwise. (5) **bug**: when `orion.prepared` skips the cover, the
  native mix still takes 3 s (warm) to 10 s (Mejorar voz: the page renders `decodeWithFx` + base64 to `leo-fx-*`):
  playing in that time uses the page sound (waits, drift up to 1 s). Proposed fixes and Part B (Mejorar voz native)
  questions sent to him; **his answers (18 Dec night)**: Raw outputs in the shared notes folder of this session family.
  A1 (a) always check on open; when the hash says "prepared", show the cover only if not ready after ~300 ms.
  A2 (a) per-lane logs in NativePreview (start of each Lane's player, overlay lanes, units with transitions), measure,
  fix the 340–450 ms starts and the rare 1.6–2 s starts. A3: **his rule: no wait over 8 s for anything** — the cover
  must end ≤ 8 s: wait only for the first mix pass (`mixSound` already mixes 5 s around the playhead first, then 30 s,
  then all; `soundDone` = all) + copies, hard cap 8 s, the rest in the background. Native decode already reads only
  the 10 s blocks used (`NativeMix.Source.decode` seeks), so the 25 s of «15 dic 12:00» (songs 286 + 246 s, not
  gallery files?) is still unexplained: suspect `stageMedia` (blob → disk in base64) or the JS-mix fallback — a CDP
  console capture of that open was the next step (script `open-console.mjs` in the shared notes folder). B1 (a) whole
  Mejorar voz chain native (decode, RNNoise C, GTCRN ORT Java, studio chain in Java, writes what NativeMix reads),
  B2 (a) «Aislar voz» / «Quitar voz» native too, B3 (b) try GTCRN on the GPU too (expect CPU faster: 0.5 MB model,
  one frame at a time). Order: A first, then B. Nothing coded yet for these.
- 18 Dec, night (2) — **HAND-OVER (superseded by the entry above).** (1) **«Preparando tus clips» DONE**, he likes it: blur animated every
  frame (rAF easing towards the % ticks), `blur(16→0 px, curve (1-v)^1.4) saturate(.45→1) brightness(.62→1)` on
  `#root`, a radial vignette that lifts with the %, and NO box: white text + % with a text shadow and a 2 px accent
  line under it, fading out at 100 %. CDP check on the S22: blur on at 42 ms, editor at 50–59 ms (no sharp frame
  before), % never goes back (max jump 3 points/frame), sharp at ~4–4.7 s; page stalls up to ~0.8 s in the first
  1.5 s are the project load / JS sound mix, not the blur. (2) `orion.prepared` signature: in two CDP runs the same
  project gave the SAME signature and the 2nd open skipped the cover — not reproduced; debug code removed. If he sees
  it again, re-add a log of the signature. (3) **Clap test passed** (`scripts/mix-check.mjs --only "Proyecto 18 dic"`:
  lag 0, worst 0.35 dB, same length; native 20 ms warm vs JS 87 ms): **native mix is now ON by default**
  (`orion.nativeMix = '0'` turns it off; the JS mix stays as fallback when native refuses). **A/B listen done
  with him** (same clip, `orion.nativeMix` 0 vs 1): 2× native (Sonic) «much better», 0.5× fine → native approved.
  Native prep: ~6 s the first open (sound decoded into the cache), 2–3 s after (the rest is copies + load).
  **Decided NOT to remove** `preservesPitch` / WSOLA / the JS mix: they don't run on Android while native works,
  they are the computer / web path, the Android fallback when native refuses a clip, and `voiceChanger.ts` renders
  voice effects with WSOLA for native to read. Step 3 closed. Next native work: see the list below.
- 18 Dec, late night — **HAND-OVER (superseded by the entry above).**
  **Open now, in this order:**
  1. **«Preparando tus clips» (`src/lib/prepOverlay.ts`, called from `openProject` in `project.ts` BEFORE the project is
     put in the editor).** His final design (after trying a full-screen AiLoader and a background jobs pill): the
     editor shows at once but **blurred** (`#root` CSS `filter: blur(14px→0) brightness(.65→1)` tied to the %),
     with a pill «Preparando tus clips · N %» / «Mezclando el sonido · N %» on top (`.prep-cover`, styles.css, it
     also swallows taps); at 100 % sharp and usable. The % is smooth (100 ms ticks, never back, creeps while a step
     has no progress, runs to 100 % at the end). Progress = load 10 % + light copies 60 % (`copiesStatus` →
     `NativeCopies.status()`) + sound 30 % (`nativePreview.soundDone`). Gives up after 5 min. **State: code written,
     typecheck clean, committed as WIP, NOT yet built / tried on the S22** (before it: full-screen AiLoader
     version `7ef5a14`). To do: build, install, check on the S22 (no frame of the project sharp before the blur —
     `scripts`-style CDP check with requestAnimationFrame like in this session; the blur must not cost much GPU),
     show him.
  2. **Skip for an already-prepared project**: `orion.prepared` (id → hash of files + clip cuts, computed in
     `openProject`) — but on the S22 the hash still DIFFERED between two opens of the same untouched project, so it
     shows every time. Debug code in place: `console.info('[LeoPrep] …')` and `window.__leoPrepSig` (the signature
     string); a CDP run opening «Proyecto 13 dic 08:53» twice and diffing `__leoPrepSig` was running. Find what
     changes (probably a clip field or media size written by the open / save), fix the signature, remove the debug.
  3. **The wait is mostly the JS sound mix** (4–19 s per open; it also slows the page, the % nearly stops at 70–74 %).
     Turning the native mix on (`localStorage orion.nativeMix = '1'` today; make it the default) makes that step
     ~0.3–1 s warm. Blocked by the **clap test** (he postponed it): AAC priming — native places samples by timestamp
     (S22 camera audio starts ~41 ms in), the JS mix at 0. Record a clip clapping in front of the S22 camera, compare
     picture vs both WAVs (`scripts/mix-check.mjs`, debug build). Then: native mix on by default, remove
     `preservesPitch` / WSOLA / the JS mix on Android, listen A/B 0.5× / 2× (Sonic vs today's WSOLA).
  **Debug builds**: set `"webContentsDebuggingEnabled": true` in `capacitor.config.json` android section only for
  that build (restore it after), `vite build && cap sync android && gradlew assembleRelease`, `adb install -r` (never
  uninstall). Don't run `npm run android:release` blindly: it regenerates `public/licenses.json`, which has someone
  else's uncommitted change. Other uncommitted files that are NOT ours: `src/lib/pointer.ts`, `src/mobile/*`,
  `.codex-attachments/` — never commit them. Phone over wireless adb `192.168.1.129:<port he gives>` (last 39905).
- 18 Dec: phone preview at **720 p** (`c4b1308`): native preview short side 540 → 720, phone drag pictures 854 →
  1280 wide (his choice). Not yet measured for smoothness / heat.
- 18 Dec, later: **steps 3–4 in, still behind `orion.nativeMix`** (commit after `a5a4e3b`). `NativeMix.Source` keeps
  each source's decoded sound in 10 s blocks in the cache (`leo-np-*`, 600 MB, placed by timestamp); speed ≠ 1 goes
  through Sonic (pitch 1, or = speed with «Cambiar tono»); voice effects / Mejorar voz are rendered by the page
  (`decodeWithFx`) to `leo-fx-*.f32` and read by native; preview chunks (`writeChunkedMix`) come from one native call
  per changed chunk into `leo-pchunks.wav` (JS mix if it refuses). S22, 60 s per project: **warm native 0.1–1.0 s vs JS
  0.3–1.6 s**, cold 3–11 s (whole 4K file read once); speed projects and a 21-piece Mejorar voz project now native
  (1.46 dB); remaining differences = clip-start AAC offset (clap test, his call: later) and Sonic vs WSOLA (listen
  A/B 0.5× / 2×). Not done: turning it on by default, then removing `preservesPitch` / WSOLA / the JS mix on Android;
  first-time (cold) speed.
- 18 Dec, night: **phase 5 (native mix) — steps 0–2 done, native mix OFF by default** (`localStorage 'orion.nativeMix' = '1'`
  turns it on). Step 0: `audioMix.ts` does only volume (0–2), fades, volume keys, mute / hidden, compound clips, voice
  effects (`decodeWithFx`) and speed (WSOLA or «Cambiar tono»): no pan, ducking or music fades; Media3 reference:
  `SonicAudioProcessor` is public (`@UnstableApi`) with `setSpeed` / `setPitch` / `setOutputSampleRateHz`;
  `EditedMediaItem.Builder.setSpeed(SpeedProvider)` = `SpeedParameters(provider, false)`, the pitch-keeping overload is
  `@ExperimentalApi` (developer.android.com/reference/androidx/media3/common/audio/SonicAudioProcessor,
  …/transformer/EditedMediaItem.Builder). Step 1 (`c038d48`): `MixGain.java` = `wireGain` (timeline.ts); volume keys
  go native **sampled every 20 ms** (as the JS mix used them), so no keyframe / easing code in Java; shared vectors
  `tests/vectors/mixGain.json` (vitest + `MixGainTest`, both pass). Step 2 (`a5a4e3b`): `NativeMix.java` (plugin
  `mixNative`): MediaExtractor + MediaCodec per piece, streamed in 10 s windows, Sonic already wired for speed / pitch /
  sample rate (step 3 = let JS send pieces with speed ≠ 1: `nativeMixPieces` refuses them today, and voice effects).
  `scripts/mix-check.mjs` (debug build) compares native vs JS per project (worst RMS per 20 ms, length, lag, time).
  **S22 results (60 s per project)**: length equal to the sample everywhere; 2 projects OK (0.21 / 0.46 dB, lag 0).
  **Open problem 1 — AAC priming / start offset:** the S22 camera's AAC (encoder-delay 2112) decodes with the priming
  already removed and the first buffer stamped ~41 ms (other files 14 ms, 201 ms); native places samples by timestamp
  (silence before), the JS mix puts the first decoded sample at source 0 → up to 41 ms apart at every clip start; one
  project shows native 2041 samples LATER, another 678. **Which is right must be settled with the clap test** (record a
  clip clapping in front of the S22 camera, check picture vs both WAVs) before turning native on. **Open problem 2 —
  time:** cold both read the whole 4K file (JS 12.0 s vs native 10.5 s for 60 s, hot phone); warm JS uses its PCM disk
  cache (`audioPieceDisk.ts`) → 1.4–2 s vs native 5–10 s: native needs its own decoded-PCM cache (or read JS's
  `leo-ap-*.pcm` pieces). Problem 3: «Proyecto 10 dic 19:08» `content://media/...` fails in MediaExtractor even
  through a file descriptor (JS falls back). Steps 3–4 (Sonic in use, preview chunks from NativeMix, `preservesPitch` /
  WSOLA gone) not started.
- 17 Dec, night: **phase 5 (native sound) — proposal, waiting for his OK; no code yet.** His choices: mix + Mejorar voz
  (voice effects stay JS, their rendered output feeds the mix); one speed-with-pitch method for preview and export.
  Read in Media3 1.11.1 source: `DefaultAudioMixer` has only a fixed volume per source; `GainProcessor` gives gain over time
  but 0..1 (Leo goes to 2); `EditedMediaItem.setSpeed(SpeedProvider)` changes pitch (keeping it is the `@ExperimentalApi`
  `SpeedParameters(provider, true)`); `SonicAudioProcessor.setSpeed/setPitch` are public («Cambiar tono»: pitch = speed or 1).
  GTCRN runs in `voice.worker.ts` on onnxruntime-web (1 thread), not through `ortSession.ts createSession` (native ORT on
  Android via `NativeAiPlugin.java`). Proposed order: 1 GTCRN through native ORT (one batch call) · 2 RNNoise in C (NDK,
  BSD) · 3 `envelopeGain`/`leafGain` in Java with shared test vectors · 4 own Java mixer (`NativeMix`) for export, 1x
  clips, JS fallback · 5 Sonic speed / pitch in it · 6 preview chunks from it, `preservesPitch` / WSOLA gone on Android ·
  7 JS fallback removed. Checks: RMS per 20 ms ≤ 0.5 dB vs today's WAV, length to the sample, clap lip-sync, time vs
  today (mix 2.7-4.4 s, Mejorar voz ~60 s first run). Not verified yet: official docs online, open-source editors, every
  feature of `audioMix.ts` (pan? ducking?) — check before step 4.
- 17 Dec: **decision — all preview sound goes native (one clock).** Research he did (Media3 docs / blog, see below):
  editors on Android play picture + sound in ONE player whose clock is the audio (AudioTrack timestamps); the
  video follows it. Our page `<audio>` + native picture = two clocks, so every sync trick (seeks, rate nudges,
  learnt start delays) stops at ~10-50 ms typical with random 50-190 ms starts. The WebView keeps owning the
  project (sends the timeline), native owns playback + clock and reports the time. Sources: Media3 1.8 / 1.9 /
  1.11 "what's new" posts on android-developers.googleblog.com (CompositionPlayer experimental since 1.9,
  `EditedMediaItem.setSpeed(SpeedProvider)` since 1.9, audio gaps in CompositionPlayer since 1.8), scrubbing
  docs developer.android.com/media/media3/exoplayer/scrubbing, androidx/media `demos/composition`.
  - Done: **Media3 1.8.0 → 1.11.1** (commit "Media3 1.8.0 → 1.11.1…"); CompositionPlayer 1.11 refuses the old
    `SpeedChangeEffect` + `SpeedChangingAudioProcessor` → `eb.setSpeed(constantSpeed(speed))` (preview + export;
    **export not re-checked yet on the S22 — do one native export with a sped-up clip**). With 1.11 and the
    current two-alternating-players design: start ~230-320 ms (was ~200), cut gaps 50-184 ms (photos 100-125).
    Re-checked 17 Dec on the S22: native export with a clip at 2× (720p) → native, right length, picture = source at
    2× (diff 1.6-1.9 vs 23-46 at 1×), sound present.
  - **Step 1 done (commit `ab2ff0a`): preview sound = the export's mix, native.** `writePreviewMix` (nativeExport.ts,
    `leo-pmix-<stamp>.wav` in the cache, older ones deleted) is written in the background after each load
    (`nativePreview.mixSound`; play doesn't wait for it) and handed over while paused (`previewAudio` →
    `NativePreview.setAudio`, players made again). Each main unit's CompositionPlayer gets its span of the mix as an
    audio-only sequence (`withMix`); the hidden next unit is silent (`setVolume(0)`) until its cut. With the mix the
    clock is the player's position (`timeNow` → `picTime`). Page: `sync` releases every media element while
    `nativePreview.nativeSound`; `prepSound` / `soundReady` skipped. Until the mix exists (or if it fails) the old
    `<audio>` path plays (kept as fallback). Measured: `measureAv` (frame on screen vs player position) in the
    1 s log + `av` in `previewTime`; preview-check: drift = that, limit 33 ms, "texts" = page clock vs native.
    S22 results (preview-check, 13 projects): **sound vs picture p95 6-16 ms on every project without cuts inside
    the 10 s; texts 4-10 ms**. Fails left: cut gaps 75-595 ms with drift 47-277 ms at cuts (11 dic 21:10, 14 dic
    21:30, 15 dic 12:00, 13 dic 08:53, 15 dic 16:34) → step 2; cold start 330-430 ms on some; **mix time**:
    0.2-12.5 s (12 dic 00:21 / 15 dic 11:52 ~11-12 s) → a play within that after opening uses the page sound.
    Ideas: mix the window at the playhead first, keep the mix per project across sessions.
  - **Step 2 tried (commit `01f924e`): one CompositionPlayer per run of pieces.** Measured on the S22 (Media3
    1.11.1): a sequence still stalls **100-400 ms at a cut between two videos** (it opens the next decoder only
    then; «15 dic 16:26» went from 34 to 108-181 ms gaps, «11 dic 21:10» 385-470 ms), worse than the two
    alternating players (50-180 ms). Between photos one sequence is seamless. So the default is now
    `pvunits=photos`: runs of photos = one unit, each video its own unit (alternating players as before);
    `setprop debug.leo.tune pvunits=seq|piece` to compare. Overlays stay separate players. Result (preview-check,
    13 projects): 8 smooth projects (warm), sound vs picture p95 6-16 ms wherever the native sound is on; left:
    gaps at video cuts (77-500 ms on «11 dic», «13 dic», «14 dic 21:30», «15 dic 12:00», «15 dic 16:34»), first
    play after opening on the page sound while the mix is being made. Next idea for the cuts: ExoPlayer-level
    pre-warming isn't exposed by CompositionPlayer 1.11; keep the next unit's player started (silent) a bit
    longer before its cut, or decode lower-resolution proxies.
  - **Step 3 tried: native scrubbing with `setScrubbingModeEnabled` on 1.11** (`NativePreview.scrub` sets it on
    every lane; `player.beginScrub` activates native when `nativePreview.ready`). S22, 3 s drag over 6 s
    (~115 positions a second): **1-9 pictures a second**, gaps up to 0.4 s, a player failure on «14 dic 21:30».
    Far below the web scrub decoder + cache → **off by default**, opt-in `localStorage['orion.nativeScrub'] = '1'`
    to try again with a later Media3. Test: `/tmp/scrub17.js` (CDP, `__PROJ__` = project name; needs
    `orion.debug=1`), logcat `LeoPreview: scrub:` lines.
  - **Research (his, 17 Dec, via Claude) + what was tried after it:**
    - Cut gaps = a **known Media3 1.11.1 bug**: the next clip is pre-warmed into a BufferingVideoSink that is only
      connected to the frame processor at the cut (androidx/media PR #3476, closed unmerged; Google tracks it
      internally, ref 522758674; the maintainer said a local patch is fine). `PreloadConfiguration` /
      `DefaultPreloadManager` are ExoPlayer-only. CompositionPlayer officially supports 1 video + 1 audio sequence.
    - Done: `setPerStreamMediaProgressionEnabled(true)` (commit after `86c2ef6`; safe per the Media3 team, fixes
      #3453 stalls at 2× cuts). Cut gaps about the same.
    - Tried **Media3 1.12.0-rc01** (needs compileSdk 37: platform installed as `android-37.0`, AGP 8.13 needs a
      `android-37` symlink; API changes: `experimentalSetForceVideoTrack` gone → `Builder(ImmutableSet.of(
      C.TRACK_TYPE_VIDEO))`, `setPerStreamMediaProgressionEnabled` gone). S22: cuts **not better** (photos mode
      108-284 ms, one sequence 114-364 ms) → reverted to 1.11.1.
    - Scrubbing: CompositionPlayer has no `scrubbingModeParameters` (checked with javap) → the fractional seek
      tolerance the docs recommend can't be set; keep the web scrub; low-res short-GOP proxies are the other lever.
    - Next options for the cuts (his rule: keep looking for a better wheel): (a) build Media3 from source with the
      PR #3476 patch; (b) read Videomator (F-Droid, one AudioTrack clock) / NovaCut — Leo is GPL-3.0, so GPL
      code is usable with attribution; (c) ExoPlayer playlist with `experimentalSetEnableMediaCodecVideoRendererPrewarming`
      for the main track + one time-indexed GlEffect for per-clip effects (music would need its own mixing).
    - (a) tried: `~/src/media` (tag 1.11.1) + PR #3476 ported by hand (3 hunks rejected, ported; `MediaSource.@Nullable`
      → `@Nullable MediaSource.`), `lib-transformer` AAR used in Leo with the other modules from Maven 1.11.1
      (patch + AAR kept in `~/src/leo-media3/`). **No picture at all** on the S22 — and the same with an UNPATCHED
      self-built transformer AAR, so the mix of a source-built module with Maven modules is what breaks (probably
      needs every Media3 module built from the same source, e.g. `core_settings.gradle` module substitution).
      Reverted to Maven 1.11.1. To retry: include Media3's modules as local Gradle projects, not one AAR.
    - **(a) done right (commit `2849f2e`)**: Media3's official "depend locally" (`includeMedia3`) needs Gradle 9.1
      / AGP 9 (Capacitor is on 8.x), so instead every module is built from `~/src/media` (tag 1.11.1 + the PR #3476
      port, `releaseVersion = "1.11.1-leo"` in `gradle/libs.versions.toml`) and published to a local Maven repo:
      `cd ~/src/media && JAVA_HOME=/opt/homebrew/opt/openjdk@21 ./gradlew -PmavenRepo=$HOME/src/leo-media3/repo
      :lib-{common,effect,transformer,exoplayer,container,decoder,datasource,extractor,muxer,database}:publishReleasePublicationToMavenRepository -x lint`.
      Leo uses it when `~/src/leo-media3/repo` has it (android/build.gradle + app/build.gradle; else Maven
      1.11.1, and `R.bool.media3_patched` false). Patch kept in `tools/media3/media3-1.11.1-leo.patch`.
      **Picture works** (all modules from one source). S22, preview-check, one sequence (`pvunits=seq`) vs photos
      mode, both patched: 13 dic 08:53 **34-62 ms** vs 109-125; 14 dic 21:30 120-506 vs 201-421; 15 dic 16:26 34
      vs 34; 11 dic 21:10 132-448 vs 101-802; 15 dic 12:00 101-298 vs 119-265 (one "error from player 1" once in
      seq). → `seq` is the default when patched. Left: some cuts still 100-500 ms (11 dic, 14 dic 21:30, 15 dic
      12:00), start 370-450 ms with one sequence. Next: (c) ExoPlayer with renderer prewarming, or study why
      those projects still stall (logcat per cut).
    - **Preview proxies tried and dropped (17 Dec, not committed).** Hypothesis: the stalls left are cuts INTO a
      file (decode from the keyframe before). Built native proxies (Transformer, 540 p short side, keyframe every
      0.25 s, no sound; used by the preview only) for videos with a piece starting > 0.3 s in. S22: the preview
      did decode the 540 p copies, but gaps unchanged (14 dic 21:30 134-782, 11 dic 100-210, 15 dic 12:00 233-288)
      → keyframes are NOT the cause. What the logs show: 15 dic 12:00 = 7 pieces of 0.26-0.84 s of one file in
      2.8 s, main track only + music; the stall is a fixed cost per new item in a CompositionPlayer sequence
      (codec flush / re-open per item). Next: option (c), ExoPlayer playlist of clipped items of the same file
      (it can reuse the codec between items with the same format) + renderer prewarming.
    - **Option (c) measured, dropped (17 Dec, debug methods not committed).** His research (Claude): no Media3
      player promises seamless 0.2-1 s pieces today; suggested proxy with very short GOP + ExoPlayer + prewarming.
      S22, 15 dic 12:00's 7 pieces played by a plain ExoPlayer (clipped items, offscreen ImageReader PRIVATE
      surface, gap per item change): no prewarm 140-391 ms; prewarm 59-281; prewarm + 540 p proxy with a keyframe
      every 0.1 s 54-165; every 0.25 s 51-158. → **every item change costs ~120-160 ms in ExoPlayer too**, whatever
      the keyframes. Idea left (his decision pending): a **render cache** — natively render the main track (or the
      stretches with short pieces) into ONE continuous 540 p file in the background after an edit (Transformer
      ~10× real time on the S22: a 25 s proxy took 2.2 s) and play that single file (no item changes = no stalls),
      as Premiere / DaVinci render previews; the live path plays until it is ready.
    - **Research 2 (17 Dec, read in Media3 1.11.1's source, then measured: next item): why every item change costs.**
      A clipped item whose start isn't declared a key frame reports an "initial discontinuity"
      (`ClippingMediaPeriod.shouldKeepInitialDiscontinuity`): the renderer plays out, is disabled and enabled again
      (same with per-stream progression: `FLAG_HAS_PREROLL` in `ExoPlayerImplInternal.updateRendererForTransition`).
      `ClippingConfiguration.Builder.setStartsAtKeyFrame(true)` turns it off and the codec goes on across items of the
      same format (androidx/media #1744, google/ExoPlayer #5501: seamless when the clip really starts on a key frame).
      **Our proxy tests never set it** (`exoTest`, `NativePreview`), so short GOPs could not help. With pre-warming on,
      two renderers alternate anyway and the one left is `reset()` = codec released, so a new decoder per item
      (`RendererHolder.maybeResetRenderer`). Also `DefaultVideoFrameProcessor.configure` rebuilds the shader programs at
      every item whose effect list isn't `equals()` to the last one (Leo's effects have no `equals`).
      Next test: `exoTest` with an all-key-frame proxy (`setiFrameIntervalSeconds(0)`; check it was honoured), starts in
      µs on real key-frame times, `setStartsAtKeyFrame(true)`, pre-warming OFF. If cuts are < 50 ms: same in
      CompositionPlayer (`setVideoPrewarmingEnabled` is package-private: open it in our patch; PR #3476's author saw a
      12-item playback hang with it off, so test long sequences) + one effect list for all items. Else: render cache.
    - **Measured on the S22 (17 Dec): it works, a cut costs nothing.** `exoTest` (debug method: every frame's release and
      on-screen time), 540 p all-key-frame copy (`gop` 0 honoured: 714 of 714 key frames; 25 s of video = 2.7 s to make,
      24 MB at 8 Mb/s), `setStartsAtKeyFrame(true)`, pre-warming off (reflection), offscreen surface, project «15 dic 12:00»:
      ExoPlayer 301-410 ms → 72-92; CompositionPlayer as today 92-350 ms and frames lost → every frame (535 of 535),
      also with the WAV mix. 60 pieces of 0.2-0.7 s: today 345 ms, 64 gaps > 50 → ≤ 84 ms, 2-12 gaps, no hang, 4 runs.
      The ~84 ms left are NOT cuts: one uncut 18 s piece has them too in some runs, none in others (not the source's
      timestamps either; cause unknown). One effect list or one per piece: same here (only Presentation tried; Leo's
      shaders not). The flag matters: same copy without it 127-142 ms (ExoPlayer). Starts move ≤ 12 ms (half a frame).
      Not tried: pieces of several files, speed ≠ 1, Leo's effects, the visible preview. **Next: put it in the preview**
      (copies made in the background after import, `setVideoPrewarmingEnabled` opened in our Media3 patch, originals
      until the copy is ready). Trap: `PluginCall.getDouble` / `getLong` give the default for whole JS numbers.
    - The mix WAV fix (sizes read with `optDouble`; header said 0 bytes) checked on the S22: picture moves, sound vs
      picture p95 12-16 ms. Render cache with the mix also plays (one 75 ms gap warm); off by default (`render=1`).
    - **In the preview (17 Dec, `NativeCopies.java`, not committed yet).** After a load of a project with ≥ 2 video pieces
      on the main track, the videos get a light copy in the background: 540 p (720 when shown larger, `copySide`), every
      frame a key frame, SDR, no sound; `cacheDir/render/k-*.mp4` + `.idx` (frame times). Sources ≤ 30 s whole, longer
      ones only the used ranges (± 2 s, joined when < 10 s apart); skipped over 10 min in total or < 1.5 GB free; cap
      1.5 GB, oldest out; Configuración › Espacio shows / clears them. Originals until ALL are ready, then the main
      track is rebuilt while paused (`rebuildPreview` → `NativePreview.swap`, same mix). `yield()` puts a copy off when play starts
      (a third time it goes on to its end), `kick()` at pause; an export stops them. `Lane.load` turns pre-warming
      off only when every video in the sequence is a copy (`keyed`; reflection on `setVideoPrewarmingEnabled`).
      Paused and scrubbing the WEB draws the picture from the original, so only playback is at 540 / 720 p.
      `setprop debug.leo.tune copies=0` plays the originals, for comparing.
      S22, preview-check, longest gap originals → copies (warm): 15 dic 12:00 109-128 → 59 ms (one run of 5: 114);
      11 dic 21:10 425 → 121; 13 dic 08:53 46 → 34-35 (cold + warm all OK); 14 dic 21:30 134-150 → 117-134, but its 20-clip
      run itself 50-150 → 33-34 except its first second. Warm start: 15 dic 418-439 → 214-253. Runs vary; 1-5 each.
      Copy speed: 7.5 s for 26 s, 11.6 s for 40 s, 13 s for 11 dic's three ranges. Picture compared by screenshot
      on 2 projects: same framing and colour.
    - **Everything from copies + preview at 540 p (17 Dec, his choice: smooth before sharp, not under ~500 px).** Transitions'
      two sides and overlay tracks use copies too, and projects with one video (any use of a video, up to 10 min in total);
      the native preview renders at 540 px of short side (360 with the low quality pref), was 1280 long.
      Whole mix arriving mid-play: it waits for the pause or the end of what the quick mix covers (`until`, sent by the
      page); then `handOver` gets the same unit ready on the other lane and swaps (S22: at 36 s, no gap > 50 ms).
      S22, 2 cold + 2 warm each, longest gap: 15 dic 12:00 59 in all 4 (cold was 202-232); 14 dic 21:30 142-167 (cold was
      321-624), only at transition → next unit, its 20-clip run 33-34 (one 100); 13 dic 08:53 33-35, all OK; 11 dic 21:10
      84-100, mostly slow motion's own rate. Start 171-301 ms, 11 dic 262-443. Clearing the copies while a project is
      open: checked, the originals play on.
    - **Transition ↔ next unit: no freeze left (17 Dec, evening).** The next lane started in time, but the swap waited for the
      player's position (the sound's), which slows down at a unit's end: ~50 ms late with the last picture frozen, then
      ~110 ms of the next unit skipped. Now the swap goes by real time from the early start (`swapAt`). The log also
      counted frames of the hidden lane that were already seen after the swap as missing: `swapLanes` counts what is seen;
      each change logs its frames (`unit change at … S = on screen, h = hidden, unit, time@ms`). S22, 14 dic 21:30: both
      changes 33 ms apart in 12 plays; longest gap 34 ms in 7 of the last 8 (100 in one, at ~7 s: not a transition).
    - Bug of the first `until` version, fixed: the page deleted the mix file the player still used while a newer one waited
      → "error from player 1", web preview. Native deletes them now (`mixClean`, `mixesInUse`).
    - Heat matters when measuring: at 36 °C (Thermal Status 1) starts took 310-490 ms, at 33-34 °C 269-287.
    - **Slow player release after opening: fixed (17 Dec, night).** Not the overlay: in 8 of 8 app openings (14 dic 21:30) the
      first mix arrived while the GL thread was still in the first `glDrawArrays` of Leo's colour shader (the driver compiles
      it there); `release()` waits for that thread, on the main thread: the page froze 370-870 ms. `setAudio` now waits for
      the lane's first frame (`waiting`; or play, or 4 s). S22: none > 150 ms in 11 openings (a slower one is logged:
      "took N ms to let go"); start 251-366 ms (4 of 6 plays <= 300) at 32 °C. An edit that loads again while a NEW shader compiles could
      still wait the same way (not seen, not tried).
    - **Timeline ahead of picture and sound in short units: fixed (17 Dec, night).** Picture and sound were together;
      `CompositionPlayer.getCurrentPosition` is the MAX of its sequences' positions, and the mix's piece, once read to its end
      (short units: at once), goes on with a free clock 40-170 ms ahead. Leo's time, the texts and the unit changes followed
      it (each unit lost its last 1-4 frames). `Lane.local()` now reads the first sequence's player (`leadOf`, by
      reflection: private in Media3). Swap 24 ms before the unit's end. S22, A/B in one build, 14 dic 21:30, 3 cold + 3 warm
      each: drift p95 62-104 → 12-18 ms; final build 13-20. Longest gap there 34-42 in 6 of 12 plays, 95-185 in the other 6.
    - Trap: one run came out terrible everywhere (starts to 1.8 s, gaps to 1.7 s) with the same code that measured fine later: the
      phone was busy. Compare only A/B, alternating, cool phone (the battery passes 36 °C after ~5 min of runs).
    - Left: (1) start of 14 dic 21:30 345-559 ms (its unit 0 is loaded at play: the player waits at another unit; preload
      the unit at the play position); (2) isolated gaps ~100 ms, cause unknown; (3) preview-check counts slow motion
      as gaps. Not tried: export while copies are made; by ear.
    - Render cache, found reading it: with `pvunits=seq` (default when patched) the whole run of pieces is ONE unit / key,
      so any edit renders everything again; cut it in fixed pieces of time instead.
  - Preview sound, quick first mix: long projects   - Preview sound, a WAV with only the 20 s from the playhead
    mixed (rest silence), then the whole one; native swaps the mix in while playing (`setAudio` keeps playing).
    S22: «12 dic 00:21» now plays native sound on the first play; «15 dic 11:52» / «12:45» still not ready in the
    3.5 s the check waits (the slow part is decoding the clips' audio, `decodeWithFx`: caching it is the next lever).
  - Decoded-audio cache (`media.ts decodeAudioRange`): ranges ≤ 60 s come from 10 s decoded pieces per file, kept in
    memory up to ~160 MB (LRU); the WebAudio fallback decodes a whole file once per file (it was once per call).
    S22 («15 dic 11:52»): first mix 12.2 s (unchanged: it still decodes everything), **re-mix after an edit 3.5 s**.
    Disk layer (`audioPieceDisk.ts`, Android only): every decoded piece is also kept as 16-bit PCM in the app's cache
    (`leo-ap-<name hash>_<size>-<piece>-<rate>-<ch>.pcm`, oldest out past ~600 MB). S22, first mix after reopening
    the app: «15 dic 11:52» 14.2 → **3.9 s**, «12 dic 00:21» 11.3 → **2.9 s** (re-mix after an edit 2.6-3.9 s).
    Trap found: a background job that runs `adb` / `node` without `< /dev/null` gets stopped (SIGTTIN) and stale
    `gradlew` clients block the next build; `pkill -9 -f gradle-wrapper.jar` before building again.
  - **Mix in 5 s chunks, only changed ones re-mixed (commit `c2ef1ba`, his ask 17 Dec).** `writeChunkedMix`
    (nativeExport.ts): each 5 s chunk has a signature (the audible leaves in it, times relative to the chunk); a
    chunk with the same signature is reused from `nativePreview.mixChunks` (≤ 160 MB). One file
    `leo-pmix-live.wav` is patched in place (`NativeExportPlugin.mixFile` / `mixWrite`, RandomAccessFile): only
    chunks that differ from what it holds are written. Passes: 5 s from the playhead → 30 s ahead (projects > 60 s)
    → all; stops early when every chunk is there. S22: 15 dic 11:52 (118 s) after reopening: playhead 5 s ready in
    0.5 s, all in 3.8 s; editing its only clip's volume: 0.1 s / 2.8 s. 14 dic 21:30 (58 clips): editing one 2 s
    clip: 39 ms / **178 ms all**. (The native reload after an edit adds ~1.3 s before the mix starts.) Measured with
    `/tmp/mixcheck.mjs` (CDP, debug-enabled build; console lines `sound part mixed` / `mix file: n of m chunks`).
    Not checked by ear yet. Moving a clip on the main track shifts every later chunk (all re-mixed: same as before).
  - Page-sound sync (kept until native sound replaces it, `player.ts`): speed pull ±1.5 % (3 % in a sound's first
    3 s, 4 % past 80 ms), changed as rarely as possible (each change loses 20-40 ms on Android); jumps only past
    0.25 s; start delay learnt per file (`orion.audioStartLeads2`, cold vs `pre:` pre-rolled, learnt at 0.28 s,
    capped 0.25 s). S22: typical 8-18 ms, 2 of 6 plays start ~100 ms off and take ~3 s to settle.
  - **Next (in this order, each tried on the S22, own commit):**
    1. ~~Preview sound = the export's mix~~ (done, above). Original plan: `writeMix` (nativeExport.ts) already writes the whole timeline's sound
       (music, volumes, fades, voice effects) as `leo-mix.wav`; the export hands it as `audio` to
       `NativeExportPlugin.run` (`audioPath`, ignored when `preview`). Plan: for the preview, write the mix (in the
       background after an edit, like `preloadNative`), give it to the native preview as one audio-only
       EditedMediaItemSequence in the units' / a single composition, unmute it, stop all `<audio>` while native
       plays (player.ts `sync`). Watch: mix time on long projects, re-mix only the edited window if needed.
    2. One CompositionPlayer for the whole main track (all clips in one sequence + overlays as sequences +
       the mix) instead of two alternating players → should remove the 50-184 ms cut gaps (in 1.8 a multi-part
       composition froze the overlay picture: re-test on 1.11).
    3. Scrubbing with `setScrubbingModeEnabled` again on 1.11 (on 1.8 it gave too few pictures).
  - Measuring: `scripts/preview-check.mjs` (whole check, prints the engineLog reason when not native) and
    `/tmp/drift.sh` + `/tmp/drift.js` (sound drift, first 2 s and 8 s, 3 plays × 2 projects). The S22 is on
    wireless adb (`192.168.1.129:<port>`, he gives the port; he allows opening Leo on it). The emulator
    (`emulator-5554`, `-gpu host`) is useless for sync / fps (software decoding: seconds of drift).
- 16 Dec, afternoon: **no web preview on the phone** (his rule: "si va lento, no lo quiero"). Play waits for the
  native load + sound data (`player.play` → `startPlay`, `soundReady`; a pause meanwhile drops it via `playToken`);
  before, a play not loaded within 0.25 s stayed web to the end. Reasons found with `preview-check` (it prints the
  engineLog reason) and fixed: videos deleted from the gallery → removed from the project quietly
  (`relinkFromGallery`: only gallery uris that still exist are relinked; no banner / toast on the phone; the quick
  system-picker flash was the file input asked for a uri that no longer exists); a stale `sourceUri` whose file the
  project keeps → Java refuses `source missing: <uri>`, the page drops the link (or the media if no copy) and loads
  again in the same `ensure`; Leo-made videos (combined, smooth slow) were never staged for the preview (the export's
  eligibility check ran first: `stageForNative(..., preview=true)` skips it); a photo-only project never "moved"
  (photos send no new frames: the clock also starts when the player position advances); a clip past a moved
  compound's edge is shown unclipped in the preview (`previewing` flag in nativeExport); a missing-on-the-web media
  with a gallery uri is fine natively. Sound: stuck loading → put back at once when it has data (`natStalled`); a
  prepared `<audio>` is handed only to `<audio>` slots (two clips of one file fought over it, ~177 waits). Tried
  LEAD 0.2 at cuts: worse (gaps up to 550 ms), back to 0.12. Left: cut gaps 75-250 ms («15 dic 12:00», «11 dic»,
  «14 dic 21:30»), drift ~50-100 ms on first plays, «16 dic 08:52» one sound up to 580 ms at start.
- 16 Dec: **native preview, "smooth" defined and measured** (his ask). `scripts/preview-check.mjs` (S22 over adb,
  `ANDROID_SERIAL=192.168.1.129:<port> node scripts/preview-check.mjs [--only name] [--secs 10]`) plays every video
  project cold + warm and checks: picture moving ≤ 300 ms after play, no frame gap > 50 ms (logcat `LeoPreview`
  lines; the first report after play is left out, it counts the pause), never back to the web, no `waiting` /
  `stalled` of the sound while playing, sound drift ≤ 40 ms (95 %, page hook `__leoSync()`), ≤ 1 sync jump.
  - Found + fixed: (1) every sync jump of an `<audio>` on Android makes it wait for data (100-600 ms of silence) →
    jumps only for a lasting drift > 0.25 s (or > 0.6 s), ≥ 3 s apart; (2) the video clips' sound `<audio>` was made
    only when play was pressed (started ~0.3 s late, then waited) → `prepSound()` makes and buffers them while
    paused (`readySound`, by file); (3) an `<audio>` starts ~0.1-0.25 s after `play()` while the clock runs (steady
    165-190 ms behind) → started that much ahead, learnt per media file (`orion.audioStartLeads`): ±30 ms by the
    3rd play. Also: a source deleted from the gallery is refused at load (web at once instead of a 4 s wait),
    native views released when leaving the editor (a frame showed behind the project list), cover from the main
    track, filmstrip of rotated phone videos no longer squashed (mediabunny's display size already has the rotation).
  - Still failing: projects whose video is gone from the gallery play on the web («Proyecto 10 dic», «11 dic»,
    «16 dic 08:52» warm), «15 dic 16:34» never moves natively, gaps 52-125 ms at some cuts («14 dic 21:30»), the
    first play of a file is still ~70-190 ms off until learnt. Phone timeline (16 Dec): main track on top, one row
    per kind, unfolded kind scrolls vertically, panels / a kind's tracks pull up over the preview (never shrink it).
- 15 Dec, evening: **phase 2 begun** (emulator only, his phone is away).
  - `src/lib/engineLog.ts` = the one register: `noteEngine(area, engine, reason)`, last 50 in localStorage
    `orion.engineLog`, nothing shown to the user. Export notes go there (not eligible / native failed).
  - D14 Estabilizador native (`StabilizePass.java`, per-frame `stab` / `stabFps` from `nativeExport.ts sampleStab`):
    same frames as the web exporter, 37.5 dB mean / 33.3 dB min on a still textured clip with synthetic shake.
  - Fixed (old bug): `plan()` gave the 2nd half of a clip cut in two parts `off` = key frame time instead of its first
    shown frame → keyframes / animations / stab one frame late there (`firstFrameFrom`, commit `2ebc288`).
  - Test kit: a still textured video in the emulator gallery (`/sdcard/Movies/still6.mp4`), project «Proyecto 13 dic
    10:27» edited in IndexedDB (synthetic `stab.data`); native vs `orion.nativeExport=0` export, PSNR per frame.
    Traps: a media marked `stored` keeps its old blob (delete `blobs/<project>:<media>`); keep CDP calls short.
  - D6 the 8 animations native (commit `3a3c7a2`): `sampleAnimFx` sends `am` = [blur px at 1920 (+ Desenfocar), wipe
    l, t, r, b, iris] per output frame; `AnimMaskPass` clips the cropped, stabilised picture before the flip (the canvas
    clips in the flipped space); `BlurPass` ×2 (horizontal, vertical; premultiplied like the canvas, straight alpha out,
    σ per frame) also replaces Media3's fixed `GaussianBlur` for «Desenfocar»; a piece with either forces the background
    pass. `NO_NATIVE_ANIM` → `MASK_BLUR_ANIM` (still keeps such stickers off the GPU «rigid» path). Emulator, 2 photos
    (one zoomed + turned), frames during each animation vs `orion.nativeExport=0`, mean / min dB: iris 45.4 / 40.6,
    wipe-right 44.9 / 40.4, wipe-up 42.1 / 40.6, wipe-left 38.6 / 37.0, wipe-down 38.8 / 37.0, shrink 41.2 / 40.0, blur
    (out) 41.2 / 40.2, zoom-blur (out) 37.7 / 34.8 (same clip without animation: 36.9). Native 8 s vs web 120 s.
    Traps: as *in* animations the blurs read 28–36 dB because the emulator's software H.264 encoder (`c2.android.avc`,
    ignores `br`) leaves the picture soft and ~4 levels dark after a fade until the next key frame (source frames are
    identical there); the emulator's web exporter puts wrong frames into video clips (18 dB vs its neighbours), so
    measure on photos. Not checked: the S22, an overlay video / transition side with these animations.
  - D9 «Desenfoque de movimiento» native (commit `5ae6bf5`): `echoOf` sends `echoPlan` (base + [at, w] per echo);
    `EchoPass` copies each coloured picture (scaled to its export size by the shared `fitted()` Presentation) into a
    ring of its own textures and blends base + echoes by time (nearest within 0.045 s, running weighted average) like
    `frameEcho.ts`. Placed before the picture is placed (after colour / crop / stab / flip; web blends before the stab,
    small difference with both on). History starts empty at each piece, so a clip split between two export parts loses
    its echo for ~0.1–0.2 s at the cut (web keeps it). Check (emulator, testsrc2 moving clip, Ambas ×3, 100 %, mix 80):
    native echo vs frameEcho's algorithm applied in Python to the same clip exported without the effect: 50.3 / 49.8 dB
    mean / min (the echo itself changes the picture by 22.5 dB). The emulator's web exporter can't be the reference
    with moving video: it freezes frames (output 185 / 200 = source frames 2 / 3). Trap found: read Media3's output
    framebuffer *before* `createFboForTexture` (it binds the new one) or the first frames come out black. 18.7 s
    native for the 10 s project (one earlier run took 117 s: emulator noise).
  - D16 «Nitidez al ampliar» native (commit `92634ba`): the piece sends `sharp` (pref `sharpZoom`); Java finds the
    largest enlargement over the piece (fit × scale, keyframes and squeezes included) and, when ≥ `UPSCALE_FROM` 1.15,
    `FsrPass` replaces Presentation + Leo's matrix: it places the picture itself (inverse of fit + `place` matrix per
    frame), EASU straight from the picture (only what is on screen), then RCAS; per frame below 1.15 it samples
    bilinearly like Media3 (sharpening off). The `small` picture for LUT / echo is skipped when it would enlarge (FSR
    must see the picture's own pixels). Debug knob `debug.leo.tune fsr=0`. Checks: the pass's GLSL run losslessly in
    the emulator WebView (WebGL, same inputs) vs an independent numpy port of upscale.ts EASU + RCAS: **50.7 dB** (its
    bilinear branch vs numpy bilinear: 58.9 dB; FSR vs bilinear differ by 41.5 dB). Export (photo ×3 portrait, photo
    ×2.5 turned, 720p video in 1080p): FSR on vs off 37.6–38.6 dB, sharper (gradient 2.37 vs 2.14), 5.4 s vs 3.6 s on
    the emulator. Trap: the emulator's **web exporter** counts 240 FSR frames but its output is as soft as bilinear
    (unexplained), so it can't be the reference here. Not checked: the S22, an overlay video with FSR.
  - D10 transition next to a compound native (commit `dde264a`): a compound (one level deep, plain outer clip) can be
    a side; only its first / last leaf touches the transition. Where the compound shows nothing (its inner clip ends /
    starts inside the window; the web draws it transparent) an empty piece (`aTail` after the outgoing side, `hold`
    before the incoming one; Java builds each side as a sequence). Refused with a reason: nested compounds, another
    inner clip in that stretch, a window over a cut inside the compound. Also closed: **texts / stickers inside a
    compound were silently lost** natively → now `'<type> inside a compound'` → web exporter (native later, with D19).
    Emulator, photo → compound [still video] → photo vs `orion.nativeExport=0`, leaving out the web exporter's wrong
    video frames (14–22 dB, known trap): fade / circle with empty edges 35–38 dB (photo next to it 34.8 / 37.4);
    continuous edges fade 35.5 / 34.8, slide-left 32.8 / 29.1. Not checked: S22, GL transitions with a compound.
  - D8 effect decorations in a compound / on an overlay video native (commit `b6976ad`): `decoClip` turns the leaf into a
    main-track-like clip in outer time (start / duration of its inner clip), drawn with the texts like main-track ones.
    On an overlay video it is drawn on that layer, so nothing may be in front (else the old reason). Refused with a
    reason: nested compound, sped-up compound, inner clip trimmed by its compound. Emulator, «REC» on the clip inside a
    compound: compound frames 35.7 dB (good frames), REC corner 34.9 dB vs the web exporter. Not checked: overlay
    video with a decoration (code path only), S22.
  - D8 finished (commit `d46cc76`): `decoClip` handles any depth, sped-up compounds (`decoRate`) and clips trimmed by
    their compound (shown only while the leaf is, own clock kept: `decoOff`), clones marked in `decoClones`. Main-track
    decorations are no longer drawn with the texts: `planOverlays` puts them in `under`, written to their own layer
    (`decoLayer` = blendBase + ovBlend, mode normal) that Java blends onto the main pieces / transition parts **before**
    the texts (`decoSpans`), so overlay videos stay in front → «effect decoration below an overlay video» is native.
    Still web: a decoration on an overlay video with another overlay video in front of it. Emulator, REC in a compound
    that trims its clip + overlay video in front: native 4.8 s (a first run took 51 s: emulator noise) vs web 143 s; picture 29.8 dB on the web's good frames
    (the emulator's web exporter jumps between frames there, 17–20 dB against its own neighbours). **Phone: check the
    REC look / blink under a PIP.**
  - D5 blend inside a compound native (TS only): the preview draws a compound's leaf alone on the compound's own
    transparent canvas (`render.ts` clears it when `path` is set; native refuses overlapping leaves), and a blend mode
    over a transparent backdrop is the clip itself (W3C), so `look()` drops the leaf's blend. Same pixels by
    construction; not exported on the emulator. Still web: a blend on a top-level overlay video (Media3's compositor
    only does "over": needs our own compositing pass), a blended sticker over an overlay video.
  - Compound with its own place native (TS only, `compoundPlace.ts`): a compound moved / scaled / turned / flipped /
    faded (still, no keyframes) is folded into its leaf's place (and keyframe samples, alpha too), any depth. Fixed on
    the way (old bug): the place / colour of a *nested* compound was never checked, native drew its leaf as if plain;
    every compound around a leaf now goes through `compoundWhy`. Still web, each with its reason: a compound animated
    or keyframed, cropped, masked, keyed, blended, coloured; a mask or effect decoration on the leaf of a moved
    compound; a leaf that goes past its compound's edge (the canvas clips it, native wouldn't). Unit test
    `nativeCompoundPlace.test.ts` (placement = the canvas matrices). **Not exported on the emulator / S22 yet.**
  - Fall-back list (15 Dec, by guessed frequency, his choice to go in this order): 1 compound with its own place /
    animation / colour (place done; animation, crop, colour next), 2 compound with several layers at once, 3 Quitar
    fondo / Efectos IA (AI phase), 4 keyframes on colour / effect values, 5 chroma or blend + vignette / grain / effect,
    6 GIF / avatar / design on the main track, 7 transition edge cases next to a compound, 8 blend on an overlay video,
    9 decoration under two overlay videos, 10 transparent background. Real counts: read `orion.engineLog` on his phone.
  - Compound animated / keyframed native (TS only): `ancestorsAt` gives each compound's place + alpha at an outer
    time (keyframes transform.* / opacity, Animaciones, Movimiento; times mapped down through each compound's trim /
    speed), `pieceOf` folds them into the leaf per output frame (keys 4, or 8 when alpha / stretch / flash change).
    Still web: a compound animation that stretches (sx ≠ sy), has a Destello (white rectangle over the whole compound
    canvas), or blurs / wipes / iris; keyframes on other compound values. **Not exported on the emulator / S22 yet.**
  - Compound crop native (TS only): the compound's place gets the crop's fit and is centred on the kept part
    (`ancestorsAt` shift); a still, unturned leaf (no mask / key / stabilizer / wipe) is cut to the kept part through
    its own crop (`cutLeaf`, same pixels per source pixel, flips swap the source sides); otherwise the leaf must stay
    inside the kept part. Only the innermost compound may crop (an outer crop: web). Tests in
    `nativeCompoundPlace.test.ts`. **Not exported on the emulator / S22 yet.**
  - Compound colour native (TS only): a filter / adjustments / LUT on a compound (same for every pixel) runs on its
    lone leaf's pixels after the leaf's own colour, so both are baked into the leaf's one cube (`Coloured.after`,
    innermost compound first, in `colourCube`). Still web: compound vignette / grain / sharpen / effect / Desenfocar,
    or compound colour over a leaf with such a non per-pixel colour. **Not exported on the emulator / S22 yet.**
  - **Emulator check of the compound work** (scripts `/tmp/cmp_setup.js`, `/tmp/cmp_compound.py`, `/tmp/cmp_box.py`):
    K1 compound moved + scaled + turned + flipped, K2 spin-in + crop, K3 colour around a nested moved compound, still
    textured video inside. All 3 native (engineLog empty), **4.3 s native vs 116 s web**. Picture box / covered area
    identical to the pixel on every sampled frame (spin animation included), content aligned (best shift 0, best turn
    0°), flip right (mirrored: −12 dB), brightness 1–3 levels apart (emulator encoder), K2 cropped part 42.7 dB
    blurred. K1 native is **bit-identical in pixels** to a plain clip with the folded place, so the folding is exact.
    Remaining gap vs web (sharp 21–28 dB on scaled / turned pieces, all geometry equal) = native's resampling of a
    fine texture when it is shrunk vs the canvas' smoothing: **pre-existing for any scaled clip, not compound-specific**
    (a possible later item: mipmaps / a pre-shrink for clips shown < 0.7×).
  - Configuración › Rendimiento › «Lo que fue por el camino lento» (phone only): the last fall-backs (`engineLog`,
    not 'gpu') with date + reason, and a bin to clear them. Checked on the emulator.
  - **Phase 2 done** apart from his S22 (real timings + a look at today's compound exports).
- 15 Dec, night: **phase 3 (export in the background) done** for the native exporter: `ExportService.java`, a
  foreground service (type mediaProcessing on Android 15+, dataSync on 10–14) started by `NativeExportPlugin.export`,
  with a progress notification (whole percents) while it runs; at the end, if Leo isn't on screen
  (`MainActivity.visible`), «Tu vídeo está listo» (tap opens Leo) or «No se pudo exportar el vídeo»; a cancel shows
  nothing. Texts come from the page translated (`notify` in the export call; es / en / fr / pt). Asks once for
  notifications on Android 13+ (without them the export still goes on). Emulator (API 35): export started, Home
  pressed at once → finished in the background in 12 s, service stopped, "ready" notification posted. Not covered:
  the web exporter (slow path) still needs Leo open. Phone: check on the S22 (Samsung battery limits).
  - Next: phase 4 (native preview) or phase 5 (native sound), his choice.
- 15 Dec, night: **phase 4 (native preview) in progress — NOT finished, keep testing on the S22.** His choices: on by
  default (pref `nativePreview`, silent fall-back to the web preview with the reason in engineLog), play **and** scrub,
  a project with something native can't do plays on the web as before.
  - How: `NativeExportPlugin.run(call, preview=true)` builds the export's compositions without texts / stickers
    (`ovOn` false) or sound (all muted), one part only (`par` 1; parts still split at transitions), HDR tone-mapped
    to SDR on the GPU (else the S22's camera footage failed to build the input shader), every video item with its
    whole length (`sourceDurUs`, at least the clip's end: CompositionPlayer needs it), no "leading transparent
    picture" sequence in `layered()` (it froze the main track in CompositionPlayer). `NativePreview.java`: a
    SurfaceView under the WebView (WebView transparent; `html.native-preview` makes body / .m-app / .preview /
    canvas transparent), one CompositionPlayer per part (MultipleInputVideoGraph when several sequences), parts
    switched **by time** (an overlay layer can run past its part), next part prepared 1.5 s ahead, "previewTime"
    events ~60/s. Page: `src/lib/nativePreview.ts` (load = `nativePreviewArgs` + `stageForNative`, place the surface
    on the viewer canvas, activate on play / scrub, deactivate on pause: paused frames are the web's, with handles),
    `player.ts` (native clock while playing, `<audio>` elements for the sound instead of `<video>` while native shows
    the picture, `renderFrame(..., overNative)` draws only texts / stickers: `render.ts nativeDraws`).
  - S22 results: 1-clip project **30.0 fps, every frame 33 ms** (HDR fix). 56-clip «Proyecto 14 dic 21:30»: after the
    fixes it plays through its 3 parts (transition) but **~3 s to start** (state BUFFERING) and the page's time
    counter stayed at 0 in the last run — the wireless adb dropped before measuring frames. To check next: start
    delay, the counter / sync, frames per second with overlay videos, scrub (seek speed), the switch at transitions,
    and sound sync. Scripts: `/tmp/s22build.sh` (signed build with WebView debugging only for that build → S22),
    `/tmp/s22play.sh`, `/tmp/s22measure.sh` (SurfaceFlinger frames of Leo's SurfaceView layers).
  - S22, later (port changes: he gives it): parts now switch by time; 56-clip project starts in < 1 s. **Diagnosis**
    (`/tmp/s22frames.sh`, every frame of the surface over 15 s): with its overlay video the picture **stops ~1 s into
    the last part** while the clock goes on (CompositionPlayer with several sequences / MultipleInputVideoGraph; gaps as
    black video instead of a still picture didn't help and cost fps: reverted). With `setprop debug.leo.tune pvov=0`
    (preview without overlay videos) it plays to the end at 27.7 fps avg, 30 fps between cuts, **~200 ms hitch at
    every cut** between clips (the sequence doesn't get the next decoder ready).
  - Done (commits `329d0e3` + next): **units + lanes**. `run(preview)` hands NativePreview the main track as units
    (one composition per piece, a transition's part as one unit without overlay layers and without the clock: a
    still picture leading CompositionPlayer's sequences cut its output to a few frames a second; the outgoing side
    leads, `NativeTransition.sideBySideNoClock`) and each overlay track as one single-sequence composition over the
    whole timeline. NativePreview: two main lanes (TextureViews, opaque) take turns: the next unit is loaded, paused on
    its first frame, started hidden `LEAD` 0.12 s before its cut, then the views swap; overlay lanes (translucent
    TextureViews above, tracks[0] on top) play along and are pulled back when they drift > 80 ms; a unit whose player
    ends before its span (transition) is cut then. Frame counter: `setVideoFrameMetadataListener` on the main lane on
    screen, logged every ~1 s (`LeoPreview: t … frames … longest gap`).
  - 16 Dec, **start / wrong picture fixes** (his reports on Proyecto 16 dic 08:52): (a) another project's overlay
    video showed on top: an overlay lane not used by the new project kept its last frame → hidden on load. (b) a jump
    on play: the viewer turned see-through before the native picture moved (old frames under it) and the start was
    read from a stale player position → the web frame stays on top until native reports moving, and the clock
    starts from the 2nd frame really shown after play (its pts / release time, frame listener). (c) the music stopped
    on the first play: native was loaded at play, the web started, then switched mid-play and the sound waited ~2 s
    → native is loaded ahead while paused (1 s after the last edit, `preloadNative`), and a play it isn't ready for
    stays web to the end. (d) never-starting plays: the S22 ran out of hardware video decoders (8–9 in use, a 1080p
    HEVC one made / dropped in a loop) → the web's `<video>`s and scrub decoder are freed before native starts
    (`freeWebDecoders`), the next unit's lane is let go while paused / starting and got ready 250 ms after the
    picture moves, and if nothing moves within 1 s every player is let go and loaded again once; a second failure →
    web preview (engineLog). No clock without picture any more. S22: first play after opening 458 ms (56 clips) /
    198 ms (simple project); 7 play / pause cycles at spots after scrubbing all native, 280–725 ms, one spot (2.0 s
    of the 56-clip project) needs the clean restart: 1.6 s. Scripts `/tmp/s22cold.sh`, `/tmp/s22cycrun.sh`.
    To do: why that spot starves (a transition unit? the overlay track's player preloading).
  - 16 Dec, **sound sync with the native picture** (he heard the music speed up / slow down): three causes, all
    fixed and measured on the S22. (1) The clock followed the player positions, which jump 30–170 ms at every cut
    (the next unit starts LEAD early) → Java clock now runs on real time from play / seek (`setClock`), starts only
    when the picture really moves (`holdClock`, 1.5 s safety; reports `playing` false until then, the page's
    `nativePreview.waiting` holds the sound), and jumps to the picture only past 0.25 s (stall). Measured: clock
    1.000× real time every second, cuts included. (2) The page reset its clock on every report → smoothed (8 %
    pull, snap past 0.25 s). (3) The `<audio>` speed corrections (±8 %) were audible, and on Android small speed
    changes hardly take anyway; an `<audio>` also lands 40–150 ms early on every seek → in native mode the speed
    stays the clip's, a drift > 60 ms is fixed by one jump with a lead learnt per element (`natLead`, half the
    leftover drift, 0.8 s between jumps). Result: speed always 1.00, drift settles around −20…−50 ms; a new piece
    can be ~0.2 s off for under a second. Debug: `__orionPlayer.lastDrift`, scripts `/tmp/s22drift.sh`,
    `/tmp/s22sync.sh`.
  - 16 Dec: **scrubbing stays on the web** (native plays, the web scrubs): on the S22 the native players' seeks gave
    2–8 pictures a second, CompositionPlayer's scrubbing mode none, an ExoPlayer scrubber 1–3 (and failed on HDR).
    `beginScrub` deactivates native; the views are placed again on every `load` / activate (`placed = ''`,
    `place()` in `NativePreview.load`), `clearVideoSurface(surface)` only for its own surface. S22 check: play →
    scrub → play again resumes native at 31–34 fps, surface on the viewer, engineLog empty. Next: bring the
    75–92 ms hitch at cuts down, then sound sync and texts over the picture, other projects (photos, effects, 4K).
  - S22, 56-clip project with its overlay video and a transition: **31–37 frames a second all along** (transition
    included), start ~0.5 s, **75–92 ms at each cut** (≈ 2 frames) — still to bring down. Not checked yet: scrubbing,
    sound sync, texts over the picture, other projects (photos, effects, 4K).
  - Fall-back item 1 (compound with its own place / animation / crop / colour) done in TS. Next: the S22 check of all
    of today's compound work (place, animated, crop, colour, nested, blend inside) + read `orion.engineLog` there;
    then phase 3 or 4 (his choice). (Lighter testing from here, his ask: 1 build, 1 native
    export before / after, web reference only on photos; something failing twice is noted, not chased.)
  - D18 photos on the main track native (commit `7a7b4f9`): Media3 still items (`still()` in the plugin, also used
    for gaps), MIME from the file / name (`photoMime`), photo size sent as `srcW`/`srcH`; `PhotoColour` pass undoes
    Media3's sRGB → BT.709 conversion of images (without it photos came out darker: grey 126 → 113). Emulator, 2 photos
    (landscape zoomed + turned, portrait with bars) + video: 40.0 dB mean / 38.3 min vs the web exporter; 2.6 s vs
    40.6 s. EXIF-turned phone photo: Media3's own loader took 30–45 s on it → `PhotoLoader` (BitmapFactory +
    ExifInterface, decoded at ≤ 2× the export's longer side): 2.4 s, same 40.0 / 38.3 dB. Not checked: HEIC, a real
    12 MP phone photo, timings on the S22.
- 15 Dec, afternoon: music asked by him, before phase 2: CapCut-like rows + waveform (`0721f2f`), Openverse in the live search with covers and ready-made waveforms, incompetech last (`b80dc9c`), «Tu audio» section: audio from the phone or only the sound of a video (`49337d9`). All checked on the S22 (`docs/feedback/2026-12-android/README.md`). **If his phone isn't connected** (he may take it away), keep checking on the emulator (`emulator-5554`, same CDP steps) and leave real timings for the S22. Test files: `public/_test` isn't in the app and an http server is blocked (https page) — make media in the WebView (MediaRecorder) and hand it to the `<input type=file>` with `DataTransfer`. Next: phase 2 once he's happy with music.
- 15 Dec, later: **phase 1 checked on the S22** (debuggable build, CDP, a throw-away project «24 s clip»): music download failed (`ENOENT`, fixed `94d5be3`), «Escuchar» failed on audionautix (Referer → 403, fixed `1cbf431`); tiles, loaders OK. Numbers in `docs/feedback/2026-12-android/README.md`. Not reproduced: a lost WebGL context. How to test like this: `capacitor.config.json` → `android.webContentsDebuggingEnabled: true` only for the build, `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`, then `Runtime.evaluate` (a 20-line Node script); never tap project cards (first button = «Borrar proyecto»).
- 15 Dec: **phase 1 written** (items 2–8 of `docs/feedback/2026-12-android/README.md`, see its State column):
  `efe1e51` colour pass survives a lost WebGL context (helps preview + tiles), `dc2e949` tiles one frame per clip +
  retry, `c5663e8` loaders only in `busy.ts`, `0b2a60a` music downloaded natively into `Cache/leo-music/<sha1>.<ext>`.
  Typecheck + 225 unit tests pass. A release APK was being built and installed on the S22 for him to try; nothing
  measured on the phone yet. Next: his check on the phone, then phase 2 (export 100 % native: start with D18 photos on
  the main track, D14 stabilizer, D6 the 8 animations, D9 motion blur, D16 FSR; first the one fallback register).
- 15 Dec: `claude/native-export-complete` merged into `main` (fast-forward, not pushed). Inventory written.

---

Goal (maintainer, 15 Dec 2026): the Android app fully native — **GPU first, native CPU when the GPU can't** — keeping
every feature, view, setting and gesture with the same look and result. Desktop and web stay as they are.
This file is the work list for that and for the refactor that goes with it (see `refactor.md`).

**State it was written against**: branch `claude/native-export-complete`, then merged into `main` on 15 Dec with the
other session's refactor (`143a929`: `GpuPass.java`, `Overlays.java`, `src/lib/nativeOverlays.ts`, shorter effect
classes; his 77 s project 32 s → 24 s). Line numbers in the native-export files may have moved a little; re-grep before
using them.

**How it was made**: by reading the code (grep + the functions named here), not from memory. S22 numbers are only
quoted from `docs/agents/*.md` and `tests/perf/*.json` (source given). Anything else says **not measured**. Nothing was
run on a phone for this file.

**His answers so far (15 Dec 2026)**: **architecture (a): the whole Android app native except the interface** (the
WebView keeps what you see: panels, timeline, buttons; everything that computes, decodes, draws the video, mixes sound,
runs AI or downloads goes native, GPU first, native CPU second); merge `claude/native-export-complete` once the other
session's refactor is committed (done 15 Dec: `143a929`); **photo, Retrato and Maquillaje are in the native plan from
the start** (not only when measured bad); measuring on his S22 over adb (wireless or cable) is fine. Still open: where
phase 2 starts, how fallbacks are reported, the preview's fallback, how to combine with the refactor.
His own examples, and where they are: timeline thumbnails = B6 (decoding is already hardware; native measured slower,
GPU gains nothing — the win would be decoding fewer frames / caching); scrubbing at > 30 fps = A4; music slow to
download / play = G1–G3 (bridge + network, no GPU involved).

Size of what a native UI (b) would have to rewrite (`wc -l`, 15 Dec): UI components + phone editor 26 600 lines of TSX,
CSS 2 700, canvas drawing that defines the look (text, avatars, designed stickers, Efectos IA, makeup, retouch, render)
11 000, 2 863 translated strings.

Legend
- *Runs on*: `JS` (main thread), `worker`, `2D` (canvas 2D), `WebGL` (WebGL2 in the WebView), `WASM`, `WebCodecs`,
  `<video>` (WebView media element = hardware decoder), `WebAudio`, `nCPU` (native CPU), `nGPU` (native GPU: Media3 GL /
  ncnn Vulkan / whisper.cpp Vulkan), `bridge` (data crosses WebView ↔ Java, usually base64).
- *Size*: S ≤ 1 day, M ≤ 1 week, L ≤ 1 month, XL > 1 month. *Prio*: P1 now … P4 later. *Risk*: low / med / high.
- "No GPU needed" = UI, disk or network: going native wouldn't make it faster.

---

## 0. What is native today (Android)

| Piece | Code | Engine | S22 |
|---|---|---|---|
| Video export | `src/lib/nativeExport.ts:502` `exportVideoNative`, eligibility `:314` `nativeSegmentsWhy`; `NativeExportPlugin.java:346` `export`, `:1025` `plan`; `NativeAssembler.java`; `NativeAudio.java` | Media3 Transformer, 2 parts in parallel, own GL passes (`GpuPass.java`, `NativeShader.java`, `NativeTransition.java`, `NativeBackground.java`, `MaskKeyEffect.java`, `BlendOverlay.java`, `AlphaFade.java`), overlays (`Overlays.java` ← `nativeOverlays.ts`) | his 77 s project: web 215 s → native 32 s (`native-engine.md` «All the native branches together»); 34 s project 11.2 s vs CapCut 10.7 s; 4K test 7.2–8.3 s vs CapCut ≈ 5.5 s |
| ONNX AI tools | `src/lib/nativeAi.ts:191` `installNativeAi` (patches `window.Worker`), `src/ai/ortSession.ts:55` `createSession`, `:201` `createSessionLazy`; `NativeAiPlugin.java` (`open` :435, `run` :500) + `cpp/leogpu.cpp` | ONNX Runtime Android CPU, ncnn Vulkan GPU per model (`GPU_MODELS` `nativeAi.ts:46`) | MODNet 0.5 s, ISNet 1.3 s, MI-GAN 1.2 s, ×4 2.2–2.5 s, LaMa CPU 14.7 s (`native-engine.md` GPU AI table + «Bridge») |
| Subtitles | `src/lib/nativeWhisper.ts:50` `nativeTranscribe`; `NativeWhisperPlugin.java:198` `run` | whisper.cpp Vulkan (CPU without Vulkan) | 76.8 s project ≈ 25 s; CapCut ≈ 12–13 s (`status.md`) |
| Cámara lenta fluida | `src/lib/smoothSlow.ts:369` `makeSmooth` → `nativeAi.ts:103` `smoothNative` → `NativeAiPlugin.java:594` → `SmoothSlow.java` + `cpp/smooth.cpp` | MediaCodec + RIFE ncnn GPU + CPU worker | 1.4 s clip: Mayor velocidad 5.0 s / Mejor calidad 6.8 s; CapCut ≈ 2 s (`native-engine.md` «faster») |
| Gallery | `GalleryPlugin.java:68` `list`, `:137` `thumb`; `src/mobile/GalleryPicker.tsx:176` | MediaStore | not measured |
| Quitar fondo + Efectos IA on video (people) | `nativeAi.ts` `videoCutoutReady`, `nativeExport.ts` (`removeBg`, `aiFxOf`), `lib/pausedMatte.ts`; `RemoveBgPass.java`, `AiFx.java`, `cpp/leogpu.cpp` (RVM) | RVM ncnn Vulkan GPU inside the export / preview (no frames over the bridge), 32 effects as GL passes + android.graphics ornaments | 5 s clip: Quitar fondo 55.5 → 10–11 s, «Línea» 62.5 → 12.6–12.9 s; preview 25–34 pictures/s; pause = same frame (18–19 Dec). Still web: photos with an effect, effect on a compound, scrubbing matte, animals / objects |

Everything else on Android runs inside the WebView: the whole **preview**, timeline, gestures, every panel, photo /
Retrato / Maquillaje, sound preview and the export's **audio mix and overlay pictures**.

---

## A. Preview (phone editor)

| # | Item (where) | Code (path:line) | Runs on today | S22 cost | User problem | Native: GPU · CPU fallback | Must stay the same · how to check | Deps · size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| A1 | Playback (▶ under the viewer) | `src/lib/player.ts:162` `play`, `:519` `loop` (rAF), `:323` `sync` (keeps one `<video>` per leaf in time), `src/lib/render.ts:94` `renderFrame` | `<video>` decode → `2D` compose every rAF; colour via `WebGL` (`render.ts:382` `colorPass.run`) | rAF interval 8.4 ms avg, p95 13–15 ms (`tests/perf/s22-2026-12-08-video*.json` `video.play.*`) — **rAF, not distinct video frames** (not measured) | unknown on heavy projects; distinct fps never measured | Media3 `CompositionPlayer` (or ExoPlayer + own GL chain) on a `SurfaceView` under a transparent WebView, same effect chain as export · CPU: same player, effects off / lower size; last resort the web player | Same frame as export at the same time (frame grab native vs `renderFrame`, PSNR); lip-sync; distinct fps ≥ 30 | needs the shared engine (§ Render engine) · XL · high · P1 |
| A2 | Audio while playing | `player.ts:170` `AudioContext`, `:289` `syncFx` (voice-FX buffers), `:355` `preservesPitch`, `:391` rate nudging | `<video>`/`<audio>` + `WebAudio` | not measured | unknown | Native player plays the mixed timeline (Media3 audio mixer: volume, `SonicAudioProcessor` for speed with pitch kept) · no GPU needed | Same loudness / fades / pitch as export WAV (compare RMS per 20 ms) | A1, F2 · L · med · P2 |
| A3 | Quality Baja / Media / Alta / Automática (Configuración) | `src/store/prefs.ts:33` `previewQuality`; `src/components/SettingsDialog.tsx:256`; `src/lib/scrub.ts:33`, `src/lib/scrubCache.ts:28`; `src/components/Preview.tsx:188`; auto tier `src/lib/deviceTier.ts:57` `measureFile`, `:90` `ensureMeasured` | JS; tier measured once per size class (`orion.deviceTier`) | not measured | none known | Native: quality = the player's output size (`Presentation`); Automática from MediaCodec capabilities (`VideoCapabilities.areSizeAndRateSupported`) instead of a decode test · no GPU needed | Same 4 choices, same stored pref; 1080p cap on phones (his 12 Dec decision) | A1 · S · low · P2 |
| A4 | Dragging the playhead (scrub) | `src/lib/scrub.ts:208` `scrubFrame`, `scrub.worker.ts` (one WebCodecs decoder kept open), `src/lib/scrubCache.ts:292` `cachedFrame` (6 pictures/s in OPFS, `scrubCache.worker.ts`), `player.ts:84` `beginScrub` / `:110` `scrubSound` | `worker` + `WebCodecs` → `ImageBitmap` → `2D` | frame 11–16 ms avg, 40–87 redraws/s (`s22-2026-12-08-video*.json` `video.scrub.*`); distinct pictures per fast drag right after import 4–12 (`performance.md` «Right after importing») | few distinct frames on fast drags of new imports | Native decoder seeking to sync frames + frame-accurate decode on rest (`MediaCodec`, or `CompositionPlayer.seekTo` with `SeekParameters`), cached small frames in native memory/disk · CPU: same (decode is HW anyway) | "Moving the playhead always pauses"; exact frame on rest; ≥ 30 distinct pictures/s (`window.__orionScrubStats`) | A1 · L · med · P1 |
| A5 | Resting frame / pause | `player.ts:141` `showAt`, `:175` `pause`, `:187` `seek` | `<video>` seek | not measured | none known | part of A1/A4 | exact frame at rest | — · — · — · with A1 |
| A6 | Full screen (phone ⤢) | `src/mobile/MobileApp.tsx:111` `full`, `:669` / `:677` buttons | CSS class `.m-app.full` | not measured | none known | **No GPU needed**; with a native surface the surface just resizes | same layout | A1 · S · low · P3 |
| A7 | Video tracks open at once | `src/lib/timeline.ts:117` `SLOTS = 3`, `:118` `assignSlots`, `:139` `slotOwners` (max 4 `<video>` on phones) | `<video>` | not measured (fix of 11 Dec "NOT measured on the S22", `performance.md`) | crashes with hundreds of tiny clips (before the fix) | Native player decoders: Media3 reuses decoders per sequence; 2 decoders + preparing the next one | no stalls at cuts with 0.3 s pieces | A1 · M · med · P2 |
| A8 | Preview proxies (opt-in) | `src/lib/proxies.ts:35` `needsProxy`, `:69` `make` (mediabunny conversion) | `WebCodecs` | rejected as default 9 Dec: ~1 min per short clip (`performance.md` «Proxies») | wait, heat | Native transcode (Transformer to 540p) if ever needed · likely **not needed** once preview is native | opt-in stays opt-in | — · S · low · P4 |

## B. Timeline (phone)

| # | Item | Code | Runs on | S22 cost | User problem | Native | Must stay · check | Deps · size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| B1 | Scroll / swipe = scrub, playhead fixed in the middle | `src/mobile/MobileTimeline.tsx:45`, `viewT` `:94` | DOM scroll + React | not measured | none known | **No GPU needed** (UI) | as today | — · — · — · — |
| B2 | Pinch zoom (moment under the fingers stays) | `MobileTimeline.tsx:195`–`:254` | pointer events | not measured | none known | No GPU needed | as today | — |
| B3 | Drag clip (long press 300 ms, magnet, buzz) | `MobileTimeline.tsx:37` `LONG_PRESS`, `:408` `startDrag`; snapping store `src/store/editor.ts` `normalizeSnapshot`; `src/components/Preview.tsx:42` `buzz` | JS + DOM | not measured | none known | No GPU needed | magnet rules of AGENTS.md §4 | — |
| B4 | Trim edges (grips outside, stick to playhead first) | `MobileTimeline.tsx:287`, `:301`, `:452`, `:472` | JS | not measured | none known | No GPU needed | grip inner edge = first/last pixel | — |
| B5 | Vibration on snap | `Preview.tsx:42` `buzz` → `navigator.vibrate` | WebView API | — | none | No GPU needed (could be `HapticFeedback` natively, same) | very short buzz | — · S · low · P4 |
| B6 | Filmstrip thumbnails | `src/lib/media.ts:109` `workerThumbnails` (`thumbs.worker.ts`), `:145` `videoThumbnails`; Android gallery thumb first (`GalleryPlugin.java:137`); drawn as `<img>` in `MobileTimeline.tsx:535` `clipBox` | `worker` + `WebCodecs`, waits `whenFree()` (`src/lib/foreground.ts:33`) | 12 thumbs: web 0.9 s vs native 1.2 s (`native-engine.md` Plan 1b, **native dropped**) | none now | **Keep web** (measured slower natively). Don't retry without a new idea | 120 px high, saved with the project | — · — · — · — |
| B7 | Waveforms | `media.ts:196` `computeWaveform`, `:321` `loadWaveform`; drawn by `src/components/Timeline.tsx:80` `Waveform` (2D canvas up to 4000 px) | `WebCodecs`/mediabunny audio + `2D` | web 1.5 s vs native 19.6 s for a 3-min file (`native-engine.md`, **native dropped**) | none known | **Keep web** | saved with the project | — |
| B8 | Hundreds of clips | `MobileTimeline.tsx:521` `rowClips` (±2 screens mounted) | React | **not measured** (`status.md` Performance) | was a crash; fix unmeasured | No GPU needed; measure first | memory, distinct frames per drag, stalls at cuts | — · S (measure) · low · P2 |
| B9 | Keyframe diamonds, ◆± button | `MobileTimeline.tsx` (diamonds per clip), `src/mobile/MobileApp.tsx:563` `keyOn`, `src/components/keyMenu.tsx` | React | not measured | none known | No GPU needed | as today | — |
| B10 | Transition ⇄ joints, beat dots | `src/components/Joints.tsx:24`, `Timeline.tsx:1230` `BeatDots` | React | — | none | No GPU needed | as today | — |
| B11 | Transition picker tiles (animated) | `src/components/TransitionGallery.tsx`, `src/lib/glTransition.ts:165` `glMix` | `WebGL` batches + readback | open 28 ms (`performance.md` «Transiciones») | main thread ~full while open (he likes it) | Could be native GL into a texture shown as `<img>`; **not needed** now | animated tiles | — · M · low · P4 |

## C. Gestures on the video

| # | Item | Code | Runs on | S22 | Problem | Native | Must stay · check | Deps · size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| C1 | Move / pinch-scale / twist / corner handles / delete handle | `src/components/Preview.tsx:109` (`Preview`), `:52` `corners`, `:68` `inside`, snapping + buzz `:335`, `:345`, `:459`, `:604` | pointer events → store → `renderFrame` redraw | not measured | none known (redraw cost = A1) | Gestures stay in the WebView (they edit the project); the native surface only redraws. Handles drawn by the WebView over the surface | Snaps at 100 % and 0°/90°, finger-sized corners; **handles must not lag the picture by a frame** (check with a slow-motion phone video) | A1 · M · med · P2 |
| C2 | Snapping guides | same lines | `2D` overlay | — | none | No GPU needed | as today | — |
| C3 | Record keyframes while playing | `Preview.tsx:90` `recordKey` | JS | — | none | No GPU needed (store) | keys in SOURCE time | — |
| C4 | Mask handles | `src/components/MaskOverlay.tsx:75`, `:33` `geometry` | DOM/SVG | — | none | No GPU needed | as today | — |
| C5 | Tracking box (Seguimiento / Seguir cámara «Recuadro») | `src/components/TrackOverlay.tsx:10`, `src/lib/tracker.ts:25` `useTrackBox` | DOM | — | none | No GPU needed | as today | — |

## D. Layers and the picture (preview = `render.ts`; export = native unless noted)

| # | Item | Code (preview) | Preview runs on | Android export today | S22 | Native: GPU · CPU fallback | Must stay · check | Size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| D1 | Overlay video (picture-in-picture) | `render.ts:94` (tracks drawn last→first) | `<video>` + `2D` | native layer per track (`nativeExport.ts:420`–`:443`) | part of the 32 s | same in preview | order: `tracks[0]` in front | with A1 · L · high · P1 |
| D2 | Texts, captions, shapes (shapes are text clips) | `render.ts:195` → `src/lib/textDraw.ts:721` `drawText`, karaoke `:1344`/`:1362` | `2D` | Leo draws PNG/WebP → `Overlays.java` (`nativeOverlays.ts:190` `planOverlays`, `:360` `writeOverlays`; kinds still / rigid / sprite / karaoke / frames) | 70 «pop» captions +0.6 s; word-by-word 11.1 s vs 8.3 s (`native-engine.md`) | **Keep drawing in JS** (1 600 lines of 2D text effects; porting = look changes). GPU animates rigid ones. In preview: same pictures as textures on the native surface | identical glyphs (frame compare) | M · med · P1 (preview) |
| D3 | Stickers still / animated (WebP/GIF) / designed | `src/lib/animatedImage.ts:88` `animFrame`, `src/lib/stickerDesigns.ts` | `2D` | sprite layers (in flux in the refactor) | his project: native waited ~22 s for avatar + emoji + caption pictures (`native-engine.md` «All the native branches») | Animated stickers: decode frames once, upload as textures, GPU places them (that is the `sprite` kind) | timing per frame | M · med · P1 |
| D4 | Talking avatars | `src/lib/avatars.ts:705` `drawAvatar`, `:772` `avatarFrame`; mouth `src/lib/lipSync.ts:234` `mouthAt` | `2D` (vector) | per-frame WebP pictures | see D3 | Pre-render the visemes × blinks as a small atlas once, GPU picks the tile per frame | mouth timing | M · med · P2 |
| D5 | Blend modes | `render.ts:398` `globalCompositeOperation` | `2D` | stickers: `BlendOverlay.java`; main track: baked in the cube (`nativeExport.ts` `blendOnBlack`); inside a compound native (no-op over the compound's transparent canvas); **web exporter** on an overlay video and blended sticker over an overlay video (`:428`) | not measured on S22 | GPU pass with the W3C formulas (exists: `BlendOverlay.java`) for every case | mean diff ≤ 3/255 (emulator check exists) | M · med · P2 |
| D6 | Opacity, fades, Animaciones in/out/loop, Movimiento IA, keyframes | `render.ts:235` `animState`, `:328` `motionOffset`; `src/lib/keyframes.ts:154` `animated` | `2D` | sampled per output frame in JS (`nativeExport.ts:235` `sampleTransform`) → matrix; blur / zoom-blur / shrink / wipes / iris **native since 15 Dec** (`sampleAnimFx` → `AnimMaskPass`, `BlurPass`) | — | done for export | frame compare vs `renderFrame` | M · low · P1 (they cause silent fallbacks) |
| D7 | Filters, LUT, Ajustar, HSL, curves | `src/lib/gl.ts:895` `ColorPass`, `:887` `needsColorPass`, `render.ts:380`–`:382` | `WebGL` | per-pixel → 33³ cube `SingleColorLut`; otherwise Leo's whole shader via `NativeShader.java` | cubes 40–90 ms JS | Same (one GLSL source in `gl.ts`, run natively by `NativeShader`) | ±4/255 vs preview (checked 13 Dec) | — (done for export; preview with A1) |
| D8 | Efectos (shader effects + decorations REC/VHS…) | `src/lib/effects.ts:24` `EFFECTS`, `src/lib/effectsGlsl.ts:14` `FX2`, `src/lib/fxOverlay.ts:11` `drawFxOverlay` | `WebGL` + `2D` decorations | `NativeShader` + decorations drawn as overlays; in a compound (any depth, sped-up, trimmed) / on an overlay video / below an overlay video **native** since 15 Dec (`decoClip`, `decoLayer`); still web: on an overlay video with another overlay video in front | not measured | Decorations as their own overlay layer on the clip they belong to | frame compare | S–M · low · P2 |
| D9 | Desenfoque de movimiento (frame echo) | `render.ts:389`–`:393` → `src/lib/frameEcho.ts:96` `frameEcho` | `2D` blending neighbouring frames (extra decodes) | **native since 15 Dec** (`echoOf` → `EchoPass`) | not measured | done for export | same echo look | M · med · P1 (silent fallback) |
| D10 | Transitions (16 basic + ~335 «gl:») | `render.ts:186`–`:199`, `src/lib/transitions.ts:129` `beginSide` / `:209` `endSide`, `src/lib/glTransition.ts:165` `glMix` | `2D` (basic) / `WebGL` (gl:) | `NativeTransition.java`; next to a compound **native** since 15 Dec (nested / layered compounds → web with a reason) | not measured on a phone (`native-engine.md`) | Same in preview; compound neighbour: flatten the compound's leaf at the cut | ≤ 0.8/255 vs canvas (browser check) | M · med · P1 |
| D11 | Masks, chroma key | `gl.ts:859` `MASK_TYPES`, chroma in `ColorPass` | `WebGL` | `MaskKeyEffect.java` (sampled keys `nativeExport.ts:259` `maskKey`) | not run on a device (`native-engine.md`) | done for export; preview with A1 | — | test on S22 · P2 |
| D12 | Canvas background: colour / gradient / Desenfocado / transparent | `render.ts:54` `drawBlurredBackground`, `:124`; `src/components/CanvasBackground.tsx` | `2D` (blur filter) | `NativeBackground.java`; **web exporter** for `transparent` (`nativeExport.ts:326`) and non-opaque colours (`:330`) | not tested on a device | transparent: MP4 has no alpha → treat as black and say so, or keep web for WebM | same blur look | S · low · P2 |
| D13 | Iluminación (relight) | `render.ts:377` → `src/lib/relight.ts:58` `relightFrame`, `src/lib/relightGL.ts:123` `relightGL`, `:171` `relightNative` | `WebGL` | native (`NativeShader`, faces per frame) | — | done for export; preview with A1. Analysis job `relight.ts:92` uses MediaPipe web (see H) | — | — |
| D14 | Estabilizador (**native since 15 Dec: `StabilizePass`**) | `render.ts:419` `stabAt`, analysis `src/lib/stabilize.ts:61` `analyzeClip` (OpenCV.js worker) | transform from a path | **web exporter** (`nativeExport.ts:212` `c.stab`) | not measured | The path is already numbers: send `stabAt` samples as transform keys (like `sampleTransform`) → GPU matrix. Analysis: see H8 | same crop / path | S · low · P1 (silent fallback, easy) |
| D15 | Efectos IA / Quitar fondo on video | `render.ts:344`, `:372`–`:373` → `src/ai/segmenter.ts:137` `cutout`, `src/lib/aiEffects.ts:206` `drawAiFx` | `WASM`/`WebGL` MediaPipe per frame + `2D` | **web exporter** (`nativeExport.ts:212` `aiFx` / `removeBg`) | Efectos IA slider 10 ms on a photo (`performance.md`); video not measured | Masks precomputed once (MediaPipe Tasks Android with GPU delegate, or the ncnn MODNet already on the GPU) into a mask video/atlas; effect drawing as GPU passes; `drawAiFx` has ~550 lines of 2D effects → port per effect | person edge + effect look by eye + frame compare | XL · high · P2 |
| D16 | Nitidez al ampliar (FSR) | `render.ts` `enlargeSharp` → `src/lib/upscale.ts` `upscalePass` | `WebGL` | **native** (15 Dec): `FsrPass.java` places + enlarges with EASU + RCAS when a piece is shown > 1.15× its pixels (see Hand-over) | — | done | GLSL 50.7 dB vs a numpy port of upscale.ts | S · low · P2 |
| D17 | Texturas (photo grain / paper over the frame) | `render.ts:213` `drawTexture` | `2D` | no `texture` in `nativeExport.ts` / `nativeOverlays.ts`: no fallback either, so it is either drawn into the overlay pictures by `renderFrame` or **lost** — not checked | — | its own overlay layer | export a project with a texture, compare | S · low · P2 |
| D18 | Photos on the main track (**native since 15 Dec**) | `render.ts:337` `drawMedia` | `2D` | **web exporter** (`nativeExport.ts:334`) | — | Media3 `EditedMediaItem` from an image (`setImageDurationMs` / `setFrameRate`) | Ken-Burns of Montaje automático | S · low · P1 (very common: montages, photo slideshows) |
| D19 | Compound clips with own transform / animation / colour | `nativeExport.ts:216`–`:217` | — | **web exporter** | — | Flatten matrix + colour of the outer clip into each leaf | — | M · med · P2 |

## E. Filter / effect / look thumbnails (feedback items 2–4)

| # | Item | Code | Runs on | S22 | Problem | Cause found in code (not reproduced) | Fix | Size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| E1 | Filtros / Efectos tiles in the video editor | `src/components/MediaInspector.tsx:1332` `useLookBase`, `:1364` `useLazyThumbs`, `src/lib/lookPreview.ts:53` `loadSharpBase`, `:105` `lookThumb`, `:132` `lookFrames` | a new `<video>` element per base + `WebGL` `colorPass.run` per tile + `toDataURL` JPEG | `video.filters.open` 2.0 s (block 1.5 s) in one run, **30 s timeout** (never quiet) in the next (`tests/perf/s22-2026-12-08-video*.json`) | re-render all the time while playing; sometimes never load | (1) the inspector subscribes to `time` (`MediaInspector.tsx:51`) and `useLookBase` picks the frame **under the playhead to the half second** (`:1345`–`:1346`), so while playing the base changes every 0.5 s → new `<video>`, new key, all tiles redone. (2) Each base opens a **5th `<video>`** decoder (phones keep up to 4) with a 2.5 s timeout (`lookPreview.ts:68`); while the base keeps changing, `alive = false` drops the result before it arrives → tiles never appear while playing. (3) `colorPass.run` returning `null` (lost WebGL context) caches `''` (`lookPreview.ts:121`–`:123`) and `peekThumb` never retries → tiles blank until restart. (4) `cache.clear()` at 600 entries drops every tile | Take one frame when the panel opens (or the clip's middle) and **don't follow the playhead**; base from the timeline thumbnail / scrub cache instead of a new `<video>`; don't cache `''`; later: tiles rendered by the native GPU pass (same shader) | S · low · **P1** (WebView fix, no native needed) |
| E2 | Efectos IA tiles | `aiEffects.ts:682` `aiFxThumb` | `WASM` segmenter + `2D` | open 668 ms, first tile 0.8–2.7 s (`performance.md` «Efectos IA») | same as E1 if the same base hook is used (not checked) | — | same | S · P1 |
| E3 | Iluminación tiles | `src/lib/relightThumbs.ts:8` | `WebGL` | not measured | unknown | — | check with E1 | S · P3 |

## F. Sound

| # | Item | Code | Runs on | S22 | Problem | Native: GPU · CPU | Must stay · check | Size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| F1 | Export audio mix | `src/lib/audioMix.ts:26` `mixTimelineAudio` (OfflineAudioContext, 30 s windows) → WAV in cache → `NativeAudio.java` AAC | `WebAudio` in the WebView, in parallel with native video | 4K test: WAV ready at 2.7–4.4 s, AAC 0.6–1.0 s (`native-engine.md` round 2) — off the critical path there | WebView starved by Media3 on long projects (108 s on the emulator) | No GPU needed · native mixer: Media3 `AudioMixer` / own float mixer in Java/C++ with the same envelopes | sample compare vs `mixTimelineAudio` (RMS per 20 ms, ≤ 0.5 dB) | L · med · P2 |
| F2 | Volume, volume keys, fades | `src/lib/timeline.ts:47` `envelopeGain`, `:54` `leafGain` (shared by preview and mix) | JS | — | none | part of F1 | same curve | with F1 |
| F3 | Speed with pitch kept / «Cambiar tono» | preview `player.ts:355` `preservesPitch`; export `src/lib/timeStretch.ts:92` `stretchBuffer` (WSOLA) | `<video>` vs JS WSOLA — **two different algorithms** | ~0.3 s per stereo minute (`video-editor.md`) | preview and export may sound slightly different | native: Sonic (`SonicAudioProcessor`, Apache 2.0) for both preview and export, or port WSOLA to C++ | listen + RMS | M · low · P3 |
| F4 | Efectos de voz (robot, eco, cueva…) | `src/lib/voiceChanger.ts:51` `applyVoiceChanger`; preview cache `src/ai/voice.ts:131` `getPreviewFx` | `WebAudio` offline | not measured | — | No GPU needed; keep JS (renders once, cached) unless measured slow | same impulse responses | — · — · P4 |
| F5 | Mejorar voz (Normal / Potente), Aislar voz, Quitar voz | `VoiceFx.java`, `Rnnoise.java`, `cpp/rnnoise*` (plugin `voiceFx`), called by `nativeExport.ts` `nativeMixPieces`; page path (`src/ai/voice.ts`, `voice.worker.ts`) = fallback | native CPU (C + ONNX Runtime) | S22, 77 s of sound: 3.3 / ~10 / 2.2 / 2.3 s (page 27.7 / – / 29.5 / 30.9) | Potente ~10 s the first time | **native (18 Dec), closed by him**; CPU on purpose: NNAPI took ~160 s (tiny model, one 16 ms frame at a time) | Potente = page (p95 0.45 dB); the others differ (newer / other RNNoise model), kept native by his choice | done; left: he listens to Normal / Aislar / Quitar, a source > 10 min |
| F6 | Quitar silencios | `src/lib/videoTools.ts:52` `quickRemoveSilences`, `src/lib/cuts.ts:59` `findSilences`; panel `src/components/VideoTools.tsx:91` `SilenceQuickPanel` | JS (decode + 20 ms windows) | not measured | **own loader** (feedback 7): panel passes `setP` so `beginTask` is skipped (`videoTools.ts:67`) and shows its own `JobProgress` (`VideoTools.tsx:113`) | No GPU needed; just use `busy.ts` | same cuts (unit tests exist) | S · low · P1 |
| F7 | Ritmo / beats, Sincronizar audio, lip-sync analysis | `src/lib/beatsMath.ts:6`, `src/lib/audioSync.ts:33`, `src/lib/lipSync.ts:133` | JS | not measured | none known | No GPU needed | unit tests exist | — · P4 |
| F8 | Grabar voz | `src/lib/recordVoice.ts:28`/`:72` (MediaRecorder, `:120` `toWav`) | WebView MediaRecorder | not measured | none known | No GPU needed | — | — · P4 |
| F9 | Texto a voz (Piper) | `src/lib/tts.ts:103` `synthesize`, `src/ai/tts.worker.ts:109` `createSession` (→ native ORT on Android), phonemizer WASM | `worker` + nCPU (ORT) + `WASM` | not measured | unknown | already native for the model; phonemizer stays WASM unless measured slow | same voice | — · P4 |

## G. Music library

| # | Item | Code | Runs on | S22 | Problem | Native | Must stay · check | Size · risk · prio |
|---|---|---|---|---|---|---|---|---|
| G1 | Download a track | `src/lib/library.ts:84` `importAudio` → `src/lib/platform.ts:64` `fetchLibraryFile`: `CapacitorHttp` `responseType: 'blob'` = **whole file as base64 over the bridge**, then `atob` + a char-by-char loop on the main thread; progress jumps 0.3 → 1 | `bridge` + JS | not measured | **very slow** (feedback 5), no real progress | **No GPU needed**: `Filesystem.downloadFile` (native, already used by `lib/yt`) into the cache dir → `convertFileSrc` → `fetch` blob; real progress events | same file bytes (hash) | S · low · **P1** |
| G2 | «Descargando …» notice | `library.ts:125` (`addFromLibrary`) `setStatus('Descargando …')`; `src/components/Toast.tsx:7`–`:9`: statuses ending in «…» **never auto-hide and can't be closed** | React | — | stays on screen (feedback 6) | No GPU needed: download as a `busy.ts` task (progress + cancel) and drop the toast | — | S · low · **P1** |
| G3 | Listen before adding | `src/components/MusicLibrary.tsx:93` `new Audio()` with the remote URL | WebView `<audio>` streaming | not measured | slow start (feedback 5) | No GPU needed; check whether the slowness is the host (Internet Archive / CDN). Option: native ExoPlayer with its cache | — | S · low · P1 (measure first) |
| G4 | Search (keywords, IA phrase search) | `src/lib/music.ts:314` `filterMusic`, `:413` `searchByPhrase` (CLAP in `src/ai/musicSearch.worker.ts`, transformers.js), `:471` `searchArchive` | JS / `WASM` worker / network | not measured | unknown | No GPU needed for keywords; CLAP text model could use native ORT (it uses transformers.js, not `createSession`) | same ranking | S · low · P3 |
| G5 | Cache of downloaded music | reuse by `fromOrigin(url)` (`library.ts:85`) — only inside the same project; no cross-project cache found | — | — | re-download in each project (not verified by use) | disk cache keyed by URL in the app's files | — | S · low · P2 |

## H. AI

| # | Item | Code | Runs on (Android) | S22 | Problem | Native: GPU · CPU | Size · risk · prio |
|---|---|---|---|---|---|---|---|
| H1 | Subtítulos | `src/ai/captions.ts:114` `transcribe` → `nativeTranscribe`, web fallback `:129` `transcribeWeb` (`whisper.worker.ts`, transformers.js) | nGPU whisper.cpp | ~25 s / 76.8 s; CapCut 12–13 s | slower than CapCut | done; GPU has little left (`effects-ai.md`) | — · P4 |
| H2 | Quitar fondo (photo) | `src/lib/cutout.ts:47` `autoMask`, `cutout.worker.ts` via `createSessionLazy` | nGPU (MODNet / ISNet ncnn) | 0.5 s / 1.3 s | — | done | — |
| H3 | Borrar (MI-GAN / LaMa), Expandir | `src/lib/objectRemoval.ts:143` `eraseOnCanvas`, `inpaint.worker.ts`; `src/lib/aiExpand.ts:157` | nGPU MI-GAN, nCPU LaMa | MI-GAN 1.2 s, LaMa 14.7 s | — | LaMa on the GPU (block 5): 1.2 s; Expandir as one native call (`expandFill`, 22 Dec): 12.75 → ~10 s warm | — |
| H4 | Borrar en vídeo | `objectRemoval.ts:376` `eraseInVideo`; `src/lib/videoErase.ts:9` `PHONE_MAX_SECONDS` | native job, LaMa on the GPU (block 4) | 5 s still, 33 s moving (4.8 s clip) | — | done 19 Dec | — |
| H5 | Ampliar | `src/lib/aiUpscale.ts:164` `upscaleCanvas`, `upscale.worker.ts` | nGPU | 2.2–2.5 s | — | done | — |
| H6 | Cámara lenta fluida | see §0 | nGPU + nCPU | 5.0 / 6.8 s vs CapCut 2 s | slower than CapCut | NEON / GPU detail pass (`native-engine.md` next steps) | M · med · P3 |
| H7 | MediaPipe: segmenter (Efectos IA, video quitar fondo), face landmarker (Retrato, Maquillaje, Iluminación analysis), object / face detector (Reencuadre, Seguir cámara), MagicTouch | `src/ai/segmenter.ts:42`, `src/lib/faceRetouch.ts:89` `createLandmarker`, `src/ai/detector.ts:32` / `:145`, `src/ai/magicTouch.ts:14` | `WASM` + WebGL delegate in the WebView (**not native**) | Retrato open 610 ms; Efectos IA tile 0.8–2.7 s | per-frame video work stays in the WebView | MediaPipe Tasks **Android** (Apache 2.0, same `.tflite` models, GPU delegate) behind one bridge; per-frame video work inside native jobs | L · med · P2 |
| H8 | Estabilizador analysis, Seguimiento (tracker), Seguir cámara «Recuadro» | `src/lib/stabilize.ts:61`, `src/lib/tracker.ts:89` `trackObject`, `src/lib/cameraFollow.ts:72` `followSubject`; `stabilize.worker.ts` (OpenCV.js) | `WASM` worker, 1 thread (WebView isn't cross-origin isolated, `performance.md`) | not measured | unknown | OpenCV Android (Apache 2.0) in a native job (decode with MediaCodec, no frames over the bridge) | L · med · P3 |
| H9 | Seguir cámara loader | `VideoTools.tsx:427` `CameraFollowPanel` shows «Siguiendo… N %» (`:473`) **besides** the busy task (`cameraFollow.ts:82`) | React | — | **own loading** (feedback 8) | drop the panel text, keep `busy.ts` | S · low · **P1** |
| H10 | Traducir vídeo | `src/lib/videoTranslate.ts:57`, `src/ai/translate.worker.ts:33`/`:36` (transformers.js, WebGPU → WASM) | native CPU (block 5, `cpp/words.h`, Firefox models) | 12 lines: web 7–20 s, native 0.2–0.4 s | — | done 19 Dec | — |
| H11 | Model downloads | `src/lib/modelCache.ts:13` `fetchModel` (Cache Storage), GPU files `nativeAi.ts:86` `fetchGpuModel`, ONNX copied to native in 4 MB base64 chunks (`NativeAiPlugin.put`) | `bridge` | not measured | first-use wait | download straight to native files (`Filesystem.downloadFile`) | S · low · P3 |

## I. Photo editor, Retrato, Maquillaje

| # | Item | Code | Runs on | S22 | Problem | Native | Size · risk · prio |
|---|---|---|---|---|---|---|---|
| I1 | Filtros / Ajustar / Efectos on a photo | `gl.ts:895` `ColorPass` (`prepare` = ≤ 1.5× screen copy) | `WebGL` | open 0.5 s, slider 9.8 ms (`performance.md` «Filtros: open») | none | **Not needed** (already GPU, fluid) | — · P4 |
| I2 | Pincel | `src/components/DrawDialog.tsx:103` `drawStroke` | `2D` | 10.9 ms/frame (90/s) | none | Not needed | — |
| I3 | Remodelar | `src/lib/liquify.ts:31` `Liquify`, `:423` `warpGL`, CPU `:279` `warpPixels` | `WebGL` + JS fallback | 23 ms avg, p95 46 | none known | Not needed now | — · P4 |
| I4 | Borrar UI (pincel, Clonar, Mosaico, Desenfoque) | `src/components/EraseDialog.tsx`, `objectRemoval.ts:298` `sourceFrame` | `2D` | open 0.77 s, stroke 13.8 ms, 2 long tasks ≤ 217 ms (`performance.md` «Borrar») | small hitch on finger down (`pushHistory` full-size mask read, suspected) | WebView fix first (smaller undo copy) | S · low · P3 |
| I5 | Retrato (piel, rostro, ojos…) | `src/components/RetouchDialog.tsx:304`, `faceRetouch.ts:177` `detectFaces`, `:466` `faceWarp` | `WebGL` + JS + MediaPipe `WASM` | open 610 ms; Cara/Ojos sliders 37–40 ms; close 6.8 s (background) | sliders ~20 redraws/s | face landmarks via native MediaPipe (H7); passes are WebGL already | M · med · P3 |
| I6 | Luz | `src/lib/portraitLightGL.ts:210` `lightGL` (CPU twin `portraitLight.ts:47`) | `WebGL` | 42 ms/frame, 21/s | below 30 fps | measure; GPU already | — · P4 |
| I7 | Maquillaje products, Cejas, Maquillar a mano | `src/lib/makeupGL.ts:238` `makeupPixelsGL` (CPU twin in `makeup.ts`), `src/lib/faceArt.ts:606` `drawFaceArt`, `src/components/FaceStudio.tsx` | `WebGL` + JS (`2D`) | Cejas slider 10.7 redraws/s; makeup close 9.1 s, **page peak 1.26 GB** (`performance.md`) | memory near the S22 kill line (~1.7–2 GB) | Native only for the save (full-size bake in native memory, tiles) if measured worth it | L · high · P3 |
| I8 | Undo inside tools | `src/lib/backButton.ts:64` `useBack` | JS | — | none | No GPU needed | — |
| I9 | Lote, Collage, Portada | `src/lib/batch.ts:32`, `src/lib/collage.ts:108`, `src/lib/cover.ts` + `src/mobile/CoverPicker.tsx` | `2D` export (`exporter.ts:499` `exportImage`) + worker encode | not measured | unknown | No GPU needed until measured | — · P4 |

## J. Import, projects, export, background

| # | Item | Code | Runs on | S22 | Problem | Native | Size · risk · prio |
|---|---|---|---|---|---|---|---|
| J1 | Gallery + import | `GalleryPicker.tsx:176`, `MainActivity.java:32` `onShowFileChooser`, `src/lib/importFiles.ts:12`, `media.ts:250` `importFile` | MediaStore + file input + JS metadata | `video.import.picker` 19 s / timeout in the perf runs (script waits for quiet, not a real number) | unknown | **No GPU needed** | — |
| J2 | Projects (save / open / autosave / big videos by `sourceUri`) | `src/lib/project.ts:69` `db` (IndexedDB `orion`: `projects`, `blobs`, `handles`), `:166` `saveNow`, `:253` `startAutosave`, `:364` `openProject`, `:135` `toRecord` / `:410` `fromRecord`; `STORE_LIMIT` 300 MB `:17` | IndexedDB in the WebView | not measured | none known | **No GPU needed**. See § Opening existing projects | — |
| J3 | Export entry, queue, page | `src/lib/exportQueue.ts:44` `enqueueExport`, `:75` `runNext`; `src/mobile/MobileExport.tsx:153` `startPhoneExport`, `:229` `useSmoothProgress`, `:269` `PhoneExportScreen` | JS + native | see §0 | — | — | — |
| J4 | Export staging (videos only in the WebView: flattened compounds, reversed, generated) | `nativeExport.ts:144` `stageForNative`, `:170` `stageMedia` → `NativeExportPlugin.java:1255` `stage` | `bridge` (file copy) | not measured | wait before 1 % | write generated media to native files when created | S · low · P3 |
| J5 | Web exporter (fallback) | `src/lib/exporter.ts:342` `exportVideo`, `:169` `createPuller` | `WebCodecs` + `2D` | 215 s for his project | **slow, silent** | keep only as the last resort; make every fallback visible (§ Silent fallbacks) | — · P1 |
| J6 | Photo export, image sequences for tools | `exporter.ts:499` `exportImage`, `:535` `renderFrames` (used by tracker, flatten compound) | `2D` | not measured | — | renderFrames → native frame grabs when the engine is shared | M · P3 |
| J7 | Saving files (non-native export, photos) | `platform.ts:25` `saveFile` (base64 chunks) | `bridge` | not measured | slow for big files | native direct write | S · low · P3 |
| J8 | Leaving the app during export / smooth / subtitles | no service in `android/app/src/main/AndroidManifest.xml`, no notification code in `android/.../java` | — | export **freezes** in the background (`native-engine.md` «Open») | lost time, confusion | Foreground service (`dataSync` / `mediaProcessing` type) + «Exportando N %» notification + `POST_NOTIFICATIONS` | M · med · **P1** |
| J9 | WebView killed (memory) | `MainActivity.java:48` `onRenderProcessGone` (recreates the page) | — | kill near 1.7–2 GB (`performance.md`) | "Leo closed" | less WebView memory as work moves native | — |

## K. Screens, panels, dialogs, progress

| # | Item | Code | Runs on | Cost | Native |
|---|---|---|---|---|---|
| K1 | Home, Welcome, language picker | `src/mobile/MobileHome.tsx`, `src/components/Welcome.tsx`, `LanguagePicker.tsx` | React | start 354 / first paint 744 / list 302 ms (`performance.md` baseline) | No GPU needed |
| K2 | Editor shell: tool bar, sheets (`--sheet-h`, grip resize), docked panels | `src/mobile/MobileApp.tsx:108` | React | not measured | No GPU needed |
| K3 | Panels: Texto, Stickers, Música, Audio, Subtítulos, Velocidad, Lienzo, Formato, Transiciones, Animación, Movimiento IA… | `src/components/*Panel.tsx`, `TextEditor.tsx`, `src/mobile/SpeedSheet.tsx`, `CanvasPanel.tsx` | React (+ thumbnails, E) | text open 157 ms, templates 1.9 s (686 ms freeze) (`performance.md`) | No GPU needed (thumbnails: E) |
| K4 | Configuración | `src/components/SettingsDialog.tsx` | React | — | No GPU needed |
| K5 | Progress: busy card, jobs pill, AI loader, export page | `src/lib/busy.ts:21`, `src/components/JobsPill.tsx`, `ExportJobs.tsx` (`BarLoader` `:15`), `AiLoader.tsx:15` / `:94` `JobProgress`, `MobileExport.tsx:229` | React; export page tuned to not redraw at 120 Hz | export page CSS cost 3–4 s on S22 (`native-engine.md` round 1) | No GPU needed; **one loader** rule (`video-editor.md`) |
| K6 | Runtime translation | `src/i18n/index.ts:169` `watch` (MutationObserver), `:138` `walk` | JS, only when not Spanish | not measured | No GPU needed; with a native UI it would become Android string resources |
| K7 | Themes | `src/lib/themes.ts` (CSS variables) | CSS | — | No GPU needed |

---

## Silent fallbacks today (Android)

**Export → web exporter, whole project, only a logcat line** (`nativeExport.ts:136` `console.info('[native export] not eligible: …')`).
One reason anywhere = the whole project goes slow. Current reasons (`nativeExport.ts`, line numbers in flux):
- `:315` off by pref `orion.nativeExport = 0`; `:322` other track with something that isn't text / image (`overlayOk`,
  `nativeOverlays.ts:61`); `:326` transparent background; `:330` background colour that isn't opaque;
- `:334` **anything but video on the main track** (photos, D18);
- `:212` (`unsupported`) Efectos IA, quitar fondo, blend or chroma together with a non-per-pixel colour, keyframes on
  anything but transform / mask / chroma / opacity / volume (e.g. colour keyframes); `:216` compound with its own
  animation / blend / mask / chroma / transform / crop / flip / opacity / colour;
- `:350`–`:351` blend or effect decoration inside a compound / on an overlay video; `:376` gap between leaves;
  `:382`/`:388` transition next to a compound; `:391` «gl:» transition whose catalog didn't load;
- `:426`–`:428` effect decoration / text / sticker **below** an overlay video, blended sticker over an overlay video;
- native error at run time → web exporter unless `orion.nativeOnly=1`.

**Other silent slow paths**
- MediaPipe (segmenter, face, detector, MagicTouch), OpenCV.js, transformers.js (translate, music AI search, web
  Whisper fallback): WASM in the WebView (H7, H8, H10, G4).
- `createSession` falls back to WASM if the native answer takes > 8 s or fails (`native-engine.md` Phase 1a); GPU
  models fall to native CPU after two strikes (crash guard). Logged only to the console / `nativeAiLog`.
- Nitidez al ampliar: native since 15 Dec (`FsrPass`, D16).
- Music download through base64 (G1).

## Not known (to find out)

- Real distinct fps of the preview on the S22 while playing a heavy project (only rAF intervals were measured).
- Whether `settings.texture` (D17) and colour keyframes are lost or sent to the web exporter.
- Whether E2 / E3 tiles share E1's problem.
- Where the music preview time goes (host vs WebView) (G3); whether music is re-downloaded per project (G5).
- Mask / chroma, coloured background, GL transitions, overlay video with opacity: never run on a device after the merge.
- Media3 `CompositionPlayer` maturity in 1.8.0 for multi-sequence + custom effects (not tried in this repo).

## Duplication found on the way (input for the refactor, `refactor.md`)

- Blend formulas: canvas (`render.ts:398`) vs `BlendOverlay.java` vs cube `blendOnBlack` (`nativeExport.ts`).
- The 16 basic transitions twice: canvas `transitions.ts:129`/`:209` and GLSL `nativeTransitions.ts` (comment says "keep in step").
- Animation sampling: `render.ts:235` `animState` (draw) vs `nativeExport.ts:235` `sampleTransform` (samples the same).
- Blurred background: `render.ts:54` vs `NativeBackground.java` (same maths written twice).
- Same CPU + GPU twins in the photo tools (`makeup.ts` / `makeupGL.ts`, `portraitLight.ts` / `portraitLightGL.ts`,
  `liquify.ts` `warpPixels` / `warpGL`) — intended (fallback + reference), keep but test them against each other.
- Speed audio: `<video>.preservesPitch` (preview) vs WSOLA (export) (F3).
- Loaders outside `busy.ts`: `SilenceQuickPanel` (F6), `CameraFollowPanel` (H9), music download toast (G2),
  `ExportJobs.tsx:15` `BarLoader`, still used on phones (`:50`, `:59`) although the rule says AiLoader only.
- base64 helpers: `nativeAi.ts:130`/`:137` `toB64` / `fromB64`, `nativeWhisper.ts:35` `b64`, `platform.ts:64` loop,
  `nativeOverlays.ts` `toB64`.

---

## Architecture: (a) web UI + full native engine vs (b) native UI (Jetpack Compose)

**(a) Keep the UI in the WebView, move every heavy path native** (what native-engine.md decided on 12–13 Dec).
- How: a native `SurfaceView` under a transparent WebView for the preview; the project goes to native as the same JSON
  `nativeExport.ts` already builds (sent on change, small); the WebView keeps panels, timeline, gestures, handles.
- Pros: every view, setting, gesture, theme, translation and the photo / makeup tools stay **identical** and shared with
  desktop / web; work is incremental (one feature at a time, each installable); the export engine already exists and is
  the base of the preview; no project migration.
- Cost: L–XL for the preview (A1, A4) + closing the fallbacks (D), M for background service, audio native L.
- Risks: keeping DOM handles and the native picture in step (1 frame lag), z-ordering a surface under the WebView, the
  WebView's own memory stays (~300 MB measured), two renderers on Android (native for video, `render.ts` for desktop /
  web) that must look the same → mitigated by shipping the same GLSL from JS (as `NativeShader` already does).

**(b) Rewrite the Android UI in Jetpack Compose**
- Pros: no bridge, native 120 Hz gestures, less memory, one process; the "fully native" ideal.
- Cost: XL × several — ~70 000 lines of TS (`src/`), of which most is UI, panels, text drawing (`textDraw.ts`,
  `avatars.ts`, `stickerDesigns.ts`, `aiEffects.ts` are canvas 2D, thousands of lines) and tool logic. Every future
  feature then has to be built twice (React for desktop / web, Compose for Android). Runtime i18n (Spanish keys) and
  themes need porting. Projects in IndexedDB need a migration.
- Risks: high — look differences (text rendering differs between Skia-in-Chrome and Android Canvas), months without
  shipping, double maintenance forever for a solo maintainer.

**My recommendation (his decision)**: (a). Revisit (b) only for a specific screen if a measured problem can't be fixed
inside the WebView (e.g. the timeline at 120 Hz). A middle step is possible: native views for single hot spots
(the preview surface is already one).

## One render engine for preview and export

- On Android the **native engine becomes the renderer** for both: the same description (`nativeExport.ts` → segments,
  layers, overlays, shaders) builds a Media3 `Composition`; `Transformer` exports it, `CompositionPlayer` (or our own
  player on the same effect list) shows it at preview size (`Presentation` = quality Baja / Media / Alta).
- Every GPU pass exists once (`GpuPass.java` subclasses / `NativeShader` running Leo's own GLSL from `gl.ts`,
  `effectsGlsl.ts`, `glTransitions.json`), so desktop (WebGL) and Android (GLES) run the **same shader text**.
- Overlays (texts, stickers, avatars) are drawn by Leo's JS once per change (not per frame) and handed to
  `Overlays.java` for both preview and export (`nativeOverlays.ts`, one clip = one layer).
- To check "looks the same": a debug hook that grabs frame *t* from the native preview, the native export and
  `renderFrame` and reports PSNR / max diff (there is `__orion.exportVideo` already; add `__orion.previewFrame`).
- Desktop / web: `render.ts` already is the single renderer for preview and export there; nothing changes.

## Opening existing projects without losing anything

- Projects live in the WebView's IndexedDB `orion` (`project.ts:67`): stores `projects` (`ProjectDoc`, `version: 1`,
  `project.ts:47`), `blobs` (media ≤ 300 MB, key `projectId:mediaId`), `handles`; big videos are referenced by
  `sourceUri` (gallery id / content uri) and relinked (`GalleryPicker.tsx:65` `relinkFromGallery`). Scrub caches /
  proxies in OPFS (`orion-scrub3-*`, `orion-px-*`) can be rebuilt.
- **With (a)** nothing moves: native only receives a description built from the open project; the stored format doesn't
  change. New fields still go through `MediaRecord` / `toRecord` / `fromRecord`.
- **With (b)** a one-time migration: the WebView (still shipped) exports each project to app files (`.orion.json` +
  blobs, the format Leo already writes for "Guardar proyecto"), Compose reads schema `version: 1`; keep the WebView reader
  until every project opened once; test by round-tripping his real projects (clip count, media, keyframes, settings).
- Never change `app.orion.editor`, the signing key, the `orion` DB name or `orion.*` keys.

## Plan in small phases (each one installable over «Leo» and measured on the S22)

| Phase | What | Check | Size |
|---|---|---|---|
| 0 | Merge `claude/native-export-complete` (+ the refactor in progress) when he says; **baseline on the S22**: 3 reference projects (his 77 s, the 34 s football, the 4K test): export time, preview distinct fps, scrub distinct pictures, memory | numbers in `performance.md` | S |
| 1 | WebView quick wins from his list: E1 thumbnails, G1 music download, G2 notice, F6 / H9 loaders | his items 2–8 marked ✅ | S |
| 2 | **No silent fallback**: one place decides native / CPU / web with a reason, shown in Configuración › Rendimiento (and logcat); close the easy gaps: D18 photos on the main track, D14 stabilizer, D6 the 8 animations, D9 motion blur, D16 FSR, D10 compound next to a transition, D8 decorations | export of a project using each feature = native, frames vs web | M |
| 3 | Background: foreground service + notification for export, smooth slow, subtitles (J8) | leave the app during an export, it finishes | M |
| 4 | Native preview, step 1: main track playback only, behind a switch, quality Baja / Media / Alta | distinct fps ≥ 30 on the 77 s project; frame vs export | L |
| 5 | Native preview, step 2: scrub (A4), overlays + texts (D1–D4), transitions, audio (A2) | same frame as export; lip-sync | L |
| 6 | Native preview, step 3: effects, masks, chroma, relight, blend; filter / effect tiles from the native pass | frame compare | M |
| 7 | Audio native: mix (F1), GTCRN / RNNoise native (F5), one speed algorithm (F3) | sample compare | M |
| 8 | AI left in the WebView: MediaPipe Android (H7), OpenCV native jobs (H8), Efectos IA / quitar fondo in video (D15), translate (H10) | per tool before / after | L–XL |
| 9 | Photo / Retrato / Maquillaje: only what measures badly (I7 save memory, I5/I6 sliders) | perf script | M |

Each phase: before / after on the S22, frames and sound compared, every CPU / web fallback logged with its reason, this
file and `status.md` updated.

