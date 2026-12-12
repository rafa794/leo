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

## Plan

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
