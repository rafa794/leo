# AGENTS.md — guide for AI coding agents (GitHub Copilot, Claude, Codex…)

Read this whole file before changing anything. It is the shared memory of the project: what Leo is,
how it is built, the rules the maintainer cares about and the traps that already cost time.

> **Talk to the maintainer in Spanish** (he writes in Spanish). Code, comments, commit messages and docs are in English,
> except the user-facing UI text, which is written in Spanish first (see *Translations*).

**How the maintainer likes to work**
- Before a big feature, ask a few **multiple-choice questions** (scope, options, trade-offs), then build ALL of it.
- While developing: typecheck + now and then a unit test for the newest feature; the full suites only before a release.
- He tests on his phone (Leo Dev) and in the Mac app; **publish (push, tag, GitHub Release) only when he asks**.
- He often sends screenshots of other apps (CapCut, Hypic, InShot): copy the *behaviour* with free / open tools,
  never their assets, names or look one-to-one. Say clearly what can't be done for free (e.g. generative AI).
- Report honestly what was tested and what wasn't (e.g. "not tried on a real phone").

---

## 1. What Leo is

A **free, open-source video editor** (GPL-3.0) with the editing model people know from CapCut — magnetic main
track, overlay tracks, keyframes, quick tools — for **Mac, Windows, Linux, Android and the browser**.

> **Leo was called "Orion" until 27 Nov 2026.** Everything users see says Leo, but these internal names stay
> "orion" on purpose — changing them would lose people's projects or break updates: the Android `applicationId`
> `app.orion.editor` (+ `.dev`), the Electron profile folder `Orion` (`app.setPath('userData', …)` in `main.cjs`),
> the `app://orion` origin, IndexedDB `orion`, `localStorage` keys `orion.*`, `orion-models-v1` caches, the
> `.orion.json` project file extension, `window.__orion*` / `orionApp` bridges, `ORION_*` env vars and the signing
> folder `~/.orion-signing/`. Don't "finish the rename" on these.

The promise to users, which every change must keep:

- **Free for real**: every feature, no watermark, no "Pro" tier, no account, no ads.
- **Private / local**: editing, export and AI run on the user's device. Nothing is uploaded, no telemetry.
- **Runs on modest machines**: no feature may *require* a dedicated GPU or a powerful computer.
  A smooth-slow-motion feature (RIFE via WebGPU) was built and **removed** for this reason; it came back (0.1.9) as an
  opt-in CPU background job (see "Cámara lenta fluida"). CPU-only or WebGL-light approaches are fine; anything heavy
  must degrade gracefully (background job with progress + cancel, never a requirement).
- **Free tools and services only**: open-source libraries, free models downloaded once, free hosting
  (GitHub Releases, Cloudflare Pages). Never add paid APIs, paid SDKs or trackers.

The maintainer is a solo creator (he also runs sports channels, but the product is pitched as a **general**
editor: don't add sports-specific marketing unless asked). Donations: "Invítame a un café" (PayPal.me + card / Google Pay / Apple Pay via Stripe Payment Links)
in `src/config/author.ts`.

Website: https://leoapp.dev (Cloudflare Pages, `/` = landing page, `/app/` = web version).
Repo: https://github.com/rafa794/leo. Releases: GitHub Releases.

---

## 2. Stack

- **React 19 + TypeScript + Vite 8**, state in **zustand** (`src/store`).
- **mediabunny** (WebCodecs) to decode / encode MP4 (H.264 + AAC), stream exports to OPFS (no 2 GB Blob limit).
- **WebGL2** color pass (`src/lib/gl.ts`): adjustments, filters (built-in looks + `.cube` LUTs), video effects, chroma key, shape masks.
- **OpenCV.js** (stabilizer, in a worker), **transformers.js / Whisper** (subtitles), **MediaPipe** (background
  removal), **RNNoise** (voice isolation / removal). Models download once and are cached.
- **Electron** (desktop: `electron/main.cjs`, `electron/preload.cjs`, served from `app://orion`).
- **Capacitor 8** (Android: `android/`). iOS is not set up yet (needs a paid Apple account).
- Tests: **Vitest** (unit) + **Playwright driving Electron** (end-to-end).
- TypeScript 7 is native (no JS API); the i18n extractor uses the `typescript-js` alias (TS 5.9) instead.

---

## 3. Commands

```bash
npm install                # also copies MediaPipe wasm to public/ (postinstall)
npm start                  # dev: server + web editor in a big Chrome window + "Leo Dev" on a USB phone (scripts/dev.mjs)
npm run dev:web | dev:phone | dev:phone:quick | dev:desktop | dev:stop   # one piece each (see README "Trying your changes")
npm run dev                # browser version, http://localhost:5173
npm run mac                # desktop app (Electron) from a fresh build
npm run mac:build          # release/mac-arm64/Leo.app  ← the maintainer uses this app daily
npm run dist:mac | dist:win | dist:linux | dist:all   # installers (unsigned)
npm run android:release    # signed APK → release/Leo-android.apk (key outside the repo, see §9)
npm run android:live       # live reload on a USB-connected phone ("Leo Dev" app, see §8)
npm run site:build         # website + web app → site-dist/ (Cloudflare Pages)
npm test                   # unit tests
npm run test:app           # end-to-end on the dev build (Electron, throwaway profile)
npm run test:mac-app       # same tests on the packaged Leo.app
npx tsc --noEmit -p .      # typecheck (must be clean)
node scripts/i18n-extract.mjs   # refresh src/i18n/strings.json after UI text changes
node scripts/fonts.mjs          # (re)download the text fonts into public/fonts + src/lib/fonts.json
node scripts/stickers.mjs       # rebuild the emoji sticker catalog (src/lib/stickerCatalog.json)
node scripts/illustrations.mjs  # rebuild the illustrated sticker catalog (src/lib/illustrationCatalog.json)
node scripts/music.mjs [i a j e w x o]  # rebuild the free music catalog (src/lib/musicCatalog.json); one source at a time is safest
node scripts/music-analyze.mjs  # listen to the catalog with CLAP (hours, resumable, .cache/) → lead instruments / vocals + src/lib/musicEmbeds.bin
node scripts/transitions.mjs    # rebuild the GL transitions catalog + their still tiles (public/transitions/thumbs.webp)
npm run promo:shots -- picture.jpg   # promo screenshots (Mac 16:9 + phone 9:16) → promo/ (git-ignored)
npm run stats              # downloads per installer from GitHub Releases
```

While developing: **typecheck** after a change and, now and then, add a unit test for the latest feature — but do NOT
run the whole suites after every change (too slow). **Before publishing** a release: `npm test` + `npm run test:app`
(everything, including the tests added along the way), then rebuild the app he uses (`npm run mac:build`, and
`npm run android:live` if a phone is connected).

---

## 4. Project map

```
src/
  App.tsx                 desktop layout; phones / narrow screens (≤ 820 px) render src/mobile instead
  main.tsx                entry: i18n init, App, LanguagePicker
  store/editor.ts         THE project state: tracks, clips, media, selection, time, undo/redo, all edit actions
  store/layout.ts         panel sizes/visibility, compact (phone) detection (useCompact)
  store/prefs.ts          app settings ("Configuración", components/SettingsDialog.tsx): magnet, timecode, photo length, preview quality…; localStorage only
  lib/render.ts           draws one frame (preview AND export share it): transforms, animations, crop, masks…
  lib/player.ts           real-time preview (one <video>/<audio> per leaf clip, Web Audio for voice FX)
  lib/scrub.ts            frames while dragging the playhead: talks to lib/scrub.worker.ts (one WebCodecs decoder kept open)
  lib/scrubCache.ts       "Caché de arrastre": small pictures of each video for fast drags (made by scrubCache.worker.ts, OPFS)
  lib/deviceTier.ts       measures the device once (decode speed with your videos + RAM) for Automática preview quality
  lib/transitions.ts      transitions between main-track clips: 16 in 2D canvas + groups / trending list (preview = export)
  lib/glTransition.ts     the ~335 "gl:" transitions (GL Transitions, MIT/BSD): catalog glTransitions.json + one WebGL pass
  components/TransitionGallery.tsx   the grouped, searchable transition grid used by the panel and the picker
  lib/themes.ts           themes (Configuración → General → Tema): CSS variable sets, palettes from MIT theme families
  lib/proxy.ts            only deletes the old 540p proxies (feature removed: too slow on phones)
  lib/exporter.ts         MP4 export; lib/exportQueue.ts background queue
  lib/keyframes.ts        keyframes for ANY numeric property (source-time based)
  lib/timeline.ts         leaves / envelopes (compound clips flattened), audio helpers
  lib/audioMix.ts         offline audio mix for export
  lib/project.ts          projects in IndexedDB, autosave, relinking big camera files
  lib/fileAccess.ts       remembered file handles (Chrome / desktop)
  lib/stabilize.ts        stabilizer path smoothing (ADMM, "tube" constraint so borders never show)
  lib/clipTools.ts        freeze frame, reverse
  lib/objectRemoval.ts    "Borrar objetos": LaMa / MI-GAN erase, mask grow + soft blend, photo / video jobs, replacePicture() (bakes a new picture, one undo step)
  components/EraseDialog.tsx   "Borrar / mosaico": AI erase (brush, box, Selección inteligente), Clonar, Mosaico, Desenfoque
  lib/modelCache.ts       fetchModel(): downloads an AI model once (progress) into Cache Storage orion-ai-v1; lib/aiModels.ts = pinned URLs
  components/PhotoTools.tsx    the "Retoque" tab / phone tool: face, reshape, erase modes, brush, AI upscale
  lib/faceRetouch.ts, faceMesh.ts   face landmarks (MediaPipe) + retouch engine (skin, face shape, makeup; WebGL2 + CPU); UI components/RetouchDialog.tsx
  lib/liquify.ts          "Remodelar" displacement-field brush; UI components/LiquifyDialog.tsx
  components/DrawDialog.tsx    "Pincel": drawing → transparent PNG layer
  lib/aiUpscale.ts        "Mejorar calidad con IA" ×2/×4 (Real-ESRGAN, tiles in ai/upscale.worker.ts)
  lib/autoAdjust.ts       one-tap adjustments (Automático, Mejorar, Intensificar color, Borrar neblina, Flash, Iluminación)
  lib/collage.ts          collage layouts + making the project; UI components/CollageDialog.tsx
  lib/batch.ts            "Editar en lote" (edit the first photo, save all with its look); bar in PhotoLayers.tsx
  components/CanvasBackground.tsx   "Fondo del lienzo": colour / blurred picture / transparent (settings.bgStyle)
  lib/smoothSlow.ts       "Cámara lenta fluida" (RIFE in ai/interp.worker.ts), UI components/SmoothSlow.tsx (speed panel)
  lib/attributes.ts       copy / paste attributes
  lib/fonts.ts            the 76 text fonts (fonts.json catalog, files in public/fonts), registered with FontFace
  lib/textDraw.ts         draws a text clip (preview, export AND the panels' thumbnails): effects, bubbles, curve, animations
  lib/textStyles.ts       text catalog: effects, bubbles, entrance / exit / loop animations, quick styles, templates
  components/TextEditor.tsx   text editor: desktop right panel (Texto[Básico·Burbuja·Efectos] · Animación · Seguimiento · Texto a voz) + phone sheet (TextSheet)
  components/TextPanel.tsx    left "Texto" panel: Agregar texto · Tuyos · Efectos de texto · Plantillas · Subtítulos automáticos
  lib/textPresets.ts      "Tuyos": starred effects / templates / voices and saved looks (localStorage)
  lib/tracker.ts          "Seguimiento": draws the timeline small (exporter.renderFrames) → ai/tracking.ts (in the OpenCV worker) → position keyframes
  components/TrackPanel.tsx, TrackOverlay.tsx   its panel and the box drawn on the viewer
  lib/tts.ts              "Texto a voz": the Piper voice bank, voices → WAV → audio clip under the text (ai/tts.worker.ts, ai/piper/)
  lib/gl.ts               WebGL2 color / filter (LUT) / effect / chroma / mask pass, built-in filters (FILTER_GROUPS)
  lib/effects.ts          the "Efectos" catalog (id → shader code); lib/lookPreview.ts = gallery thumbnails
  lib/library.ts, stickers.ts   sound effects (Openverse) + downloads / credits for audio, and the bundled offline Fluent stickers
  lib/music.ts            free music library: catalog (musicCatalog.json), filters, favourites, live Internet Archive search; UI in components/MusicLibrary.tsx
  lib/stickerStore.ts     sticker store (~4,500: Fluent 3D, Noto animated, OpenMoji) downloaded on demand + "Mis stickers"
  lib/stickerDesigns.ts   ~110 stickers drawn by code (sales, special dates, creators, sports, memes): editable text / colours
  components/DesignEditor.tsx   the inspector's "Sticker" group that redraws a designed sticker
  lib/animatedImage.ts    animated WebP / GIF stickers: frames decoded once (ImageDecoder), picked by the clip's time
  components/HomeScreen.tsx   start screen on computers (outside the editors): video or photo, your projects
  lib/photoMode.ts        photo editor ("Editar foto"): photo projects, "Editar este fotograma como foto", back to the video
  components/PhotoLayers.tsx   the photo editor's "Capas" bar (instead of the timeline)
  lib/platform.ts         save / share on Android vs desktop vs browser
  ai/                     workers: whisper, stabilize (OpenCV), voice (RNNoise), inpaint (LaMa + MI-GAN), upscale (Real-ESRGAN),
                          interp (RIFE), tts (Piper); MediaPipe helpers: segmenter (quitar fondo), magicTouch (tap to select), detector
  components/             desktop UI (Timeline, Preview, Inspector/MediaInspector, panels, dialogs)
  components/Range.tsx    the slider used everywhere (no native blue sliders)
  components/MaskOverlay.tsx   mask handles drawn over the viewer
  components/TransitionPicker.tsx   a cut's transition: set, length, apply to all, remove
  components/TransitionsPanel.tsx   "Transiciones" left panel (computers): drag onto a cut
  components/Joints.tsx   mainCuts(); the ⇄ buttons between clips (phone only)
  components/SettingsDialog.tsx   "Configuración" (Editar / Rendimiento / Espacio / General)
  mobile/                 phone editor: MobileApp (layout, tools, sheets), MobileTimeline, MobileHome, mobile.css
  mobile/GalleryPicker.tsx   Leo's own gallery on Android (native GalleryPlugin.java: MediaStore list + thumbnails)
  i18n/                   translations (index.ts = runtime, {en,fr,pt}.json, strings.json = keys)
  config/author.ts        author name/photo, donation links, suggestions email, Web3Forms key
electron/                 desktop main process + preload (menus follow the UI language)
android/                  Capacitor project (release signing reads ~/.orion-signing/keystore.properties)
functions/app/__download.js   Cloudflare Pages Function: proxy for free music downloads (allow-listed hosts)
website/                  landing page (static, 4 languages, OS-aware download button)
scripts/                  dev.mjs (npm start / dev:*), licenses.mjs (credits), i18n-extract.mjs, build-site.mjs, android-live.mjs
tests/unit, tests/app     Vitest and Playwright suites
```

---

## 5. Core concepts (read before touching the editor)

- **Tracks are ordered top → bottom; the top track is drawn in front.** `tracks[0]` is the front-most layer;
  `render.ts` draws from the last track to the first. Text tracks are created at the top, overlay video tracks just
  above the main track, audio tracks at the bottom (`createTrack` in `store/editor.ts`). **Both timelines (desktop
  and phone) must show rows in this same order** — overlays, stickers and texts above the main track.
- **Main track** (`MAIN_TRACK`) is magnetic: clips stay together without gaps (`normalize()`). Other tracks can have a
  magnet toggle. Hidden tracks don't render, don't sound and don't lengthen the export.
- **Times**: clip `start`/`duration` are timeline seconds; `trimStart` is source seconds; `speed` maps one to the
  other. **Keyframe times are in SOURCE time** (`srcTime` / `timelineTime`), so they stay on the same moment of
  the footage when a clip is trimmed, split or sped up. Splitting prunes keys outside each part.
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
- CSS variables in `styles.css :root` must hold real values: `--x: var(--x)` is invalid and silently made every
  progress bar transparent in the default theme (0.1.3–0.1.5).
- **Trackpad twist** sticks at 0° / 90° / 180° only within ±1° (`TWIST_SNAP`): ±4° made it jump from 0° to 4.4°.
- **Phone keyframes**: diamonds are drawn on every clip in `MobileTimeline`; on the selected clip tap = go there + menu,
  drag = move (whole frames). Desktop timeline zoom keeps the moment under the pointer (pinch / ⌘+wheel) or the
  playhead (slider, + / −) in place.
- **Undo**: call `checkpoint()` once at the start of a gesture, then update with `commit = false`.
- **Linked edit**: with several clips selected, inspector changes apply only the changed property to all of them.
- **Filters and effects** ("Filtros" / "Efectos" tabs in the inspector, tools on the phone): a filter is `clip.lut`
  (built-in looks are made by code in `gl.ts`, no image files), an effect is `clip.effect` ({ id, intensity, speed }),
  drawn by the same single shader pass with the clip's own time (so preview and export match). Keep them cheap:
  a handful of texture reads per pixel, no extra passes, nothing that needs a dedicated GPU. New effect = an entry in
  `EFFECTS` + a branch in the shader's `warp` / `fetch` / `effectColor` + its name in the translations.
- **AI models are downloaded once** through `fetchModel()` (`lib/modelCache.ts`, Cache Storage `orion-ai-v1`, works in
  workers, progress callback; URLs pinned in `lib/aiModels.ts` or next to their code) — Configuración → Espacio counts
  and deletes them. MediaPipe tasks get the bytes as `modelAssetBuffer`, try the GPU delegate with a timeout and fall
  back to the CPU (some Android WebViews never answer the GPU request). "Quitar fondo" shows the download progress.
- **Borrar objetos / «Borrar con IA»**: photos default to **LaMa** ("Alta", Apache-2.0, ~200 MB download, 512×512 fixed,
  a few seconds on a laptop CPU) — it rebuilds the surroundings convincingly; MI-GAN is "Rápida" and the only option
  for videos. The painted mask is grown (`dilateMask`/`growBy`) and the result blended back with a soft edge
  (`softMask`): strokes never cover an object's edge / shadow, and a hard seam looked like a smudge. "Selección
  inteligente" = tap an object (MediaPipe Interactive Segmenter "MagicTouch", legacy API). The same dialog
  (`EraseDialog`, modes) also does Clonar / Mosaico / Desenfoque by hand on photos (baked into a new picture).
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
- **Cámara lenta fluida** (`lib/smoothSlow.ts`, `ai/interp.worker.ts`, RIFE v4 ONNX MIT, ~22 MB): for a slowed video
  clip, makes a copy of the part it uses with N× the frames (same duration, same source time axis, audio copied) on the
  CPU at ≤ 640 px with the real frames' detail put back where nothing moves; `clip.smoothFrom` undoes it. Slow
  (minutes) and opt-in, a background job.
- **Testing AI pieces**: onnxruntime-web doesn't load in `vite` dev from a worktree; test on a build (`vite build` +
  `vite preview`), where `window.__orion` (localhost with a port only) exposes test helpers. A background browser tab
  throttles timers: MediaPipe / workers look "stuck" there.
- **Background jobs** (`lib/busy.ts`): long jobs (erase in video, reverse, stabilizer analysis) mirror themselves into
  `useBusy` (`syncTasks`), show in the bottom-right card with progress and cancel, and never block editing. An export
  started meanwhile waits ("En espera… exportaremos cuando termine") and rebuilds its snapshot when it starts, so the
  result is included. New long jobs must register there too.
- **Import is instant**: it only reads metadata, so clips land on the timeline at once; filmstrips / waveforms fill
  in later (`importFiles.ts`). (A 540p proxy feature existed and was **removed**: 5 min per 4K clip on a phone, and it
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
- Text previews (tiles) sit on `--text-stage` (dark in every theme), like the video they'll be drawn on.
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
- **Stickers** (left panel): a store of ~4,500 free stickers in `stickerCatalog.json` (names / search words in 4
  languages from Unicode CLDR), each downloaded the first time it's used into Cache Storage `orion-stickers-v1` and
  then stored INSIDE the project. Noto (CC BY) and OpenMoji (CC BY-SA) set `media.credit` (listed with the project credits to copy into the description). "Mis
  stickers" = the user's own PNG / GIF / WebP (e.g. WhatsApp) kept in IndexedDB (`keptFiles`, keys `mine:<id>`).
  No copyrighted meme pictures are bundled and no Giphy / Tenor (they need keys / accounts and track searches).
  Illustrations (`illustrationCatalog.json`, `scripts/illustrations.mjs`): Open Peeps, Humaaans, Open Doodles, Kenney,
  game-icons.net, served by jsDelivr from third-party mirrors PINNED to a commit (Kenney's mirror is too big for
  jsDelivr's listing, so it falls back to raw.githubusercontent.com). Never unDraw / Icons8 / DrawKit (their licences
  forbid bundling) nor branded characters. Stickers drawn by code (`lib/stickerDesigns.ts`, "Diseños"): canvas 2D
  with the bundled fonts, white sticker border by dilation (`stickerOutline`); the media keeps `design = { id, text,
  colors }` and the inspector's "Sticker" group redraws it into a NEW media (debounced, one undo step per burst).
  Default texts are Spanish keys translated whole and re-split into the same number of lines.
- **Start screen** (computers: `components/HomeScreen.tsx`; phones: `mobile/MobileHome.tsx`): OUTSIDE both editors,
  like the language screen — "¿Qué quieres editar?" (Editar vídeo / Editar foto) + "Tus proyectos" (Foto / Vídeo badge).
  Shown every time Leo opens (the last project is loaded behind it: "Seguir editando" is instant) and from the
  editors' Inicio button (house icon in the top bar; the X on phones).
- **Photo editor** (like InShot, picked on the start screen): a photo project is a
  normal project with `settings.mode = 'photo'` — the picture on the main track, texts / stickers / other pictures as
  layers above it, everything at t = 0 (a store subscription in `lib/photoMode.ts` keeps every layer at start 0 and
  as long as the picture, and the time at 0; `addMediaClips` puts new media on overlays). So it reuses all the
  picture tools: crop / rotate, adjust, filters, effects, masks, background removal, AI erase, texts, stickers; the
  export dialog is photo-only (`exportImage`). No timeline → the "Capas" bar; no time-based things (animation,
  keyframe buttons, tracking, voice, captions, transitions, audio) are offered. "Editar este fotograma como foto"
  (camera button in the transport / phone controls, right click on the viewer, ⇧F) renders the composed frame at
  the project size into a new photo project with `settings.from` = the video project ("Volver al vídeo").
  The future AI photo tools (detail / upscale, expand) belong here.
- **Vista completa** (`useLayout.cinema`, F / Esc, right click on the viewer): only the viewer, black background,
  floating controls with a seek bar that hide after ~2 s without mouse movement. The older "Ampliar visor" button
  still hides only the side panels. Phones keep their own full-screen button.
- **Música** (Audio panel, `lib/music.ts` + `components/MusicLibrary.tsx`, like CapCut): ~8,500 free tracks in
  `musicCatalog.json` (`scripts/music.mjs`, one letter per source): i Kevin MacLeod / Incompetech, a Audionautix, j Josh
  Woodward (needs a browser User-Agent), e Jamendo CC BY / CC0 through **Openverse** (no key; anonymous quota 1,000
  requests/day, so every answer is cached in `.cache/openverse/`), w Wikimedia Commons classical recordings, x selected
  free artists + Musopen in the Internet Archive (item licence checked), o OpenGameArt (CC0 / CC BY). NOT ccMixter (its
  files are only served to its own pages: never fake its Referer), Scott Buckley (too slow), FMA (no public files /
  API), Pixabay / NCS / YouTube library (licences forbid redistribution). Plus a LIVE Internet Archive search.
  Licences: CC0 / PD / CC BY only — never NC, ND or BY-SA. The credit line goes into `media.credit`. Downloads go
  through the `__download` proxy (allow-list in vite.config.ts, electron/main.cjs, functions/app/__download.js — keep
  the three in sync) which sends a browser User-Agent.
  - **Search** (`filterMusic` / `scoreTrack`): ranked, whole words with Spanish / English plurals stemmed
    (trumpets = trumpet = trompeta via `CONCEPT_WORDS`), title > lead instrument > listed instrument > tags; every
    word must match. "Instrumento protagonista" (`filter.lead`) keeps only tracks where the instrument carries the
    piece. BPM search was dropped at the maintainer's request (the old "Ritmo" chips remain for sources that have BPM).
  - **Listened to by AI** (`scripts/music-analyze.mjs`, run on the developer's Mac, hours, resumable): 2 × 10 s of
    every track (long MP3s: only two byte-range slices are downloaded) → CLAP (LAION larger_clap_music_and_speech,
    Apache-2.0, Xenova ONNX, pinned revision) embeddings in `.cache/music-analysis.jsonl`; `tag` step z-scores text
    prompts across the catalog → `ld` (lead instruments), `so` (solo), `v` (vocals), `ai`, and writes
    `src/lib/musicEmbeds.bin` (int8). Kevin MacLeod's tags list EVERY instrument, that's why this exists.
  - **"Buscar con IA"** (✨ next to the search box): the phrase (Spanish words → English via `TO_EN`, the text model is
    English-only) → CLAP text embedding in `ai/musicSearch.worker.ts` (text half ~125 MB, downloaded once, transformers
    cache) → cosine against `musicEmbeds.bin`.
- **Viewer zoom (PC)**: pinch / ⌘(Ctrl)+wheel zooms the VIEW (not the clip) up to 800 %, two fingers / wheel pan,
  "Ajustar" resets; the canvas gets more pixels while zoomed so it stays sharp. ⌥(Alt)+pinch/wheel scales the clip;
  the trackpad twist rotates it (Electron `rotate-gesture`, Safari gesture events; Chrome has no rotation).
- **Android gallery**: picked items reach the editor as real files through the file input (MainActivity answers
  `onShowFileChooser` with the queued URIs). Each media keeps its gallery `sourceUri`, so videos too big to store in
  the project (> 300 MB) come back by themselves when a project is opened from the home screen (or "Recuperar vídeos").
- **Themes**: every UI colour is a CSS variable in `styles.css :root` (incl. `--on-accent`, `--hi` for the playhead /
  selection / grips, `--key`, `--line`, `--menu`, `--pattern`); `lib/themes.ts` sets them (pref `theme`, applied in
  `main.tsx`). 6 dark (Leo, Medianoche = Tokyo Night, Océano = Nord, Drácula, Noche rosa = Rosé Pine, Pastel oscuro =
  Catppuccin Mocha) and 4 light (Claro, Pastel = Catppuccin Latte, Rosa = Rosé Pine Dawn, Flores = own, with an SVG
  flower pattern). New CSS must use the variables, never hard-coded UI colours (overlays on the video are fine).
  Light themes need a dark `--hi`. Theme names are neutral (no "for girls / boys" labels).
- The desktop top bar measures its right-hand buttons (`--topbar-right`) so the centred project bar never covers them
  (a fixed reserve once hid the Configuración gear).
- **Photo export (beta)**: `exportImage()` in `lib/exporter.ts` renders one frame (the playhead) with the same
  renderer; the export dialog has "Vídeo / Foto" and opens on Foto when the project only has pictures.
- **Texts** (0.1.7): fonts ship with the app (`public/fonts`, Latin subsets, regular + boldest weight, OFL / Apache,
  each with its LICENSE.txt; `scripts/fonts.mjs`). Nothing is loaded from Google Fonts (privacy + offline); the export
  waits for the fonts (`fontsReady`), the preview redraws when one arrives (`onFontLoaded`). Every text look is drawn by
  code in `lib/textDraw.ts` (canvas 2D, no images, no WebGL): stroke, glow ("Resplandor"), shadow, background, curve,
  letter / line spacing, rotation, 20 effects, 15 bubbles, entrance / exit / loop animations (per-letter ones too), and
  30 templates. All new `TextStyle` fields are optional: old projects look the same (`textAnims` maps the old
  `animation`). Tiles in the panels are rendered by the same code (`components/textThumbs.ts`), so they show exactly
  what you get. New texts arrive without animation (you see them while typing). Caption style AND animation edits go to
  every caption.
- **Text layout like CapCut** (0.1.8): the left "Texto" panel adds things (a sample text, an effect or a template each
  ADD a new text; it gets a side menu when ≥ 420 px wide, chips on phones; App widens it to 430 px on big screens); the
  right panel edits the selected text. "Agregar texto" adds a sample (`placeholder: true`) selected in the box: typing
  replaces it. Effects are presets (`TEXT_EFFECTS`: id, category, `algo` = how it's drawn, colours); templates
  (`TEXT_TEMPLATES`, ~70 in categories) may place Fluent stickers around the text (`style.deco`, loaded like fonts).
- **Text effects as layer recipes** (`lib/textRecipes.ts`, drawn by `drawRecipeLetters` / `drawRecipeBg` in
  `textDraw.ts`): ~60 families (3D block, long shadow, echo, neon tube, metallic, stripes, glitter, marker, slanted tag…)
  × palettes = ~460 effects (`r:<family>:<palette>` ids) on top of the 47 hand-made ones. Colours may follow the text's
  (`$c`, `$e`, `$s`, `±k` lighter / darker), so recolouring works. Names = family + palette, translated one by one
  (`effectLabel`). **Templates**: the 74 hand-made + generated ones (`PHRASES` × `LOOKS` per category in
  `textStyles.ts`, ≈ 36 per category, 16 categories incl. Intro y final, Ventas, Viajes, Comida, Deporte, Gaming);
  generated names are ids (`g:cat:i:k`), the tile label is `label`. Template stickers come from `public/stickers`.
- **Formas** (vector shapes, Stickers › Formas, `lib/shapes.ts`): a shape is a TEXT clip with `style.shape`
  (rect, ellipse, triangle, parallelogram, trapezoid, line, arrow, star, pentagon, hexagon, heart), so it gets
  position / scale / rotation / opacity, keyframes (`style.shape.w`, `.h`, `.weight`, `.radius`, `.slant`,
  `.strokeOpacity`, colours), animations ("Barrido" draws a line / arrow on), tracking, photo layers and the phone UI
  for free. Fill = `style.color`, outline = `style.strokeColor`; dashes, line ends (arrow, triangle, dot, round),
  rounded corners, shadow. Inspector: `ShapePanel` in `TextEditor.tsx` (Forma · Animación · Seguimiento).
- **Keyframes on texts**: `lib/keyframes.ts` works on any `KClip` (media and texts). Text keys are in the text's own
  seconds (`trimStart` = seconds cut off its start, set by splitting / trimming the left edge). Paths 'style.x',
  'style.scale', 'style.opacity', 'style.strokeWidth'… and COLOURS ('style.color', 'style.strokeColor'…: stored as
  0xRRGGBB, each channel interpolated). Unset optional settings have defaults in `DEFAULTS` (scale 1, opacity 1…),
  never 0. The viewer moves / scales texts through `setValues` (keyframe-aware). ◆ / K on a text = x, y, scale, rotation.
- **Seguimiento (tracking)**: texts and stickers / photos above the video. The box is drawn on the viewer at the
  playhead; the tracker follows the object on the COMPOSED picture (so crops, zooms and keyframes are included), at
  320 px / 30 fps (256 px / 15 fps for clips over 20 s), forwards and backwards from that frame (OpenCV median flow
  + template matching when the points get lost). The path is thinned (RDP, 0.0025, a key at least every 0.5 s) into
  normal position (and optional size) keyframes; `clip.track` remembers it. Background job (busy card, cancellable).
  With "Reconocer personas y objetos con IA" (on by default) every 2nd–3rd rendered frame also goes through MediaPipe's
  Object Detector (EfficientDet-Lite0, CPU, ~50 ms at 320 px, model downloaded once): `fuse()` in `ai/detector.ts`
  picks the detection under the box at the start and moves the point-tracker path onto that same thing in later frames
  (blended corrections) — it keeps following a person who turns around. Offline / no model: plain tracking.
- **Voz en off**: Audio panel › "Voz en off" (also Texto panel and the phone's bottom bar): text → Piper voice → an
  audio clip at the playhead, no text clip (`voiceOver()` in `lib/tts.ts`; shared voice picker in `TtsPanel.tsx`).
- **Texto a voz**: Piper voices (rhasspy/piper-voices on Hugging Face), only licences that allow any use (CC0, public
  domain, CC BY / BY-SA, Apache, Unlicense, CMU) — never NC ones. The phonemizer's wasm + espeak data (jsDelivr,
  @diffusionstudio/piper-wasm@1.0.0, checked by SHA-256) and each voice download once into Cache Storage
  `orion-voices-v1` (Configuración → Espacio counts / deletes it). The result is a WAV stored in the project
  (`generated`), on an audio track at the text's start; `text.tts` points to it (re-voicing replaces it).
  onnxruntime-web doesn't load its .wasm in `vite` dev when node_modules is a symlink (worktrees): test TTS on a build.
- **Phone timeline zoom** keeps the moment under the fingers (pinch) or the mouse (ctrl + wheel), like computers; the
  playhead in the middle shows whatever lands there. The ◆ button reads ◆+ (adds a keyframe) or ◆− (on one: removes it).
- **Android: missing big videos** come back from the gallery by their remembered id, or else by name + size
  (`relinkFromGallery`), and remember the id from then on. "Elegir archivos…" on Android opens Leo's own gallery.
- **Compound clips**: nested timelines (`compound`), entered/exited with `enterCompound` / `exitCompound`.
- **Generated media** (reversed clips, frozen frames) are stored inside the project (`generated: true`).
- **Inspector props** (`Prop` in `MediaInspector.tsx`): `min`/`max` are in the value's own units (volume 0–2,
  mask −1…1); `scale` converts to what's shown (%). A past bug mixed these up and broke many sliders — there is an
  end-to-end test that every slider reaches its real maximum.
- `[hidden]` always wins (`display: none !important` in styles.css). Use the `hidden` attribute freely.

---

## 6. UX rules (the maintainer is precise about these)

General
- Professional, calm UI: dark theme, our own `Range` sliders, custom selects, thin scrollbars.
- Moving the playhead always pauses. Scrubbing shows the exact frame.
- **Magnets ("imán")** make things align exactly, not "by eye":
  - Trimming a clip edge sticks to the **playhead first**, then to the start/end of clips on **other** rows (texts,
    stickers, audio, overlays) and 0 s — **never** to the neighbour on the same row (its edge is where the clip
    already is, which felt like "snapping to a random point"). It stays stuck until dragged a bit further.
  - Phones vibrate very briefly when something snaps (`buzz()` in `Preview.tsx`; Android needs the VIBRATE
    permission, already in the manifest).
  - Viewer: corner resize and pinch stick at 100 % scale and 0° / 90° (the trackpad twist too).
  - Computers: dragging the playhead sticks to the start / end of every clip, text, sticker and sound (and 0 / the
    end), with the same "stays until dragged a bit further" feel.
- The "Escala" slider goes to 1200 %; typing allows up to 10 000 % and the slider stretches to it (never jumps back).
- **The selected clip's white frame = its grips, drawn OUTSIDE the clip** (phone timeline), like CapCut: no picture
  under them, the clip is only what's between them. The grip's **inner edge** is the clip's first / last pixel and is
  what sticks to the playhead; the grip sticks out on the other side. Touch areas are enlarged invisibly, outwards.
- Export defaults: the frame rate of the footage, and never upscale beyond the project resolution.

Phone editor (`src/mobile`, used for Android and any screen ≤ 820 px)
- Not a shrunken desktop: it follows the mobile editor pattern (CapCut-like *behaviour*, Leo's own look).
- Home screen → "Nuevo proyecto" opens the gallery and goes **straight to the timeline** with the clips added.
- Timeline: **playhead fixed in the middle**, the content scrolls under it (swipe = scrub, pinch = zoom),
  tap = select, `+` adds at the end, "+ Añadir audio / texto" lanes run **to the end of the timeline** (the end of
  whatever ends last).
- Bottom bar: general tools when nothing is selected; the selected clip's tools otherwise (each opens its panel as a
  bottom sheet via `MediaInspector only=… videoSub=…`). "Superposición" adds media **above** the main track.
- Controls row under the viewer: full screen, play, ◆ keyframe, undo / redo. Coffee button in the top bar.
- Viewer: drag to move, finger-sized corners, two-finger pinch to scale and twist to rotate.

Coffee / donations
- `AUTHOR.paypalMe` and `STRIPE_LINKS` in `src/config/author.ts`. Picking a coffee shows, at the same time, the
  dance video (`public/support/dance.webm`, full-screen thanks + confetti) on top and "¿Cómo quieres pagar?" below
  with **PayPal** (paypal.me/<name>/<amount>EUR) and **Tarjeta · Google Pay · Apple Pay** (the coffee's own Stripe
  Payment Link: 1 / 3 / 5 / 10 €; any other amount uses the "customer chooses" link). Nothing opens by itself.
  Don't show the dance before a coffee is picked (the maintainer doesn't want it to feel like spam).
- Stripe Payment Links are public URLs (`https://buy.stripe.com/...`). **Never put Stripe keys** (`sk_`, `pk_`,
  `rk_`) in the repo. New amounts = new links created by the maintainer in dashboard.stripe.com/payment-links
  (tax collection off).
- **No Bizum**: Bizum has no payment links for individuals (only shops via Redsys), so it would require publishing
  the maintainer's phone number. **Never put his phone number in the repo, the app or the website.**

---

## 7. Translations (mandatory for any UI text)

- The UI is written in **Spanish** and Spanish text is the translation key. `src/i18n/index.ts` swaps texts and
  tooltips on screen at runtime (MutationObserver) for `en`, `fr`, `pt` (pt-BR). In Spanish nothing runs.
- After adding or changing UI text: `node scripts/i18n-extract.mjs`, then add the new keys to
  `src/i18n/en.json`, `fr.json`, `pt.json` (keep placeholders `{0}` identical).
- Prefer **whole sentences** as one template string (`` `Tus vídeos son de ${a} fps…` ``) over JSX split around
  `{values}`, so they translate as a unit.
- Put `translate="no"` on user content (clip names, typed text, project names).
- The Electron menus are translated in `electron/main.cjs` (`MENU`), updated through the preload bridge.
- The website has its own small dictionary inside `website/index.html` (`const T`). `scripts/build-site.mjs` turns it
  into one static page per language (`/es/`, `/fr/`, `/pt/`, English at `/`) with hreflang, so search engines index
  every language; keep the `sitemap.xml` alternates in sync when adding a language.

---

## 8. Testing and verifying

- Before publishing: `npx tsc --noEmit -p .`, `npm test`, `npm run test:app` (Playwright + Electron, **throwaway profile**:
  never touch the maintainer's real app data or projects).
- The app suite covers: language picker, start screen, import, timeline add/split/undo, every slider's range, mask
  editing on the viewer, filters / effects, stickers (designs, illustrations), transitions, background export of a
  real MP4, projects, dialogs, voice-isolation progress, language switching, and the **phone flow** (home → new
  project → timeline → swipe → magnet trim → split → sheets). The new photo / AI tools (0.1.9) have unit tests for
  their maths (collage, liquify, faceRetouch, aiUpscale, smoothSlow) but no end-to-end test yet.
- Checking in a browser: `npm run dev` (or a worktree's own vite). `window.__orion` (dev server, or a local
  `vite preview` on localhost with a port; never in the Android app) exposes `store`, `importFiles`, `newPhotoProject`,
  `eraseOnCanvas`, `smooth`, `upscale`, `home`. ONNX models (eraser, upscaler, slow motion) don't load in `vite` dev
  when node_modules is a symlink (worktrees): test them on a build. Keep the tab in front: background tabs throttle
  timers and MediaPipe / workers look stuck. Test media: `public/_test/` (never the maintainer's own videos).
- Phone checks: the Android emulator AVD `Medium_Phone_API_35` (no real GPU: imports and redraws are slow there,
  that's not a bug). The maintainer's own phone runs **Leo Dev** (`npm run android:live`): a separate app id
  (`app.orion.editor.dev`) that loads the dev server through `adb reverse`, so code changes appear live.
  Don't take screenshots of the maintainer's real phone; use the emulator for visual checks.
- Big camera files (> 300 MB) are not stored inside projects; after a reload they are relinked by folder (desktop) or
  by their gallery id (Android).
- To measure on the phone: Leo Dev's WebView is debuggable (`adb forward tcp:9335 localabstract:webview_devtools_remote_<pid>`,
  then CDP `Runtime.evaluate`). Only with the maintainer's OK; read numbers, never screenshots. Samsung's adaptive
  refresh drops to ~24 Hz when no finger touches the screen, so pace benchmarks yourself instead of using rAF.

---

## 9. Releases and publishing

- Version in `package.json` (+ `versionName`/`versionCode` in `android/app/build.gradle`; versionCode +1 each release)
  and `node scripts/licenses.mjs` (the credits show the version).
- Installers: `npm run dist:all` then `npm run android:release` — one after the other, both write `dist/` — then a
  GitHub Release on `rafa794/leo`. The machine has several gh accounts; never switch the active one, pass the token:
  `GH_TOKEN=$(gh auth token -u rafa794) gh release create vX.Y.Z -R rafa794/leo --title "Leo X.Y.Z" --notes "…" <files>`
  (run inside `release/`). Release notes in English. Push + tag first: `git push origin main && git tag vX.Y.Z && git push origin vX.Y.Z`.
- **The website's buttons download from the LATEST release.** An APK-only release (he sometimes asks "solo la APK")
  makes the Mac / Windows / Linux buttons give 404 until a release with every installer is published — tell him.
  0.1.8 and 0.1.9 were APK-only: the next full release must include all installers.
  Asset names have **no version** (`Leo-mac-arm64.dmg`, `Leo-Setup-x64.exe`, `Leo-Portable.exe`,
  `Leo-linux-x86_64.AppImage`, `Leo-linux-amd64.deb`, `Leo-android.apk`…) so the website's
  `releases/latest/download/<name>` links keep working.
- Apps are unsigned (no paid certificates): the website and README explain the macOS / SmartScreen first-run steps.
- **Android signing key lives outside the repo** (`~/.orion-signing/`). Never commit keys, passwords,
  `keystore.properties`, `.jks`, tokens or `.env` files. Losing the key means existing users can't update.
- Website + web app: `npm run site:build` → Cloudflare Pages (build command `npm run site:build`, output
  `site-dist`, env `NODE_VERSION=22`, `ELECTRON_SKIP_BINARY_DOWNLOAD=1`). Files must be ≤ 25 MiB
  (`build-site.mjs` drops the one ONNX wasm that transformers.js loads from its CDN anyway).
- Licenses: `scripts/licenses.mjs` builds `public/licenses.json` (shown in the app). Add any new model/asset to its
  credits list with its license.

---

## 10. Repository hygiene (important)

- Commits go out as the maintainer's personal GitHub identity (configured locally for this repo). Never change
  git/gh accounts globally.
- **Never add references to the maintainer's employer, work accounts or work email** anywhere (code, docs,
  commits, metadata). His own name, photo and donation links are fine; **his phone number is not**.
- Keep IDE folders (`.idea/`, `.vscode/`), simulator state (`.wrangler/`), build output (`dist/`, `release/`,
  `site-dist/`) and test output out of git (already in `.gitignore`).
- Before committing, scan the staged files for secrets and private data.
- End commit messages with a `Co-Authored-By:` line for the AI that helped, if your tool adds one.

---

## 11. Known traps

- **WebCodecs on emulators / some phones can hang**: imports and exports use timeouts with `<video>` fallbacks
  (`withTimeout`). Don't remove them.
- Grid layouts with a wide scrollable child need `grid-template-columns: minmax(0, 1fr)` / `min-width: 0`, or the
  whole page widens (happened in the phone editor).
- In Playwright, `page.setViewportSize` overrides the Electron window size (use it to test the phone layout).
- OpenCV.js module is thenable: wrap it (`{ cv }`) before resolving a promise with it.
- Reverse audio must be resampled to 48 kHz stereo before AAC encoding.
- Newer Android WebViews draw under the status bar: keep `env(safe-area-inset-*)` paddings.
- Electron: links open in the system browser; downloads in tests are redirected with `will-download`.
- Cloudflare Pages applies `_redirects` **before** static files: never add a catch-all like `/app/* /app/ 200`
  (it served every CSS / image as HTML and the web editor went blank). After deploying, check that
  `/app/assets/*.css` comes back as `text/css`.
- Website analytics: Cloudflare Web Analytics (free, no cookies), injected by `build-site.mjs` **only into the website
  pages** when the Pages env var `CF_ANALYTICS_TOKEN` is set. Never add analytics, telemetry or trackers to the editor
  (`/app/`, desktop, Android), and don't enable Pages' automatic Web Analytics toggle (it would inject into `/app/`). Don't add year-long `immutable` cache headers either: a request made
  while a deploy is spreading can get a page instead of the file and that wrong answer would stay cached.
  `website/404.html` makes missing files a real 404 (not the landing page).

---

## 12. Roadmap / ideas (ask before starting big ones)

**Where things stand (1 Dec 2026, version 0.1.9)** — things to know or finish next:
- 0.1.8 and 0.1.9 were published with the APK only: the website's desktop buttons 404 until a full release (see §9).
- The 0.1.9 photo / AI tools were checked in a desktop browser and an Electron build, not yet on a real phone:
  watch the Android WebView (MediaPipe GPU delegate, memory with big photos, ONNX speed on one thread).
- Face retouch strengths were tuned on a small face only: adjust them on real portraits (`shadePixel` and the
  shader in `lib/faceRetouch.ts`).
- Pages are not cross-origin isolated (no COOP/COEP), so ONNX runs on ONE thread: LaMa ≈ 5–20 s per photo, the
  upscaler minutes for big photos, smooth slow motion minutes per clip. Turning isolation on would speed them up ×3–4
  but must not break cross-origin downloads (stickers, music, models).
- Hypic tools still missing: Plantillas (photo templates), Selectivo (local adjustment points), Ambientes, marcos
  (frames). Generative "Efectos de IA" / "Sustituir con IA" are NOT possible free and on-device: don't promise them.
- GitHub Dependabot reports vulnerable dependencies on main: review when there is time (don't upgrade blindly).

Things CapCut keeps behind "Pro" that Leo should offer free (CPU-friendly versions):
- Object / person removal with AI ("borrar con IA"), face retouch, quality enhance / upscale.
- Voice changer effects, text-to-speech, noise reduction presets.
- Animated word-by-word caption templates (TikTok style).
- Auto reframe 16:9 → 9:16 following the action; motion tracking (text / sticker following a subject).
- Transitions between clips; premium-like effects, filters, fonts and templates (free assets only).
- Long video → short highlights (e.g. detect loud moments in the audio); AI color correction, curves, HSL.
- Phone editor: long-press to reorder clips, transitions button between clips, dedicated volume panel.
- Photo editor next steps (0.1.9 built most of Hypic's tools, see §5): templates, frames, "Selectivo" (local
  adjustment points), AI background replace (needs a free, CPU-friendly model), resize for social sizes.
- Promotion helpers: tutorial pages on the website (SEO). Search Console + Cloudflare Web Analytics are set up by the maintainer in their dashboards.

Rejected: anything that needs a GPU to be usable, generative AI effects / "Sustituir con IA" (need a GPU or a paid
server), paid services, accounts, tracking.
