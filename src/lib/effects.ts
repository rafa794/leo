/**
 * "Efectos" (CapCut style), all drawn by the WebGL color pass in lib/gl.ts — a few texture reads per pixel,
 * so they run on any machine with WebGL2 (no dedicated GPU needed). `code` is the number the shader switches on.
 * Animated effects use the clip's own time, so preview and export look the same.
 */
export interface EffectDef {
  id: string;
  name: string;
  code: number;
  /** intensity a freshly applied effect starts with (0..100) */
  intensity: number;
  /** has a "Velocidad" setting (it moves) */
  animated?: boolean;
  /** only makes sense moving (shakes, beats, flashes…): not offered in the photo editor */
  motion?: boolean;
  /** the 4 numbers of the shader family (lib/effectsGlsl.ts) */
  p?: [number, number, number, number];
  /** drawn on top by code (lib/fxOverlay.ts): camera / film decorations */
  /** «Desenfoque de movimiento» (lib/frameEcho.ts): blends neighbouring frames instead of a shader pass */
  echo?: boolean;
  overlay?: 'rec' | 'vhs' | 'date' | 'film' | 'super8' | 'polaroid' | 'slide' | 'camera';
}

export const EFFECTS: EffectDef[] = [
  { id: 'blur', name: 'Desenfoque', code: 1, intensity: 50 },
  { id: 'zoomblur', name: 'Desenfoque de zoom', code: 2, intensity: 50 },
  { id: 'pixel', name: 'Pixelado', code: 3, intensity: 40 },
  { id: 'rgb', name: 'Separación RGB', code: 4, intensity: 50, animated: true },
  { motion: true, id: 'glitch', name: 'Glitch', code: 5, intensity: 60, animated: true },
  { id: 'vhs', name: 'VHS', code: 6, intensity: 70, animated: true },
  { id: 'grain', name: 'Grano de película', code: 7, intensity: 50, animated: true },
  { motion: true, id: 'shake', name: 'Temblor', code: 8, intensity: 50, animated: true },
  { motion: true, id: 'pulse', name: 'Latido', code: 9, intensity: 60, animated: true },
  { motion: true, id: 'wave', name: 'Onda', code: 10, intensity: 50, animated: true },
  { motion: true, id: 'flash', name: 'Destellos', code: 11, intensity: 60, animated: true },
  { id: 'mirror', name: 'Espejo', code: 12, intensity: 100 },
  { id: 'kaleido', name: 'Caleidoscopio', code: 13, intensity: 100 },
  { id: 'split', name: 'Pantalla dividida', code: 14, intensity: 100 },
  { id: 'bulge', name: 'Ojo de pez', code: 15, intensity: 60 },
  { id: 'neon', name: 'Neón', code: 16, intensity: 80, animated: true },
  { id: 'comic', name: 'Cómic', code: 17, intensity: 70 },
  { id: 'duotone', name: 'Duotono', code: 18, intensity: 80 },
  { id: 'invert', name: 'Negativo', code: 19, intensity: 100 },
  { id: 'glow', name: 'Resplandor', code: 20, intensity: 30 },
  { id: 'bars', name: 'Barras de cine', code: 21, intensity: 60 },
  { id: 'rainbow', name: 'Arcoíris', code: 22, intensity: 50, animated: true },
  // "Artístico": the free, on-device answer to the AI style effects of photo apps (drawn by the shader, no model)
  { id: 'sketch', name: 'Boceto a lápiz', code: 23, intensity: 90 },
  { id: 'watercolor', name: 'Acuarela', code: 24, intensity: 80 },
  { id: 'oil', name: 'Óleo', code: 25, intensity: 80 },
  { id: 'cartoon', name: 'Dibujo animado', code: 26, intensity: 80 },
  { id: 'halftone', name: 'Semitono', code: 27, intensity: 70 },
  { id: 'pastel', name: 'Pastel soñador', code: 28, intensity: 70 },
  { id: 'colorpencil', name: 'Lápiz de color', code: 130, intensity: 90 },
  { id: 'comicbook', name: 'Tebeo', code: 131, intensity: 90 },
  { id: 'engraving', name: 'Grabado', code: 132, intensity: 100 },
  { id: 'popart', name: 'Pop art', code: 133, intensity: 100 },
  { id: 'charcoal', name: 'Carboncillo', code: 134, intensity: 75 },
  { id: 'pointillism', name: 'Puntillismo', code: 135, intensity: 100 },
  { id: 'sumie', name: 'Tinta china', code: 136, intensity: 75 },
  { id: 'neonedges', name: 'Bordes de neón', code: 137, intensity: 100 },

  // ---- 0.1.11: families of lib/effectsGlsl.ts (codes ≥ 30); "p" = the family's settings ----
  // Glitch
  { id: 'glitchblocks', name: 'Glitch de bloques', code: 48, intensity: 60, animated: true, motion: true, p: [10, 0, 0, 0] },
  { id: 'jpeg', name: 'Bloques JPEG', code: 67, intensity: 30, animated: true },
  { id: 'nosignal', name: 'Señal perdida', code: 111, intensity: 70, animated: true, motion: true },
  { id: 'static', name: 'Estática', code: 112, intensity: 30, animated: true, p: [0.6, 0, 0, 0] },
  { id: 'tvroll', name: 'Tele estropeada', code: 47, intensity: 50, animated: true, motion: true },
  { id: 'rgbv', name: 'RGB vertical', code: 63, intensity: 55, p: [0, 1, 0, 0] },
  { id: 'rgbdiag', name: 'RGB diagonal', code: 63, intensity: 55, p: [1, 1, 0, 0] },
  { id: 'rgbpulse', name: 'RGB al ritmo', code: 63, intensity: 60, animated: true, motion: true, p: [1, 0, 6, 0] },
  { id: 'scan', name: 'Escáner', code: 118, intensity: 60, animated: true, motion: true },
  // Distorsión
  { id: 'swirl', name: 'Remolino', code: 30, intensity: 60, p: [4, 0, 0, 0] },
  { id: 'swirlmove', name: 'Remolino vivo', code: 30, intensity: 60, animated: true, motion: true, p: [4, 0, 1.5, 0] },
  { id: 'sway', name: 'Vaivén', code: 31, intensity: 50, animated: true, motion: true, p: [0.02, 9, 3, 0] },
  { id: 'wavesh', name: 'Ondas', code: 31, intensity: 50, p: [0.03, 30, 0, 0] },
  { id: 'wavesv', name: 'Ondas verticales', code: 31, intensity: 50, p: [0.03, 30, 0, 1] },
  { id: 'tiltx', name: 'Inclinar a un lado', code: 32, intensity: 50, p: [0, 0, 0, 0] },
  { id: 'tilty', name: 'Inclinar hacia atrás', code: 32, intensity: 50, p: [1, 0, 0, 0] },
  { id: 'spin3d', name: 'Giro 3D', code: 32, intensity: 60, animated: true, motion: true, p: [0, 0, 1.8, 0] },
  { id: 'pinch', name: 'Pellizco', code: 33, intensity: 100 },
  { id: 'ripple', name: 'Ondas de agua', code: 34, intensity: 55, animated: true, motion: true, p: [60, 6, 0, 0] },
  { id: 'heat', name: 'Calor', code: 35, intensity: 60, animated: true, motion: true, p: [1, 0, 0, 0] },
  { id: 'jelly', name: 'Gelatina', code: 36, intensity: 60, animated: true, motion: true, p: [0, 7, 0, 0] },
  { id: 'stretch', name: 'Estirar', code: 36, intensity: 80, p: [1, 0, 0, 0] },
  { id: 'planet', name: 'Pequeño planeta', code: 37, intensity: 50 },
  { id: 'zigzag', name: 'Zigzag', code: 38, intensity: 50, p: [16, 0, 0, 0] },
  { id: 'shatter', name: 'Cristal roto', code: 39, intensity: 60 },
  // Dividir
  { id: 'split2', name: 'Dos', code: 40, intensity: 60, p: [2, 1, 1, 0] },
  { id: 'split2v', name: 'Dos en vertical', code: 40, intensity: 60, p: [1, 2, 1, 0] },
  { id: 'split4', name: 'Cuatro', code: 40, intensity: 60, p: [2, 2, 1, 0] },
  { id: 'split6', name: 'Seis', code: 40, intensity: 60, p: [3, 2, 1, 0] },
  { id: 'split9', name: 'Nueve', code: 40, intensity: 60, p: [3, 3, 1, 0] },
  { id: 'split16', name: 'Dieciséis', code: 40, intensity: 50, p: [4, 4, 1, 0] },
  { id: 'splitmulti', name: 'Multi', code: 40, intensity: 30, p: [6, 6, 1, 0] },
  { id: 'mirrorv', name: 'Espejo arriba', code: 41, intensity: 100, p: [0, 0, 0, 0] },
  { id: 'mirrorr', name: 'Espejo derecha', code: 41, intensity: 100, p: [1, 0, 0, 0] },
  { id: 'mirrorb', name: 'Espejo abajo', code: 41, intensity: 100, p: [2, 0, 0, 0] },
  { id: 'mirrord', name: 'Espejo diagonal', code: 41, intensity: 100, p: [3, 0, 0, 0] },
  { id: 'kaleido6', name: 'Caleidoscopio 6', code: 42, intensity: 50, p: [6, 0, 0, 0] },
  { id: 'kaleido8', name: 'Caleidoscopio 8', code: 42, intensity: 50, p: [8, 0, 0, 0] },
  { id: 'kaleido12', name: 'Mandala', code: 42, intensity: 50, p: [12, 0, 0, 0] },
  { id: 'kaleidospin', name: 'Caleidoscopio giratorio', code: 42, intensity: 50, animated: true, motion: true, p: [8, 1, 0, 0] },
  { id: 'pop4', name: 'Pop art 4', code: 53, intensity: 90, p: [2, 2, 1, 0] },
  { id: 'pop9', name: 'Pop art 9', code: 53, intensity: 90, p: [3, 3, 1, 0] },
  // Retro / analógico
  { id: 'oldfilm', name: 'Película antigua', code: 80, intensity: 70, animated: true, p: [0.8, 0.6, 0.6, 0.6] },
  { id: 'scratched', name: 'Película rayada', code: 80, intensity: 80, animated: true, p: [0.3, 1, 1, 0.3] },
  { id: 'sepia', name: 'Sepia', code: 80, intensity: 80, p: [1, 0, 0, 0] },
  { id: 'bw', name: 'Blanco y negro', code: 83, intensity: 100, p: [0.2, 0, 0, 0] },
  { id: 'bwgrain', name: 'B/N con grano', code: 83, intensity: 60, animated: true, p: [0.5, 0.6, 0, 0] },
  { id: 'bwcold', name: 'B/N frío', code: 83, intensity: 100, p: [0.3, 0.1, 1, 0] },
  { id: 'bwwarm', name: 'B/N cálido', code: 83, intensity: 100, p: [0.3, 0.1, 2, 0] },
  { id: 'noir', name: 'Cine negro', code: 83, intensity: 70, p: [1.2, 0.3, 0, 0] },
  { id: 'crt', name: 'Tele antigua', code: 82, intensity: 70 },
  { id: 'leakwarm', name: 'Fuga de luz', code: 81, intensity: 70, p: [0.05, 0.15, 0.06, 0] },
  { id: 'leakpink', name: 'Fuga rosa', code: 81, intensity: 70, p: [0.95, 0.2, 0.92, 0] },
  { id: 'leakblue', name: 'Fuga azul', code: 81, intensity: 70, p: [0.9, 0.85, 0.58, 0] },
  { id: 'leakmove', name: 'Fuga de luz viva', code: 81, intensity: 70, animated: true, p: [0.2, 0.2, 0.08, 0.6] },
  { id: 'rec', name: 'REC', code: 119, intensity: 70, animated: true, overlay: 'rec', p: [0.2, 0.4, 0, 0] },
  { id: 'vhsplay', name: 'VHS con hora', code: 6, intensity: 70, animated: true, overlay: 'vhs' },
  { id: 'datestamp', name: 'Fecha de cámara', code: 119, intensity: 80, overlay: 'date', p: [1, 0.6, 0, 0] },
  { id: 'super8', name: 'Super 8', code: 80, intensity: 70, animated: true, overlay: 'super8', p: [0.35, 0.4, 0.5, 0.5] },
  { id: 'filmstrip', name: 'Carrete', code: 119, intensity: 70, overlay: 'film', p: [0.8, 0.4, 0, 0] },
  { id: 'polaroid', name: 'Polaroid', code: 119, intensity: 80, overlay: 'polaroid', p: [1, 0.2, 0, 0] },
  { id: 'slide', name: 'Diapositiva', code: 119, intensity: 70, overlay: 'slide', p: [0.6, 0.2, 0, 0] },
  { id: 'viewfinder', name: 'Visor de cámara', code: 119, intensity: 40, animated: true, overlay: 'camera', p: [0, 0, 0, 0] },
  // Lente
  { id: 'flare', name: 'Destello de lente', code: 105, intensity: 70, p: [0.2, 0.2, 0, 0] },
  { id: 'flareblue', name: 'Destello azul', code: 105, intensity: 70, p: [0.8, 0.18, 0.58, 0] },
  { id: 'bokehlights', name: 'Luces bokeh', code: 106, intensity: 70, p: [0, 0, 0, 0] },
  { id: 'bokehcolor', name: 'Bokeh de colores', code: 106, intensity: 70, p: [1, 0, 0, 0] },
  { id: 'bokehblur', name: 'Desenfoque bokeh', code: 70, intensity: 60 },
  { id: 'prism', name: 'Prisma', code: 62, intensity: 60 },
  { id: 'miniature', name: 'Miniatura', code: 61, intensity: 70 },
  { id: 'edgeblur', name: 'Bordes desenfocados', code: 65, intensity: 70 },
  { id: 'dreamy', name: 'Ensueño', code: 64, intensity: 70 },
  { id: 'starfilter', name: 'Filtro estrella', code: 71, intensity: 40 },
  { id: 'motionecho', name: 'Desenfoque de movimiento', code: 0, intensity: 50, echo: true, motion: true },
  { id: 'motionblur', name: 'Desenfoque horizontal', code: 60, intensity: 50, p: [0, 0, 0, 0] },
  { id: 'motionblurv', name: 'Desenfoque vertical', code: 60, intensity: 50, p: [90, 0, 0, 0] },
  { id: 'vigblack', name: 'Viñeta negra', code: 116, intensity: 70, p: [0, 0, 0, 0] },
  { id: 'vigwhite', name: 'Viñeta blanca', code: 116, intensity: 70, p: [1, 1, 1, 0] },
  { id: 'vigpink', name: 'Viñeta rosa', code: 116, intensity: 60, p: [1, 0.45, 0.7, 0] },
  // Fantasía
  { id: 'sparkles', name: 'Brillos', code: 99, intensity: 70, animated: true, p: [14, 0, 0, 0] },
  { id: 'glitter', name: 'Purpurina', code: 99, intensity: 70, animated: true, p: [26, 1, 0, 0] },
  { id: 'aurora', name: 'Aurora', code: 92, intensity: 70, animated: true },
  { id: 'hologram', name: 'Holograma', code: 91, intensity: 80, animated: true },
  { id: 'starsky', name: 'Cielo estrellado', code: 104, intensity: 80, animated: true, p: [22, 0, 0, 0] },
  { id: 'fairydust', name: 'Polvo mágico', code: 98, intensity: 70, animated: true, p: [9, 0, 0.28, 1] },
  { id: 'neonpink', name: 'Neón rosa', code: 110, intensity: 85, p: [1, 0.2, 0.75, 0] },
  { id: 'neonblue', name: 'Neón azul', code: 110, intensity: 85, p: [0.2, 0.7, 1, 0] },
  { id: 'neongreen', name: 'Neón verde', code: 110, intensity: 85, p: [0.3, 1, 0.4, 0] },
  // Clima
  { id: 'rain', name: 'Lluvia', code: 93, intensity: 70, animated: true, p: [1, 0.35, 0, 0] },
  { id: 'storm', name: 'Tormenta', code: 93, intensity: 85, animated: true, p: [2, 0.6, 0, 0] },
  { id: 'snow', name: 'Nieve', code: 94, intensity: 80, animated: true, p: [7, 0.08, 0.16, 0] },
  { id: 'blizzard', name: 'Ventisca', code: 94, intensity: 85, animated: true, p: [12, 0.25, 0.22, 0] },
  { id: 'fog', name: 'Niebla', code: 95, intensity: 60, animated: true },
  { id: 'lightning', name: 'Relámpago', code: 96, intensity: 70, animated: true, motion: true },
  { id: 'sunrays', name: 'Rayos de sol', code: 97, intensity: 60, p: [0.85, 0.05, 0, 0] },
  { id: 'dust', name: 'Polvo en el aire', code: 98, intensity: 80, animated: true, p: [8, 0, 0.2, 0] },
  // Vibración
  { id: 'vibrate', name: 'Vibración', code: 43, intensity: 50, animated: true, motion: true, p: [30, 0.025, 0, 0] },
  { id: 'quake', name: 'Terremoto', code: 43, intensity: 70, animated: true, motion: true, p: [14, 0.07, 0, 0] },
  { id: 'beatzoom', name: 'Zoom al ritmo', code: 44, intensity: 60, animated: true, motion: true, p: [2, 0.12, 8, 0] },
  { id: 'softzoom', name: 'Zoom suave', code: 44, intensity: 60, animated: true, motion: true, p: [0.5, 0.1, 1, 0] },
  { id: 'rock', name: 'Balanceo', code: 45, intensity: 60, animated: true, motion: true, p: [2.5, 0.08, 0, 0] },
  { id: 'bounce', name: 'Rebote', code: 46, intensity: 60, animated: true, motion: true, p: [5, 0, 0, 0] },
  { id: 'strobe', name: 'Estroboscopio', code: 117, intensity: 70, animated: true, motion: true, p: [6, 0, 0, 0] },
  { id: 'echo', name: 'Eco', code: 68, intensity: 60, animated: true, motion: true, p: [0, 0, 2, 0] },
  { id: 'doubleexp', name: 'Doble exposición', code: 68, intensity: 60, p: [1, 0, 0, 0] },
  // Celebrar
  { id: 'confetti', name: 'Confeti', code: 100, intensity: 80, animated: true, p: [9, 0.12, 0.22, 0] },
  { id: 'fireworks', name: 'Fuegos artificiales', code: 101, intensity: 80, animated: true },
  { id: 'hearts', name: 'Corazones', code: 102, intensity: 90, animated: true, p: [6, 0, 0, 0] },
  { id: 'bubbles', name: 'Burbujas', code: 102, intensity: 70, animated: true, p: [6, 0, 0, 1] },
  { id: 'partylights', name: 'Luces de fiesta', code: 103, intensity: 70, animated: true, p: [5, 0, 0, 0] },
  { id: 'golddust', name: 'Polvo dorado', code: 98, intensity: 80, animated: true, p: [12, 0, 0.24, 0] },
  // Estilo
  { id: 'posterize', name: 'Póster', code: 84, intensity: 70, p: [5, 0, 0, 0] },
  { id: 'ink', name: 'Tinta', code: 84, intensity: 50, p: [2, 0, 0, 0] },
  { id: 'thermal', name: 'Cámara térmica', code: 85, intensity: 100 },
  { id: 'nightvision', name: 'Visión nocturna', code: 86, intensity: 100, animated: true },
  { id: 'xray', name: 'Rayos X', code: 87, intensity: 100 },
  { id: 'infrared', name: 'Infrarrojo', code: 88, intensity: 90 },
  { id: 'emboss', name: 'Relieve', code: 89, intensity: 90 },
  { id: 'crossprocess', name: 'Proceso cruzado', code: 90, intensity: 80, p: [0, 0, 0, 0] },
  { id: 'colorshift', name: 'Colores cambiados', code: 90, intensity: 100, p: [1, 0, 0, 0] },
  { id: 'colorshift2', name: 'Colores al revés', code: 90, intensity: 100, p: [2, 0, 0, 0] },
  { id: 'duopinkblue', name: 'Rosa y azul', code: 113, intensity: 90, p: [0.92, 0.58, 0, 0] },
  { id: 'duoorange', name: 'Naranja y verde azulado', code: 113, intensity: 90, p: [0.07, 0.5, 0, 0] },
  { id: 'duopurple', name: 'Morado y amarillo', code: 113, intensity: 90, p: [0.78, 0.15, 0, 0] },
  { id: 'duored', name: 'Rojo y negro', code: 113, intensity: 90, p: [0.0, 0, 1, 0] },
  { id: 'led', name: 'Pantalla LED', code: 107, intensity: 50 },
  { id: 'stainedglass', name: 'Vitral', code: 108, intensity: 50 },
  { id: 'crosshatch', name: 'Rayado a lápiz', code: 109, intensity: 90 },
  { id: 'hexagons', name: 'Hexágonos', code: 66, intensity: 50 },
  // «Película» (code 140, lib/effectsGlsl.ts): a nostalgic film look in one pass — teal / amber split toning, soft
  // whites, deep blacks, reddish halation round the lights, fine grain, softness, vignette. P = [variant, frame, halo, grain]
  { id: 'filmnostalgia', name: 'Película nostálgica', code: 140, intensity: 100, animated: true, p: [0, 0, 1, 1] },
  { id: 'filmcity', name: 'Noche de ciudad', code: 140, intensity: 100, animated: true, p: [1, 0, 1.4, 1.2] },
  { id: 'filmxmas', name: 'Navidad cálida', code: 140, intensity: 100, animated: true, p: [2, 0, 1.3, 0.8] },
  { id: 'filmfaded', name: 'Recuerdo desvaído', code: 140, intensity: 100, animated: true, p: [3, 0, 0.8, 1.3] },
  { id: 'filmsummer', name: 'Verano de película', code: 140, intensity: 100, animated: true, p: [4, 0, 0.9, 0.8] },
  { id: 'filmnostalgiaf', name: 'Película nostálgica con marco', code: 140, intensity: 100, animated: true, p: [0, 1, 1, 1] },
  { id: 'filmcityf', name: 'Noche de ciudad con marco', code: 140, intensity: 100, animated: true, p: [1, 1, 1.4, 1.2] },
  { id: 'filmxmasf', name: 'Navidad cálida con marco', code: 140, intensity: 100, animated: true, p: [2, 1, 1.3, 0.8] },
  { id: 'filmfadedf', name: 'Recuerdo desvaído con marco', code: 140, intensity: 100, animated: true, p: [3, 1, 0.8, 1.3] },
  { id: 'filmsummerf', name: 'Verano de película con marco', code: 140, intensity: 100, animated: true, p: [4, 1, 0.9, 0.8] },
  { id: 'filmframe', name: 'Marco de negativo', code: 140, intensity: 50, p: [-1, 1, 0, 0] },
  // 24 Dec 2026 (ideas from InShot's list, our own looks): shape blurs, glass, edges, ice, bloom, light beams
  { id: 'shapecircle', name: 'Enfoque en círculo', code: 141, intensity: 70, p: [1, 0.42, 0, 0] },
  { id: 'shapediamond', name: 'Enfoque en rombo', code: 141, intensity: 70, p: [2, 0.5, 0, 0] },
  { id: 'shapehex', name: 'Enfoque en hexágono', code: 141, intensity: 70, p: [3, 0.44, 0, 0] },
  { id: 'shapeheart', name: 'Enfoque en corazón', code: 141, intensity: 70, p: [4, 0.5, 0, 0] },
  { id: 'glassfrost', name: 'Cristal esmerilado', code: 142, intensity: 60, p: [0, 0, 0, 0] },
  { id: 'glassribbed', name: 'Cristal acanalado', code: 142, intensity: 70, p: [1, 0, 0, 0] },
  { id: 'glasswavy', name: 'Cristal ondulado', code: 142, intensity: 70, p: [2, 0, 0, 0] },
  { id: 'edgecolor', name: 'Bordes de colores', code: 143, intensity: 80, animated: true, p: [0, 0, 0, 0] },
  { id: 'edgecolordark', name: 'Bordes de colores en negro', code: 143, intensity: 90, animated: true, p: [1, 0, 0, 0] },
  { id: 'frost', name: 'Escarcha', code: 144, intensity: 70, p: [0, 0, 0, 0] },
  { id: 'snowglobe', name: 'Bola de nieve', code: 144, intensity: 90, animated: true, p: [1, 0, 0, 0] },
  { id: 'bloom', name: 'Brillo suave', code: 145, intensity: 70, p: [1, 0.97, 0.92, 0] },
  { id: 'bloomgold', name: 'Brillo dorado', code: 145, intensity: 70, p: [1, 0.75, 0.4, 0] },
  { id: 'bloompink', name: 'Brillo rosa', code: 145, intensity: 70, p: [1, 0.55, 0.8, 0] },
  { id: 'lightbeam', name: 'Rayo de luz', code: 146, intensity: 70, animated: true, p: [1, 0.95, 0.85, 0] },
  { id: 'laser', name: 'Láser', code: 146, intensity: 80, animated: true, p: [1, 0.15, 0.35, 1] },
  { id: 'laserblue', name: 'Láser azul', code: 146, intensity: 80, animated: true, p: [0.2, 0.6, 1, 1] },
];

/**
 * The gallery (reviewed 24 Dec 2026). An effect missing here is hidden (weak or a near copy of another) but still
 * resolves through `effectDef`, so old projects keep it: see HIDDEN_EFFECTS.
 */
export const EFFECT_GROUPS: [string, string[]][] = [
  ['Básicos', ['blur', 'zoomblur', 'pixel', 'bars', 'glow', 'bloom', 'bloomgold', 'bloompink', 'invert', 'posterize', 'vigblack', 'vigwhite', 'vigpink']],
  ['Desenfoque', ['shapecircle', 'shapeheart', 'shapehex', 'shapediamond', 'miniature', 'edgeblur', 'bokehblur', 'dreamy', 'glassfrost', 'glassribbed', 'glasswavy', 'motionecho', 'motionblur', 'motionblurv']],
  ['Glitch', ['glitch', 'glitchblocks', 'nosignal', 'static', 'tvroll', 'rgb', 'rgbv', 'rgbdiag', 'rgbpulse', 'scan', 'prism', 'hologram']],
  ['Distorsión', ['swirl', 'swirlmove', 'sway', 'wave', 'wavesh', 'wavesv', 'tiltx', 'tilty', 'spin3d', 'bulge', 'pinch', 'ripple', 'heat', 'jelly', 'stretch', 'planet', 'zigzag', 'shatter']],
  ['Dividir', ['split2', 'split2v', 'split', 'split4', 'split6', 'split9', 'split16', 'splitmulti', 'mirror', 'mirrorv', 'mirrorb', 'mirrord', 'kaleido', 'kaleido6', 'kaleido12', 'kaleidospin', 'pop4', 'pop9']],
  ['Retro y película', ['filmnostalgia', 'filmcity', 'filmxmas', 'filmfaded', 'filmsummer', 'filmnostalgiaf', 'filmcityf', 'filmxmasf', 'filmfadedf', 'filmsummerf', 'filmframe', 'vhs', 'vhsplay', 'rec', 'datestamp', 'super8', 'filmstrip', 'polaroid', 'slide', 'viewfinder', 'oldfilm', 'scratched', 'grain', 'sepia', 'bw', 'bwgrain', 'bwcold', 'bwwarm', 'noir', 'crt']],
  ['Luz', ['lightbeam', 'laser', 'laserblue', 'flare', 'flareblue', 'leakwarm', 'leakpink', 'leakblue', 'leakmove', 'bokehlights', 'bokehcolor', 'starfilter', 'sunrays', 'neon', 'neonpink', 'neongreen', 'edgecolor', 'edgecolordark', 'rainbow', 'aurora', 'led']],
  ['Clima y fiesta', ['snowglobe', 'frost', 'snow', 'blizzard', 'rain', 'storm', 'fog', 'lightning', 'dust', 'sparkles', 'glitter', 'starsky', 'fairydust', 'confetti', 'fireworks', 'hearts', 'bubbles', 'partylights', 'golddust']],
  ['Arte', ['sketch', 'colorpencil', 'charcoal', 'crosshatch', 'watercolor', 'oil', 'cartoon', 'comic', 'comicbook', 'halftone', 'popart', 'engraving', 'sumie', 'stainedglass', 'hexagons', 'pointillism', 'pastel', 'neonedges', 'ink', 'emboss', 'duotone', 'duopinkblue', 'duoorange', 'duopurple', 'duored', 'crossprocess', 'colorshift', 'thermal', 'nightvision', 'xray', 'infrared']],
  // only moves: the photo editor drops these (EffectDef.motion)
  ['Movimiento', ['shake', 'vibrate', 'quake', 'pulse', 'beatzoom', 'softzoom', 'rock', 'bounce', 'flash', 'strobe', 'echo', 'doubleexp']],
];

/** Reviewed out of the gallery on 24 Dec 2026 (near copies or weak); still applied when a project uses them. */
export const HIDDEN_EFFECTS = ['kaleido8', 'neonblue', 'colorshift2', 'mirrorr', 'jpeg'];

const byId = new Map(EFFECTS.map((e) => [e.id, e]));
export const effectDef = (id: string | undefined) => (id ? byId.get(id) : undefined);
