/** What a long loader says while it works: short steps that rotate, and a tip about Leo underneath. Spanish (UI keys). */
/** the rotating steps depend on the job (`context` of AiLoader); 'general' fits anything */
export const LOADING_STEPS = {
  general: ['Despertando la IA…', 'Preparando todo…', 'Trabajando en tu dispositivo…', 'Casi listo…'],
  face: ['Despertando la IA…', 'Buscando caras…', 'Midiendo la luz…', 'Llenando los colores…', 'Preparando las brochas…', 'Mezclando tonos de piel…', 'Pintando las miniaturas…', 'Casi listo…'],
  captions: ['Despertando la IA…', 'Escuchando el audio…', 'Reconociendo las palabras…', 'Poniendo los tiempos…', 'Escribiendo los subtítulos…'],
  voice: ['Despertando la IA…', 'Escuchando la voz…', 'Quitando el ruido…', 'Ecualizando…', 'Igualando el volumen…'],
  photo: ['Despertando la IA…', 'Mirando la foto…', 'Midiendo la luz…', 'Retocando los detalles…', 'Casi listo…'],
} as const;
export type LoadingContext = keyof typeof LOADING_STEPS;

const LOADING_TIPS = [
  'Pausa un vídeo en el fotograma que quieras y edítalo como una foto.',
  'Quita el fondo de una foto o un vídeo con IA, sin pantalla verde.',
  'Con «Borrar» la IA rellena lo que quites de la foto.',
  'Crea subtítulos automáticos: la IA escucha el audio en tu dispositivo.',
  'Aísla la voz y quita el ruido de fondo de un vídeo.',
  'El estabilizador quita el temblor de un vídeo grabado a mano.',
  'La cámara lenta fluida inventa los fotogramas que faltan.',
  'Usa fotogramas clave para mover, girar o hacer zoom con el tiempo.',
  'Con el imán, los clips se pegan exactos al cursor y a otros clips.',
  'Carga tus propios filtros .cube (LUT) para darle tu estilo.',
  'La croma (pantalla verde) quita un color de fondo al momento.',
  'Mantén pulsado el botón de comparar para ver el antes y el después.',
  'En «Maquillar a mano», «Hazlo por mí» pinta el paso por ti.',
  'El tutorial de maquillaje te marca en la cara por dónde pasar la brocha.',
  'Todo se hace en tu dispositivo: tus fotos y vídeos no se suben a ningún sitio.',
  'Leo es gratis de verdad: sin marca de agua, sin cuentas y sin anuncios.',
  'Exporta a la resolución y los fps de tu vídeo, sin perder calidad.',
  'Añade música de la biblioteca: la IA la escucha para encontrar la que encaja.',
  'Hay cientos de efectos de texto y plantillas listos para usar.',
  'Copia los ajustes de un clip y pégalos en otros de una vez.',
];

/** only on phones and tablets (touch) */
const LOADING_TIPS_PHONE = [
  'Pellizca con dos dedos para hacer zoom en la foto mientras editas.',
  'Al recortar un clip, el móvil vibra un poco cuando se pega al cursor.',
  'Gira la foto con dos dedos: se queda pegada a 0° y 90°.',
];

/** only on computers (keyboard and mouse) */
const LOADING_TIPS_DESKTOP = [
  '⌘Z / Ctrl+Z deshace paso a paso dentro de cada herramienta.',
  'Arrastra el cursor de la línea de tiempo: se pega al inicio y al final de cada clip.',
  'Haz zoom en la foto con ⌘ / Ctrl + la rueda del ratón.',
];

/** the tips that make sense on this device */
export function loadingTips() {
  const touch = typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || matchMedia('(max-width: 820px)').matches);
  return [...LOADING_TIPS, ...(touch ? LOADING_TIPS_PHONE : LOADING_TIPS_DESKTOP)];
}
