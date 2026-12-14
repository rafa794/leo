# Video editor

Timeline, keyframes, playback / scrubbing, transitions, video tools, import, phone timeline. Read AGENTS.md first.

> Pending phone-editor work (27 items, Dec 2026): `docs/feedback/2026-12-video/README.md`.

- **Keyframe curves**: a key may carry `e` ('in' | 'out' | 'inout' = Aceleración / Desaceleración / Aceleración y
  desaceleración; none = Lineal): how the movement from the PREVIOUS key arrives at this one, like CapCut (`ease()` in
  `lib/keyframes.ts`; the first diamond has none). Set per diamond (all properties at that time) from its menu
  (`components/keyMenu.tsx`): right click on computers, tap on phones. Moving / re-valuing a key keeps its curve;
  reversing a clip mirrors them (`reverseKeys`).
- **Picked keyframe (computers)**: clicking a diamond picks it (`lib/keySelection.ts`, `.kf.picked`); ⌫ / Supr then
  deletes that keyframe instead of the clip. Clicking elsewhere in the timeline or selecting another clip forgets it.
- **Nitidez al ampliar** (pref `sharpZoom`, on by default): a picture drawn bigger than its own pixels (×1.15+) is
  enlarged with AMD FSR 1 (EASU + RCAS, MIT, `lib/upscale.ts`), only the visible part (`enlargeSharp` in `render.ts`
  maps the canvas corners back through the context's transform). Same in preview and export; falls back to the plain
  picture without WebGL2. For PHOTOS there is an AI upscaler (Real-ESRGAN, see "Editor de fotos 0.1.9"); for video it
  stays parked: too slow on CPUs.
- **Speed keeps the pitch** (like CapCut): `clip.changePitch` ("Cambiar tono del audio", off by default). Preview:
  `<video>.preservesPitch`; voice-effect preview and the export mix: WSOLA in `lib/timeStretch.ts` (40 ms grains,
  ±8 ms similarity search on a decimated mono copy; ~0.3 s per minute of stereo).
- **Trackpad twist** sticks at 0° / 90° / 180° only within ±1° (`TWIST_SNAP`): ±4° made it jump from 0° to 4.4°.
- **Phone keyframes**: diamonds are drawn on every clip in `MobileTimeline`; on the selected clip tap = go there + menu,
  drag = move (whole frames). Desktop timeline zoom keeps the moment under the pointer (pinch / ⌘+wheel) or the
  playhead (slider, + / −) in place.
- **Video tools 0.1.11 (after a CapCut / InShot toolbar comparison)**, all on the device, panels in `VideoTools.tsx`
  (minimal; phones: docked under the video — `.m-sheet.dock` now in the video editor too, every `.m-app` child pinned to
  grid column 1 or the grid invents a 2nd column; computers: inspector Audio / Velocidad groups, top-bar ⧉ Reencuadre,
  timeline menu «Intercambiar», Audio › Voz en off › Grabar). Engine `lib/videoTools.ts`:
  · Quitar silencios: `findSilences` (20 ms windows vs the clip's loud 95th percentile) → `removeRanges` →
    `keepPieces` (lib/cuts.ts, pure, tested: pieces back to back, source time kept, fades / transition on the ends).
  · Editar por transcripción: Whisper (ai/captions `transcribe`) on the clip's own sound → phrases → same cut.
  · Ritmo: `beatsMath.ts` (onset curve + autocorrelation tempo + phase), `clip.beats` in SOURCE seconds; yellow dots on
    clips (`BeatDots`), and `beatTimes()` joins the magnet's snap points on both timelines.
  · Efectos de voz: new `AudioFx` values (robot, chipmunk, deep, monster, echo, cave, radio, phone) rendered by
    `voiceChanger.ts` (Web Audio offline + WSOLA pitch) inside ai/voice.ts' decodeWithFx → preview cache + export.
  · Grabar voz: `recordVoice.ts` (MediaRecorder, the video plays meanwhile, lands at the start time). RECORD_AUDIO in
    the Android manifest, NSMicrophoneUsageDescription in the mac build.
  · Curva de velocidad: presets → the clip becomes a COMPOUND of 18 constant-speed pieces (`speedCurve.from` = the
    original, to change / remove), so preview, export, audio and keyframes need no variable-speed code.
  · Intercambiar: an overlay and the main clip under it swap content (each slot keeps timing / position).
  · Reencuadre: object detector (people + sports ball) at 4 fps on each main clip → smoothed focus → `transform.x`
    keyframes + cover scale, project set to 9:16 / 1:1 / 4:5.
- **Start-screen shortcuts, Montaje, Portada (0.1.11, like the row outside CapCut's editors)**: `lib/homeShortcuts.ts`
  (`SHORTCUTS`, `runShortcut`, `pickForShortcut`; rendered by `components/ShortcutRow.tsx` on both start screens; phones
  route the pick through Leo's gallery with `pickMode = 'sc:<id>'`). Subtítulos = new video project + captions panel;
  Retrato / Mejorar / Quitar fondo = photo project + that tool. **Montaje automático** (`lib/autoEdit.ts`, pure maths in
  `autoEditMath.ts`, unit-tested; dialog `AutoEditDialog`): clips + a mood of the free music library (or your song / none)
  → a NEW project cut on the song's beats (`detectBeatsFromSamples`), shots filling 9:16 / 16:9 / 1:1, photos with a slow
  zoom, a quick transition every 4th cut. Settings are set LAST, after a tick (autoFormat sets the project to the first clip's size in a microtask).
  **Portada** (`CoverDialog`, start-screen shortcut only): pick the moment of a video (or the frame under the playhead), the thumbnail shape, drag to
  frame → a photo project at that size with a TU TÍTULO text ready.
  **Portada inside a video (phone timeline, Dec 2026, `lib/cover.ts` + `mobile/CoverPicker.tsx`)**: full-screen picker
  like CapCut — preview, «Del vídeo» strip of ONLY the main track (a `<video>` per media seeked to `srcTime`, newest
  seek wins; thumbnails if the file is missing) or «Del dispositivo» photo, shapes = the video's + `REFRAME_FORMATS`,
  drag to frame → «Siguiente» = a photo project (the WHOLE photo editor: texts, stickers, photos…) linked both ways:
  photo `settings.coverFor = videoId` (hidden from `listProjects`, «Hecho» / back arrow / Android back = `finishCover`),
  video `settings.coverProject` + `settings.coverImage` (360 px JPEG: project list + timeline button). Full picture =
  blob `<videoId>:cover` («Guardar portada» = `downloadCover`). Deleting the video deletes its cover project; a new
  cover replaces the old one. e2e: `tests/app/cover.spec.ts`.
  z-index > 300 (`.modal-back:has(> .autoedit-modal)` …). AI Generator / AI Story Maker are NOT offered (generative).
- **Cámara lenta fluida** (`lib/smoothSlow.ts`, `ai/interp.worker.ts`, RIFE v4 ONNX MIT, ~22 MB): for a slowed video
  clip, makes a copy of the part it uses with N× the frames (same duration, same source time axis, audio copied) on the
  CPU at ≤ 640 px with the real frames' detail put back where nothing moves; `clip.smoothFrom` undoes it. Slow
  (minutes) and opt-in, a background job.
- **Background jobs** (`lib/busy.ts`): long jobs (erase in video, reverse, stabilizer analysis) mirror themselves into
  `useBusy` (`syncTasks`), show in the bottom-right card with progress and cancel, and never block editing. An export
  started meanwhile waits ("En espera… exportaremos cuando termine") and rebuilds its snapshot when it starts, so the
  result is included. New long jobs must register there too.
- **Import is instant**: it only reads metadata, so clips land on the timeline at once; filmstrips / waveforms fill
  in later (`importFiles.ts`): on Android the gallery's own thumbnail first (instant), then the filmstrip frame by frame.
  **Background work never competes with the preview**: filmstrip / waveform loops `await whenFree()`
  (`lib/foreground.ts`, fed by the player: dragging the playhead or playing) — they made scrubbing stutter right after
  an import. Any new background decoding loop must do the same. (A 540p proxy feature existed in 0.1.3 and was **removed**: 5 min per 4K clip on a phone, and it
  slowed everything; `lib/proxy.ts` only deletes those old `orion-proxy-*` files. Proxies came back OPT-IN, see below.)
- **Scrubbing (dragging the playhead)** — measured on a Galaxy S22 with its own 4K HEVC (keep these properties):
  - `scrub.worker.ts` keeps **one** WebCodecs decoder open and feeds packets itself (mediabunny sinks opened a new
    decoder per jump: 0.4 s each; feeding directly decodes ~150 frames/s). Forward = frame by frame; finger ahead of
    the decoder = key frame alone + flush (instant feedback); backward = from the key frame before. Frames are shrunk
    on an OffscreenCanvas in the worker (0.6 ms) and sent as ImageBitmaps. Never hold `VideoFrame`s: the chip stalls.
  - Frames are as wide as the preview canvas (`scrubWidth`), kept within a memory budget (~200 MB phones).
  - `scrubCache.ts`: 6 pictures/s of every video (WebP; phones 854 / 640 / 480 px at 60 %, computers 1280 / 854 / 640 px at 80 %, by quality; computers shrink with `imageSmoothingQuality` high), made in the background once,
    paused while playing / scrubbing, stored in OPFS (`orion-scrub3-*`), shown when a fast drag outruns the decoder:
    ≥ 30 different pictures/s at any speed. Configuración → Espacio shows its size and deletes it.
  - Resting finger: the `<video>` seeks there meanwhile, so play starts at once and never shows an older frame.
- **Scrub frame size follows the quality setting** (`scrubWidth` in `lib/scrub.ts`): computers drag at the preview's
  own width (up to 2560 px) and only show the scrub cache's smaller pictures when the last decoded frame is > 0.35 s
  from the finger (phones use the cache whenever it's nearer). A stored "low" device measurement must never shrink a
  computer's drag (it did: 640 px on "Alta"). `window.__orionScrubStats` counts live / cache frames for the e2e test.
- **Preview quality "Automática"** (`deviceTier.ts`): computers always full resolution; phones measure themselves once
  per video size class (decode fps + `deviceMemory`, localStorage `orion.deviceTier`) → high (full screen res, cache
  854 px) / medium / low. A forced quality in Configuración is respected everywhere, the scrub cache included.
- **Transitions**: stored on the FIRST clip (`clip.transition = { id, duration }`), centred on the cut (half before,
  half after); leaves get a visual window `v0`/`v1` wider than `t0`/`t1`; past the footage the frame is held.
  **Computers**: dragged from the "Transiciones" left panel (`TransitionsPanel.tsx`) onto a cut (click = cut nearest
  the playhead); an applied one is a shaded block with the ⋈ icon over the cut, as long as the transition — click it
  for length / apply to all / remove. No buttons on the cuts. **Phone only**: the ⇄ joint button (`Joints.tsx`),
  shown only when no clip is selected (it would sit on the grips).
  Hundreds more come from GL Transitions (`gl:<Name>` ids, `lib/glTransition.ts`): `scripts/transitions.mjs` keeps
  only the ones that need nothing but the two pictures, fixes their settings to the defaults (uniforms → consts),
  names them in Spanish / English and sorts them into groups (Básico, Deslizar, Cámara, Luz, Desenfocar, Máscara, 3D,
  Falla, Distorsión, Creativas + Tendencias / Favoritas). `render.ts` draws each side into its own canvas and mixes
  them with the program (one pass); no WebGL or not compiled yet → cross-fade. Programs compile on first use
  (~75 ms each on a Mac), so the tiles' still frames come from one pre-made picture and only animate on hover.
- **Start screen** (computers: `components/HomeScreen.tsx`; phones: `mobile/MobileHome.tsx`): OUTSIDE both editors,
  like the language screen — "¿Qué quieres editar?" (Editar vídeo / Editar foto) + "Tus proyectos" (Foto / Vídeo badge).
  Shown every time Leo opens (the last project is loaded behind it: "Seguir editando" is instant) and from the
  editors' Inicio button (house icon in the top bar; the X on phones).
- **Vista completa** (`useLayout.cinema`, F / Esc, right click on the viewer): only the viewer, black background,
  floating controls with a seek bar that hide after ~2 s without mouse movement. The older "Ampliar visor" button
  still hides only the side panels. Phones keep their own full-screen button.
- **Viewer zoom (PC)**: pinch / ⌘(Ctrl)+wheel zooms the VIEW (not the clip) up to 800 %, two fingers / wheel pan,
  "Ajustar" resets; the canvas gets more pixels while zoomed so it stays sharp. ⌥(Alt)+pinch/wheel scales the clip;
  the trackpad twist rotates it (Electron `rotate-gesture`, Safari gesture events; Chrome has no rotation).
- **Android gallery**: picked items reach the editor as real files through the file input (MainActivity answers
  `onShowFileChooser` with the queued URIs). Each media keeps its gallery `sourceUri`, so videos too big to store in
  the project (> 300 MB) come back by themselves when a project is opened from the home screen (or "Recuperar vídeos").
- **Phone timeline zoom** keeps the moment under the fingers (pinch) or the mouse (ctrl + wheel), like computers; the
  playhead in the middle shows whatever lands there. The ◆ button reads ◆+ (adds a keyframe) or ◆− (on one: removes it).
- **Android: missing big videos** come back from the gallery by their remembered id, or else by name + size
  (`relinkFromGallery`), and remember the id from then on. "Elegir archivos…" on Android opens Leo's own gallery.
- **Compound clips**: nested timelines (`compound`), entered/exited with `enterCompound` / `exitCompound`.
- **Generated media** (reversed clips, frozen frames) are stored inside the project (`generated: true`).
- **Pro-editor feedback (Dec 2026, a DaVinci / Premiere user with 15–22 min videos and ~60 b-roll clips)**:
  · **Proxies** (`lib/proxies.ts`, OFF by default, `settings.proxies` per project in Configuración → Rendimiento; one
    video out with `MediaItem.noProxy`, media bin right click): ≤ 720p H.264 2.5 Mbps copies of videos > 720p, one at a
    time as an OPTIONAL busy task (export never waits), OPFS `orion-px-<mediaId>.mp4`. Only the preview `<video>`
    (`previewUrl`, player.ts) and the scrubber (`previewFile`, scrub.ts) use them; export / AI / thumbnails read the
    original. Configuración → Espacio shows and deletes them. Not measured on a phone yet (the 0.1.3 lesson).
  · **Configurable shortcuts** (`lib/keymap.ts` + Configuración → Atajos, `ShortcutsEditor.tsx`): actions with keys from
    a preset (Leo = CapCut-like, Premiere Pro, DaVinci Resolve) + per-action overrides in localStorage `orion.keymap`.
    Letters / digits are matched by `e.code` (⌥ combos on a Mac), symbols by the typed character (Spanish layout).
    `shortcuts.ts` only dispatches `actionFor(e)`; menus / tooltips show `shortcutOf(id)`. Electron's Edit menu sends
    synthetic ⌘Z / ⌘C… keydowns, so those follow whatever action owns that combo.
  · **Borrar lo de antes / después de la aguja** (Q / W, `trimAtPlayhead`): selected clips under the playhead (else the
    main-track one) + their linked clips; on the main track the magnet closes the gap and the playhead jumps to the
    clip's new start (ripple). Toolbar buttons, clip menu, phone tools «Borrar antes / después».
  · **Linked clips** (`clip.link`, `lib/links.ts`): «Separar audio» and «Sincronizar audio» link by themselves; ⌘L / ⇧⌘L
    and the clip menu link / unlink. Drag moves the group (⌥ = only that clip), edge trims move linked edges that sit at
    the same place, split / delete include them, and `normalizeSnapshot` shifts linked clips when the magnet moves
    their main-track clip (`followMagnet`; `reorderMain` too). Links with one clip left are dropped (`pruneLinks`).
  · **Sincronizar audio** (⌥⌘S, `lib/audioSync.ts`, maths in `audioSyncMath.ts`, unit-tested): cross-correlation of
    onset envelopes (200 Hz, FFT) + 8 kHz refine (±12 ms), first 150 s of each clip, CPU. Reference = main-track clip
    (else first video); others move, get linked, and the camera is muted when an audio file was synced. Clips at 1× only.
  · **Wheel over sideways strips** (`lib/wheelScroll.ts`): a vertical wheel scrolls hidden-scrollbar rows sideways unless
    a vertical panel around them can scroll. The inspector's main tabs now wrap (on the web «Ajustar» was hidden).
  · **Whisper «Automático»** (default, remembered in `orion.whisperModel`): small («Preciso») everywhere except phones
    with < 4 GB (base); base misses a lot with Andalusian accents. large-v3-turbo stays a manual choice.
- **Track magnets**: the main track's magnet is ON by default and can be switched off (`magnet: false`; `mainMagnetic()`
  in store/editor.ts) from the magnet button in its header / its menu; other tracks are OFF by default (`magnet: true`
  turns it on). Main track with the magnet off: clips keep their gaps, `normalizeSnapshot` only pushes overlapping
  clips to the right, trims are limited by the neighbours like on other rows. Phone timeline: no toggle yet.

### Quitar silencios / Reencuadre (Dec 2026)
- Phone «Quitar silencios» (`SilenceQuickPanel`): only 3 round chips Suave / Normal / Rápido (=agresivo); tapping one cuts the WHOLE main track at once (no counts, no extra button — maintainer's call). The fine settings are `silencePreset()` (`lib/silencePresets.ts`) on prefs `silenceSensitivity` / `silenceMinPause` / `silencePad` (Configuración).
  (`lib/silencePresets.ts`) applied on the prefs `silenceSensitivity` / `silenceMinPause` / `silencePad`
  (Configuración). Desktop `SilencePanel` keeps the sliders, starting from the same prefs.
- Silence = nobody talking (Dec 2026 fix): `findSilences` measures the voice band (150 Hz–4 kHz) and puts the threshold between the clip's background (10th pct) and voice (95th pct). The old "14–40 dB under the loudest" found 0 pauses on any clip with room noise, crowd or music.
- `quickRemoveSilences(clipId?, level)` in `lib/videoTools.ts` is the one entry point for quick buttons (timeline):
  no clipId = every main-track clip with sound, ONE undo step; a second quick call right after undoes the first (levels replace, not stack), writes the status bar, returns
  `{ count, seconds }`; throws «Este clip no tiene sonido».
- Reframe maths lives in `lib/reframeMath.ts` (pure, unit-tested). Remember `transform.x/y` are fractions of the
  canvas and scale 1 = fitted: a source TALLER than the target can only move vertically, so it tracks `y` too.
- `REFRAME_FORMATS` has 8 formats with a `hint`; the panel is a 4-column grid (`.vt-formats`), no scrolling.

### Movimiento IA (Dec 2026)
One-tap camera moves for a video / photo clip (like CapCut's AI movement): Dinámico, Zoom, Temblor, Suave, Ninguno,
an Intensidad slider and «Al ritmo de la música». Stored as `clip.motion` (`ClipMotion` in `lib/motionMath.ts`), NOT
as keyframes: `motionOffset()` is a pure function of the clip's local time and is added in `animState()` (render.ts),
so playback costs a few `sin()` and preview / export draw the same frame. Beats are timeline seconds copied into
`motion.beats` when the box is ticked (`beatTimes()` of the «Ritmo» marks; if there are none, `markBeats()` runs on
the first audio clip, else on the clip's own sound). Moving the clip later doesn't move those beats: untick / tick to
refresh. UI: `components/MotionPanel.tsx`, shown as the 4th sub-tab of Animación (desktop + phone «Animación») and as
the phone toolbar button «Movimiento IA» (videos only, not in photo mode). Copied with «Copiar atributos → anim».
Tests: `tests/unit/motionMath.test.ts`.
### Seguimiento de cámara (Dec 2026)
- CapCut-style camera tracking on a **video clip**: the clip's `transform.x / y` (and `transform.scale` with «Mantener su
  tamaño») keyframes make the "camera" follow a subject. `lib/cameraFollow.ts` (job, busy card + cancel), pure maths
  in `lib/reframeMath.ts` (`followCamera`, `pickSubject`, `fillGaps`; tests `tests/unit/cameraFollow.test.ts`), panel
  `CameraFollowPanel` in `components/VideoTools.tsx`.
- Modes: **Cara** = MediaPipe Face Detector (BlazeFace short range, ~0.2 MB, CPU; `ensureFaceDetector` in
  `ai/detector.ts`) at 6 fps (4 fps if > 20 s); **Cuerpo** = the object detector's `person` boxes (aim a bit above the
  centre); **Recuadro** = the user draws a box on a frame of the clip (rendered alone, untransformed, at the playhead)
  and the OpenCV point tracker of «Seguimiento» (`stabilize.worker` `track`) follows it at 15 fps (10 if long).
  The clip is analysed **alone, untransformed** (`soloJob`), so box / detections are source fractions.
- Subject = biggest at first, then nearest to the previous one (a jump > 0.25 = someone else → held). Path smoothed
  (`smoothPath`, k = 0.5 + 0.45·Suavidad), scale = cover × Zoom (never shows the edges), thinned with `thinKeys`.
  «Quitar» drops those keys and resets x / y / scale to 0 / 0 / 1. One undo step (updateClip commits).
- UI: desktop inspector group «Seguimiento de cámara» (video clips, single selection); phone clip tool «Seguir cámara».

## Computer timeline zoom (Dec 2026)
- Auto «Ajustar a la ventana» happens ONLY after `addMediaClips` (it dispatches `orion:media-added`; `Timeline.tsx`
  fits on the next clip-count change if the project no longer fits). Cuts, duplicates, pastes, texts, extracted
  audio and opening a project never touch the zoom (projects restore their saved `zoom`). Maintainer's rule.

## Phone timeline switches (Dec 2026)
- `lib/links.ts` has a module-level `linkMode` that only the phone timeline sets (`setLinkMode`, from prefs
  `audioLink` / `attachToMain`; restored to computer defaults on unmount). `audio: false` makes `withLinked`,
  `partnersOf` and `followMagnet` ignore `clip.link`. `attach: true` makes `normalizeSnapshot`, `reorderMain` /
  `setMainOrder` (`followAttached`) and `deleteSelected` (`attachedTo`) carry non-audio clips whose start lies over
  a main-track clip. Computers are unaffected.
- `deleteSelected`: `withLinked` may return the very `selectedIds` array — copy before pushing into it.
- Thumbnails are 120 px high (`canvasToDataUrl` / `imageThumb` in `lib/media.ts`); 60 px was blurry on 3× screens.
- The switches live in a sheet (`useLinkSheet`), opened by the 🔗 button next to Rehacer. Holding a clip = 300 ms
  (`LONG_PRESS`); a lifted clip has a shadow only, and the phone app shows no focus rings or blue halos (his rule).
- Selection mode on the phone (🔗 → «Seleccionar varios»): taps toggle clips, `.mt-clip.picked`, bar with «Crear clip combinado».
- All loaders are `AiLoader` (the makeup one: fantasy + tips + %), never bar loaders — maintainer's rule (Dec 2026). `ExportJobs` shows it for every non-optional busy task and running export; tool panels render `<AiLoader progress onCancel>` where a bar used to be.

## Phone panels (Dec 2026, items 15–24, 27)
- The normal editor (no panel open) is NOT resizable (maintainer's call): the timeline is as tall as its rows need
  (main track + «Añadir audio» / «Añadir texto» + 14 px, `onNatural`, max 42 % of the screen) and the preview takes
  the rest. Only panels (sheets) have a grip.
- Every sheet has a grip (`.m-sheet-grip`, `startSheetResize` in `MobileApp.tsx`): drag = height (remembered in
  `orion.mobileDockH` / `orion.mobileSheetH`), far down = close. A docked sheet in the video editor sets `--mt-h` so the
  grid gives it the timeline + tools rows. No visible scrollbars inside sheets.
- Panels branch on `useCompact()` for their phone layout (desktop untouched): `MediaPanel` (gallery grid + «Añadir (n)»
  bar), `CaptionsPanel` (compact rows, `source: 'main'`), `TextPanel` («Tuyos» = one list), `StickersPanel` (opens in
  Populares, Gatitos). Formato = `.m-ratios` row over `REFRAME_FORMATS`.
- Galleries: use `AnimatedThumb` / `useInView` (`components/AnimatedThumb.tsx`) — tiles draw / animate only on screen and
  drop their frames when they leave. Never compute every tile inside a render (it froze the phone).
- Filters: generated looks are recipes (`GENERATED` in `lib/gl.ts`), built on first use (`LazyLuts.lazy`). Add new ones
  there (own names, never copied presets). Tiles use `loadSharpBase` (original photo / real frame).

- **Iluminación (video relight, Dec 2026, like CapCut Relight)**: `lib/relight.ts` + `lib/faceTrack.ts` (pure, tested in
  `tests/unit/faceTrack.test.ts`) + `lib/relightGL.ts` + `components/RelightPanel.tsx` (desktop inspector group
  «Iluminación»; phone clip bar «Iluminación» → `vt` sheet `light`). Picking a preset (Facial / Ambiente / Creativo)
  starts a one-off background job (busy card, cancel): ~6 frames/s of the clip at 480 px go through the MediaPipe face
  landmarker (`detectLandmarks` in `faceRetouch.ts`, no tiling), each face reduced to the photo «Luz de cara» ellipse
  (centre, radii, tilt, in units of the frame WIDTH), then linked into ≤4 tracks, gaps ≤4 samples bridged, smoothed
  ±2 samples. Stored on the clip (`clip.relight.data`, saved with the project; pieces of a cut get it too). `render.ts`
  interpolates the faces at the source time and draws the light in one WebGL2 pass at ≤ the shown size (preview and
  export identical); no WebGL2 → clip drawn without the light. Sliders: Intensidad, Dirección (−120…120°). The job
  `await whenFree()` per frame, so playback never stutters (phones just analyse slower). Not done: hair / person map
  (the photo Contraluz / Brillo del pelo) — only the face light.

## Descargar desde URL (desktop only, Dec 2026)
- Multimedia → link icon next to «Grabar» (desktop) / «Desde URL» tile (phone layout, only in the desktop app).
  `UrlDownloadDialog.tsx` + `lib/urlDownload.ts` (format picking, background job, join) + `electron/ytdlp.cjs`.
- yt-dlp (Unlicense) is downloaded on first use from its latest GitHub release into `userData/bin`, checked against
  `SHA2-256SUMS`; «Actualizar yt-dlp» re-downloads it (sites change often). Files go to the OS temp folder
  (`leo-downloads`, cleared on quit) and are served at `app://orion/__ytfile?id=…` (only ids this module wrote).
- No ffmpeg: the best qualities are separate video-only + audio-only streams; `joinStreams` remuxes them into one MP4
  with mediabunny (no re-encoding). Codec preference H.264 > VP9 > AV1; one option per height/fps; «Solo audio» = the
  best AAC (m4a) stream as is. TikTok's watermarked variants are dropped when another stream exists.
- Default pick: the highest quality not bigger than the project's short side. The job runs in the top-bar pill
  (`optional`: exports don't wait for it).
- Web: impossible (CORS) — the dialog explains.
- **Android** (`lib/yt/android.ts` + `lib/yt/leo_ytdlp.py`): yt-dlp + yt-dlp-ejs run inside **Pyodide**, downloaded the
  first time from jsDelivr / PyPI (~15 MB, then the WebView cache; ~70 s the first time on the emulator, ~8 s after).
  Needs JSPI (`WebAssembly.Suspending`, System WebView 137+). yt-dlp's HTTP goes through `CapacitorHttp` (no CORS):
  JSON request bodies must be passed as objects and JSON answers come back parsed (both handled in `leoFetch`).
  YouTube's n/sig challenges are solved by a custom yt-dlp JS-challenge provider (`LeoJCP`) that runs the ejs script
  in a throw-away Web Worker — without it YouTube serves ~60 KB/s. Files are downloaded natively
  (`Filesystem.downloadFile`), YouTube in 10 MB `Range` parts (`http_chunk_size`), then joined as a Blob. Only direct
  `http(s)` formats on the phone (no HLS / DASH manifests). Cancel stops before the next part.
  Emulator (Dec 2026): YouTube 360p (30 MB) in 9 s, TikTok in 6 s, audio only OK.
- No DRM / paywall bypass, ever. A legal note in the dialog. E2E: `LEO_NET=1 npx playwright test tests/app/desktop-download.spec.ts`
  (Big Buck Bunny, CC BY: lists 2160p60…144p + audio, downloads 360p joined with sound and the m4a; ~1 min).

## Cámara lenta fluida on compound clips (13 Dec 2026, not tried on a phone yet)

- `smoothableCompound` (lib/smoothSlow.ts): a compound clip of kind video (not a «Curva de velocidad» one) can be
  smoothed. `flattenCompound` renders its whole content with the normal exporter (project size, the footage's frame
  rate) to a generated video in Medios; then the usual RIFE job runs on it and the clip becomes a video clip with
  `smoothFrom` (the flat video) and `compoundFrom` (the whole compound clip). «Quitar» puts the compound back.

## Phone «Velocidad» sheet (14 Dec 2026, used on the S22)

- `src/mobile/SpeedSheet.tsx` (sheet kind `speed`, opened by the phone tools «Velocidad» and «Curva»), laid out like
  phone editors: tabs **Normal / Curva / Efectos de velocidad**.
  · Normal: «Duración: 3.9s → 7.7s», log slider 0.1×–10× with tick labels (sticks to them), «Cámara lenta fluida ▾»
    menu (Ninguna / **Mayor velocidad** / **Mejor calidad**), «Cambiar tono del audio» check.
  · Mayor velocidad = `modeFactor(speed, true)`: at most ×2 frames (one invented between two real ones, the rest held),
    so 0.25× needs 1 invented frame per pair instead of 3. Stored as `smoothFrom.fast`; `canSmooth(clip, fast)` also
    allows switching mode. Mejor calidad = as before.
  · While it runs: a modal (`SmoothBusy`, reuses `.cap-busy`) with a big gradient %, a glowing bar with a moving
    shine, time left, «Cancelar» / «Seguir editando» (the job goes on in the bottom-right card).
  · Curva: presets + **Personalizar** (SVG point editor, log 0.1×–10×, drag points, tap the line to add, «Quitar
    punto», «Restablecer»): `setSpeedCurve(id, 'custom', pts)` stores `speedCurve.pts`.
  · Efectos de velocidad (`SPEED_EFFECTS` in lib/videoTools.ts): a curve + a look on the pieces near `hit` (24 pieces):
    Flash (brightness / whites), Movimiento (zoom blur on fast pieces), Desvanecer (opacity dip), Zoom retro (scale
    punch), Impacto (shake). No AI, plain clip settings.
- **Pending (maintainer, 14 Dec)**: make Cámara lenta fluida itself faster (now S22 ≈ 0.45 s per invented frame).
- Icons (14 Dec): curves are drawn as they really play (`curvePath` samples `curveAt`, the eased line) in `--key` yellow over
  dashed guides (`CurveIcon`), also in Personalizar. Efectos de velocidad tiles: `EffectScene` (animated night-pitch
  scene: ball slows in the middle where the look happens + the curve below; still with reduced motion). «Desvanecer»
  is off the list (`old: true`, kept for projects using it): a dip to black hid the slow moment.
