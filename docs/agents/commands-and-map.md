# Commands and project map

Every npm / node script and where each thing lives in the code.

## 3. Commands

```bash
npm install                # also copies MediaPipe wasm to public/ (postinstall)
npm start                  # dev: server + web editor in a big Chrome window + installs "Leo" (latest code) on a USB phone (scripts/dev.mjs)
npm run dev:web | dev:phone | dev:phone:quick | dev:desktop | dev:stop   # one piece each (see README "Trying your changes")
npm run dev                # browser version, http://localhost:5173
npm run mac                # desktop app (Electron) from a fresh build
npm run mac:build          # release/mac-arm64/Leo.app  ← the maintainer uses this app daily
npm run dist:mac | dist:win | dist:linux | dist:all   # installers (unsigned)
npm run android:release    # signed APK → release/Leo-android.apk (key outside the repo, see §9)
npm run android:live       # build "Leo" with the latest code and install it over the USB phone's app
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
npm run release            # release chores, menu to pick steps (scripts/release.mjs); with flags it runs directly:
npm run release -- --list  #   --check --test --e2e --i18n | --mac --apk-dev --apk --aab --desktop --site | --publish
                           #   presets --validate (check+test), --build, --all. Publish asks the version + typed confirmation
npm run validate           # = release --validate (typecheck + Vitest)
npm run android:dev        # same: "Leo" (release-signed) with the latest code, installed over the phone's app
npm run i18n:missing       # extract keys + write i18n-todo/{en,fr,pt}.json with the missing ones ("": to fill)
npm run i18n:apply         # merge filled i18n-todo values into src/i18n/*.json (checks {0} placeholders)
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
scripts/                  dev.mjs (npm start / dev:*), licenses.mjs (credits), i18n-extract.mjs, i18n-missing.mjs, release.mjs, build-site.mjs, android-live.mjs
tests/unit, tests/app     Vitest and Playwright suites
```

---
