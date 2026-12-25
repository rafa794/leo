# Filters, effects, AI models

Filters / effects / Efectos IA / textures, how AI models are downloaded and tested. Read AGENTS.md first.

- **Filters and effects** ("Filtros" / "Efectos" tabs in the inspector, tools on the phone): a filter is `clip.lut`
  (built-in looks are made by code in `gl.ts`, no image files), an effect is `clip.effect` ({ id, intensity, speed }),
  drawn by the same single shader pass with the clip's own time (so preview and export match). Keep them cheap:
  a handful of texture reads per pixel, no extra passes, nothing that needs a dedicated GPU. New effect = an entry in
  `EFFECTS` + a branch in the shader's `warp` / `fetch` / `effectColor` + its name in the translations.
- **AI models are downloaded once** through `fetchModel()` (`lib/modelCache.ts`, Cache Storage `orion-ai-v1`, works in
  workers, progress callback; URLs pinned in `lib/aiModels.ts` or next to their code) — Configuración → Espacio counts
  and deletes them. MediaPipe tasks get the bytes as `modelAssetBuffer`, try the GPU delegate with a timeout and fall
  back to the CPU (some Android WebViews never answer the GPU request). "Quitar fondo" shows the download progress.
- **Effects catalog 0.1.11** (~156, 12 groups like phone editors: Básicos, Glitch, Distorsión, Dividir, Retro, Lente,
  Fantasía, Clima, Vibración, Celebrar, Estilo, Artístico): codes ≥ 30 are FAMILIES in `lib/effectsGlsl.ts`
  (`warp2` / `fetch2` / `color2`, spliced into the gl.ts pass) driven by `EffectDef.p` (uniform `fxP`), so one branch
  serves several looks. `overlay` = camera / film decorations drawn by canvas in `lib/fxOverlay.ts` (REC, VHS clock,
  date stamp, film strip, Super 8, Polaroid, slide, viewfinder), also in the tiles. `motion: true` = only makes sense
  moving → hidden in the photo editor (and no speed slider there).
- **Filter gallery redone (24 Dec 2026, «rehacer y ampliar»)**: 100 looks (60 on 24 Dec, +40 variants the same day: «añade hasta 100») in 8 categories (Destacado, Cine, Analógico,
  Retrato, Comida, Paisaje, Noche, Redes, B/N) = `FILTER_GROUPS` / `GALLERY_LUTS` in `gl.ts`; «Todos» shows only these.
  Each is a `pro` recipe (our own numbers, no brand names, no copied presets) built once as a 25³ LUT, so on the GPU
  it costs one 3D-texture read like any filter. Recipe order, as colourists work: white balance + exposure → per-hue
  band hue / saturation / lightness (7 bands) with **skin hues protected** (bands other than «oranges» barely touch
  them; `skin` keeps them out of the saturation change) → teal & orange by hue (`to`) → S-curve + film shoulder
  (`roll`) → split toning by luminance → tinted lifted blacks (`fade`) + lowered white. B/N mixes channels like a lens
  filter (`mono`, red = dark skies) then tones. The ~90 old looks (`cine`, `g-*`…) stay registered so old projects keep
  their colour; only 5 «Película» ones (`nostalgica`, `desvaido`, `verano`, `ciudad`, `navidad`) are still offered.
  Free LUT packs were looked at (e.g. RawTherapee's film-simulation HaldCLUTs, CC BY-SA) and left out: big files,
  film brand names, ShareAlike — own recipes are smaller and ours. Grain / halation are not in a LUT: they're the
  «Película» effect. Check looks with a contact sheet (apply `luts.get(id)` to a photo in a throwaway vitest and write
  a PPM): reds pushed by saturation is the usual flaw (skin turns red).
- **Efectos gallery reviewed (24 Dec 2026)**: all 171 looked at on a contact sheet (dev server + `colorPass.run` on
  `public/author.jpg` from the browser console, one canvas per id). Rafa's rule: don't cut for the sake of it, only
  weak / near copies. Hidden (`HIDDEN_EFFECTS`, still resolve through `effectDef`, «Todos» skips them): `kaleido8`
  (same as 6 / 12), `neonblue` (= `neon`), `colorshift2`, `mirrorr`, `jpeg` (garish at any strength). Tuned defaults:
  glow 30, jpeg/static 30, starfilter 40, noir 70, bwgrain 60, charcoal / sumie 75, pinch 100, stretch 80, Ondas
  amplitude ×2 (they barely showed). 10 categories now: Básicos, Desenfoque, Glitch, Distorsión, Dividir, Retro y
  película, Luz, Clima y fiesta, Arte, Movimiento (all `motion`, so the photo editor drops it). New (ideas from
  InShot's list, our own looks; one pass, ≤ 16 taps): 141 enfoque con forma (círculo / rombo / hexágono / corazón,
  P.x shape, P.y size), 142 cristal (esmerilado / acanalado / ondulado), 143 bordes de colores (on the picture or on
  black), 144 escarcha / bola de nieve, 145 brillo suave (bloom of the light parts only, screen blend, P.xyz tint),
  146 rayo de luz / láser. Android export needs nothing: `nativeSpec` ships the same shader. Not tried on the S22.
- **«Película» (Dec 2026, nostalgic film look, asked for Christmas)**: effect family **code 140** in
  `lib/effectsGlsl.ts`, one pass: teal / amber split toning, contained saturation except warm tones, deep blacks,
  whites rolling off to ~150/255 (`g / (1 + g·(1/wp − 1))`), **halation** (12 taps of the raw footage's highlights,
  screened on in a red-orange), fine grain, vignette and a 4-tap softness in `fetch2`. `P = [variant, frame, halo, grain]`:
  variants 0 Película nostálgica, 1 Noche de ciudad, 2 Navidad cálida, 3 Recuerdo desvaído, 4 Verano de película;
  each exists with and without the **negative frame** (black border, rounded corners, `filmInside()`, solid over a
  cut-out like the cinema bars), and `filmframe` (variant −1) is the frame alone (intensity = width). Group «Película»
  in `EFFECT_GROUPS`. The colour alone is also 5 built-in filters (`filmLook()` in `gl.ts`, same numbers as the
  shader — keep them in sync), group «Película» in `FILTER_GROUPS`. A clip has one effect, hence the "con marco" copies.
- **Efectos IA** (`lib/aiEffects.ts`, `AiEffectsTab` in MediaInspector; inspector tab, photo editor "Filtros" group,
  phone tool): `clip.aiFx = { id, intensity, color? }` — ~32 effects in 4 groups (Contorno, Clones, Brillos y adornos,
  Fondo) drawn with canvas 2D around the person found by the SAME on-device segmenter as "Quitar fondo"
  (`cutout()`, per frame, so videos work live in preview and export, no baking). Effect layers are drawn at ≤ 960 px,
  the person on top at full resolution. Gallery tiles use a code-drawn person (no model needed). Not generative AI.
  The segmenter self-checks its GPU answer (a black square must come back as background) and falls back to the CPU:
  the Android emulator's GPU returned empty masks without an error. Tiles show a download cloud until the model is
  on the device; a notice says when no person is found (`lastPersonCoverage()`).
  **First effect on a photo (S22, 23 Dec, Leo just started, model on the phone)**: tap → person found 1.27 s (native
  model load 0.57 s + finding 0.49 s); with the panel open a few seconds first, 0.97 s: `warmPeople()` (segmenter.ts)
  loads the native model when the panel opens (never a download). The rest (~0.6 s) is page-side between the tap and
  the native call (the redraw, `findInPhoto`'s copy + JPEG), not split yet. «Preparando la IA que encuentra a la
  persona…» (or the download %) shows only after 0.5 s of waiting. The «10 s first tile» of the 22 Dec perf pass is no
  longer there. Harness: `fotos-fluidas/ai.mjs` (WAIT= ms with the panel open before the tap; `window.__orionPeople`).
- **Efectos IA › Cara / Adornos de cara (24 Dec 2026)**: 28 face effects (InShot-like behaviour, our own art drawn by
  code): warps Cabeza grande, Ojos grandes, Boca grande, Cara mini / estirada / aplastada / ondulada; eyes (Ojos que
  brillan, Láser, Rayos, Ojos glitch, de corazón, hipnóticos); face filters (pixelada, borrosa, invertida, Alien,
  Térmica, Multicara); stickers on the head (Cuernos, Aureola, Corazones, Mareado, Enfadado, Confuso, Lágrimas, Risa,
  Flores, Música). `lib/faceFx.ts` (drawing + per-frame faces) and `lib/faceFxGeom.ts` (pure maths, unit-tested:
  `faceInfo`, `warpItems`, `warpSource` = the shader's maths). Same `clip.aiFx`, `isFaceFx(id)` tells them apart:
  they skip the person segmenter (`needsPerson` false) and use the Retrato face landmarker (`detectLandmarks`: native
  MediaPipe GPU on Android) on a ≤ 480 px copy. Photos: once per picture (WeakMap by source). Videos: one detection
  at a time while playing, nearest / linear between samples (`lerpFaces`, ≤ 0.4 s away); export awaits
  `facesReady` per frame (both web exporters) so it matches the preview. Warps: a tiny WebGL2 shader (≤ 10 items, 5
  faces); stickers live in the head's frame (`onHead`: origin above the forehead, 1 unit = forehead→chin, tilted).
  Glow = 3 strokes with `lighter` (no shadowBlur, slow on phones). Tiles use a code-drawn face (`faceScene`).
  **Android video export / preview native (24 Dec)**: `FaceFx.java` (a GpuPass at the effect size ew × eh, put where
  RemoveBgPass goes; web `removeBg` is ignored with a face effect, as render.ts does). Per frame: the frame drawn
  small (≤ 480 px) on the GPU and read back (~6 ms at 720p), faces by its own MediaPipe landmarker in VIDEO mode on
  its own thread (`NativeVisionPlugin.videoFaces`, never on Media3's GL thread: MediaPipe's GL context); `faceInfo` /
  `warpItems` ported to Java. Warps = the FS in GLSL ES 1.0 with one uniform per item (`uA0…uA9`: Media3's GlProgram
  re-binds array uniforms with zeros). Eyes / filters / stickers = full frame read back, drawn with android.graphics
  (port of faceFx.ts, same Skia as the page; BlendMode for multiply / color / difference, API 29+), uploaded again;
  frames without a face skip it. JS only makes the model ready (`stageFaces` → `nativeFacesReady` = warmFaces);
  `unsupported()` sends face clips to the web exporter only if that failed. Preview: faces every other frame.
  **Measured, S22, 5 s of a 720p clip with a face**: landmarker on the GPU delegate ~75 ms a frame (it waits for
  Media3's GPU work; alone it is ~14 ms) → export 10–14 s; CPU delegate ~45–50 ms; so the faces are searched every
  2nd frame in export (every 3rd in preview), the last ones held in between → **~29 ms a frame** on the S22 (search
  ~45 ms + small read 4–6 ms). Emulator (`-gpu host`): 5 s exports 2.5–4.3 s, hearts / big head / big eyes / thermal /
  horns / tears drawn right. Preview not measured; his hand test pending.
  Tried first: faces found before the export with `faceTrack` → 6.4 s of decoding for 5 s (CPU-readable 1080p
  frames ~33 ms each), dropped. **Web exporter found NO faces** in the test job (plain frames, 5.2–6.2 s): to check.
- **Texturas 0.1.11**: 69 textures, all drawn by code in `lib/textures.ts` (`makeMore` holds the 0.1.11 ones: light
  leaks, rainbow, neon, string lights, stars, fireworks, blind / leaf shadows, storm, drops, petals, smoke, film burn,
  sepia, folded photo, VHS, papers, canvas, patterns, wood, marble, concrete, brick).
- **Testing AI pieces**: onnxruntime-web doesn't load in `vite` dev from a worktree; test on a build (`vite build` +
  `vite preview`), where `window.__orion` (localhost with a port only) exposes test helpers. A background browser tab
  throttles timers: MediaPipe / workers look "stuck" there.

## Mejorar voz (Dec 2026)

Studio voice, offered in two strengths. Phone: the «Mejorar voz» tool in the bottom bar for clips with audio. Desktop: the «Mejorar voz» group in the inspector's Audio tab. Both use `VoiceEnhancePanel` in `components/VideoTools.tsx`.
- **Non-destructive**: it is the clip's `audioFx` (`'enhance'` | `'enhance-pro'`, in `types.ts`), so it is already saved by
  `lib/project.ts`, and it goes through the same path as «Aislar voz»: `ai/voice.ts` → `ai/voice.worker.ts`. Because it uses
  that same field, it **replaces** any voice-changer effect on the clip (robot etc.). The voice changers themselves were not touched.
- **Normal**: light RNNoise (85 % denoised and 15 % original) → `lib/voiceEnhance.ts` `enhanceChain`: a 24 dB/oct high-pass at 80 Hz →
  a downward expander (the room tail and hiss between words, at most −12 dB, with the threshold set from the noise floor) → EQ (−2.5 dB at 300 Hz,
  +3 dB at 3.5 kHz, a +2 dB shelf at 10 kHz) → a de-esser (cuts only the 5 kHz+ band, at most −8 dB) → a 3:1 compressor at −20 dBFS → BS.1770
  gated loudness to **−14 LUFS** → a look-ahead peak limiter at −1 dBFS. All pure TypeScript, so it runs in the worker and in tests.
- **Potente**: RNNoise, then **GTCRN** (MIT, `public/models/gtcrn/gtcrn_simple.onnx`, **0.5 MB, it ships with the app**: there is no download,
  and it works offline). It is the streaming ONNX export by sherpa-onnx. It runs on a 16 kHz mono mix (exact ÷3/×3 sinc resampling in `voiceEnhance.ts`),
  STFT 512/256 with a sqrt-Hann window and one frame per `session.run` with 3 caches (`ai/gtcrn.ts`). The air above 7.5 kHz is taken back from the
  RNNoise voice, then the same chain runs. GTCRN was chosen over DeepFilterNet because it is tiny, has a simple I/O and is light on phones.
- **Whole-file processing**: the loudness and noise floor are measured over the whole processed range, so `decodeWithFx` (export) takes
  the preview's cached range (`Entry.done`) and cuts its window out of it. Preview and export sound the same, and the export never re-normalises a chunk.
- **Long job**: it is registered in `lib/busy.ts` (`enhance:<media>|<fx>|…`), with progress and cancel. Cancel terminates the voice worker,
  drops the jobs that are still processing and sets the clip back to «Original». The panel shows `AiLoader`, which has 2 new props: `note`, used for the Potente
  phone message, and `onHide` («Seguir editando»).
- Test: `tests/unit/voiceEnhance.test.ts` covers the loudness meter, −14 LUFS, the ceiling, the expander, the resampler and a real GTCRN run with
  onnxruntime-node.

- **AiLoader steps by job** (Dec 2026): `context` prop (`general` | `face` | `captions` | `voice` | `photo`, lists in
  `lib/loadingTips.ts` `LOADING_STEPS`). The makeup / face steps now show only in Retrato. Subtitles show a **real** percentage:
  `whisper.worker.ts` reports progress through a `WhisperTextStreamer` (each 30 s window that moves 20 s, plus the timestamp reached inside it),
  and `CaptionsPanel` `overall()` maps the stages (audio 0–3 %, download 3–30 %, listening 30–100 %).

## Subtítulos en Android: whisper.cpp on the GPU (13 Dec 2026)

- The S22 WebView (158) exposes `navigator.gpu` but gives **no WebGPU adapter**, so transformers.js ran whisper-small
  on WASM: 160 s for 57 s of speech. The Android app now uses **whisper.cpp** (MIT) natively:
  `android/app/src/main/cpp/whisper/` (CMake FetchContent: whisper.cpp `c331e9c`, Vulkan-Headers v1.4.335 for
  `vulkan.hpp`, SPIRV-Headers via a tiny generated package config; the shader generator gets a host toolchain file with
  the SDK's ninja; Vulkan only on arm64 / x86_64, linked to the API-28 `libvulkan.so` — on Android < 9 the lib doesn't
  load and the web path stays), JNI `leowhisper.cpp`, `NativeWhisperPlugin.java`, JS `src/lib/nativeWhisper.ts`.
- `transcribe()` in `ai/captions.ts` tries the native engine first; any error (except cancel) → the web worker as
  before. Model, decided by the plugin, **no choice on Android** (the model chips / select are hidden; computers keep
  the menu): a Vulkan GPU, not marked broken, ≥ 5.5 GB RAM → `ggml-large-v3-turbo-q5_0.bin` (574 MB) on the GPU;
  otherwise `ggml-small-q8_0.bin` (264 MB) on the CPU (4 threads). Downloaded once from huggingface.co/ggerganov/
  whisper.cpp at a pinned revision into `getExternalFilesDir("whisper")` (size checked). Greedy decoding, as
  transformers.js. After a native run the old web Whisper files are removed from Cache Storage.
- Crash guard (prefs `leo_whisper`): `busy` around a GPU load / run; still set at the next start = a strike; two =
  CPU + small for good. A GPU load / run that returns nothing → CPU at once (the JS retries once).
- Audio goes over the bridge as 16-bit PCM in base64, 1 M samples per call; progress events `whisper`
  (`download` / `load` / `transcribe` %) feed the same `CaptionProgress`; cancel = `wAbort` (whisper abort callback).
  The model is freed (`close`) after the last 10-min window or on cancel.
- **Measured** (57 s Spanish TTS speech, `say -v Mónica`; `await window.__orionWhisperBench(b64, model, lang)` over
  CDP, `src/lib/whisperBench.ts`). whisper.cpp CLI on the S22 (Xclipse 920), greedy: small q8 CPU 43–51 s / Vulkan
  31 s; medium q5 Vulkan 38 s; large-v3-turbo q5 Vulkan 30 s (CPU 160 s). In Leo on the S22: **29.7 s** with the model
  loaded, 35 s with a reload, first time 55 s (13 s download + GPU warm-up) — vs 160 s before; text identical to the
  reference except numbers as digits («12», «20»), better than small («qué», «increíble»). Emulator (no Vulkan GPU →
  small on CPU): 11.7 s, text = whisper.cpp CLI. Not compared with CapCut; not tried with a real accented voice yet.
  Beam search (whisper.cpp's default, 5) was ~10 % slower on the GPU with the same text, so greedy.
- Real project on the S22 (his 51 s talking-head video, same in CapCut): Leo **34.3 s** from «Generar» to captions
  (audio 0.8 s, model load 2.5 s, transcription 31 s, 38 captions, very good text); CapCut ≈ 10 s (his timing; CapCut
  transcribes on its servers, Leo on the phone). Ideas not tried yet: whisper.cpp VAD (skip silence / music), flash
  attention / q8 vs q5 on Vulkan, showing captions as segments come out.
- **Parakeet TDT 0.6b v3 tried and rejected (20 Dec 2026)** (NVIDIA, CC BY 4.0, ONNX of istupakov, greedy decoding of our
  own, on the Mac). Same 76.8 s talking head as below: cut like Leo does (≤ 28 s) the first and last pieces are good, but
  the middle 25 s come out EMPTY; whole, or in 20 / 14 / 10 s pieces, parts come out half translated into English. The
  full 32-bit model does the same, so it isn't the int8. The language can't be fixed (no language input). Not timed on
  the phone, not checked against NVIDIA's own NeMo. Whisper turbo that day on the S22: 3.8 s opening + 27.0 s, whole
  text in Spanish. Published word error rates don't show this: test any new engine on this clip.
- **Speed pass (14 Dec)**, his new 76.8 s talking-head project on the S22, turbo q5 Vulkan, whisper's own timings
  (`options: "log=1"` on `run` prints them to logcat, tag LeoWhisper): before 33–36 s = encoder 8.6–10 s per 30 s window
  × 3 + decoder 6 s (15 ms/token) + load 1.6 s. Now **~25 s, same text**: (1) flash attention off (`wLoad` options,
  `fa=1` turns it back on): encoder 7 s/window — the Xclipse 920 has fp16 but no matrix cores / int dot; (2) the audio is
  cut in pieces of ≤ 28 s at the quietest 20 ms of their last 4 s and each piece is encoded with `audio_ctx` = its own
  length (50 frames/s + 16) instead of a padded 30 s window (−4 s); (3) `warm()` when the Subtítulos sheet opens:
  loads the model and runs 1 s of silence (shaders) with `warm=1` (1 token, no retries: without it whisper hallucinated on the silence for 27 s and «Generar» waited for it — his first test took ~1 min), 5 s, never downloads; measured from the button: tap → captions **27.7 s** (run 24.8 s); (4) each finished piece is sent to JS
  (`whisperPiece`) and put on the timeline (`addCaptions(…, more)` = same track, one undo step) — he says this
  doesn't help while the progress window covers the screen. Tried, no gain: turbo q8_0 (encoder same, decoder 12 ms),
  Silero VAD (slower: 45 s), pieces of 20 / 14 / 10 s (repeated sentences, 10 s = 57 s). small q8 on the GPU = 14 s
  but worse text («por cara demasiado buena» for «porque eres…»), not used. **CapCut does it on the phone** (works in
  airplane mode, ~12–13 s for 1:14) — its own model, probably on the NPU; NPUs are per vendor (QNN, Samsung ENN,
  NeuroPilot; NNAPI deprecated, LiteRT NPU not for Exynos), not pursued. Possible later: a «Rápido» (small) / «Preciso»
  (turbo) choice if he wants it.
- Phone sheet layout (13 Dec, like CapCut's): cards «Generar desde ›», «Idioma ›», «Plantillas ›» (a strip of looks,
  `CaptionTemplateStrip`; › opens the full grid), «Opciones avanzadas» (emojis / keywords / words, model only off
  Android), a big «Generar»; while it runs a centred window (`.cap-busy`, portal) with a wave, % and «Cancelar»
  (`cancelTranscribe`). The sheet's ✓ only closes now (it used to generate).

## Desenfoque de movimiento — frame echo (Dec 2026)

- Effect `motionecho` («Efectos › Básicos › Desenfoque de movimiento», code 0, `echo: true`) is NOT a shader: `lib/frameEcho.ts`
  keeps a short history per clip of its coloured frames (output of the WebGL pass, ≤ 1920 px, ≤ 14 frames / 0.26 s)
  and blends a few of them with 2D `drawImage` (running weighted average). Hooked in `drawMedia` (`render.ts`) right
  after the colour pass.
- Settings on `ClipEffect`: `intensity` = «Desenfoque» (trail length, up to `MAX_SPAN` 0.2 s, keyframable), `mix` =
  «Mezcla», `dir` = «Ambas / Hacia delante / Hacia atrás», `times` = «Veces» 1–4. `echoPlan()` (pure, unit-tested)
  says which past moments to blend; frames are picked at FIXED time offsets so a phone dropping preview frames and a
  60 fps export blend the same moments.
- Limits: the history only builds while playing / exporting (a seek or a jump > 0.25 s resets it, so a just-scrubbed
  frame has no echo). «Hacia delante» / «Ambas» need later frames, so the picture is shown late by the trail
  (≤ 0.2 s / ≤ 0.1 s). Paused slider edits replace the current frame, so the effect stays visible while tuning.
- The old directional shader blur (code 60) is still there as «Desenfoque horizontal» (id `motionblur`, kept so old
  projects don't change) and «Desenfoque vertical».
## Traductor de vídeo (Dec 2026)

In the captions panel (`components/TranslateVideo.tsx`, desktop and phone, a folded «Traductor de vídeo» block).
`lib/videoTranslate.ts` runs it as one busy job (`video-translate`, progress + cancel): Whisper (`generateCaptions`,
14 words per line so whole sentences get translated) → Opus-MT in `ai/translate.worker.ts` (transformers.js, wasm,
q8, ~110 MB per pair, pinned revisions in `ai/translateRoute.ts`) → `addCaptions` (replaces existing captions, uses
the chosen caption look). Optional dub: every line read by a Piper voice of the target language (`synthesize` in
`lib/tts.ts`), sped up to ≤1.5× when it doesn't fit before the next line (`dubSpeed`), mixed into one WAV on an audio
track at 0 s; «Bajar la voz original» sets the other video/audio clips' volume ×0.2. One ⌘Z undoes dub + ducking.
- What Whisper heard is kept while Leo is open (`src/ai/heard.ts`, shared with the captions): another language is ready at once.
- **Android: native since 19 Dec** (Firefox Translations models, `cpp/words.h`; native-inventory.md, block 5); what follows is the web / computer way.
- Languages: es, en, fr, pt, it, de (the Piper voice languages). Direct pairs where Xenova has them, else through
  English. Portuguese has no pair: en-ROMANCE / ROMANCE-en. **Trap**: transformers.js' Marian tokenizer doesn't turn
  `>>pt_br<<` into its token (it got translated as text → Spanish-ish output), so the worker puts the token id in
  front by hand and calls `model.generate`.
- NLLB was ruled out (CC-BY-NC). `cancelTranscribe()` in `ai/captions.ts` kills the Whisper worker for cancel.
- Tested: unit test `tests/unit/translateRoute.test.ts`; es→en and en→pt translated in Node with the pinned models.

## «Igualar color» (colour match, Dec 2026)

- Math in `src/lib/colorMatch.ts`: Reinhard-style mean/std transfer in a linear (Y, B−Y, R−Y) space (cheap Lab
  stand-in the shader can invert exactly), per tonal zone (shadows / mids / highlights, smoothstep weights). Scales are
  clamped (Y 0.5–2, chroma 0.3–3) so noise doesn't blow up; empty zones copy a neighbour's shift.
- Stored as `adjust.match = { amount, s[9], d[9], ref }` — inside `adjust`, so it is persisted, undone, copied by
  «Aplicar a todos» / «Copiar ajustes» for free. The shader (`gl.ts`, `mAmt/mS/mD`) applies it first, before the other
  adjustments; `applyMatch()` is its CPU twin (keep them in sync; unit test `tests/unit/colorMatch.test.ts`).
- UI: `ColorMatchGroup` in `MediaInspector.tsx` (top of «Ajustar»). Reference = module-level clip id; targets = the
  selection if the clip is in it. Frames come from `loadSharpBase` (5 per video, 1 per photo). «Pegar ajustes» copies
  `adjust` + `lut`.

## Efectos IA: tiles with her photo, 4 more groups (24 Dec 2026)

- Photos: `AiEffectsTab` draws each tile on a 160 px copy of the photo the preview shows (`player.shownPhoto`), with
  the person map (`photoPersonMask`, else `cutout` at tile size once the segmenter is ready) and the faces
  (`photoFaces`; `facesFor` starts it only when the face model is ready, never a download). Until they are there the
  drawn sample tile shows (`aiFxThumb`); tiles are made one per frame and cached per photo for the session
  (`aiFxPhotoThumb`). Seen on the S22 for Cara; the people model downloads on the first tap, so Contorno / Clones…
  show the sample before that.
- `src/lib/aiEffectsMore.ts`: Fondo retrato, Movimiento, Luz y sombra, Arte en la persona (44 effects, canvas 2D,
  pixel passes at ≤ 640 px, no `ctx.filter`). Ideas from InShot's photo AI effects, behaviour only. Not native in
  video export.
- 24 Dec, later: the photo tiles use **Maquillaje's tile maker**, now shared in `src/lib/tileMaker.ts` (`renderTiles`,
  `jpegUrl`, `lastInput`, `tileJobs`; RetouchDialog imports it): first 5 of the shown group together under the same
  solid `progressCover` Maquillaje uses (≤ 1.3 s), the rest and the other groups only while nobody touches the screen
  (the old per-tile re-render + a 1.5 s timer made the panel drag slowly). Tiles are a crop around the face
  (`aiFxPhotoTile`, ~2.3 face heights, 128 × 160 from a 420 px copy): the whole photo put the face low. S22: the Cara
  tiles were there, centred, 0.3 s after the tap.
