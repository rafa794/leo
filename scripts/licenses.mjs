// Collects the licenses of every library that goes into Leo (and of the models, fonts and stickers it uses)
// into public/licenses.json, shown in the app under "Licencias y créditos". Runs before every build.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));

// Node-only pieces that are never put inside the app (they'd only add noise)
const NOT_SHIPPED = [/^@img\//, /^sharp$/, /^onnxruntime-node$/, /^@capacitor\/android$/, /^@capacitor\/cli$/];

const seen = new Map();

function findPkgDir(name, fromDir) {
  try {
    return dirname(createRequire(join(fromDir, 'package.json')).resolve(`${name}/package.json`));
  } catch {
    let d = fromDir;
    while (true) {
      const cand = join(d, 'node_modules', name);
      if (existsSync(join(cand, 'package.json'))) return cand;
      const up = dirname(d);
      if (up === d) return null;
      d = up;
    }
  }
}

function licenseText(dir) {
  const f = readdirSync(dir).find((x) => /^(licen[cs]e|copying|notice)(\.(md|txt))?$/i.test(x));
  const notice = readdirSync(dir).find((x) => /^notice(\.(md|txt))?$/i.test(x));
  let text = f ? readFileSync(join(dir, f), 'utf8') : '';
  if (notice && notice !== f) text += '\n\n' + readFileSync(join(dir, notice), 'utf8');
  return text.trim();
}

function walk(name, fromDir) {
  if (NOT_SHIPPED.some((r) => r.test(name))) return;
  const dir = findPkgDir(name, fromDir);
  if (!dir) return;
  const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const key = `${pj.name}@${pj.version}`;
  if (seen.has(key)) return;
  let license = pj.license ?? pj.licenses ?? 'desconocida';
  if (Array.isArray(license)) license = license.map((l) => l.type ?? l).join(' OR ');
  if (typeof license === 'object') license = license.type;
  const author = typeof pj.author === 'string' ? pj.author : pj.author?.name;
  const repo = typeof pj.repository === 'string' ? pj.repository : pj.repository?.url;
  seen.set(key, { name: pj.name, version: pj.version, license, author: author ?? '', url: (pj.homepage ?? repo ?? '').replace(/^git\+/, '').replace(/\.git$/, ''), text: licenseText(dir) });
  for (const dep of Object.keys(pj.dependencies ?? {})) walk(dep, dir);
}

const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
for (const dep of Object.keys(rootPkg.dependencies ?? {})) walk(dep, root);
// the desktop app's engine
for (const dep of ['electron']) {
  const dir = findPkgDir(dep, root);
  if (dir) {
    const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    seen.set(`${pj.name}@${pj.version}`, {
      name: pj.name,
      version: pj.version,
      license: pj.license,
      author: 'Electron contributors / OpenJS Foundation',
      url: 'https://www.electronjs.org',
      text: licenseText(dir) + '\n\nIncluye Chromium y sus componentes; sus licencias completas van dentro de la app (LICENSES.chromium.html).',
    });
  }
}

const libraries = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));

// a few packages don't ship their license file: use the standard text of their license
const STD = {
  MIT: (who) => `MIT License\n\nCopyright (c) ${who}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  ISC: (who) => `ISC License\n\nCopyright (c) ${who}\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
};
const apacheFull = libraries.find((l) => l.license === 'Apache-2.0' && /Apache License\s+Version 2\.0/.test(l.text) && l.text.length > 8000)?.text ?? '';
const OWNERS = { 'onnxruntime-web': 'Microsoft Corporation', 'onnxruntime-common': 'Microsoft Corporation', '@mediapipe/tasks-vision': 'Google LLC' };
for (const l of libraries) {
  if (l.text) continue;
  const who = OWNERS[l.name] ?? (l.author || `the ${l.name} authors`);
  if (STD[l.license]) l.text = STD[l.license](who);
  else if (l.license === 'Apache-2.0' && apacheFull) l.text = `Copyright ${who}\n\n` + apacheFull;
}

const fluent = join(root, 'public', 'stickers', 'LICENSE-fluentui-emoji.txt');

// the fonts for texts (scripts/fonts.mjs): one line per licence, with every family under it
/** the authors of the GL transitions in the catalog */
function glAuthors() {
  const f = join(root, 'src', 'lib', 'glTransitions.json');
  if (!existsSync(f)) return 'sus autores';
  return [...new Set(JSON.parse(readFileSync(f, 'utf8')).map((t) => t.a.trim()).filter(Boolean))].join(', ');
}

function fontCredits() {
  const file = join(root, 'src', 'lib', 'fonts.json');
  if (!existsSync(file)) return [];
  const fonts = JSON.parse(readFileSync(file, 'utf8'));
  const by = new Map();
  for (const f of fonts) by.set(f.license, [...(by.get(f.license) ?? []), f.family]);
  return [...by].map(([license, families]) => ({
    name: `Fuentes de los textos (Google Fonts, vía Fontsource) — ${license === 'OFL-1.1' ? 'SIL Open Font License 1.1' : license}`,
    license,
    url: 'https://fontsource.org',
    note: `Vienen con la app (public/fonts). ${families.join(', ')}.`,
    // each font's copyright line, then the licence text once
    text: (() => {
      const texts = fonts.filter((f) => f.license === license).map((f) => join(root, 'public', 'fonts', f.id, 'LICENSE.txt')).filter((x) => existsSync(x)).map((x) => readFileSync(x, 'utf8'));
      if (license !== 'OFL-1.1') return texts[0]?.trim() ?? ''; // Apache: the same text for all (no per-font notice)
      const body = texts[0]?.split(/\n-{20,}/).slice(1).join('\n' + '-'.repeat(59)) ?? '';
      const owners = texts.map((t) => t.split(/\n\s*\n/)[0].trim());
      return `${owners.join('\n')}\n\n${license === 'OFL-1.1' ? 'This Font Software is licensed under the SIL Open Font License, Version 1.1.\n' : ''}${'-'.repeat(59)}${body}`.trim();
    })(),
  }));
}
const resources = [
  { name: 'Whisper (OpenAI) — subtítulos automáticos', license: 'MIT', url: 'https://github.com/openai/whisper', note: 'Modelos onnx-community/whisper-base, whisper-small y whisper-large-v3-turbo; se descargan la primera vez que generas subtítulos.' },
  { name: 'MediaPipe Selfie Multiclass (Google) — quitar fondo', license: 'Apache-2.0', url: 'https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter', note: 'Modelo selfie_multiclass_256x256; se descarga la primera vez que quitas el fondo.' },
  { name: 'RNNoise (Xiph.Org / Jean-Marc Valin) — aislar o quitar voz', license: 'BSD-3-Clause', url: 'https://github.com/xiph/rnnoise' },
  { name: 'LaMa (Samsung AI Center) — «Borrar con IA» en alta calidad', license: 'Apache-2.0', url: 'https://github.com/advimman/lama', note: 'big-lama exportado a ONNX por Carve (huggingface.co/Carve/LaMa-ONNX, Apache-2.0); se descarga la primera vez (~200 MB). En Android, «Borrar en vídeo» usa los mismos pesos convertidos a ncnn (~97 MB).' },
  { name: 'Opus-MT (Helsinki-NLP, Universidad de Helsinki) — «Traductor de vídeo»', license: 'CC-BY-4.0', url: 'https://github.com/Helsinki-NLP/Opus-MT', note: 'Versiones ONNX de Xenova; traducen en tu dispositivo. Cada par de idiomas se descarga la primera vez (~110 MB).' },
  { name: 'Firefox Translations (Mozilla) — «Traductor de vídeo» en Android', license: 'MPL-2.0', url: 'https://github.com/mozilla/translations', note: 'Traducen en tu dispositivo. Cada sentido se descarga la primera vez (~24 MB).' },
  { name: 'MediaPipe Interactive Segmenter «MagicTouch» (Google) — selección inteligente', license: 'Apache-2.0', url: 'https://ai.google.dev/edge/mediapipe/solutions/vision/interactive_segmenter', note: 'Toca un objeto para seleccionarlo; se descarga la primera vez (~6 MB).' },
  { name: 'MediaPipe Face Landmarker (Google) — retoque de rostro, piel y maquillaje', license: 'Apache-2.0', url: 'https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker', note: 'Encuentra los rasgos de la cara en tu dispositivo; se descarga la primera vez (~4 MB).' },
  { name: 'Real-ESRGAN general v3 (Xintao Wang et al.) — «Mejorar calidad con IA»', license: 'BSD-3-Clause', url: 'https://github.com/xinntao/Real-ESRGAN', note: 'realesr-general-x4v3, exportado a ONNX (huggingface.co/vlad-grig/realesr-general-x4v3-onnx); se descarga la primera vez (~5 MB).' },
  { name: 'LAION CLAP «larger_clap_music_and_speech» — «Buscar con IA» en Música', license: 'Apache-2.0', url: 'https://huggingface.co/laion/larger_clap_music_and_speech', note: 'Versión ONNX de Xenova; escucha la biblioteca al prepararla (instrumentos, voz) y entiende las frases de búsqueda. La parte de texto se descarga la primera vez (~125 MB).' },
  { name: 'Música: Jamendo, Wikimedia Commons, Musopen, OpenGameArt y artistas libres de Internet Archive', license: 'CC0 / CC BY', url: 'https://www.jamendo.com', note: 'Solo temas CC0, dominio público o CC BY; cada tema guarda su autor y licencia en los créditos del proyecto.' },
  { name: 'RIFE v4 (hzwer, Megvii) — «Cámara lenta fluida»', license: 'MIT', url: 'https://github.com/hzwer/Practical-RIFE', note: 'Exportado a ONNX por FuryTMP/RIFE_fp32 con el instante como entrada (walterlow/RIFE_fp32_timestep, MIT); se descarga la primera vez (~22 MB).' },
  { name: 'MI-GAN (Picsart AI Research) — borrar objetos', license: 'MIT', url: 'https://github.com/Picsart-AI-Research/MI-GAN', note: 'Modelo migan_512_places2 convertido a ONNX con el script oficial; viene con la app (public/models/migan).' },
  { name: 'OpenCV — estabilizador', license: 'Apache-2.0', url: 'https://opencv.org' },
  { name: 'opencv-mobile (nihui) — estabilizador y seguimiento en Android', license: 'Apache-2.0', url: 'https://github.com/nihui/opencv-mobile', note: 'OpenCV 4.14 reducido, dentro de la app.' },
  { name: 'Fluent Emoji (Microsoft) — stickers', license: 'MIT', url: 'https://github.com/microsoft/fluentui-emoji', text: existsSync(fluent) ? readFileSync(fluent, 'utf8').trim() : '' },
  ...fontCredits(),
  { name: 'Noto Animated Emoji (Google) — stickers animados', license: 'CC-BY-4.0', url: 'https://googlefonts.github.io/noto-emoji-animation/', note: 'Se descargan la primera vez que usas cada uno. Si los usas, menciona «Noto Emoji de Google» en la descripción de tu vídeo.' },
  { name: 'Blobmoji — stickers', license: 'Apache-2.0', url: 'https://github.com/C1710/blobmoji', note: 'Se descargan la primera vez que usas cada uno.' },
  { name: 'MODNet — Quitar fondo (personas)', license: 'Apache-2.0', url: 'https://github.com/ZHKKKe/MODNet', note: 'Exportación ONNX de Xenova; se descarga una vez (~7 MB).' },
  { name: 'ISNet / DIS — Quitar fondo preciso', license: 'Apache-2.0', url: 'https://github.com/xuebinqin/DIS', note: 'Modelo general-use; se descarga una vez (~179 MB).' },
  { name: 'RVM (Robust Video Matting, Peter Lin) — Quitar fondo y Efectos IA en vídeo (Android)', license: 'GPL-3.0', url: 'https://github.com/PeterL1n/RobustVideoMatting', note: 'Modelo mobilenetv3 convertido a ncnn para la GPU del móvil; se descarga una vez (~7,5 MB).' },
  { name: 'EfficientTAM (Meta / yformer) — Quitar fondo, Animal u objeto', license: 'Apache-2.0', url: 'https://github.com/yformer/EfficientTAM', note: 'Modelo Ti 512: en el ordenador, la exportación ONNX de egordm (~77 MB); en Android, convertido a ncnn (~48 MB). Se descarga una vez.' },
  { name: 'OpenMoji — stickers planos', license: 'CC-BY-SA-4.0', url: 'https://openmoji.org', note: 'Se descargan la primera vez que usas cada uno. Si los usas, menciona «OpenMoji» en la descripción de tu vídeo.' },
  { name: 'Open Peeps y Open Doodles (Pablo Stanley) — stickers de personajes', license: 'CC0-1.0', url: 'https://www.openpeeps.com', note: 'Dominio público. Se descargan la primera vez que usas cada uno.' },
  { name: 'Humaaans (Pablo Stanley) — stickers de personajes', license: 'CC-BY-4.0', url: 'https://www.humaaans.com', note: 'Si los usas, menciona «Humaaans de Pablo Stanley» en la descripción de tu vídeo.' },
  { name: 'Kenney — stickers de animales, personajes de juego, medallas y juegos de mesa', license: 'CC0-1.0', url: 'https://kenney.nl', note: 'Dominio público. Se descargan la primera vez que usas cada uno.' },
  { name: 'game-icons.net — iconos', license: 'CC-BY-3.0', url: 'https://game-icons.net', note: 'Cada icono es de su autor (Lorc, Delapouite y otros); Leo apunta autor y licencia en los créditos del proyecto.' },
  { name: 'Kevin MacLeod (incompetech.com) — música', license: 'CC-BY-4.0', url: 'https://incompetech.com', note: 'Se descarga la primera vez que usas cada tema; Leo apunta el crédito en los créditos del proyecto.' },
  { name: 'Jason Shaw (audionautix.com) — música', license: 'CC-BY-4.0', url: 'https://audionautix.com' },
  { name: 'Josh Woodward — música', license: 'CC-BY-4.0', url: 'https://www.joshwoodward.com' },
  { name: 'Internet Archive (netlabels y copia de Jamendo) — música', license: 'CC-BY / CC0 / dominio público', url: 'https://archive.org', note: 'Búsqueda en directo; solo álbumes con licencia CC BY, CC0 o dominio público.' },
  { name: 'Unicode CLDR — nombres de los stickers en cada idioma', license: 'Unicode-3.0', url: 'https://cldr.unicode.org' },
  { name: 'GL Transitions — las transiciones WebGL', license: 'MIT / BSD', url: 'https://gl-transitions.com', note: `Programas de ${glAuthors()}.` },
  { name: 'Piper (Open Home Foundation) — «Texto a voz»', license: 'MIT', url: 'https://github.com/rhasspy/piper', note: 'Voces de rhasspy/piper-voices; se descargan la primera vez que usas cada una. Solo voces de uso libre: Sara y Héctor (SHARVARD, CC BY 3.0), David (CC0), Carlos (dominio público), Daniela (CC BY-SA 4.0), Aldo (Unlicense), Claudio (Apache 2.0), Kristin, Norman, John y Bryce (dominio público), Joe (CC0), Sally, Clara, Ben, Alan, James y Kiran (CMU ARCTIC), Alba y Cori (CC BY 4.0), Ned (CC BY-SA 4.0), Siwis (CC BY 4.0), Jessica y Pierre (UPMC, CC BY-SA 4.0), Faber, Cadu, Jeff, Tugão, Paola y Thorsten (CC0).' },
  { name: 'piper-phonemize + eSpeak NG — pronunciación de «Texto a voz»', license: 'MIT / GPL-3.0', url: 'https://github.com/espeak-ng/espeak-ng', note: 'Compilado a WebAssembly por Diffusion Studio (piper-wasm, MIT); envoltorio de @mintplex-labs/piper-tts-web (MIT). Se descarga la primera vez que usas una voz.' },
  { name: 'MediaPipe Object Detector + EfficientDet-Lite0 (Google) — «Seguimiento» con IA', license: 'Apache-2.0', url: 'https://ai.google.dev/edge/mediapipe/solutions/vision/object_detector', note: 'Reconoce personas y objetos para que el seguimiento no se pierda; se descarga la primera vez (~7 MB).' },
  { name: 'Seguimiento de objetos (OpenCV, «median flow»)', license: 'Apache-2.0', url: 'https://opencv.org', note: 'Flujo óptico Lucas-Kanade y búsqueda por plantilla, en tu dispositivo.' },
  { name: 'Catppuccin — colores de los temas «Pastel» y «Pastel oscuro»', license: 'MIT', url: 'https://github.com/catppuccin/catppuccin' },
  { name: 'Rosé Pine — colores de los temas «Rosa» y «Noche rosa»', license: 'MIT', url: 'https://github.com/rose-pine/rose-pine-palette' },
  { name: 'Nord — colores del tema «Océano»', license: 'MIT', url: 'https://github.com/nordtheme/nord' },
  { name: 'Tokyo Night — colores del tema «Medianoche»', license: 'MIT', url: 'https://github.com/enkia/tokyo-night-vscode-theme' },
  { name: 'Dracula — colores del tema «Drácula»', license: 'MIT', url: 'https://github.com/dracula/dracula-theme' },
  { name: 'AMD FidelityFX Super Resolution 1 (FSR 1) — «Nitidez al ampliar»', license: 'MIT', url: 'https://github.com/GPUOpen-Effects/FidelityFX-FSR', note: 'Sombreadores EASU y RCAS adaptados a WebGL2 (src/lib/upscale.ts).' },
  { name: 'Música y efectos (Openverse: Jamendo, Freesound)', license: 'CC0 / CC BY', url: 'https://openverse.org', note: 'No van dentro de la app: se buscan y descargan cuando los eliges. Las pistas CC BY exigen citar al autor en tus vídeos (botón «Copiar créditos»).' },
];

const out = { generated: new Date().toISOString().slice(0, 10), app: { name: rootPkg.productName ?? 'Leo', version: rootPkg.version }, libraries, resources };
writeFileSync(join(root, 'public', 'licenses.json'), JSON.stringify(out));
console.log(`licenses.json: ${libraries.length} librerías, ${resources.length} recursos`);
