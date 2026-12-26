# AGENTS.md — guide for AI coding agents (GitHub Copilot, Claude, Codex…)

This file is the part EVERY agent must know (what Leo is, the promises, core concepts, UX rules, translations,
hygiene, traps). The rest is split by area in `docs/agents/` — **read only the file(s) the task is about**:

| Task about… | Read |
|---|---|
| **where things stand now** (last release, what's untested, what's pending) | `docs/agents/status.md` |
| timeline, keyframes, playback / scrubbing, transitions, video tools, import, start screen | `docs/agents/video-editor.md` |
| photo editor and its tools (Borrar, Quitar fondo, Pincel, Marco, Integrar, layout) | `docs/agents/photo-editor.md` |
| Retrato, face retouch, Maquillaje, Dibujar delineado / labios | `docs/agents/makeup.md` |
| filters, effects, Efectos IA, textures, AI models (download, testing) | `docs/agents/effects-ai.md` |
| texts, shapes, tracking, stickers, music, voice-over / TTS | `docs/agents/texts-stickers-music.md` |
| commands, scripts, where a file lives | `docs/agents/commands-and-map.md` |
| phone editor layout rules, coffee / donations | `docs/agents/phone-and-donations.md` |
| running the test suites, releases, roadmap | `docs/agents/testing-and-releases.md` |
| phone speed: measuring every feature, `npm run perf`, baseline numbers | `docs/agents/performance.md` |
| adding or fixing end-to-end tests | `docs/agents/e2e.md` |
| the code refactor (shared styles, buttons, dialogs, helpers; Dec 2026) | `docs/agents/refactor.md` |
| which components are shared / homologous, and his decisions to keep one specific | `docs/agents/shared-components.md` |
| native Android video engine (Media3: export, preview, background; decided 12 Dec 2026) | `docs/agents/native-engine.md` |
| making the whole Android app native: inventory, silent fallbacks, architecture, phases (15 Dec 2026) | `docs/agents/native-inventory.md` |

**Open work: the whole Android app goes native except the interface (his decision, 15 Dec 2026)**: read the
«Hand-over» at the top of `docs/agents/native-inventory.md` first (decisions, order, where it stands) and update it
after every step, so the next session can continue if this one expires.

**Open work on the phone video editor (Dec 2026)**: `docs/feedback/2026-12-video/README.md` lists 27 issues /
requests with screenshots, the maintainer's decisions and an up-to-date **Estado** (done ✅ / pending). Read it before
touching the phone editor, mark items done there **as you go** (not only at the end), and write what you learn in the
area file — another agent (Claude or GitHub Copilot) may pick up the work at any moment.

**Keeping this up to date** (his rule, Dec 2026): when a task ends, put what you learned in the area file it belongs to
and update that area's line in `docs/agents/status.md` (one line per area, state only, no history). This file stays a
short index: one table row per area file; add a row only for a new area file.

> **Talk to the maintainer in Spanish** (he writes in Spanish). Code, comments, commit messages and docs are in English,
> except the user-facing UI text, which is written in Spanish first (see *Translations*).

**How the maintainer likes to work**
- **Research first, then reuse or improve (his rule, 17 Dec 2026).** Before building any editor feature whose best / most optimised
  approach isn't obvious (playback, sync, decoding, scrubbing, effects, export…), look for how it is already done:
  official docs, official samples / demos, release notes of the libraries we use (Media3, WebCodecs, Capacitor…) and
  well-known open-source editors. If you can't research it yourself, **give him ready-to-paste research prompts** (in
  Spanish, precise, asking for official sources with links) so he can run them in Claude, and wait for the findings
  before coding. Reuse an existing solution only when it really works well; **if it has known flaws (e.g. Media3
  1.11 CompositionPlayer's stalls at cuts), keep looking for a better one or improve it** (patch the open-source
  library, a newer / beta version, another component) instead of settling. Lesson: the two-clock preview (page
  `<audio>` + native picture) took days of tuning; the official answer (one player, the audio is the clock) was in
  the Media3 docs.
- **Reuse first: change the parent, not one copy (his rule, 26 Dec 2026).** When he asks to change one thing (e.g.
  Retrato's panel), first find every homologous component (the other panels / tools / rows built the same way) and
  change the **shared parent** (component, CSS class, helper) so all of them get it. If it is not obvious, **ask before
  coding, listing every homologous component** that could reuse the same template («como Retrato hay estos N paneles:
  … ¿cambio la clase padre?»). If you find one that uses its **own specific class / code** instead of the shared one,
  say so, say whether the shared one would fit, and let him decide. **Write every decision** (shared / kept specific
  and why) in `docs/agents/shared-components.md`, which he relies on because he won't remember them all.
  The same for **behaviour**: when he asks for something on one control (e.g. an animation on Girar «90°»), **suggest it
  for its homologous controls** where it makes sense (Voltear) and say where it doesn't (Ángulo / Ampliar are sliders).
- Before a big feature, ask a few **multiple-choice questions** (scope, options, trade-offs), then build ALL of it.
- While developing: typecheck + now and then a unit test for the newest feature; the full suites only before a release.
- He tests on his phone and in the Mac app; **publish (push, tag, GitHub Release) only when he asks**.
- **One Android app only, always the newest build** (his rule, Dec 2026): he must never end up with "Leo" and "Leo Dev"
  side by side. Any APK he installs — from GitHub Releases or built locally — is "Leo" (`app.orion.editor`, signed with
  the release key in `~/.orion-signing`) and installs over the previous one with the latest code. Don't hand him a
  separate dev app.
- He often sends screenshots of other apps (CapCut, Hypic, InShot): copy the *behaviour* with free / open tools,
  never their assets, names or look one-to-one. Say clearly what can't be done for free (e.g. generative AI).
- Report honestly what was tested and what wasn't (e.g. "not tried on a real phone").
- **Pace and progress notes (his rule, 21 Dec 2026): he feels agents do too much per request.** Fewer loops: think
  first, measure once before and once after (not after every small edit), batch several changes into one build /
  phone run, don't re-run profilers when one run already says where the time goes. Phone tests stay (he wants them),
  but short. **While working, write a one-line note in the chat before each step** (what you are doing and why,
  e.g. "Compilando e instalando en el S22 (~3 min)"), so he never has to stop you to ask where you are.
- **Native first, test on the phone by blocks (his rule, 19 Dec 2026).** Move everything native (video AND photo),
  one block at a time, checked on the emulator (pictures, not speed; `-gpu host` = the Mac's GPU). At the end of each
  block, one short smoke test on his S22 (install, one export / one look, ~10 min) to catch GPU-only bugs; then the
  next block without waiting. The long checks (listening, long projects, rare cases) go together at the end, from the
  «Done but NOT measured on the S22» list in `status.md`. Block order and where it stands: the Hand-over in
  `docs/agents/native-inventory.md`. **Write every decision and finding in the docs as you go** (AGENTS.md for rules,
  the area file / hand-over for the rest).
- **«Native» means «as fluid as possible» (his rule, 19 Dec 2026).** The goal is fluidity, not native for its own sake: if
  the WebView is faster for something (photos, for example), it stays in the WebView; when he asks for native and you
  know the web path is faster, tell him with numbers and decide together. Measure the web ↔ native hand-over too: two
  parts can each be fast and the copy between them slow. **Fluidity comes before quality**: 1080p that feels instant
  beats 4K that lags (he notes it in makeup: painting, lashes / brows loading the processor).
- **The web version may be limited (his rule, 19 Dec 2026)**: don't ship slow features there. What is known to be very
  slow without a GPU is switched off on the web, with a short note that the computer or Android version does it better.
- He watches his Claude quota: suggest moving to a fresh conversation (or start one) with a short hand-over of
  where things stand **when a task is finished, or once the context passes ~150k tokens**, whichever comes first.
- Read as little as possible: only the code the change needs (grep + small line ranges, never whole files), and keep
  command output short (`| head`, `| tail`, `grep`, `>/dev/null`, counts instead of lists). Do exactly what he asks.
- **Sessions (Claude Code app)**: one session per task, titled `Área · tarea · n` in Spanish, where `n` is its place in
  the family tree (`1` = top-level, `1.2` = 2nd child of 1, `1.2.1` = its child; e.g. `Maquillaje · Dibujar labios · 1.1`) and filed in the sidebar group of its area (Foto, Maquillaje, Vídeo, Efectos e IA, Textos y música,
  Publicar y web, Promo, General). Start new sessions "fresh" with a short brief (never a fork of a long chat),
  rename yours if it has no such title, and offer to archive it when the task is done.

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

## 3. Core concepts (every change)

- CSS variables in `styles.css :root` must hold real values: `--x: var(--x)` is invalid and silently made every
  progress bar transparent in the default theme (0.1.3–0.1.5).
- The desktop top bar measures its right-hand buttons (`--topbar-right`) so the centred project bar never covers them
  (a fixed reserve once hid the Configuración gear).
- **Tracks are ordered top → bottom; the top track is drawn in front.** `tracks[0]` is the front-most layer;
  `render.ts` draws from the last track to the first. Text tracks are created at the top, overlay video tracks just
  above the main track, audio tracks at the bottom (`createTrack` in `store/editor.ts`). **Both timelines (desktop
  and phone) must show rows in this same order** — overlays, stickers and texts above the main track.
- **Main track** (`MAIN_TRACK`) is magnetic: clips stay together without gaps (`normalize()`). Other tracks can have a
  magnet toggle. Hidden tracks don't render, don't sound and don't lengthen the export.
- **Times**: clip `start`/`duration` are timeline seconds; `trimStart` is source seconds; `speed` maps one to the
  other. **Keyframe times are in SOURCE time** (`srcTime` / `timelineTime`), so they stay on the same moment of
  the footage when a clip is trimmed, split or sped up. Splitting prunes keys outside each part.
- **Undo**: call `checkpoint()` once at the start of a gesture, then update with `commit = false`.
- **Linked edit**: with several clips selected, inspector changes apply only the changed property to all of them.
- **Themes**: every UI colour is a CSS variable in `styles.css :root` (incl. `--on-accent`, `--hi` for the playhead /
  selection / grips, `--key`, `--line`, `--menu`, `--pattern`); `lib/themes.ts` sets them (pref `theme`, applied in
  `main.tsx`). 6 dark (Leo, Medianoche = Tokyo Night, Océano = Nord, Drácula, Noche rosa = Rosé Pine, Pastel oscuro =
  Catppuccin Mocha) and 4 light (Claro, Pastel = Catppuccin Latte, Rosa = Rosé Pine Dawn, Flores = own, with an SVG
  flower pattern). New CSS must use the variables, never hard-coded UI colours (overlays on the video are fine).
  Light themes need a dark `--hi`. Theme names are neutral (no "for girls / boys" labels).
- **Inspector props** (`Prop` in `MediaInspector.tsx`): `min`/`max` are in the value's own units (volume 0–2,
  mask −1…1); `scale` converts to what's shown (%). A past bug mixed these up and broke many sliders — there is an
  end-to-end test that every slider reaches its real maximum.
- `[hidden]` always wins (`display: none !important` in styles.css). Use the `hidden` attribute freely.

- **Any new MediaItem field must be added to `MediaRecord` / `toRecord` / `fromRecord` in `lib/project.ts`**, or it is
  lost on reload.
- **No «Aplicar» in tools**: leaving a tool (✕, back, another tool) keeps the work; ⌘Z / ⇧⌘Z inside a tool go step by
  step (`useBack` in `lib/backButton.ts`), one ⌘Z in the project undoes the whole tool. Details in `photo-editor.md`.
- **Long jobs** register in `lib/busy.ts` (card with progress + cancel); background decoding loops `await whenFree()`.
- After a change: `npx tsc --noEmit -p .` (must be clean). Translations only when he asks (see §5).

## 4. UX rules (the maintainer is precise about these)

General
- **Loaders (his rule, 26 Dec 2026), everywhere**: a loading cover stays until the loading is REALLY done (picture drawn at
  its real size, faces / tiles / data ready); never closed by a timer while things still load or jump (black → small →
  stretched). Then make the loading itself faster (goal ≤ 2 s). Only a long safety limit (15 s) for a stuck one.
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

## 5. Translations (only when the maintainer asks)

> **While developing, work in Spanish only** (his rule, Dec 2026): don't run the extractor or add en/fr/pt keys after
> each change. When he asks (usually before a release), run `node scripts/i18n-extract.mjs` and translate every
> missing key in one go. The rules below are for that pass.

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

## 6. Repository hygiene (important)

- Commits go out as the maintainer's personal GitHub identity (configured locally for this repo). Never change
  git/gh accounts globally.
- **Never add references to the maintainer's employer, work accounts or work email** anywhere (code, docs,
  commits, metadata). His own name, photo and donation links are fine; **his phone number is not**.
- Keep IDE folders (`.idea/`, `.vscode/`), simulator state (`.wrangler/`), build output (`dist/`, `release/`,
  `site-dist/`) and test output out of git (already in `.gitignore`).
- Before committing, scan the staged files for secrets and private data.
- Commits are signed only as the maintainer (rafa794): **no `Co-Authored-By:` or other AI attribution lines** in commit messages or PRs (his rule, 13 Dec 2026), even if your tool adds one by default.

---

## 7. Known traps

- **MediaPipe Tasks for Android phones home**: its `TasksStatsProtoLogger` always sends usage stats to Google through
  `com.google.android.datatransport`. Leo excludes those libraries and ships do-nothing classes with the same names
  (`android/app/src/main/java/com/google/android/datatransport/`). Keep the exclude in `app/build.gradle`; if another
  library ever needs the real datatransport, patch MediaPipe's logger factory instead (native-inventory.md, block 1).
- **Phone tests over adb**: a `localStorage` change made right before the app is force-stopped is lost (the WebView
  writes it later): set it, wait ~4 s, then restart. Don't use MediaMetadataRetriever to sample video frames (≈ 0.5 s
  a frame on the S22): decode forward with MediaCodec (`NativeVisionPlugin.sampleFrames`, `SmoothSlow`).
- **Native preview times** count from the start of a unit / overlay track, not of the clip, and the first frame seen can be
  mid-clip: timed passes use `GpuPass.origin` (native-inventory.md, block 2).
- **ncnn on the S22's GPU**: `MatMul` runs on the processor, `InnerProduct` is ~10× slower than a 1×1 `Convolution`, and
  half-precision sums drift; use the layers in `cpp/leoatt.h` (native-inventory.md, block 2). Always put a time limit on
  phone commands.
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
