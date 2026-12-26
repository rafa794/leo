# Phone editor rules and donations



Phone editor (`src/mobile`, used for Android and any screen ≤ 820 px)
- Not a shrunken desktop: it follows the mobile editor pattern (CapCut-like *behaviour*, Leo's own look).
- Home screen → "Nuevo proyecto" opens the gallery and goes **straight to the timeline** with the clips added.
- Timeline: **playhead fixed in the middle**, the content scrolls under it (swipe = scrub, pinch = zoom),
  tap = select, `+` adds at the end, "+ Añadir audio / texto" lanes run **to the end of the timeline** (the end of
  whatever ends last).
- Bottom bar: general tools when nothing is selected; the selected clip's tools otherwise (each opens its panel as a
  bottom sheet via `MediaInspector only=… videoSub=…`). "Superposición" adds media **above** the main track.
- Controls row under the viewer: full screen, play, ◆ keyframe, undo / redo. Coffee button in the top bar.
- Viewer: drag to move, finger-sized corners, two-finger pinch to scale and twist to rotate.

Coffee / donations
- `AUTHOR.paypalMe` and `STRIPE_LINKS` in `src/config/author.ts`. Picking a coffee shows, at the same time, the
  dance video (`public/support/dance.webm`, full-screen thanks + confetti) on top and "¿Cómo quieres pagar?" below
  with **PayPal** (paypal.me/<name>/<amount>EUR) and **Tarjeta · Google Pay · Apple Pay** (the coffee's own Stripe
  Payment Link: 1 / 3 / 5 / 10 €; any other amount uses the "customer chooses" link). Nothing opens by itself.
  Don't show the dance before a coffee is picked (the maintainer doesn't want it to feel like spam).
- The Stripe links are shared with the other store apps (Rafa Store, Rootah, Easy Keysy): Leo's always end in
  `?client_reference_id=leo`, which tells Store Stats (private repo rafa794/store-stats) which app each coffee came from.
- Stripe Payment Links are public URLs (`https://buy.stripe.com/...`). **Never put Stripe keys** (`sk_`, `pk_`,
  `rk_`) in the repo. New amounts = new links created by the maintainer in dashboard.stripe.com/payment-links
  (tax collection off).
- **No Bizum**: Bizum has no payment links for individuals (only shops via Redsys), so it would require publishing
  the maintainer's phone number. **Never put his phone number in the repo, the app or the website.**

---

## Gift bows (Dec 2026)
`components/GiftBow.tsx`: a small bow on tool buttons that other editors charge for («Regalo: …» tooltip).
Tiers by developer effort: silver (classic Pro extras), pink (on-device AI), gold (Maquillaje, «Maquillar a mano»).
The id → tier map is `GIFTS` there (tool ids the toolbars already use); placed in the phone toolbars
(`MobileApp`), the photo rail list, `PhotoTools` and the makeup studio entries. Pref `giftBows` (Configuración,
«Mostrar lazos de regalo»), on by default. Metal colours are fixed on purpose (same in every theme).

## Welcome (Dec 2026)
`components/Welcome.tsx`: 3 slides shown once on a fresh install, before the language picker (LanguagePicker shows
it when no language is saved and `orion.welcomed` is unset): free for real · everything on your phone · the gift
bows' colour scale. Own animated SVG drawings, swipe / dots / «Saltar». Existing users never see it.

- **Confirm / cancel on phones (Rafa, Dec 2026)**: «Listo» / «Hecho» / «Crear» = a ✓ icon button, cancel = ✕. No big blue
  buttons with long labels, and as little text as possible on phone screens.

- **Panel height (Rafa, 9 dic 2026; photo editor changed 23 dic 2026)**: video-editor panels (`.m-sheet`, plus the
  transition picker `.tp`) open at **one height, `--sheet-h` (40vh) in `styles.css :root`**. **Photo-editor panels**
  (`.m-app.photo .m-sheet.dock`) are **as tall as their content, never more than `--sheet-h`**; only a panel whose body
  scrolls can be pulled up by its grip (to 70 %, `sheetLimits`); then the picture shrinks to a third of the screen and
  the panel covers its lower edge («like InShot»). Closing resets. Full-screen tools (Retrato, Maquillaje, Borrar, Quitar
  fondo, Pincel, Remodelar) keep their own docks: they are screens, not sheets.
- **One button, one slider (Rafa, 23 dic 2026)**: phone tool panels use `mobile/Tiles.tsx`: `Tile` (54 px box, 24 px
  icon, name under it; picked = a ring in `--hi`, never a colour wash), `TileRow` (centred, or `start` = slides sideways),
  `ToolSlider` (name left, value right, the shared `Range`). Tools with many sliders show tiles + ONE slider for the
  picked tile (Girar, Perspectiva, Ajustar). No small chips for tools, no stepper arrows or desktop wording («clic»,
  «⌘Z», «ratón») on phones (`.desk-only`, `.m-app .num-step`). Design source: the canvas «Leo · Propuesta de diseño
  móvil (foto)» (claude.ai artifact 1YputHRxqJsau8d61LWYCV).
- **Every photo tool panel follows the design canvas (Rafa, 26 dic 2026)** — «Leo · Propuesta de diseño móvil (foto)»
  (claude.ai artifact 1YputHRxqJsau8d61LWYCV, files `project/*.dc.html`). **Recortar was NOT the standard.** Head =
  tool buttons · centred title · ✓ (leaving keeps the work); ↶ ↷ float over the photo; full-width `ToolSlider`
  (name + value); `m-tile` buttons. Three panel kinds, pick one: (1) **one layer** (Lienzo, Girar): one slider + one
  tile row, panel low; (2) **many values, one layer** (Ajustar): tiles + ONE slider for the picked tile; (3) **several
  layers** («Panel largo», Ampliar con IA): small labelled blocks («Forma», «Espacio», «Ajuste fino»…), the panel grows
  and scrolls; Retrato / Maquillaje = sections first, then «✕ sección ✓». On phones `ToolHead` and `ToolTiles`
  (`components/ToolHead.tsx`) render this head / these tiles for every full-screen tool (Borrar, Remodelar, Pincel,
  Quitar fondo, Retrato), and `MobileCropBar` uses the same head (`.m-dock-head` in mobile.css).
  **One row, then drill in (Rafa 26 dic 2026, overrides the «tiles + slider always shown» kinds above):** a panel shows
  ONE row of tiles and nothing else, so the photo stays big. Tapping a tile opens its own panel («✕ name ✓»,
  `LayerHead` in `mobile/Tiles.tsx`, or `ToolHead`'s `layer` prop in full-screen tools) with its sliders; if it has more
  tiles, that is another level, and so on until a slider. ✕ / ✓ go one level back. Done: Ajustar (Retoques / each value /
  HSL → colour → 3 sliders), Remodelar, Borrar, Pincel, Girar, Perspectiva, Lienzo («Foto» tile), Marco, Texturas,
  Quitar fondo, Retrato (a tool → only its slider). Rows that apply a look start with «Ninguno» (Ø). Tile names break
  only at spaces (a long word widens its tile). **Pending: Maquillaje** — inside a category the «Más / Menos» button
  unfolds every option group (Estilo, Textura, Colores, Forma…); Rafa dislikes it: those groups should become one row
  of tiles, each opening its own panel. Mejorar stays one button (his 24 Dec decision).
  **Tile style D (Rafa 26 dic 2026)**: icon + name, no box; picked = white with an accent underline that grows from the
  centre in 0.15 s; every tile 74 px wide (equal gaps), names 11.5 px, broken only at spaces; thumbnail tiles keep a
  52 px picture with a white ring when picked. Looks in Maquillaje: Ninguno + categories first. Girar «90°»: a CSS turn
  of the preview canvas at once, taps add up, `turnPhoto(id, quarters)` bakes once 600 ms after the last tap (toast «Foto girada»).
- **Section tabs (Rafa, 9 dic 2026; phones AND computers)**: every row that switches sections / categories inside a
  panel is plain words with the open one in the accent colour and an **accent underline — never a box or a pill**.
  One rule, "Section tabs" at the end of `styles.css`, covers `.main-tabs` (1st level, thin baseline) and the 2nd level
  `.segmented`, `.subtabs`, `.set-tabs`, `.look-cats`, `.gp-tabs`, `.fs-tabs`, `.portrait-sections`, `.mk-seg`,
  `.mk-chips.mk-cats`, `.mk-chips.fs-cats`; the desktop side nav `.tp-nav-item` uses an accent line on the left.
  Use one of these classes for a new tab row and don't style its buttons yourself. **Pills (`.chip`, `.mk-chips`) are
  only for choosing options / filters** (speeds, formats, colours); `.te-seg`, `.set-seg`, `.seg`, `.cap-seg`,
  `.cap-scope` are option switches, not navigation, and keep their segmented look.

## iPhone (web version)
- No iOS app yet (needs Apple's paid account). On iPhone Leo is the web version (leoapp.dev/app); an iOS app would use
  the same WebKit engine anyway. `IosInstallHint` (phone home) asks Safari users to «Añadir a pantalla de inicio»
  (full screen, and Safari stops clearing saved projects).
- WebGPU on the web: the ~28 MB ONNX WebGPU wasm is left out of the site (Cloudflare 25 MiB), so `ortSession.ts` loads
  it from jsDelivr at the exact installed version (`VITE_ORT_VERSION`) when running on the published site. Safari has
  WebGPU from iOS 26. Not tried on a real iPhone.
- **Panel drag (24 Dec 2026)**: while the grip is dragged, `startSheetResize` moves the panel and `--dock-live` on the
  page itself; React's `sheetH` is set only on release (a state per move re-rendered the whole editor on every pixel).
  A photo's Efectos IA result is kept by `render.ts` (`fxKept`, preview only, not animated effects) and stretched while
  only its size changes, drawn again 250 ms after the last change.
- **Panel size, one rule for every phone panel** (.m-sheet photo + video, old .tp panels): `src/mobile/panelFit.ts` grows a panel to show all its content up to 60 % (writes `--fit-h`); a panel that still wouldn't fit (big catalog) stays at --sheet-h (40 %) and scrolls. Dragging a panel only CSS-scales the photo (html.sheet-drag, --live-scale in Preview.tsx), redraw once on release (25 Dec 2026).
