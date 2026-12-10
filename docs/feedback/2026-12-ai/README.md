# Phone feedback on the new AI tools (Rafa, 10 Dec 2026)

Pending list, nothing fixed yet. Mark items ✅ here as they get done.

1. ✅ **Subtítulos panel is not mobile friendly** (done: language / model as chip rows, «Opciones avanzadas» as a fold row, the sheet ✓ generates)
   - «Idioma» is a native dropdown (opens Android's picker) → use an in-app list / tabs.
   - «Opciones avanzadas» is a desktop-style expanding block, and there's another dropdown under it.
   - «Generar subtítulos» is the big blue button at the bottom → use the sheet's ✓ (visible), like the avatar.
2. ✅ **Traductor de vídeo** (own tool: phone bar «Traductor» sheet run with ✓; desktop left tab «Traductor»; removed from Subtítulos): he couldn't find it inside Subtítulos. He wants it **as its own tool outside
   Subtítulos** (phone bottom bar), not hidden in another one.
3. ✅ **Gift bows** (`components/GiftBow.tsx`, `GIFTS`): add a bow (pink or white) to **Avatar**, **Silencios**,
   **Seguir cámara** and **Movimiento IA**.
4. ✅ **Iluminación panel** (picture buttons drawn by code in `lib/relightThumbs.ts`; one-line help; the panel no longer draws its own loader — the busy card is the only one)
   - The presets are plain fields that say nothing → small **picture buttons** showing how each light looks
     (made by us or free pictures).
   - The help text («Elige una luz…, busca la cara del clip una vez en tu dispositivo») needs a better layout.
   - Tapping a preset shows **two loaders at once**, stacked, at the same speed → must be one.

OK as they are (for now): «Borrar en vídeo» inside «Borrar objetos», «Ampliar IA» in the photo editor, «Avatar».

## Desktop (Mac app) — 10 Dec 2026 (only noted, not fixed yet)

5. ✅ **Multimedia: endless drag-select** (box and auto-scroll clamped to the content) — dragging a selection box over the imported videos keeps scrolling down
   forever. It must stop at the last item.
6. ✅ **Multimedia: remove the «copiar a la línea de tiempo» button** on each item (per-item «+» and the «Copiar» button gone; ⌘C and the right-click menu stay); adding to the timeline is press,
   drag and drop onto the timeline.
7. ✅ **Multimedia: «Orden de importación» dropdown** — its arrow overlaps the label text.
8. ✅ **Multimedia toolbar like CapCut** (`media-toolbar` in MediaPanel; webcam in `RecordVideoDialog.tsx`, added NSCameraUsageDescription): besides «Ordenar», add a **type filter** (Todos / Vídeo / Audio / Imagen),
   a **grid / list view toggle**, a **search box** (magnifier «Buscar») and a **«Grabar vídeo»** button (desktop at least).
9. ✅ **Timeline starting zoom** — it starts far too zoomed in. After adding clips, it should fit the whole content
   (all clips visible), at least ~1 h of range rather than a few seconds.
10. ✅ **Collapsed side panels have no handle** — dragging a side panel to 0 hides it with nothing showing it's there
    (both sides; the left one keeps its icons). Add a small hover handle / tab to reopen it.
11. ✅ **Timeline smoothness at 5K** — the timeline is often not fluid in the Mac app with 5K footage. It must stay
    smooth at 5K (and above if possible).
12. ✅ **Memory limits** — check that the WebView / Electron (and Android WebView) isn't capped to a small heap; use
    the memory available like a native app (e.g. V8 `--max-old-space-size`, Android `largeHeap`).
13. ✅ **«Ajustar timeline» button icon** — it is the same icon as the viewer's expand button. Use a different one
    (CapCut: a magnifier over a ruler / timeline). It should fit all clips to the timeline width (roughly, not exactly).

14. ✅ **«Igualar color» (color match between clips)** — pick a reference frame you like (e.g. a sunset clip) and
    apply its look to other clips (e.g. night clips): not copying the settings 1:1, but computing per-clip
    adjustments (exposure, white balance, contrast, saturation…) so the targets end up looking close to the
    reference. Free/local idea: match colour statistics (mean / spread per channel in Lab, or histogram matching)
    and turn them into the clip's regular adjustments or a generated LUT. Also a plain «Copiar / pegar ajustes» between clips.
    **Done (desktop, shared inspector)**: «Ajustes» tab → «Usar como referencia» / «Igualar a la referencia» (5 frames
    sampled per clip, per-zone stats transfer, stored as `adjust.match` with «Intensidad»), plus «Copiar / Pegar ajustes».
    Not tried on a real phone or with real footage yet.

15. ✅ **Desktop timeline: selected-clip frame** — the white frame isn't one piece: before reaching the grips there's a
    round blob / gap, so it doesn't read as a single frame. Copy the phone timeline's frame (grips outside the clip,
    one continuous outline).
16. ✅ **Desktop timeline: audio waveform** — the clips show chunky bars; use the phone's thin, nicer waveform.
17. ✅ **Desktop timeline: volume line drag** — dragging the volume line on a clip to 200 % needs a huge mouse move for a
    small change. The line must follow the pointer 1:1 (stay under the cursor while dragging).

18. ✅ **Inspector number fields: step buttons** (small ▲/▼ inside each field, ⇧ = ×10) — desktop inspector (Transformación: Escala, Posición, Girar…) only
    steps with the keyboard arrows. Add small ▲ / ▼ (or − / +) buttons to nudge the value one step.

Not now: a quick «add transition» button when no clip is selected (CapCut doesn't have it either).
