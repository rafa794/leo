# Photo editor

Photo projects, photo tools (Retoque, Borrar, Quitar fondo, Pincel, Marco, Integrar…), layout on computers and phones. Makeup lives in makeup.md. Read AGENTS.md first.

- **Borrar objetos / «Borrar con IA»**: photos default to **LaMa** ("Alta", Apache-2.0, ~200 MB download, 512×512 fixed,
  a few seconds on a laptop CPU) — it rebuilds the surroundings convincingly; MI-GAN is "Rápida".
- **Borrar en vídeo** (Dec 2026, CapCut's "AI remove", limited): `eraseInVideo` paints the same mask on every frame
  with **LaMa** (was MI-GAN), as a background job (`busy` card + AiLoader, Cancelar) that writes a new generated clip.
  Frames whose surroundings barely changed since the last frame the model filled (`regionChange` <
  `REUSE_THRESHOLD` in `lib/videoErase.ts`, compared to that filled frame, so slow drift still triggers a new run)
  get the previous fill pasted over the grown area: a logo on a steady shot costs a handful of LaMa runs instead of
  one per frame. Meant for small, mostly static things (logos, watermarks); a moving object would need tracking (not
  done). **Android: one native job on the GPU** (`nativeErase` → `EraseVideo.java` + `cpp/lama.cpp`; numbers and how in
  native-inventory.md, block 4), clips up to `PHONE_GPU_MAX_SECONDS` (30 s); the masks are still made by the page (`erasePlan`).
  Without a usable GPU or without the model: `PHONE_MAX_SECONDS` (8 s), as each filled frame takes 10–17 s the old way. The painted mask is grown (`dilateMask`/`growBy`) and the result blended back with a soft edge
  (`softMask`): strokes never cover an object's edge / shadow, and a hard seam looked like a smudge. "Selección
  inteligente" = tap an object (MediaPipe Interactive Segmenter "MagicTouch", legacy API). The same dialog
  (`EraseDialog`, modes) also does Clonar / Mosaico / Desenfoque by hand on photos (baked into a new picture).
- **Borrar, how it stays fluid (23 Dec)**: «Tocar objeto» (1st tap: colour flood fill) and «Lazo» (colours on the loop
  line, then MagicTouch at 5 points) work on a ≤ 1024 / 640 px copy of the tap window / loop box in
  `ai/eraseSelect.worker.ts` (`lib/eraseSelect.ts`, pure parts in `lib/lassoPick.ts`: `tapRegion`, `lassoColours`);
  the pick comes back as a small red ImageBitmap drawn enlarged on the mask, kept for undo as ONE patch (`touchRect`).
  MagicTouch gives its small mask (`selectMaskAt`), drawn enlarged; its 512 px JPEG is made once per working picture
  (`prepPhotoMasks`). «Eliminar» with LaMa takes the mask canvas (`eraseOnCanvas(canvas, maskCanvas, 'high')` →
  `eraseLamaGpu`): only 512 px pictures are read, the fill goes back with its soft edge as alpha + the photo's grain as
  an overlay pattern, in 1024 px tiles (MI-GAN / video / bytes keep the old path). Redo brings back an undone
  «Eliminar» until a new stroke. One name: «Borrar» (title and button). `BrushSizePreview` (all brush tools: Borrar,
  Pincel, Remodelar) shows the brush's real size mid-picture while its slider moves; Clonar's source cross follows the
  finger. Undo / redo in `ToolHead` animate (`.pressed`) and `buzz()`.
- **Borrar, his review (23 Dec, afternoon)**: «Lazo» = MagicTouch first (middle + 3×3 grid inside the loop, points
  inside a kept object skipped; an answer kept when the object lies mostly inside the loop, clipped to it:
  `lassoMasks`), colours only when the AI finds nothing, then the loop as drawn — before, colours went first and a loop
  round a person took hair / eyes / lips. S22: whole girl, ready 0.86 s after release. Picking shows a ripple at the
  finger while the AI looks (no full-screen loader unless the model downloads), then the pick appears bottom-up
  (`.reveal` clip-path + `.sel-sweep` line, 0.5 s). Undo is off with nothing to undo; «Deshecho · 2 de 5» note
  (`.step-note`). The Goma (rubs red away) only with something red. The full-size mask is NOT on screen (`maskRef`, a
  plain canvas); `showRef` (≤ 2048 px) is what you see: brush / goma strokes go there live and onto the mask in one path
  on release (`inkMask`, one undo patch); picks / undo redraw the copy with `show(box)`. He'll redo tool names / icons in another session.
- **Known limits (23 Dec)**: a big hole (a person) on a 28 MP photo is filled at 512 px and enlarged ~13× → soft;
  he asked for a generative «strong» erase (an eye / lips gone, skin in their place, up to ~30 s ok): candidates SD 1.5
  inpainting on the phone (Local Dream / MNN, MediaPipe Image Generator; ~1.5 GB download on first use, never
  automatic), not tried yet.
- **Borrar objetos (beta)**: MI-GAN 512 Places2 (MIT, Picsart) converted to ONNX with the authors' own
  `create_onnx_pipeline.py`, run on the CPU by onnxruntime-web in `ai/inpaint.worker.ts`. The model ships with the app
  in `public/models/migan/` split in two parts (Cloudflare Pages takes files ≤ 25 MiB); the worker joins them. Only a
  crop around the painted area goes to the model (fast on 4K). Photos → a new generated picture; videos → the same area
  repainted on every frame via mediabunny `Conversion` (audio copied). Both switch the clip's media and are undoable.
- **Editor de fotos 0.1.9 (like Hypic)**: the "Retoque" tab / phone tool (`components/PhotoTools.tsx`) holds the tools
  that change the picture itself; each bakes a NEW generated picture (`replacePicture()` in `lib/objectRemoval.ts`,
  one undo step), never touching the original:
  - Face (`RetouchDialog` + engine `lib/faceRetouch.ts`, MediaPipe Face Landmarker): Retrato IA (preset), Rostro
    (slim face, eyes, nose, mouth, smile, chin, forehead = landmark-driven warps), Piel (frequency-separation smoothing,
    wrinkles, dark circles, teeth, brighten), Maquillaje (lips / blush colour blend, brows). WebGL2 with a CPU fallback;
    small faces in full-body shots are found by retrying on tiles.
  - **Borrar › Tocar objeto** has two levels: the first tap = the small thing under the finger (flood fill of the tapped
    colour, kept only if closed and < 3 % of the picture: a pen stroke, a sticker); the same spot again = MagicTouch
    (the whole object / person). «Lazo» raises its colour distance step by step on busy surroundings (hair) and falls
    back to the loop when the AI's answer is just the loop.
  - **No «Aplicar» anywhere in the photo tools (Dec 2026, maintainer's rule)**: what you do is kept when you leave the
    tool — ✕ («Cerrar (se guarda)»), the back button, the rail or another tool (`leaveTools()` / `useLeaveTool(finish)`
    in `lib/leaveTool.ts`, or `useToolSteps(finish, steps, busy)` = that + `useBack` in one call; mode tools register `setModeFinish` through `ToolFooter`, and `closePhotoTool()` runs it).
    Inside a tool ↶ ↷ / ⌘Z ⇧⌘Z go step by step; in the project one ⌘Z undoes the whole tool (`replacePicture` = one
    step). Leaving with nothing changed just closes (no new picture). Retrato opens untouched (no automatic preset).
  - **Viewer mask tools (23 Dec 2026)**: Pincel de ajustes and Cambiar color share `photo/MaskStage.tsx` (ZoomStage:
    two fingers zoom, one paints / taps; `prepareBase` preview ≤ 1400 px; only the changed rectangle is redrawn;
    `bakeWithMask` keeps the work on leaving) and `lib/paintMask.ts` (the mask canvas IS the pink tint on screen, so the
    loupe sees it; every stroke / tap = a step storing only its rectangle, ↶ ↷ + back button via `useBack`). The brush
    size ring = shared `BrushSizePreview` (same file as Borrar's branch). Capture the mask before any await when
    baking: the phone sheet unmounts the panel while it is kept (old Pincel bug, e2e test re-enabled).
  - **One ↶ ↷ (his rule, 23 Dec)**: no undo buttons inside a viewer tool; the editor's main ↶ ↷ (phone pill, desktop
    top bar) use the open tool's steps (`useOpenToolSteps()` in `lib/backButton.ts`; tools call `toolStepsChanged()`).
  - **Cambiar color in two steps** (his choice after trying it, 23 Dec): 1. «¿Qué quieres cambiar?» tap → zone marked
    pink, nothing recoloured; «Retocar zona» = Añadir / Quitar. 2. «Nuevo color» swatch / any / eyedropper (next tap).
  - **Cambiar color** (his choice, 23 Dec): tap = the connected area of that colour (`lib/recolor.ts`, YCbCr distance,
    brightness half weight), «En toda la foto» = every such pixel; «Rango» redoes the last tap; Añadir / Quitar paint;
    pick happens where the finger LIFTS (loupe while down). Natural recolour: hue rotated to the new one, colourfulness
    scaled, brightness 60 % of the way, «Intensidad» blends. Old `adjust.replace` (shader, whole photo) still renders.
  - Phone hides Tamaño and Niveles (his call, 23 Dec); computers keep them.
  - Remodelar (`LiquifyDialog` + `lib/liquify.ts`): push / twirl / pinch / bloat / restore on a displacement field.
  - Pincel (`DrawDialog`): pen / neon / marker / emoji pattern / text along the stroke / eraser → a transparent PNG the
    canvas' size added as its own layer. "Formas" = code-drawn shapes in the stickers panel (colour editable).
  - Mejorar calidad ×2/×4 (`lib/aiUpscale.ts`, Real-ESRGAN general x4v3 BSD-3, tiled in a worker, background job);
    in a photo project the canvas grows with it (the export is the project size).
  - Ajustar: one-tap Automático / Mejorar / Intensificar color / Borrar neblina / Flash / Iluminación
    (`lib/autoAdjust.ts`, they only SET normal sliders), new Exposición, Claridad, Borrar neblina, Grano and HSL per
    colour band (`adjust.hsl.<band><H|S|L>`, optional fields: old projects unchanged). Effects got an "Artístico" group
    (sketch, watercolour, oil/Kuwahara, cartoon, halftone, pastel) — the free answer to generative "AI effects", which
    need a GPU / a server and are NOT offered.
  - Fondo del lienzo (`settings.bgStyle`: colour / blurred copy of the main picture / transparent → PNG).
  - Collage (`lib/collage.ts`: a plain-colour base picture + each photo as a cropped layer) and Editar en lote
    (`lib/batch.ts`: edit the first photo, save all with its adjust / filter / effect) from the start screens.
  - Sliders stick to 0 / 100 % / right angles while dragged near them (magnet in `Prop`, with a buzz on phones).
- **Phone photo editor layout (like InShot)**: one tool row (Lienzo, Filtros, Ajustar, Efectos, Efectos IA, Fondo,
  Retrato, Stickers, Texto, Añadir foto, Borrar, Mejorar, Quitar fondo, Pincel, Maquillaje, Recortar, Marco, Girar…),
  undo / compare / full screen float on the picture, no layers bar; tool panels DOCK under the picture
  (`.m-sheet.dock`, title + ✓) so it stays visible; Stickers / Texto still slide up. Lienzo = `mobile/CanvasPanel.tsx`
  (shape tiles with network glyphs, photo size slider, fit / fill, align).
- **Quitar fondo (photos, 0.1.11)**: `CutoutDialog` + `lib/cutout.ts` + `ai/cutout.worker.ts`: Recorte = MODNet
  (Apache-2.0, Xenova uint8 ONNX, 7 MB, people), Preciso = ISNet general-use (Apache-2.0, 179 MB, any object, 1024²),
  Tocar = MagicTouch (taps add up), Borrador (erase / restore brush on the mask), Contorno (dilated silhouette + shadow),
  Fondo (transparent / blur / colour / gradient / another photo). Opens untouched (no automatic cut); works on a ≤ 1600 px copy, ✓ bakes full size
  (`replacePicture`, PNG when transparent). BiRefNet-lite (MIT) was tried: std::bad_alloc in WebAssembly at 1024 px.
  Videos keep the live MediaPipe `removeBg`.
- **Pincel / Marco / Recortar / Girar 0.1.11 (like InShot)**: Pincel (`DrawDialog`) is full screen on every device:
  undo / redo · reset · ✓, size + opacity sliders, a white → rainbow → black colour bar, brush tiles drawn by the stroke
  code itself (pen, calligraphy, dashed, arrow, neon, crayon, highlighter, emojis, text, eraser); strokes are point lists
  replayed (so redo works). Marco = `settings.frameShape` (11 shapes in `lib/frames.ts`, `shapeFramePath`): everything
  after the background is clipped to it in `render.ts` (first shape on plain black switches the background to blur);
  the decorative `settings.frame` stays below it. Phone crop bar = ✕ · reset · ✓ + shape tiles with network glyphs; the
  size sits on the box (`SizeLabel`, tap to type it). Phone "Girar" = Voltear · Girar (baked) · Ángulo · Ampliar (base
  clip `transform.rotation` / `scale`, auto-zoomed so no corner shows); the separate Enderezar tool left the phone row.
- **Two loaders only (his choice 23 Dec, `src/components/loaders/`, shared with video later)**: (1) **quick** =
  `quickCover()` / `<QuickLoader>` (≤ ~3 s: opening a photo project «Preparando foto» via `prepOverlay`, Retrato /
  Maquillaje opening, Remodelar, Quitar fondo's tap and «Aplicando…»): the editor blurred behind, getting sharp, a pill
  with a ring (real % or a turning arc) and the step; only its ✕ and back work (✕ without `onClose` = `pressBack()`,
  what the phone's back does). (2) **IA o largo** = `<WorkLoader>` (Quitar fondo, its inspector switch and Efectos IA
  waiting for the person model, Mejorar's quick cover, Ampliar con IA, Integrar (now cancellable: `integrateLayer`
  takes a signal), the faces model download, Guardar foto): the first 3 s it IS loader 1 (a job done sooner never shows
  the dots), then a grid of dots breathing (CSS transform: the compositor's) that take the photo's colours as the work
  advances (`photoDots.ts`: the thumbnail shrunk by `createImageBitmap`); the real step above, the real % below
  (none without a real number), Cancelar always (default = back). With the dots (from the start, his choice 23 Dec;
  no 8 s wait) Leo the dog runs under them (`leoGame.ts`, lazy; from Rafa Store's `leo.js`: SVG skeleton + IK +
  springs, pixelated on 96 × 80 at 13 fps, the physics every frame is arithmetic only) and pixel obstacles (bone,
  stone, cone) come from the right on Web Animations at 120 px/s (positions from the clock, no page reads); a tap =
  jump (on the real clock too), a hit = stumble + count back to 0, best in `orion.leoBest`; its ✕ = pref `leoGame`
  off (Configuración › Edición brings it back). Small rings (jobs pill, project saving, music…) and the in-panel `JobProgress` line stay. Since 23 Dec video uses them
  too (his «en todos los sitios»): AI covers, desktop export, Auto-edición and the voice (`onCancel={null}` + «Seguir
  editando»: they can't be stopped), «Preparando tus clips». `AiLoader` (orb), `BarLoader` and `loadingTips.ts` are gone;
  the phone's export page (`PhoneExportScreen`) stays as it is.
  Borrar (23 Dec, after merging `claude/foto-borrar-81edd2`): opening = loader 1, «Eliminar» = loader 2 with Cancelar
  (the result is dropped: `dropped` ref), the AI's first download = loader 2, the save = loader 1; its lasso sets
  `busy = "select"` but shows a loader only while the model downloads (`dl`); the first «Tocar objeto» tap none.
  S22 (23 Dec, `window.__orionLoaderTest(ms)` = loader 2 alone, measured over adb): no task over 50 ms from either
  loader or Leo; frames p50 12 ms (dots) / 17 ms (dots + Leo), p95 25–27 ms; an 8 ms-chunk page job got 65 / s without
  a loader, 76 / s with the dots, 63 / s with Leo (Leo ≈ 7 ms of page time per drawing, 13 a second). With the obstacles
  (23 Dec, auto-jumper): still no task over 50 ms; 83 / s without → 84 / s loader 1 → 75 / s dots + Leo + obstacles;
  frames p95 12 → 20 ms. Hit box made forgiving (feet 84–108 px, 5 px of height to spare). Quick "Mejorar" works on a ≤ 1600 px copy
  (`QUICK_INPUT`) ×4. `ZoomStage` = two-finger pinch / ⌘+wheel zoom (+ a bottom bar `.zoom-btns`: − · % with presets · + | fit · `extra` buttons · full screen = the stage alone, photo centred on black, Esc exits; no native slider) for Remodelar, Retrato and Borrar (brushes keep
  their on-screen size, so zooming in = finer work); `onPinchStart` drops the dab the first finger began. Borrar is
  like InShot: pick Borrar (LaMa; «Básico» / MI-GAN removed 23 Dec, his choice) / Clonar / Mosaico / Desenfoque, then undo · redo · «Eliminar» ·
  ✕ with tap-to-pick / «Lazo» (first what stands out from the colours ON the loop line — `contrastPick`, catches pen strokes / stickers; else MagicTouch at a few points inside it; else the loop itself) / brush / eraser; each «Eliminar» bakes into the working picture, ✓ saves. Projects: long press
  (or ⌘/Ctrl + click, or «Seleccionar» on computers) selects several to delete; deletes ask with Leo's own
  `askConfirm()` (ConfirmDialog), never `window.confirm` (Android showed its system box). The heart mask in `gl.ts` and
  its outline in `MaskOverlay` are the same shape (two circles over a V, stretched to the box).
- **Speed + layers (0.1.11)**: `gl.ts` uploads a still photo to the GPU once (`uploaded`; re-uploading 12 MP on every
  redraw made dragging masks / layers stutter on phones); the blurred canvas background is blurred on a ⅛ copy and
  cached per picture; MaskOverlay coalesces moves into one store update per frame. Phones' «Mejorar» is NOT the AI model any more
  (`quickEnhanceClip`: FSR ×2 when small + clarity + levels, ~1 s): the AI upscaler costs ~2 TFLOP per megapixel
  (7.5 s per 400 px tile on an M-series Mac, single thread), minutes on a phone. The AI stays on computers.
  **Mejorar memory (23 Dec, item 9 of `docs/feedback/2026-12-foto`)**: after Mejorar the editor lagged and Leo ran out of memory on
  the S22. Causes: «Más calidad con IA» allowed 8192 px / 40 MP on an 8 GB phone (12 MP ×2 → ~7300×5480); the FSR pass
  (`upscalePass`) and the clarity canvas stayed at the photo's size for good (~4 × 48 MB at 12 MP); a full-size CPU canvas
  (`willReadFrequently`) and the JPEG encode on the page; and the player kept every tool's picture decoded. Now: on phones the
  result is at most `EDIT_SIDE` 4096 px / `EDIT_PIXELS` 16 MP, quick and AI (`aiUpscale.ts`; the model still works ×4, so a
  smaller result is its ×4 picture shrunk = more detail per pixel; the AI input is never bigger than that result); a photo
  bigger than that is shrunk first and then FSR-sharpened 1:1 (FSR's own limit is 4096, so 28 MP photos used to get no
  sharpening at all); `upscalePass.release()` / `clarityRelease()` after use; both paths save through `replacePicture` (stand-in
  on screen, encode in a worker, canvas freed); `player.prunePictures` lets go of pictures no clip shows (photo mode, 2 s after
  the change). S22, 12 MP: result on screen 0.6–1.4 s, dragging the photo 120 frames/s before and after, memory flat over 4
  Mejorar in a row (see performance.md). Computers keep 8192 / 40 MP.
  **Before / after divider**: `usePhotoUi.split` (0…1 across the visible photo, null = off). Phone «Mejorar» panel: on by itself
  when a Mejorar ends, «Comparar» toggles it, off when the panel closes. The original is drawn INSIDE `.canvas-wrap`
  (`.compare-box` clipped at the divider, the `<img>` placed with the clip's transform like `drawMedia`), so zoom and pan are
  shared; the handle (`SplitHandle`) stays on screen at its size and only spans the visible photo. The hold-to-compare buttons
  use the same box (they used to show an unzoomed original over a zoomed photo). Not done: framing the face when comparing (no
  face box is cached for photos). Photo layers: a red ✕
  on the selected layer's corner (`DeleteHandle` in Preview, from `player.hits`) and «Eliminar» first in the phone bar;
  «Borrador» (`openCutout(id, 'eraser')`) rubs parts of a layer away with what is under it drawn behind (exportImage of
  the lower tracks + the layer's hit box), erased parts as a faint ghost. «Tocar» in Quitar fondo starts afresh; MagicTouch retries on the CPU (and stays there) when the GPU returns an empty mask OR fails inside MediaPipe — Android WebViews throw "segmented_masks.size() == …"; seen on the emulator. The phone back button needs MainActivity's OnBackPressedCallback (WebView goBack), Capacitor alone closes the app.
  "Luz" (no "IA" label): Luz de cara = exposure gain on faces, Contraluz = lifts the PERSON only (selfie segmenter
  person map, `portraitMasks`), Brillo del pelo = gel / gloss on any colour. Photo editor's gallery: photos only, sortable.
- **Back button + layer eraser (0.1.11)**: the phone's back button = undo (`lib/backButton.ts`: one extra history
  entry, `popstate`, no native plugin). Tools register `useBack()` (Pincel, Remodelar, Borrar, Quitar fondo /
  Borrador, Retrato — which now has its own ↶ — and the crop bar): last stroke first, then close; the editor falls back
  to undo → close panel → deselect → start screen. Hints over a picture (`.retouch-status`) are a bottom bubble with
  `pointer-events: none` (the full-cover hint ate every «Tocar» tap on phones). Borrador on a layer: two fingers move /
  turn / resize the layer (`ZoomStage onTwoFingers`, saved into its transform on ✓), a see-through slider (view only),
  and «Lazo»: a loop around what to keep → MagicTouch on a crop around the loop snaps to the object's edges (∩ the
  loop, widened a little), falling back to the loop itself. It is a PROPOSAL first (pulsing tint + white edge,
  ✓ Aplicar / ✕ / «Mi lazo»); ISNet is used on the crop when «Preciso» is downloaded, else MagicTouch at 5 points (union).
- **Integrar (photo layers, 0.1.11)**: `lib/integrate.ts` (+ pure maths in `integrateMath.ts`, unit-tested): Face
  Landmarker on the layer and on what is under it (exportImage of the lower tracks) → least-squares similarity on
  eyes / nose / mouth / chin → the layer's transform; per-channel skin mean / spread matched (inner face box); alpha
  feathered inwards; the edge difference filled inside by push-pull (cheap seamless clone). Bakes a PNG
  (`replacePicture`), `clip.integrateFrom` = the picture before, so the sliders redo it from there. No faces → light
  and edges only (status says so). Phone: layer tool «Integrar» (docked panel); computer: rail «Fondo» → Integrar and the layer's menu. Computers also get «Lienzo» (mobile/CanvasPanel) and «Mejorar (rápido)» in the rail.
- **Phone layout pass (23 Dec 2026, his canvas «Leo · Propuesta de diseño móvil (foto)»)**: «Leo» theme = graphite +
  caramel (`--accent #e0a15e`, picked = `--hi` ring), Manrope (`@fontsource-variable/manrope`, imported in main.tsx), one
  `Range` look (hairline rail, pearl knob). Phone panels use `mobile/Tiles.tsx` (rules in phone-and-donations.md);
  photo panels fit their content (max 40 %, scrolling ones pull up to 70 %). Girar (`RotateTools`), Perspectiva
  (`StraightenPanel` compact branch), Lienzo (`CanvasPanel`) and Ajustar (`AdjustTab` compact + photo branch: Auto ·
  18 settings · HSL tiles, one `Prop`) follow it; «Tamaño» is computers-only. Also done: Maquillaje from its tool = only makeup (`onlyMakeup` in
  RetouchDialog; options above the categories; studio sections inside the dock, coach at the bottom, no −/+ zoom on
  phones); home = Vídeo · Foto · Collage rows, projects inside each (`MobileHome` `inside`); opening `lib/leoIntro.ts`;
  icon = pixel face (public/leo-face.svg, all launcher PNGs); Configuración phone rows + explanation sheet
  (`Row` compact), Leo switch, «Letra» (`lib/appFont.ts`, `--app-font`).
- **Photo tools: same tools, same order on phones and computers.** Groups: Editar (Lienzo, Recortar, Girar y ampliar,
  Enderezar y perspectiva, Cambiar tamaño) · Ajustar (Ajustes, Niveles, Curvas, Cambiar color, Pincel de ajustes,
  Mejorar) · Filtros / Efectos / Efectos IA / Artístico / Texturas · Retoque (Retrato, Maquillaje, Remodelar) · Borrar
  (IA, Clonar, Mosaico, Desenfocar) · Recorte (Quitar fondo, Borrador, Integrar) · Marco (marcos, Máscara, Fondo del
  lienzo) · Texto, Stickers, Pincel, Añadir foto. Computers: `PhotoRail` groups; phones: the tool row with a thin line
  between groups (`Tool.sep`). A tool's panel is ONE component, `PhotoToolBody` (PhotoRail.tsx), shown in the left panel
  on computers and docked under the picture on phones (`sheet.kind === 'ptool'`; its ✓/✗ closes the sheet). Adding a
  photo tool = add it to BOTH lists (and its search words in `lib/toolSearch.ts` WORDS, translated in en/fr/pt.json). The slow AI upscaler is on phones too, folded under «Mejorar» («Más calidad con IA (lento)»).
- **⌘Z / Ctrl+Z inside a tool (computers)** = that tool's last step, **⇧⌘Z / Ctrl+Shift+Z / Ctrl+Y** = redo (`useBack(fn, { can, run, canRedo, redo })` in `lib/backButton.ts`; every tool also shows ↶ ↷ buttons):
  never closes the tool and never undoes the project behind it. A full-screen tool's head is `ToolHead`
  (`components/ToolHead.tsx`: ✕ · undo pill · title · its own buttons), its tile rows `ToolTiles`, press-to-compare
  `HoldCompare`; dialogs use `components/Modal.tsx`. Borrador on computers has «Mover» (drag = move,
  wheel = size, ⇧ + wheel = turn). The photo sidebar's layer panel has Borrador / Quitar fondo / Integrar buttons.
  Text layers in the photo sidebar sit inside `.panel-body` (scroll + margins). Every brush tool (Quitar fondo / Borrador,
  Pincel, Borrar, Remodelar) draws its real size as a ring around the pointer (`.brush-ring.cutout-ring`, cursor hidden).
  A designed sticker's text / colours (`DesignEditor`) are in the photo sidebar and in the phone's «Sticker» clip tool.
  **Any new MediaItem field must be added to `MediaRecord` / `toRecord` / `fromRecord` in `lib/project.ts`**, or it is
  lost on reload (`design` and `animated` were, until 0.1.11: stickers stopped being editable / animated after reopening).
- **Photo tools on computers open INSIDE the editor** (like BeFunky): below the top bar and right of the rail
  (`--tool-top` / `--tool-left`, measured by App), the tool's options in a 300 px column on the left, the photo filling
  the rest, a zoom bar at the bottom (ZoomStage: − · % presets · +, fit, full screen). Pure CSS (`@media (min-width: 821px)`):
  `.doodle` tools (Borrar, Pincel, Remodelar) and `.modal.portrait` ones (Quitar fondo, Retrato) — phones keep the
  full-screen layout. Mouse panning in ZoomStage: plain drag where clicks don't paint (`dragPan`, Retrato), and in every
  tool with the middle button or Space held (brush tools keep the left drag for painting). Don't put inline `position` on a `.portrait-stage` (it must be `fixed` there). Pincel has no zoom yet.
- **Photo search 🔍 (0.1.11)**: first rail group «Buscar» on computers, first tool «Buscar» on phones; one component
  (`components/ToolSearch.tsx`) + pure matching (`lib/toolSearch.ts`, unit-tested): every tool (each platform passes its
  own, with how it opens), every effect (not `motion` ones) and filter; whole-word matching on label / group / what
  people call it (WORDS lists, only for tools, translated whole so "hair" works in English). Picking an effect or filter
  applies it to the layer and opens its panel. «Artístico» lives inside Efectos on both platforms (16 looks: the new
  130…137 codes are a block in `effectColor` in gl.ts — `color2` must skip them).
- **Photo editor** (like InShot, picked on the start screen): a photo project is a
  normal project with `settings.mode = 'photo'` — the picture on the main track, texts / stickers / other pictures as
  layers above it, everything at t = 0 (a store subscription in `lib/photoMode.ts` keeps every layer at start 0 and
  as long as the picture, and the time at 0; since 0.1.11 the base picture moves / resizes / turns on the viewer like
  any layer (`fixedOnViewer().still` is empty; «Encajar» in the photo sidebar resets it); `addMediaClips` puts new media on overlays). So it reuses all the
  picture tools: crop / rotate, adjust, filters, effects, masks, background removal, AI erase, texts, stickers; the
  export dialog is photo-only (`exportImage`). No timeline → the "Capas" bar; no time-based things (animation,
  keyframe buttons, tracking, voice, captions, transitions, audio) are offered. "Editar este fotograma como foto"
  (camera button in the transport / phone controls, right click on the viewer, ⇧F) renders the composed frame at
  the project size into a new photo project with `settings.from` = the video project ("Volver al vídeo").
  The future AI photo tools (detail / upscale, expand) belong here.
- **Photo export (beta)**: `exportImage()` in `lib/exporter.ts` renders one frame (the playhead) with the same
  renderer; the export dialog has "Vídeo / Foto" and opens on Foto when the project only has pictures.

**«Ampliar con IA»** (Dec 2026, CapCut's "AI expand", photos only): `lib/aiExpand.ts` + `components/photo/Expand.tsx`
(PhotoTool `expand`; desktop rail group "Bordes y fondo", phone row «Ampliar IA» after «Borrar»). Pick Libre / 9:16 /
16:9 / 1:1 / 4:3 / 4:5 plus «Más espacio alrededor» (0–100 %); `expandLayout` gives the smallest canvas of that shape
holding the photo (centred) + the extra, capped at 8000 px long side. The fill is LaMa through `eraseOnCanvas(…,'high')`
on 512 px windows (`expandTiles`: overlapping by ¼, nearest to the photo first, each only fills pixels still unknown so
it sees earlier fills). Photos are worked on a copy ≤ 1600 px long side; the result is that copy enlarged with the
untouched full-size photo drawn on top (only the new borders are AI). Base photo: canvas size changes and layers stay
on the same spot of the photo (like `applyGeometry`). Background job with cancel (`syncTasks('expand')`). The panel says
it works best with simple backgrounds — LaMa continues textures, it doesn't invent objects. Unit test:
`tests/unit/aiExpand.test.ts`.

## Undo / redo: one control (23 Dec 2026)

- **`UndoPill`** (`components/UndoPill.tsx`, CSS `.undo-pill*` in styles.css) is the only undo / redo control of the
  photo editor: main view (project `past` / `future`), Lienzo (same project history), every `ToolHead` tool (Borrar,
  Quitar fondo, Retrato, Dibujar, Remodelar) and Maquillar a mano. Round buttons inside the oval (the old square
  `.icon-btn` hover stuck out of the pill on phones), a 0.82 squeeze on press, `buzz()`. Each arrow is enabled only while
  there is a step that way, dark grey otherwise; **no number badges** (tried, he rejected them 23 Dec).
- **`Steps<T>`** (`lib/steps.ts`) is the shared undo / redo stack for tools (push / undo / redo / drop / limit).
  Remodelar uses it; the other tools still keep their own refs (same behaviour) and can move to it one by one.
- **Pending (his choice, 23 Dec): in the project, undo stroke by stroke instead of one step per tool.** Not built:
  tools only make a full picture when closed, so each stroke would need its own rendered picture in the project
  history (memory on phones) or the tool's diffs replayed. Needs its own session.
- Photo projects never load the native (Media3) preview: `nativePreview.enabled()` is false in photo mode; opening one no longer waits for a sound mix behind «Preparando foto» (25 Dec 2026).
- Opening a photo project (phone): its cover (640 px) shows at once in the preview (`lib/openCover.ts`) until the player draws the real photo (was ~1.5 s black on the S22: read + decode + first WebGL pass); face effects use the screen-size copy, faces are looked for 0.5 s after the first draw (first GPU detection ~3 s). Measured 25 Dec 2026: photo on screen 0.15 s after the tap, the face effect ~6 s later the first time.
  A NEW photo project from Leo's gallery: the picked photo's grid thumbnail is the cover at once, upgraded to a 960 px
  copy (`Gallery.preview`) while still showing (`coverFromGallery` + `upgradeOpenCover`); tapping «Foto» also calls
  `colorPass.preheat()` (1×1 draw once the program compiles) so the first real WebGL pass doesn't freeze ~0.6 s. `newPhotoProject` makes the empty photo project FIRST and calls `opts.ready` (editor shown,
  gallery closed) before reading the photo, so the start screen never flashes. Measured 25 Dec 2026 (S22, CDP, tap on
  «Añadir»): editor + cover 0.20 s, real photo 0.83 s. The empty project takes the cover's shape (`measureOpenCover` →
  `openCoverSize`, from the upright thumbnail: MediaStore width / height ignore rotation), so a 9:16 photo is never
  shown cropped to 16:9; the «add your videos» hint is hidden while a cover shows.
- **Phone photo export = the video one** (25 Dec 2026): top-bar chip (size: 1080p / 2K / 4K / Original) → sheet `PhotoExportSettings` (Tamaño slider + Formato JPG / PNG, estimated MB); «Exportar» queues it (`enqueueExport(…, photo)` → `runPhoto` in exportQueue.ts) and `PhoneExportScreen` shows the progress and «Foto lista». Measured on the S22, 28 MP JPG: draw 0.3 s, encode 1.5 s (browser libjpeg-turbo; native would be the same library plus a 113 MB pixel copy, so it stays web), save 0.3 s.

## Black viewer after effects + undo (25 Dec 2026)

Cause (reproduced on the S22): `usePhotoUi.tool` stayed `brush` / `replace` after its phone sheet closed some other
way (dragged down, undo, another sheet). `BrushOverlay` / `RecolorOverlay` then had no `base` and drew an empty,
opaque `.photo-overlay` over the photo; the state is global, so other projects stayed black until Leo restarted.
Fix: `MobileApp` closes a brush / replace tool whenever its sheet isn't open (keeping the work), and the overlays
return `null` while not ready. Also `colorPass` (`gl.ts`) no longer switches itself off for good when the WebGL
context is already lost, and returns `null` if it is lost while drawing. Checked on the emulator (drag sheet down;
effects → Pincel → undo ×5); his hand try on the S22 pending.

- **Texturas (25 Dec 2026)**: tapping a texture shows ONLY its settings (`TextureDetail` in `Looks.tsx`): ✕ undoes every
  step since it opened, ✓ keeps; both return to the grid. Phone back there = undo the last step, then back to the grid.
- **Android back button**: `MainActivity` calls `window.__orionBack()` (`lib/backButton.ts`) instead of `WebView.goBack()`:
  history entries pushed without a tap can be skipped by the WebView, which closed the app instead of undoing.
