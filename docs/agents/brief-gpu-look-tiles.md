# Brief: Maquillaje look tiles fully on the GPU (for GitHub Copilot or any agent)

Read first: `AGENTS.md` (rules), the Hand-over at the top of `docs/agents/native-inventory.md` (entries of 22 Dec).
Talk to the maintainer in Spanish; code, comments and commits in English. No push, one commit per step, no
`Co-Authored-By` lines. Typecheck after every change: `npx tsc --noEmit -p .` must be clean.

## Goal

Entering Maquillaje right after opening a photo: the first 5 look tiles (thumbnails of the makeup looks) must be on
screen **under the opening cover, in ≤ 1.5 s from the tap**, on a Galaxy S22, without freezing the page. Today
(commit 790b51c), entering 0.3 s after opening the photo: cover 1.6 s, tiles at **+3.3 s**. Entering at 1.5 s they are
already under the cover (made by the background prefetch).

## Where the time goes (CPU profile on the S22, 22 Dec)

The first tile is ~1.6 s "cold", all on the page's main thread:
- face masks: `buildFace` (`src/lib/makeup.ts` ~l.764) rasterises polygons from the 478 face points, then
  `blurRaster` (`src/lib/faceMesh.ts`) — since 790b51c the blurs run on WebGL2 (`src/lib/gpuBlur.ts`), but each blur
  still uploads and **reads back** a float texture (`readPixels`), so it is only ~1.5× faster;
- makeup maps / lighting: `makeupFacePixelsSteps` (`makeup.ts` ~l.1091), `boxBlur`, `faceLightOn`;
- pixel copies: `getImageData` / `drawImage` (~0.8 s in the profile), and `toDataURL` / blob for the tile image.

The makeup **colour pass** already has a WebGL2 path: `src/lib/makeupGL.ts` (`makeupPixelsGL`, `makeupPixelsJob`,
`drawPass`, `passTextures`, `warmMakeupGL`). It takes CPU-made maps as float textures (`upFloat`) and reads the result
back with `readPixels` (`makeupPixelsGL`, l.~298).

Tiles are made by `renderTiles` / `lookJobs` in `src/components/RetouchDialog.tsx` (shared cache `tileCache`, shared
in-flight jobs `tileJobs`, background prefetch `prefetchFaces`, timing log in `window.__orionNativeRetouch.tiles`:
`tile <id> made|shared|cache wait … make …`, `first 5 @… in …`).

## What to build

One GPU pipeline per tile with **no read-back until the final tile image**:
1. Upload the tile's crop of the photo once (texture). Tile size is small (eyebrows-to-chin crop): use it, not the
   full photo.
2. Rasterise the masks on the GPU: draw the face-mesh triangles / region polygons (lips, eyes, skin, brows, blush,
   under-eye…) into R8/R16F render targets, instead of the CPU raster in `buildFace`.
3. Blur them on the GPU in place (reuse the shader of `gpuBlur.ts`, but keep the result as a texture: no
   `readPixels`). Same maths as the CPU: clamped edges, N passes of a (2·rad+1) box per axis, rows then columns,
   rounding after each axis where the CPU stores to Uint8 (`blurRaster`: 3 passes + round; `boxBlur`: 2 passes, float).
4. Feed those textures straight into the existing makeup shader (`makeupGL.ts` `FS` / `drawPass`) instead of the
   CPU-made maps (`upFloat`).
5. Only the final RGBA tile is read (or drawn straight into a 2D canvas with `drawImage(glCanvas)` and turned into a
   blob URL with `toBlob`, async — never `toDataURL`).
6. Compile every shader when the photo opens (`prefetchFaces` already calls `warmGpuBlur()` / `warmMakeupGL()`):
   a cold compile cost ~0.7 s in the profile.
7. Keep the CPU path as the fallback (no WebGL2, no `EXT_color_buffer_float`, lost context, `localStorage
   orion.gpuTiles = '0'`). Write the reason with `noteEngine` like the other fallbacks.

Do not touch: the opening cover (`progressCover`, `COVER_MAX` = 1300 ms in RetouchDialog), the tile cache keys,
the order tiles appear in (first 5 together, then the rest only when the screen is idle).

## Must be identical

The GPU tile must look the same as the CPU tile. Add a check: for 3 looks (e.g. `nude`, `glam`, `bridal`) render both
paths for the test photo and compare: max difference ≤ 2/255 per channel, mean ≤ 0.5/255. Expose it as a debug hook
(like `window.__orionGpuBlur` in `gpuBlur.ts`) so it can be run on the phone.

## How to measure (Mac + S22 over wireless adb)

Harness folder: `~/Library/Application Support/Claude/side-session-notes/fotos-fluidas/`.
- Build + install a debuggable release with hidden source maps: `build3.sh` (set `S=` to a scratch folder,
  `SER=<phone ip:port>`). It restores `capacitor.config.json` afterwards; check `git status` that it did.
- Opening film: clear `leo.faces.v1` in localStorage, force-stop + start Leo, wait 7 s, then
  `WAIT=300 SER=… node mkfilm.mjs` (and once with `WAIT=1500`). Read the `tiles` count over time and the
  `first 5 … in …` line. Wait ~4 s after a localStorage change before force-stopping (the WebView writes it late).
- CPU profile of the opening: `mkprofopen.mjs` then `symprof.mjs` (point its `M=` at the maps folder of the build).
- Never uninstall the app. Put a time limit on phone commands.

Done = 5 tiles at ≤ +1.5 s with `WAIT=300` in two runs, identity check passing, typecheck clean, one commit per step,
and the Hand-over in `docs/agents/native-inventory.md` updated with what was measured (and what was not).
