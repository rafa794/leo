# Android: problems the maintainer saw on his S22 (14 Dec 2026)

Work through them **one at a time, in this order** (his call, 15 Dec). Mark each one here when it is done.

| # | Problem | What he wants | State |
|---|---|---|---|
| 1 | Exporting with many layers is extremely slow | His project (transition, picture-in-picture, captions, stickers) on the native GPU engine | ✅ 215 s → 24 s on his project; merged into `main` 15 Dec |
| 2 | Filter previews re-render all the time, badly, while the preview plays | Previews must not follow the playhead: take one frame and stay still | ✅ code (15 Dec, `dc2e949`): one frame per clip (`useLookBase`), not followed while playing — to try on the S22 |
| 3 | Filter previews sometimes never load, even when paused | They always load | ✅ code (15 Dec, `efe1e51` + `dc2e949`): the colour pass starts a new WebGL context when Android drops one (it drew into the dead one); empty tiles aren't cached and are retried — cause found by reading the code, not reproduced |
| 4 | Effect previews: same as 2 and 3 | Same | ✅ code, same fix (same hook) |
| 5 | Music: play and download are very slow | Much faster | ✅ download (15 Dec, `0b2a60a`): native into the cache (was base64 over the bridge), real %, reused across projects. **Play / part of the download wait is the host**: measured from the Mac, incompetech (1 443 tracks) answers after 6.3 s at 422 KB/s, archive.org 1.8 s; jamendo / joshwoodward 0.3–0.4 s. Not fixable in the app without hosting the music ourselves |
| 6 | The «Descargando…» music notice stays on screen and can't be closed | Remove it | ✅ code: the download is a `busy.ts` task with its % (statuses ending in «…» never auto-hide in `Toast.tsx`) |
| 7 | «Quitar silencios» has its own loading | Same loading as every other tool (`lib/busy.ts`) | ✅ code (15 Dec, `c5663e8`): `onProgress` path removed, only the busy task |
| 8 | «Seguimiento de cámara» has its own loading | Same | ✅ code: its full-screen `.vt-loader` overlay removed (the busy task was already there); same for Reencuadre. «Editar por transcripción» still has its own (no busy task) |

## Idea to plan next (his words, 15 Dec 2026)

**Make the Android app fully native, with the GPU as the first approach**, instead of porting feature by feature and
sending whatever is missing to the slow web exporter: "if we keep finding things that don't export well, we'll never be
really fast". Not decided in detail yet: before starting, agree the scope with him (multiple-choice questions). Facts
for that talk, from the 15 Dec export work:
- One unsupported thing anywhere in a project sends the **whole** project to the web exporter, silently.
- Two kinds of cost stay in the WebView even when the video is native: the sound mix (voice AI in WASM) and drawing
  texts / stickers (canvas + base64 over the bridge).
