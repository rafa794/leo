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
