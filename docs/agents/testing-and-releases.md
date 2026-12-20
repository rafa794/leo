# Testing, releases, roadmap

Only for test runs / publishing / planning (the maintainer asks for these explicitly).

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
  that's not a bug). There is ONE Android app, **Leo** (`app.orion.editor`): every build (debug or release, local or GitHub)
  is signed with the release key and installs over the previous one. No separate "Leo Dev", no live reload.
  Don't take screenshots of the maintainer's real phone; use the emulator for visual checks.
- **After finishing a batch of changes, install the new "Leo" on his phone AND on the emulator** (his rule, Dec 2026):
  build once, then `adb connect <ip>:<port>` + `adb -s <ip>:<port> install -r <apk>` and the same for `emulator-5554`.
  His phone (Galaxy S22) uses wireless debugging at `192.168.1.129`; the **port changes every time he re-enables it**
  (it was 39723, then 41067), so ask him for the current one if `adb connect` fails. Say what was installed where.
- Big camera files (> 300 MB) are not stored inside projects; after a reload they are relinked by folder (desktop) or
  by their gallery id (Android).
- To measure on the phone: a debug build's WebView is debuggable (`adb forward tcp:9335 localabstract:webview_devtools_remote_<pid>`,
  then CDP `Runtime.evaluate`). Only with the maintainer's OK; read numbers, never screenshots. Samsung's adaptive
  refresh drops to ~24 Hz when no finger touches the screen, so pace benchmarks yourself instead of using rAF.
- Speed of every feature on the phone (script, baseline, budgets): see `performance.md`.

---

## 9. Releases and publishing

- **Use `npm run release`** (`scripts/release.mjs`) instead of doing the steps by hand. It runs the chosen steps in
  order, stops at the first failure and prints warnings at the end. Examples: `-- --mac` (local Leo.app only),
  `-- --apk-dev` (install Leo with the latest code), `-- --apk --publish` (APK-only release), `-- --all`. Publish: asks the new version
  (Enter = next patch, `=` = keep) **before** building and bumps package.json, package-lock and build.gradle
  (versionCode +1); refuses if other files are uncommitted; shows the plan and needs the version typed; commits the
  bump, pushes, tags, creates the GitHub Release (notes from `release/notes-vX.Y.Z.md` if present, write them in
  English first, else GitHub generated notes) or, if the tag exists, re-uploads the assets with `--clobber`; uploads
  only the assets built in that run (apk / desktop; none built → all existing); then polls leoapp.dev until the new
  `/app/assets/*.css` is served as `text/css`. Claude cannot answer the prompts for him in a non-interactive shell:
  for publishing, he runs it in his terminal (or Claude pipes the answers only when he asked to publish).
- CI: `.github/workflows/ci.yml` (free, public repo) runs typecheck + Vitest on every push / PR. No builds, no keys.
- Translations: `npm run i18n:missing` → fill `i18n-todo/*.json` (by hand, or paste into a Claude chat) →
  `npm run i18n:apply`.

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


## 12. Roadmap / ideas (ask before starting big ones)

**Where things stand (10 Dec 2026, version 0.1.13)** — things to know or finish next:
- 0.1.13 is a full release (APK + every desktop installer + website): all download buttons work again.
- No native iPhone app (needs Apple's paid program): the website sends iPhones to the web app in Safari.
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

## Real phones online, free (his plan, 20 Dec 2026)

Why: he wants Leo tested on several Android phones, not only his S22 (the emulator's GPU says nothing about speed). **Order (his decision)**:
1. While developing: **Samsung Remote Test Lab** (developer.samsung.com/remotetestlab; daily credits, 1 = 15 min, sources say 10 or 20 a day; only
   Galaxy phones). Details below.
2. At the end of each block: one automatic run of 5–7 min on a **Pixel** (Mali / PowerVR GPU), a **Snapdragon** (Adreno) and a **cheap phone** with
   **Android Device Streaming** (real phones in Google's and Samsung / Xiaomi / OPPO… labs, adb included). **30 free minutes a month**
   = 4–6 phone runs = one or two blocks a month, so have the script ready and tried on the S22 first.
3. Before a release: **Firebase Test Lab**, a few automatic runs a day (5 on physical phones on its quota page), to see whether Leo crashes.
4. **When the free quota is used up: his S22** (ask him when it is free). Never turn on billing (Blaze) without asking.

Set up: Firebase project `leo-pruebas` (id `leo-pruebas-eb6bb`), free Spark plan, no card, no Analytics; Android Studio 2026.2.3 in /Applications (its
remote phones only show with a project open). Google's Android CLI (`android device remote models | create | connect | remove --project=…`)
does the same without windows: `remove` the reservation as soon as a run ends, unused minutes come back.
Android CLI: installed with Homebrew (`android`, use `--no-metrics`), signed in with his personal account, Device Streaming API on; `projects --all`
says «billing: no» for `leo-pruebas-eb6bb` and reservations work all the same. Good picks: `tokay/36` (Pixel 9), `e3q/36`
(Galaxy S24 Ultra, Snapdragon), `a06/35` (Galaxy A06, cheap). Their S22 (`r0q`) is the Snapdragon one, not his.
Samsung's lab has S22+ `SM-S906B` (same Exynos chip as his S22, often free): the closest to his phone.
**Samsung, how to (tried 20 Dec, works)**: no official API or command line: phones are reserved on the web (developer.samsung.com/remotetestlab/devices; his
Chrome is signed in, Claude in Chrome does it; ~20 credits a day). There is no pause: **reserve only when there is a finished change to test and
return it right after** (✕, tick «Return this device»: credits come back).
1. Start the bridge: `cd ~/Library/Application\ Support/Claude/side-session-notes/samsung-rdb && PATH="$PATH:$HOME/Library/Android/sdk/platform-tools" ./rdb > rdb.log 2>&1`
   in the background. It is Samsung's, unsigned, and the maintainer approved running it (20 Dec). It listens on every network interface: stop
   it (`pkill -x rdb`) as soon as the run ends.
2. Search `S901B` = his exact model and chip (RU4 Android 13, RU5 Android 14; his has 16), 30 min = 2 credits, Start: a «RTL Web Client» tab
   opens and must stay open. «Remote Debug Bridge» → Connect → `adb devices` shows `localhost:32820` (no box to accept that time).
3. It works like his phone: install of the 168 MB APK 1 min 36 s, `input`, `forward` and Leo's DevTools. Wake it first
   (`input keyevent KEYCODE_WAKEUP`); it may be lying sideways, and Leo shows its welcome screens. **Its WebView is Chrome 108**, far older than his:
   expect other speeds and missing features, compare before / after on the same phone and not against his numbers. Samsung cuts the link on shell
   commands it doesn't allow.
**Google, tried too**: `android device remote create tokay/36 --connect=false --project=leo-pruebas-eb6bb` reserves without a card; `remove <id>` gives it back.
Only free pictures (Pexels) there, never his photos or projects. The screen comes over the network: judge smoothness by the numbers read inside
Leo, never by the video; the final feel = his S22.
