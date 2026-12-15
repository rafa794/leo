# Android: problems the maintainer saw on his S22 (14 Dec 2026)

Work through them **one at a time, in this order** (his call, 15 Dec). Mark each one here when it is done.

| # | Problem | What he wants | State |
|---|---|---|---|
| 1 | Exporting with many layers is extremely slow | His project (transition, picture-in-picture, captions, stickers) on the native GPU engine | ✅ 215 s → 32 s on his project, branch `claude/native-export-complete` (to merge) |
| 2 | Filter previews re-render all the time, badly, while the preview plays | Previews must not follow the playhead: take one frame and stay still | pending |
| 3 | Filter previews sometimes never load, even when paused | They always load | pending |
| 4 | Effect previews: same as 2 and 3 | Same | pending |
| 5 | Music: play and download are very slow | Much faster | pending |
| 6 | The «Descargando…» music notice stays on screen and can't be closed | Remove it | pending |
| 7 | «Quitar silencios» has its own loading | Same loading as every other tool (`lib/busy.ts`) | pending |
| 8 | «Seguimiento de cámara» has its own loading | Same | pending |

## Idea to plan next (his words, 15 Dec 2026)

**Make the Android app fully native, with the GPU as the first approach**, instead of porting feature by feature and
sending whatever is missing to the slow web exporter: "if we keep finding things that don't export well, we'll never be
really fast". Not decided in detail yet: before starting, agree the scope with him (multiple-choice questions). Facts
for that talk, from the 15 Dec export work:
- One unsupported thing anywhere in a project sends the **whole** project to the web exporter, silently.
- Two kinds of cost stay in the WebView even when the video is native: the sound mix (voice AI in WASM) and drawing
  texts / stickers (canvas + base64 over the bridge).
