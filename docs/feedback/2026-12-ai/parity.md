# Phone ↔ desktop parity (Dec 2026)

Rule: every feature works and is easy to find on both. Desktop fix: a new left-rail tab **«Herramientas IA»**
(`components/AiToolsPanel.tsx`) lists the phone clip tools and opens the same panel the phone sheet uses, on the
selected clip (hint if none). No logic duplicated.

| Feature | Phone | Desktop (before) | Gap → fix |
|---|---|---|---|
| Avatar que habla | bottom bar «Avatar» | Stickers → Avatar (buried) | ✅ Herramientas IA |
| Movimiento IA | clip bar | inspector only | ✅ Herramientas IA |
| Seguir cámara | clip bar (video) | inspector only | ✅ Herramientas IA |
| Iluminación | clip bar (video) | inspector only | ✅ Herramientas IA |
| Desenfoque de movimiento | Efectos | Efectos (inspector) | ✅ Herramientas IA → Efectos |
| Borrar objetos (vídeo/foto) | clip bar | inspector only | ✅ Herramientas IA (opens EraseDialog) |
| Quitar fondo | clip bar | inspector Vídeo → Fondo | ✅ Herramientas IA |
| Efectos IA | clip bar | inspector tab | ✅ Herramientas IA |
| Reencuadre | bottom bar | top-bar format menu | ✅ Herramientas IA |
| Curva de velocidad | clip bar | inspector | ✅ Herramientas IA |
| Voz / Mejorar voz / Silencios / Transcripción / Ritmo | clip bar (audio) | inspector Audio | ✅ Herramientas IA |
| Multimedia, Audio, Texto, Stickers, Subtítulos, Traductor, Transiciones | bottom bar | left rail | none |
| Filtros, Efectos, Ajustar, Animación, Máscara, Transformar, Velocidad, Volumen, Seguimiento | clip bar | inspector tabs | none (inspector is always visible) |
| Dividir, Duplicar, Eliminar, Copiar/Pegar, Congelar, Revertir, Extraer audio, Borrar antes/después, Desvincular | clip bar | timeline toolbar / context menu / shortcuts | none |
| Formato, Lienzo, Combinar | bottom bar | top bar / timeline menu | none |
| Photo tools (Recortar … Ampliar IA, Marco, Pincel) | photo bar | photo editor left rail | none; «Ampliar IA» stays photo-only by design |

Not verified in the running app (typecheck only). Photo-editor desktop rail was not re-audited tool by tool.
