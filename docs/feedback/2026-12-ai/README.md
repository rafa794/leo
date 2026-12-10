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
