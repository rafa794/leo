# Android: problems the maintainer saw on his S22 (14 Dec 2026)

Work through them **one at a time, in this order** (his call, 15 Dec). Mark each one here when it is done.

| # | Problem | What he wants | State |
|---|---|---|---|
| 1 | Exporting with many layers is extremely slow | His project (transition, picture-in-picture, captions, stickers) on the native GPU engine | ✅ 215 s → 24 s on his project; merged into `main` 15 Dec |
| 2 | Filter previews re-render all the time, badly, while the preview plays | Previews must not follow the playhead: take one frame and stay still | ✅ code (15 Dec, `dc2e949`): one frame per clip (`useLookBase`), not followed while playing. **Checked on the S22**: Filtros 10 tiles in 1.4 s, Efectos 8 in 0.5 s; 4 s of playback (00:03 → 00:07): tiles unchanged |
| 3 | Filter previews sometimes never load, even when paused | They always load | ✅ code (15 Dec, `efe1e51` + `dc2e949`): the colour pass starts a new WebGL context when Android drops one (it drew into the dead one); empty tiles aren't cached and are retried — cause found by reading the code, not reproduced |
| 4 | Effect previews: same as 2 and 3 | Same | ✅ code, same fix (same hook) |
| 5 | Music: play and download are very slow | Much faster | ✅ download (15 Dec, `0b2a60a` + `94d5be3`): native into the cache, real %, reused across projects. First build failed (`ENOENT`: downloadFile doesn't create the folder) — fixed and **checked on the S22**: «Añadir» Josh Woodward 1.0 s, «Descargar» incompetech 7.8 s. Honest number: same 5.4 MB jamendo track old way (base64) 2.0–2.4 s vs native 1.9–2.4 s — the network is the cost, base64 decode was only 56 ms. «Escuchar» (S22): joshwoodward 0.37 s, incompetech 3.5 s, audionautix **failed** (403 to any Referer) → `1cbf431` no Referer to other sites, then 1.6 s. **Play / part of the download wait is the host**: measured from the Mac, incompetech (1 443 tracks) answers after 6.3 s at 422 KB/s, archive.org 1.8 s; jamendo / joshwoodward 0.3–0.4 s. Not fixable in the app without hosting the music ourselves |
| 6 | The «Descargando…» music notice stays on screen and can't be closed | Remove it | ✅ the download is a `busy.ts` task with its % (statuses ending in «…» never auto-hide in `Toast.tsx`). **Checked on the S22**: jobs pill «1 en marcha · 61 %», no notice left |
| 7 | «Quitar silencios» has its own loading | Same loading as every other tool (`lib/busy.ts`) | ✅ code (15 Dec, `c5663e8`): `onProgress` path removed, only the busy task. **Checked on the S22**: only the jobs pill, 6 pauses cut in 1.0 s |
| 8 | «Seguimiento de cámara» has its own loading | Same | ✅ code: its full-screen `.vt-loader` overlay removed (the busy task was already there); same for Reencuadre. **Checked on the S22**: only the editor-wide `busy-cover`. «Editar por transcripción» still has its own (no busy task) |

## Idea to plan next (his words, 15 Dec 2026)

**Make the Android app fully native, with the GPU as the first approach**, instead of porting feature by feature and
sending whatever is missing to the slow web exporter: "if we keep finding things that don't export well, we'll never be
really fast". Not decided in detail yet: before starting, agree the scope with him (multiple-choice questions). Facts
for that talk, from the 15 Dec export work:
- One unsupported thing anywhere in a project sends the **whole** project to the web exporter, silently.
- Two kinds of cost stay in the WebView even when the video is native: the sound mix (voice AI in WASM) and drawing
  texts / stickers (canvas + base64 over the bridge).
### Music: Openverse in the live search (15 Dec, S22)
The live search («Buscar … también en Internet Archive y Openverse») now asks both at once (CC0 / CC BY only, same
filter as `searchAudio`). Openverse tracks (`v:<uuid>`) bring a real cover and a ready-made waveform, so the wave
no longer needs the whole song downloaded. incompetech goes after the others on equal match and at the end of
Tendencias (its server needs ~5 s to start a song).
| S22 | Result |
|---|---|
| «chill», both sources | 3.0 s, 36 tracks (19 Openverse, 17 Internet Archive) |
| Openverse covers | 0–0.7 s each |
| Openverse track: plays + wave ready | 1.1 s (was ~2 s fast hosts, ~30 s incompetech) |
| «+» an Openverse track | 2.0 s, clip on the timeline |
Openverse with these licences is small (41 results for «chill», some duplicates): it adds to the catalog, it
doesn't replace it.
### Music › «Tu audio» (15 Dec, S22)
New section like CapCut's «Tu audio»: «Música o audio del móvil» (Android's file picker, `audio/*`) and «Sacar el
audio de un vídeo» (photo picker, `video/*`), both straight to the playhead on an audio track. The video's sound goes
in as the same `type: 'audio'` clip «Extraer audio» makes (`AddMediaOptions.audioOnly`, `store/editor.ts`
`placeMedia`); no image clip is added. The old «Importar tu música o audio» button in «Tuyos» moved here.
Checked on the S22 with files made in the WebView (3 s tone, webm): both pickers open, each file lands as an audio
clip in ~0.2 s. Not checked with a real file picked by hand.
**HEIC photos (found 15 Dec on the S22).** Photos from his camera are HEIC; the Android WebView can't decode
`image/heic` (`<img>` and `createImageBitmap` both fail), so every camera photo failed to import with «No se pudo leer
la imagen» (old bug, not from phase 2). Fix: `importFile` (`src/lib/media.ts`) hands HEIC/HEIF to
`GalleryPlugin.toJpeg` (`heicToJpeg` in `GalleryPicker.tsx`): ImageDecoder (EXIF turn applied) → JPEG 92 in
`cache/heic` (old ones cleared after 10 min), read back as a `.jpg` File. Gallery items go by uri, other files as bytes.
S22: one 12 MP HEIC 2.0 s; a new project with 2 HEIC photos 2.1 s; its native export 2.6 s total, no fallback
(engine log empty). Also checked D18 on the S22: 2 real 9 MP photos + 10.7 s phone video (20.7 s) exported natively in
11.7 s (engine 4.9 s), photo brightness 115.7 / 120.6 vs source 117.7 / 122.6 (not darker). Not checked: the uri
branch of `toJpeg` (the tests reached it as bytes), comparing frames with the web exporter on the phone.
