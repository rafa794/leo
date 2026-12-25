import type { MediaClip, MaskShape } from '../types';
import { registerProjectExtra } from './project';
import { effectDef } from './effects';
import { FX2, FX2_PROTOS } from './effectsGlsl';
import { toneActive, toneKey, toneTable } from './tone';
import { clamp01 } from './util';

/**
 * GPU "color pass" for one clip (WebGL2, built into the browser — free).
 * Applies in a single shader: color adjustments (temp, tint, highlights…), a LUT,
 * chroma key, a shape mask and the video effects ("Efectos", lib/effects.ts). Used by both the preview and the exporter.
 */

const VS = `#version 300 es
in vec2 p;
out vec2 uv;
void main() { uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
out vec4 o;
uniform sampler2D tex;
uniform sampler3D lut;
uniform sampler2D tone; uniform int toneOn; // "Niveles" + "Curvas": one table per channel (lib/tone.ts)
uniform int repOn; uniform vec3 repFrom, repTo; uniform float repRange, repSoft; // "Sustituir color" (hsv)
uniform vec2 px;          // 1 / size
uniform vec2 size;        // processed size in pixels
uniform float temp, tint, sat, bri, con, hil, sha, whi, bla, vib, fade, vig, shp;
uniform float mAmt; uniform vec3 cmS[3]; uniform vec3 cmD[3];
uniform float expo, clar, dhz, grn; uniform int hslOn; uniform vec3 hsl[8]; // hue shift, saturation, lightness per colour band
uniform float lutAmt, lutSize;
uniform int keyOn; uniform vec3 keyCol; uniform float keySim, keySoft;
uniform int maskType; uniform vec2 mC, mS; uniform float mRot, mFeather, mRound; uniform int mInv;
uniform int fx; uniform float fxA, fxT; // effect code (lib/effects.ts), intensity 0..1, its own time in seconds

const vec3 W = vec3(0.2126, 0.7152, 0.0722);
vec2 cbcr(vec3 c) { return vec2(-0.1146 * c.r - 0.3854 * c.g + 0.5 * c.b, 0.5 * c.r - 0.4542 * c.g - 0.0458 * c.b); }

float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float sdStar(vec2 p, float r) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  float rf = 0.45;
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0, 1);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
float dot2(vec2 v) { return dot(v, v); }
float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}

float maskAlpha() {
  // point in pixels relative to the mask center, rotated into mask space
  vec2 q = (uv - 0.5 - mC) * size;
  float a = radians(mRot);
  q = mat2(cos(a), sin(a), -sin(a), cos(a)) * q;
  vec2 hs = max(mS * size * 0.5, vec2(1.0));
  float d; // > 0 inside, in pixels
  if (maskType == 1) d = -q.y;
  else if (maskType == 2) d = hs.y - abs(q.y);
  else if (maskType == 3) { vec2 n = q / hs; d = (1.0 - length(n)) * min(hs.x, hs.y); }
  else if (maskType == 4) d = -sdBox(q, hs, mRound * min(hs.x, hs.y));
  else if (maskType == 5) { vec2 n = vec2(q.x, -q.y) / hs; d = -sdStar(n, 1.0) * min(hs.x, hs.y); }
  // heart: fills its box like the outline drawn on the viewer (MaskOverlay heartPath): tip at the bottom, lobes at the top
  else { vec2 n = vec2(q.x / hs.x * 0.604, (1.0 - q.y / hs.y) * 0.552); d = -sdHeart(n) * min(hs.x, hs.y) / 0.58; }
  float f = max(1.0, mFeather * length(size) * 0.25);
  float m = smoothstep(-f, f, d);
  return mInv == 1 ? 1.0 - m : m;
}

/* ---------- effects ---------- */
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec2 hash2(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
float aspect() { return size.y / size.x; }

${FX2_PROTOS}
// where to read the picture from (distortions)
vec2 warp(vec2 p) {
  if (fx >= 30) return warp2(p);
  if (fx == 5) { // glitch: some horizontal bands jump sideways
    float k = floor(fxT * 12.0);
    float band = floor(p.y * 14.0);
    if (hash(vec2(band, k)) > 1.0 - 0.35 * fxA) p.x += (hash(vec2(band + 3.0, k)) - 0.5) * 0.16 * fxA;
  } else if (fx == 6) { // vhs: the picture wobbles a little
    p.x += sin(p.y * 180.0 + fxT * 9.0) * 0.0012 * fxA + (hash(vec2(floor(p.y * size.y / 4.0), floor(fxT * 30.0))) - 0.5) * 0.003 * fxA;
  } else if (fx == 8) { // temblor: jumps around, zoomed in so the borders never show
    float k = floor(fxT * 20.0);
    vec2 o = (vec2(hash(vec2(k, 1.0)), hash(vec2(k, 2.0))) - 0.5) * 0.05 * fxA;
    p = (p - 0.5) * (1.0 - 0.06 * fxA) + 0.5 + o;
  } else if (fx == 9) { // latido: zoom that beats
    float b = pow(0.5 + 0.5 * sin(fxT * 6.2832 * 1.2), 3.0);
    p = (p - 0.5) * (1.0 - 0.12 * fxA * b) + 0.5;
  } else if (fx == 10) { // onda
    p.x += sin(p.y * 18.0 + fxT * 4.0) * 0.018 * fxA;
    p.y += cos(p.x * 14.0 + fxT * 3.0) * 0.012 * fxA;
  } else if (fx == 12) { // espejo: the left half, mirrored
    p.x = p.x < 0.5 ? p.x : 1.0 - p.x;
  } else if (fx == 13) { // caleidoscopio: four mirrored copies
    p = 1.0 - abs(1.0 - 2.0 * p);
    p = 0.5 + (p - 0.5) * 0.9;
  } else if (fx == 14) { // pantalla dividida: three strips of the middle of the picture
    p.y = 0.333 + fract(p.y * 3.0) * 0.333;
  } else if (fx == 15) { // ojo de pez
    vec2 d = p - 0.5;
    float r = length(d * vec2(1.0, aspect()));
    p = 0.5 + d * (1.0 - 0.55 * fxA * (1.0 - smoothstep(0.0, 0.75, r)));
  }
  return p;
}

vec4 fetch(vec2 p) {
  if (fx >= 30) return fetch2(p);
  if (fx == 1) { // desenfoque (disc of 16 samples)
    vec4 s = vec4(0);
    float r = 0.03 * fxA;
    for (int i = 0; i < 16; i++) {
      float an = float(i) * 2.39996;
      float d = sqrt((float(i) + 0.5) / 16.0);
      s += texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * d * r);
    }
    return s / 16.0;
  }
  if (fx == 2) { // desenfoque de zoom
    vec4 s = vec4(0);
    vec2 d = (p - 0.5) * 0.14 * fxA;
    for (int i = 0; i < 12; i++) s += texture(tex, p - d * float(i) / 11.0);
    return s / 12.0;
  }
  if (fx == 25) { // óleo: Kuwahara — of four quadrants around the pixel, the colour of the calmest one
    vec2 r = (3.0 + 7.0 * fxA) * px * max(1.0, size.x / 1280.0);
    vec3 best = texture(tex, p).rgb;
    float bestVar = 1e9;
    for (int q = 0; q < 4; q++) {
      vec2 dir = vec2(q == 0 || q == 2 ? -1.0 : 1.0, q < 2 ? -1.0 : 1.0);
      vec3 m = vec3(0), m2 = vec3(0);
      for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) {
        vec3 c = texture(tex, p + dir * vec2(float(i), float(j)) * r * 0.5).rgb;
        m += c; m2 += c * c;
      }
      m /= 9.0;
      float v = dot(m2 / 9.0 - m * m, vec3(1.0));
      if (v < bestVar) { bestVar = v; best = m; }
    }
    return vec4(best, texture(tex, p).a);
  }
  if (fx == 24 || fx == 26) { // acuarela / dibujo animado: a soft average that keeps the edges (cheap bilateral)
    vec4 c0 = texture(tex, p);
    vec3 acc = c0.rgb; float w = 1.0;
    float rad = (fx == 24 ? 4.0 : 2.5) * max(1.0, size.x / 1280.0);
    for (int i = 0; i < 12; i++) {
      float an = float(i) * 2.39996;
      float d = sqrt((float(i) + 0.5) / 12.0) * rad;
      vec3 s = texture(tex, p + vec2(cos(an), sin(an)) * d * px).rgb;
      float k = exp(-dot(s - c0.rgb, s - c0.rgb) * 18.0);
      acc += s * k; w += k;
    }
    return vec4(acc / w, c0.a);
  }
  if (fx == 3) { // pixelado
    float b = mix(0.006, 0.07, fxA);
    vec2 cell = vec2(b * aspect(), b);
    return texture(tex, (floor(p / cell) + 0.5) * cell);
  }
  if (fx == 4 || fx == 5 || fx == 6) { // color fringes
    float o = fx == 4 ? 0.014 * fxA * (0.65 + 0.35 * sin(fxT * 3.0))
            : fx == 6 ? 0.005 * fxA
            : 0.02 * fxA * step(0.6, hash(vec2(floor(fxT * 12.0), 9.0)));
    vec4 m = texture(tex, p);
    return vec4(texture(tex, p + vec2(o, 0)).r, m.g, texture(tex, p - vec2(o, 0)).b, m.a);
  }
  return texture(tex, p);
}

float edges(vec2 p) {
  vec2 e = 1.5 / size;
  float l = dot(texture(tex, p - vec2(e.x, 0)).rgb, W), r = dot(texture(tex, p + vec2(e.x, 0)).rgb, W);
  float t = dot(texture(tex, p - vec2(0, e.y)).rgb, W), b = dot(texture(tex, p + vec2(0, e.y)).rgb, W);
  return clamp(length(vec2(r - l, b - t)) * 3.0, 0.0, 1.0);
}

// HSL by colour band: red, orange, yellow, green, aqua, blue, purple, magenta (hue in degrees)
const float BAND[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 280.0, 320.0);
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
vec3 applyHsl(vec3 c) {
  vec3 h = rgb2hsv(c);
  float deg = h.x * 360.0;
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < 8; i++) {
    float prev = BAND[(i + 7) % 8], next = BAND[(i + 1) % 8];
    float d = deg - BAND[i];
    d = d - 360.0 * floor((d + 180.0) / 360.0);
    float half_ = d < 0.0 ? mod(BAND[i] - prev + 360.0, 360.0) : mod(next - BAND[i] + 360.0, 360.0);
    float w = max(0.0, 1.0 - abs(d) / max(half_, 1.0));
    acc += hsl[i] * w;
    wsum += w;
  }
  float colourful = smoothstep(0.03, 0.25, h.y); // greys don't change
  h.x = fract(h.x + acc.x * 30.0 / 360.0 * colourful);
  h.y = clamp(h.y * (1.0 + acc.y * colourful), 0.0, 1.0);
  h.z = clamp(h.z * (1.0 + acc.z * 0.5 * colourful), 0.0, 1.0);
  return hsv2rgb(h);
}

vec3 effectColor(vec3 c, vec2 p) {
  if (fx >= 30 && (fx < 130 || fx > 137)) return color2(c, p); // 130…137: the new «Artístico» looks below
  if (fx == 6) { // vhs: lines, a bit of noise, washed colors
    c *= 1.0 - 0.14 * fxA * step(0.5, fract(uv.y * size.y / 3.0));
    c += (hash(uv * size + fract(fxT * 7.0) * 91.0) - 0.5) * 0.08 * fxA;
    c = mix(c, vec3(dot(c, W)) * vec3(1.05, 1.0, 0.92), 0.25 * fxA);
  } else if (fx == 7) { // grano de película
    c += (hash(uv * size + fract(fxT * 13.0) * 100.0) - 0.5) * 0.2 * fxA;
    c *= 1.0 - 0.05 * fxA * hash(vec2(floor(fxT * 12.0), 3.0));
  } else if (fx == 11) { // destellos
    float ph = fract(fxT * 1.2);
    c = mix(c, vec3(1.0), fxA * 0.85 * exp(-ph * 9.0));
  } else if (fx == 16) { // neón: glowing outlines in shifting colors
    vec3 hue = 0.55 + 0.45 * cos(fxT * 1.5 + p.xyx * 4.0 + vec3(0, 2, 4));
    c = mix(c, c * 0.15 + hue * edges(p) * 1.8, fxA);
  } else if (fx == 17) { // cómic: few colors and dark lines
    float n = mix(10.0, 3.0, fxA);
    c = floor(c * n + 0.5) / n;
    c *= 1.0 - smoothstep(0.15, 0.4, edges(p)) * fxA * 0.85;
  } else if (fx == 18) { // duotono
    float L = dot(c, W);
    c = mix(c, mix(vec3(0.17, 0.05, 0.38), vec3(1.0, 0.66, 0.28), L), fxA);
  } else if (fx == 19) { // negativo
    c = mix(c, 1.0 - c, fxA);
  } else if (fx == 20) { // resplandor: the bright parts glow
    vec3 g = vec3(0);
    for (int i = 0; i < 12; i++) {
      float an = float(i) * 2.39996;
      float d = sqrt((float(i) + 0.5) / 12.0) * 0.035;
      g += max(texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * d).rgb - 0.55, 0.0);
    }
    c += g / 12.0 * 2.6 * fxA;
  } else if (fx == 21) { // barras de cine
    if (abs(uv.y - 0.5) > 0.5 - 0.13 * fxA) c = vec3(0);
  } else if (fx == 23) { // boceto a lápiz: colour dodge of the grey picture by its blurred negative = pencil lines on paper
    float g = dot(c, W);
    float b = 0.0;
    for (int i = 0; i < 8; i++) {
      float an = float(i) * 0.7854;
      b += dot(texture(tex, p + vec2(cos(an), sin(an)) * 5.0 * px * max(1.0, size.x / 1280.0)).rgb, W);
    }
    b = 1.0 - b / 8.0;
    float sk = clamp(g / max(1.0 - b, 0.02), 0.0, 1.0);
    sk = pow(sk, 4.0) * mix(1.0, 0.85 + 0.15 * g, 0.5); // darker strokes, a hint of shading
    sk *= 0.94 + 0.06 * hash(floor(uv * size / 2.0)); // paper
    c = mix(c, vec3(sk) * vec3(1.0, 0.985, 0.95), fxA);
  } else if (fx == 24) { // acuarela: flat washes, darker pigment at the edges, paper grain
    vec3 w = floor(c * 7.0 + 0.5) / 7.0;
    w = mix(c, w, 0.5);
    w *= 1.0 - 0.35 * smoothstep(0.1, 0.5, edges(p));
    w = mix(w, vec3(1.0), 0.12);
    w *= 0.93 + 0.07 * hash(floor(uv * size / 3.0));
    c = mix(c, w, fxA);
  } else if (fx == 25) { // óleo: a bit more saturated
    c = mix(c, mix(vec3(dot(c, W)), c, 1.2), fxA);
  } else if (fx == 26) { // dibujo animado: flat colours + clean dark outlines
    vec3 hsv = rgb2hsv(c);
    hsv.z = floor(hsv.z * 6.0 + 0.5) / 6.0;
    hsv.y = min(1.0, hsv.y * 1.2);
    vec3 t = hsv2rgb(hsv);
    t *= 1.0 - smoothstep(0.2, 0.45, edges(p)) * 0.9;
    c = mix(c, t, fxA);
  } else if (fx == 27) { // semitono: printed dots
    float cell = mix(5.0, 12.0, fxA) * max(1.0, size.x / 1280.0);
    vec2 q = mat2(0.7071, -0.7071, 0.7071, 0.7071) * (uv * size);
    vec2 f = fract(q / cell) - 0.5;
    float L = dot(c, W);
    float dot_ = smoothstep(0.04, 0.0, length(f) - 0.7 * pow(1.0 - L, 0.75));
    vec3 ink = mix(mix(c, vec3(1.0), 0.65), c * 0.55, dot_);
    c = mix(c, ink, fxA);
  } else if (fx == 28) { // pastel soñador: lifted, soft, pinkish highlights + a little glow
    vec3 t = mix(c, vec3(dot(c, W)), 0.25);
    t = t * 0.8 + 0.18;
    t += vec3(0.05, 0.0, 0.04) * smoothstep(0.5, 1.0, dot(c, W));
    c = mix(c, t, fxA);
  } else if (fx >= 130 && fx <= 137) { // «Artístico» (0.1.11): more painted / printed looks, one pass each
    float k = max(1.0, size.x / 1280.0);
    float L = dot(c, W);
    vec3 t = c;
    if (fx == 130) { // lápiz de color: pencil lines (colour dodge, like the sketch) tinted by the picture, hatching
      float b = 0.0;
      for (int i = 0; i < 8; i++) {
        float an = float(i) * 0.7854;
        b += dot(texture(tex, p + vec2(cos(an), sin(an)) * 4.0 * px * k).rgb, W);
      }
      b = 1.0 - b / 8.0;
      float sk = pow(clamp(L / max(1.0 - b, 0.02), 0.0, 1.0), 3.0);
      float hatch = 0.85 + 0.15 * step(0.5, fract((uv.x * size.x + uv.y * size.y) / (4.0 * k)));
      vec3 col = mix(vec3(1.0), clamp(c * 1.25, 0.0, 1.0), 0.65);
      t = col * sk * mix(1.0, hatch, 1.0 - L) * (0.95 + 0.05 * hash(floor(uv * size / 2.0)));
    } else if (fx == 131) { // cómic: flat bold colours, thick ink lines, dots in the shadows
      vec3 hsv = rgb2hsv(c);
      hsv.z = floor(hsv.z * 4.0 + 0.5) / 4.0;
      hsv.y = min(1.0, hsv.y * 1.45);
      t = hsv2rgb(hsv);
      vec2 f = fract(uv * size / (6.0 * k)) - 0.5;
      t *= 1.0 - 0.35 * step(length(f), 0.45 * (1.0 - L)) * step(L, 0.45);
      t *= 1.0 - smoothstep(0.15, 0.3, edges(p));
    } else if (fx == 132) { // grabado: lines whose thickness follows the darkness, dark ink on cream paper
      float lines = abs(fract((uv.y * size.y + sin(uv.x * 40.0) * 3.0 * k) / (5.0 * k)) - 0.5) * 2.0;
      float ink = smoothstep(L - 0.12, L + 0.12, lines);
      t = mix(vec3(0.12, 0.09, 0.07), vec3(0.96, 0.93, 0.85), ink);
    } else if (fx == 133) { // pop art: four bright bands of light
      float band = floor(clamp(L, 0.0, 0.999) * 4.0);
      t = band < 1.0 ? vec3(0.13, 0.1, 0.45) : band < 2.0 ? vec3(0.93, 0.18, 0.47) : band < 3.0 ? vec3(0.13, 0.75, 0.85) : vec3(1.0, 0.9, 0.2);
      t *= 1.0 - smoothstep(0.25, 0.45, edges(p)) * 0.8;
    } else if (fx == 134) { // carboncillo: strong soft-black strokes, smudged mid-tones, grainy paper
      float b = 0.0;
      for (int i = 0; i < 8; i++) {
        float an = float(i) * 0.7854 + 0.3;
        b += dot(texture(tex, p + vec2(cos(an), sin(an)) * 3.0 * px * k).rgb, W);
      }
      float smudge = b / 8.0;
      float v = smoothstep(0.15, 0.85, smudge);
      v = mix(v, v * v, 0.5);
      v *= 1.0 - smoothstep(0.1, 0.3, edges(p)) * 0.85;
      float grain = hash(floor(uv * size / (1.5 * k)));
      v = mix(v, v * (0.7 + 0.3 * grain), 1.0 - v);
      t = vec3(v) * vec3(0.98, 0.97, 0.94) + 0.02;
    } else if (fx == 135) { // puntillismo: coloured dots of paint on white paper
      vec2 q = uv * size / (7.0 * k);
      vec2 g = floor(q);
      t = vec3(0.97, 0.96, 0.92);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 cell = g + vec2(x, y);
        vec2 o = cell + 0.2 + 0.6 * hash2(cell);
        vec3 dotc = texture(tex, o * 7.0 * k / size).rgb;
        dotc = mix(vec3(dot(dotc, W)), dotc, 1.5);
        float r = 0.55 + 0.25 * hash(cell + 3.1);
        t = mix(t, dotc, smoothstep(r, r - 0.12, length(q - o)));
      }
    } else if (fx == 136) { // tinta china: three grey washes and black brush edges, rice paper
      float wash = floor(L * 3.0 + 0.5) / 3.0;
      t = vec3(mix(0.08, 0.96, wash));
      t *= 1.0 - smoothstep(0.12, 0.35, edges(p)) * 0.9;
      t *= vec3(1.0, 0.98, 0.94) * (0.95 + 0.05 * hash(floor(uv * size / 3.0)));
    } else { // 137 bordes de neón: the outlines glowing in shifting colours on black
      float e = smoothstep(0.08, 0.35, edges(p));
      vec3 hue = 0.5 + 0.5 * cos(6.2832 * (uv.x * 0.7 + uv.y * 0.4) + vec3(0.0, 2.1, 4.2));
      t = c * 0.12 + hue * e * 1.6;
    }
    c = mix(c, clamp(t, 0.0, 1.0), fxA);
  } else if (fx == 22) { // arcoíris
    vec3 hue = 0.5 + 0.5 * cos(6.2832 * (uv.x * 0.6 + uv.y * 0.3 - fxT * 0.25) + vec3(0, 2.1, 4.2));
    c = mix(c, c * (0.45 + hue), 0.6 * fxA);
  }
  return c;
}

${FX2}
void main() {
  vec2 st = fx > 0 ? warp(uv) : uv;
  vec4 s = fx > 0 ? fetch(st) : texture(tex, uv);
  vec3 c = s.rgb;
  float a = s.a;
  if (mAmt > 0.0) { // «Igualar color»: per-zone stats transfer in (Y, B−Y, R−Y) — twin of applyMatch() in colorMatch.ts
    float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 v = vec3(y, c.b - y, c.r - y);
    float zs = 1.0 - smoothstep(0.05, 0.5, y), zh = smoothstep(0.5, 0.95, y), zm = max(0.0, 1.0 - zs - zh);
    vec3 o = zs * (v * cmS[0] + cmD[0]) + zm * (v * cmS[1] + cmD[1]) + zh * (v * cmS[2] + cmD[2]);
    float R = o.z + o.x, B = o.y + o.x, G = (o.x - 0.2126 * R - 0.0722 * B) / 0.7152;
    c = mix(c, clamp(vec3(R, G, B), 0.0, 1.0), mAmt);
  }
  if (shp > 0.0) {
    vec3 b = (texture(tex, st + vec2(px.x, 0)).rgb + texture(tex, st - vec2(px.x, 0)).rgb + texture(tex, st + vec2(0, px.y)).rgb + texture(tex, st - vec2(0, px.y)).rgb) * 0.25;
    c += (c - b) * shp * 3.0;
  }
  if (clar != 0.0) { // local contrast: the picture minus a wide blur of it, mostly in the mid-tones
    vec3 b = vec3(0);
    for (int i = 0; i < 8; i++) {
      float an = float(i) * 0.7854;
      b += texture(tex, st + vec2(cos(an), sin(an)) * 18.0 * px * max(1.0, size.x / 1920.0)).rgb;
    }
    b /= 8.0;
    float Lc = dot(c, W);
    c += (c - b) * clar * 1.4 * (1.0 - abs(Lc - 0.5) * 1.2);
  }
  if (dhz != 0.0) { // haze ≈ the darkest channel lifted: take it away (or add a pale veil when negative)
    if (dhz > 0.0) {
      float dk = min(c.r, min(c.g, c.b));
      float k = 0.55 * dhz;
      c = (c - vec3(dk * k)) / max(1.0 - dk * k, 0.2);
      c = mix(vec3(dot(c, W)), c, 1.0 + 0.25 * dhz);
    } else c = mix(c, vec3(0.82), -dhz * 0.45);
  }
  if (expo != 0.0) c *= exp2(expo * 2.0);
  if (keyOn == 1) {
    float d = distance(cbcr(c), cbcr(keyCol));
    a *= smoothstep(keySim, keySim + keySoft + 0.001, d);
    // remove the green/blue spill on the edges
    float spill = 1.0 - smoothstep(keySim, keySim + keySoft + 0.08, d);
    c = mix(c, vec3(dot(c, W)), spill * 0.8);
  }
  c.r += temp * 0.08; c.b -= temp * 0.08;
  c.g -= tint * 0.08;
  c *= exp2(bri * 0.9);
  float L = dot(c, W);
  c += hil * 0.3 * smoothstep(0.45, 1.0, L);
  c += sha * 0.3 * (1.0 - smoothstep(0.0, 0.55, L));
  c += whi * 0.2 * smoothstep(0.7, 1.0, L);
  c += bla * 0.15 * (1.0 - smoothstep(0.0, 0.3, L));
  c = (c - 0.5) * (1.0 + con * 0.8) + 0.5;
  L = dot(c, W);
  c = mix(vec3(L), c, 1.0 + sat);
  float chroma = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  c = mix(vec3(L), c, 1.0 + vib * (1.0 - clamp(chroma, 0.0, 1.0)));
  if (hslOn == 1) c = applyHsl(clamp(c, 0.0, 1.0));
  if (repOn == 1) { // "Sustituir color": hues near repFrom take repTo's hue (and its saturation / brightness, relatively)
    vec3 h = rgb2hsv(clamp(c, 0.0, 1.0));
    float d = abs(h.x - repFrom.x); d = min(d, 1.0 - d);
    float w = (1.0 - smoothstep(repRange, repRange + repSoft + 0.001, d)) * smoothstep(0.05, 0.2, h.y);
    vec3 t = vec3(repTo.x, clamp(h.y * repTo.y / max(repFrom.y, 0.05), 0.0, 1.0), clamp(h.z * (0.6 + 0.4 * repTo.z / max(repFrom.z, 0.05)), 0.0, 1.0));
    c = mix(c, hsv2rgb(t), w);
  }
  if (toneOn == 1) { vec3 q = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0; c = vec3(texture(tone, vec2(q.r, 0.5)).r, texture(tone, vec2(q.g, 0.5)).g, texture(tone, vec2(q.b, 0.5)).b); }
  c = mix(c, c * 0.75 + 0.14, fade);
  c = clamp(c, 0.0, 1.0);
  if (lutAmt > 0.0) {
    vec3 lc = c * ((lutSize - 1.0) / lutSize) + 0.5 / lutSize;
    c = mix(c, texture(lut, lc).rgb, lutAmt);
  }
  if (fx > 0) c = clamp(effectColor(c, st), 0.0, 1.0);
  if (fx == 21 && abs(uv.y - 0.5) > 0.5 - 0.13 * fxA) a = 1.0; // the bars are solid, even over a cut-out
  if (fx == 140 && fxP.y > 0.5) a = mix(1.0, a, filmInside()); // so is the negative frame
  if (grn > 0.0) c = clamp(c + (hash(floor(uv * size)) - 0.5) * 0.22 * grn * (1.0 - 0.5 * dot(c, W)), 0.0, 1.0);
  if (vig > 0.0) c *= 1.0 - vig * smoothstep(0.35, 1.0, length((uv - 0.5) * 1.414));
  if (maskType > 0) a *= maskAlpha();
  o = vec4(c * a, a);
}`;

/* ---------- LUTs ---------- */

interface LutData {
  name: string;
  size: number;
  data: Float32Array; // RGBA, r fastest
}
/** The LUT table; generated looks are only built the first time something asks for them (fast start-up). */
class LazyLuts extends Map<string, LutData> {
  private make = new Map<string, () => LutData>();
  lazy(id: string, f: () => LutData) {
    this.make.set(id, f);
  }
  has(id: string) {
    return super.has(id) || this.make.has(id);
  }
  get(id: string) {
    let v = super.get(id);
    const f = v ? undefined : this.make.get(id);
    if (f) {
      v = f();
      super.set(id, v);
      this.make.delete(id);
    }
    return v;
  }
}
const luts = new LazyLuts();
const lutListeners = new Set<() => void>();
export const onLutsChange = (f: () => void) => (lutListeners.add(f), () => void lutListeners.delete(f));

function makeLut(name: string, f: (r: number, g: number, b: number) => [number, number, number], size = 17): LutData {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const [R, G, B] = f(r / (size - 1), g / (size - 1), b / (size - 1));
        data[i++] = Math.min(1, Math.max(0, R));
        data[i++] = Math.min(1, Math.max(0, G));
        data[i++] = Math.min(1, Math.max(0, B));
        data[i++] = 1;
      }
  return { name, size, data };
}
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sCurve = (x: number, k: number) => x + k * (x - 0.5) * (1 - Math.abs(2 * x - 1));

/** Built-in looks, made by code (no files, no licenses). */
export const BUILTIN_LUTS: [string, string][] = [
  ['cine', 'Cine (naranja y azul)'],
  ['calido', 'Cálido'],
  ['frio', 'Frío'],
  ['vivo', 'Vivo (césped verde)'],
  ['vintage', 'Vintage'],
  ['bn', 'Blanco y negro'],
  ['noche', 'Partido nocturno'],
  ['suave', 'Piel suave'],
  ['rosa', 'Rosa pastel'],
  ['dorada', 'Hora dorada'],
  ['bosque', 'Bosque'],
  ['cielo', 'Cielo azul'],
  ['atardecer', 'Atardecer'],
  ['accion', 'Acción'],
  ['mate', 'Mate'],
  ['western', 'Western'],
  ['polaroid', 'Polaroid'],
  ['setenta', 'Años 70'],
  ['cruzado', 'Proceso cruzado'],
  ['noir', 'Noir'],
  ['sepia', 'Sepia'],
  ['selenio', 'Selenio'],
  ['neonoche', 'Neón nocturno'],
  ['luna', 'Luz de luna'],
  ['comida', 'Apetitoso'],
  ['invierno', 'Invierno'],
  ['nostalgica', 'Película nostálgica'],
  ['ciudad', 'Noche de ciudad'],
  ['navidad', 'Navidad cálida'],
  ['desvaido', 'Recuerdo desvaído'],
  ['verano', 'Verano de película'],
];

luts.set('cine', makeLut('Cine', (r, g, b) => {
  const l = lum(r, g, b);
  const t = l < 0.5 ? (0.5 - l) * 2 : 0;
  const w = l > 0.5 ? (l - 0.5) * 2 : 0;
  return [sCurve(r, 0.25) - t * 0.08 + w * 0.08, sCurve(g, 0.25) + t * 0.02 + w * 0.02, sCurve(b, 0.25) + t * 0.12 - w * 0.08];
}));
luts.set('calido', makeLut('Cálido', (r, g, b) => [r * 1.06 + 0.02, g * 1.01, b * 0.88]));
luts.set('frio', makeLut('Frío', (r, g, b) => [r * 0.9, g * 0.99, b * 1.08 + 0.02]));
luts.set('vivo', makeLut('Vivo', (r, g, b) => {
  const l = lum(r, g, b);
  const k = 1.35;
  return [sCurve(l + (r - l) * k, 0.18), sCurve(l + (g - l) * k * 1.08, 0.18), sCurve(l + (b - l) * k, 0.18)];
}));
luts.set('vintage', makeLut('Vintage', (r, g, b) => {
  const l = lum(r, g, b);
  return [0.08 + 0.85 * (l + (r - l) * 0.7) + 0.04, 0.08 + 0.82 * (l + (g - l) * 0.7), 0.1 + 0.7 * (l + (b - l) * 0.7)];
}));
luts.set('bn', makeLut('B/N', (r, g, b) => {
  const l = sCurve(lum(r, g, b), 0.3);
  return [l, l, l];
}));
luts.set('noche', makeLut('Nocturno', (r, g, b) => [sCurve(0.03 + r * 1.12, 0.12) * 0.97, sCurve(0.03 + g * 1.12, 0.12), sCurve(0.04 + b * 1.12, 0.12) * 1.03]));

const mixc = (a: number, b: number, t: number) => a + (b - a) * t;
const satur = (r: number, g: number, b: number, k: number): [number, number, number] => {
  const l = lum(r, g, b);
  return [l + (r - l) * k, l + (g - l) * k, l + (b - l) * k];
};
const look = (id: string, name: string, f: (r: number, g: number, b: number) => [number, number, number]) => luts.set(id, makeLut(name, f));
look('suave', 'Piel suave', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.9);
  return [0.05 + R * 0.95 + 0.02, 0.05 + G * 0.93 + 0.01, 0.06 + B * 0.9];
});
look('rosa', 'Rosa pastel', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.8);
  return [0.08 + R * 0.92 + 0.03, 0.06 + G * 0.88, 0.08 + B * 0.9 + 0.03];
});
look('dorada', 'Hora dorada', (r, g, b) => {
  const l = lum(r, g, b);
  return [sCurve(r * 1.08 + 0.04, 0.12), sCurve(g * 1.0 + 0.02, 0.12), sCurve(b * 0.82, 0.12) + (1 - l) * 0.03];
});
look('bosque', 'Bosque', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 1.15);
  return [sCurve(R * 0.96, 0.15), sCurve(G * 1.08, 0.15), sCurve(B * 0.95, 0.15)];
});
look('cielo', 'Cielo azul', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 1.15);
  const blueish = Math.max(0, b - (r + g) / 2);
  return [sCurve(R - blueish * 0.15, 0.12), sCurve(G + blueish * 0.05, 0.12), sCurve(B + blueish * 0.2, 0.12)];
});
look('atardecer', 'Atardecer', (r, g, b) => {
  const l = lum(r, g, b);
  return [sCurve(r * 1.1 + 0.03, 0.15), sCurve(g * 0.95 + 0.01, 0.15), sCurve(b * 0.85 + (1 - l) * 0.08, 0.15)];
});
look('accion', 'Acción', (r, g, b) => {
  const l = lum(r, g, b);
  const sh = l < 0.5 ? (0.5 - l) * 2 : 0;
  const [R, G, B] = satur(r, g, b, 0.85);
  return [sCurve(R, 0.4) - sh * 0.06 + 0.02, sCurve(G, 0.4) + sh * 0.03, sCurve(B, 0.4) + sh * 0.1 - 0.03];
});
look('mate', 'Mate', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.85);
  return [0.1 + R * 0.84, 0.1 + G * 0.84, 0.12 + B * 0.82];
});
look('western', 'Western', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.6);
  return [sCurve(R * 1.08 + 0.04, 0.2), sCurve(G * 0.98 + 0.02, 0.2), sCurve(B * 0.75, 0.2)];
});
look('polaroid', 'Polaroid', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.85);
  return [0.06 + R * 0.9 + 0.03, 0.04 + G * 0.92 + 0.02, 0.1 + B * 0.8];
});
look('setenta', 'Años 70', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.75);
  return [0.08 + sCurve(R, 0.1) * 0.88 + 0.06, 0.06 + sCurve(G, 0.1) * 0.85 + 0.02, 0.04 + sCurve(B, 0.1) * 0.7];
});
look('cruzado', 'Proceso cruzado', (r, g, b) => [sCurve(r, 0.35) * 1.05, sCurve(g, 0.2) * 1.05 + 0.02, mixc(0.18, 0.75, b)]);
look('noir', 'Noir', (r, g, b) => {
  const l = sCurve(sCurve(lum(r, g, b), 0.4), 0.3);
  return [l, l, l];
});
look('sepia', 'Sepia', (r, g, b) => {
  const l = lum(r, g, b);
  return [l * 1.07 + 0.05, l * 0.9 + 0.03, l * 0.68 + 0.02];
});
look('selenio', 'Selenio', (r, g, b) => {
  const l = sCurve(lum(r, g, b), 0.2);
  return [l * 0.94, l * 0.98, l * 1.05 + 0.03];
});
look('neonoche', 'Neón nocturno', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 1.3);
  const l = lum(r, g, b);
  return [sCurve(R * 1.05 + (1 - l) * 0.05, 0.25), sCurve(G * 0.9, 0.25), sCurve(B * 1.1 + (1 - l) * 0.1, 0.25)];
});
look('luna', 'Luz de luna', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.5);
  return [sCurve(R * 0.85, 0.15), sCurve(G * 0.93 + 0.02, 0.15), sCurve(B * 1.05 + 0.06, 0.15)];
});
look('comida', 'Apetitoso', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 1.25);
  return [sCurve(R * 1.05 + 0.02, 0.12), sCurve(G * 1.01 + 0.01, 0.12), sCurve(B * 0.9, 0.12)];
});
look('invierno', 'Invierno', (r, g, b) => {
  const [R, G, B] = satur(r, g, b, 0.7);
  return [0.03 + R * 0.88, 0.04 + G * 0.95, 0.06 + B * 1.04];
});

/**
 * «Película» looks: only the colour of the film effects (code 140 in lib/effectsGlsl.ts, same numbers) — teal / amber
 * split toning, contained saturation except the warm tones, deep blacks and whites rolling off softly. The halo,
 * grain and frame need the effect («Efectos › Película»).
 */
type V3 = [number, number, number];
const filmLook = (lo: V3, hi: V3, wp: number, ex: number, sa: number, bp: number) => (r: number, g: number, b: number): V3 => {
  const ss = (x: number, a: number, z: number) => { const t = Math.min(1, Math.max(0, (x - a) / (z - a))); return t * t * (3 - 2 * t); };
  const warm = ss(r - b, 0.03, 0.25) * ss(r - g, -0.05, 0.1);
  let c = satur(r, g, b, mixc(sa, 1.08, warm)).map((x) => {
    x *= ex;
    x = bp >= 0 ? Math.max(x - bp, 0) / (1 - bp) : x * (1 + bp) - bp;
    x = Math.min(1, Math.max(0, x));
    return mixc(x, x * x * (3 - 2 * x), 0.3);
  }) as V3;
  const l = lum(...c);
  const kl = 1 - ss(l, 0, 0.5), kh = ss(l, 0.3, 0.85);
  c = c.map((x, i) => Math.max(0, x + lo[i] * kl + hi[i] * kh)) as V3;
  return c.map((x) => x / (1 + x * (1 / wp - 1))) as V3;
};
look('nostalgica', 'Película nostálgica', filmLook([-0.03, 0.035, 0.055], [0.075, 0.02, -0.075], 0.6, 0.86, 0.7, 0.035));
look('ciudad', 'Noche de ciudad', filmLook([-0.04, 0.05, 0.09], [0.06, 0, -0.05], 0.68, 0.74, 0.85, 0.045));
look('navidad', 'Navidad cálida', filmLook([-0.01, 0.025, 0.035], [0.1, 0.045, -0.09], 0.7, 0.92, 0.82, 0.025));
look('desvaido', 'Recuerdo desvaído', filmLook([0, 0.03, 0.045], [0.05, 0.03, -0.04], 0.78, 1, 0.55, -0.09));
look('verano', 'Verano de película', filmLook([-0.03, 0.045, 0.07], [0.06, 0.035, -0.05], 0.84, 1.02, 0.92, 0.01));

/**
 * Generated looks (item 15, Dec 2026: "generate + free sources"): our own recipes, no copied presets. A recipe is a
 * few photographic knobs; each becomes a 17³ LUT the first time it's used (`luts.lazy`).
 */
type Recipe = {
  /** exposure (+0.1 = 10 % brighter) */ exp?: number;
  /** + warm / − cool */ temp?: number;
  /** + magenta / − green */ tint?: number;
  /** saturation (1 = same) */ sat?: number;
  /** extra saturation for dull colours only */ vib?: number;
  /** S-curve contrast (negative = flatter) */ con?: number;
  /** lifted blacks */ fade?: number;
  /** brightest white (1 = pure white) */ white?: number;
  /** colour added to the shadows / highlights */ sh?: V3;
  hi?: V3;
  /** monochrome, toned with this colour */ mono?: V3;
  /** midtones (< 1 = brighter) */ gamma?: number;
};
const recipe = (p: Recipe) => (r: number, g: number, b: number): V3 => {
  const e = 1 + (p.exp ?? 0);
  const t = p.temp ?? 0;
  const ti = p.tint ?? 0;
  let c: V3 = [r * e * (1 + t * 0.08), g * e * (1 - ti * 0.05), b * e * (1 - t * 0.1)];
  if (p.mono) {
    const l = lum(...c);
    c = [l * p.mono[0], l * p.mono[1], l * p.mono[2]];
  } else {
    let s = p.sat ?? 1;
    if (p.vib) s *= 1 + p.vib * (1 - Math.min(1, (Math.max(...c) - Math.min(...c)) * 2));
    c = satur(c[0], c[1], c[2], s);
  }
  if (p.gamma) c = c.map((x) => Math.pow(Math.max(0, x), p.gamma!)) as V3;
  if (p.con) c = c.map((x) => sCurve(clamp01(x), p.con!)) as V3;
  const l = clamp01(lum(...c));
  const ks = (1 - l) * (1 - l);
  const kh = l * l;
  if (p.sh) c = c.map((x, i) => x + p.sh![i] * ks) as V3;
  if (p.hi) c = c.map((x, i) => x + p.hi![i] * kh) as V3;
  const f = p.fade ?? 0;
  const w = p.white ?? 1;
  return c.map((x) => f + clamp01(x) * (w - f)) as V3;
};
const GENERATED: [string, string, string[], Recipe][] = [
  // Tendencia
  ['g-brillo', 'Brillo limpio', ['Tendencia'], { exp: 0.06, vib: 0.3, con: 0.1, temp: 0.05 }],
  ['g-crema', 'Crema', ['Tendencia', 'Destacado'], { temp: 0.25, sat: 0.85, fade: 0.05, hi: [0.03, 0.02, -0.02] }],
  ['g-melocoton', 'Melocotón', ['Tendencia'], { temp: 0.3, tint: 0.15, sat: 0.9, fade: 0.04, hi: [0.04, 0.01, 0] }],
  ['g-nube', 'Nube', ['Tendencia'], { exp: 0.08, sat: 0.75, fade: 0.08, con: -0.1, temp: -0.05 }],
  ['g-oliva', 'Oliva', ['Tendencia'], { temp: 0.15, tint: -0.25, sat: 0.85, con: 0.12, sh: [0, 0.03, 0] }],
  ['g-cobre', 'Cobre', ['Tendencia', 'Destacado'], { temp: 0.4, sat: 1.05, con: 0.18, sh: [0.02, 0, -0.02], hi: [0.05, 0.02, -0.04] }],
  ['g-hielo', 'Azul hielo', ['Tendencia'], { temp: -0.4, sat: 0.85, con: 0.1, hi: [0, 0.02, 0.05] }],
  ['g-cereza', 'Cereza', ['Tendencia'], { tint: 0.25, sat: 1.1, con: 0.15, hi: [0.05, 0, 0.02] }],
  // Retrato
  ['g-porcelana', 'Porcelana', ['Retrato'], { exp: 0.05, sat: 0.8, con: -0.05, fade: 0.03, temp: -0.05, tint: 0.08 }],
  ['g-miel', 'Miel', ['Retrato'], { temp: 0.3, sat: 0.95, con: 0.08, hi: [0.04, 0.02, -0.03] }],
  ['g-rubor', 'Rubor', ['Retrato'], { tint: 0.2, temp: 0.1, sat: 0.9, fade: 0.03 }],
  ['g-natural', 'Natural', ['Retrato'], { vib: 0.2, con: 0.06 }],
  ['g-luminoso', 'Luminoso', ['Retrato'], { exp: 0.1, gamma: 0.92, sat: 0.95, white: 0.98 }],
  ['g-bronce', 'Bronceado', ['Retrato'], { temp: 0.35, sat: 1.1, con: 0.12, sh: [0.02, 0.01, -0.02] }],
  // Paisaje / viaje
  ['g-alpes', 'Alpes', ['Paisaje'], { temp: -0.2, vib: 0.4, con: 0.15, hi: [0, 0.01, 0.04] }],
  ['g-tropical', 'Tropical', ['Paisaje'], { vib: 0.6, sat: 1.1, temp: 0.1, con: 0.1, tint: -0.1 }],
  ['g-desierto', 'Desierto', ['Paisaje'], { temp: 0.45, sat: 0.9, con: 0.15, fade: 0.03 }],
  ['g-otono', 'Otoño', ['Paisaje'], { temp: 0.35, tint: -0.05, sat: 1.15, con: 0.12, sh: [0.02, 0, -0.03] }],
  ['g-mar', 'Mar', ['Paisaje'], { temp: -0.25, tint: -0.1, vib: 0.4, con: 0.1, sh: [-0.02, 0.02, 0.04] }],
  ['g-bruma', 'Bruma', ['Paisaje'], { sat: 0.7, fade: 0.12, con: -0.15, temp: -0.1, white: 0.95 }],
  // Comida
  ['g-horno', 'Recién hecho', ['Comida'], { temp: 0.25, vib: 0.35, con: 0.12, exp: 0.04 }],
  ['g-fresco', 'Fresco', ['Comida'], { vib: 0.4, tint: -0.1, con: 0.1, exp: 0.05 }],
  ['g-cafe', 'Café', ['Comida'], { temp: 0.3, sat: 0.85, con: 0.2, sh: [0.03, 0.01, -0.02], fade: 0.03 }],
  ['g-dulce', 'Dulce', ['Comida'], { tint: 0.12, temp: 0.12, sat: 1.05, exp: 0.06, fade: 0.04 }],
  // Pastel
  ['g-algodon', 'Algodón', ['Pastel', 'Destacado'], { exp: 0.08, sat: 0.7, fade: 0.1, tint: 0.15, white: 0.97 }],
  ['g-menta', 'Menta', ['Pastel'], { exp: 0.06, sat: 0.75, fade: 0.08, tint: -0.15, temp: -0.1 }],
  ['g-lavanda', 'Lavanda', ['Pastel'], { exp: 0.06, sat: 0.7, fade: 0.09, tint: 0.18, temp: -0.15 }],
  ['g-vainilla', 'Vainilla', ['Pastel'], { exp: 0.07, sat: 0.7, fade: 0.08, temp: 0.2 }],
  ['g-cielo-pastel', 'Cielo pastel', ['Pastel'], { exp: 0.07, sat: 0.7, fade: 0.09, temp: -0.25 }],
  // Sombrío
  ['g-tormenta', 'Tormenta', ['Sombrío'], { temp: -0.2, sat: 0.6, con: 0.25, exp: -0.08, sh: [0, 0.01, 0.03] }],
  ['g-bosque-oscuro', 'Bosque oscuro', ['Sombrío'], { tint: -0.2, sat: 0.7, con: 0.22, exp: -0.06, sh: [-0.01, 0.03, 0.02] }],
  ['g-carbon', 'Carbón', ['Sombrío'], { sat: 0.5, con: 0.3, exp: -0.05, fade: 0.04 }],
  ['g-plomo', 'Plomo', ['Sombrío'], { temp: -0.1, sat: 0.45, con: 0.18, fade: 0.06, white: 0.92 }],
  ['g-vino', 'Vino', ['Sombrío'], { tint: 0.25, temp: 0.1, sat: 0.8, con: 0.22, exp: -0.06, sh: [0.03, 0, 0.01] }],
  ['g-sombra-azul', 'Sombra azul', ['Sombrío'], { sat: 0.75, con: 0.2, sh: [-0.02, 0.01, 0.06], hi: [0.03, 0.01, -0.02] }],
  // Cine
  ['g-suspense', 'Suspense', ['Películas'], { temp: -0.15, tint: -0.1, sat: 0.7, con: 0.25, sh: [-0.02, 0.03, 0.04] }],
  ['g-epico', 'Épico', ['Películas', 'Destacado'], { sat: 0.9, con: 0.3, sh: [-0.03, 0.02, 0.06], hi: [0.06, 0.02, -0.05] }],
  ['g-drama', 'Drama', ['Películas'], { sat: 0.6, con: 0.32, exp: -0.04 }],
  ['g-ensueno', 'Ensueño', ['Películas'], { exp: 0.06, sat: 0.85, con: -0.1, fade: 0.06, hi: [0.04, 0.02, 0.02], white: 0.96 }],
  ['g-futuro', 'Futurista', ['Películas'], { temp: -0.3, tint: 0.1, sat: 0.9, con: 0.2, sh: [0, 0.02, 0.06], hi: [0, 0.03, 0.04] }],
  ['g-codigo', 'Código verde', ['Películas'], { tint: -0.35, sat: 0.75, con: 0.22, sh: [-0.01, 0.04, 0], hi: [0, 0.04, 0.01] }],
  // Retro
  ['g-postal', 'Postal', ['Retro'], { temp: 0.25, sat: 0.8, fade: 0.08, con: 0.08, sh: [0, 0.02, 0.03], hi: [0.04, 0.02, -0.04] }],
  ['g-ochenta', 'Años 80', ['Retro'], { tint: 0.15, sat: 1.15, con: 0.12, sh: [0.02, -0.01, 0.05], hi: [0.05, 0.02, -0.02] }],
  ['g-noventa', 'Años 90', ['Retro'], { temp: 0.1, tint: -0.08, sat: 0.9, fade: 0.06, con: 0.1, sh: [0, 0.02, 0.02] }],
  ['g-diapositiva', 'Diapositiva', ['Retro'], { sat: 1.25, con: 0.28, temp: 0.05, sh: [0, 0, 0.03] }],
  ['g-gastado', 'Gastado', ['Retro'], { sat: 0.65, fade: 0.12, temp: 0.2, white: 0.9, con: -0.05 }],
  ['g-instantanea', 'Instantánea', ['Retro'], { temp: 0.15, sat: 0.85, fade: 0.1, white: 0.93, sh: [0, 0.03, 0.03], hi: [0.03, 0.02, -0.03] }],
  // Vivo
  ['g-pop', 'Pop', ['Vivo'], { sat: 1.35, con: 0.2 }],
  ['g-sol', 'Sol de verano', ['Vivo'], { temp: 0.2, vib: 0.5, exp: 0.05, con: 0.1 }],
  ['g-color', 'Color total', ['Vivo'], { vib: 0.8, sat: 1.1, con: 0.12 }],
  ['g-detalle', 'Detalle', ['Vivo'], { con: 0.3, vib: 0.3, gamma: 0.95 }],
  // Blanco y negro
  ['g-bn-suave', 'B/N suave', ['Blanco y negro'], { mono: [1, 1, 1], con: -0.05, fade: 0.06 }],
  ['g-bn-duro', 'B/N contraste', ['Blanco y negro'], { mono: [1, 1, 1], con: 0.4 }],
  ['g-cianotipia', 'Cianotipia', ['Blanco y negro'], { mono: [0.82, 0.95, 1.12], con: 0.12 }],
  ['g-tono-cafe', 'Tono café', ['Blanco y negro'], { mono: [1.08, 0.98, 0.84], con: 0.15, fade: 0.04 }],
  ['g-plata', 'Plata', ['Blanco y negro'], { mono: [0.98, 1, 1.03], exp: 0.05, con: 0.2, white: 0.97 }],
  // Noche
  ['g-neon-rosa', 'Neón rosa', ['Noche'], { tint: 0.3, sat: 1.25, con: 0.18, sh: [0.02, -0.01, 0.06] }],
  ['g-ciudad-azul', 'Ciudad azul', ['Noche'], { temp: -0.4, sat: 1.05, con: 0.2, exp: 0.04 }],
  ['g-farolas', 'Farolas', ['Noche'], { temp: 0.45, sat: 1.05, con: 0.18, sh: [0, 0.01, 0.04] }],
  ['g-medianoche', 'Medianoche', ['Noche'], { temp: -0.3, sat: 0.75, con: 0.15, exp: -0.08, sh: [-0.01, 0, 0.05] }],
];
for (const [id, name, groups, p] of GENERATED) {
  luts.lazy(id, () => makeLut(name, recipe(p)));
  BUILTIN_LUTS.push([id, name]);
  void groups; // their old gallery rows (Tendencia, Retro…) were replaced by FILTER_GROUPS below (24 Dec 2026)
}

/**
 * The filter gallery (Rafa, 24 Dec 2026: «rehacer y ampliar», ~55 looks by category). Every look is our own `pro`
 * recipe (no copied presets, no brand names) built as a 25³ LUT the first time it's used, so on the GPU a look costs
 * the same as any other: one 3D-texture fetch. The looks that were in the gallery before stay registered (above) so
 * old projects keep their colour, but only these are offered.
 *
 * How a look is built (the order a colourist works in): white balance + exposure → per-hue saturation / hue shifts
 * (skin hues protected, teal & orange pushes warm hues to amber and cool ones to teal) → filmic contrast (S-curve
 * plus a soft highlight shoulder) → split toning by luminance → lifted, tinted blacks («fade») and a lowered white.
 * B/N looks mix the channels like a coloured lens filter (red = dark skies) before toning.
 */
type Pro = {
  temp?: number; tint?: number; exp?: number;
  /** S-curve contrast; negative = flatter */ con?: number;
  /** highlight roll-off 0…1 (film shoulder) */ roll?: number;
  /** midtones: < 1 brighter */ gamma?: number;
  sat?: number; vib?: number;
  /** 0…1: how much skin hues ignore the saturation change and get smoothed */ skin?: number;
  /** teal & orange amount 0…1 */ to?: number;
  /** per hue band: [hue shift in degrees, saturation ×, lightness +] */
  reds?: V3; oranges?: V3; yellows?: V3; greens?: V3; aquas?: V3; blues?: V3; purples?: V3;
  sh?: V3; hi?: V3;
  /** black point lift (grey or a colour) */ fade?: number | V3;
  white?: number;
  /** B/N: channel weights (like a lens filter) then the tone colour */ mono?: V3; tone?: V3;
};
const BANDS: [keyof Pro, number][] = [['reds', 0], ['oranges', 30], ['yellows', 60], ['greens', 120], ['aquas', 180], ['blues', 225], ['purples', 285]];
const hdist = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
/** signed shortest turn from a to b */
const hdiff = (b: number, a: number) => ((b - a + 540) % 360) - 180;
const band = (h: number, c: number, w: number) => { const t = Math.max(0, 1 - hdist(h, c) / w); return t * t * (3 - 2 * t); };
function toHsv(r: number, g: number, b: number): V3 {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-6) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx > 0 ? d / mx : 0, mx];
}
function fromHsv(h: number, s: number, v: number): V3 {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}
const pro = (p: Pro) => (r: number, g: number, b: number): V3 => {
  const e = Math.pow(2, p.exp ?? 0), t = p.temp ?? 0, ti = p.tint ?? 0;
  let c: V3 = [r * e * (1 + t * 0.08), g * e * (1 - ti * 0.05), b * e * (1 - t * 0.1)];
  if (p.mono) {
    const w = p.mono, k = w[0] + w[1] + w[2];
    const l = (c[0] * w[0] + c[1] * w[1] + c[2] * w[2]) / k;
    c = [l, l, l];
  } else {
    let [h, s, v] = toHsv(...c);
    const h0 = h;
    // skin: orange hues, moderate saturation
    const sk = band(h0, 20, 30) * Math.min(1, s * 5) * (1 - Math.max(0, s - 0.65) * 2.5);
    let sat = p.sat ?? 1;
    if (p.vib) sat *= 1 + p.vib * (1 - Math.min(1, s * 1.6)) * (1 - sk * 0.7);
    if (p.skin) sat = mixc(sat, Math.min(sat, 1) * 0.97, sk * p.skin);
    for (const [key, hc] of BANDS) {
      const o = p[key] as V3 | undefined;
      if (!o) continue;
      const w = band(h0, hc, key === 'greens' || key === 'blues' ? 45 : 32) * Math.min(1, s * 4);
      // skin keeps out of the other bands' pushes (only «oranges» is meant to touch it)
      const wk = key === 'oranges' ? w : w * (1 - sk * 0.85);
      h += o[0] * wk;
      sat *= 1 + (o[1] - 1) * wk;
      v *= 1 + o[2] * w;
    }
    if (p.to) {
      const warm = band(h0, 35, 60) * (1 - sk * 0.5), cool = band(h0, 200, 70);
      h += hdiff(32, h0) * 0.35 * warm * p.to + hdiff(195, h0) * 0.5 * cool * p.to;
      sat *= 1 + 0.25 * p.to * (warm + cool);
    }
    c = fromHsv((h + 360) % 360, clamp01(s * sat), v);
  }
  if (p.gamma) c = c.map((x) => Math.pow(Math.max(0, x), p.gamma!)) as V3;
  if (p.con) c = c.map((x) => sCurve(clamp01(x), p.con!)) as V3;
  // film shoulder: highlights (and anything pushed past white) bend softly instead of clipping
  if (p.roll) c = c.map((x) => (x <= 0.75 ? x : 0.75 + (x - 0.75) / (1 + p.roll! * 2 * (x - 0.75)))) as V3;
  if (p.mono && p.tone) c = c.map((x, i) => x * p.tone![i]) as V3;
  const l = clamp01(lum(...c));
  const ks = (1 - l) * (1 - l), kh = l * l;
  if (p.sh) c = c.map((x, i) => x + p.sh![i] * ks) as V3;
  if (p.hi) c = c.map((x, i) => x + p.hi![i] * kh) as V3;
  const f: V3 = typeof p.fade === 'number' ? [p.fade, p.fade, p.fade] : p.fade ?? [0, 0, 0];
  const w = p.white ?? 1;
  return c.map((x, i) => f[i] + clamp01(x) * (w - f[i])) as V3;
};
const GALLERY: [string, string, Pro | null][] = [];
export const FILTER_GROUPS: [string, string[]][] = [];
const cat = (group: string, items: [string, string, Pro | null][]) => {
  const row = FILTER_GROUPS.find(([g]) => g === group);
  if (row) row[1].push(...items.map(([id]) => id));
  else FILTER_GROUPS.push([group, items.map(([id]) => id)]);
  for (const it of items) {
    const [id, name, p] = it;
    if (p) {
      luts.lazy(id, () => makeLut(name, pro(p), 25));
      BUILTIN_LUTS.push([id, name]);
    }
    if (!GALLERY.find(([g]) => g === id)) GALLERY.push(it);
  }
};
const SKIN = 0.8;
cat('Cine', [
  ['c-naranja-azul', 'Naranja y azul', { to: 0.8, con: 0.2, roll: 0.5, sat: 0.95, skin: SKIN, sh: [-0.03, 0.02, 0.06], hi: [0.04, 0.015, -0.03] }],
  ['c-taquilla', 'Taquillazo', { to: 1, con: 0.32, roll: 0.6, exp: -0.05, sat: 1.05, skin: SKIN, sh: [-0.04, 0.03, 0.08], hi: [0.05, 0.02, -0.04] }],
  ['c-thriller', 'Thriller', { temp: -0.1, tint: -0.2, sat: 0.65, con: 0.28, roll: 0.5, greens: [10, 0.8, -0.05], sh: [-0.02, 0.04, 0.03], hi: [0.01, 0.03, 0] }],
  ['c-drama', 'Drama', { sat: 0.6, con: 0.35, roll: 0.6, exp: -0.06, skin: 0.5, hi: [0.03, 0.015, -0.01], fade: 0.015 }],
  ['c-indie', 'Indie', { temp: 0.15, sat: 0.8, con: -0.05, fade: [0.07, 0.06, 0.05], white: 0.95, greens: [-15, 0.75, 0], hi: [0.03, 0.02, -0.02] }],
  ['c-futuro', 'Ciencia ficción', { temp: -0.3, sat: 0.85, con: 0.22, roll: 0.5, aquas: [0, 1.2, 0], oranges: [0, 0.8, 0], sh: [-0.02, 0.02, 0.06], hi: [-0.01, 0.03, 0.04] }],
  ['c-blanqueado', 'Blanqueado', { sat: 0.45, con: 0.42, roll: 0.4, gamma: 1.05, skin: 0.3, hi: [0.02, 0.02, 0.01] }],
  ['c-epica', 'Épica', { temp: 0.1, to: 0.5, sat: 0.85, con: 0.3, roll: 0.6, exp: -0.08, blues: [-10, 0.9, -0.08], sh: [-0.02, 0.01, 0.04] }],
  ['nostalgica', 'Película nostálgica', null],
]);
cat('Analógico', [
  ['a-retrato400', 'Retrato 400', { temp: 0.12, sat: 0.88, con: -0.04, roll: 0.8, skin: 1, oranges: [-3, 0.95, 0.03], greens: [-8, 0.8, 0], blues: [-6, 0.85, 0], fade: [0.035, 0.03, 0.03], hi: [0.025, 0.015, -0.01] }],
  ['a-color100', 'Color 100', { sat: 1.2, vib: 0.2, con: 0.22, roll: 0.5, skin: 0.8, reds: [0, 1.1, 0], blues: [-5, 1.15, -0.04], hi: [0.02, 0.01, -0.01] }],
  ['a-verde400', 'Verde 400', { tint: -0.1, sat: 0.82, con: -0.05, roll: 0.8, exp: 0.08, skin: 0.9, greens: [20, 0.85, 0.02], blues: [-10, 0.8, 0.04], oranges: [0, 0.9, 0.04], sh: [-0.01, 0.025, 0.03], fade: 0.03 }],
  ['a-diapo50', 'Diapositiva 50', { sat: 1.15, con: 0.28, roll: 0.3, exp: -0.04, skin: 1, greens: [-5, 1.2, -0.04], blues: [5, 1.2, -0.08], reds: [0, 1.15, 0] }],
  ['a-tungsteno', 'Tungsteno 800', { temp: -0.35, sat: 0.92, skin: 0.9, con: 0.16, roll: 0.7, reds: [-5, 1.12, 0.03], oranges: [-3, 1, 0.02], aquas: [5, 1.1, 0], sh: [-0.01, 0.02, 0.05], fade: [0.02, 0.025, 0.04] }],
  ['a-super200', 'Super 200', { tint: -0.15, temp: 0.05, sat: 1.05, con: 0.14, roll: 0.5, greens: [15, 1.1, 0], sh: [0, 0.025, 0.015], hi: [0.02, 0.02, -0.01], fade: 0.025 }],
  ['a-oro200', 'Oro 200', { temp: 0.3, sat: 1.05, con: 0.12, roll: 0.6, yellows: [-5, 1.1, 0.03], blues: [-10, 0.85, 0], hi: [0.04, 0.025, -0.03], fade: [0.03, 0.025, 0.015] }],
  ['a-instantanea', 'Instantánea', { temp: 0.12, sat: 0.8, con: 0.06, fade: [0.08, 0.08, 0.1], white: 0.93, sh: [0, 0.02, 0.03], hi: [0.04, 0.02, -0.03] }],
  ['desvaido', 'Recuerdo desvaído', null],
  ['verano', 'Verano de película', null],
]);
cat('Retrato', [
  ['r-natural', 'Natural', { vib: 0.2, con: 0.06, roll: 0.4, skin: 1, oranges: [0, 1, 0.02] }],
  ['r-melocoton', 'Melocotón', { temp: 0.18, tint: 0.1, sat: 0.92, roll: 0.6, skin: 1, oranges: [-4, 0.95, 0.04], fade: 0.03, hi: [0.03, 0.01, 0] }],
  ['r-porcelana', 'Porcelana', { exp: 0.08, sat: 0.8, con: -0.06, temp: -0.05, tint: 0.06, skin: 1, oranges: [0, 0.85, 0.05], fade: 0.025, white: 0.98 }],
  ['r-dorado', 'Dorado', { temp: 0.3, sat: 0.98, con: 0.08, roll: 0.6, skin: 0.9, oranges: [-2, 1, 0.03], hi: [0.04, 0.02, -0.03] }],
  ['r-rubor', 'Rubor', { tint: 0.18, temp: 0.08, sat: 0.92, skin: 0.8, reds: [5, 1.05, 0.03], fade: 0.025 }],
  ['r-luz', 'Luz suave', { exp: 0.12, gamma: 0.94, sat: 0.9, con: -0.08, roll: 0.8, skin: 1, fade: 0.035, white: 0.97 }],
  ['r-bronce', 'Bronceado', { temp: 0.28, sat: 1.08, con: 0.14, roll: 0.5, oranges: [-4, 1.08, -0.02], sh: [0.02, 0.01, -0.02] }],
  ['r-estudio', 'Estudio', { sat: 0.9, con: 0.16, roll: 0.5, skin: 1, oranges: [0, 0.95, 0.03], sh: [-0.01, 0, 0.02], hi: [0.015, 0.01, 0] }],
]);
cat('Comida', [
  ['f-apetitoso', 'Apetitoso', { temp: 0.12, vib: 0.4, sat: 1.1, skin: 0.7, con: 0.14, exp: 0.05, reds: [0, 1.12, 0.02], yellows: [-4, 1.1, 0.03], greens: [0, 1.1, 0] }],
  ['f-horno', 'Recién hecho', { temp: 0.25, vib: 0.3, con: 0.12, exp: 0.04, oranges: [0, 1.12, 0.03], hi: [0.03, 0.015, -0.02] }],
  ['f-fresco', 'Fresco', { tint: -0.08, vib: 0.4, con: 0.1, exp: 0.07, greens: [-5, 1.2, 0.03], reds: [0, 1.1, 0] }],
  ['f-cafe', 'Café', { temp: 0.25, sat: 0.85, con: 0.22, roll: 0.5, sh: [0.03, 0.01, -0.02], fade: [0.03, 0.025, 0.015] }],
  ['f-brunch', 'Brunch', { exp: 0.1, temp: 0.08, sat: 1, vib: 0.2, con: 0.04, roll: 0.7, fade: 0.03, white: 0.98 }],
]);
cat('Paisaje', [
  ['p-vivo', 'Vivo', { vib: 0.5, sat: 1.12, skin: 0.8, con: 0.16, roll: 0.5, greens: [0, 1.12, 0], blues: [0, 1.12, -0.04] }],
  ['p-cielo', 'Cielo profundo', { vib: 0.3, con: 0.14, roll: 0.6, blues: [-5, 1.3, -0.12], aquas: [5, 1.15, -0.05] }],
  ['p-verde', 'Verde intenso', { vib: 0.3, con: 0.12, greens: [-12, 1.3, 0.02], yellows: [-8, 1.15, 0] }],
  ['p-atardecer', 'Atardecer', { temp: 0.3, sat: 1.08, skin: 0.8, con: 0.16, roll: 0.6, oranges: [-6, 1.2, 0], purples: [-10, 1.15, 0], sh: [0.01, -0.01, 0.04] }],
  ['p-montana', 'Montaña', { temp: -0.15, vib: 0.35, con: 0.18, roll: 0.6, greens: [10, 0.9, -0.03], blues: [0, 1.15, -0.06], hi: [0, 0.01, 0.03] }],
  ['p-mar', 'Mar', { temp: -0.15, vib: 0.4, con: 0.1, aquas: [0, 1.3, 0.02], blues: [-8, 1.15, 0], sh: [-0.02, 0.02, 0.03] }],
  ['p-otono', 'Otoño', { temp: 0.2, sat: 1.1, con: 0.14, greens: [-30, 0.9, 0], yellows: [-10, 1.15, 0], oranges: [-5, 1.15, 0], sh: [0.02, 0, -0.02] }],
]);
cat('Noche', [
  ['ciudad', 'Noche de ciudad', null],
  ['n-neon', 'Neón', { sat: 1.02, skin: 1, con: 0.2, roll: 0.6, purples: [0, 1.3, 0.05], reds: [-8, 1.1, 0.02], aquas: [0, 1.25, 0.03], sh: [0.01, -0.01, 0.06] }],
  ['n-farolas', 'Farolas', { temp: 0.25, sat: 1.05, con: 0.2, roll: 0.7, oranges: [0, 1.15, 0.03], sh: [-0.01, 0.01, 0.05] }],
  ['n-hora-azul', 'Hora azul', { temp: -0.35, sat: 1.05, con: 0.16, roll: 0.6, exp: 0.05, oranges: [0, 1.15, 0.03], blues: [0, 1.15, 0] }],
  ['n-medianoche', 'Medianoche', { temp: -0.25, sat: 0.75, con: 0.18, roll: 0.6, exp: -0.08, sh: [-0.01, 0, 0.05], fade: [0.01, 0.015, 0.03] }],
  ['navidad', 'Navidad cálida', null],
]);
cat('Redes', [
  ['s-mate', 'Mate', { sat: 0.85, con: 0.04, fade: [0.09, 0.09, 0.1], white: 0.95 }],
  ['s-crema', 'Crema', { temp: 0.22, sat: 0.82, fade: [0.06, 0.05, 0.04], skin: 0.8, hi: [0.03, 0.02, -0.02] }],
  ['s-pastel', 'Pastel', { exp: 0.12, sat: 0.7, con: -0.08, fade: [0.08, 0.07, 0.09], white: 0.97, tint: 0.08 }],
  ['s-algodon', 'Algodón', { exp: 0.1, sat: 0.72, fade: [0.1, 0.08, 0.1], tint: 0.15, white: 0.97, skin: 0.6 }],
  ['s-vintage', 'Vintage', { temp: 0.2, sat: 0.72, con: 0.08, greens: [-15, 0.8, 0], fade: [0.08, 0.07, 0.05], white: 0.94, sh: [0, 0.02, 0.03], hi: [0.04, 0.02, -0.03] }],
  ['s-polvo', 'Polvo', { temp: 0.08, sat: 0.6, con: 0.05, fade: [0.06, 0.055, 0.055], oranges: [0, 0.9, 0], blues: [0, 0.7, 0], skin: 0.7 }],
  ['s-oliva', 'Oliva', { temp: 0.12, tint: -0.18, sat: 0.8, con: 0.16, greens: [-20, 0.8, -0.04], blues: [-15, 0.65, 0], sh: [0, 0.025, 0.01], fade: 0.03, skin: 0.7 }],
  ['s-brillo', 'Brillo limpio', { exp: 0.1, vib: 0.3, con: 0.08, temp: 0.04, roll: 0.6, skin: 0.8 }],
  ['s-moody', 'Sombrío', { temp: -0.08, sat: 0.7, con: 0.22, exp: -0.1, roll: 0.5, greens: [-10, 0.7, -0.05], blues: [-5, 0.8, -0.05], sh: [-0.01, 0.015, 0.03], fade: 0.025 }],
]);
cat('B/N', [
  ['b-clasico', 'Clásico', { mono: [0.3, 0.59, 0.11], con: 0.22, roll: 0.5 }],
  ['b-noir', 'Noir', { mono: [0.25, 0.65, 0.1], con: 0.5, exp: -0.08, roll: 0.3 }],
  ['b-suave', 'B/N suave', { mono: [0.35, 0.55, 0.1], con: -0.05, roll: 0.8, fade: 0.06, white: 0.96 }],
  ['b-rojo', 'Filtro rojo', { mono: [0.7, 0.3, 0], con: 0.28, roll: 0.5 }],
  ['b-selenio', 'Selenio', { mono: [0.3, 0.59, 0.11], con: 0.2, tone: [0.95, 0.97, 1.04], sh: [-0.005, 0, 0.02] }],
  ['b-sepia', 'Sepia', { mono: [0.3, 0.59, 0.11], con: 0.12, tone: [1.08, 0.96, 0.8], fade: [0.04, 0.03, 0.02], white: 0.97 }],
]);
// second batch (Rafa, 24 Dec 2026: «añade hasta 100»): variants and styles the first 60 lacked
cat('Cine', [
  ['c-noche-cine', 'Noche americana', { temp: -0.45, sat: 0.7, con: 0.22, exp: -0.15, roll: 0.5, sh: [-0.02, 0.01, 0.06], fade: [0.01, 0.015, 0.03] }],
  ['c-verano-cine', 'Verano indie', { temp: 0.3, tint: -0.05, sat: 0.9, con: 0.08, roll: 0.7, skin: SKIN, greens: [-20, 0.85, 0.02], fade: [0.04, 0.035, 0.02], hi: [0.04, 0.025, -0.02] }],
  ['c-matrix', 'Pantalla verde', { tint: -0.35, sat: 0.7, con: 0.25, roll: 0.5, skin: 0.6, sh: [-0.01, 0.04, 0.01], hi: [0, 0.03, 0.01] }],
  ['c-mexico', 'Sepia de cine', { temp: 0.5, sat: 0.85, con: 0.2, roll: 0.6, blues: [-30, 0.6, 0], hi: [0.04, 0.025, -0.04] }],
  ['c-romance', 'Romance', { temp: 0.15, tint: 0.08, sat: 0.9, con: -0.04, roll: 0.8, skin: 1, fade: [0.04, 0.03, 0.035], hi: [0.04, 0.02, 0.01], white: 0.97 }],
]);
cat('Analógico', [
  ['a-retrato160', 'Retrato 160', { temp: 0.06, sat: 0.82, con: -0.08, roll: 0.9, skin: 1, oranges: [-3, 0.92, 0.03], greens: [-5, 0.78, 0], fade: [0.03, 0.03, 0.03] }],
  ['a-retrato800', 'Retrato 800', { temp: 0.18, sat: 0.95, con: 0.04, roll: 0.8, skin: 1, oranges: [-4, 1, 0.03], sh: [0, 0.01, 0.02], fade: [0.04, 0.035, 0.035] }],
  ['a-color200', 'Color 200', { temp: 0.15, sat: 1.1, con: 0.16, roll: 0.6, skin: 0.8, yellows: [-5, 1.1, 0], hi: [0.03, 0.02, -0.02], fade: 0.02 }],
  ['a-cine500', 'Cine 500T', { temp: -0.2, sat: 0.9, con: 0.12, roll: 0.8, skin: 0.9, aquas: [5, 1.1, 0], sh: [-0.01, 0.025, 0.04], fade: [0.025, 0.03, 0.035] }],
  ['a-cine250', 'Cine 250D', { temp: 0.05, sat: 0.85, con: 0.06, roll: 0.9, skin: 1, greens: [5, 0.85, 0], fade: [0.03, 0.03, 0.03], hi: [0.02, 0.015, 0] }],
  ['a-caducado', 'Carrete caducado', { temp: 0.1, tint: 0.15, sat: 0.75, con: 0.04, fade: [0.08, 0.05, 0.07], white: 0.93, sh: [0.01, -0.01, 0.03], hi: [0.04, 0.03, -0.04] }],
]);
cat('Retrato', [
  ['r-calido', 'Cálido suave', { temp: 0.2, sat: 0.95, roll: 0.6, skin: 1, oranges: [0, 1, 0.03], fade: 0.02 }],
  ['r-frio', 'Frío elegante', { temp: -0.15, sat: 0.85, con: 0.1, roll: 0.6, skin: 1, oranges: [0, 0.95, 0.03], sh: [-0.01, 0, 0.02] }],
  ['r-glow', 'Brillo de piel', { exp: 0.08, sat: 0.95, con: -0.04, roll: 0.9, skin: 1, oranges: [-2, 0.95, 0.06], hi: [0.03, 0.02, 0.01], white: 0.98 }],
  ['r-novia', 'Boda', { exp: 0.1, temp: 0.05, tint: 0.05, sat: 0.85, con: -0.06, roll: 0.9, skin: 1, fade: [0.035, 0.03, 0.035], white: 0.97 }],
]);
cat('Comida', [
  ['f-postre', 'Postre', { exp: 0.08, tint: 0.1, temp: 0.08, sat: 1.05, con: 0.06, roll: 0.7, reds: [5, 1.1, 0.03], fade: 0.03 }],
  ['f-parrilla', 'Parrilla', { temp: 0.3, sat: 1.12, con: 0.22, roll: 0.5, oranges: [-4, 1.15, 0], reds: [0, 1.1, -0.02], sh: [0.02, 0.005, -0.02] }],
  ['f-ensalada', 'Verde fresco', { exp: 0.06, vib: 0.4, con: 0.08, greens: [-10, 1.25, 0.04], yellows: [-5, 1.1, 0.02] }],
  ['f-oscuro', 'Mesa oscura', { sat: 0.95, con: 0.3, exp: -0.1, roll: 0.5, temp: 0.12, oranges: [0, 1.1, 0.03], fade: 0.015 }],
]);
cat('Paisaje', [
  ['p-niebla', 'Niebla', { sat: 0.7, con: -0.12, temp: -0.08, fade: [0.08, 0.085, 0.09], white: 0.95 }],
  ['p-nieve', 'Nieve', { exp: 0.1, temp: -0.2, sat: 0.85, con: 0.1, roll: 0.8, blues: [0, 1.1, 0], hi: [0, 0.01, 0.03] }],
  ['p-tropical', 'Tropical', { vib: 0.5, sat: 1.08, temp: 0.08, con: 0.1, aquas: [-10, 1.3, 0.03], greens: [-8, 1.15, 0] }],
  ['p-desierto', 'Desierto', { temp: 0.35, sat: 0.9, con: 0.16, roll: 0.6, yellows: [-8, 1.1, 0], blues: [0, 1.1, -0.05], fade: 0.02 }],
  ['p-dorada', 'Hora dorada', { temp: 0.35, sat: 1.05, con: 0.1, roll: 0.7, skin: 0.8, oranges: [-4, 1.1, 0.03], hi: [0.05, 0.025, -0.03] }],
  ['p-tormenta', 'Tormenta', { temp: -0.15, sat: 0.65, con: 0.3, exp: -0.08, roll: 0.5, blues: [0, 0.9, -0.08], sh: [-0.01, 0.01, 0.03] }],
]);
cat('Noche', [
  ['n-ciberpunk', 'Ciberpunk', { tint: 0.25, temp: -0.2, sat: 1.1, con: 0.24, skin: 0.8, purples: [0, 1.3, 0.05], aquas: [0, 1.3, 0.03], sh: [0.02, -0.01, 0.07] }],
  ['n-fiesta', 'Fiesta', { sat: 1.15, con: 0.2, exp: 0.04, skin: 0.9, reds: [0, 1.1, 0.03], purples: [0, 1.25, 0.05], sh: [0.02, 0, 0.04] }],
  ['n-luna', 'Luz de luna', { temp: -0.3, sat: 0.55, con: 0.15, exp: -0.05, roll: 0.6, sh: [-0.01, 0.01, 0.05], hi: [0, 0.01, 0.03] }],
  ['n-velas', 'Velas', { temp: 0.45, sat: 1.05, con: 0.18, roll: 0.7, skin: 0.8, oranges: [-5, 1.1, 0.04], sh: [0.01, 0, -0.01] }],
]);
cat('Redes', [
  ['s-beige', 'Beige', { temp: 0.18, sat: 0.65, con: 0.04, skin: 0.8, fade: [0.07, 0.06, 0.05], greens: [-20, 0.6, 0], blues: [-10, 0.6, 0] }],
  ['s-rosa', 'Rosa', { tint: 0.15, temp: 0.05, exp: 0.06, sat: 0.85, skin: 0.7, fade: [0.07, 0.05, 0.06], hi: [0.03, 0, 0.02] }],
  ['s-azulado', 'Azulado', { temp: -0.2, exp: 0.05, sat: 0.8, con: 0.04, skin: 0.8, fade: [0.05, 0.06, 0.08] }],
  ['s-y2k', 'Años 2000', { exp: 0.08, sat: 1.15, con: 0.1, tint: 0.08, skin: 0.7, roll: 0.3, hi: [0.03, 0.02, 0.04], sh: [0.01, 0, 0.03] }],
  ['s-flash', 'Flash', { exp: 0.12, sat: 1.05, con: 0.3, roll: 0.2, skin: 0.8, sh: [-0.01, -0.01, 0.01] }],
  ['s-verde', 'Verde musgo', { temp: 0.05, tint: -0.15, sat: 0.75, con: 0.1, skin: 0.8, greens: [-25, 0.85, -0.03], fade: [0.05, 0.06, 0.05] }],
]);
cat('B/N', [
  ['b-alto', 'Alto contraste', { mono: [0.3, 0.59, 0.11], con: 0.6, roll: 0.2 }],
  ['b-mate', 'B/N mate', { mono: [0.33, 0.55, 0.12], con: 0.1, fade: 0.1, white: 0.94 }],
  ['b-azul', 'Filtro azul', { mono: [0.1, 0.35, 0.55], con: 0.22, roll: 0.5 }],
  ['b-cianotipo', 'Cianotipo', { mono: [0.3, 0.59, 0.11], con: 0.15, tone: [0.75, 0.92, 1.12], fade: [0.02, 0.04, 0.08] }],
  ['b-plata', 'Plata', { mono: [0.3, 0.6, 0.1], exp: 0.06, con: 0.25, roll: 0.7, tone: [0.98, 1, 1.02], white: 0.98 }],
]);
FILTER_GROUPS.unshift(['Destacado', ['c-naranja-azul', 'a-retrato400', 'r-melocoton', 'f-apetitoso', 'p-vivo', 's-mate', 'a-verde400', 'b-clasico']]);
/** Every look the gallery offers, in order («Todos»). */
export const GALLERY_LUTS = GALLERY.map(([id]) => id);


/** Parses an Adobe/Resolve .cube file (the common free LUT format). */
export async function importCube(file: File): Promise<string> {
  const text = await file.text();
  let size = 0;
  const vals: number[] = [];
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [k, ...rest] = line.split(/\s+/);
    if (k === 'LUT_3D_SIZE') size = Number(rest[0]);
    else if (k === 'DOMAIN_MIN') min = rest.map(Number);
    else if (k === 'DOMAIN_MAX') max = rest.map(Number);
    else if (/^[-\d.]/.test(k) && rest.length >= 2) vals.push(Number(k), Number(rest[0]), Number(rest[1]));
  }
  if (!size || vals.length < size ** 3 * 3) throw new Error('El archivo .cube no es un LUT 3D válido');
  const data = new Float32Array(size ** 3 * 4);
  for (let i = 0; i < size ** 3; i++) {
    for (let ch = 0; ch < 3; ch++) data[i * 4 + ch] = (vals[i * 3 + ch] - min[ch]) / (max[ch] - min[ch] || 1);
    data[i * 4 + 3] = 1;
  }
  const id = `cube:${file.name}:${size}:${vals.length}`;
  luts.set(id, { name: file.name.replace(/\.cube$/i, ''), size, data });
  importedLuts.set(id, file.name.replace(/\.cube$/i, ''));
  lutListeners.forEach((f) => f());
  return id;
}
export const importedLuts = new Map<string, string>();

// imported LUTs travel with the project
registerProjectExtra(
  'luts',
  () => [...importedLuts.keys()].map((id) => ({ id, ...luts.get(id)! })),
  (v) => {
    for (const l of (v as (LutData & { id: string })[]) ?? []) {
      if (luts.has(l.id)) continue;
      luts.set(l.id, { name: l.name, size: l.size, data: l.data });
      importedLuts.set(l.id, l.name);
    }
    lutListeners.forEach((f) => f());
  },
);

/* ---------- the pass ---------- */

export const MASK_TYPES: Record<MaskShape, number> = { linear: 1, mirror: 2, circle: 3, rect: 4, star: 5, heart: 6 };

export function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** rgb (0…1) → hsv (0…1), like the shader's rgb2hsv. */
function rgbHsv([r, g, b]: [number, number, number]): [number, number, number] {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d > 1e-9) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return [h, mx ? d / mx : 0, mx];
}

/** The HSL colour bands, in the shader's order. */
export const HSL_BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
const hslActive = (a: MediaClip['adjust']) => !!a.hsl && Object.values(a.hsl).some((v) => v);

/** Does this clip need the GPU pass at all? (otherwise it's drawn directly, faster) */
export function needsColorPass(c: MediaClip) {
  const a = c.adjust;
  const adj =
    a.temp || a.tint || a.saturation || a.brightness || a.contrast || a.highlights || a.shadows || a.whites || a.blacks || a.vibrance || a.fade || a.vignette || a.sharpen ||
    a.exposure || (a.match && a.match.amount > 0) || a.clarity || a.dehaze || a.grain || hslActive(a) || toneActive(a) || !!a.replace;
  return !!(adj || (c.lut && c.lut.intensity > 0 && luts.has(c.lut.id)) || c.chroma?.on || c.mask || (c.effect && c.effect.intensity > 0 && effectDef(c.effect.id)));
}

const VIA_2D = typeof navigator !== 'undefined' && /Android/.test(navigator.userAgent);

class ColorPass {
  canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private tex: WebGLTexture | null = null;
  /** the still picture now in `tex` (skips re-uploading the same photo) */
  private uploaded: CanvasImageSource | null = null;
  private lutTex: WebGLTexture | null = null;
  private lutLoaded = '';
  private toneTex: WebGLTexture | null = null;
  private toneLoaded = '';
  private u: Record<string, WebGLUniformLocation | null> = {};
  failed = false;

  /** The program being compiled (without waiting for it), see `warm`. */
  private begun: { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext; prog: WebGLProgram; shaders: WebGLShader[] } | null = null;
  private begin() {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return null;
    const prog = gl.createProgram()!;
    const shaders = ([[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const).map(([type, src]) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(prog, s);
      return s;
    });
    gl.linkProgram(prog);
    return { canvas, gl, prog, shaders };
  }

  private warmed = false;
  /**
   * Phones: the colour pass made ready while nobody is touching, right after a photo opens. The program compiles on the
   * side; the driver only finishes its work on the first real draw (~0.7 s on a Galaxy S22: the first slider moved in
   * «Ajustar» stood still), so `draw` has to be one.
   */
  private warm(draw: () => void) {
    if (this.warmed || this.gl || this.failed || !VIA_2D) return;
    this.warmed = true;
    let last = performance.now();
    const note = () => (last = performance.now());
    const KINDS = ['pointerdown', 'pointermove', 'touchmove'] as const;
    for (const k of KINDS) window.addEventListener(k, note, { capture: true, passive: true });
    const step = () => {
      const b = this.begun, ext = b?.gl.getExtension('KHR_parallel_shader_compile');
      if (this.gl || this.failed) {
        for (const k of KINDS) window.removeEventListener(k, note, true);
        return;
      }
      if (performance.now() - last > 600) {
        if (!b) this.begun = this.begin();
        else if (!ext || b.gl.isContextLost() || b.gl.getProgramParameter(b.prog, ext.COMPLETION_STATUS_KHR)) draw();
      }
      setTimeout(step, 100);
    };
    setTimeout(step, 300);
  }

  private init() {
    if (this.gl || this.failed) return !!this.gl;
    const b = this.begun && !this.begun.gl.isContextLost() ? this.begun : this.begin();
    this.begun = null;
    if (!b) {
      this.failed = true;
      return false;
    }
    const { canvas, gl, prog } = b;
    // a context the GPU already dropped (too many effects / undo steps in a row) reports «not linked» too: that is not
    // a broken shader, so try again on the next frame instead of switching the pass off for good (the preview stayed
    // black until Leo was restarted, 25 Dec)
    if (gl.isContextLost()) return false;
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(b.shaders.map((s) => gl.getShaderInfoLog(s)).join(' ') || gl.getProgramInfoLog(prog) || 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['tex', 'lut', 'px', 'size', 'temp', 'tint', 'sat', 'bri', 'con', 'hil', 'sha', 'whi', 'bla', 'vib', 'fade', 'vig', 'shp', 'expo', 'mAmt', 'cmS', 'cmD', 'clar', 'dhz', 'grn', 'hslOn', 'hsl', 'lutAmt', 'lutSize', 'keyOn', 'keyCol', 'keySim', 'keySoft', 'maskType', 'mC', 'mS', 'mRot', 'mFeather', 'mRound', 'mInv', 'fx', 'fxA', 'fxT', 'fxP', 'tone', 'toneOn', 'repOn', 'repFrom', 'repTo', 'repRange', 'repSoft'])
      this.u[n] = gl.getUniformLocation(prog, n);
    this.tex = gl.createTexture();
    this.uploaded = null;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.lutTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 1, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 0, 1]));
    this.toneTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.toneTex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.uniform1i(this.u.tex, 0);
    gl.uniform1i(this.u.lut, 1);
    gl.uniform1i(this.u.tone, 2);
    this.canvas = canvas;
    this.gl = gl;
    this.prog = prog;
    // Android drops WebGL contexts under memory pressure: start again on the next run instead of drawing into a dead
    // one (the filter / effect tiles stayed blank until Leo restarted)
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (this.gl === gl) this.drop();
    });
    return true;
  }

  /** Forgets the GPU objects of a lost context; the next `run` makes a new one. */
  private drop() {
    this.gl = null;
    this.prog = this.tex = this.lutTex = this.toneTex = null;
    this.canvas = null;
    this.uploaded = null;
    this.lutLoaded = this.toneLoaded = '';
    this.u = {};
  }

  /** Processes one frame of the clip; returns a canvas to draw (or null if WebGL isn't available). */
  private small = new WeakMap<object, ImageBitmap | 'pending'>();
  /**
   * Starts (once) a screen-size copy of a still photo shown at outW × outH, made off the main thread by
   * createImageBitmap, so `run` can upload that instead of the full picture. Cheap to call on every redraw.
   */
  /** `copy` is the screen-size copy to use for `image` (made elsewhere, off the main thread). */
  seed(image: object, copy: ImageBitmap) {
    this.small.set(image, copy);
  }

  prepare(image: CanvasImageSource, srcW: number, srcH: number, outW: number, outH: number, clip?: MediaClip) {
    if (!isStill(image) || typeof createImageBitmap === 'undefined') return;
    const have = this.small.get(image as object);
    // 1.5× headroom for zooming the viewer a little; never more than the source
    const k = Math.min(1, (1.5 * Math.max(outW / srcW, outH / srcH)));
    if (k > 0.7) return; // not worth a copy
    const rw = Math.round(srcW * k);
    const rh = Math.round(srcH * k);
    if (have === 'pending' || (have && have.width >= Math.min(srcW, outW) && have.height >= Math.min(srcH, outH))) return;
    this.small.set(image as object, 'pending');
    createImageBitmap(image as ImageBitmapSource, { resizeWidth: rw, resizeHeight: rh, resizeQuality: 'high' }).then(
      (b) => {
        const old = this.small.get(image as object);
        if (old && old !== 'pending') old.close();
        this.small.set(image as object, b);
        if (clip) this.warm(() => void this.run(clip, image, srcW, srcH, outW, outH));
      },
      () => this.small.delete(image as object),
    );
  }

  /** Every uniform of the colour pass for this clip (also recorded for Android's native export by `nativeSpec`). */
  private setUniforms(gl: WebGL2RenderingContext, u: Record<string, WebGLUniformLocation | null>, c: MediaClip, srcW: number, srcH: number, w: number, h: number, t: number) {
    const a = c.adjust;
    const k = (v: number) => v / 100;
    gl.uniform2f(u.px, 1 / srcW, 1 / srcH);
    gl.uniform2f(u.size, w, h);
    gl.uniform1f(u.temp, k(a.temp));
    gl.uniform1f(u.tint, k(a.tint));
    gl.uniform1f(u.sat, k(a.saturation));
    gl.uniform1f(u.bri, k(a.brightness));
    gl.uniform1f(u.con, k(a.contrast));
    gl.uniform1f(u.hil, k(a.highlights));
    gl.uniform1f(u.sha, k(a.shadows));
    gl.uniform1f(u.whi, k(a.whites));
    gl.uniform1f(u.bla, k(a.blacks));
    gl.uniform1f(u.vib, k(a.vibrance));
    gl.uniform1f(u.fade, k(a.fade));
    gl.uniform1f(u.vig, k(a.vignette));
    gl.uniform1f(u.shp, k(a.sharpen));
    gl.uniform1f(u.expo, k(a.exposure ?? 0));
    const cm = a.match;
    gl.uniform1f(u.mAmt, cm ? k(cm.amount) : 0);
    if (cm) {
      gl.uniform3fv(u.cmS, cm.s);
      gl.uniform3fv(u.cmD, cm.d);
    }
    gl.uniform1f(u.clar, k(a.clarity ?? 0));
    gl.uniform1f(u.dhz, k(a.dehaze ?? 0));
    gl.uniform1f(u.grn, k(a.grain ?? 0));
    const on = hslActive(a);
    gl.uniform1i(u.hslOn, on ? 1 : 0);
    if (on) gl.uniform3fv(u.hsl, HSL_BANDS.flatMap((b) => [k(a.hsl![`${b}H`] ?? 0), k(a.hsl![`${b}S`] ?? 0), k(a.hsl![`${b}L`] ?? 0)]));

    const toneOn = toneActive(a);
    gl.uniform1i(u.toneOn, toneOn ? 1 : 0);
    if (toneOn) {
      const key = toneKey(a);
      if (key !== this.toneLoaded) {
        gl.activeTexture(gl.TEXTURE2);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, toneTable(a));
        this.toneLoaded = key;
      }
    }
    const rp = a.replace;
    gl.uniform1i(u.repOn, rp ? 1 : 0);
    if (rp) {
      gl.uniform3f(u.repFrom, ...rgbHsv(hexRgb(rp.from)));
      gl.uniform3f(u.repTo, ...rgbHsv(hexRgb(rp.to)));
      gl.uniform1f(u.repRange, 0.01 + (rp.range / 100) * 0.2);
      gl.uniform1f(u.repSoft, (rp.soft / 100) * 0.12);
    }

    const lut = c.lut && c.lut.intensity > 0 ? luts.get(c.lut.id) : undefined;
    gl.uniform1f(u.lutAmt, lut ? k(c.lut!.intensity) : 0);
    if (lut) {
      gl.activeTexture(gl.TEXTURE1);
      if (this.lutLoaded !== c.lut!.id) {
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.FLOAT, lut.data);
        this.lutLoaded = c.lut!.id;
      }
      gl.uniform1f(u.lutSize, lut.size);
    }

    const ch = c.chroma;
    gl.uniform1i(u.keyOn, ch?.on ? 1 : 0);
    if (ch?.on) {
      gl.uniform3f(u.keyCol, ...hexRgb(ch.color));
      gl.uniform1f(u.keySim, 0.02 + k(ch.intensity) * 0.3);
      gl.uniform1f(u.keySoft, k(ch.shadow) * 0.2);
    }
    const m = c.mask;
    gl.uniform1i(u.maskType, m ? MASK_TYPES[m.shape] : 0);
    if (m) {
      gl.uniform2f(u.mC, m.x, m.y);
      gl.uniform2f(u.mS, m.w, m.h);
      gl.uniform1f(u.mRot, m.rotation);
      gl.uniform1f(u.mFeather, k(m.feather));
      gl.uniform1f(u.mRound, k(m.round));
      gl.uniform1i(u.mInv, m.invert ? 1 : 0);
    }
    const fx = c.effect && c.effect.intensity > 0 ? effectDef(c.effect.id) : undefined;
    gl.uniform1i(u.fx, fx ? fx.code : 0);
    gl.uniform1f(u.fxA, fx ? k(c.effect!.intensity) : 0);
    gl.uniform1f(u.fxT, fx ? t * (c.effect!.speed || 1) : 0);
    const P = fx?.p ?? [0, 0, 0, 0];
    gl.uniform4f(u.fxP, P[0], P[1], P[2], P[3]);
  }

  /**
   * The colour pass as Android's native export runs it (NativeShader.java): the same shader (pictures there are
   * upside down: `tex` is read through leoTex), its uniforms as [kind, name, …values], and the LUT / tone tables.
   * `fxT` is set per frame natively; `size` is the processed size there.
   */
  nativeSpec(c: MediaClip, srcW: number, srcH: number) {
    const calls: (string | number)[][] = [];
    let unit = 0;
    let lut: { size: number; data: number[] } | undefined;
    let tone: number[] | undefined;
    const rec = (kind: string) => (name: string, ...v: unknown[]) => calls.push([kind, name, ...(v.flatMap((x) => (typeof x === 'number' ? [x] : Array.from(x as ArrayLike<number>))))]);
    const fake = {
      uniform1f: rec('1f'), uniform2f: rec('2f'), uniform3f: rec('3f'), uniform4f: rec('4f'), uniform1i: rec('1i'), uniform3fv: rec('3fv'),
      TEXTURE1: 1, TEXTURE2: 2, TEXTURE_2D: 0, TEXTURE_3D: 0, RGBA: 0, RGBA16F: 0, FLOAT: 0, UNSIGNED_BYTE: 0,
      activeTexture: (n: number) => (unit = n),
      texImage2D: (...x: unknown[]) => unit === 2 && (tone = [...(x[8] as Uint8Array)]),
      texImage3D: (...x: unknown[]) => (lut = { size: x[3] as number, data: [...(x[9] as Float32Array)].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)) }),
    } as unknown as WebGL2RenderingContext;
    const names = new Proxy({}, { get: (_, n) => n }) as Record<string, WebGLUniformLocation | null>;
    const [l0, t0] = [this.lutLoaded, this.toneLoaded];
    this.lutLoaded = this.toneLoaded = '';
    try {
      this.setUniforms(fake, names, c, srcW, srcH, 1, 1, 0);
    } finally {
      [this.lutLoaded, this.toneLoaded] = [l0, t0];
    }
    const fs = FS.replace('uniform sampler2D tex;', 'uniform sampler2D tex;\nvec4 leoTex(sampler2D s, vec2 p) { return texture(s, vec2(p.x, 1.0 - p.y)); }').replaceAll('texture(tex,', 'leoTex(tex,');
    return { vs: VS, fs, calls: calls.filter((x) => x[1] !== 'fxT' && x[1] !== 'size'), lut, tone, fxSpeed: c.effect?.speed || 1 };
  }

  /** Android: the video frame drawn on a 2D canvas first (see run) */
  private flat: HTMLCanvasElement | null = null;

  /**
   * Phones: the colour pass made ready before a new photo project opens (called while the gallery is up), so its first
   * real draw doesn't freeze the page ~0.6 s (Galaxy S22, 25 Dec 2026): one 1×1 draw finishes the driver's work.
   */
  preheat() {
    if (this.gl || this.failed || !VIA_2D) return;
    const px = document.createElement('canvas');
    px.width = px.height = 1;
    const adjust = { temp: 0, tint: 0, saturation: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, vibrance: 0, fade: 0, vignette: 0, sharpen: 0, blur: 0 };
    const b = (this.begun ??= this.begin());
    const ext = b?.gl.getExtension('KHR_parallel_shader_compile');
    const go = () => {
      if (this.gl || this.failed || !this.begun) return;
      if (ext && !b!.gl.getProgramParameter(b!.prog, ext.COMPLETION_STATUS_KHR)) return void setTimeout(go, 50);
      this.run({ adjust } as unknown as MediaClip, px, 1, 1, 1, 1);
    };
    setTimeout(go, 50);
  }

  run(c: MediaClip, image: CanvasImageSource, srcW: number, srcH: number, outW: number, outH: number, t = 0): HTMLCanvasElement | null {
    if (this.gl?.isContextLost()) this.drop();
    try {
      if (!this.init()) return null;
    } catch (e) {
      console.warn('Leo: WebGL color pass disabled', e);
      this.failed = true;
      return null;
    }
    const gl = this.gl!;
    const u = this.u;
    // process at the size it will be shown (never more than the source)
    const w = Math.max(1, Math.round(Math.min(srcW, outW, 4096)));
    const h = Math.max(1, Math.round(Math.min(srcH, outH, 4096)));
    if (this.canvas!.width !== w || this.canvas!.height !== h) {
      this.canvas!.width = w;
      this.canvas!.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    // a photo never changes: upload it once (a 12 MP picture took tens of ms per redraw on phones, so dragging a
    // mask or a layer stuttered). Videos and canvases change every frame: always uploaded.
    const still = isStill(image);
    // on screen a big photo is shown far smaller than it is: use the screen-size copy made in the background
    // (`prepare`) when it's big enough — the first filter tap uploaded a 28 MP photo in ~0.4 s on a Galaxy S22
    if (still) {
      const sm = this.small.get(image as object);
      if (sm && sm !== 'pending' && sm.width >= w && sm.height >= h) image = sm;
    }
    if (!still || image !== this.uploaded) {
      // Android: an HDR video (the S22's camera) uploaded straight to WebGL isn't toned down to SDR as a 2D canvas
      // does it: any clip with an effect looked brighter while paused than played / exported (18 Dec)
      if (VIA_2D && (image instanceof HTMLVideoElement || (typeof VideoFrame !== 'undefined' && image instanceof VideoFrame))) {
        const f = (this.flat ??= document.createElement('canvas'));
        if (f.width !== w || f.height !== h) (f.width = w), (f.height = h);
        f.getContext('2d')!.drawImage(image, 0, 0, w, h);
        image = f;
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image as TexImageSource);
      this.uploaded = still ? image : null;
    }

    this.setUniforms(gl, u, c, srcW, srcH, w, h, t);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // lost while drawing: its canvas is blank (black on screen); start again next frame and draw without it now
    if (gl.isContextLost()) {
      this.drop();
      return null;
    }
    return this.canvas;
  }
}

function isStill(image: CanvasImageSource) {
  return (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) || (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap);
}

export const colorPass = new ColorPass();
export const lutName = (id: string) => luts.get(id)?.name ?? id;
export const hasLut = (id: string) => luts.has(id);
