# Texts, stickers, music, voice

Texts, shapes, tracking, stickers, music library, text-to-speech / voice-over. Read AGENTS.md first.

- **Stickers 0.1.11**: + Fluent "Color" / "Flat" styles (derived from the 3D entries at load time, no catalog growth)
  and Blobmoji (`blobCatalog.json`, `scripts/stickers-blob.mjs`, entries point `r` to the emoji they draw): ~13,700.
- **Temas** (`lib/stickerTopics.ts`): ~47 CapCut-like themes, each a keyword RegExp over the catalog (`k`, `g`, name) and
  the drawn designs; no assets of their own. Noto `pop` is higher = more used (sort descending).
- **Stickers** (left panel): a store of ~4,500 free stickers in `stickerCatalog.json` (names / search words in 4
  languages from Unicode CLDR), each downloaded the first time it's used into Cache Storage `orion-stickers-v1` and
  then stored INSIDE the project. Noto (CC BY) and OpenMoji (CC BY-SA) set `media.credit` (listed with the project credits to copy into the description). "Mis
  stickers" = the user's own PNG / GIF / WebP (e.g. WhatsApp) kept in IndexedDB (`keptFiles`, keys `mine:<id>`).
  No copyrighted meme pictures are bundled and no Giphy / Tenor (they need keys / accounts and track searches).
  Illustrations (`illustrationCatalog.json`, `scripts/illustrations.mjs`): Open Peeps, Humaaans, Open Doodles, Kenney,
  game-icons.net, served by jsDelivr from third-party mirrors PINNED to a commit (Kenney's mirror is too big for
  jsDelivr's listing, so it falls back to raw.githubusercontent.com). Never unDraw / Icons8 / DrawKit (their licences
  forbid bundling) nor branded characters. Stickers drawn by code (`lib/stickerDesigns.ts`, "Diseños"): canvas 2D
  with the bundled fonts, white sticker border by dilation (`stickerOutline`); the media keeps `design = { id, text,
  colors }` and the inspector's "Sticker" group redraws it into a NEW media (debounced, one undo step per burst).
  Default texts are Spanish keys translated whole and re-split into the same number of lines.
- **Música** (Audio panel, `lib/music.ts` + `components/MusicLibrary.tsx`, like CapCut): ~8,500 free tracks in
  `musicCatalog.json` (`scripts/music.mjs`, one letter per source): i Kevin MacLeod / Incompetech, a Audionautix, j Josh
  Woodward (needs a browser User-Agent), e Jamendo CC BY / CC0 through **Openverse** (no key; anonymous quota 1,000
  requests/day, so every answer is cached in `.cache/openverse/`), w Wikimedia Commons classical recordings, x selected
  free artists + Musopen in the Internet Archive (item licence checked), o OpenGameArt (CC0 / CC BY). NOT ccMixter (its
  files are only served to its own pages: never fake its Referer), Scott Buckley (too slow), FMA (no public files /
  API), Pixabay / NCS / YouTube library (licences forbid redistribution). Plus a LIVE Internet Archive search.
  Licences: CC0 / PD / CC BY only — never NC, ND or BY-SA. The credit line goes into `media.credit`. Downloads go
  through the `__download` proxy (allow-list in vite.config.ts, electron/main.cjs, functions/app/__download.js — keep
  the three in sync) which sends a browser User-Agent.
  - **Search** (`filterMusic` / `scoreTrack`): ranked, whole words with Spanish / English plurals stemmed
    (trumpets = trumpet = trompeta via `CONCEPT_WORDS`), title > lead instrument > listed instrument > tags; every
    word must match. "Instrumento protagonista" (`filter.lead`) keeps only tracks where the instrument carries the
    piece. BPM search was dropped at the maintainer's request (the old "Ritmo" chips remain for sources that have BPM).
  - **Listened to by AI** (`scripts/music-analyze.mjs`, run on the developer's Mac, hours, resumable): 2 × 10 s of
    every track (long MP3s: only two byte-range slices are downloaded) → CLAP (LAION larger_clap_music_and_speech,
    Apache-2.0, Xenova ONNX, pinned revision) embeddings in `.cache/music-analysis.jsonl`; `tag` step z-scores text
    prompts across the catalog → `ld` (lead instruments), `so` (solo), `v` (vocals), `ai`, and writes
    `src/lib/musicEmbeds.bin` (int8). Kevin MacLeod's tags list EVERY instrument, that's why this exists.
  - **"Buscar con IA"** (✨ next to the search box): the phrase (Spanish words → English via `TO_EN`, the text model is
    English-only) → CLAP text embedding in `ai/musicSearch.worker.ts` (text half ~125 MB, downloaded once, transformers
    cache) → cosine against `musicEmbeds.bin`.
  - **Rows and listening (15 Dec 2026, his CapCut reference, checked on the S22)**: row = cover with play / pause on
    it (spinner while the host answers — incompetech takes ~5–6 s), title, «duración · autor», ★, +. Tapping a row
    selects it and plays it; the selected row opens `components/MusicWave.tsx`: needle fixed near the start, the
    waves move left while it plays, time over the start, drag = move through the song and play from there, tap =
    play / pause; licence / lead instrument / BPM / «Con voz» and «Descargar a Multimedia» moved under it.
    One player for music AND sound effects: `lib/libraryPreview.ts` (`usePreview` id + loading / playing / paused,
    `previewPlay(item, at)`, `previewToggle`, `previewStop`). Waveform = `previewPeaks`: the whole file is fetched
    with `fetchLibraryFile` (Android keeps it in `Cache/leo-music`, the browser the last 3 in memory, so «+» after
    listening doesn't download again) and measured by `media.ts computeWaveform` (~10 peaks/s); progress goes to every
    watcher of that url (rows re-mount: `asResult` makes a new object per render, depend on `item.url`). Covers: the
    real one for Internet Archive tracks (`archive.org/services/img/<identifier>`, ~180 px, catalog «x» + live
    search), a drawn one for the rest (category colours + bars seeded by the track id). Jamendo has covers but needs
    the album id / an API key: not done. S22: plays in 0.4–1.3 s (fast hosts) / ~5 s (incompetech); waveform ready
    in ~2 s on a fast host, ~30 s for a 5 MB incompetech file (the % shows meanwhile). `index.html` sends no Referer to
    other sites (audionautix answers 403 to one).
- **Texts** (0.1.7): fonts ship with the app (`public/fonts`, Latin subsets, regular + boldest weight, OFL / Apache,
  each with its LICENSE.txt; `scripts/fonts.mjs`). Nothing is loaded from Google Fonts (privacy + offline); the export
  waits for the fonts (`fontsReady`), the preview redraws when one arrives (`onFontLoaded`). Every text look is drawn by
  code in `lib/textDraw.ts` (canvas 2D, no images, no WebGL): stroke, glow ("Resplandor"), shadow, background, curve,
  letter / line spacing, rotation, 20 effects, 15 bubbles, entrance / exit / loop animations (per-letter ones too), and
  30 templates. All new `TextStyle` fields are optional: old projects look the same (`textAnims` maps the old
  `animation`). Tiles in the panels are rendered by the same code (`components/textThumbs.ts`), so they show exactly
  what you get. New texts arrive without animation (you see them while typing). Caption style AND animation edits go to
  every caption.
- **Text layout like CapCut** (0.1.8): the left "Texto" panel adds things (a sample text, an effect or a template each
  ADD a new text; it gets a side menu when ≥ 420 px wide, chips on phones; App widens it to 430 px on big screens); the
  right panel edits the selected text. "Agregar texto" adds a sample (`placeholder: true`) selected in the box: typing
  replaces it. Effects are presets (`TEXT_EFFECTS`: id, category, `algo` = how it's drawn, colours); templates
  (`TEXT_TEMPLATES`, ~70 in categories) may place Fluent stickers around the text (`style.deco`, loaded like fonts).
- **Text effects as layer recipes** (`lib/textRecipes.ts`, drawn by `drawRecipeLetters` / `drawRecipeBg` in
  `textDraw.ts`): ~60 families (3D block, long shadow, echo, neon tube, metallic, stripes, glitter, marker, slanted tag…)
  × palettes = ~460 effects (`r:<family>:<palette>` ids) on top of the 47 hand-made ones. Colours may follow the text's
  (`$c`, `$e`, `$s`, `±k` lighter / darker), so recolouring works. Names = family + palette, translated one by one
  (`effectLabel`). **Templates**: the 74 hand-made + generated ones (`PHRASES` × `LOOKS` per category in
  `textStyles.ts`, ≈ 36 per category, 16 categories incl. Intro y final, Ventas, Viajes, Comida, Deporte, Gaming);
  generated names are ids (`g:cat:i:k`), the tile label is `label`. Template stickers come from `public/stickers`.
- **Formas** (vector shapes, Stickers › Formas, `lib/shapes.ts`): a shape is a TEXT clip with `style.shape`
  (rect, ellipse, triangle, parallelogram, trapezoid, line, arrow, star, pentagon, hexagon, heart), so it gets
  position / scale / rotation / opacity, keyframes (`style.shape.w`, `.h`, `.weight`, `.radius`, `.slant`,
  `.strokeOpacity`, colours), animations ("Barrido" draws a line / arrow on), tracking, photo layers and the phone UI
  for free. Fill = `style.color`, outline = `style.strokeColor`; dashes, line ends (arrow, triangle, dot, round),
  rounded corners, shadow. Inspector: `ShapePanel` in `TextEditor.tsx` (Forma · Animación · Seguimiento).
- **Keyframes on texts**: `lib/keyframes.ts` works on any `KClip` (media and texts). Text keys are in the text's own
  seconds (`trimStart` = seconds cut off its start, set by splitting / trimming the left edge). Paths 'style.x',
  'style.scale', 'style.opacity', 'style.strokeWidth'… and COLOURS ('style.color', 'style.strokeColor'…: stored as
  0xRRGGBB, each channel interpolated). Unset optional settings have defaults in `DEFAULTS` (scale 1, opacity 1…),
  never 0. The viewer moves / scales texts through `setValues` (keyframe-aware). ◆ / K on a text = x, y, scale, rotation.
- **Seguimiento (tracking)**: texts and stickers / photos above the video. The box is drawn on the viewer at the
  playhead; the tracker follows the object on the COMPOSED picture (so crops, zooms and keyframes are included), at
  320 px / 30 fps (256 px / 15 fps for clips over 20 s), forwards and backwards from that frame (OpenCV median flow
  + template matching when the points get lost). The path is thinned (RDP, 0.0025, a key at least every 0.5 s) into
  normal position (and optional size) keyframes; `clip.track` remembers it. Background job (busy card, cancellable).
  With "Reconocer personas y objetos con IA" (on by default) every 2nd–3rd rendered frame also goes through MediaPipe's
  Object Detector (EfficientDet-Lite0, CPU, ~50 ms at 320 px, model downloaded once): `fuse()` in `ai/detector.ts`
  picks the detection under the box at the start and moves the point-tracker path onto that same thing in later frames
  (blended corrections) — it keeps following a person who turns around. Offline / no model: plain tracking.
- **Voz en off**: Audio panel › "Voz en off" (also Texto panel and the phone's bottom bar): text → Piper voice → an
  audio clip at the playhead, no text clip (`voiceOver()` in `lib/tts.ts`; shared voice picker in `TtsPanel.tsx`).
- **Texto a voz**: Piper voices (rhasspy/piper-voices on Hugging Face), only licences that allow any use (CC0, public
  domain, CC BY / BY-SA, Apache, Unlicense, CMU) — never NC ones. The phonemizer's wasm + espeak data (jsDelivr,
  @diffusionstudio/piper-wasm@1.0.0, checked by SHA-256) and each voice download once into Cache Storage
  `orion-voices-v1` (Configuración → Espacio counts / deletes it). The result is a WAV stored in the project
  (`generated`), on an audio track at the text's start; `text.tts` points to it (re-voicing replaces it).
  onnxruntime-web doesn't load its .wasm in `vite` dev when node_modules is a symlink (worktrees): test TTS on a build.
- Text previews (tiles) sit on `--text-stage` (dark in every theme), like the video they'll be drawn on.

### Voice-over recording (`lib/recordVoice.ts`)
- Android's MediaRecorder WebM/MP4 has no duration in its header: `<audio>.duration` is `Infinity`, which made an endless
  clip and crashed the app (item 11, Dec 2026). `stopRecording` decodes the blob (`decodeAudioData`) and imports a mono
  WAV (`wav()` from `lib/tts.ts`) instead; falls back to the raw blob and refuses non-finite durations.
- `useRecorder.saved` is the confirmation line shown in `RecordPanel` (VideoTools.tsx); `error` wins over it.
- `fromRecord` (project.ts) turns a non-finite media duration into 1 s so old broken projects still open.

## Subtitle templates, word by word, keywords (Dec 2026)

- **Templates**: `lib/captionStyles.ts` `CAPTION_TEMPLATES` has about 168 looks in 11 categories (`CAPTION_CATS`: Populares, Palabra a palabra,
  Una palabra, Caja, Neón, Minimal, Cómic, Elegante, Gaming, Retro, Manuscrito). They are made from our own font × palette families, and every look is
  plain `TextStyle` (no images). `base()` sets `karaoke` / `wordColors` / `effect` / `glow` back to off, so picking a template clears the previous look.
  The grid (`components/CaptionLooks.tsx` `CaptionTemplateGrid`, with `look-cats` tabs) is used in the Subtítulos panel and in the caption editor.
- **Word by word** (`TextStyle.karaoke = { mode, color, box? }`, drawn in `textDraw.ts` by `karaokeLayout`). Modes: color, pop, box (a block behind the word),
  bounce, fill (the words already said stay coloured), reveal (words appear as they are said), one (only the current word).
  - Timing: Whisper gives one time per caption, not per word. `activeWord` splits the caption's time between its words by length,
    so the timing is approximate and can drift a little on long words.
  - How it is drawn: the words that need a different look are hidden in the normal pass (an extra `chars` fx with alpha 0, which forces the per-letter path) and drawn again
    on top with plain fill + stroke. Because of that the active word loses the effect / recipe layers. It is turned off on curved text.
- **Keywords**: `TextStyle.wordColors` (word index → colour) is set per caption by `keywordIndex` (the longest meaningful word,
  or a number). It never spreads to the other captions (`updateClip` drops it from the shared style). **Emojis**: `emojiFor`
  adds one emoji at the end of the caption text, matching a ~30-entry word list with real word edges (accents work).
- **Edit all / only this one**: `useCaptionEdit.onlyThis` (in `store/editor.ts`) stops caption style edits from going to every caption.
  On phones, the caption text sheet opens on a new «Subtítulos» tab (`CaptionStylePanel`). On computers the panel sits above the text inspector.
- Tests: `tests/unit/captionStyles.test.ts`.

- **«Fuente con tu letra»** (Dec 2026): Texto → Fuente → chip «Mis fuentes» → «Crear con tu letra» (`components/MyFonts.tsx`,
  full-screen `components/HandFontEditor.tsx`, mounted once in `main.tsx`). Pure part in `lib/handFontCore.ts` (unit test
  `tests/unit/handFont.test.ts`): a cell bitmap is traced along pixel edges (outer shapes and holes get opposite
  windings), simplified + Chaikin-smoothed, and opentype.js builds a real TTF (EM 1000, baseline at 0.75 of the cell;
  guides cap 0.10 / x-height 0.32). Accents á é í ó ú ü (+ capitals) are composed from the base letter + the drawn ´ / ¨;
  í uses the i without its dot. 2–3 versions of a letter → a `liga` glyph for the doubled pair ("ll", "oo") drawn with two
  versions. `lib/handFont.ts`: drawn strokes are rasterised (round pen) and traced the same way; list in localStorage
  `orion.handFonts`, drawings + .ttf in IndexedDB `blobs` (`handfont:<id>`, `handfont:<id>:ttf`), registered with
  `FontFace` at start-up (`registerHandFonts`) so texts / effects / export use them like any font; missing characters
  fall back to sans-serif. Photo: `templateCanvas()` = A4 PNG with 4 black corner squares and 8×11 boxes;
  `readSheet()` finds the squares (Otsu + connected parts, no OpenCV), maps every box with a homography, keeps ink darker
  than 55 % of the paper and traces it. Checked in the browser (template round trip with a rotated "photo", drawn «A»
  in the built font); not tried with a real photo / on a phone yet.

## «Avatar que habla» (Dec 2026)

A 2D character drawn by Leo that moves its lips to a voice. No generative AI, no downloads, CPU-light.
- **Where**: Stickers → «Avatar que habla» (computers, first section; hidden in photo projects), phone bottom bar
  «Avatar», and with an avatar selected: inspector group «Avatar» / phone tool «Avatar» (same `components/AvatarPanel.tsx`).
  Tabs Personaje · Voz · Colores · Extras · Fondo · Gesto; a live babbling preview at the top.
- **Voice** (create mode): «Escribir» = `voiceOver()` (Piper, it now returns the new clip id) then the avatar;
  «Grabar» = the normal `RecordPanel`, and when `useRecorder.saved` changes the new recording (selected clip) gets an
  avatar; «Del proyecto» = any audio / video clip with sound on the timeline (`voiceClips()`).
- **Lip-sync** (`lib/lipSync.ts`, pure, `tests/unit/lipSync.test.ts`): 50 frames/s, 512-point FFT at ~16 kHz.
  The mouth opens once per **syllable** (peaks of smoothed loudness ≥ 90 ms apart with a dip between) and closes
  between them (a sin² bump from trough to trough, lips moving ~40 ms early); the first version followed raw loudness
  and looked arbitrary (Rafa, 10 Dec 2026). Shape per syllable: from the **text** when the voice was typed
  (`textSyllables`: the vowel → A / E / O / U, m b p v = lips shut at its start, f s z ch… = teeth; syllables are
  spread over the detected peaks in order), else from bands 150–900 / 900–2500 / 3500–7800 Hz (Rest, A, E, O, U, S).
  One byte per frame (viseme << 5 | open 0–31), base64 in `MediaItem.avatar.mouth` (+ `avatar.text`), retimed for the
  clip's speed. `mouthAt()` blends the two nearest frames. Mic / project clips have no text: Whisper could give it later.
- **Drawing** (`lib/avatars.ts`): 12 own characters (6 people with varied skin / hair, gato, perro, zorro, panda,
  robot, monstruo) in a 512 space, rendered at `AV_SIZE` 640. bg / body / head / front layers are cached per look; each
  frame only moves the head (sines of the clip time, a nod while talking) and draws eyes, brows and mouth. Blinks are at
  fixed moments of the clip time (`blinkAt`), so preview = scrub = export. Accessories, expressions and the 3 backgrounds
  are in the same file.
- **Timeline**: the media is an image (a poster PNG, `generated`) with `avatar` = look + mouth (saved by
  `lib/project.ts`). `player.ts` (`source`) and `exporter.ts` (`createPuller`) call `avatarFrame(spec, clipTime, slot)`
  (one canvas per slot) like animated stickers; export times aren't clamped to the media length (blinks go on). The
  avatar is on its own overlay track, lasts as long as its voice and is **linked** (`clip.link`) to that clip, so they
  move / cut / delete together. Look changes make a new media (debounced, one undo step per burst, `restyleAvatar`);
  «Sincronizar con este audio» re-listens (`resyncAvatar`), e.g. after trimming the voice.
- Limits: visemes come from the sound, not from words, so it's a cartoon approximation (good for narration, not for
  close-up realism). Not tried on a real phone yet (see the commit / hand-over for what was checked).
- **Phone layout (Rafa, 10 Dec 2026)**: no big «Crear avatar» button on phones — the sheet's ✓ makes it (`avatarDone`
  in `AvatarPanel.tsx`, called by MobileApp's sheet ✓: typed text → that voice, else the chosen / first clip with sound;
  with no voice yet it opens «Voz» and stays open). Voz sources, Extras, Fondo and Gesto are underlined tabs / picture
  tiles (no pills); the preview has no box behind it. The shared `VoicePicker` (TtsPanel) on phones = a row of round
  voice faces (tap = choose + hear), speed as tabs (Lenta · Normal · Rápida · Muy rápida), no licence text (computers keep it).

- Mac trap (Dec 2026): a full-screen overlay over the editor needs `.is-mac … { -webkit-app-region: no-drag }` and 86 px
  of left padding (traffic lights); the top bar's drag strip underneath swallows clicks (✕ / ✓ of «Crear con tu letra»).

### «Dibujar con el móvil» (handwriting font, Dec 2026)
Desktop (Electron) only: the «Dibujar con el móvil» tab button in `HandFontEditor.tsx` opens a QR dialog (`PhoneQr`).
`electron/handRemote.cjs` starts a plain HTTP server on the LAN (random port, random 128-bit token in the path) only
while the dialog is open; it serves `electron/handRemotePage.html` (self-contained pad, same letter order `ALL_CELLS`,
same 1.25 × 1 stroke format; the page now lives in `public/hand-remote.html`, Electron reads it from `dist/`) and forwards each `POST /cell` to the renderer (`orion:hand-remote-cell`), where
`applyRemoteCell` (`src/lib/handRemote.ts`) replaces version 1 of that letter. The phone posts after every stroke, so
the desktop updates live. Phone and computer must share the Wi-Fi; no relay, nothing leaves the network. Android hides
the button. **Web version**: `webHandRemote()` — the QR opens `/app/hand-remote.html?room=<128-bit hex>`, letters go
phone → computer over a WebRTC DataChannel (public STUN, no TURN; the phone shows a clear message if P2P fails). Only
the handshake goes through `functions/app/__signal.js` → Durable Object `Room` of `workers/hand-signal` (in-memory
relay, 2 peers max, nothing stored). Needs the worker deployed and the Pages binding `HAND_SIGNAL`; without it the
endpoint answers 503 and the dialog shows an error. QR:
`qrcode-generator` (MIT). Test: `tests/unit/handRemote.test.ts`. Not tried yet with a real phone.

- **Transcribir un archivo a texto** (24 Dec 2026, `components/TranscribeFile.tsx`, button at the bottom of the Subtítulos
  panel): pick any audio / video file → plain text in an editable box with «Copiar todo». Nothing goes on the timeline.
  Reuses `transcribe()` (native whisper.cpp on Android, web worker elsewhere), 10-min windows via `decodeAudioRange`,
  resampled to 16 kHz mono. One line per Whisper segment as `[m:ss] text`; «Traducir» (`translateLines`, keeps the times) and
  «Deshacer» (back to the text before a translation). Language defaults to Spanish; the web worker now always passes
  `task: 'transcribe'` (with «Detectar» it used to come out translated to English).
