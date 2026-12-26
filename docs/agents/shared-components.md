# Shared components and homologous groups

His rule (26 Dec 2026, AGENTS.md «Reuse first»): change the shared parent so every homologous component gets it; ask
first listing them when unsure; report any component with its own specific code and let him decide. **Every decision
goes here** (date, what, why).

## Phone photo panels (all photo tools, phones)

Shared parents:
- `components/ToolHead.tsx` → `ToolHead` (head of full-screen tools: tool buttons · centred title · ✓, floating ↶ ↷;
  `layer` prop = «✕ name ✓» one level in) and `ToolTiles` (tile row → `m-tile` on phones).
- `mobile/Tiles.tsx` → `Tile`, `TileRow`, `ToolSlider`, `LayerHead` («✕ name ✓» inside a sheet; hides the sheet head).
- `mobile/mobile.css` → `.m-tile` (style D), `.m-dock-head`, `.m-tiles`.

Who uses them (26 Dec 2026): Ajustar, Girar, Perspectiva, Lienzo, Marco, Texturas, Recortar, Remodelar, Borrar, Pincel
(head + sliders), Quitar fondo, Retrato, Maquillaje (categories + Looks).

Still specific (reported, not decided yet — ask him):
- Pincel's brush row (`DrawDialog.tsx` `.doodle-brushes`): brush pictures, own buttons, not `Tile`.
- Retrato / Maquillaje section head (`SectionHead` in `RetouchDialog.tsx`): same look as `LayerHead` but its own
  component (it also handles undo of the section). Could become `LayerHead` + an undo option.
- Mejorar (`PhotoTools.tsx` `m-enhance`): one big button — **kept on purpose** (his decision, 24 Dec 2026).
- Desktop panels (`.tool-tiles`, `.portrait-items`, `.doodle-sliders`): the computer layout, not touched by the phone
  rules.

Decisions:
- 26 Dec 2026: every phone photo panel = «one row → drill in» + tile style D (phone-and-donations.md).
- 26 Dec 2026: Girar «90°» and «Voltear» share one quick on-screen animation (`quickTurn` in MobileApp.tsx: CSS turn /
  mirror of the preview canvas at once, taps add up, one bake 0.6 s after the last tap: flip first, then turn). Ángulo
  and Ampliar are sliders: no animation (his decision).
- 26 Dec 2026: Maquillaje (phones) — «Más / Menos» and «Estilos / Personalizar» removed. Shared `Drill` in
  MakeupOptions.tsx (every product): row 1 = A mano · Ninguno · styles (+ the product's extra settings as tiles that
  open one «✕ name ✓» panel), row 2 = colours. **Exception he allowed: Maquillaje may show two rows.** Desktop
  unchanged. Looks: Ninguno + categories → looks.
  One «Ninguno» per product: when row 1 has the styles (with their «Ninguno»), `Drill` puts `mk-row-onenone` on the
  colour row and CSS hides its `[data-color="none"]`. `Drill oneRow` (Lentillas + Purpurina, his call 26 Dec): their
  styles were only colours, so phones show ONE row = Ninguno + every colour (LENS holds the old styles' colours; eye
  thumbs per colour); intensity = the slider. A product with styles and no colours (Corrector) = `<Drill groups={[]}>`:
  the common row 1 (A mano · Ninguno · styles).
  Lentillas' colours (and its Ninguno) are drawn as `mk-tile` (eye thumb + `colorName`) inside the colour row, like
  every product's style tiles; `.retouch-colors .mk-tile span { min-width: 0 }` undoes the row's 120 px label width.
- 26 Dec 2026: `DockGrip` (mobile/Tiles.tsx) = the `.m-sheet` grip for full-screen tools (in `ToolHead` on phones and
  in Retrato / Maquillaje's dock): drag from the panel's own height up to 70 % of the screen.
- 26 Dec 2026, his criterion: **keep the shared style, but if it makes something less intuitive, make an exception and
  write it here.** Example: Retrato / Maquillaje's ↶ ↷ hung under the top bar over the face picker; now they float
  just above the panel like every tool (`.portrait-float … .tool-undo-float`, uses `--dock`).
- 26 Dec 2026: panel grips only where they do something (`useGripNeeded`), top = min(70 %, content), and a shorter
  level goes back to its own height (parent rule, in `DockGrip` and the `.m-sheet`).
