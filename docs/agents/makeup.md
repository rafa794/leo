# Retrato & Maquillaje

Retrato (face retouch) and the makeup kit (lib/makeup.ts, MakeupOptions.tsx, RetouchDialog.tsx, EyeArtStudio.tsx). Read AGENTS.md first.

> **Product direction (maintainer, Dec 2026): hands-on is Leo's signature.** Other apps have built-in looks; Leo's
> difference is that the user can do it by hand. Every makeup product (lips, foundation, blush, contour, liner, shadow…)
> and every Remodelar / Rostro change must offer THREE ways, on phone and computer alike: (1) **by hand** — paint /
> drag directly on the face, as freely as a skilled user wants; (2) **built-in styles / looks**; (3) **just the
> slider**. Every list also has «Ninguno». New face / makeup features are not done until the by-hand way exists.
> These interactions are also the core of the promo videos (before / after reels for TikTok / Instagram).

- Retrato 0.1.11 (like InShot's portrait tools, `RetouchDialog`): sections Retoque IA (Automático = preset × amount,
  Granos = `acne` in `shadePixel` + the GLSL FINAL pass, Papada = a warp) · Rostro with Cabeza / Cara / Cejas / Ojos /
  Nariz / Labios tabs (each item one more landmark warp in `faceWarp`, `vertical` scale op for lip thickness) · Luz IA
  (`lib/portraitLight.ts`: Flash, Contraluz, Brillo del pelo = hair class of the selfie segmenter, `hairMask()`) ·
  Maquillaje. One slider for the picked item. Alinear dientes is NOT offered (needs generative AI).
  Faces found are shown as round thumbnails on the picture (`.face-pick`): one face → the photo opens whole and centred (tap the thumbnail to zoom onto it); several
  → pick one to retouch ONLY it and see it up close (`ZoomStage focus`), or «Todas». Applies to every Retrato tab.
- **Maquillaje kit 0.1.11** (`lib/makeup.ts`, options in `components/MakeupOptions.tsx`, Retrato › Maquillaje on both
  platforms): Looks (12 one-tap sets, slider = strength) · Base · Corrector · Contorno · Iluminador · Colorete ·
  Sombras (5 styles) · Delineado (11 styles: fino, gatuno, ala, gráfico, ahumado, caído, doble…) ·
  Pestañas (6) · Labios (Mate / Satinado / Brillo) · Perfilador · Lentillas (iris 468–477) · Purpurina · Cejas · Pincel,
  plus «Maquillar a mano» (the full-face studio, below; it replaced «Dibujar delineado» and «Dibujar labios», Dec 2026).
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
  Looks: 57 styles in 6 categories (Diario, Glam, Tendencias, Noche, Atrevidos, Artísticos), each tile = the photo's own face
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

**Phone layout (Dec 2026, maintainer's request: "see what you do")**: on phones Retrato is `.portrait-float` — the
photo fills the screen, the header and ONE dock (`.portrait-dock`: section tabs, slider, product row, the first row of
the product's options) float on it; «Más» expands the dock to every option (`.portrait-opts`), touching the photo
collapses it. `ZoomStage` gets `insets` (the head / dock heights, measured) so the picture fits and the face centres in
the uncovered part; with one face, phones open zoomed on it (fill 0.85). Computers are unchanged. The drawing studios
on phones keep the tools in a short strip (kinds, guides and colours as single scrolling rows).
**Two levels on phones (25 Dec 2026)**: Retrato shows the sections alone; a section opens under «✕ name ✓»
(`SectionHead` in `RetouchDialog.tsx`, back = undo, then leave). Maquillaje (only-makeup) does the same with its
categories: the row alone first, a category opens under «✕ category ✓» with only its slider and options (+ «Más»);
✕ restores what was there when entered. Rostro's part names (Cabeza, Cara…) sit centred above the part's first tool
(`.portrait-face-row`, every tile padded so the icons stay on one line).
**«Maquillar a mano» on phones, v2 (25 Dec 2026)**: same two levels (`.fs-v2` / `.fs-dock` in `FaceStudio.tsx`, only
when `useCompact()`; computers keep the old aside). Areas as `ToolTiles` (Base, Ojos, Cejas, Labios, Arte, Mezclar) +
the helpers as small chips (no panel over the photo); an area opens «‹ area», chips Tamaño / Producto / Estabilizador
over ONE slider, one row of colours, the area's tools. Tools named by what they do (Base, Contorno, Iluminador,
Difuminar; the brush stays in the full name). The photo sits above the dock (flex), never under it. Painting engine untouched.
**Guides v4 (25 Dec, done)**: the zone is a soft filled band the brush's width with a fine white edge (mask, widths / zk), no path lines, outline or words; picking an area / tool auto-zooms (ZoomStage `focus`, `.mk-studio-stage[data-autozoom]` 0.45 s transition): Base → face, Ojos / Cejas → one side, Labios → mouth; `ToolDemo` = the tool's icon along the zone, 3 × 1.7 s passes with fades (SMIL, `beginElement` after the zoom), hidden while painting. Checked on the S22 by screenshots (Ojos 267 %, Labios 221 %); the closer zoom margins after that NOT checked.
**Precision / fluidity pass (25 Dec, S22 by script, done)**: (1) `refineFace` (faceRetouch.ts) finds her face again once on a square crop (box × 1.8, 1024 px) of the full photo when the studio opens; the pad is cut again with those points (zones, demo, auto-zoom). Probe `window.__orionFsRefine` = { ms, moved (mean shift / face width), same }: 397 ms, 0.25 % of the face's width. At ~460–580 % the eye band and the brow's tail hug a bit better, lips about the same: the landmark model works on a ~256 px face inside, so more input pixels help little; a real gain would need another model (e.g. a dedicated iris / lip refiner). (2) Whole-photo pad fluidity, Base, 1.5 s adb swipe: at the auto zoom (184 %) ~90 redraws/s, lift → final 0.29–0.42 s; at 100 % 101–109 /s, 0.26–0.35 s, ~28 real-result renders per stroke (the «6 renders, 1.6 s» noted before was not reproduced): 2400 px cap kept. (3) Auto-zoom: Base 184 % (face), Ojos 461 % (one eye), Cejas 370 %, Labios 367 % (mouth), each framing its part. Script: area = tap the area name after «Volver a las áreas» + «Ver la foto entera», tool = `.mk-studio .portrait-item[title^=…]`.
**NEXT**: his try by hand.
Whole photo (25 Dec): the studio pad is now the WHOLE photo (was a 4:5 face crop, which cut it), the face at the old crop's resolution, ≤ 2400 px a side (`RetouchDialog.tsx` pad cut). Measured on the S22 (25 Dec): fluid, see the precision / fluidity pass above.
Live stroke quality (25 Dec, measured on the S22 by script): the real-result live preview (`realLive`, CPU 2D, same engine as the final) works on a CROP = what is on screen + 12 % (the skin test takes her tone from outside, the crop needs no cheeks), at the old budget (540² px on phones). Zoomed in (≥ ~2×) it is full pad resolution (k = 1): at 381–800 % live = lifted result, 3–4 ms a frame. Whole photo: k 0.49 as before (800² tried: 9 ms, ~47 renders/s vs 80+: fluidity first). The crop follows zoom / pan, maps made 400 ms after it settles (`warmSoon`); probe `window.__orionFsCrop`. Guides: widths and dashes divided by the zoom (`zk` = on-screen width / fit width; `non-scaling-stroke` does NOT hold under ZoomStage), checked on the S22 at 100 / 381 / 800 %. Not native (native-inventory I7).
Guides (25 Dec): thin lines always on top, also while painting (no light band: it washed out the paint); on phones none on the areas screen, and only the outline of the picked tool's area (`BP_PARTS`).
**Painting loupe** (`lib/loupe.ts`, installed in `main.tsx`): a finger / pen painting on any element marked
`data-loupe` shows a round ×2 view of what it covers in the opposite top corner (mouse: never). Mark new painting
surfaces with `data-loupe` (a bare ink canvas draws its siblings too; `data-loupe="off"` disables it).
Promo reel: `npm run promo:makeup -- photo.jpg` (`scripts/promo-makeup.mjs`; `PROMO_STAGE=photo` = just the look).

**Full-face studio «Maquillar a mano» (Dec 2026, `components/FaceStudio.tsx` + engine `lib/faceArt.ts`)** — ONE studio
for the whole face (replaced the eye / lip studios; `EyeArtStudio.tsx` is gone). Opened from Retrato › Maquillaje ›
«Maquillar a mano» (tapping the item opens the studio straight away; its page only has «Maquillar a mano» + «Tutorial») and from every product page's «Pintar a mano» button
(`ITEM_TOOL` in MakeupOptions: that product's tool in hand). The dialog cuts her face from the FULL picture (4:5,
≤ 1100 px, `FacePad`: landmarks in pad px, lit colour, `skinHex` = her cheeks' tone de-lit) and re-renders it on every
change while the studio / page is open.
- Tools (`StudioTool`): Esponja (base / corrector), Brocha de colorete, Brocha angular (contorno), Brocha abanico
  (iluminador), Brocha de sombras, Delineador / Kohl / Gel, Lápiz de cejas / Pomada, Barra / Pincel de labios /
  Perfilador / Gloss, Dedo (blend), Desmaquillante (erase bit by bit). Face tools are `FaceStroke`s in FACE SPACE
  (`faceSpace`: a −1…1 across, each half measured on its own so turned faces mirror right; b along the midline from
  between the eyes in face heights; `m` = mirrored, `s` = only on skin), stored in `faceArtStrokes` (opacity `faceArt`).
  Liner / lip tools are converted to the existing eye-space / mouth-geo strokes (`eyeArtStrokes` / `lipArtStrokes`,
  nearest eye; mirror = no `side`; lips mirrored as u → 1 − u) and drawn by `drawEyeArt` as before. Finger / remover
  also add smudge / erase strokes to the liner / lips where they pass.
- Engine (`drawFaceArt`, per face in `applyMakeup` after the pixel pass, before liner and lips): every tool paints into
  its product layer (base, contour, blush, glow, shadow, brow) with its own softness / opacity (`FACE_TOOL_LOOK`, shared
  with the live stroke), so passes build up; the angled brush has one crisp (lower) edge; the finger replaces what is
  under it with a blurred copy; the remover is destination-out. Each pass only touches its own box (brow styles are
  ~100 hairs). Then one pixel pass: base = `foundation()` (evens tone, keeps pores), contour = a darker cool shade
  (never lighter), blush = translucent tint keeping lightness, glow = screen + pearly sheen on high points (relief),
  shadow / brows = `pigment` with the skin's relief. Colours lit by the face's `light`. Layers ≤ 1400 px.
- «Solo en la piel» mask: face oval (forehead raised) minus eyes / brows / lips (lid tools keep the lid; brow tools keep
  the brows), × the skin's colour vs the cheeks (`skinLike`) outside the trusted centre, × (1 − hair) from the selfie
  model (`SkinHint`: hair map + the rect of the photo the canvas shows; passed through `renderRetouch(..., hint)`; the
  dialog loads it when the studio / page is open or a stroke uses it).
- Helpers (each can be turned off, saved in `orion.faceStudio.helpers`): Solo en la piel · Espejo · Zonas (soft band
  where the tool is usually used, `TOOL_ZONES` → `zonePaths(face, zone)` from landmarks) · Lupa (`data-loupe="off"`).
- Tutorial (the maintainer's "very important"): pick any look → `lookSteps(look.p, skinHex)` turns its recipe into
  steps in application order (base, corrector, contorno, iluminador, colorete, difuminar, sombras, delineado, cejas,
  perfilador, labios). The coach card says which tool to take (selected for you with the look's colour), animates the
  zones ON her face (pulsing band + dashed line + a dot moving along it), «Hecho» → next, «Saltar», ✕, and «Hazlo por
  mí» paints the step along its zones (brows: the natural brow style). New looks become tutorials by themselves.
- Brows («Cejas» in Maquillaje is now brow MAKEUP; «Definir» stays in Rostro › Cejas): `browMakeup` (intensity),
  `browStyle` (natural, arqueada, recta, gruesa, fina, laminada, degradada, definida — `BROW_STYLE` in faceArt),
  `browColor` (rubio, castaño claro / oscuro, negro, gris, taupe, caoba + «Otro color»). Drawn from her brow landmarks
  (`browLine`): a pomade fill along the reshaped brow (arch / flatten / thickness / tail / ombré) + seeded fine hairs
  (brushed up at the head, outwards along the brow; laminated = all up). Estilos | Personalizar like other products,
  tiles show her own brows (`ps:browMakeup:*`).
- Not done yet: the live stroke is not clipped by «Solo en la piel» (only the photo is); the promo script
  (`scripts/promo-makeup.mjs`) still drives the old eye studio and must be rewritten for this one.


**«Maquillar a mano» — precision pass (26 Dec 2026)**
- Rule: what you see while painting = what stays on lift. Hand-drawn lips use the same lipstick engine as the
  automatic one (web + native kind 5). Live lips run in WebGL2 (`lib/lipLiveGL.ts`, 1–2 ms a frame on the S22):
  the same GLSL, the relief from the shared box-blurred `lipLow` (makeup.ts), premultiplied soft edge (no rim),
  `preserveDrawingBuffer` so the loupe shows the paint. The 2D path stays as the fallback.
- Strokes: a new stroke merges into the layer with max-alpha (`eyeArtLayer`, scratch canvas, within the stroke box),
  so painting over earlier paint never darkens it (glitter excluded). Not yet checked on the S22.
- Zones: the lid shadow runs up to the brow (not checked on the S22).
- Guide demo: a «glass ghost» of each tool (`DEMO_TOOL` in FaceStudio: sponge, lipstick, brush, pencil, liner, gloss
  wand, finger; shape set 1, look B, his choice). Pace comes from the path length (~0.55 face widths/s), and the size
  stays ~90 css px on screen at any zoom (measured from the real scale every 150 ms). The lips guide may hide early (seen once).
- UI: phone «Exportar» is icon-only; loaders close only when really ready (15 s safety, AGENTS.md §4).

**«Maquillar a mano» — phone layout, light and live preview (Dec 2026)**
- Phone (≤ 820 px): the photo fills the screen above a short strip (tools in one row + «Brocha · Color ·
  Ayudas» tabs); each tab opens ONE translucent blurred panel over the photo's lower edge (max ~⅓ of the screen).
  Moving «Tamaño» draws the brush size on her face. The look picker is a short bottom sheet (looks in one sliding row).
  The coach card is compact at the top («Más consejos» folds the tips). The maintainer rejects anything that hides the
  preview on a phone: black panels, stacked option lists, long hint texts. UI text never says «Leo te…».
- «Hazlo por mí» paints the step, flashes the zones, shows «✓ Hecho: …» and goes to the next step.
- Light on the face products (`drawFaceArtSteps`): besides the fine relief (pores), a «volume» map (lightness at
  0.04·fw over 0.15·fw) and a smooth average 3D face (`faceDepth` / `faceNormal`, in face space) lit from a light
  direction read off the photo (cheeks / forehead / chin) — products are lighter on the lit side and the highlighter
  shines on the high points (nose tip, cheekbones). The sponge keeps her volume (`foundation(..., shape)`).
- «Su tono de piel» on a very fair skin: de-lit, red goes past 255 — scale the whole colour down (never clip one
  channel: the clipped swatch made the base greener and 6 % darker), and `foundation` keeps her lightness for shades
  within 12 % of the skin. The zone guides are a thin dashed line (white bands looked like grey base) and hide while
  painting.
- Live preview while painting (face tools except finger / remover): the REAL engine (`drawFaceArt` with a
  `FaceArtMemo`) on a ~540 px copy of the pad, only over the stroke's box, only painted pixels go over the sharp photo
  (alpha = coverage). The memo keeps the whole-canvas maps / masks / face light / a pool of SOFTWARE canvases
  (`willReadFrequently`: GPU read-backs were 80 ms a frame) and survives strokes (only its pixels refresh); it is
  primed ~350 ms after the studio opens with an invisible stroke. S22: 211 → ~33 ms a frame (UI ~60 fps, preview
  ~25 fps), first touch no longer 400 ms; preview vs final differ by ~3/255. `window.__orionFsLive` holds the last
  frame costs (CDP probe; a stroke script drove `Input.dispatchTouchEvent` on `.mk-studio-pad`).
- Lift → final (Dec 2026): a stroke that only ADDS face strokes (everything else in the params identical) is painted
  over the last pad render (`padStroke` in RetouchDialog: drawFaceArt + a full-size `FaceArtMemo` kept per pad, only
  the new strokes, alpha-composited) instead of `renderRetouch` on the whole pad; undo / sliders / looks take the full
  render. The memo is primed ~600 ms after a render with an invisible stroke. S22: lift → on screen 600 ms → ~110 ms
  (pad 550–640 → ~90 ms), first strokes too (870 / 360 → 135 / 114 ms): `primeHandLight` (makeup.ts) works out the
  face light at studio open (handLight only existed after a makeup render, so the 1st stroke fell back to a full render).
  Same engine as the live preview, so final ≈ preview. Probes: `window.__orionFsUp` (lift → pad shown),
  `window.__orionPadMs` (pad render). A quick stroke lands over liner / lips drawn earlier; 1.2 s after the
  finger rests, a sliced full render (`renderRetouchAsync`, dropped on touch / change) restores the real order.
- Opening the studio (Dec 2026): the first pad render and undo are sliced (`renderRetouchAsync`), with the face
  `AiLoader` (no number: nothing real to report) until `pad.pic` exists. Full renders for other strokes stay
  synchronous on purpose: the previous stroke's live line would vanish if a new one started meanwhile. Not measured
  on the S22 yet (was ~1 s frozen).
- «Solo en la piel»: the landmark-trusted core reaches the outer cheeks (|a| < 0.8…0.98); the colour test alone left
  shaded / warm cheek skin beside the hair unpainted. The selfie hair map only blocks where sure (0.5…0.85).
**Speed on phones (Dec 2026)** — keep these when touching Retrato:
- Retrato + makeup (~155 KB) are lazy: the app imports `components/RetouchLazy.tsx` (host + `openRetouch`), never
  `RetouchDialog` directly (that pulls it back into the start-up bundle). `openRetouch` queues until the dialog mounts.
- Slider drags (changes < 400 ms apart) redraw the preview from a half-size copy; the full 1280 px frame follows
  as soon as the finger lifts (never while a pointer is down). While the full-screen studio is open the photo under it is not redrawn.
- Style / look tiles go through `renderTiles`: wait while editing (`editUntil`), cached per face in `tileCache`
  (`ps:` / `lens:` tiles never depend on the colour; liner / lashes / shadow / lip-liner tiles key on it), state set in
  batches (~150 ms), not once per tile. The studio pad is encoded with `toBlob` (blob URL, old one revoked), not `toDataURL`.
- Leo Dev (dev server) was much slower everywhere than the bundled «Leo»; judge speed on the bundled app only.
- No `backdrop-filter` on anything floating over the live photo on phones (`.portrait-dock`, face-pick, zoom buttons): Android re-blurs it on every preview frame, which made sliders lag only on phones.
- Measured on a Galaxy S22 (CDP on a debuggable build, Dec 2026); keep these:
  - Lashes: all hairs multiplied onto ONE white layer round the eye, composited with one blur (per-stroke
    `ctx.filter` cost ~3 s per 2 s drag). Never put a canvas `filter` on many small draws.
  - `colourGL` reads back with `gl.readPixels` (only the masks' rect) into a CPU canvas; no `gl.getError()`. The
    colour result is cached per source canvas + `shadeParams`. Drawing a WebGL canvas into a 2D one and reading it
    back stalls ~200 ms on Android.
  - Canvases the engine reads are created with `willReadFrequently` (`copyCanvas`, preview / crop canvases).
  - Makeup masks are memoised (`maskMemo`, per face rect + settings; lips also per picture fingerprint), resampled
    once to the region (`upMemo`), and the photo-only maps (low frequencies, cheeks, skin map, mascara map) come
    from the photo BEFORE the skin pass (`ref`) and are cached (`pixelMemo`). `used` in RetouchDialog is memoised
    (the face-mask cache is keyed by the array).
  - Entering Maquillaje warms every product's data in the background (no loading screen). Taps and drags draw from
    the half-size copy first; full quality follows.
  - Tiles: small pictures (< 160k px) take the CPU colour pass (no GPU round trip); every tile of one face uses the
    SAME face array (`oneFace`), else the face-mask cache misses on every tile (35 rebuilds). Tiles appear together.
  - S22 numbers after all this: faces ~0.6 s after opening Retrato, 35 look tiles in ~0.3 s, drag frames 50–75 ms
    (half-size preview), full quality ~0.2 s after the finger lifts. Next step for 60 fps: the per-pixel makeup
    pass (`makeupFacePixels`) on the GPU.
  - The per-pixel pass now runs as a WebGL2 shader (`lib/makeupGL.ts`, a line-by-line port of the loop) for face rects
    > 40k px; tiles, tests and no-WebGL2 keep the CPU loop (`makeupDebug.forceCPU` forces it). Low frequencies + skin
    map, the masks and mascara map are RGBA32F / RG32F textures re-uploaded only when those (memoised) arrays change;
    per frame only the region's pixels go up and the face rect comes back with one readPixels from an RGBA8 FBO. The
    shimmer's random numbers are a per-cell texture filled with the CPU `hash` (GPU `sin()` isn't precise enough).
    Checked against the CPU loop on a synthetic face (all products, 3 lip finishes): max difference 1/255. When the
    GLSL changes, keep both in step. The lens mask is memoised too (it was rebuilt + resampled every frame, ~25 ms).
  - `applyMakeup(…, pixSrc)`: region pixels of unchanging canvases (colour-pass output, preview photos) are read once
    (`regionMemo`); on the S22 each 337×380 `getImageData` of a CPU canvas cost 2–23 ms during a drag.
  - S22 after the GPU pass: Labios slider drag ≈ 52 redraws/s, frames 13–16 ms on average (readPixels ~6 ms each).
  - Look-intensity slider (changes the smoothing too): mid-drag `renderRetouch(…, lagMs = 100)` lets the skin colour
    pass be up to 100 ms old (makeup still every frame); the frame after the finger lifts is exact. S22: ~30 → 20–30 ms
    frames, a ~45 ms one every ~100 ms (the catch-up). The rest is the makeup readPixels waiting for the GPU (10–15 ms
    with a whole look on); an async readback (PBO + fence) would be the next step.
  - Opening Retrato: `RetouchLazy` finds the photo's faces in the background ~1.5 s after a photo is open in the photo
    editor (`prefetchFaces`, only if the face model is already downloaded) and the dialog takes them, so no «Buscando
    caras…». The shader is compiled then too (`warmMakeupGL`, the first compile blocked ~0.4 s). Look tiles start as
    soon as the faces are known (any tab), are JPEG blob URLs via `toBlob` (toDataURL ~12 ms each on the main thread)
    and live in a module `tileStore` (keys carry clip + media id), so reopening shows them at once. S22: Maquillaje
    shows the 35 tiles ~50 ms after the tap. Running the makeup warm-up at Retrato opening instead of on entering
    Maquillaje was tried: 0.5–0.6 s freezes in Retoque — keep it on entering Maquillaje (~0.24 s there).
  - The prefetch (one face) also makes the 35 look tiles (`lookJobs`, same keys as the dialog, ~75 ms each on the S22)
    and warms the makeup data at the dialog's two preview sizes (`WARM_ALL`); `used` is `oneFace(face)` so the
    face-mask cache is shared. Measure by entering through the photo rail's «Maquillaje» button (opens Retrato straight
    in that tab): S22 tiles at ~0.47 s after the tap, one ~0.57 s hitch on the first opening (0.25 s when reopening).

**Zone guides as a blueprint (Ayudas › Zonas, Dec 2026)** — `faceBlueprint(f)` (faceArt.ts) gives a fine wireframe
of her own face from the face model's points (outline, eyes, brows, nose, lips, centre line), drawn in on entry
(`pathLength=1` dash animation). Each zone is a soft band the brush's width (`.fs-zone-area`, blurred, screen blend),
a fine dotted line, nodes at its ends and a small uppercase label (`ZONE_LABEL`). All of it fades while painting.
Fixed colours there are on purpose (overlay on the photo).
- Studio tools on phones: two levels (`openGroup` in FaceStudio): the categories of `STUDIO_GROUPS` (Cara, Ojos,
  Cejas, Labios, Mezclar; each shows the icon of its current / last tool), then that category's tools with a «‹»
  back chip. Opening a category picks its last used tool (`lastIn`). Desktop keeps all groups with their titles.

**Face art: Salpicado, Pintura, Cristales + 22 looks (Dec 2026)**
- Three new `FaceTool`s (studio group «Arte»): `splatter` (loose specks of pigment, seeded per stroke so the live
  stroke and the photo match; mixed colours), `paint` (opaque colour; `c` = `'#a,#b,#c'` = a gradient from the stroke's
  start to its end — neon rainbow, sunset) and `gems` (rhinestones spaced along the stroke, own shading + catchlight +
  star glints, tiny sparkles; never clipped, so they go in the hair too). A colour LIST in `FaceStroke.c` is how art
  tools take several colours; palettes in `STUDIO_PALETTES`, swatches show lists as a gradient (`chipBg`).
- Engine (`drawFaceArtSteps`): channels `paint` (splatter + paint, after the brows: coloured brows are part of those
  looks; pixel pass keeps the colour — `pigment()` greyed it — with a little relief) and `gem` (straight composite,
  light only). Mask for paint / splatter with «Solo en la piel» = `lid` (off the eyes and lips, on lids and brows).
  Random numbers: `rnd(seed, i, k)` (Math.imul hash; the plain float version gave specks in rows).
- Looks carry art as `art` (amount, scaled by the look slider) + `artStyle` (id in `ART_STYLES`, faceArt.ts): each
  part = tool, colour(s), width, polylines on HER face (`eyeArt` / `eyeDots` / `eyeSpots` in eye space, `hairline`,
  `zoneArt`) and coach text. `artPartStrokes(f, part)` turns a part into studio strokes: the look draws exactly what
  «Hazlo por mí» paints. Don't call makeup.ts helpers (tUp…) at module level in faceArt.ts: the two modules import
  each other (TDZ crash).
- `lookSteps`: art steps after the liner (paint / splatter), lip-line pigment after the lipstick, gems last; the brow
  step uses the look's `browStyle` / `browColor` (pomade for soft / thick / laminated) and «Hazlo por mí» applies that
  style. `LOOK_KEYS` now also clears brows, lip-liner colour / style and art.
- New looks (neutral names): Glam esculpido, Ahumado marrón glam, Nude 90s perfilado, Novia luminosa, Ojo de gato,
  Cut-crease, Cobre con cristales, Draping de colorete, Pecas y rubor, Piel de nube, Párpado cromado + «Artísticos»:
  Neón arcoíris, Salpicado de color, Polvo de color, Ala gráfica negra, Rojo con pigmento, Lágrimas de cristal, Brillos
  en el pelo, Doble rabillo neón, Lagrimal azul, Neón bajo el ojo, Pintura atardecer. Checked on a front-facing photo
  in the browser (not on turned faces).
- 57 look tiles now (22 more in the prefetch, ~75 ms each on the S22).

**Brows rewritten (Dec 2026, maintainer: "the style is one thing, painting on them another")** — `faceArt.ts`
- SHAPE = her own hairs moved (`warpBrows`, before any makeup, not in the studio's live memo path): `shapedBrow` gives
  the style's line (arch / flat / tail / thickness `kk`, scaled by `min(1, amount / 0.6)`); each pixel near the new
  brow comes from the same place along / across her brow (across ÷ kk), the move fades out with distance (shorter on
  the eye's side), never inside an ellipse round the eye, and to 0 at the work box's rim (a hard cut showed as a seam).
  Smooth field on a 1–3 px grid + LUT arcs (`arcOf`): ~0.4 s → ~0.1 s at 1400 px on the Mac. A per-pixel colour blend
  of "warped vs original" ghosted the old brow: keep it a pure move.
- MAKEUP = channel `brow` in the pixel pass: hairs (darker than the big-scale skin light `vb`) are dyed keeping their
  texture; the skin between them gets powder / pencil (`pigment`). `browPasses` = a soft fill along the new shape +
  faint gap-filling strokes (no more grey drawn hairs on top). Studio «Lápiz» / «Pomada» use the same channel.
- COLOUR: `browColor` '' = hers (`browColourOf`: darkest 35 % along both brows, light taken out, a bit deeper and
  warmer), `browTone` −1…1 darker / lighter (slider «Tono» in Cejas › Personalizar when no colour is picked). Looks and
  styles only set a colour for fantasy / named colours (Rubia, Negra, Gris, Polvo de color's pink).
- «Definir» (Rostro, `brows`) is now the natural style with her colour (the colour shader's brow darkening is off:
  `brows: 0` in `shadeParams`). The Maquillaje › Cejas item and «Definir» use an eyebrow icon (`BrowIcon`, lucide has none).
- The «Kardashian»-type look is «Glam esculpido» (neutral name on purpose).


- **Retrato on phones (25 Dec 2026, his decision)**: two levels. First only the 5 sections (Retoque IA, Rostro, Luz,
  Maquillaje, Remodelar) as icon tiles; tapping one shows «✕ name ✓» (`portrait-sechead`) and only that section's tools.
  ✓ = back to the sections, ✕ = back and restore the state from when it was entered (one undo step). Rostro has no part
  tabs: all parts in one row, a separator + small label per part (`data-part`); the part follows the picked tool. The
  slider shows only once a tool is picked. Back button inside a section: undo, then back to the sections (`SectionBack`).
  Opened for a given section (tab ≠ 'auto') it starts inside it. Computers unchanged.

## Retrato «Automático» on the S22 (25 Dec 2026)

- Slow drag (272 ms a frame, 0 native frames) was NOT the warp grid: Automático's light lips / blush cover a region
  < 40 000 px, `makeupFacePixelsSteps` kept such regions on the CPU (~290 ms a frame) and `makeupInputs` returned null,
  so the whole frame fell back to the web. Now, when the native picture collects the pass (`collectPass`), any
  non-empty region goes to it. After: 9.6 ms avg / 20 ms p95, 68 native frames in 5 s, no long tasks.
- Left per frame: `fieldFor` ~10.6 ms + warp grid send ~10.9 ms (the shape values change with the amount). Fine for
  now; if it ever matters, build the grid once at 100 % and scale it on the GPU by the amount.
- Measure: `node scripts/perf.mjs --serial <id> --only retrato --no-fail` (debuggable build); it prints the per-part
  split (`window.__orionRetouchParts`) and native stats for the Automático drag.

## Purpurina and checking products on the phone (26 Dec 2026)
- Purpurina = sparkles on the shadow / highlight / gloss masks (`P.sm` in makeup.ts, the same code in `MAKEUP_FS`,
  which the native picture uses too). It is a slider / style product: no painting needed. With no Sombras it goes on
  the lids (the `lid` band) and the highlight zones. It was drawn but invisible on the S22 (94 px changed at 90 %):
  cell 0.007 fw, 7 % of cells, 3.5 % sheen. Now cell 0.011 fw (min 4 px), 16 % of cells, dots ×1.2 bigger, 16 % sheen.
- Checking a product by pixel diff on the phone: tap «Ninguno» first and wait (the project autosaves, so the photo
  may already carry it), and wait ~7 s after a tap; the picture also re-frames when a panel opens. A contact sheet of
  «Ninguno» vs a strong style per product (crop of the face) was quicker and more reliable than diff numbers.
- Retrato/Maquillaje picture: `window.__orionNativeRetouch` (frames, err) and `__orionRetouchCompare()` (native vs
  web, max 0 = identical) tell native bugs from shared ones; `localStorage['orion.nativeRetouch']='0'` forces web.
- Every product's «A mano» is a shortcut (his rule, 26 Dec 2026): `FaceStudio` opens with `openGroup` = the category of `startTool` (tool picked), never the list of categories. «Maquillar a mano» itself (no tool) still opens the list. Purpurina's «A mano» = «Cristales y brillos» (`gems`).
- Before judging a phone check, confirm the installed APK is yours: another session may install over it (26 Dec 2026: an old build replaced ours). `adb shell dumpsys package app.orion.editor | grep lastUpdateTime`, or pull base.apk and compare `public/assets/index-*.js` with dist/.
