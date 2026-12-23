# Photo editor — maintainer's hand test, 23 Dec 2026 (S22)

Items from his walk through the phone photo tools. Mark each one ✅ here when done.

| # | Tool | Issue / request | Estado |
|---|---|---|---|
| 1 | All (undo / redo) | **One undo / redo for the whole project.** Same logic everywhere (main view, Lienzo, Borrar…), step by step back and forward, with a counter on top of how many steps back / forward. One single control, the nicer of the two (Borrar's or the main-view pill). In the main-view pill, pressing undo / redo shows a small square that sticks out and contrasts with the pill: it must look clean. He said "later, in its own session". | pending |
<<<<<<< HEAD
| 2 | Lienzo | Buttons too small. | ✅ 23 Dec: 44 px buttons, «Tamaño» slider with its value, shapes as equal tiles (mobile/Tiles.tsx) |
| 3 | Girar | Panel too tall for a single row of buttons. | ✅ 23 Dec: photo panels are as tall as their content (Girar 165 px instead of 312) |
| 4 | Perspectiva | Works; he doesn't like the buttons (layout session). | ✅ 23 Dec: Enderezar · Vertical · Horizontal · Restablecer tiles + one slider |
| 5 | Tamaño | Shows pixels / density: not phone-friendly, makes little sense on a phone. **Remove it on the phone.** | ✅ 23 Dec: removed from the phone row (stays on computers) |
| 6 | Niveles | He doesn't know what it does or whether anyone uses it; few options. Decide: explain, improve or hide. | pending (decide) |
| 7 | Cambiar color | Picking the colour from the photo must allow zooming (small colour areas); right now a pinch picks a colour immediately. The "replace colour" logic doesn't convince him (e.g. "turn what I pick on the face pink"). | pending |
| 8 | Pincel de ajuste | Unclear; no undo step by step; brush size not shown (only a slider); hard to see what is painted. Use the reusable brush-size pointer (asked for in Borrar too). | pending |
=======
| 2 | Lienzo | Buttons too small. | pending (layout session) |
| 3 | Girar | Panel too tall for a single row of buttons. | pending (layout session «Integrar layout foto») |
| 4 | Perspectiva | Works; he doesn't like the buttons (layout session). | pending (layout session) |
| 5 | Tamaño | Shows pixels / density: not phone-friendly, makes little sense on a phone. **Remove it on the phone.** | ✅ hidden on the phone (computers keep it) |
| 6 | Niveles | He doesn't know what it does or whether anyone uses it; few options. Decide: explain, improve or hide. | ✅ hidden on the phone (his choice; Ajustar / Curvas cover it) |
| 7 | Cambiar color | Picking the colour from the photo must allow zooming (small colour areas); right now a pinch picks a colour immediately. The "replace colour" logic doesn't convince him (e.g. "turn what I pick on the face pink"). | ✅ code (2f69a61): tap an area (or «En toda la foto»), pinch zoom + loupe, Añadir / Quitar, natural hue; S22 23 Dec by script: tap + loupe, pinch 400 % then tap, undo OK; not tried by hand |
| 8 | Pincel de ajuste | Unclear; no undo step by step; brush size not shown (only a slider); hard to see what is painted. Use the reusable brush-size pointer (asked for in Borrar too). | ✅ code (2f69a61): pinch zoom, pink tint while painting, size ring + BrushSizePreview, ↶ ↷ per stroke; S22 23 Dec by script: tint while painting, undo / redo OK; not tried by hand |
>>>>>>> claude/elastic-morse-2ba7f3
| 9 | Mejorar | **After Mejorar the photo is so heavy that dragging lags and Leo ran out of memory and closed.** The result must be visibly better but not 8K: same fluidity as before. Also: a before / after **vertical slider** (drag to compare), instead of the Comparar button; today Comparar after a zoom shows one side zoomed and the other not. Ideally Comparar frames the area where the improvement shows most (e.g. the face). | pending (urgent: crash) |
| 10 | Ajustar, Recortar, Buscar | Fine. | — |
