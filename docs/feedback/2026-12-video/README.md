# Editor de vídeo (móvil): fallos y peticiones — 9 dic 2026

Capturas en `shots/` (1 = timeline de Leo; 2–6, 11, 16, 17 = Leo; 7–10 y 12–15 = CapCut de referencia).
Regla general: **los paneles del móvil son los de ordenador encogidos**. El móvil necesita su propio estándar
(paneles abajo, redimensionables arrastrando, contenido primero, sin textos largos). **Ningún scroll visible**, ni
horizontal ni vertical, en la app de móvil.

## A. Línea de tiempo
1. **Vínculo audio-vídeo**: hoy no se puede borrar el audio sin borrar el vídeo. Por defecto **desvinculado**
   (mover / quitar / cambiar el audio libremente); opción para vincular. Ordenador: más adelante.
2. **Interruptor tipo CapCut** bajo el visor: textos, stickers, efectos… se mueven / borran con el clip de la pista
   principal (on/off). Puede ir junto al de audio.
3. **Marco del clip seleccionado** poco pro: esquina derecha redondeada, el borde no continúa hacia el marco.
   Marco continuo y limpio.
4. **Miniaturas de la timeline** de baja calidad (CapCut mucho mejor).
5. **Audio extraído** sin ondas ni nivel de volumen en la app.
6. **Clip combinado en móvil**: no hay selección múltiple (mantener pulsado = reordenar). Hace falta un modo
   selección + «Crear clip combinado».
7. **Zoom inicial**: ~5 s visibles → ~10 s.
8. **A la izquierda de la pista principal**: botón **Portada** (cover) y acceso directo a **quitar silencios**
   («AI clipper» de CapCut: verificar qué hace).
9. **Iconos** en las filas «Añadir audio» / «Añadir texto» (nota musical y T), como CapCut.
10. Botón de transición entre clips: ya está, se deja.

## B. Fallos
11. **Voz en off (grave)**: la app se cierra al abrirla / al guardar. Tras grabar y parar no sale «este es tu audio»
    ni se añade a la línea de tiempo. ¿Memoria o error al guardar?
12. **Subtítulos con acento**: el modelo rápido entiende mal; el bueno tarda muchísimo en móvil. Buscar otra solución
    (más adelante).
13. **Reencuadre**: comprobar que funciona de verdad.
14. **Quitar silencios**: comprobar que funciona.

## A2. Más de la línea de tiempo
25. **Rendimiento de la vista previa / scrubbing**: con un vídeo de 43 s y baja calidad va bien; con uno de **21 min en
    4K** va mal al principio, lejos de 60 fps, y peor con la timeline alejada (~1 min visible) arrastrando medio rápido.
    Debe ser **fluida sea cual sea la calidad** (proxy / vista previa de baja resolución, cacheada y guardada para
    no rehacerla). Revisar si lo ya hecho en ordenador se aplica también en móvil. Medir con `npm run perf`
    (`docs/agents/performance.md`).
26. **Filas «Añadir audio» / «Añadir texto»**: el texto está fijo (posición absoluta) y no se mueve al arrastrar la
    timeline, da sensación de que no se mueve. Debe ir **pegado al inicio de la timeline** y desplazarse con ella.
27. **Texto → Tuyos** (captura 17): pestañas dentro de pestañas («Favoritos / Mis estilos») y una frase explicativa en
    un panel casi vacío: muy de ordenador. Integrarlo en el panel móvil nuevo.
28. **Portada como CapCut**: cualquier fotograma de la pista principal o una foto del dispositivo, a cualquier tamaño;
    luego texto, stickers y fotos con la lógica del editor de fotos. Se guarda en el proyecto + «Guardar portada».
29. **Editor normal sin redimensionar**: sin asa; la timeline mide lo justo (principal + audio + texto + un margen).
30. Quitar el aviso «Formato del vídeo original: W×H» al abrir el primer vídeo.

## C. Paneles (rehacer para móvil)
15. **Filtros**: miniaturas de muy baja calidad; muy pocos (~5 por categoría), ninguno chulo. Muchos más y con calidad.
16. **Efectos**: miniaturas malas, no se ve qué hacen. Cantidad suficiente; falta **vista previa animada nítida**
    (solo los visibles y los de alrededor).
17. **Texto**: opciones abajo, no caja grande en medio ni explicación de ordenador. «Añadir texto» → texto puesto ya en
    la timeline + pestaña **Plantillas** abierta. Panel **redimensionable arrastrando** (mín / máx).
18. **Plantillas de texto**: muchas más (sección tipo Tendencias); **animadas** las visibles a la vez; carga perezosa al
    bajar con indicador propio; **liberar memoria** de las que salen de pantalla.
19. **Stickers**: igual que texto — abre directamente en una categoría tipo «Populares», stickers **animados**, panel
    redimensionable, carga al bajar. Más variedad: memes, gatitos, no solo emojis.
20. **Subtítulos**: demasiado texto («usará Rápido ≈80 MB, falla con acentos…»). Estilo CapCut: filas compactas
    (Generar desde · Idioma · Plantillas en fila con vista previa · Opciones avanzadas plegadas) + botón Generar.
21. **Formato**: botones poco pro / poco de móvil; hay scroll vertical a la derecha (prohibido).
22. **Reencuadre**: solo 3 opciones, mucho espacio vacío, se ve pobre.
23. **Quitar silencios**: los deslizadores (sensibilidad, pausa mínima, margen) no los entiende nadie. En móvil
    **automático** (lo decide la IA); los ajustes finos a Configuración / ordenador.
24. **Multimedia**: se ve de ordenador (caja «Importar» punteada, botones «Añadir a la línea de tiempo / Copiar»).
    Rehacer al estilo móvil.

## Infraestructura común
- Una sola **rejilla de vistas previas animadas** con carga perezosa + liberación al salir de pantalla, para filtros,
  efectos, plantillas de texto y stickers (15, 16, 18, 19).
- Un solo **panel inferior redimensionable** (asa para arrastrar, mín / máx) para todos los paneles del móvil.

## Decisiones del maintainer (preguntas tipo test, 9 dic 2026)
- **Orden**: primero fallos + línea de tiempo (A, B, 25, 26); después los paneles (C).
- **Vínculo audio-vídeo (1)**: audio **separado por defecto + interruptor** bajo el visor para vincularlo.
- **Más filtros, plantillas de texto y stickers animados (15, 18, 19)**: **generarlos nosotros + recursos libres**
  (licencias abiertas). Nunca copiar los de CapCut.
- **Quitar silencios (23)**: en el móvil **automático** (Suave / Normal / Agresivo); los ajustes finos en Configuración.
- **Proxies (25)**: primero se aprobaron (solo vídeos, 540p móvil / 720p ordenador, caché con tope de 5 GB, «P» solo
  en ordenador); **después se descartaron como opción por defecto** (ver ✅ 25 abajo). Quedan opcionales y apagados.
- **Al terminar un bloque de cambios**: compilar una vez e **instalar «Leo» en su móvil y en el emulador**
  (ver `docs/agents/testing-and-releases.md`).
- Sesiones (Claude Code): carpeta **Vídeo** del panel izquierdo, título `Vídeo · tarea · n`; cada sesión actualiza en
  tiempo real esta lista y el documento de su área, para que otro agente (p. ej. GitHub Copilot) pueda seguir.

## Estado
- 9 dic 2026: lista recogida y repartida en 4 sesiones (voz en off, timeline móvil, proxies y fluidez, silencios y
  reencuadre). Desde el 11 dic todo está en `main`; el estado actual de cada área, en `docs/agents/status.md`.
- **12 (13 dic)**: en la app Android los subtítulos van con whisper.cpp: large-v3-turbo (el mejor modelo) en la GPU, ~30–35 s por minuto de voz en el S22 (antes small, 160 s); sin GPU usable, small en CPU nativa (~45 s). Falta que el maintainer lo pruebe con su voz / acento real.
- **Pendiente**: 12 (probar con acento real), más stickers / memes propios (19), y que el maintainer pruebe
  todo en el S22 (voz en off, arrastrar el vídeo largo en 4K, paneles nuevos).
- ✅ 1–9 y 26 (9 dic 2026, sesión «Vídeo · Timeline móvil · 1»): interruptores Audio / Textos bajo el visor
  (prefs `audioLink` / `attachToMain`, `lib/links.ts`), marco limpio, miniaturas a 120 px, ondas en el audio,
  modo selección (☑) + «Crear clip combinado», zoom inicial ~10 s, botones Portada y Silencios a la izquierda de la
  pista principal, iconos ♪ / T en un cuadradito gris propio a la izquierda de cada fila (las filas solo dicen
  «Añadir audio» / «Añadir texto») y etiquetas que se desplazan con la timeline. Probado: typecheck + instalado en
  móvil y emulador. **No visto en pantalla ni probado en un móvil real.**
- ✅ 13, 14, 22, 23 (9 dic 2026, sesión «Vídeo · Silencios y reencuadre · 1»): quitar silencios de un toque
  (Suave / Normal / Agresivo, `SilenceQuickPanel`, `quickRemoveSilences`), detección por banda de voz, ajustes finos en
  Configuración; reencuadre con 8 formatos en rejilla sin scroll (`REFRAME_FORMATS`, `lib/reframeMath.ts`). Probado:
  typecheck + tests unitarios. **No probado en un móvil real.** Esa sesión abrió otra, «Vídeo · Rendimiento con
  muchos clips · 1.4», que esperaba permiso para usar el móvil.
- ✅ 11 (9 dic 2026): causa — el WebM de MediaRecorder en Android no trae duración (`<audio>.duration = Infinity`),
  así que el clip de voz era infinito y la app reventaba al guardar (y al reabrir ese proyecto). Ahora la grabación se
  decodifica y se guarda como WAV con duración exacta, va a una pista de audio en la aguja donde empezaste, el panel
  muestra «✓ Voz añadida (m:ss)…» o un error claro (p. ej. «demasiado corta»), y los proyectos con esa duración rota
  cargan con 1 s. Probado: solo typecheck. **No probado en un móvil real.**
- Quien trabaje en un punto: márcalo aquí como hecho (✅ + fecha + qué se probó) para que el siguiente agente lo sepa.
- ✅ Infra «panel redimensionable» (9 dic 2026, GitHub Copilot): todas las hojas del móvil tienen un asa arriba
  (`.m-sheet-grip`, `startSheetResize` en `MobileApp.tsx`): arrastrar cambia la altura (mín 140 px, máx 62 % acoplada /
  90 % flotante), muy abajo la cierra; se recuerda en `orion.mobileDockH` / `orion.mobileSheetH`. Acoplada en vídeo
  mueve `--mt-h` para que la rejilla le dé el sitio. Sin barras de scroll visibles dentro de las hojas.
- ✅ 17 + 27 (9 dic 2026, GitHub Copilot): «Añadir texto» (fila de la timeline) pone el texto en la aguja y abre el
  editor de texto en **Plantillas**, acoplado bajo el visor (el texto se ve mientras eliges); caja de texto de una
  línea; sin la frase de Plantillas. Texto → «Tuyos» en el móvil es una sola lista (estilos + favoritos), sin pestañas
  dentro, y vacío dice solo «☆ Aún nada tuyo». Ordenador sin cambios. Probado: typecheck.
- ✅ 20 (9 dic 2026, GitHub Copilot): Subtítulos en el móvil (`CaptionsPanel`, rama `useCompact()`): filas compactas
  «Generar desde» (Todo el audio / Solo el vídeo → `generateCaptions({ source: 'main' })` solo oye la pista principal),
  Idioma, estilos en fila con vista previa (`textThumb`), «Opciones avanzadas» plegadas (modelo, palabras) y Generar.
  Sin textos explicativos. Ordenador sin cambios. Probado: typecheck.
- ✅ 21 (9 dic 2026, GitHub Copilot): Formato en el móvil = fila de proporciones con el rectángulo dibujado
  (`.m-ratios`), Original + los 8 de `REFRAME_FORMATS`; sin tarjetas grandes ni scroll vertical. Probado: typecheck.
- ✅ 24 (9 dic 2026, GitHub Copilot): Multimedia en el móvil (`MediaPanel`, rama `touch`): cuadrícula tipo galería a
  todo el ancho, primera casilla «+ Importar», tocar = elegir (numerado, en orden), barra abajo «Añadir (n)» + papelera.
  Sin caja punteada, sin «Copiar», sin consejos. Probado: typecheck + CSS validado.
- ✅ Infra «rejilla animada perezosa» (9 dic 2026, GitHub Copilot): `components/AnimatedThumb.tsx` = un solo
  IntersectionObserver (margen 120 px) + un solo reloj (8 fps) + cola (una casilla por fotograma). Solo las casillas en
  pantalla (o casi) se dibujan / animan; al salir se olvidan (`drop`). Brillo de carga mientras tanto (`.at-wrap.loading`).
  `useInView()` exportado para otros paneles.
- ✅ 15 (9 dic 2026, GitHub Copilot): **91 filtros** (31 + 60 generados por receta propia en `lib/gl.ts`, `GENERATED`,
  creados solo al usarse con `LazyLuts`), categorías nuevas Tendencia, Comida, Pastel, Sombrío, Vivo. Miniaturas
  nítidas: base = foto original / fotograma real del vídeo en la aguja (`loadSharpBase`, 240×150, vuelve a la
  miniatura si tarda > 2,5 s). Test `tests/unit/filters.test.ts`. Pendiente: medir en el S22 el primer abrir.
- ✅ 16 (9 dic 2026, GitHub Copilot): Efectos animados en sus casillas (`lookFrames`, 8 fotogramas por el mismo pase
  WebGL) solo los visibles; las fijas ya no se calculan todas dentro del render (`useLazyThumbs`).
- ✅ 18 (9 dic 2026, GitHub Copilot): plantillas de texto perezosas (se dibujan al aparecer, se liberan al salir, caché
  de `textThumb` con tope 500) y **animadas** con su propia entrada / bucle (`textFrames`, renderer real). «Tendencias»
  ya era la primera categoría. No se han añadido plantillas nuevas (ya hay ~650).
- ✅ 19 (9 dic 2026, GitHub Copilot): Stickers en el móvil abre en **Populares** (emojis animados), orden Populares ·
  Memes · **Gatitos** (nuevo, todos los gatos del catálogo, animados primero) · Recientes · Mis stickers · resto; en
  pantalla se animan solos, fuera vuelven a la imagen fija; sin textos largos. Pendiente: más variedad propia
  (memes / gatitos generados) — hoy sale del catálogo libre existente.
- ✅ 19 bis (9 dic 2026, Claude): decisión del maintainer «solo reorganizar» (sin fuentes nuevas, todo bajo demanda;
  memes = gatos/animales libres + diseños propios, nada con copyright, sin Giphy/Tenor). Nueva sección **Temas** con
  ~47 categorías tipo CapCut (Tendencias, Memes de animales, Gatos, Perros, Navidad, Cumpleaños, Fútbol, Gaming,
  Comida, Brillos, Neón/retro, Cuenta atrás, Alfabeto…) = filtros por palabras sobre el catálogo libre + diseños
  propios (`lib/stickerTopics.ts`), animados primero, sin variantes de tono de piel. «Populares» arreglado (ordenaba
  al revés y salían banderas). «Mis stickers» acepta también APNG y SVG. Probado en el emulador (Temas abre y anima);
  el 2º APK (orden de Populares) instalado en el emulador pero no mirado: otra sesión estaba usando el emulador.
  No probado en el S22 (el maintainer se llevó el móvil).
- ✅ 28 (9 dic 2026, GitHub Copilot): Portada como CapCut (`lib/cover.ts`, `mobile/CoverPicker.tsx`, ver
  `docs/agents/video-editor.md`). Decisiones del maintainer: se guarda en el proyecto (miniatura en la lista y en la
  timeline) + «Guardar portada»; se edita con el editor de fotos entero; elegir como CapCut; formas = la del vídeo + 8.
  Probado: e2e `tests/app/cover.spec.ts` (fotograma, 1:1, texto, «Hecho», guardar, no sale en la lista).
- ✅ 29 (9 dic 2026, GitHub Copilot): sin asa en el editor normal; se borra la altura guardada `orion.mobileTimelineH`.
- ✅ 30 (9 dic 2026, GitHub Copilot): fuera el aviso de formato (`lib/autoFormat.ts`), el formato se sigue ajustando solo.
- Test e2e del móvil arreglado: el recorte suponía 70 px/s; ahora mide la escala real (zoom inicial ~10 s).
- Todo lo de hoy de GitHub Copilot: typecheck limpio, 166 tests unitarios OK, APK «Leo» (release) instalado en el S22
  (USB + wifi 192.168.1.129:41067) y en el emulador; arranca en el emulador sin errores JS. **No probado a mano en el
  móvil.**
- ✅ 25 (9 dic 2026): proxies descartados (Rafa: crearlos tarda, la tarjeta no es mobile friendly); quedan opcionales y
  apagados. En su lugar, fluidez justo al añadir el vídeo, medida en el S22 con el vídeo de 21:36 (1080×1920), arrastrando
  2,5 s después de «Añadir»: antes 16 fotogramas en vivo, p95 142 ms, bloqueos 484 ms → ahora 62–69 fotogramas, p95 17 ms,
  bloqueos 34–98 ms (3 repeticiones). Cambios: miniaturas del timeline en un worker, de una en una y en fotogramas clave
  (`thumbs.worker.ts`); la caché de arrastre hace primero un pase rápido de fotogramas clave por todo el vídeo (16 a ~10 s,
  128 a ~20 s; antes la caché completa tardaba ~5 min). Con el timeline alejado y arrastre rápido, la primera vez: imágenes distintas por arrastre 1–3 → 4–12 (pase rápido desde el cabezal, varias lecturas en paralelo, decodificador precalentado). Al reabrir, rápido desde el inicio.
- 🔁 28 reabierto (9 dic 2026, Rafa, con capturas de CapCut): (a) la vista previa de la portada necesita **tope de tamaño**:
  con 9:16 invadía «Del vídeo / Del dispositivo» y no contrastaba; (b) «Del dispositivo» mostraba un botón «Elegir una
  foto» con la pantalla en negro. Hecho (Claude, sin probar en el móvil ni typecheck: el shell de esta sesión no tiene
  adb ni el tsc nativo): lienzo con `max-height: min(100%, 50vh)` y `max-width: min(100%, 78vw)` (`mobile.css`
  `.cvp-stage`); «Del dispositivo» abre directamente la galería de Leo **solo fotos** (`GalleryPicker` con prop nueva
  `single`: un toque elige y cierra) y en web el selector del sistema; si cancelas sin foto sigues en «Del vídeo», nunca
  pantalla negra. **Pendiente**: `npm run typecheck`, compilar, instalar en S22 (192.168.1.129:41067) y emulador, y
  mirarlo en pantalla.
- 🔁→✅ 28 rehecho como CapCut (9 dic 2026, Claude): portada **siempre 9:16**, sin pestañas ni fila de formatos encima;
  vista previa grande sin nada encima; debajo «Subir» (galería de Leo, la misma de los proyectos) + tira de la pista
  principal; barra inferior Portada · Texto · Stickers · Añadir foto, que abren la portada en el editor de fotos con
  esa misma herramienta (mismos paneles que el vídeo; `useCoverPicker.after` + efecto en `MobileApp`). Sin «Edición IA».
  Typecheck limpio, APK instalado en S22 y emulador. **No mirado en pantalla**; `tests/app/cover.spec.ts` aún usa 1:1
  (hay que actualizarlo).
- 🧪 Prueba a mano en el S22 por adb (9 dic 2026, Claude, proyecto «9 dic 13:42»):
  ✅ 1 (borrar el audio extraído deja el vídeo) · ✅ 2 (con el interruptor, borrar un clip borra el texto que empieza
  encima; los que empiezan sobre otro clip se quedan) · ✅ 3 marco · ✅ 5 ondas · ✅ 6 selección + combinado · ✅ 7 zoom
  ~10 s · ✅ 8 · ✅ 9 · ✅ 11 voz en off (graba, no se cierra, pista nueva) · ✅ 26 filas que se desplazan · ✅ 28 portada
  (9:16, Texto abre el panel de textos, «Hecho» la guarda). ⚠️ 4 miniaturas: siguen algo borrosas en el S22, sin comparar
  con CapCut.
  Fallos encontrados y arreglados: (a) clip combinado con clips NO seguidos de la pista principal dejaba fuera el del
  medio → hueco azul y +2 s de vídeo (`createCompound` mete ahora los clips intermedios); (b) la voz grabada no tenía
  ondas → `addMedia` calcula las ondas de CUALQUIER audio que entre (un solo sitio); (c) el interruptor «Textos siguen
  al clip» se apagaba al remontar la timeline (la limpieza del efecto viejo corría después del nuevo) → sin limpieza,
  el ordenador fija su modo en `Timeline.tsx`; (d) la hora «00:23» se montaba sobre la regla; (e) Portada → Texto no
  abría el panel (el efecto se cancelaba a sí mismo) y «Siguiente» podía usar la miniatura borrosa → espera al fotograma.
- 📝 Refactor pedido por Rafa (más adelante, sin perder fluidez): que lo que debe comportarse igual comparta una base
  (p. ej. todos los audios: importado, voz, extraído, TTS, música → mismo alta, ondas y aspecto). Quien toque una zona
  y vea duplicados, que los una de paso. Primer paso hecho: ondas en `addMedia`; quedan llamadas `loadWaveform` sueltas
  (library, clipTools, objectRemoval…) que ya sobran.

## Nuevo (9 dic 2026, tarde)

31. **Panel de Texto como CapCut** (capturas `shots/31-texto-3…6.webp`: 3 y 5 = CapCut, 4 y 6 = Leo). ✅ (9 dic 2026, Claude):
    la herramienta Texto pone el texto en la aguja y abre `TextSheet` en Plantillas; arriba caja + ✓ (sin cabecera);
    una fila de pestañas (Plantillas · Tuyos · Fuentes · Estilos · Efectos · Animación…), categorías como texto plano;
    rejilla 4 columnas cuadrada sin nombres (`.te-grid.sq`), «Por defecto» primero; miniaturas en vivo en canvas
    (`LiveTextThumb`: un reloj rAF a ~30 fps, todas las visibles a la vez, canvas liberado al salir). «Tuyos» = una
    rejilla (estilos + favoritos) aplicada al texto. Sin «Agregar texto» en el móvil. Probado: typecheck + emulador.
    - Al pulsar Texto: el texto **se pone ya en la timeline** y se abre el panel directamente en **Plantillas →
      Tendencias** (lo primero que se ve), con la caja «Escribe aquí» + ✓ arriba, como CapCut.
    - Hoy en Leo el panel sube a media pantalla y en «Agregar texto» solo hay «Texto predeterminado» y mucho espacio
      negro sin usar: fuera esa pestaña. Pestañas en una sola fila compacta (Plantillas · Fuentes · Estilos · Efectos ·
      Animación…) en vez de píldoras grandes de distinto estilo y una segunda fila de categorías.
    - Estilo **homogéneo** en todo el panel (mismo tipo de pestañas, tamaños y textos que el resto de paneles del
      móvil); hoy cada sección se ve distinta. Parte del refactor «una base común» (ver abajo).
    - Rejilla de plantillas de **4 columnas** de casillas cuadradas con la vista previa ocupando la casilla (hoy 3
      columnas, casillas vacías con el nombre debajo).
    - Animación de las plantillas **fluida** (hoy a pocos fps) y **sin cascada**: las ~12 visibles aparecen ya todas a la
      vez; al hacer scroll se cargan las que entran y se liberan las que salen (memoria).
    - «Tuyos» y «Efectos de texto»: mismos criterios (Rafa no está contento con cómo se ven).
32. **Clip combinado en el móvil: rehacer la entrada y la pantalla** (Rafa, 9 dic 2026). ✅ (ver Estado). Se queda (CapCut no
    lo tiene, pero a Rafa le parece útil).
    - En el menú de vínculos (🔗) la opción se llama **«Crear clip combinado»**, no «Seleccionar varios».
    - Al entrar, una **pantalla / panel propio y aislado** con su propia tira de la pista principal para elegir los
      clips, no la timeline normal con la barra de herramientas de abajo (Efectos, Superposición…) visible.
    - Fuera la barra «2 seleccionado(s) · [Crear clip combinado] azul · Listo»: menos texto, sin botón azul grande.
      Arriba **✕** (cancelar) y **✓** (crear), como en el resto de Leo.
    - Regla general nueva para el móvil: **«Listo» / «Hecho» = icono ✓** y cancelar = ✕; nada de botones azules con
      texto largo. Revisar los demás sitios donde haya botones así.
- ✅ 32 v2 (9 dic 2026, Rafa): the picker is now the real editor (preview + every row: overlays, texts, stickers, audio) with its tools, sheet and «+» buttons hidden (`.m-app.compound` in mobile.css) and a ✕ / «N seleccionados» / ✓ bar on top; `multi` in MobileTimeline = `useCompoundPicker.open`. Installed on the S22, not tried yet.
- ✅ 32 (9 dic 2026): el menú 🔗 dice «Crear clip combinado» y abre una pantalla propia (`mobile/CompoundPicker.tsx`,
  mismo marco que la de Portada): tira de los clips de la pista principal (miniatura + número, ✓ al tocar; los clips
  que quedan en medio se marcan con borde suave porque entran también), arriba ✕ y ✓ (desactivado hasta 2). Crea con
  `createCompound()`. Quitada la barra «N seleccionado(s) · Crear clip combinado · Listo». Probado en el emulador: el
  menú, la pantalla, ✕ / ✓ y las marcas al tocar funcionan; **no probado**: pulsar ✓ para crear (el emulador se
  colgó), ni las miniaturas de la tira tras el arreglo (`thumbnails[0]` venía vacío; ahora coge la del medio del clip),
  ni el S22. En «Proyecto 9 dic 13:03» del emulador quedó el clip dividido en 2 para la prueba. Pantallas del móvil que aún usan botones azules con texto (sin cambiar):
  Portada «Siguiente» (`CoverPicker.tsx`), galería «✓ Añadir» (`GalleryPicker.tsx`), editor «✓ Hecho» de portada y
  «Exportar» de arriba (`MobileApp.tsx`; Exportar probablemente se queda).
- ✅ 4 (9 dic 2026, sesión «Vídeo · Miniaturas nítidas»): las miniaturas de la timeline se generan al tamaño real en
  píxeles de una casilla (fila principal 56 px CSS, 16:10, `cover`) × DPR, cubriendo la casilla también en vídeos
  verticales: en el S22 / emulador (DPR 2,625) 261×147 en horizontal (antes 213×120, y los verticales se ampliaban
  ~3×), JPEG 0,88, suavizado alto (`thumbTarget()` en `lib/media.ts`, `thumbs.worker.ts`). Los proyectos antiguos
  rehacen en segundo plano sus miniaturas pequeñas al abrirse (`refreshLowResThumbnails`, con `whenFree`). Probado en
  el emulador (nítidas: jugadores y líneas del campo definidos); **no visto en el S22** (estaba bloqueado) ni medida
  la fluidez del scrub mientras se rehacen.
