# Photo editor — maintainer's hand test, 23 Dec 2026 (S22)

Items from his walk through the phone photo tools. Mark each one ✅ here when done.

| # | Tool | Issue / request | Estado |
|---|---|---|---|
| 1 | All (undo / redo) | **One undo / redo for the whole project.** Same logic everywhere (main view, Lienzo, Borrar…), step by step back and forward, with a counter on top of how many steps back / forward. One single control, the nicer of the two (Borrar's or the main-view pill). In the main-view pill, pressing undo / redo shows a small square that sticks out and contrasts with the pill: it must look clean. He said "later, in its own session". | pending |
| 2 | Lienzo | Buttons too small. | pending (layout session) |
| 3 | Girar | Panel too tall for a single row of buttons. | pending (layout session «Integrar layout foto») |
| 4 | Perspectiva | Works; he doesn't like the buttons (layout session). | pending (layout session) |
| 5 | Tamaño | Shows pixels / density: not phone-friendly, makes little sense on a phone. **Remove it on the phone.** | pending |
| 6 | Niveles | He doesn't know what it does or whether anyone uses it; few options. Decide: explain, improve or hide. | pending (decide) |
| 7 | Cambiar color | Picking the colour from the photo must allow zooming (small colour areas); right now a pinch picks a colour immediately. The "replace colour" logic doesn't convince him (e.g. "turn what I pick on the face pink"). | pending |
| 8 | Pincel de ajuste | Unclear; no undo step by step; brush size not shown (only a slider); hard to see what is painted. Use the reusable brush-size pointer (asked for in Borrar too). | pending |
| 9 | Mejorar | **After Mejorar the photo is so heavy that dragging lags and Leo ran out of memory and closed.** The result must be visibly better but not 8K: same fluidity as before. Also: a before / after **vertical slider** (drag to compare), instead of the Comparar button; today Comparar after a zoom shows one side zoomed and the other not. Ideally Comparar frames the area where the improvement shows most (e.g. the face). | ✅ code (23 Dec): result ≤ 4096 px / 16 MP on phones (quick and AI; was up to 8192 px), photo-size GPU buffers released, unused pictures let go; S22 12 MP: memory flat over 4 Mejorar in a row (~0.77 GB), dragging 120 frames/s before and after, result on screen 0.6–1.4 s. Before / after divider in the Mejorar panel (on by itself after Mejorar, «Comparar» toggles it); the original follows the photo's position / size / turn, so both sides match. Face framing not done. Not tried by hand |
| 10 | Ajustar, Recortar, Buscar | Fine. | — |
