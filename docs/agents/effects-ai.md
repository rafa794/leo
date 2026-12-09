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
- **Texturas 0.1.11**: 69 textures, all drawn by code in `lib/textures.ts` (`makeMore` holds the 0.1.11 ones: light
  leaks, rainbow, neon, string lights, stars, fireworks, blind / leaf shadows, storm, drops, petals, smoke, film burn,
  sepia, folded photo, VHS, papers, canvas, patterns, wood, marble, concrete, brick).
- **Testing AI pieces**: onnxruntime-web doesn't load in `vite` dev from a worktree; test on a build (`vite build` +
  `vite preview`), where `window.__orion` (localhost with a port only) exposes test helpers. A background browser tab
  throttles timers: MediaPipe / workers look "stuck" there.
