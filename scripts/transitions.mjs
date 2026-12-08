// Builds the catalog of extra transitions (src/lib/glTransitions.json) from GL Transitions (MIT / BSD,
// https://gl-transitions.com, npm "gl-transitions"): small WebGL programs that mix the two clips. Only the ones that
// need nothing but the two pictures (no extra texture files). Their settings are fixed to the authors' defaults.
//
// It also draws every one's still tile (the middle of the transition, A → B) into one picture,
// public/transitions/thumbs.webp (96×56 each, catalog order, 20 per row), so the panels open at once and a program is
// only compiled when the pointer is on its tile. Uses Playwright's Chromium, or Google Chrome when that isn't installed.
//
//   node scripts/transitions.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
let list;
try {
  list = JSON.parse(readFileSync(require.resolve('gl-transitions/gl-transitions.json'), 'utf8'));
} catch {
  list = await (await fetch('https://cdn.jsdelivr.net/npm/gl-transitions@3.4.0/gl-transitions.json')).json();
}

// Spanish words (names read "noun adjective" in Spanish, so two-word names are turned around)
const ES = {
  Accordion: 'Acordeón', Aperture: 'Apertura', Arrow: 'Flecha', Ascii: 'ASCII', Away: 'Fuera', Band: 'Banda', Bands: 'Bandas', Bead: 'Cuenta', Billow: 'Oleaje',
  Bite: 'Mordisco', Blast: 'Estallido', Bleed: 'Mancha', Blend: 'Mezcla', Blinds: 'Persianas', Blink: 'Parpadeo', Block: 'Bloque', Blocks: 'Bloques', Bloom: 'Resplandor',
  Blossom: 'Flor', Blur: 'Desenfoque', Bokeh: 'Bokeh', Book: 'Libro', Bottleneck: 'Embudo', Bottom: 'Abajo', Bounce: 'Rebote', Bow: 'Lazo', Break: 'Rotura', Brick: 'Ladrillos',
  Brush: 'Pincel', Bucket: 'Cubo', Burn: 'Quemado', Burst: 'Estallido', Butterfly: 'Mariposa', Camera: 'Cámara', Card: 'Carta', Cascade: 'Cascada', Cell: 'Celda',
  Charges: 'Cargas', Chessboard: 'Ajedrez', Circle: 'Círculo', Circles: 'Círculos', Cleave: 'Corte', Clock: 'Reloj', Close: 'Cerrar', Clothesline: 'Tendedero', Cloud: 'Nube',
  Code: 'Código', Coin: 'Moneda', Collage: 'Collage', Collapse: 'Derrumbe', Color: 'Color', Comb: 'Peine', Comic: 'Cómic', Condensation: 'Vaho', Conveyor: 'Cinta',
  Coords: 'Coordenadas', Core: 'Núcleo', Corner: 'Esquina', Cover: 'Cubrir', Crankshaft: 'Cigüeñal', Craze: 'Grietas', Crazy: 'Loco', Cross: 'Cruzado', Crosshatch: 'Trama',
  Crumble: 'Desmoronar', Crumple: 'Arrugar', Cube: 'Cubo', Curl: 'Rizo', Curtain: 'Telón', Curtains: 'Cortinas', Curved: 'Curvo', Cylinder: 'Cilindro', Cymatics: 'Cimática',
  Dam: 'Presa', Datamosh: 'Datamosh', Deal: 'Reparto', Defocus: 'Desenfoque', Deinterleave: 'Desentrelazar', Develop: 'Revelado', Diamond: 'Rombo', Diffuse: 'Difuso',
  Directional: 'Direccional', Disc: 'Disco', Disintegrate: 'Desintegrar', Displace: 'Desplazar', Dissolve: 'Disolución', Distance: 'Distancia', Dither: 'Tramado', Dive: 'Inmersión',
  Domino: 'Dominó', Donut: 'Dónut', Doom: 'Doom', Doorway: 'Puerta', Dots: 'Lunares', Drape: 'Cortina', Dreamy: 'Sueño', Drift: 'Deriva', Drip: 'Goteo', Drop: 'Gota',
  Duotone: 'Duotono', Eased: 'Suave', Echo: 'Eco', Edge: 'Borde', Equalizer: 'Ecualizador', Eye: 'Ojo', Faceted: 'Facetado', Fade: 'Fundido', Faint: 'Desmayo', Fall: 'Caída',
  False: 'Falso', Feed: 'Avance', Field: 'Campo', Fill: 'Relleno', Film: 'Película', Fingers: 'Dedos', Fisheye: 'Ojo de pez', Flame: 'Llama', Flap: 'Solapa', Flare: 'Destello',
  Flash: 'Flash', Flicker: 'Parpadeo', Flight: 'Vuelo', Flip: 'Voltear', Flow: 'Flujo', Flower: 'Flor', Flutter: 'Aleteo', Fly: 'Mosca', Fold: 'Pliegue', Frost: 'Escarcha',
  Fun: 'Divertido', Funnel: 'Embudo', Fur: 'Pelaje', Gallery: 'Galería', Gape: 'Abertura', Geometric: 'Geométrico', Glass: 'Cristal', Glint: 'Brillo', Glitch: 'Falla',
  Glitter: 'Purpurina', Globe: 'Globo', Glow: 'Brillo', Golden: 'Dorada', Gooey: 'Viscoso', Gravity: 'Gravedad', Grayscale: 'Gris', Grid: 'Cuadrícula', Halftone: 'Semitono',
  Haze: 'Calima', Heart: 'Corazón', Heat: 'Calor', Herringbone: 'Espiga', Hexagonalize: 'Hexágonos', Hinged: 'Bisagra', Hold: 'Pausa', Hologram: 'Holograma', Honey: 'Miel',
  Honeycomb: 'Panal', Hop: 'Salto', Horizontal: 'Horizontal', Hsv: 'HSV', Hyperbolic: 'Hiperbólico', In: 'Dentro', Inchworm: 'Oruga', Ink: 'Tinta', Inset: 'Recuadro',
  Inside: 'Dentro', Interlace: 'Entrelazado', Inverted: 'Invertida', Iris: 'Iris', Kaleido: 'Calidoscopio', Kaleidoscope: 'Calidoscopio', Keyhole: 'Cerradura', Kite: 'Cometa',
  Knead: 'Amasar', Lanterns: 'Farolillos', Layers: 'Capas', Layout: 'Diseño', Leader: 'Cola', Leaf: 'Hoja', Led: 'LED', Left: 'Izquierda', Lens: 'Lente',
  Lichtenberg: 'Lichtenberg', Lift: 'Elevar', Light: 'Luz', Lightning: 'Rayo', Lights: 'Luces', Line: 'Línea', Lines: 'Líneas', Liquid: 'Líquido', Lissajous: 'Lissajous',
  Lost: 'Perdida', Luminance: 'Luminancia', Marbling: 'Marmolado', Melt: 'Derretir', Memories: 'Recuerdos', Micro: 'Micro', Moire: 'Moaré', Morph: 'Transformar',
  Mosaic: 'Mosaico', Motion: 'Movimiento', Multiply: 'Multiplicar', Nightfall: 'Anochecer', Noise: 'Ruido', Off: 'Apagado', Open: 'Abrir', Out: 'Fuera', Outline: 'Contorno',
  Over: 'Encima', Overexposure: 'Sobreexposición', Packing: 'Empaque', Page: 'Página', Paint: 'Pintura', Pan: 'Barrido', Panel: 'Panel', Panels: 'Paneles', Paper: 'Papel',
  Parallax: 'Paralaje', Parametric: 'Paramétrico', Paste: 'Pegar', Perforate: 'Perforar', Perlin: 'Perlin', Phase: 'Fase', Photo: 'Foto', Pin: 'Chincheta', Pinch: 'Pellizco',
  Pinwheel: 'Molinillo', Pixel: 'Píxel', Pixelize: 'Pixelar', Plane: 'Avión', Plasma: 'Plasma', Plus: 'Cruz', Point: 'Punto', Polka: 'Lunares', Pop: 'Pop', Poster: 'Póster',
  Power: 'Potente', Primary: 'Primarias', Print: 'Serigrafía', Prisms: 'Prismas', Projector: 'Proyector', Puddle: 'Charco', Punch: 'Golpe', Pupil: 'Pupila', Push: 'Empujar',
  Puzzle: 'Puzle', Quad: 'Cuádruple', Quadtree: 'Cuadrantes', Radial: 'Radial', Rain: 'Lluvia', Random: 'Aleatorio', Rays: 'Rayos', Reassemble: 'Reensamblar',
  Rectangle: 'Rectángulo', Reeded: 'Estriado', Reels: 'Rodillos', Reflection: 'Reflejo', Reflow: 'Refluir', Refraction: 'Refracción', Relief: 'Relieve', Reversal: 'Inversión',
  Revolve: 'Girar', Ribbon: 'Cinta', Rift: 'Grieta', Right: 'Derecha', Ring: 'Anillo', Rings: 'Anillos', Ripple: 'Ondas', Rise: 'Subida', Roll: 'Rodar', Rolls: 'Rodillos',
  Rotate: 'Rotar', Runway: 'Pasarela', Sand: 'Arena', Sawtooth: 'Dientes de sierra', Scale: 'Escala', Scaled: 'Escalado', Scrawler: 'Garabato', Screen: 'Pantalla',
  Sequin: 'Lentejuela', Settle: 'Asentar', Shake: 'Temblor', Shatter: 'Romper', Shockwave: 'Onda expansiva', Shore: 'Orilla', Shred: 'Triturar', Shuffle: 'Barajar',
  Shutter: 'Obturador', Signal: 'Señal', Simple: 'Simple', Sink: 'Sumidero', Sketch: 'Boceto', Sky: 'Cielo', Slash: 'Tajo', Slices: 'Rodajas', Slide: 'Deslizar',
  Slides: 'Diapositivas', Slit: 'Rendija', Slot: 'Tragaperras', Smoke: 'Humo', Snake: 'Serpiente', Snap: 'Chasquido', Snapshot: 'Instantánea', Snowflake: 'Copo de nieve',
  Soak: 'Empapar', Soap: 'Jabón', Source: 'Fuente', Speed: 'Velocidad', Sphere: 'Esfera', Spin: 'Giro', Spinning: 'Giratoria', Spiral: 'Espiral', Splatter: 'Salpicadura',
  Split: 'Dividir', Spotlight: 'Foco', Squares: 'Cuadrados', Squeeze: 'Estrujar', Star: 'Estrella', Static: 'Estática', Steamroll: 'Apisonadora', Stereo: 'Estéreo',
  Sticky: 'Pegajoso', Stop: 'Stop', Stratify: 'Estratos', Streaks: 'Estelas', Stretch: 'Estirar', Strip: 'Tira', Strobe: 'Estroboscopio', Stroke: 'Trazo', Subdivide: 'Subdividir',
  Swap: 'Intercambio', Swim: 'Nadar', Swipe: 'Deslizar', Swirl: 'Remolino', Tableau: 'Cuadro', Tangent: 'Tangente', Tear: 'Desgarro', Thread: 'Hilo', Through: 'A través',
  Throw: 'Lanzar', Tie: 'Lazo', Tile: 'Mosaico', Tiles: 'Baldosas', Tilt: 'Inclinar', Top: 'Arriba', Toss: 'Lanzar', Tracking: 'Desfase', Triangle: 'Triángulo', Truchet: 'Truchet',
  Tumble: 'Voltereta', Tunnel: 'Túnel', Turn: 'Giro', Tv: 'TV', Twist: 'Torsión', Umbrella: 'Paraguas', Unbox: 'Desempaquetar', Undulating: 'Ondulante', Unstack: 'Desapilar',
  Unstir: 'Separar', Up: 'Arriba', Vanish: 'Desaparecer', Vaporize: 'Vaporizar', Vertical: 'Vertical', Vhs: 'VHS', Viewer: 'Visor', Viscous: 'Viscoso', Vortex: 'Vórtice',
  Wall: 'Pared', Warp: 'Deformar', Wash: 'Lavado', Water: 'Agua', Watercolor: 'Acuarela', Waterfall: 'Cascada', Wave: 'Ola', Wedge: 'Cuña', Whip: 'Látigo', Whirlwind: 'Torbellino',
  Whittle: 'Tallar', Wind: 'Viento', Window: 'Ventana', Wipe: 'Barrido', Wormhole: 'Agujero de gusano', Wrap: 'Envolver', Wrench: 'Llave', Xor: 'XOR', Zoom: 'Zoom',
};

// whole names that read better than word by word
const ES_NAME = {"BeadUp": "Cuentas arriba", "BowTie": "Pajarita", "BowTieHorizontal": "Pajarita horizontal", "BurnThrough": "Quemar", "ButterflyWaveScrawler": "Mariposa ondulada", "CardDeal": "Repartir cartas", "CirclePacking": "Círculos apilados", "ColorPanelWipe": "Barrido paneles de color", "ColorCoords": "Coordenadas de color", "ColorDistance": "Distancia de color", "ColorPhase": "Fase de color", "ColorWrap": "Envolver color", "CornerPin": "Esquinas", "CrazyParametricFun": "Paramétrico loco", "DefocusBlur": "Desenfoque", "DirectionalEased": "Direccional suave", "DirectionalScaled": "Direccional con escala", "DoomMelt": "Derretir retro", "Dreamy": "Soñador", "DreamyZoom": "Zoom soñador", "FadeColor": "Fundido a color", "FadeGrayscale": "Fundido en gris", "FallOver": "Caer", "HsvFade": "Fundido HSV", "LeftRight": "Izquierda a derecha", "TopBottom": "Arriba a abajo", "LedWall": "Pared LED", "MicroBrickCascade": "Cascada de microladrillos", "PolkaDotsCurtain": "Telón de lunares", "PopIn": "Aparecer", "RandomSquares": "Cuadrados aleatorios", "RotateScaleFade": "Girar y desvanecer", "RotateScaleVanish": "Girar y desaparecer", "ScreenPrintWipe": "Barrido serigrafía", "SimpleZoomOut": "Alejar simple", "SimpleZoom": "Acercar simple", "SlideAwayRight": "Deslizar a la derecha", "SlideProjector": "Proyector de diapositivas", "SnakeBlockWipe": "Barrido serpiente", "SpinningTop": "Peonza", "SpiralBlockWipe": "Barrido espiral de bloques", "SplitFlap": "Panel de aeropuerto", "SplitSlideInHorizontal": "Dividir y entrar horizontal", "SplitSlideInOutHorizontal": "Dividir entrar y salir horizontal", "SplitSlideInOutVertical": "Dividir entrar y salir vertical", "SplitSlideInVertical": "Dividir y entrar vertical", "SplitSlideOutHorizontal": "Dividir y salir horizontal", "SplitSlideOutVertical": "Dividir y salir vertical", "StopMotion": "Stop motion", "StretchSlide": "Deslizar estirando", "StripDatamoshGlitch": "Falla datamosh", "StrobeToss": "Lanzar con estroboscopio", "TangentMotionBlur": "Desenfoque de movimiento", "TvLostSignal": "TV sin señal", "TvRoll": "TV rodando", "TvStatic": "Estática de TV", "TvTurnOff": "Apagar TV", "UndulatingBurnOut": "Quemado ondulante", "ViscousFingers": "Dedos viscosos", "VhsTracking": "Desfase VHS", "WarpSpeed": "Velocidad warp", "WhipPan": "Barrido rápido", "WhipSpin": "Giro rápido", "WhipTilt": "Inclinación rápida", "ZoomInCircles": "Zoom en círculos", "ZoomInOut": "Acercar y alejar", "ZoomWipeLeft": "Zoom con barrido ←", "ZoomWipeRight": "Zoom con barrido →", "XorWipe": "Barrido XOR", "SourceSink": "Fuente y sumidero", "PointCharges": "Cargas", "PinchLift": "Pellizcar y elevar", "ProjectorThrow": "Proyector", "FieldReversal": "Campo invertido", "EchoSlide": "Deslizar con eco", "LensPush": "Empujar con lente", "ParallaxPush": "Empujar con paralaje", "QuadTurn": "Giro en cuatro", "LineFeed": "Salto de línea", "FilmLeader": "Cuenta atrás de cine", "HorizontalHold": "Desfase horizontal", "CoinSettle": "Moneda"};

const words = (name) => name.match(/[A-Z][a-z]*|[a-z]+|\d+/g) ?? [name];
const es = (name) => {
  if (ES_NAME[name]) return ES_NAME[name];
  const w = words(name).map((x) => ES[x] ?? x);
  const out = (w.length === 2 ? [w[1], w[0].toLowerCase()] : w.map((x, i) => (i ? x.toLowerCase() : x))).join(' ');
  return out.charAt(0).toUpperCase() + out.slice(1);
};
const en = (name) => words(name).join(' ');

// CapCut-like groups, by what the transition does
const CAT = (t) => {
  const n = t.name;
  const tags = new Set(t.tags ?? []);
  const has = (re) => re.test(n);
  if (has(/Glitch|Tv|Vhs|Static|Datamosh|Ascii|CodeRain|LedWall|Pixel|Mosaic|Deinterleave|Interlace/)) return 'falla';
  if (has(/Flash|Burn|Light|Glow|Glint|Bloom|Flare|Overexposure|Lightning|Lantern|Glitter|Nightfall|Spotlight|Strobe/)) return 'luz';
  if (has(/Blur|Defocus|Bokeh|Dreamy|Frost|Haze|Condensation|Faint|Smoke/)) return 'desenfocar';
  if (has(/Cube|Page|Book|Paper|Fold|Flip|Doorway|Sphere|Globe|Revolve|Tumble|Card|Domino|Roll|Cylinder|Unbox|Curl|Tableau|Gallery|Plane|Swap|Runway|Projector/) || tags.has('3d')) return '3d';
  if (has(/Zoom|Whip|Camera|Tunnel|Warp|Lens|Wormhole|Speed|Shake|Dive|Spin|Rotate|Pinwheel|Whirl/) || tags.has('zoom')) return 'camara';
  if (has(/Slide|Push|Directional|LeftRight|TopBottom|Split|Squeeze|Stretch|Conveyor|Echo|Parallax|Swipe|Slides|Reels|Cover|Open|Close/) || tags.has('slide') || tags.has('push')) return 'deslizar';
  if (has(/Wipe|Iris|Circle|Heart|Star|Keyhole|Diamond|Clock|Window|Blinds|Curtain|Shutter|Aperture|Pupil|Eye|Bow|Kite|Cross|Plus|Arrow|Leaf|Flower|Snowflake|Donut|Rect|Squares|Chess|Comb|Rings/) || tags.has('wipe') || tags.has('iris') || tags.has('shape')) return 'mascara';
  if (has(/Ripple|Swirl|Morph|Water|Wave|Vortex|Kaleido|Shatter|Shockwave|Melt|Liquid|Pinch|Fisheye|Drop|Drip|Gooey|Honey|Ink|Funnel|Bottleneck|Knead|Crumple|Refraction|Glass|Gravity|Puddle|Soap|Wind|Flow/) || tags.has('distort') || tags.has('liquid') || tags.has('water')) return 'distorsion';
  if (has(/Fade|Dissolve|Blend|Duotone|Hsv|Color|Multiply|Phase|Develop|Dither|Noise|Perlin|Plasma|Marbling|Watercolor|Sketch|Halftone/) || tags.has('fade') || tags.has('dissolve') || tags.has('blend')) return 'basico';
  return 'creativas';
};

/** the transition's settings, fixed to their defaults (uniforms become constants) */
function inline(t) {
  let src = t.glsl;
  for (const [name, type] of Object.entries(t.paramsTypes ?? {})) {
    const v = t.defaultParams?.[name];
    const lit = (x) => {
      if (type === 'int') return String(Math.round(x));
      if (type === 'bool') return x ? 'true' : 'false';
      if (typeof x === 'number') return Number.isInteger(x) ? `${x}.0` : String(x);
      return String(x);
    };
    const value = Array.isArray(v) ? `${type}(${v.map(lit).join(', ')})` : lit(v);
    src = src.replace(new RegExp(`uniform\\s+${type}\\s+${name}\\s*;[^\\n]*`), `const ${type} ${name} = ${value};`);
  }
  return src;
}

const out = [];
for (const t of list) {
  if (t.textures?.length) continue; // needs picture files
  if (!/MIT|BSD/i.test(t.license ?? '')) continue;
  const glsl = inline(t);
  if (/uniform\s+(?!sampler2D\s+(from|to)\b)/.test(glsl.replace(/uniform\s+float\s+(progress|ratio)\s*;/g, ''))) continue; // a setting we couldn't fix
  out.push({ id: `gl:${t.name}`, n: { es: es(t.name), en: en(t.name) }, c: CAT(t), a: (t.author ?? '').replace(/\s*<[^>]*>/g, '').trim(), l: t.license, glsl });
}
writeFileSync(join(root, 'src', 'lib', 'glTransitions.json'), JSON.stringify(out));
const by = {};
for (const t of out) by[t.c] = (by[t.c] ?? 0) + 1;
console.log(`${out.length} transiciones`, by);

// --- the still tiles ---
const { chromium } = await import('playwright');
const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ args }).catch(() => chromium.launch({ channel: 'chrome', args })); // or the installed Chrome
const page = await browser.newPage();
const webp = await page.evaluate(async (list) => {
  const TW = 96, TH = 56, COLS = 20;
  // two little scenes of our own (A: sunset over mountains, B: a sunny day, city by a field) instead of letters
  const scene = (x, w, h, which) => {
    const sky = x.createLinearGradient(0, 0, 0, h);
    if (which === 'A') {
      sky.addColorStop(0, '#3b2a6b'); sky.addColorStop(0.55, '#f2706b'); sky.addColorStop(1, '#ffc46b');
      x.fillStyle = sky; x.fillRect(0, 0, w, h);
      x.fillStyle = '#fff1b8'; x.beginPath(); x.arc(w * 0.62, h * 0.62, h * 0.2, 0, Math.PI * 2); x.fill();
      const hill = (c, pts) => { x.fillStyle = c; x.beginPath(); x.moveTo(0, h); pts.forEach(([a, b]) => x.lineTo(a * w, b * h)); x.lineTo(w, h); x.fill(); };
      hill('#7a3e6e', [[0, 0.7], [0.18, 0.45], [0.36, 0.66], [0.55, 0.4], [0.8, 0.68], [1, 0.5]]);
      hill('#3c2350', [[0, 0.82], [0.25, 0.62], [0.5, 0.84], [0.72, 0.66], [1, 0.8]]);
    } else {
      sky.addColorStop(0, '#3fa4f0'); sky.addColorStop(0.7, '#bfe6ff');
      x.fillStyle = sky; x.fillRect(0, 0, w, h);
      x.fillStyle = 'rgba(255,255,255,.9)';
      [[0.2, 0.2], [0.3, 0.17], [0.72, 0.26]].forEach(([a, b]) => { x.beginPath(); x.arc(a * w, b * h, h * 0.08, 0, Math.PI * 2); x.fill(); });
      const bs = [[0.05, 0.4], [0.13, 0.28], [0.22, 0.46], [0.3, 0.2], [0.4, 0.36], [0.5, 0.3], [0.6, 0.44], [0.7, 0.24], [0.8, 0.38], [0.9, 0.32]];
      bs.forEach(([a, b], i) => {
        x.fillStyle = i % 2 ? '#8796ad' : '#a7b3c6';
        x.fillRect(a * w, b * h + h * 0.18, w * 0.085, h);
        x.fillStyle = 'rgba(255,240,180,.8)';
        for (let y = b * h + h * 0.24; y < h * 0.7; y += h * 0.08) x.fillRect(a * w + w * 0.02, y, w * 0.045, h * 0.025);
      });
      const f = x.createLinearGradient(0, h * 0.68, 0, h);
      f.addColorStop(0, '#5cc25a'); f.addColorStop(1, '#2f8f3a');
      x.fillStyle = f; x.fillRect(0, h * 0.68, w, h);
      x.strokeStyle = 'rgba(255,255,255,.7)'; x.lineWidth = Math.max(1, h / 60);
      x.beginPath(); x.ellipse(w / 2, h * 0.86, w * 0.16, h * 0.07, 0, 0, Math.PI * 2); x.stroke();
    }
  };
  const face = (which) => {
    const c = document.createElement('canvas');
    c.width = TW;
    c.height = TH;
    scene(c.getContext('2d'), TW, TH, which); // keep in sync with face() in src/components/TransitionGallery.tsx
    return c;
  };
  const A = face('A');
  const B = face('B');
  const glc = document.createElement('canvas');
  glc.width = TW;
  glc.height = TH;
  const gl = glc.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true });
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const tex = (img, unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  };
  tex(A, 0);
  tex(B, 1);
  const sheet = document.createElement('canvas');
  sheet.width = TW * COLS;
  sheet.height = TH * Math.ceil(list.length / COLS);
  const sx = sheet.getContext('2d');
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const vs = sh(gl.VERTEX_SHADER, 'attribute vec2 p; varying vec2 _uv; void main(){ _uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }');
  list.forEach((glsl, i) => {
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `precision highp float;
varying vec2 _uv;
uniform sampler2D from;
uniform sampler2D to;
uniform float progress;
uniform float ratio;
vec4 getFromColor(vec2 uv) { return texture2D(from, uv); }
vec4 getToColor(vec2 uv) { return texture2D(to, uv); }
${glsl}
void main() { gl_FragColor = transition(_uv); }`));
    gl.bindAttribLocation(prog, 0, 'p');
    gl.linkProgram(prog);
    const x = (i % COLS) * TW;
    const y = Math.floor(i / COLS) * TH;
    sx.fillStyle = '#000';
    sx.fillRect(x, y, TW, TH);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);
    gl.uniform1i(gl.getUniformLocation(prog, 'from'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'to'), 1);
    gl.uniform1f(gl.getUniformLocation(prog, 'progress'), 0.5);
    gl.uniform1f(gl.getUniformLocation(prog, 'ratio'), TW / TH);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    sx.drawImage(glc, x, y);
    gl.deleteProgram(prog);
  });
  const blob = await new Promise((r) => sheet.toBlob(r, 'image/webp', 0.82));
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}, out.map((t) => t.glsl));
await browser.close();
mkdirSync(join(root, 'public', 'transitions'), { recursive: true });
writeFileSync(join(root, 'public', 'transitions', 'thumbs.webp'), Buffer.from(webp));
console.log(`miniaturas: ${(webp.length / 1024).toFixed(0)} KB`);
