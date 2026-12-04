# HANDOFF — continue Leo where the last session stopped

Written 1 Dec 2026 at the end of a long Claude Code session. Read this first, then **`AGENTS.md`** (the permanent project
guide: rules, architecture, core concepts, traps). This file is the snapshot of *where we are now* and *what was
learned in this session*; AGENTS.md is the long-lived reference. When they disagree, the code wins, then AGENTS.md.

> **Talk to the maintainer (Rafa) in Spanish.** Code, comments, commit messages and docs in English. UI text is
> written in Spanish first and translated (see §9).

---

## 1. Project goal

**Leo** is a **free, open-source (GPL-3.0) video AND photo editor** with the editing model people know from CapCut
(magnetic main track, overlay tracks, keyframes, quick tools) and, since 0.1.8–0.1.9, a photo editor like
InShot / Hypic. Platforms: **Mac, Windows, Linux (Electron), Android (Capacitor) and the browser**
(https://leoapp.dev, web app at `/app/`). iOS is not set up (needs a paid Apple account).

Why it exists — the promise every change must keep:
- **Free for real**: every feature, no watermark, no "Pro", no account, no ads. Donations only ("Invítame a un café").
- **Private / local**: editing, export and AI run on the user's device. Nothing is uploaded, no telemetry.
- **Runs on modest machines**: nothing may *require* a dedicated GPU; heavy things are optional background jobs.
- **Free tools only**: open-source libraries, free models downloaded once, free hosting (GitHub Releases,
  Cloudflare Pages). Never paid APIs/SDKs, trackers or analytics inside the editor.

The maintainer is a solo creator who also runs (football) sports channels, but Leo is pitched as a **general** editor.

Repo: https://github.com/rafa794/leo · Releases: GitHub Releases · Website: Cloudflare Pages (leoapp.dev).

---

## 2. Current state

### Versions
- `main` = **0.1.9** (commit `67d7c30`), tagged `v0.1.9`, pushed.
- GitHub Releases: **v0.1.9 = Latest, APK only**; v0.1.8 = APK only; v0.1.7 = every installer.
  ⚠️ The website's download buttons point to `releases/latest/download/<name>`, so **Mac / Windows / Linux buttons
  currently give 404**. The next full release must upload every installer (see §6 and §8).
- Android `versionCode 10`, `versionName "0.1.9"` (`android/app/build.gradle`).

### Uncommitted at the time of writing
- `AGENTS.md` and `.github/copilot-instructions.md`: updated docs (file map, working style, testing, publishing,
  "where things stand"). **Not committed / not pushed** — the maintainer was asked and hasn't answered yet.
- `HANDOFF.md` (this file): new, not committed.

### What works (tested)
- Whole video editor (see AGENTS.md §5). Unit tests **99 passed**, app e2e tests (Playwright + Electron)
  **37 passed** on 0.1.9 before publishing.
- **0.1.8** (published): start screen outside the editors (Editar vídeo / Editar foto / projects), photo editor with
  "Capas" bar, "Editar este fotograma como foto" + "Volver al vídeo", Vista completa (F / Esc), ~110 code-drawn
  editable stickers + illustration packs (Open Peeps, Humaaans, Open Doodles, Kenney, game-icons), CapCut-like
  **music library** (~1,795 tracks: Kevin MacLeod, Josh Woodward, Audionautix + live Internet Archive search with
  mood / instrument / tempo / length filters), compound clips show their inner clips' thumbnails.
- **0.1.9** (published), checked in desktop Chrome (dev server and a production build) and partly in Electron:
  - Photo "**Retoque**" tab / phone tool (`components/PhotoTools.tsx`):
    Retrato IA, Rostro, Piel, Maquillaje (`RetouchDialog` + `lib/faceRetouch.ts`, MediaPipe Face Landmarker),
    Remodelar (`LiquifyDialog` + `lib/liquify.ts`), Borrar con IA / Clonar / Mosaico / Desenfoque (`EraseDialog`),
    Pincel (`DrawDialog`), Mejorar calidad ×2/×4 (`lib/aiUpscale.ts`, Real-ESRGAN; 640×800 → 1280×1600 in 71 s).
  - **AI erase with LaMa** ("Alta", default for photos) — verified: reconstructs a wall + circular window convincingly
    where MI-GAN smeared. MI-GAN stays as "Rápida" and for video.
  - "Selección inteligente" (tap an object → mask; MediaPipe Interactive Segmenter "MagicTouch").
  - Ajustar: one-tap Automático / Mejorar / Intensificar color / Borrar neblina / Flash / Iluminación
    (`lib/autoAdjust.ts`), new sliders Exposición, Claridad, Borrar neblina, Grano, **HSL** per colour band.
  - Effects group "Artístico": Boceto a lápiz, Acuarela, Óleo, Dibujo animado, Semitono, Pastel soñador.
  - Stickers → **Formas** (16 code-drawn shapes, colour editable).
  - **Fondo del lienzo** (`settings.bgStyle`: color / blurred picture / transparent → PNG).
  - **Collage** (1–9 photos, layouts, ratio, gap, colour) and **Editar en lote** from both start screens.
  - **Cámara lenta fluida** (`lib/smoothSlow.ts`, RIFE on CPU): verified on a build — 1 s of 720p at 0.5× in 12.6 s
    including the first 22 MB model download.
  - "Quitar fondo" shows model download progress, caches it, falls back to CPU if the GPU delegate never answers.
  - Sliders snap to 0 / 100 % / right angles while **dragged** (not with arrow keys — that broke an e2e test once).

### Desktop photo editor redesign (1 Dec 2026, uncommitted on main; also commit 3826c10 on local branch `claude/project-thread-w5t4a8`)
Rafa's feedback: the always-visible "Capas" strip, video-style scale/position in the right panel, no quick crop, a
right-click with only "Vista completa". Decided (BeFunky-like layout, Leo's own names/icons):
- **Left: tools column** (`components/photo/PhotoRail.tsx`, store `usePhotoUi` in `lib/photoEdit.ts`): Editar ·
  Retoque · Fondo (borrar y fondo) · Filtros (filtros y efectos) · Artístico · Marcos · Stickers · Texto · Texturas ·
  Fotos. Each group = sectioned tool list; a tool opens its panel ("‹" back). Destructive tools are modes with
  ✓ Aplicar / ✗ Cancelar (crop, adjustment brush) drawn over the viewer; looks apply live. Tools act on the selected
  picture layer, else the base photo.
- **Right: "Capas" panel** (`components/photo/PhotoSidebar.tsx`): drag to reorder (tracks order), eye (track.hidden),
  lock (`Track.locked`: not pickable on the viewer), base photo always bottom and never draggable on the viewer
  (`lib/photoLayers.ts fixedOnViewer`). Below: the selected layer's options (TextEditor for texts; opacity, blend,
  order, position for stickers/photos). The bottom strip is gone on computers (phones still use `PhotoLayers`).
- **Recortar y enderezar** (`lib/geometry.ts` + `components/photo/Crop.tsx`): free / ratio shapes, straighten ±45°
  (box auto-shrinks to fit), 90° turns, mirror, perspective (keystone homography, CPU warp), baked with
  `applyGeometry()` → new picture; the base photo's canvas takes the new size and layers above keep their spot.
  `clip.cropFrom` = picture before + settings, so re-cropping starts from the uncropped picture (any other baked tool
  clears it). `clip.orig` = first picture, shown by the **Comparar** (hold) button on the viewer.
- **Niveles / Curvas** (`lib/tone.ts`, monotone cubic, one 256×1 texture read per channel in `gl.ts`), **Sustituir
  color** (hue range → new colour, in the shader), **Pincel de ajustes** (`lib/localAdjust.ts` + `photo/Brush.tsx`,
  CPU, painted mask, bakes), **Cambiar tamaño** (project size only, keeps shape).
- **Marcos** (`lib/frames.ts`, 17 code-drawn: content drawn smaller inside, hit boxes mapped) and **Texturas**
  (`lib/textures.ts`, 20 procedural: light leaks, rays, flare, bokeh, rain, snow, fog, dust, paper, grunge, patterns…)
  are `settings.frame` / `settings.texture`, drawn in `render.ts` (preview = export).
- **Right-click on the photo** (`components/photo/photoMenu.tsx`): copy / paste / duplicate / delete, order, hide /
  lock, crop / turn / flip, auto adjust, quitar fondo, borrar con IA, retrato, pincel, copy / paste style, reset,
  copy image to clipboard, export, full view.
- Tested in the desktop browser (Vite from the worktree): crop + straighten + move box + apply (canvas 640×400 →
  327×327), all frames / textures rendered through `exportImage`, curves preset, brush paint + apply, text layer in
  Capas, right-click menu. Unit tests: `geometry.test.ts`, `photoTools.test.ts`. NOT tested: Electron app, phone
  (mobile UI unchanged), big photos (perspective warp on CPU at full size), MaskOverlay / tracking with a frame on.
- Pending from Rafa's plan: batch 2 = new retouch (blemish, red eye, eye / hair colour via MediaPipe hair segmenter,
  tan, shine) + blurs (lens blur with a small depth model, tilt-shift, edges, noise); batch 3 = small-AI artistic
  styles (fast style transfer, public-domain-trained). Rafa wants a proactive attitude to small CPU AI models.

### Half-done / not verified
- **Nothing from 0.1.9 was tried on a real phone or the Android emulator.** Risks: MediaPipe GPU delegate on Android
  WebView, memory with big photos, single-threaded ONNX speed, the system file picker for Collage / Lote on Android.
- Face retouch strengths were tuned only on a ~38 px face (`public/_test/photo.jpg`); need real portraits.
- The collage project's cover thumbnail on the start screen shows only its plain background layer.
- Desktop installers for 0.1.8 / 0.1.9 were **built** (in `release/`, git-ignored) but not uploaded.
- No e2e tests for the 0.1.9 photo / AI tools (only unit tests of their maths).
- Mobile "Quitar fondo" toggle: the reported "nothing happens" was most likely the silent first download / a hung
  GPU delegate; fixed with progress + CPU fallback but **not confirmed on the maintainer's phone**.

### Broken / known issues
- Website desktop download buttons → 404 (see above).
- GitHub Dependabot reports 6 vulnerabilities (2 critical, 4 moderate) on `main` — not reviewed.
- `vite.config.ts` changed (download proxy allow-list + User-Agent); an already-running dev server must be restarted.

---

## 3. Architecture and stack

- **React 19 + TypeScript (TS 7 native; i18n extractor uses a `typescript-js` alias = TS 5.9) + Vite 8**, state in
  **zustand** (`src/store`).
- **mediabunny** (WebCodecs) for MP4 decode / encode, exports streamed to OPFS.
- **WebGL2** single colour pass (`src/lib/gl.ts`): adjustments, HSL, LUT filters, effects, chroma key, masks.
- **onnxruntime-web (wasm, CPU)** in workers: LaMa + MI-GAN (`ai/inpaint.worker.ts`), Real-ESRGAN
  (`ai/upscale.worker.ts`), RIFE (`ai/interp.worker.ts`), Piper TTS (`ai/tts.worker.ts`).
- **MediaPipe tasks-vision**: selfie segmenter (quitar fondo), face landmarker, interactive segmenter (MagicTouch),
  object detector (tracking). Wasm copied to `public/mediapipe-wasm` by `npm install` (postinstall).
- **OpenCV.js** (stabilizer, tracking), **transformers.js / Whisper** (captions), **RNNoise** (voice).
- **Electron** desktop (`electron/main.cjs`, `preload.cjs`, served from `app://orion`), **Capacitor 8** Android.
- Tests: **Vitest** (unit, `tests/unit`) + **Playwright driving Electron** (`tests/app`, throwaway profile).

Folder map (full list with one line per file in AGENTS.md §4):
```
src/App.tsx, main.tsx        desktop layout (≤ 820 px → src/mobile), entry (+ window.__orion test helpers on localhost:port)
src/store/editor.ts          THE project state, undo/redo, all edit actions
src/lib/render.ts            draws one frame — preview AND export share it (incl. canvas background)
src/lib/gl.ts, effects.ts    colour / effect shader and the effects catalog
src/lib/objectRemoval.ts     erase engine + replacePicture() (bakes a new generated picture, one undo step)
src/lib/modelCache.ts        fetchModel(): AI model download with progress → Cache Storage "orion-ai-v1"
src/lib/aiModels.ts          pinned model URLs (LaMa, MagicTouch)
src/lib/faceRetouch.ts, faceMesh.ts, liquify.ts, aiUpscale.ts, smoothSlow.ts, autoAdjust.ts, collage.ts, batch.ts
src/lib/photoMode.ts         photo projects (settings.mode = 'photo'), frame → photo, back to video
src/lib/music.ts             music library (catalog musicCatalog.json + Internet Archive live search)
src/lib/stickerStore.ts, stickerDesigns.ts   sticker store / code-drawn stickers (incl. "Formas")
src/components/              desktop UI: MediaInspector (tabs incl. Retoque), PhotoTools, Erase/Retouch/Liquify/
                             Draw/Collage dialogs, CanvasBackground, SmoothSlow, HomeScreen, PhotoLayers…
src/mobile/                  phone editor (MobileApp tools & sheets, MobileTimeline, MobileHome)
src/ai/                      workers + MediaPipe helpers
src/i18n/                    runtime swapper keyed on Spanish text; en/fr/pt.json; strings.json (extracted keys)
electron/, android/          desktop / Android shells
functions/app/__download.js  Cloudflare Pages Function: download proxy for music (allow-list)
website/                     landing page (4 languages); scripts/build-site.mjs builds site-dist/
scripts/                     dev.mjs (npm start / dev:*), licenses.mjs, i18n-extract.mjs, music.mjs, stickers.mjs,
                             illustrations.mjs, transitions.mjs, fonts.mjs, android-live.mjs
tests/unit, tests/app        Vitest / Playwright
```

---

## 4. Decisions and why (with rejected alternatives)

- **Photo editor = a normal project with `settings.mode = 'photo'`** (base picture on the main track, layers above,
  everything at t = 0) → reuses every picture tool. Rejected: a separate photo app/codebase.
- **Start screen outside both editors** (like the language picker), shown at every launch; last project loads
  behind it. The maintainer explicitly wanted it outside any editor layout.
- **Destructive photo tools bake a NEW generated picture** (`replacePicture`) as one undo step; original never lost.
  Non-destructive things (adjust, HSL, filters, effects, background) stay as clip / project settings.
- **AI erase: LaMa for photos** (Apache-2.0, ~200 MB, downloaded once from Hugging Face pinned commit
  `Carve/LaMa-ONNX@c3c0c9e…`). MI-GAN (ships with the app) kept for video and "Rápida". The real cause of the
  "manchurrón" was also the mask: now grown (`dilateMask/growBy`) and blended with a soft edge (`softMask`).
- **Generative AI ("Efectos de IA" like Neon Ride, "Sustituir con IA") rejected**: needs a GPU or a paid server.
  Replaced by shader-made "Artístico" styles. Tell the maintainer plainly when something can't be done free.
- **Smooth slow motion**: first RIFE version (WebGPU) was removed for needing a GPU; it came back as an **opt-in
  CPU background job**: model runs at ≤ 640 px, real-frame detail restored where still, produces a copy with N× frames
  and the same source time axis (`clip.smoothFrom` to undo). Model: `walterlow/RIFE_fp32_timestep` (MIT, 21.6 MB).
  Rejected: a "lite" RIFE repo without licence; optical-flow blending (ghosting).
- **Upscaler**: Real-ESRGAN `realesr-general-x4v3` (BSD-3, 4.9 MB, `vlad-grig/realesr-general-x4v3-onnx`), photos only
  (video too slow on CPU). Tiles 256 px + 24 px context (16 px left visible seams). In photo mode the canvas grows.
- **Face retouch**: MediaPipe Face Landmarker (Apache-2.0, `float16/1` URL, ~3.8 MB) + own WebGL2 engine with CPU
  fallback; small faces found by re-detecting on tiles.
- **All AI models through `fetchModel()`** into Cache Storage `orion-ai-v1` (counted / deletable in Configuración →
  Espacio). MediaPipe tasks get `modelAssetBuffer`; GPU delegate tried with a timeout, then CPU.
- **Music library**: only CC0 / PD / CC BY. Sources kept: Incompetech (Kevin MacLeod), Josh Woodward (needs a browser
  User-Agent), Audionautix, Internet Archive live (netlabels + jamendo-albums, explicit licenseurl list — wildcards
  don't work in IA queries). **Removed at the maintainer's request: ccMixter** (files only served with ccMixter's own
  Referer — faking it was refused as hotlink-bypassing) and **Scott Buckley** (server too slow). Never NC / ND / BY-SA.
  Downloads go through the `__download` proxy; its allow-list lives in THREE places kept in sync: `vite.config.ts`,
  `electron/main.cjs`, `functions/app/__download.js`. **No Referer spoofing anywhere.**
- **Stickers**: no copyrighted memes or branded characters, no Giphy/Tenor, never unDraw / Icons8 / DrawKit.
- **Collage** = a plain-colour base picture + each photo as a cropped overlay layer (stays editable).
  **Batch edit** = edit the first photo, save all with its adjust / LUT / effect at their own sizes.
- **Slider magnet** only during pointer drags (arrow keys must step off 0).
- **Wide/narrow side panels use hysteresis** (wide ≥ 420 px, narrow < 380 px) — a flip-flop loop broke e2e tests.
- **Releases**: asset names without version so website links keep working; Android signing key outside the repo.

---

## 5. Problems met and how they ended

| Problem | Outcome |
|---|---|
| Cinema view blank | fixed: `.app.cinema { grid-template-rows: minmax(0,1fr) }` |
| Stickers e2e "element is not stable" | fixed: panel width hysteresis |
| "Editar vídeo" opened the photo editor | fixed: `newProject` strips `mode`/`from` |
| Search "épica" found nothing | fixed: Spanish/English synonyms (`SYN` in music.ts) |
| ccMixter 403 without its Referer | **dropped ccMixter** (no spoofing) |
| Scott Buckley ~15 KB/s | dropped |
| AI erase looked like a smudge | LaMa + grown mask + soft blend |
| Mobile "Quitar fondo" did nothing visible | progress bar + cache + GPU→CPU fallback (not yet confirmed on phone) |
| `InteractiveSegmenter` API changed in tasks-vision 1.2.x | use `InteractiveSegmenterLegacy` with MagicTouch |
| GLSL: helpers used before declared | moved `rgb2hsv/hsv2rgb/applyHsl` above `effectColor` |
| ONNX "expected magic word" in `vite` dev from a worktree | known: onnxruntime-web can't load wasm when node_modules is a symlink → test on a build (`vite build && vite preview`) |
| Face detection "stuck" while testing | the browser tab was in the background (timers throttled) — keep it in front |
| e2e "color sliders change the value" failed | slider magnet ate arrow-key steps → magnet only while dragging |
| `gh release create` → HTTP 404 | wrong active gh account; use `GH_TOKEN=$(gh auth token -u rafa794)` |
| Web test version didn't show changes | the server on :5173 ran from an old scratch worktree; `npm run dev:web` replaces stale Vite servers itself |
| APK-only releases break desktop buttons | **open**: needs a full release |
| Dependabot vulnerabilities | **open** |

---

## 6. How to run it

Requirements: macOS (the maintainer's machine), **Node 22** (`v22.15.1` used), npm, Chrome (web dev),
Android SDK + JDK 21 at `/opt/homebrew/opt/openjdk@21` for Android builds.

```bash
npm install                 # also copies MediaPipe wasm into public/mediapipe-wasm
npm start                   # dev server + web editor (Chrome, big window) + "Leo Dev" on a USB phone
npm run dev:web             # dev server + web editor only (stops a stale Vite on :5173 by itself)
npm run dev                 # just Vite at http://localhost:5173
npm run dev:stop            # stop dev server / dev desktop app
npm run mac                 # desktop app (Electron) from a fresh build
npm run mac:build           # release/mac-arm64/Leo.app — the app the maintainer uses daily
npm run dist:all            # all desktop installers (unsigned) → release/
npm run android:release     # signed APK → release/Leo-android.apk (run AFTER dist:all, never in parallel: both write dist/)
npm run android:live        # "Leo Dev" live reload on a USB phone
npm run site:build          # website + web app → site-dist/ (Cloudflare Pages)
npx tsc --noEmit -p .       # typecheck — must be clean
npm test                    # unit tests (99 at 0.1.9)
npm run test:app            # e2e: builds, then Playwright drives Electron with a throwaway profile (37 at 0.1.9)
node scripts/i18n-extract.mjs   # after any UI text change
node scripts/licenses.mjs       # credits list (also stamps the version)
```

Publishing (only when the maintainer asks):
```bash
# bump package.json version + android versionCode/versionName, node scripts/licenses.mjs
npx tsc --noEmit -p . && npm test && npm run test:app
npm run dist:all && npm run android:release
git push origin main && git tag vX.Y.Z && git push origin vX.Y.Z
cd release && GH_TOKEN=$(gh auth token -u rafa794) gh release create vX.Y.Z -R rafa794/leo --title "Leo X.Y.Z" --notes "<English notes>" \
  Leo-android.apk Leo-mac-arm64.dmg Leo-mac-x64.dmg Leo-Setup-x64.exe Leo-Setup-arm64.exe Leo-Portable.exe \
  Leo-linux-x86_64.AppImage Leo-linux-arm64.AppImage Leo-linux-amd64.deb Leo-linux-arm64.deb
curl -sIL https://github.com/rafa794/leo/releases/latest/download/Leo-android.apk | grep -i content-length   # verify
```
Then rebuild his app: `npm run mac:build` (and `npm run android:live` if a phone is plugged in).

Testing AI features in a browser: build + preview (worktree-safe), keep the tab in front, use `window.__orion`
(`store`, `importFiles`, `newPhotoProject`, `eraseOnCanvas`, `smooth`, `upscale`, `home`; only on localhost with a
port). Test media only from `public/_test/` (clip1/clip2/person/clip4k mp4, photo.jpg, noisy.wav) — it's stripped
from builds.

---

## 7. Configuration (names only — no secrets here)

- **Environment variables**: `CF_ANALYTICS_TOKEN` (Cloudflare Pages env, website pages only — never `/app/`),
  `NODE_VERSION=22` and `ELECTRON_SKIP_BINARY_DOWNLOAD=1` (Cloudflare Pages build), `ANDROID_HOME`, `ANDROID_SERIAL`,
  `JAVA_HOME` (Android scripts), `ORION_DEV_URL` (dev desktop app), `PROMO_FILTER` / `PROMO_SCALE` / `PROMO_TITLE`
  (promo screenshots), `VITE_APP_VERSION` (injected by Vite).
- **Android signing**: `~/.orion-signing/` with `keystore.properties` + keystore (outside the repo; losing it means
  users can't update — remind him to back it up).
- **GitHub**: repo-local git identity = personal account `rafa794` (noreply email) with a repo-local credential helper.
  The machine's global gh active account is a work account: **never switch it**; pass `GH_TOKEN` per command.
- **Donations** in `src/config/author.ts`: PayPal.me + public Stripe Payment Links (never Stripe keys), Web3Forms
  access key for suggestions, author name/photo. **Never his phone number.**
- **External services (all free)**: GitHub Releases, Cloudflare Pages (site + `functions/app/__download.js`),
  Hugging Face (LaMa, RIFE, Real-ESRGAN, Piper voices — pinned commits), storage.googleapis.com (MediaPipe models),
  jsDelivr / raw.githubusercontent (stickers, illustrations, piper-wasm), Internet Archive, Incompetech,
  Josh Woodward, Audionautix, Openverse (sound effects).
- **Local caches**: Cache Storage `orion-ai-v1`, `orion-voices-v1`, `orion-stickers-v1`, `transformers-cache`;
  IndexedDB `orion`; OPFS `orion-scrub3-*`; `localStorage` `orion.*`. Internal "orion" names stay (rename to Leo would
  lose users' data) — see AGENTS.md §1.
- **Local dev conveniences (git-ignored)**: `.claude/launch.json` has configs `orion`, `orion-running`, `orion-site`,
  `leo-wt` / `leo-wt3` / `leo-wt3-build` (the last three point to scratch worktrees that may disappear).
  Scratch worktrees still registered: `/private/tmp/.../scratchpad/wt2` and `wt3` (detached, nothing to keep;
  `git worktree prune` after they're deleted).

---

## 8. Next steps (prioritised)

1. **Commit + push** `AGENTS.md`, `.github/copilot-instructions.md`, `HANDOFF.md` (ask first).
2. **Full release** with every desktop installer (fixes the website's 404 desktop buttons). Version 0.1.10 or
   re-upload installers to 0.1.9 — ask the maintainer.
3. **Test 0.1.9 on Android** (emulator `Medium_Phone_API_35`, then his phone via Leo Dev): Quitar fondo, Retoque,
   Borrar con IA (LaMa download ~200 MB on mobile data — maybe warn), Collage / Lote pickers, smooth slow motion speed.
4. Tune face retouch on real portraits; fix the collage cover thumbnail (render the composed photo).
5. Add e2e tests for the photo tools (Retoque tab opens, collage creates N layers, background blur/transparent export).
6. Remaining Hypic tools: Plantillas (photo templates), Selectivo (local adjust points), Ambientes, Marcos (frames).
7. Consider cross-origin isolation (COOP/COEP) for multi-threaded ONNX (×3–4 faster) without breaking cross-origin
   downloads (`credentialless` COEP?).
8. Review Dependabot alerts.
9. Older ideas (AGENTS.md §12): Android share-intent for WhatsApp stickers; an unclear request "seguimiento a voz…
   añadirle un poco más" (ask what he meant); long video → highlights; auto reframe; word-by-word caption templates.

---

## 9. Maintainer preferences (from this and earlier sessions)

- **Language**: reply in **Spanish**; code / comments / commits / docs in English; UI text Spanish-first, then
  `node scripts/i18n-extract.mjs` + translate new keys in `src/i18n/en.json`, `fr.json`, `pt.json` (placeholders `{0}`
  identical; whole sentences as one template string, not JSX split around values; `translate="no"` on user content).
- **Before big features: multiple-choice questions**, then build everything chosen. If he answers with screenshots
  instead of choices, take it as "all of it" with the recommended options.
- **Tests**: while developing only typecheck + occasional unit test; full suites (`npm test` + `npm run test:app`)
  only before publishing.
- **Publish only when he asks**; "solo la APK" means APK only (warn about the desktop-button 404 side effect).
- After changes he wants to *see* them: web dev (`npm run dev:web`, Chrome big window), his Mac app
  (`npm run mac:build`), his phone (Leo Dev via `npm run android:live` / `dev:phone:quick`).
- Things he does NOT want: paid services, accounts, trackers / analytics in the editor, watermarks, "Pro" tiers,
  GPU-only features, NC/ND/BY-SA music, copyrighted memes / branded characters, Bizum, his phone number anywhere,
  any reference to his employer / work accounts / work email, Stripe keys or signing keys in the repo, sports-only
  marketing (Leo is general), the dance video before a coffee is picked, generative-AI promises.
- Don't fake Referers or bypass any site's download protection.
- Don't use his personal videos (~/Downloads) or real projects in tests; throwaway profiles only; don't screenshot
  his real phone (use the emulator); don't kill his processes without a good reason (prefer the project's own
  `dev:web` / `dev:stop`).
- He's precise about UX: magnets that align exactly, phone editor that behaves like CapCut (not a shrunken desktop),
  calm professional dark UI, own sliders (`components/Range.tsx`), every colour from CSS variables (themes).

---

## 10. Things a newcomer must know (to avoid repeating mistakes)

- **Read AGENTS.md §5 (core concepts) and §11 (known traps)** before touching the editor: track order (top = front),
  keyframes in SOURCE time, `checkpoint()` once per gesture, transitions stored on the first clip, etc.
- Do multi-file work in a **git worktree**, then copy changed files back to `main`
  (`{ git diff --name-only; git ls-files --others --exclude-standard; } | sort -u` → `tar -cf - -T list | (cd main && tar -xf -)`),
  excluding the worktree's own `vite.wt.config.ts` (a `cacheDir` override) and `public/_test`. A worktree needs
  `node_modules` symlinked plus copies of `public/mediapipe-wasm` and `public/_test`.
- ONNX features **don't run in `vite` dev inside a worktree** (symlinked node_modules) → test on a build.
- Background browser tabs throttle timers: AI jobs look stuck; keep the tested tab in front.
- `npm run dist:all` and `npm run android:release` both write `dist/`: run them one after the other.
- `gh` has several accounts on this machine: always `GH_TOKEN=$(gh auth token -u rafa794)`.
- Cloudflare Pages: files ≤ 25 MiB (MI-GAN is split in two parts); never a catch-all `_redirects` rule; check
  `/app/assets/*.css` comes back as `text/css` after a deploy.
- New AI model? Use `fetchModel()` (progress + offline cache), pin the URL to a commit/version, add the credit in
  `scripts/licenses.mjs` (regenerate `public/licenses.json`), check the licence allows any use.
- New long job? Register it in the bottom-right busy card (`lib/busy.ts`, `syncTasks` / `beginTask`) with cancel.
- New photo tool that changes pixels? Bake with `replacePicture()` so it's undoable and the original stays.
- New adjustment / settings field? Make it **optional** so old projects look the same.
- GLSL in `lib/gl.ts`: declare helpers before use; keep effects to a handful of texture reads (no extra passes).
- The `window.__orion` helpers exist on localhost-with-port only (dev server / `vite preview`), never in the Android app.
- Releases are asset-name-stable (`Leo-android.apk`, `Leo-mac-arm64.dmg`…) because the website links to
  `releases/latest/download/<name>`.
- His memory files for Claude live in `~/.claude/projects/-Users-rafaelmendozamarquez-Personal-Projects-Leo/memory/`
  (MEMORY.md index: project goal, roadmap, release setup, rename to Leo, i18n/tests, test policy, ask-before-big-work).
