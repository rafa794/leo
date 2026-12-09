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

- **Tab rows (Rafa, 10 dic 2026)**: every phone tab row looks like the Texto panel — 1st level `.main-tabs` (words, active underlined), categories `.chips.look-cats` / `.subtabs` / `.fs-tabs` / `.gp-tabs` as plain words with the active one on a soft background (no outlined pills). One CSS block at the end of `styles.css` (`@media (max-width: 760px)`). Use these classes for new tab rows; `.chips` without `look-cats` is for option choices (speeds, formats), not tabs.
