# Native video engine on Android (decided 12 Dec 2026)

**His decision**: Android export (and later the preview) must match CapCut's speed and fluidity. If the WebView can't,
the video engine goes native. The UI stays in the WebView (menus, timeline, panels, photo editor, AI, makeup): only
what the WebView can't do fast moves to native. Computers and the web keep the current web engine.

## Why (measured on his Galaxy S22, same 34 s project, 1080p · 30 fps · 12 Mbps)

| | Time |
|---|---|
| CapCut (offline build, `com.lemon.lvoverseas`) | ~10 s |
| Leo, web exporter (bounded decoder, before the 12 Dec speed tweaks) | 1 min 14 s (~12 s mixing audio before the first frame, then ~17 fps) |
| Leo with the 12 Dec tweaks (audio in parallel, decoded VideoFrame drawn straight, event-driven decode wait) | 2 min 08 s — WORSE, cause not measured |

The cost is in the middle: every frame is composed on a 2D canvas and read back to CPU memory for the encoder.
CapCut keeps decoder → GPU (OpenGL) → encoder on the GPU with no copies.

## Step 0 result (12 Dec, S22) → GO NATIVE

Per-frame timing of the web exporter (two runs, numbers vary with heat / charging): decode 17 ms · compose 85 ms ·
encode 10 ms, and decode 10 · compose 73 · encode 43. CapCut does the whole frame in ~10 ms (1028 frames in ~10 s).
Even with composing free, decode + encode alone are 20–50 ms per frame in the WebView → 20–50 s for the test project,
far from the 90 % he accepts. A WebGL composing prototype (single plain clip) was written and dropped (it did not
trigger on his project and could not change the decode + encode cost). Removed: the TEMP profiling and the
"draw the VideoFrame straight into the 2D renderer" tweak (it was slower). Kept: audio mixed in parallel, event-driven
decoder wait. **Next: step 1, native export with Media3.**

## Step 1 first result (13 Dec, S22) — native export works, ~2× CapCut

`NativeExportPlugin.java` (Media3 1.8.0 Transformer) + `src/lib/nativeExport.ts`, called at the top of `exportVideo`.
Supported: main-track video pieces (also inside compound clips, via `flattenLeaves`), trim, constant speed, mute,
transform (x / y / scale / rotation) fixed or keyframed (sampled once per output frame in JS, interpolated in
`MatrixTransformation`), black colour background. Anything else → the web exporter (`[native export] not eligible: …`
in logcat says why). Output goes to the cache dir, read back with `convertFileSrc` + fetch, then the usual `saveFile`.
Portrait output is encoded landscape + a −90° rotation tag (normal for Media3; players show it upright).

| Football project (9 pieces, speed 1.19, keyframed zoom ×4–6 + 12–17° turn), 1080p30 12 Mbps | Time |
|---|---|
| Leo web exporter | 1 min 14 s (34 s video) |
| **Leo native** | **20.0 s / 21.2 s** (34 s video; frames checked = same framing as the Leo preview) |
| CapCut, same footage, its own 38 s project | ~9–10 s |

≈ 0.6 s of work per video second vs CapCut's ≈ 0.25: still ~2.4× slower, far from the 90 % target. Not yet measured
where the time goes. Suspects: one decoder / GL setup per piece (9 pieces), the source resolution / fps (decoding
4K or 60 fps?), the audio speed processor, the bitrate. Next: log per-piece times, try a single-piece project,
check the source format (`MediaMetadataRetriever`), and Media3's `experimentalSetMaxFramesInEncoder` / decoder reuse.

## Speed work (13 Dec night, S22) — 20.5 s → 11.2 s, CapCut ≈ 10.7 s

Measured with `[LeoNative]` / `LeoNative` logcat lines (JS tap → native start → first progress → each piece's first
frame → parts done → saved) and `adb shell dumpsys media.metrics` (per-codec frames / lifetime, also CapCut's).

- **Source**: 2468×2160, 30 fps, **118 Mbps** H.264, key frames ~1 s apart. Each piece must decode from the key frame
  before its start: Leo and CapCut both decode **~1445 frames** for this project (1222 used). So the work is the same.
- **CapCut** (`com.lemon.lvoverseas`): 2 decoders alternating (next piece prepared while one decodes), **HEVC**
  encoder at 9.6 Mbps, operating-rate 120, encoder open 10.1 s; tap → file ≈ 10.7 s.
- **What helped** (all in `NativeExportPlugin.java` / `NativeAssembler.java`):
  1. **Light export page** (`mobile.css` `.mx-*`): no CSS transitions, no `drop-shadow` / `backdrop-filter`, no
     endless pulse. They redrew the WebView at 120 Hz and took ~2 cores + GPU from Media3: −3 to −4 s.
  2. **Parallel parts**: pieces split into 2 runs of neighbours (balanced by decoded seconds from the key frame before
     each piece, via `MediaExtractor.seekTo(PREVIOUS_SYNC)`), one Transformer each: −4 s. 3 parts was not better
     (static split gets unbalanced; HW is near its limit).
  3. **`NativeAssembler`**: every part writes into ONE final MP4 straight in Documentos/Leo: the first unfinished
     part writes live, later parts spill encoded samples to a cache file and are copied in as soon as the parts
     before them finish. Replaced a post-export join (1.1–1.8 s) by ~0.5 s and the old JS blob read-back + base64
     `saveFile` (native returns `{uri, where, size}` and `exportQueue` skips `saveFile`).
  4. Decoder `setShouldConfigureOperatingRate(true)` (Media3 leaves it off): ~−1 s, noisy.
- **Didn't help**: HEVC output, encoder priority/operating rate, `experimentalSetMaxFramesInEncoder`, portrait
  encoding, giving Media3's GL thread a Looper (`LooperExecutor`, kept, harmless), `FrameDropEffect` (default one
  copies every frame and dropped only 9; simple one needs an integer ratio) → output keeps 35.7 fps timestamps at
  speed 1.19 (1222 frames instead of 1028).
- **Pre-1 % wait**: now ~0.5–0.8 s (Transformer + codec start). JS side (fps probe, segments, bridge) < 0.1 s.
- **Knobs for tests**: `adb shell setprop debug.leo.tune "par=2,rate=1,asm=1,hevc=0,drop=0,loop=1,prio=0,portrait=0,frames=0"`
  (read per export; defaults are the values shown).
- **Variance**: same config 11.2–15.7 s depending on memory pressure (`kswapd` at 100 %, 7 GB used) and the first run
  after installing. Compare Leo and CapCut back to back.
- Leaving the app froze the export → fixed 15 Dec by `ExportService.java` (phase 3, see `native-inventory.md`).

### To try on the S22 (13 Dec speed work — the timings above were measured there, these were not)
- [ ] **Cancel** a native export halfway (✕ then «Cancelar»): the task shows «Cancelada» at once, no half file left in
      Documentos/Leo, and the next export starts (before 13 Dec the native call never answered a cancel; never tested).
- [ ] **Leave Leo** during a native export (Home): it finishes in the background with the «Tu vídeo está listo»
      notification (emulator only so far; Samsung battery limits may stop it).
- [ ] The **2-part export + live assembler** with a project of 1 piece, of 20+ pieces and a long one (> 5 min): plays
      without a jump at the join, sound continuous (only the 9-piece football project was checked).
- [ ] Documentos/Leo not writable (rare phones): the video lands in the app and «Compartir» works (never seen).

## Features in the native engine (13 Dec, Mac emulator `Medium_Phone_API_35`)

How each one works (`src/lib/nativeExport.ts` → `NativeExportPlugin.java`; eligibility in `nativeSegmentsWhy` /
`unsupported`, a reason is logged as `[native export] not eligible: …`):
- **Audio — all of it at once**: when the sound isn't a plain pass-through (music / audio tracks, volume, fades, volume
  keys, voice effects, pitch), JS mixes the whole timeline with `mixTimelineAudio` into `cache/leo-mix.wav` (48 kHz
  stereo 16-bit, 30 s windows) **while the video exports**; the video parts have no audio; `NativeAudio` waits for
  `audioReady()`, encodes AAC with MediaCodec and `NativeAssembler` writes it as the final file's audio track (the
  AAC format is fixed, csd `0x11 0x90`, so the track is added before the video starts). So the assembler is used even
  with one part when there is a mix. **Don't** add the WAV as a 2nd `EditedMediaItemSequence`: tried, the video got
  ~6× slower on the emulator (43 s instead of 7 s for 90 frames) and once hit the 25 s muxer watchdog.
- **Texts / stickers** (text clips and non-animated images on other tracks, blend modes too (see below); animated texts and AI
  captions too). Leo's own `renderFrame` draws only those tracks (`writeOverlays`), native composites them with one
  `OverlayEffect` per piece. Redone 14 Dec after AI captions stuck exports at 0 % (S22, 76.8 s, 70 captions):
  - **Cropped pictures with a place**: each picture is cropped to what it covers (box found on a ¼-size render of
    the same frame, which is also how unchanged frames are skipped); entries `{file, off, len, t0, t1, x, y}`; native
    puts the top-left at (x, y) with `StaticOverlaySettings` (overlay keeps its pixel size).
  - **One file, sent while exporting**: every PNG is appended to `cache/leo-ov/all.bin` (one bridge call per ~1 MB;
    one call per picture cost ~0.16 s each = 109 s for 664 on the emulator) and handed over with
    `overlaysMore({items, until})` while the export runs (`ovSpans` in the export call says where overlays will be,
    for `touches()`). `Ov.at` on the GL thread waits if a frame is past `until` (gives up after 30 s; Transformer's
    muxer watchdog raised to 90 s for this). On failure JS sends `done` and cancels → web exporter.
  - **The GPU animates whole texts**: a text whose animation only fades / moves / scales / turns it as a whole
    (captions' «pop», «fade», «slide», Animaciones without blur / wipe / per-letter) is drawn once at rest; `k` gives
    per output frame `[alpha, sx, sy, deg clockwise, dx, dy]` around the pivot (text centre, kept inside the picture:
    `setOverlayFrameAnchor` throws outside −1…1). 553 → 70 pictures.
  - **Word-by-word captions that jump** (karaoke pop / one / bounce): per active word, layer 0 = the caption without
    that word (`karaokeSplit.part = 'base'` in textDraw), layer 1 = the word at rest (`'word'`), the GPU makes it jump
    (`karaokeMotion`, composed with the caption's own animation). Two overlay layers (`ovLayers`). Other karaoke modes
    (colour, fill, box, reveal) and anything else animated: per-frame path (only changed frames saved).
  - PNGs encoded by up to 4 workers (`OffscreenCanvas.convertToBlob`); CPU canvases (`willReadFrequently`, pref
    `orion.ovCpu=0` for GPU ones: reading GPU canvases back was slow on the emulator).
  - S22, his 76.8 s 464×832 project → 1080p: no texts 8.2–8.4 s; 70 «pop» captions 8.9–9.1 s (pictures ready at
    1.2–2 s); same captions word-by-word «pop» 11.1 s (was 14.2–15.5 with per-frame pictures; 480 pictures ready at
    5.3 s). Checked frames: position, pop-in, yellow jumping word. Not measured: colour / fill / box karaoke, stickers
    with Animaciones. Emulator timings are useless for this (software encoder shares the CPU; 63–200 s for the same job).
- **Colour / filters / LUT** (per-pixel only: no vignette, sharpen, blur, clarity, dehaze, grain, effects, chroma,
  mask; no colour keyframes): Leo's WebGL `colorPass.run` on a 33×1089 identity image → a 33³ cube (red fastest) →
  `SingleColorLut.createFromCube` (`[r][g][b]`). Checked: bars within ±4/255 of the preview (Cine LUT, saturation +
  contrast). ~40–90 ms in JS for 2 cubes.
- **Crop / flip / opacity**: `Crop` (NDC) and a flip matrix before `Presentation`; opacity: see Background below.
- **Background + opacity** (14 Dec, `NativeBackground.java`): the canvas-sized Presentation / transform pass leaves
  alpha 0 outside the picture (`BaseGlShaderProgram` clears to 0,0,0,0), so one last pass before the texts paints
  `mix(bg, picture, alpha × opacity)`: any colour, gradient (top → bottom) and real opacity (replaces the RGB scaling,
  which was only right over black). «Desenfocado»: a pass-through first effect (after speed / frame drop; hands the same
  texture on, no copy) draws the raw frame "cover" ×1.08 into a ⅛-size texture (4×4 taps), Gaussian σ = max(W, H) ×
  (0.01 + 0.05 × amount) / 8 in two passes, × 0.85 — the same as `drawBlurredBackground`; copies are keyed by frame
  time for the composite pass. Leaves inside a compound get the plain colour (as in render.ts). Only black + opacity 1
  skips the pass. JS: `cssRgb` (canvas-normalised colours, non-opaque → web exporter), `extras.bg`, `seg.bgBlur`;
  'transparent' still goes to the web exporter. **Not tested on a device yet** (Mac too loaded by parallel emulators).
- **Blend modes** (`c.blend`, all 13 of `BlendMode`; 14 Dec):
  - *Stickers / images on other tracks*: in a stretch where one is blended, `blendGroups` splits the overlays
    back → front into groups (each blended sticker alone, the plain ones between them together); each group is its own
    picture on layer `ovLayers + g` with `blend` = index in `BLENDS` (= `BlendOverlay.MODES`). Native adds `ovBlend`
    (`blendLayers`: most groups at once) `BlendOverlay` passes after the `OverlayEffect`: a custom `GlEffect` that
    samples the frame + the picture (premultiplied → unpremultiplied) and does `(1−αs)·Cb + αs·B(Cb, Cs)` with the
    W3C formulas the canvas uses (overlay, soft-light, luminosity's SetLum / ClipColor included). Mode 0 = normal, so
    texts above a blended sticker are a later layer. Blended pictures can't use the GPU text animation (`k`): per frame.
  - *Main-track clips* (not compounds or leaves inside them): Leo draws them over the black background, so the blend
    is a per-pixel function of the colour, `blendOnBlack`, baked into the clip's 33³ cube after the colour pass.
  - Checked on the emulator (`Leo_Bl`): 4 stickers per run (one at 70 % opacity) over a mid-tone gradient video, all 13
    modes, frame 45 native vs web exporter: mean |diff| 1.4–3.2 / 255 inside the stickers (background 0.3), p99 5–13
    (overlay highest: it doubles slopes; sharp band edges + 4:2:0). Test video of saturated bars hides overlay /
    soft-light (B(0 or 1, s) = b) — use mid tones. Times (720p 3 s, emulator): native 12–16 s warm (first run ~30 s),
    web 51–65 s. Not timed on the S22. **Main-track blend not run yet** (own AVD never booted with 7 emulators up):
    check still to do (test script: `window.__orionExport.exportVideo` with `orion.nativeExport` 1 vs 0, compare a frame).
- **Crop / flip / opacity**: `Crop` (NDC) and a flip matrix before `Presentation`; opacity = RGB scaled (the encoder
  has no alpha, background is black; `AlphaScale` did nothing). Opacity reads ~5 % darker than the preview (149 vs 161).
- **Transitions** (14 Dec; all 16 basic + the ~335 «gl:» ones; still web: a transition next to a compound clip,
  or a «gl:» one if its catalog failed to load — logged as `not eligible: transition …`). Each transition window
  [cut − h, cut + h] is **its own part** (A and B are cut short by h each): a Composition of 3 sequences — a 16 px
  black PNG at the output fps (the "clock": Media3's `DefaultVideoCompositor` makes one output frame per frame of
  input 0 and the others give their nearest frame, so an input that ran out holds its last frame), the outgoing
  clip's tail and the incoming clip's head, each with its usual effects. `NativeTransition.sideBySide` composites
  them into a 2W × H frame (A left, B right; Presentation leaves alpha 0 in the black bars and it survives),
  then the composition effect `NativeTransition.Mix` runs the transition's GLSL (GL Transitions API:
  `getFromColor` / `getToColor`, `progress` = eased, plus `leoP` linear, `leoSide` with alpha, `leoRes`) and outputs
  W × H; texts / stickers go on after it. The shaders come from JS (`src/lib/nativeTransitions.ts`: the 16 canvas
  ones of `transitions.ts` rewritten as GLSL — keep them in step — and the catalog GLSL as is). Before its first
  frame the incoming clip shows that frame (like the preview): a 20 ms piece slowed down to last the wait (`hold`).
  Parts now start at most `par` at a time (tune `run`), biggest first; `run=3` made the emulator's encoder fail.
  Projects with transitions always use Leo's audio mix.
  - Checked: all 351 shaders compile + link in WebGL1 with the native template; the 16 basic ones vs the canvas code
    in a browser: mean diff ≤ 0.8/255 with full-frame clips and with letterboxed clips (alpha 0 in the bars).
    Emulator export vs the canvas formulas applied to the source frames (slide-left, fade): 27–39 dB PSNR (the
    encoder alone gives ~33 dB), no frame offset (±1 frame in source or progress is worse). Vertical direction and
    letterboxing checked on a 720×1280 export. Web exporter can't run on the emulator ("Encoding error").
  - Times (emulator, 10.5 s 720p project, 2 transitions of 1 s, host load ~80, noisy): 19.5–24.4 s vs 11.8–14.3 s
    without transitions. A 30-frame transition part takes ~9 s there (~4 fps vs ~17 fps for plain parts:
    double-width composite + shader on the emulator's software GL, 2 decoders). **Not measured on a phone yet.**
  - **Sources with B-frames lose the last 2–3 frames before a cut in mid-GOP** (Media3 drops the P frame past the
    clip end, so the B frames before it can't be decoded): seen as a tiny freeze before each transition on x264
    test files; pre-existing for any clip trimmed mid-GOP. Phone camera files usually have no B-frames.
- **Tests**: `localStorage orion.debug=1` exposes `window.__orion` in the APK (Chrome DevTools protocol through
  `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`); `orion.nativeOnly=1` makes a native failure an
  error instead of falling back to the web exporter (the web one hangs on 4K in the emulator).

Numbers (emulator = software codecs, only comparable with itself; big run-to-run noise, e.g. same job 9 s / 56 s):
- 4K 30 fps 40 Mbps source, 3 pieces (zoom keys, ×1.2, cut), 22.7 s → 1080p30 12 Mbps: plain **132 s**; with music,
  volume + fade, text, sticker, 2 colour cubes, crop + flip + opacity **150 s** (+14 %). The JS mix ran concurrently
  and took 108 s there (WebView starved by Media3) — didn't delay the end, but watch it on the phone.
- Short 8.5 s version: 8.7–9.4 s with every feature above; first % at ~1.2–1.7 s after the tap.
- (13 Dec list of what was still web is out of date: transitions, overlay videos, background, effects, masks, chroma and
  main-track animations went native on 14–15 Dec. What is still web: «All the native branches together» below.)
- **Not tried on a real phone yet** and no CapCut number for the 4K project (the emulator was wiped to fix its storage;
  CapCut was reinstalled from its pulled APKs but asks to accept its terms again).

### S22 test, same project in Leo and CapCut (13 Dec, 09:00)
4K 30 fps 40 Mbps test video, 3 pieces (zoom keys, ×1.2 + volume 50 % + colour, crop + flip + opacity 60 %), text,
image sticker, music track → 1080p30. Timed tap → file saved.
- **Leo 10.2 s** (H.264 12 Mbps, 720 frames, 33.5 MB). JS extras ready at 0.4 s, first % at 1.4 s. Part 0 (pieces
  A+B, 480 frames) 9.7 s, part 1 (C, 240 frames) 6.0 s → **parts unbalanced**; the WAV mix ended at 3.6 s and the AAC
  encode took 6.1 s more (ends ≈ 9.7 s too) → **audio is also on the critical path**.
- **CapCut ≈ 5.5 s** (HEVC 9.6 Mbps (6.4 real), 677 frames, 18.5 MB; encoder lived 5.2 s; two H.264 decoders 5.1 s /
  3.7 s). Differences in its project: music was one of his songs (CapCut couldn't see the test tone), filters are Pro
  so Ajustar (contrast + saturation) was used, no fade-in, zoom to 196 %, text 3 s instead of 10 s.
- Next: balance parts by real decoded frames (A+B vs C here), encode AAC from the WAV in chunks while it's mixed (or
  mix natively), try HEVC at CapCut's bitrate when the output allows it.

### Speed round 2 (13 Dec, 09:30, S22, same 4K project) — 10.2 s → 7.2–8.3 s, CapCut ≈ 5.5 s
- **Balanced parts** (`plan()` in `NativeExportPlugin.java`, replaces the old static `split()`): work = decoder start
  + source seconds decoded from the key frame before each piece; a piece that straddles a part boundary is **cut at
  a key frame of its source** (`SEEK_TO_CLOSEST_SYNC`, rounded up to the ms or the 2nd half decodes a whole extra GOP),
  so no extra frames are decoded. Cut pieces carry `off` (output seconds from the original piece start) for keyframed
  transforms; overlays use `outAt`. Here: 3 pieces → 4, parts 360 / 360 frames (was 480 / 240). One long clip is now
  split too (before, `par` was capped by the number of pieces). Output checked: 720 frames, regular timestamps, no
  jump at the cut.
- **AAC encode 6.1 s → 0.6–1.0 s** (`NativeAudio`): the loop queued one input then waited 5 ms for one output (each
  16 KB input makes 4 AAC frames). Now it fills every free input and drains every ready output. With the WAV mixed by
  ~2.7–4.4 s, audio is off the critical path; chunked encoding / native mixing not needed for now.
- **LUT on the small picture**: a LUT is its own GPU pass; before, crop / flip rendered a full 4K frame just for it.
  Now a `Presentation` to the picture's fitted size (no bars, so borders stay black) goes before the LUT
  (`displaySize()` reads width / height / rotation). Not timed alone (noise), not compared pixel by pixel to the old path.
- **Overlays only on pieces that show one** (`touches()`): `OverlayEffect` is a full extra pass per frame; skipping
  it on the whole project (`ov=0`) gave 6.5 s vs ~7.6 s.
- **Didn't help**: HEVC at 9.6 Mbps (`hevc=1,br=9.6`: 8.3 s vs 7.6 s H.264, the Exynos HEVC encoder is slower);
  3 parts even when balanced (`par=3`: 8.2–8.6 s; HW at its limit).
- Runs (tap → file): 8.0, 7.55, 8.35, 7.2, 7.35 s; variance ~1 s. Timeline of a 7.3 s run: JS extras (cubes ~0.2 s,
  overlay PNGs ~0.2 s) → native call at ~0.4 s, pieces ready +0.2 s, first frames ~+0.8 s, frames flow ~5.8 s for
  720 frames (~125 fps over 2 parts), save + JS result ~0.45 s.
- **Still between Leo and CapCut (~1.7 s)**: the overlay pass (texts + sticker cover most pieces), 720 vs 677 frames
  (×1.2 piece keeps 36 fps; FrameDropEffect didn't help before), ~1.2 s before frames flow (JS cube + PNG work is
  serial before the native call; Transformer / codec start). Next ideas: start the native export before the overlay
  PNGs are written (latch like `audioReady`), merge texts + LUT into one custom `GlEffect` pass, drop frames of
  sped-up pieces inside our own pass.
- Test knobs added: `br` (Mbps), `ov=0`, `lut=0`, `lutsmall=0`.
- **Smooth % on the export page** (`useSmoothProgress` in `MobileExport.tsx`): native reports come every 250 ms in
  ~0.5 % steps, so the page runs on at the measured rate (≤ 2 % past the last report, never backwards), updating at
  ~30 Hz with a timer — not rAF / CSS transitions, which redraw at 120 Hz and slowed Media3 (see round 1).

## His decisions (13 Dec)

- **Everything goes native**, not only what his projects use today: every feature that changes the picture or the
  sound (audio / music, texts / stickers as overlays, filters / colour / LUT, transitions, overlay tracks, blurred
  background, then AI effects pre-computed). The web exporter stays only for computers / web and as a safety net.
- **The wait before 1 %**: in the native export there is a visible pause (loading) before the % starts moving. Measure
  it (JS call → first progress → done) and cut it; it counts in the total.

## Plan

**His decision (13 Dec, after the export speed work): everything that feels slow or not fluid on Android goes native
on the GPU / NPU; only the UI (buttons, panels, inspector) stays web.** Desktop stays web for now (Electron has WebGPU
and hardware WebCodecs). Order:
1. **Phase 1 (two parallel sessions)**: (a) native AI for the photo / video tools — «Quitar fondo», «Borrar» (inpaint),
   «Ampliar» (upscale), «Expandir» — today ONNX Runtime Web / MediaPipe web fall back to WASM on the CPU in the WebView
   (no WebGPU there). Engine: **ONNX Runtime Android** (same `.onnx` models; try NNAPI / XNNPACK, pick the fastest that
   is correct on the S22's Exynos 2200) and **MediaPipe Tasks Android with the GPU delegate** for background removal;
   LiteRT GPU allowed for one model only if measured much faster. (b) ~~native timeline thumbnails and waveforms~~ — **dropped 13 Dec after measuring on the S22** (3-min 1080p
   H.264 + AAC test file): 12 thumbnails web 0.9 s vs native (MediaMetadataRetriever, closest sync frame) 1.2 s;
   waveform web 1.5 s vs native (MediaExtractor + MediaCodec AAC) 19.6 s — `queueInputBuffer` + `advance` on an
   interleaved file cost ~1.3 ms per audio packet (8440 packets), worse on the emulator (~125 s). The WebView's WebCodecs
   already uses the hardware decoder, and projects already save filmstrips / waveforms, so a disk cache only helps
   re-importing the same file. Don't retry without a new idea (e.g. reading audio without walking every packet).
2. **Phase 2**: finish the native export (transitions, overlay video tracks, non-black / blurred background, effects).
3. **Phase 3**: native preview (step 2 below).
4. **Phase 4**: video AI natively (Whisper subtitles, smooth slow motion, stabilizer, voice isolation).
   **His decision (13 Dec): AI subtitles are important and slow today** (transformers.js Whisper in WASM). Engine:
   **whisper.cpp** (MIT, native ARM / NEON) if measured much faster than Whisper ONNX on the phase-1a `NativeAi`
   engine; measure both on the same clip, same model size, same text. Can be done ahead of phases 2–3.
Each phase: measure on the S22 before / after, same look as the web version, install over «Leo».

**Step 0 (his call, 12 Dec): try the web first, decide with numbers.** He accepts ~90 % of CapCut's speed
(≈11–12 s for the 34 s test project). (a) Read the TEMP per-frame timings (`[dec … draw … enc … ms]`) on the S22.
(b) Prototype composing on WebGL (decoded VideoFrame → texture, compose on the GPU, `VideoFrame` from the WebGL canvas
→ encoder) for the football project and time it vs CapCut. Close to 90 % → stay on the web engine. Far from it →
go native with Media3 as below (days for the export engine, not months: only the engine, not the whole app).


Use **AndroidX Media3** (Apache 2.0, free): `Transformer` for export, `CompositionPlayer` / ExoPlayer for preview.
Hardware decode/encode, GL composition, multi-sequence compositions, speed, crop/scale/rotate, audio mixing,
`GlEffect` shaders (our WebGL filters/LUTs can be ported), `TextureOverlay` / `BitmapOverlay`.

1. **Native export** — Capacitor plugin (`android/app/src/main/java/...`, Kotlin or Java) that receives the project as
   JSON (clips, trims, speed, transforms, colour adjustments/LUT, audio, volume) and exports with Transformer, reporting
   progress to the web UI (the full-screen export page in `src/mobile/MobileExport.tsx` stays). Texts / stickers /
   things only the web renderer draws: rendered by Leo as transparent images and passed as overlays (animated ones:
   decide later — image sequences or porting the animation). Unsupported features fall back to the web exporter.
   First prototype: his football project, measure vs CapCut's ~10 s.
2. **Native preview** — Media3 player on a native surface UNDER the transparent WebView, driven by the timeline
   (play / seek / scrub), same effects as export. Goal: >30 distinct fps while dragging, same quality dragging and
   stopped (1080p cap on phones, «Calidad de la vista previa» Baja/Media/Alta, default Media).
3. **Background**: a foreground service with a «Exportando N %» notification so an export (native or web) survives
   leaving the app or the screen turning off. Leaving the app must not reload the project.

## State of the web exporter (kept for computers, web and as the fallback)

- `createPuller` in `src/lib/exporter.ts`: own bounded `VideoDecoder` loop (fixed the crash: mediabunny streaming
  sinks let the hardware decoder run ahead until lmkd killed the WebView).
- Phone test setup: wireless adb (IP:port from Ajustes › Depuración inalámbrica, changes every time); check
  `dumpsys activity activities | grep topResumedActivity` before any tap; he uses the phone meanwhile.
- During tests: `settings put global stay_on_while_plugged_in 7` (restore 0) and portrait lock
  (`accelerometer_rotation 0`, restore 1). Restored on 12 Dec.

## Phase 1a: native AI tools (13 Dec 2026)

- `NativeAiPlugin.java` (ONNX Runtime Android 1.32, `com.microsoft.onnxruntime:onnxruntime-android`): generic
  `has / put / open / run / close`. Models are copied once from the web cache to `filesDir/ort/<size-hash>.onnx`
  (base64 chunks of 4 MB over the bridge); tensors travel as raw bytes in base64.
- Hook: `createSession()` in `src/ai/ortSession.ts`. In the Android app a worker posts `{ __nai: MessagePort }`;
  `installNativeAi()` (`src/lib/nativeAi.ts`, called in `main.tsx`) patches `window.Worker` to catch it before the
  caller's `onmessage` and serves the port with the plugin. So every ONNX tool goes native with no per-tool code.
  Fallbacks: no answer in 8 s / open error → WASM session; a native run error → WASM for good.
- Engine per tool: `EP` / `DEFAULT_EP` in `nativeAi.ts` (now `cpu`); test override `localStorage['orion.aiEp']`
  (`web` = old WASM path, `cpu`, `xnnpack`, `nnapi`, `nnapi16`).
- MediaPipe (MagicTouch tap, face detection, video background removal) stays web: it already uses the WebGL GPU
  delegate; video per-frame removal belongs in the native preview (phase 3), not over the bridge.
- Measuring: `await window.__orionAiBench(['modnet','migan','lama','upscale','isnet'])` (`src/lib/aiBench.ts`) in a
  debuggable build over CDP; synthetic 1024×768 picture, returns first / again times + thumbnails.
- Emulator `Medium_Phone_API_35` (8 GB, 8 cores), second run, ms — all native results pixel-identical to web
  (MODNet differs only by rounding on edges):

| Tool (model) | web WASM | cpu | xnnpack | nnapi |
|---|---|---|---|---|
| Quitar fondo (MODNet) | 1476 | 337 | 526 | 383 |
| Borrar rápido (MI-GAN) | 1740 | 587 | 864 | 632 |
| Borrar / Expandir (LaMa, per 512 tile) | 23417 | 2688 | 4262 | 2708 |
| Ampliar ×4 (Real-ESRGAN, 512×384) | 23141 | 3991 | 9219 | 4111 |

- Re-measured 13 Dec 2026 on the emulator (first / second run, ms; nnapi16 = NNAPI with fp16 allowed). Every
  native engine gives the web picture (MI-GAN / LaMa / ×4 max diff 0–1; MODNet mean 0.07, a few edge pixels):

| Model | web | cpu | xnnpack | nnapi | nnapi16 |
|---|---|---|---|---|---|
| MODNet | 2378/1527 | **471/337** | 626/510 | 590/372 | 594/351 |
| MI-GAN | 2484/1833 | **776/535** | 1120/856 | 777/615 | 868/765 |
| LaMa (512 tile) | 31978/23171 | **3840/2630** | 5771/4217 | 4965/2739 | 5420/2688 |
| Real-ESRGAN ×4 | 23796/23558 | **4012/3993** | 9111/9046 | 4247/4093 | 4276/4095 |

  `cpu` wins every model, so `DEFAULT_EP` stays `cpu` (the emulator has no NPU: NNAPI falls back to its CPU path).
  CapCut «Remove background» on the same emulator and picture: ≈ 1 s from auto removal starting to the result
  (screen-capture timing), vs MODNet 0.34–0.47 s in Leo. ISNet not measured (179 MB model not downloaded there).
- Still not done: S22 numbers (NNAPI on the Exynos NPU may beat `cpu`; check the picture before switching).

## GPU AI: ncnn + Vulkan (13 Dec 2026)

- Goal (maintainer): the AI photo tools on the GPU of any Android phone, native CPU when the GPU can't. ONNX Runtime
  Android has no GPU engine for non-Qualcomm chips (S22 = Exynos 2200, Xclipse 920), so the GPU path is **ncnn
  (Tencent, BSD) on Vulkan**: `android/app/src/main/cpp/leogpu.cpp` (JNI: `gpuName / gpuLoad / gpuRun / gpuFree`),
  called from `NativeAiPlugin` when the ep is `gpu` (fp16) or `gpu32`; `DEFAULT_EP = 'gpu'` in `nativeAi.ts`.
- ncnn prebuilt `ncnn-20261020-android-vulkan` goes in `android/app/ncnn/<abi>/` (gitignored, not fetched by a script
  yet). It was built with a newer NDK: `leogpu.cpp` defines `std::__ndk1::__hash_memory`; NDK 29 in `build.gradle`.
- Models: converted from the same ONNX files with pnnx 20261020 (`pnnx x.onnx inputshape=… inputshape2=…` for the
  dynamic ones). MODNet uses the fp32 ONNX (the app's int8 one has quant ops) and needed one `Expand` removed from the
  param (SE block; ncnn broadcasts the multiply). MI-GAN's crop / mask / paste steps use ops ncnn lacks (NonZero / GatherND / ScatterND / u8): the ONNX is split
  (`onnx.utils.extract_model`) into `migan_pre.onnx` + core (ncnn) + `migan_post.onnx`; pre / post run on ORT CPU in
  the plugin (`Split`), same inputs / output as the whole model (split == full exactly). LaMa converts (its FFT becomes Einsum) but is ~40 s on an M2 GPU → keep it on CPU.
  Files `<model>.ncnn.param/.bin` load from `getExternalFilesDir("ncnn")`, else download from `GPU_URL`
  (GitHub release `ai-gpu-1`, published 13 Dec, not marked latest); the model and its engine are found by the ONNX
  size (`GPU_MODELS`, `ep: gpu | gpu32`); everything else uses `DEFAULT_EP = 'cpu'`.
- Crash guard: a driver crash inside Vulkan kills the app; a `busy` flag (SharedPreferences `leo_gpu`) set around
  load / run and still set at the next open marks the GPU `broken` for good → native CPU.
- Emulator: gfxstream host Vulkan **crashes the emulator** (`FATAL in unbox_VkPipeline`); start it with
  `-no-window -gpu swiftshader_indirect` (software Vulkan: right pictures, meaningless GPU times).
- Emulator check (swiftshader): GPU picture = native CPU picture (×4 max diff 1, LaMa identical, MODNet mean 0.15 on
  edges — fp32 vs int8 model). Times (first/again ms): MODNet gpu 12579/2263, cpu 773/503; ×4 gpu 40170/25546, gpu32
  15978/11194, cpu 4887/4863; LaMa gpu32 45996/25743, cpu 5109/3357. Real speed must be measured on a phone (S22).
- **S22 (Exynos 2200, Xclipse 920), Leo in front, first / again ms; picture vs native CPU:**

| Tool | web (old) | native cpu | gpu (fp16) | gpu32 | chosen |
|---|---|---|---|---|---|
| Quitar fondo (MODNet) | 6401/4174 | 1775/1301 | 6716/509 | 1890/930 | gpu |
| Quitar fondo Preciso (ISNet) | — | 39840/21755 | 28358/1294 (identical) | app killed (memory) | gpu |
| Borrar rápido (MI-GAN) | 6063/4420 | 2804/2331 | 2187/1181 (max diff 2) | 5668/1602 | gpu |
| Ampliar ×4 | 49640/48785 | 13986/13558 | 6296/5114 (max diff 2) | 8313/7275 | gpu |
| Borrar / Expandir (LaMa) | — | 17600/14684 | app killed (out of memory) | — | cpu |

  MODNet on the GPU differs from the CPU (mean 17) because it is a different file: the GPU uses the full fp32 model,
  the CPU / web the int8 copy (`model_quantized.onnx`); on the test picture the int8 one kept only the head, the GPU
  the whole figure — better, not wrong. fp16 = fp32 there (mean 0.04).
  CapCut «Eliminar fondo» on the S22, same picture: ≈ 1 s (screen captures every second). The first GPU run of a model compiles its shaders (up to seconds, once a
  start); a run in the background can take minutes (Android throttles it).
- No double download: workers call `createSessionLazy(id, getBytes)` (ortSession.ts): it opens `gpu:<id>` first and
  only downloads the ONNX when there is no GPU path or the GPU fails. `cutoutModelReady` also counts the GPU files
  (`gpuModelReady`, plugin `hasGpu`); the «Preciso» download button fetches only the GPU files (`fetchGpuModel`,
  88 MB instead of 179 MB).
- Crash guard is per model (prefs `leo_gpu_v2`): the model being loaded / run is stored as `busy`; still there at
  the next open = one strike (driver crash, but also Android killing the app for memory, or the user closing it);
  two in a row = that model on the CPU; a finished run clears its strikes. (A first version turned the GPU off for
  every tool after one memory kill.)
- Subtitles use a separate engine, **whisper.cpp with its own Vulkan backend** (`libleowhisper.so`, not ncnn: Whisper is
  a transformer with a token loop, ggml runs it whole). S22: large-v3-turbo 30–35 s per 57 s of speech vs 160 s on the
  old WASM path. Details in effects-ai.md «Subtítulos en Android».

### Cámara lenta fluida (RIFE) on the GPU (13 Dec 2026)

- The ONNX (walterlow/RIFE_fp32_timestep) builds its warp grids from the picture size (Shape / Range / Where), which
  pnnx can't turn into ncnn ops for a dynamic size (`pnnx.Expression`, `torch.arange` left in the param). Converted
  at a **fixed size** instead, so every grid becomes a `MemoryData`: `rife_l` (W×H 640×384) and `rife_p` (384×640),
  12.8 MB each, in release `ai-gpu-1`. Before converting, the scalar `timestep` input was given shape [1,1,1,1]
  (it only multiplies a ones plane: same output, diff 0). `pnnx rife4.onnx "inputshape=[1,6,384,640]f32,[1,1,1,1]f32"`.
- `interp.worker.ts`: `createSessionLazy('rife_l' | 'rife_p')` by orientation; on the GPU the picture is fitted into the
  box and padded black right / bottom (what the ONNX does itself to reach ×32), the result cropped. 16:9 / 9:16 =
  exactly the CPU size; 4:3 / square get a smaller picture (fits the box) and the black band changes edge pixels a bit.
  Not Android / no Vulkan / GPU broken → the ONNX on the native CPU (or WASM) as before, any size.
  `smoothSlow.ts` downloads only the GPU model of the clip's orientation first (`fetchGpuModel`), not the 21.6 MB ONNX.
  The plugin makes missing dims of a GPU feed 1 (RIFE's scalar time step is sent as is, so a CPU fallback still works).
- Mac check (pip ncnn, M2 Vulkan): fp32 = ONNX (max 0.7/255 on 640×360); fp16 a few hundred edge pixels off.
- **S22, Leo in front, one invented frame (ms, model run / whole frame incl. bridge + 1280×720 detail work):**

| | native cpu | gpu (fp16) | gpu32 | chosen |
|---|---|---|---|---|
| landscape (rife_l) | 772–810 / 1800–1930 | 458–593 / 1791–2033 | 337–394 / 1355–1487 | gpu32 |
| portrait (rife_p) | 689–726 / 1638–1815 | 407–535 / 1697–1787 | 358–361 / 1363–1392 | gpu32 |

  Second round, back to back on another Wi-Fi (Leo in front throughout): gpu 246–512 / 1188–1558, gpu32 269–428 /
  1139–1290 → same speed, so gpu32 (exact picture). Earlier fp16 numbers were slower because Leo wasn't in front.
  Picture vs native CPU: gpu32 max 7, mean 0.15 (same); fp16 max 38–49, mean 0.73–0.83 (edge pixels, mostly the
  synthetic frame's empty 24 px band). Open (load + shader
  compile) 0.9–1.3 s on the S22; on the emulator's SwiftShader 1–4 **minutes** (meaningless; the emulator's picture
  check fell back to the CPU). About half of every frame is now the bridge (base64 floats, ~0.5 s) and the worker's
  full-size detail pass (~0.5 s): now sent as bytes (see «Bridge» below).
- Fixed with it: the lazy GPU open waited 8 s, less than a slow first shader compile → it fell back to the CPU and
  left the GPU loading; now 90 s (the page answers "no gpu" at once when there's no GPU path). The crash guard's
  `busy` is `model@pid`: a load / run still going in the same process (two workers) is no longer counted as a crash.
- Not done: a real «Cámara lenta fluida» job on the phone; CapCut «Flujo óptico» comparison.

### Bridge: pixels as bytes (13 Dec 2026)

The web ↔ Java bridge sent every tensor as base64 float32 JSON (4 bytes a value, both ways). Now:
- `ortSession.ts` `wrapNative`: an input whose values are all exactly `k/255` (pictures read from canvas) goes as one
  byte a value with `q: 'u8'`; the plugin (`feedBuffer` in `NativeAiPlugin.java`) turns it back into float32.
- `run(feeds, { u8Out: true })`: the plugin sends float32 outputs back as bytes (`v*255` rounded, clamped, `q: 'u8'`),
  `wrapNative` turns them into `k/255` floats. Used where the result becomes 8-bit pixels anyway (RIFE `interp.worker.ts`,
  Ampliar `upscale.worker.ts`); masks / anything else keep float32. The CPU / web fallback ignores the option.
- Worker rounding fix: `Uint8ClampedArray` rounds to nearest by itself, the old `+ 0.5` biased by one level.
- S22, Leo in front (ms, first / again): Ampliar ×4 gpu 6296/5114 → **2509/2191**; RIFE gpu32 whole frame
  1139–1290 → **908–1012** (run+bridge 700–843 → 452–486), landscape and portrait. Picture vs before: max 2 levels
  (the rounding fix), no pixel off by more than 10. Emulator cpu: RIFE frame 841 → 747 ms.

### Cámara lenta fluida, all native (13 Dec 2026)

On Android the whole job is native; the web only sends the clip's file uri, seconds a…b and the factor.
- `src/lib/smoothSlow.ts` `makeSmooth` → `smoothNative` (`nativeAi.ts`) → `NativeAi.smooth` (`NativeAiPlugin.java`) →
  `SmoothSlow.java`: probe (display size + rotation; orientation picks `rife_l` / `rife_p`, fp32), MediaExtractor +
  MediaCodec decode (YUV_420_888 `Image`s), `cpp/smooth.cpp` (same library as `leogpu.cpp`): YUV→RGB (BT.709, BT.601
  when tagged / untagged SD) rotated to the display orientation, small pictures (separable Mitchell resize ≈ canvas
  'high'), cut check (> 0.22), RIFE on ncnn, the worker's full-size detail pass, RGB→YUV into the encoder's `Image`;
  MediaCodec H.264 (≈ 0.1 bit/px, KEY_FRAME_RATE = fps × factor, BT.709 limited) + MediaMuxer; the sound of a…b is
  copied without re-encoding. Same rules as the web job: last frame before `a` kept, no frames over gaps > 0.5 s,
  duplicate timestamps skipped. Progress event `smoothProgress` → busy card; `cancelSmooth` stops it.
- Videos only on the web side (flattened compound, an earlier smooth / reversed clip) are copied once with
  `NativeExport.stage` (`stageMedia` in `nativeExport.ts`). Web path is the fallback: no GPU (no native CPU version),
  model broken, 10-bit HDR (decoder not YUV_420_888), any error. `localStorage['orion.smoothNative']='0'` = web path.
- Measuring hook: `window.__orionSmoothBench({path, a, b, factor, web})` (video in the app's external files folder;
  writes smooth-native.mp4 / smooth-web.mp4 there; shows the normal busy card). Needs a debuggable WebView build.
- S22, synthetic 1080p30 clip, 2 s, ×4 (60 real + 177 invented frames): first version 0.50 s per invented frame;
  with the model input uploaded to the GPU once per pair (`VkCompute::record_upload`, kept for every phase) **0.45 s**
  (model 0.40 s), same output bit for bit. Portrait (rotated 1080p, rife_p) 0.57 s (model 0.51 s: the portrait model is
  slower on this GPU), rotation right. Times drift up ~25 % when the phone is warm (back-to-back runs: 0.57–0.61 s).
  First GPU open 0.75–5.5 s.
- vs the web path on the S22 (same 1 s clip, ×4; web forced with `orion.smoothNative = 0`): web 0.87 s, native
  0.57–0.61 s per invented frame in the same warm session; picture the same to the eye, RGB PSNR 33–34 dB on both real
  and invented frames (= colour conversion + encoder, not the model). Real frames vs the source: 36 dB.
  Not checked: the job started from the real button on a real clip.

### Cámara lenta fluida, faster (14 Dec 2026)

The maintainer timed ~30 s for a 1.5 s clip on the S22 (CapCut ≈ 2 s, both modes). Measured from the real button on his
project (1.4 s 1080p portrait clip at 0.75×, 41 real + 40 invented frames; logcat `LeoSmooth` prints every step):
before **22 s** = model 15 s (0.46 s a frame at 384×640) + GPU open 0.5–4.5 s + ~6.5 s full-size CPU work. Now:
- **Box per mode**: `box` (long side) from JS: Mayor velocidad 320 (192×320), Mejor calidad 448 (256×448). rife_l has one
  fixed blob (the GridSample grid, MemoryData 640×384×2) and 16 size constants (`2=319.5` / `2=191.5` = (w−1)/2,
  (h−1)/2); `boxModel` (NativeAiPlugin) writes `rife_box2_<w>x<h>.ncnn.*` with both rebuilt (checked: building 384×640
  from rife_l reproduces rife_p exactly, so rife_p is no longer needed).
- **Workers**: `smooth.cpp` runs RIFE on worker threads, one CPU (`smLoad` engine 2, 4 threads, fp16 arithmetic) and one
  GPU (engine 1 = fp16, 124 ms vs 145 ms fp32 at 192×320); the CPU starts at once, the GPU joins when loaded; with the
  GPU there the CPU only takes pairs when ≥ 3 wait (else it slowed the main thread). Pairs go out of order to the
  workers and are written in order (ring of 6 real frames, `Pend` queue in SmoothSlow).
- **YUV pipeline**: frames are kept in the video's own YUV turned to display orientation; real frames are copied into
  the encoder untouched; the detail pass is bilinear per plane straight into the encoder buffer; the small RGB for the
  model comes from Y/U/V shrunk (k×k average, then Mitchell). SD (BT.601) sources: invented frames use the source
  matrix, but the file is still tagged BT.709 (as before for every file).
- `par()` hands out rows from a shared counter (an even split waited for the slow little cores).
- Models stay loaded (`smoothNets`), and `warmSmooth` loads both boxes when the Velocidad sheet opens (the GPU's first
  open is 4–5 s). 4K and bigger work at half size (`Probe.step`).
- Result (app kept open, models warm): Mayor velocidad **5.0 s**, Mejor calidad **6.8 s** (before the CPU-yield change;
  not re-measured after it because Leo reuses a result of the same mode/factor). Main thread is now the limit (shrink
  ≈ 1 s, detail ≈ 1.7 s, decode/encode); next steps: NEON for the detail pass, or the detail pass on the GPU. Not done:
  a 4K source, the picture compared side by side with the old 640 box (eye check only on the phone).

### All the native branches together (15 Dec 2026, S22, branch `claude/native-export-complete`)

Why his project (77 s, 56 clips, 720×1292 → 1080×1938) exported slowly: transitions, overlay videos and mask / chroma were
never merged, and the 14 Dec merge kept an old `unsupported()` condition that also switched off native effects and
main-track blends. **One unsupported thing = the whole project on the web exporter, silently**: check logcat for
`[native export] not eligible` first. Time: web exporter 215 s; native 66 s, then **32 s** with the voice result on disk (video alone ready in ~29 s).
- **Parts first**: `parts` (runs of pieces + transitions, output order) is built before the pieces, so overlay videos are
  cut at every part's edge, transitions included. In a transition part the compositor frame is (2 + layers)·W wide: both
  sides, then one column per overlay video; `NativeTransition.Mix` draws the transition, then the overlay videos over it.
- **Alpha is straight** (Media3's compositor and `NativeBackground` expect it): `MaskKeyEffect` outputs (c, a); fades are
  `AlphaFade` when something other than black is behind (overlay videos, coloured / blurred background).
- **Iluminación**: `relightNative` (relightGL.ts) sends Leo's shader + the faces of every output frame (`dyn`) to `NativeShader`.
- **After the last main clip** (texts / music / overlay video go on): a piece with `uri: ''` = empty picture.
- **Animated stickers / avatars**: drawn per frame in `writeOverlays`, as WebP.
- **«Mejorar voz»** is kept on disk (`src/ai/voiceCache.ts`): it only lived in memory, and a reopened project processed the
  whole file (~60 s) during the export. The first run still costs that.
- Not run on a device: mask / chroma, overlay video with opacity / animation, coloured background after this merge, GL
  transitions. Still web: Efectos IA, remove background, stabilizer, «Desenfoque de movimiento», photos on the main track, text
  below an overlay video, blended stickers over an overlay video, transitions next to a compound.

### Overlay video tracks / picture-in-picture (14 Dec, emulator; merged in `beaf434`)
Video / compound clips on other tracks (transform + keyframes, crop, flip, colour, opacity) export natively instead of
falling back to the web exporter. Branch `claude/native-overlay-video-77fda6` (`2c11a86`), then reworked into «parts».
- Media3 1.8 facts: the compositor draws **sequence 0 in front** and sequence 0 also **leads** (its frames set the
  output). A leading sequence that switches gap → video made the export 3.3× slower (82 s vs 25 s for 8 s), so sequence 0
  is an always-hidden 16×16 transparent picture, then the overlay tracks, then the main track last.
- Overlay pieces use the main pieces' effect chain (outside the picture stays transparent); opacity = `AlphaScale`.
- An `OverlayEffect` (texts) on the picture input or as the `Composition`'s own effect made Media3 draw the **main video
  inside the overlay's place**; on video inputs it works, so each text is drawn by the front-most video shown.
- Checked on the emulator against Leo's web exporter (rotated / scaled / keyframed overlay, opacity 0.8, text on top,
  part edge inside the overlay): overlay frames PSNR 35–36 dB. Time, 8 s project + 4 s overlay: 19 s → 37 s (≈2×, with
  the forced JS mix; emulator only).
- Seen, not fixed (texts path): the first text export after the app starts drew a two-line text on one line.

### To try on the S22 (overlay videos — nothing of this has run on a phone yet)
- [ ] A project with one picture-in-picture clip (moved, scaled, turned): exports natively (logcat: no
      `[native export] not eligible`), the overlay sits where the preview shows it.
- [ ] Overlay with **opacity** < 100 % and with **keyframes** (moving / zooming): same as the preview.
- [ ] A **text / caption over** the overlay video: the text stays in front.
- [ ] **Two overlay tracks** at once, and a **compound** clip as overlay; an overlay with **speed** ≠ 1×.
- [ ] Overlay crossing a **transition** on the main track.
- [ ] Time: the same project with and without the overlay (emulator said ≈2×; the phone's hardware decoders may differ).
- [ ] The first export with a text right after opening Leo: is the text wrapped like the preview?

### To try on the S22 (blend modes, 14 Dec — checked on the emulator only, never on a phone)
- [ ] Stickers / images with blend modes (multiply, screen, overlay…, 13 in all) on other tracks: export natively
      (logcat: no `[native export] not eligible`) and look like the preview; a text above a blended sticker stays in front.
- [ ] A **main-track clip** with a blend mode (baked into the colour cube over black): not even run on the emulator yet.
- [ ] Time: the same project with and without blended stickers (one extra GPU pass per blended layer).

## How to add anything to the native engine (his rule, 15 Dec 2026: one way of doing things)

Same order every time: **look for the shared piece → extend it → delete the old way in the same change → compare frames
and time on the S22**. Never a second path next to the first.

| You need… | Use | Don't |
|---|---|---|
| a GPU effect of our own | `GpuPass` (Java): give it a fragment shader and `uniforms()`; it compiles, draws, keeps the piece's time and cleans up | a new `BaseGlShaderProgram` / quad / texture clean-up |
| a shader Leo already has in WebGL | `NativeShader` + a `…Native()` spec next to the WebGL one (`colorPass.nativeSpec`, `relightNative`) | copying the GLSL into Java |
| something drawn over the video | a layer in `nativeOverlays.ts` (`planLayer`: still / rigid / sprite / karaoke; `frames` is the slow way out) + `Overlays.java` | drawing several clips into one picture, or a picture per frame |
| a moving picture, fade, turn, zoom | samples per output frame, the GPU interpolates (`Samples`, `AlphaFade`, `k` of a picture) | rendering each frame in JS |
| to say "native can't do this" | `unsupported()` / `look()` in `nativeExport.ts`, with a reason (logcat `[native export] not eligible`) | a silent fallback somewhere else |

Alpha is straight between passes. Everything in a sequence of a multi-sequence `Composition` must keep the **same size**.

**Traps found comparing frame by frame (PSNR against an earlier export; always do it after touching this):**
- A gap (16×16 picture) after an overlay video = one black frame: on a size change Media3 drops its textures with the last
  frame still waiting for the compositor. Gaps now have the export size.
- Media3's compositor asks `getOverlaySettings` with each input frame's **own** time, not the output time: a held frame
  can't be hidden by time.
- `overlaysMore.until` must be the earliest start among the pictures not sent yet (layers of a stretch come one after
  another): texts were missing in the first 15 frames.
- Fonts must be ready before the first picture (`textAssetsReady`), a picture is kept for the whole clip.
- Reading a GPU canvas back (`createImageBitmap`, `getImageData`) on the main thread cost ~5 s: hand pictures to the
  workers with `OffscreenCanvas.transferToImageBitmap`.

**His 77 s project, S22**: web 215 s → 32 s → **24.3 s** (24.3–28 s over runs; the phone was warm). Without any overlay: 22.9 s, so that is
the engine's own speed now (~100 frames/s at 1080×1938, two parts). The GPU still waits ~9 s in all for pictures, mostly
at the start (avatar: one picture per frame). To go below ~20 s the passes themselves must shrink: today each frame
does colour shader → placement → texts (→ compositor) as separate full-frame passes; one merged pass is the next idea.
The sound mix in JS takes ~16–20 s in parallel: not the limit yet, next to go native.
