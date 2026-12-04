# Video editor

Timeline, keyframes, playback / scrubbing, transitions, video tools, import, phone timeline. Read AGENTS.md first.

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
  **Portada** (`CoverDialog`): pick the moment of a video (or the frame under the playhead), the thumbnail shape, drag to
  frame → a photo project at that size with a «TU TÍTULO» text ready. Dialogs opened over the start screen need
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
  an import. Any new background decoding loop must do the same. (A 540p proxy feature existed and was **removed**: 5 min per 4K clip on a phone, and it
  slowed everything; `lib/proxy.ts` only deletes old proxies.)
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
