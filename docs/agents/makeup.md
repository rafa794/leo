# Retrato & Maquillaje

Retrato (face retouch) and the makeup kit (lib/makeup.ts, MakeupOptions.tsx, RetouchDialog.tsx, EyeArtStudio.tsx). Read AGENTS.md first.

- Retrato 0.1.11 (like InShot's portrait tools, `RetouchDialog`): sections Retoque IA (Automático = preset × amount,
  Granos = `acne` in `shadePixel` + the GLSL FINAL pass, Papada = a warp) · Rostro with Cabeza / Cara / Cejas / Ojos /
  Nariz / Labios tabs (each item one more landmark warp in `faceWarp`, `vertical` scale op for lip thickness) · Luz IA
  (`lib/portraitLight.ts`: Flash, Contraluz, Brillo del pelo = hair class of the selfie segmenter, `hairMask()`) ·
  Maquillaje. One slider for the picked item. Alinear dientes is NOT offered (needs generative AI).
  Faces found are shown as round thumbnails on the picture (`.face-pick`): one face → the photo opens whole and centred (tap the thumbnail to zoom onto it); several
  → pick one to retouch ONLY it and see it up close (`ZoomStage focus`), or «Todas». Applies to every Retrato tab.
- **Maquillaje kit 0.1.11** (`lib/makeup.ts`, options in `components/MakeupOptions.tsx`, Retrato › Maquillaje on both
  platforms): Looks (12 one-tap sets, slider = strength) · Base · Corrector · Contorno · Iluminador · Colorete ·
  Sombras (5 styles) · Delineado (11 styles: fino, gatuno, ala, gráfico, ahumado, caído, doble…) · Dibujar delineado ·
  Pestañas (6) · Labios (Mate / Satinado / Brillo) · Perfilador · Lentillas (iris 468–477) · Purpurina · Cejas · Pincel.
  Realism rules (keep them): product colours are LIT like the photo (`lightOf`: white balance from the cheeks ±15 % ×
  exposure), the skin lends its relief (pixel / blurred lightness → `pigment`), colour fades in deep shadow and
  highlights, lips are found by colour inside a band around the landmarks (redder than the skin ring around the mouth;
  falls back to the outline in dim light). Eye products live in EYE SPACE (`eyePoint`: u 0 inner … 1 outer, y = eye
  widths above the upper lid / below the lower one), so liner styles, lashes, eyeshadow and the user's drawn liner
  (`eyeArtStrokes`, drawn once on a template eye, `templateEye`) fit both eyes, mirrored. Liner never paints inside
  the eye (evenodd clip). Liner / lashes / drawn liner are canvas 2D vectors at output resolution; colour products a
  CPU pass on each face box (after the GL skin pass, before the Rostro warp). Pincel strokes (`paintStrokes`, picture
  0…1) are tinted the same way; its Borrador restores the pre-makeup picture. The old shader lipstick is gone.
  Tested on one low-res selfie only; tune on real photos.
  Colours are drawn as the product (`ProductSwatch`: powder pan, lipstick bullet, liner stroke, iris on the template
  eye for lenses); the template eye (`drawTemplateEye`) is a soft painted eye (crease, shaded eyeball, iris fibres,
  hair-by-hair brow, fine lashes) used by every style tile and «Dibujar delineado». Lashes: mascara on the REAL
  lashes first (pixel pass: darkest value in a tiny neighbourhood inside a band above the lid), drawn ones in clumps,
  fading to the tip, multiplied, softened.
  Style tiles (liner, lashes, eyeshadow) and lens swatches show the PHOTO'S OWN EYE with that style (a 16:9 crop round
  the bigger eye, rendered by the real engine; the drawn template eye only when there is no face). Every colour grid
  starts with «none» (amount 0); lip swatches show the chosen finish (mate / satinado / brillo). Lips stay inside the
  outline (narrow colour band, outline ×0.95 in height when the lips are skin-coloured, edge faded past it); the
  open-mouth hole is narrowed so the corners get painted; «Borde» (`lipSpread` −1…1) moves the line inside / over.
  Perfilador: styles (Perfilado, Por fuera, Degradado / ombré, Coreano, Difuminado — `lipLinerMask`), its own colour
  (A = the lipstick 40 % deeper), «Grosor»; tiles show her own lips. Lipsticks: ~60 shades in 7 families with filters.
  Labios has «Estilos» (36 ready-made, wearable-first lip looks, `LIP_STYLES`, on her own lips) | «Personalizar» (Textura · Colores ·
  Borde). Every product with a colour (Base, Corrector, Contorno, Iluminador, Colorete, Sombras, Delineado, Pestañas,
  Lentillas, Purpurina) has the same «Estilos | Personalizar» (`PRODUCT_STYLES` in makeup.ts: amount key + keys cleared + styles;
  tiles `ps:<item>:<id>` rendered on her face / eye / lips; «Ninguno» first; wrapper `MakeupOptions` → `MakeupCustom`). Product pages: back · «Intensidad» slider · options. Every colour has a makeup NAME (`lib/colorNames.ts`,
  nearest of ~80 named shades in CIE Lab): tooltip + «Color <name>» above the palette.
  «Dibujar delineado» / «Dibujar labios» draw on HER OWN eye / mouth (a zoomed crop, re-rendered live with everything
  applied); strokes are stored in eye space (`eyeSpace` = inverse of `eyePoint`, kinds liquid / pencil / smoky, both
  eyes mirrored or one) or mouth space (`mouthFrame`, fill = lipstick brush, line = pencil, painted through the
  tinted-paint pass). The drawn template eye remains only without a face.
  «Dibujar delineado» opens FULL SCREEN (`components/EyeArtStudio.tsx`) when her eye's thumbnail is tapped: the eye cut
  from the FULL picture (1120 px wide, ZoomStage zoom), tools in a column (computers) / below (phones), the other eye
  live in a corner (`pad.otherUrl`). Kinds `EyeArtKind`: liquid · pencil (grain tile) · gel (gloss streak) · smoky ·
  glitter (seeded sparkles) · smudge (blurs what was drawn before) · erase (partial). Strokes keep a width per point
  (`ws`: pen pressure, else speed) and liquid / gel taper at both ends (`strokeWidths`); all are drawn on one layer
  round the eye (`drawEyeArt`) so smudge / erase work, clipped out of the open eye. Stabiliser = "pen on a string"
  smoothing in the UI. Guides: a liner style's hard shapes as a dashed ghost; `traceScore` (cover 55 % + on it 45 %).
  Retrato layout on computers: Retoque IA / Rostro / Luz = one row per setting with its own slider; Maquillaje = an
  even 3-column product grid, each product opens its own page (‹ back, slider, styles, colours). Phones keep the
  one-slider + item strip pattern.
  Looks: 35 real styles in 5 categories (Diario, Glam, Tendencias, Noche, Atrevidos), each tile = the photo's own face
  (eyebrows → chin crop, 160 px) rendered with that look. Foundation's edge is the skin's COLOUR: a generous outline
  (`foreheadOval(f, 1)`, ×1.05) × a per-pixel `skinLike` map (vs the cheeks, softened), so it follows the hairline and
  the jaw by itself; blown-out shine inside the face counts as skin; coverage evens light / dark patches halfway and
  keeps little shine (foundation mattifies). The skin-smoothing mask reaches a bit higher too.
Studio (Dec 2026): header has a «✓ Listo» button (the maintainer asked for it here: the ✕ alone was unclear; both keep
the work). Tools are icon + name tiles (`KIND_ICONS`). «Ojos»: Los dos (espejo) | Cada ojo por separado (+ «Cambiar de
ojo» = `pad.swap`, RetouchDialog `artEye` flips which eye the pad shows; strokes get that eye's `side`). Guides are
tiles of HER eye (`pad.url`) with the style's outline (`pathOf`).
The user's drawn liner has NO eye clip (draw anywhere; the outline cut real lid areas). The AI sharpening of the big eye is optional («Nitidez IA» in the studio header, off by default).
Live stroke = photo: while drawing, the stroke is drawn piece by piece on canvases over the eye with the SAME maths as `drawEyeArt` (shared `ART_ALPHA` / `ART_BLUR` / `ART_WIDTH`, start-only taper, `glitterSeed`, `grainTile` as CSS mask at `artLayerOrigin`, colour lit by `faceLightOn` / `litCss`); blur / opacity / grain are CSS on the canvases. Keep both in sync when changing the engine.
Every makeup palette ends with the colours picked by hand for that product + a rainbow «+» (`components/ColourPicker.tsx`: own HSV square + hue bar + hex, saved per palette in localStorage `orion.colours.mk.<item>`, max 12). Lashes (`lashCurves`, Dec 2026 rewrite): fine foreshortened hairs with a curl, soft clumps, per-lash alpha `a`; lower lashes few, short, fine, faint.
«Dibujar labios» uses the SAME studio (`EyeArtStudio` with `lips`) and engine: the mouth is turned into a straight «eye»
(`mouthGeo`, eyePoint is affine on it) so `drawEyeArt` paints it. Products `LipArtKind` (Pintalabios, Labial mate, Gloss
= wet shine `ART_SHINE`, Perfilador = grain, Tinte, Purpurina, Difuminar, Borrador) share `ART_ALPHA / BLUR / WIDTH /
TAPER`. Studio lip strokes are stored in mouth-geo space (`isLipArt`); old projects' `k: 'fill' | 'line'` strokes stay in
mouth space and still go through the tinted-paint pass. Colours: lip palette + `CustomColours` store `mk.lipArt`.
