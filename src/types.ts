import type { FaceTrack } from './lib/faceTrack';
export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  file: File;
  url: string;
  duration: number; // seconds (images: default 5)
  width: number;
  height: number;
  hasAudio: boolean;
  thumbnails: string[]; // data URLs (filmstrip)
  waveform?: number[]; // normalized peaks 0..1
  /** where it was downloaded from (music/sound/sticker library), to avoid importing it twice */
  origin?: string;
  /** attribution required by the license (CC BY), to paste in the video description */
  credit?: string;
  /** reopened project whose (big) file wasn't stored: needs "Vincular carpeta" */
  missing?: boolean;
  /** original file size, to find it again when relinking */
  size?: number;
  /** made by Leo (reversed clip, frozen frame…): always saved inside the project */
  generated?: boolean;
  /** Android: the phone gallery's id of the file (content://…), to get a big video back without choosing it again */
  sourceUri?: string;
  /** an animated picture (animated WebP / GIF sticker): drawn frame by frame (lib/animatedImage.ts) */
  animated?: boolean;
  /** a sticker drawn by code (lib/stickerDesigns.ts): what it was drawn with, so it can be redrawn with other text / colours */
  design?: { id: string; text?: string; colors: string[] };
  /** «Avatar que habla»: a character drawn by Leo that moves its lips to a voice (lib/avatars.ts); the picture is its poster */
  avatar?: import('./lib/avatars').AvatarSpec;
  /** keep this video out of the project's proxies (lib/proxies.ts) */
  noProxy?: boolean;
}

export type TrackKind = 'video' | 'audio' | 'text';

export interface Track {
  id: string;
  kind: TrackKind;
  muted: boolean;
  /** hidden tracks are kept (e.g. to export them another day) but don't go into the video */
  hidden: boolean;
  /** magnetic: its clips stay together with no gaps (the main track always is) */
  magnet?: boolean;
  /** photo editor "Capas": a locked layer can't be picked or moved on the viewer */
  locked?: boolean;
}

export interface Transform {
  x: number; // offset from center, fraction of canvas width
  y: number; // offset from center, fraction of canvas height
  scale: number;
  rotation: number; // degrees
}

/** One keyframe of one property. `t` is the time inside the SOURCE (seconds), so keyframes stay
 * glued to the same moment of the footage when the clip is cut, trimmed or sped up. */
export interface Key {
  t: number;
  v: number;
  /** How the value ARRIVES at this key from the previous one (CapCut): speeding up, slowing down or both. None = even. */
  e?: Ease;
}
/** Keyframe curves ("Aceleración", "Desaceleración", "Aceleración y desaceleración"). */
export type Ease = 'in' | 'out' | 'inout';
/** Keyframes per property path, e.g. { x: [...], 'adjust.temp': [...] } */
export type KeyTracks = Partial<Record<string, Key[]>>;

/** Color adjustments, CapCut style: 0 = unchanged. */
export interface Adjustments {
  temp: number; // -100..100
  tint: number;
  saturation: number;
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  vibrance: number;
  fade: number; // 0..100
  vignette: number; // 0..100
  sharpen: number; // 0..100
  blur: number; // 0..30 px at 1080p
  /* ---- added in 0.1.9 (optional: older projects look the same) ---- */
  /** stops ×50: −100…100 = −2…+2 EV */
  exposure?: number;
  /** "Claridad": local contrast of the mid-tones, −100…100 */
  clarity?: number;
  /** "Borrar neblina": −100 (adds haze) … 100 (removes it) */
  dehaze?: number;
  /** "Grano": film grain 0…100 */
  grain?: number;
  /** HSL by colour band (red, orange, yellow, green, aqua, blue, purple, magenta) + H / S / L, −100…100, e.g. greenS */
  hsl?: Partial<Record<string, number>>;
  /* ---- added in 0.1.10 (photo editor "Editar"; optional) ---- */
  /** "Niveles": input black / white point and output black / white (0…1), gamma (0.1…10, 1 = unchanged) */
  levels?: Levels;
  /** "Curvas": control points per channel (master, red, green, blue) as flat [x0, y0, x1, y1…] in 0…1, sorted by x */
  curves?: Curves;
  /** "Sustituir color": one colour range turned into another */
  replace?: ReplaceColor;
  /** «Igualar color» result (lib/colorMatch.ts); optional */
  match?: ColorMatch;
}

/** Colour match grade: out = in * s + d per tonal zone (shadows, mids, highs) × channel (Y, B−Y, R−Y); amount 0…100 */
export interface ColorMatch {
  amount: number;
  s: number[];
  d: number[];
  /** name of the reference clip, shown in the panel */
  ref?: string;
}

export interface Levels {
  inB: number;
  inW: number;
  gamma: number;
  outB: number;
  outW: number;
}
export interface Curves {
  m?: number[];
  r?: number[];
  g?: number[];
  b?: number[];
}
export interface ReplaceColor {
  from: string; // #rrggbb
  to: string;
  /** how far from `from` a hue may be and still change, 0…100 */
  range: number;
  /** softness of the edge of that range, 0…100 */
  soft: number;
}

interface ChromaKey {
  on: boolean;
  color: string; // #rrggbb
  intensity: number; // 0..100 how close a color must be
  shadow: number; // 0..100 edge softness
}

export type MaskShape = 'linear' | 'mirror' | 'circle' | 'rect' | 'star' | 'heart';
export interface Mask {
  shape: MaskShape;
  x: number; // center, fraction of the clip box (-0.5..0.5)
  y: number;
  w: number; // size, fraction of the clip box
  h: number;
  rotation: number;
  feather: number; // 0..100
  round: number; // 0..100 (rectangle corners)
  invert: boolean;
}

export type AnimName =
  | 'fade' | 'zoom-in' | 'zoom-out' | 'slide-left' | 'slide-right' | 'slide-up' | 'slide-down'
  | 'spin' | 'pop' | 'blur' | 'swing' | 'ken-burns' | 'shake' | 'pulse' | 'sway'
  | 'wipe-left' | 'wipe-right' | 'wipe-up' | 'wipe-down' | 'iris' | 'flip-x' | 'flip-y' | 'zoom-blur'
  | 'rise' | 'drop' | 'glitch' | 'rotate-in' | 'shrink' | 'elastic' | 'flash' | 'squeeze' | 'tilt'
  | 'heartbeat' | 'float' | 'wiggle' | 'blink' | 'glitch-loop' | 'pan-lr' | 'spin3d' | 'jelly';
export interface ClipAnimation {
  name: AnimName;
  duration: number; // seconds (ignored by "combinado": uses the whole clip)
}

export type BlendMode = 'source-over' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn' | 'hard-light' | 'soft-light' | 'difference' | 'exclusion' | 'luminosity';

/** Camera motion measured by the stabilizer, per sample of the source (see lib/stabilize.ts). */
export interface StabData {
  t0: number; // source time of the first sample
  dt: number; // seconds between samples
  aspect: number; // source width / height
  /** motion between consecutive samples: dx, dy (fraction of the frame), angle (rad), log zoom */
  motion: number[];
}

/** «Iluminación» (video relighting): a light preset on the faces found in the clip. */
export type RelightPreset = 'facial' | 'ambiente' | 'creativo';
export interface Relight {
  on: boolean;
  preset: RelightPreset;
  /** 0…100 */
  strength: number;
  /** where the light comes from, degrees round the face (0 = above, −90 = left, 90 = right) */
  angle: number;
  data?: FaceTrack;
}

/** Estabilizador: smooths the camera path and crops a little so borders never show. */
export interface Stabilization {
  on: boolean;
  mode: 'smooth' | 'tripod';
  strength: number; // 0..100 how smooth (mode "smooth")
  crop: number; // 0..30 % zoom used to hide the borders
  data?: StabData;
}

export interface Lut {
  id: string; // built-in look id or imported .cube id
  name: string;
  intensity: number; // 0..100
}

/** A video effect ("Efectos", CapCut style): drawn by the same WebGL pass as the color. */
/** "Efectos IA" (lib/aiEffects.ts): an effect around the person found by the on-device segmenter */
export interface ClipAiFx {
  id: string;
  intensity: number; // 0..100
  color?: string;
}

export interface ClipEffect {
  id: string; // see EFFECTS in lib/effects.ts
  intensity: number; // 0..100
  speed: number; // 0.25..3 (animated effects)
  /** «Desenfoque de movimiento» (lib/frameEcho.ts): echo strength 0..100, which side, how many echoes 1..4 */
  mix?: number;
  dir?: 'both' | 'fwd' | 'back';
  times?: number;
}

interface BaseClip {
  id: string;
  trackId: string;
  start: number; // timeline seconds
  duration: number; // timeline seconds
  /** «Vincular»: clips with the same id move, cut, trim and get deleted together (lib/links.ts) */
  link?: string;
}

/** voice clean-up (AI) or a voice changer (lib/voiceChanger.ts) */
export type AudioFx = 'none' | 'isolate' | 'remove-voice' | 'enhance' | 'enhance-pro' | 'robot' | 'chipmunk' | 'deep' | 'monster' | 'echo' | 'cave' | 'radio' | 'phone';

/** A nested timeline ("clip combinado"). Its clips use local times starting at 0. */
export interface CompoundContent {
  kind: 'video' | 'audio';
  tracks: Track[];
  clips: Clip[];
  duration: number;
}

export interface MediaClip extends BaseClip {
  type: 'video' | 'image' | 'audio' | 'compound';
  mediaId: string; // '' for compound clips
  compound?: CompoundContent;
  muted?: boolean;
  audioFx?: AudioFx;
  trimStart: number; // seconds inside the source
  speed: number;
  /** "Cambiar tono del audio": the voice goes up / down with the speed (off = same pitch, like other editors) */
  changePitch?: boolean;
  volume: number; // 0..2
  fadeIn: number;
  fadeOut: number;
  opacity: number; // 0..1
  transform: Transform;
  flipX?: boolean;
  flipY?: boolean;
  blend?: BlendMode;
  adjust: Adjustments;
  lut?: Lut;
  effect?: ClipEffect;
  aiFx?: ClipAiFx;
  chroma?: ChromaKey;
  mask?: Mask;
  /** transition into the NEXT clip of the main track (centred on the cut, see lib/transitions.ts) */
  transition?: { id: string; duration: number };
  animIn?: ClipAnimation;
  animOut?: ClipAnimation;
  animLoop?: ClipAnimation;
  /** «Movimiento IA»: a preset camera move (lib/motionMath.ts) */
  motion?: import('./lib/motionMath').ClipMotion;
  removeBg: boolean;
  /** «Quitar fondo», Animal u objeto: what was tapped (x, y 0…1 of the source picture, t source seconds); its masks are
   * kept apart by `key` (lib/objectMask.ts; '' = not tapped yet) and belong to the video `media`. part = only the tapped part, not the whole
   * thing; off = Persona mode */
  cutObject?: { key: string; media: string; x: number; y: number; t: number; rev: number; part?: boolean; off?: boolean };
  stab?: Stabilization;
  /** «Iluminación»: light on the faces, from faces analysed once per clip (lib/relight.ts) */
  relight?: Relight;
  /** "Recortar": part of the picture kept, as fractions cut from each side (0..0.9) */
  crop?: { l: number; t: number; r: number; b: number };
  /** clip turned into its reversed copy ("Revertir"): what it was, to undo it */
  reversedFrom?: { mediaId: string; trimStart: number };
  smoothFrom?: { mediaId: string; trimStart: number; factor: number; /** «Mayor velocidad» (at most ×2 frames) */ fast?: boolean };
  /** «Cámara lenta fluida» on a compound clip: the compound before it was flattened to a video ("Quitar" brings it back) */
  compoundFrom?: MediaClip;
  /** photo "Recortar y enderezar" (lib/geometry.ts): the picture before it and the settings used, to crop again from it */
  cropFrom?: { mediaId: string; geo: Geo };
  /** «Ritmo»: beats of this clip's sound, in SOURCE seconds (dots on the clip, and the magnet sticks to them) */
  beats?: number[];
  /** «Curva de velocidad»: this compound holds the curved pieces; `from` = the clip before (to change / remove it) */
  speedCurve?: { id: string; from: MediaClip; /** «Personalizar»: own points [u 0…1, speed ×] */ pts?: [number, number][] };
  /** «Integrar» (photo layers): the picture before it was blended in, so the sliders always start from it */
  integrateFrom?: string;
  /** the first picture this clip had before any baked photo tool (retouch, erase, crop…): "Comparar" shows it */
  orig?: string; // "Cámara lenta fluida" (lib/smoothSlow.ts): original video, its second at the new file's 0, frame multiplier
  /** animated properties (any numeric setting: position, scale, color, volume, mask…) */
  keyframes?: KeyTracks;
  /** "Seguimiento" (stickers / photos above the video): the object it follows */
  track?: TrackInfo;
}

export interface Karaoke {
  /** color: the word turns `color` · pop: and grows · box: a `box` coloured block behind it · bounce: it jumps ·
   *  fill: the words already said keep the colour · reveal: words appear as they are said · one: only that word */
  mode: 'color' | 'pop' | 'box' | 'bounce' | 'fill' | 'reveal' | 'one';
  color: string;
  box?: string;
}

export interface TextStyle {
  fontFamily: string;
  fontSize: number; // fraction of canvas height
  color: string;
  bold: boolean;
  italic: boolean;
  strokeColor: string;
  strokeWidth: number; // fraction of font size
  background: string; // '' = none
  align: CanvasTextAlign;
  x: number; // 0..1 (center of text box)
  y: number; // 0..1
  shadow: boolean;
  uppercase: boolean;
  /* ---- added in 0.1.7 (all optional: older projects keep their look) ---- */
  underline?: boolean;
  /** subtitles «palabra a palabra»: the word being said is highlighted (lib/textDraw.ts `karaoke`) */
  karaoke?: Karaoke;
  /** «Palabras clave»: word index (as a string) → its own colour */
  wordColors?: Record<string, string>;
  /** extra space between letters, fraction of the font size (−0.1…0.6) */
  letterSpacing?: number;
  /** line height, × font size (default 1.15) */
  lineHeight?: number;
  /** 0…1 for the whole text */
  opacity?: number;
  /** "Brillo": soft light around the letters (0 = none … 1) */
  glow?: number;
  glowColor?: string;
  /** shadow look (when `shadow` is on): blur and distance as fractions of the font size, angle in degrees */
  shadowColor?: string;
  shadowBlur?: number;
  shadowDist?: number;
  shadowAngle?: number;
  /** background: opacity 0…1, roundness 0…1 */
  bgOpacity?: number;
  bgRadius?: number;
  /** text bent along an arc: −1 (∪) … 1 (∩) */
  curve?: number;
  /** "Efectos" for texts (lib/textStyles.ts TEXT_EFFECTS); effectColor = its second colour */
  effect?: string;
  effectColor?: string;
  /** "Burbujas": a shape behind the text (lib/textStyles.ts BUBBLES) */
  bubble?: string;
  bubbleColor?: string;
  /** turn, degrees */
  rotation?: number;
  /** "Escala" (Transformación): the whole text, bubble included; 1 = 100 % */
  scale?: number;
  /** "May./min.": TT (all capitals), tt (all small), Tt (capital first letters); older texts use `uppercase` */
  case?: 'upper' | 'lower' | 'title';
  /** stickers placed around the text (templates) */
  deco?: TextDeco[];
  /** "Formas": this clip is an editable vector shape, not letters (lib/shapes.ts). Fill = `color`, outline =
   *  `strokeColor`; everything else (position, scale, rotation, opacity, shadow, animations, keyframes, tracking)
   *  works like a text's */
  shape?: ShapeStyle;
}

export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'parallelogram' | 'trapezoid' | 'line' | 'arrow' | 'star' | 'pentagon' | 'hexagon' | 'heart';
export type ShapeCap = 'none' | 'arrow' | 'triangle' | 'dot' | 'round' | 'square';
export interface ShapeStyle {
  kind: ShapeKind;
  /** size, fractions of the canvas height (a line's length is `w`) */
  w: number;
  h: number;
  /** filled with `style.color` */
  fill: boolean;
  /** outline (`style.strokeColor`) */
  stroke: boolean;
  /** outline / line thickness, fraction of the canvas height */
  weight: number;
  dash?: 'solid' | 'dash' | 'dot';
  /** line ends (lines and arrows) */
  capStart?: ShapeCap;
  capEnd?: ShapeCap;
  /** rounded corners 0…1 (rectangles, polygons) */
  radius?: number;
  /** parallelogram slant / trapezoid narrowing, 0…0.9 */
  slant?: number;
  /** outline opacity 0…1 */
  strokeOpacity?: number;
}

/** A sticker next to a text: anchored on its box (−1…1 of the half sizes) + offset and size in font sizes. */
export interface TextDeco {
  file: string;
  ax: number;
  ay: number;
  dx: number;
  dy: number;
  /** size, in font sizes */
  s: number;
  r?: number;
  /** drawn over the text (else behind it) */
  front?: boolean;
}

export interface TextAnim {
  id: string;
  /** seconds (entrance / exit) or seconds per cycle (loop) */
  dur: number;
}

export interface TextClip extends BaseClip {
  type: 'text';
  text: string;
  style: TextStyle;
  caption?: boolean;
  /** entrance animation of older projects (still drawn when `anim` isn't set) */
  animation: 'none' | 'pop' | 'fade' | 'slide';
  /** "Animaciones": entrance, exit and loop (lib/textStyles.ts) */
  anim?: { in?: TextAnim; out?: TextAnim; loop?: TextAnim };
  /** seconds cut off its start (split / trimmed): keeps its keyframes on the same moments */
  trimStart?: number;
  /** animated properties ('style.x', 'style.scale', 'style.color'…), times in the text's own seconds */
  keyframes?: KeyTracks;
  /** "Seguimiento": the clip whose object this text follows (its position keys were made by the tracker) */
  track?: TrackInfo;
  /** still the sample text it was added with: typing replaces it */
  placeholder?: boolean;
  /** "Texto a voz": the voice clip made from this text */
  tts?: { clipId: string; voice: string; speed: number };
}

/** An object followed by a text or sticker ("Seguimiento"). */
export interface TrackInfo {
  /** where the box was drawn: timeline second and box (canvas fractions, centre + size) */
  at: number;
  box: { x: number; y: number; w: number; h: number };
  /** follow the size too (the text grows / shrinks with the object) */
  scale: boolean;
}

export type Clip = MediaClip | TextClip;
/** Clips that can have keyframes (all of them, except compound clips' own wrapper behaves like media). */
export type KeyClip = MediaClip | TextClip;

/** Crop / straighten / perspective of a photo (lib/geometry.ts). Sizes in the ORIENTED source's pixels. */
export interface Geo {
  /** quarter turns clockwise (0…3), applied after the flips */
  rot90: number;
  flipX: boolean;
  flipY: boolean;
  /** "Enderezar", degrees −45…45 */
  angle: number;
  /** perspective: vertical / horizontal keystone, −1…1 */
  pv: number;
  ph: number;
  /** what is kept: a rectangle upright on screen, centre relative to the picture's centre */
  rect: { cx: number; cy: number; w: number; h: number };
}

/** "Marcos" (lib/frames.ts): a frame drawn around the whole picture. */
export interface FrameSettings {
  id: string;
  color: string;
  /** thickness, 0…100 */
  size: number;
}

/** "Texturas" (lib/textures.ts): light leaks, bokeh, dust, paper… drawn over the whole picture. */
export interface TextureSettings {
  id: string;
  /** 0…100 */
  amount: number;
  /** a different random layout */
  seed: number;
  /** turn of light leaks / rays, degrees */
  angle?: number;
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  background: string;
  /** "Fondo": what fills the canvas around the picture — the colour (default), a blurred copy of the main picture, or nothing (PNG with transparency) */
  bgStyle?: 'color' | 'blur' | 'transparent' | 'gradient';
  /** bgStyle 'gradient': top and bottom colours */
  bgGradient?: [string, string];
  /** blur strength for bgStyle 'blur', 0…100 (default 50) */
  bgBlur?: number;
  /** 'photo' = a photo project (lib/photoMode.ts): one picture + layers, no timeline; absent = video */
  mode?: 'photo';
  /** a photo made from a video's frame: the video project it came from ("Volver al vídeo") */
  from?: string;
  /** a photo project that IS the «Portada» of this video project (hidden from the project list; «Hecho» goes back) */
  coverFor?: string;
  /** a video project: the photo project of its «Portada» (lib/cover.ts) */
  coverProject?: string;
  /** a video project: small picture of its «Portada» (data URL), shown in the project list and on the timeline */
  coverImage?: string;
  /** "Marcos" around the whole picture (photos) */
  frame?: FrameSettings;
  /** "Marco" shape (photos, like phone editors): the picture and its layers are cut to it, the background shows around */
  frameShape?: string;
  /** "Texturas" over the whole picture (photos) */
  texture?: TextureSettings;
  /** «Proxies»: the preview plays light copies of big videos (lib/proxies.ts); export always uses the originals */
  proxies?: boolean;
}

export const isMediaClip = (c: Clip): c is MediaClip => c.type !== 'text';
export const isTextClip = (c: Clip): c is TextClip => c.type === 'text';
