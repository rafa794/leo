/**
 * GLSL of the effect families added in 0.1.11 (codes ≥ 30, lib/effects.ts). Spliced into the colour pass of
 * lib/gl.ts: `warp2` moves where the picture is read from, `fetch2` reads it (blurs, splits…), `color2` changes the
 * colour / draws particles. Each family takes 4 numbers (`fxP`) so one branch serves several looks. Kept cheap: a
 * handful of texture reads per pixel at most, no extra passes — they must run on phones without a real GPU.
 */
export const FX2_PROTOS = `
uniform vec4 fxP;
vec2 warp2(vec2 p);
vec4 fetch2(vec2 p);
vec3 color2(vec3 c, vec2 p);
`;

export const FX2 = `
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }
vec2 zoomIn(vec2 p, float z) { return (p - 0.5) * (1.0 - z) + 0.5; }
vec3 hue3(float h) { return clamp(abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }

vec2 warp2(vec2 p) {
  vec2 d = p - 0.5;
  vec2 da = d * vec2(1.0, aspect());
  float r = length(da);
  if (fx == 30) { // remolino (P.x strength, P.z > 0 = it turns back and forth)
    float s = fxP.x * fxA * (fxP.z > 0.0 ? sin(fxT * fxP.z) : 1.0);
    float a = s * pow(max(0.0, 1.0 - r / 0.6), 2.0);
    da = mat2(cos(a), -sin(a), sin(a), cos(a)) * da;
    return 0.5 + da / vec2(1.0, aspect());
  }
  if (fx == 31) { // vaivén / ondas: P.x amplitude, P.y frequency, P.z speed, P.w 1 = vertical waves
    if (fxP.w > 0.5) p.y += sin(p.x * fxP.y + fxT * fxP.z) * fxP.x * fxA;
    else p.x += sin(p.y * fxP.y + fxT * fxP.z) * fxP.x * fxA;
    return zoomIn(p, fxP.x * fxA * 2.0);
  }
  if (fx == 32) { // inclinar en 3D: P.x 0 = turn left/right, 1 = up/down; P.z speed (0 = still)
    float k = 0.7 * fxA * (fxP.z > 0.0 ? sin(fxT * fxP.z) : 1.0);
    if (fxP.x < 0.5) { float f = 1.0 - abs(k) * (k > 0.0 ? p.x : 1.0 - p.x); p.y = 0.5 + (p.y - 0.5) / max(f, 0.3); p.x = 0.5 + (p.x - 0.5) / (1.0 - abs(k) * 0.25); }
    else { float f = 1.0 - abs(k) * (k > 0.0 ? p.y : 1.0 - p.y); p.x = 0.5 + (p.x - 0.5) / max(f, 0.3); p.y = 0.5 + (p.y - 0.5) / (1.0 - abs(k) * 0.25); }
    return p;
  }
  if (fx == 33) return 0.5 + d * (1.0 + 0.6 * fxA * (1.0 - smoothstep(0.0, 0.75, r))); // pellizco
  if (fx == 34) { // ondas de agua (rings going out)
    vec2 n = r > 0.0001 ? da / r : vec2(0);
    p += n / vec2(1.0, aspect()) * sin(r * fxP.x - fxT * fxP.y) * 0.012 * fxA;
    return zoomIn(p, 0.02 * fxA);
  }
  if (fx == 35) { // calor / líquido
    p += vec2(sin(p.y * 38.0 + fxT * 3.1) + sin(p.y * 71.0 - fxT * 2.3) * 0.5, cos(p.x * 33.0 + fxT * 2.6)) * 0.0045 * fxA * fxP.x;
    return zoomIn(p, 0.02 * fxA);
  }
  if (fx == 36) { // gelatina / estirar: P.x amount, P.y speed (0 = still stretch)
    float s = fxP.y > 0.0 ? sin(fxT * fxP.y) * 0.09 * fxA : 0.14 * fxA * fxP.x;
    return (p - 0.5) * vec2(1.0 + s, 1.0 - s) + 0.5;
  }
  if (fx == 37) { // pequeño planeta: the picture wrapped around a circle
    float a = atan(da.y, da.x);
    float rr = r * 2.0 / min(1.0, aspect());
    vec2 q = vec2(fract(a / 6.2832 + 0.75), clamp(1.0 - rr / (0.8 + fxA * 0.6), 0.0, 1.0));
    return mix(p, q, step(0.01, fxA));
  }
  if (fx == 38) { p.x += (mod(floor(p.y * fxP.x), 2.0) - 0.5) * 0.12 * fxA; return p; } // zigzag
  if (fx == 39) { // cristal roto: tilted cells, each moved a little
    vec2 q = mat2(0.866, -0.5, 0.5, 0.866) * (p * vec2(1.0, aspect()) * 7.0);
    vec2 cell = floor(q + vnoise(q * 0.7) * 0.8);
    p += (vec2(hash(cell), hash(cell + 7.1)) - 0.5) * 0.04 * fxA;
    return p;
  }
  if (fx == 40 || fx == 53) { // dividir en una cuadrícula P.x × P.y (each tile shows the middle of the picture)
    vec2 n = fxP.xy;
    vec2 f = vec2(min(1.0, n.y / n.x * fxP.z), min(1.0, n.x / n.y / max(fxP.z, 0.01)));
    return 0.5 + (fract(p * n) - 0.5) * f;
  }
  if (fx == 41) { // espejos: 0 top on bottom, 1 right on left, 2 bottom on top, 3 diagonal
    if (fxP.x < 0.5) p.y = p.y < 0.5 ? p.y : 1.0 - p.y;
    else if (fxP.x < 1.5) p.x = p.x > 0.5 ? p.x : 1.0 - p.x;
    else if (fxP.x < 2.5) p.y = p.y > 0.5 ? p.y : 1.0 - p.y;
    else if (p.x > p.y) p = p.yx;
    return p;
  }
  if (fx == 42) { // caleidoscopio de P.x gajos
    float seg = 6.2832 / fxP.x;
    float a = mod(atan(da.y, da.x) + fxT * 0.2 * fxP.y, seg);
    a = abs(a - seg * 0.5);
    vec2 q = vec2(cos(a), sin(a)) * r * (1.2 - 0.4 * fxA);
    return 0.5 + q / vec2(1.0, aspect());
  }
  if (fx == 43) { // vibración: P.x jumps per second, P.y size
    float k = floor(fxT * fxP.x);
    vec2 o = (vec2(hash(vec2(k, 1.3)), hash(vec2(k, 2.7))) - 0.5) * fxP.y * fxA;
    return zoomIn(p, fxP.y * fxA * 1.1) + o;
  }
  if (fx == 44) { // zoom al ritmo: P.x beats per second, P.y depth, P.z sharpness
    float b = pow(0.5 + 0.5 * cos(fxT * 6.2832 * fxP.x), fxP.z);
    return zoomIn(p, fxP.y * fxA * b);
  }
  if (fx == 45) { // balanceo (turns a little), zoomed so no border shows
    float a = sin(fxT * fxP.x) * fxP.y * fxA;
    da = mat2(cos(a), -sin(a), sin(a), cos(a)) * (da * (1.0 - abs(fxP.y) * fxA * 1.6));
    return 0.5 + da / vec2(1.0, aspect());
  }
  if (fx == 46) { p.y += (abs(sin(fxT * fxP.x)) - 0.5) * 0.06 * fxA; return zoomIn(p, 0.07 * fxA); } // rebote
  if (fx == 47) { // tele estropeada: the picture rolls and jumps
    p.y = fract(p.y + fxT * 0.35 * fxA + step(0.92, hash(vec2(floor(fxT * 6.0), 4.0))) * 0.2 * fxA);
    p.x += (hash(vec2(floor(p.y * size.y / 3.0), floor(fxT * 24.0))) - 0.5) * 0.01 * fxA;
    return p;
  }
  if (fx == 48) { // glitch de bloques
    float k = floor(fxT * 10.0);
    vec2 b = floor(p * vec2(fxP.x, fxP.x * 0.6));
    float h = hash(b + k);
    if (h > 1.0 - 0.3 * fxA) p += (vec2(hash(b + k + 3.0), hash(b + k + 5.0)) - 0.5) * vec2(0.12, 0.03) * fxA;
    return p;
  }
  if (fx == 82) { // tele antigua: curved glass
    vec2 q = d * 2.0;
    q *= 1.0 + dot(q, q) * 0.12 * fxA;
    return q * 0.5 + 0.5;
  }
  return p;
}

vec4 fetch2(vec2 p) {
  if (fx == 60) { // desenfoque de movimiento (P.x angle in degrees)
    vec2 dir = vec2(cos(radians(fxP.x)) * aspect(), sin(radians(fxP.x))) * 0.05 * fxA;
    vec4 s = vec4(0);
    for (int i = 0; i < 12; i++) s += texture(tex, p + dir * (float(i) / 11.0 - 0.5));
    return s / 12.0;
  }
  if (fx == 61 || fx == 65 || fx == 70) { // miniatura (tilt-shift) / bordes desenfocados / bokeh
    float amt = fx == 61 ? smoothstep(0.08, 0.4, abs(p.y - 0.5)) : fx == 65 ? smoothstep(0.2, 0.75, length((p - 0.5) * 1.414)) : 1.0;
    float rad = (fx == 70 ? 0.045 : 0.04) * fxA * amt;
    if (rad < 0.0005) return texture(tex, p);
    vec4 s = vec4(0); float w = 0.0;
    for (int i = 0; i < 16; i++) {
      float an = float(i) * 2.39996;
      float dd = sqrt((float(i) + 0.5) / 16.0);
      vec4 t = texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * dd * rad);
      float k = fx == 70 ? 1.0 + 6.0 * pow(dot(t.rgb, W), 4.0) : 1.0; // bright spots become discs
      s += t * k; w += k;
    }
    return s / w;
  }
  if (fx == 62) { // prisma: colours split towards the edges
    vec2 dd = (p - 0.5) * 0.06 * fxA;
    vec4 m = texture(tex, p);
    return vec4(texture(tex, p + dd).r, m.g, texture(tex, p - dd).b, m.a);
  }
  if (fx == 63) { // separación RGB en una dirección (P.xy), P.z speed
    float o = 0.016 * fxA * (fxP.z > 0.0 ? 0.6 + 0.4 * sin(fxT * fxP.z) : 1.0);
    vec2 dd = normalize(fxP.xy) * o * vec2(aspect(), 1.0);
    vec4 m = texture(tex, p);
    return vec4(texture(tex, p + dd).r, m.g, texture(tex, p - dd).b, m.a);
  }
  if (fx == 64) { // ensueño: soft glow over the picture
    vec4 m = texture(tex, p);
    vec3 b = vec3(0);
    for (int i = 0; i < 12; i++) { float an = float(i) * 2.39996; float dd = sqrt((float(i) + 0.5) / 12.0) * 0.03; b += texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * dd).rgb; }
    b /= 12.0;
    return vec4(mix(m.rgb, max(m.rgb, b) * 1.08 + 0.03, 0.7 * fxA), m.a);
  }
  if (fx == 66) { // hexágonos
    float sz = mix(0.02, 0.08, fxA);
    vec2 q = p * vec2(1.0 / aspect(), 1.0) / sz;
    vec2 r2 = vec2(1.0, 1.732);
    vec2 a = mod(q, r2) - r2 * 0.5, b = mod(q - r2 * 0.5, r2) - r2 * 0.5;
    vec2 g = dot(a, a) < dot(b, b) ? q - a : q - b;
    return texture(tex, g * sz * vec2(aspect(), 1.0));
  }
  if (fx == 67) { // bloques JPEG
    float bs = mix(8.0, 28.0, fxA) / size.x;
    vec2 cell = vec2(bs, bs * size.x / size.y);
    vec2 b = floor(p / cell);
    float k = floor(fxT * 8.0);
    vec2 q = (b + 0.5) * cell;
    if (hash(b + k) > 0.75) q += (vec2(hash(b * 1.3 + k), hash(b * 2.1 + k)) - 0.5) * cell * 6.0;
    vec4 s = texture(tex, mix(p, q, 0.85));
    s.rgb = floor(s.rgb * 6.0 + 0.5) / 6.0;
    return s;
  }
  if (fx == 68) { // eco / doble exposición: faded copies to the side (P.z speed, 0 = still)
    vec2 o = vec2(0.035 * fxA * (fxP.z > 0.0 ? sin(fxT * fxP.z) : 1.0), 0.0);
    vec4 m = texture(tex, p);
    vec3 e = texture(tex, p + o).rgb * 0.5 + texture(tex, p + o * 2.0).rgb * 0.3 + texture(tex, p + o * 3.0).rgb * 0.2;
    return vec4(fxP.x > 0.5 ? max(m.rgb, e * 0.9) : mix(m.rgb, e, 0.45), m.a);
  }
  if (fx == 71) { // estrella: bright points get four-pointed glints
    vec4 m = texture(tex, p);
    vec3 g = vec3(0);
    for (int i = 1; i <= 8; i++) {
      float dd = float(i) * 0.006 * fxA;
      vec2 a = vec2(dd * aspect(), dd), b = vec2(dd * aspect(), -dd);
      g += (max(texture(tex, p + a).rgb - 0.68, 0.0) + max(texture(tex, p - a).rgb - 0.68, 0.0) + max(texture(tex, p + b).rgb - 0.68, 0.0) + max(texture(tex, p - b).rgb - 0.68, 0.0)) * (1.0 - float(i) / 9.0);
    }
    return vec4(m.rgb + g * 0.8, m.a);
  }
  if (fx == 140 && fxP.x > -0.5) { // película nostálgica: a touch of softness (4 taps, ~1.5 px at 1080p)
    vec4 m = texture(tex, p);
    vec2 o = vec2(aspect(), 1.0) * 0.0014;
    vec4 s = texture(tex, p + o) + texture(tex, p - o) + texture(tex, p + vec2(o.x, -o.y)) + texture(tex, p - vec2(o.x, -o.y));
    return mix(m, s * 0.25, 0.55 * fxA);
  }
  if (fx == 141) { // desenfoque con forma: sharp inside a shape at the centre, blurred outside. P.x shape, P.y size
    vec2 d = (uv - 0.5) * vec2(aspect(), 1.0) / fxP.y; // square units, 1 = the shape's edge
    float s;
    if (fxP.x < 1.5) s = length(d); // círculo
    else if (fxP.x < 2.5) s = abs(d.x) + abs(d.y); // rombo
    else if (fxP.x < 3.5) { vec2 a = abs(d); s = max(a.x * 0.866 + a.y * 0.5, a.y); } // hexágono
    else { vec2 h = vec2(d.x, -d.y * 1.1 + 0.25); h.x = abs(h.x); s = length(vec2(h.x, h.y - sqrt(h.x) * 0.55)) * 1.15; } // corazón
    float amt = smoothstep(0.92, 1.12, s);
    float rad = 0.045 * fxA * amt;
    if (rad < 0.0005) return texture(tex, p);
    vec4 b = vec4(0);
    for (int i = 0; i < 16; i++) {
      float an = float(i) * 2.39996;
      b += texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * sqrt((float(i) + 0.5) / 16.0) * rad);
    }
    b /= 16.0;
    return vec4(b.rgb * (1.0 - 0.3 * fxA * amt), b.a); // the outside a touch darker, so the shape reads
  }
  if (fx == 142) { // cristal: P.x 0 = esmerilado (frosted), 1 = acanalado (ribbed), 2 = ondulado
    vec2 o;
    if (fxP.x < 0.5) o = (vec2(hash(uv * size), hash(uv * size + 7.1)) - 0.5) * 0.014;
    else if (fxP.x < 1.5) { float x = fract(uv.x * 14.0); o = vec2((x - 0.5) * 0.06, 0.0); }
    else o = vec2(sin(uv.y * 40.0 + fbm(uv * 6.0) * 4.0), cos(uv.x * 36.0)) * 0.012;
    return texture(tex, p + o * fxA);
  }
  return texture(tex, p);
}

// marco de negativo (fx 140, P.y = 1): 1 inside the picture, 0 on the black border with rounded corners (anti-aliased)
float filmInside() {
  float s = min(size.x, size.y);
  float b = s * 0.032 * (fxP.x < -0.5 ? 0.3 + 1.4 * fxA : 1.0); // the frame alone: the intensity sets its width
  float r = s * 0.045;
  vec2 d = abs((uv - 0.5) * size) - (0.5 * size - b - r);
  return 1.0 - smoothstep(-1.0, 1.0, length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r);
}

// particles: one per grid cell, so the cost doesn't grow with the count
float particle(vec2 q, float density, float speed, float drift, float sizeK, out vec2 cellOut) {
  vec2 g = q * density;
  g.y -= fxT * speed * density;
  g.x += sin(g.y * 0.7 + fxT) * drift;
  vec2 cell = floor(g);
  cellOut = cell;
  vec2 f = fract(g) - 0.5 - (vec2(hash(cell), hash(cell + 3.3)) - 0.5) * 0.6;
  return length(f) / sizeK;
}

vec3 color2(vec3 c, vec2 p) {
  vec2 q = uv * vec2(1.0, aspect()); // square units (height = aspect)
  float L = dot(c, W);
  if (fx == 40 || fx == 53) { // dividir: thin gaps between tiles; 53 = each tile its own colour (pop art)
    vec2 f = abs(fract(uv * fxP.xy) - 0.5);
    if (fx == 53) {
      vec2 t = floor(uv * fxP.xy);
      float h = hash(t + 0.37);
      vec3 pop = floor(L * 3.0 + 0.5) / 3.0 * hue3(h) * 1.1 + hue3(h + 0.5) * 0.2 * (1.0 - L);
      c = mix(c, pop, fxA);
    }
    // a line of the same width on screen whatever the number of tiles
    float gw = 0.003 * (fx == 40 ? fxA : 0.6);
    if (fxP.x > 1.0 && f.x > 0.5 - gw * fxP.x) c = vec3(1.0);
    if (fxP.y > 1.0 && f.y > 0.5 - gw * fxP.y / aspect()) c = vec3(1.0);
  } else if (fx == 80) { // película antigua: P.x sepia, P.y scratches, P.z dust, P.w flicker
    c = mix(c, vec3(L) * vec3(1.12, 0.97, 0.78), fxP.x * fxA);
    float k = floor(fxT * 18.0);
    float sx = hash(vec2(k, 1.0));
    c *= 1.0 - fxP.y * fxA * 0.5 * step(abs(uv.x - sx), 0.0012) * step(0.3, hash(vec2(k, 2.0)));
    float dust = step(0.9993 - fxP.z * fxA * 0.0015, hash(floor(uv * size / 2.0) + k));
    c = mix(c, vec3(0.08), dust);
    c *= 1.0 - fxP.w * fxA * 0.12 * hash(vec2(k, 5.0));
    c *= 1.0 - 0.35 * fxA * smoothstep(0.45, 1.1, length((uv - 0.5) * 1.414));
  } else if (fx == 81) { // fuga de luz: a warm glow from one side (P.xy where, P.z hue, P.w drift speed)
    vec2 at = fxP.xy + vec2(sin(fxT * fxP.w), cos(fxT * fxP.w * 0.7)) * 0.15 * step(0.001, fxP.w);
    float g = exp(-length((uv - at) * vec2(1.0, aspect())) * 2.4);
    c = 1.0 - (1.0 - c) * (1.0 - hue3(fxP.z) * g * 1.1 * fxA); // screen
  } else if (fx == 82) { // tele antigua: lines, RGB grille, dark corners
    c *= 1.0 - 0.25 * fxA * step(0.5, fract(uv.y * size.y / 3.0));
    float m = mod(floor(uv.x * size.x), 3.0);
    c *= mix(vec3(1.0), vec3(m == 0.0 ? 1.15 : 0.85, m == 1.0 ? 1.15 : 0.85, m == 2.0 ? 1.15 : 0.85), 0.5 * fxA);
    vec2 e = abs(uv - 0.5) * 2.0;
    c *= 1.0 - smoothstep(0.75, 1.0, max(e.x, e.y)) * fxA;
  } else if (fx == 83) { // blanco y negro: P.x contrast, P.y grain, P.z tint (0 none, 1 cold, 2 warm)
    float g = clamp((L - 0.5) * (1.0 + fxP.x) + 0.5, 0.0, 1.0);
    g += (hash(uv * size + fract(fxT * 11.0) * 50.0) - 0.5) * fxP.y * 0.25;
    vec3 t = fxP.z > 1.5 ? vec3(1.06, 1.0, 0.88) : fxP.z > 0.5 ? vec3(0.9, 0.98, 1.08) : vec3(1.0);
    c = mix(c, vec3(g) * t, fxA);
  } else if (fx == 84) { // posterizar / tinta
    vec3 t = fxP.x < 2.5 ? vec3(step(0.5 - 0.15 * (fxA - 0.5), L)) : floor(c * fxP.x + 0.5) / fxP.x;
    c = mix(c, t, fxP.x < 2.5 ? 1.0 : fxA);
  } else if (fx == 85) { // cámara térmica
    vec3 t = L < 0.33 ? mix(vec3(0.05, 0.0, 0.3), vec3(0.6, 0.0, 0.6), L * 3.0) : L < 0.66 ? mix(vec3(0.6, 0.0, 0.6), vec3(1.0, 0.35, 0.0), (L - 0.33) * 3.0) : mix(vec3(1.0, 0.35, 0.0), vec3(1.0, 1.0, 0.6), (L - 0.66) * 3.0);
    c = mix(c, t, fxA);
  } else if (fx == 86) { // visión nocturna
    float g = L * 1.6 + (hash(uv * size + fract(fxT * 17.0) * 30.0) - 0.5) * 0.18;
    vec3 t = vec3(0.1, 1.0, 0.2) * g;
    t *= 1.0 - 0.3 * step(0.5, fract(uv.y * size.y / 3.0));
    t *= 1.0 - smoothstep(0.35, 0.85, length((uv - 0.5) * vec2(1.0, aspect()) * 1.3));
    c = mix(c, t, fxA);
  } else if (fx == 87) { c = mix(c, vec3(0.75, 0.9, 1.0) * pow(1.0 - L, 1.3), fxA); } // rayos X
  else if (fx == 88) { c = mix(c, vec3(max(c.g * 1.2, c.r), c.r * 0.6, c.b * 0.9 + c.g * 0.1), fxA); } // infrarrojo
  else if (fx == 89) { // relieve
    float a = dot(texture(tex, p - px * 1.5).rgb, W), b = dot(texture(tex, p + px * 1.5).rgb, W);
    c = mix(c, vec3(0.5 + (b - a) * 3.0), fxA);
  } else if (fx == 90) { // proceso cruzado / cambio de color (P.x mode)
    vec3 t = fxP.x < 0.5 ? vec3(smoothstep(0.1, 0.9, c.r), c.g * 1.05 + 0.03, c.b * 0.75 + 0.12) : fxP.x < 1.5 ? c.brg : c.gbr;
    c = mix(c, t, fxA);
  } else if (fx == 91) { // holograma
    vec3 t = vec3(0.2, 0.9, 1.0) * (L * 1.3 + 0.1);
    t *= 0.75 + 0.25 * step(0.5, fract(uv.y * size.y / 4.0 - fxT * 3.0));
    t *= 0.9 + 0.1 * hash(vec2(floor(fxT * 20.0), 1.0));
    c = mix(c, t + edges(p) * vec3(0.4, 1.0, 1.0), fxA);
  } else if (fx == 92) { // aurora
    float band = sin(uv.x * 5.0 + fbm(uv * 3.0 + fxT * 0.15) * 4.0 + fxT * 0.4);
    float g = smoothstep(0.2, 1.0, band) * (1.0 - smoothstep(0.0, 0.6, uv.y)) ;
    c = 1.0 - (1.0 - c) * (1.0 - mix(vec3(0.1, 1.0, 0.6), vec3(0.6, 0.3, 1.0), uv.x) * g * fxA);
  } else if (fx == 93) { // lluvia: P.x density, P.y length
    float s = 0.0;
    for (int l = 0; l < 2; l++) {
      float fl = float(l);
      vec2 g = vec2(uv.x * size.x / (5.0 + fl * 3.0), uv.y * 6.0 * fxP.x + fxT * (14.0 + fl * 6.0));
      vec2 cell = floor(g);
      float h = hash(vec2(cell.x, fl));
      float y = fract(g.y * 0.15 + h * 7.0);
      s += step(0.82 - fxP.x * 0.06, h) * smoothstep(fxP.y, 0.0, y) * smoothstep(0.0, 0.02, y) * (1.0 - abs(fract(g.x) - 0.5) * 2.0) * (0.55 - fl * 0.2);
    }
    c = mix(c * (1.0 - 0.12 * fxA), vec3(0.85, 0.9, 1.0), clamp(s * fxA, 0.0, 1.0));
  } else if (fx == 94 || fx == 100 || fx == 98) { // nieve / confeti / polvo
    float s = 0.0; vec3 col = vec3(1.0);
    for (int l = 0; l < 2; l++) {
      vec2 cell;
      float fl = float(l);
      float dens = fxP.x * (1.0 + fl * 0.8);
      float d = particle(q + fl * 3.7, dens, fx == 98 ? -0.03 : fxP.y * (1.0 - fl * 0.3), fx == 98 ? 0.6 : 0.4, fxP.z * (1.0 - fl * 0.3), cell);
      float on = step(0.45, hash(cell + 9.0 + fl));
      float a = fx == 100 ? step(d, 1.0) : smoothstep(1.0, 0.4, d);
      if (fx == 100 && a * on > 0.0) col = hue3(hash(cell + 1.7));
      if (fx == 98 && a * on > 0.0) col = mix(vec3(1.0, 0.95, 0.75), hue3(hash(cell)), fxP.w);
      s = max(s, a * on * (fx == 98 ? 0.5 + 0.5 * sin(fxT * 3.0 + hash(cell) * 9.0) : 1.0));
    }
    c = mix(c, col, s * fxA);
  } else if (fx == 95) { // niebla
    float n = fbm(q * 2.5 + vec2(fxT * 0.08, 0.0));
    c = mix(c, vec3(0.86, 0.88, 0.9), fxA * (0.35 + 0.5 * n) * (0.5 + 0.5 * uv.y));
  } else if (fx == 96) { // relámpago
    float k = floor(fxT * 4.0);
    float f = step(0.75, hash(vec2(k, 2.0))) * (1.0 - fract(fxT * 4.0));
    c = mix(c * (1.0 - 0.3 * fxA), vec3(0.9, 0.95, 1.0), f * fxA * 0.85);
  } else if (fx == 97) { // rayos de sol from P.xy
    vec2 dd = (uv - fxP.xy) * vec2(1.0, aspect());
    float a = atan(dd.y, dd.x);
    float rays = pow(0.5 + 0.5 * sin(a * 18.0 + fbm(vec2(a * 3.0, fxT * 0.2)) * 3.0), 3.0);
    float g = rays * exp(-length(dd) * 1.6) + exp(-length(dd) * 5.0) * 0.6;
    c = 1.0 - (1.0 - c) * (1.0 - vec3(1.0, 0.92, 0.7) * g * fxA);
  } else if (fx == 99 || fx == 104) { // brillos sobre lo claro / cielo estrellado
    vec2 cell;
    float d = particle(q, fxP.x, 0.0, 0.0, 1.0, cell);
    vec2 f = fract(q * fxP.x) - 0.5;
    float tw = 0.5 + 0.5 * sin(fxT * 4.0 + hash(cell) * 20.0);
    float on = step(fx == 104 ? 0.6 : 0.82, hash(cell + 2.0)) * (fx == 104 ? 1.0 - smoothstep(0.2, 0.6, L) : smoothstep(0.25, 0.7, L));
    float glint = max(0.0, 1.0 - abs(f.x) * 24.0) * max(0.0, 1.0 - abs(f.y) * 4.0) + max(0.0, 1.0 - abs(f.y) * 24.0) * max(0.0, 1.0 - abs(f.x) * 4.0);
    float dotS = smoothstep(0.12, 0.0, length(f));
    vec3 col = fxP.y > 0.5 ? hue3(hash(cell + 5.0)) * 0.6 + 0.6 : vec3(1.0, 0.97, 0.85);
    c += col * on * (glint * 0.9 + dotS) * tw * fxA * 2.0;
  } else if (fx == 101) { // fuegos artificiales
    vec3 add = vec3(0);
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float tt = fxT * 0.6 + fi * 0.37;
      float k = floor(tt);
      float ph = fract(tt);
      vec2 at = vec2(0.2 + 0.6 * hash(vec2(k, fi)), (0.15 + 0.35 * hash(vec2(k, fi + 9.0))) * aspect());
      vec2 dd = q - at;
      float a = atan(dd.y, dd.x);
      float spark = pow(max(0.0, cos(a * 14.0)), 30.0);
      float ring = smoothstep(0.035, 0.0, abs(length(dd) - ph * 0.3));
      float core = smoothstep(0.06, 0.0, length(dd)) * (1.0 - ph) * 0.6;
      add += hue3(hash(vec2(k, fi + 3.0))) * (ring * (0.5 + spark * 1.5) * (1.0 - ph) + core) * 2.2;
    }
    c = c * (1.0 - 0.25 * fxA) + add * fxA;
  } else if (fx == 102) { // corazones / burbujas que suben (P.w 1 = bubbles)
    vec2 g = q * fxP.x;
    g.y += fxT * 0.6 * fxP.x * 0.2;
    vec2 cell = floor(g);
    vec2 f = fract(g) - 0.5 + (vec2(hash(cell), hash(cell + 4.0)) - 0.5) * 0.4;
    float on = step(0.55, hash(cell + 1.0));
    float a;
    vec3 col;
    if (fxP.w > 0.5) { a = smoothstep(0.05, 0.0, abs(length(f) - 0.22)) + smoothstep(0.06, 0.0, length(f - vec2(-0.08, -0.08))) * 0.8; col = vec3(0.85, 0.95, 1.0); }
    else { a = smoothstep(0.02, -0.02, sdHeart(vec2(f.x, -f.y) * 2.5 + vec2(0.0, 0.5))); col = mix(vec3(1.0, 0.25, 0.45), vec3(1.0, 0.55, 0.7), hash(cell)); }
    c = mix(c, col, a * on * fxA);
  } else if (fx == 103) { // luces de fiesta: coloured blurred discs that blink
    vec2 g = q * fxP.x;
    vec2 cell = floor(g);
    vec2 f = fract(g) - 0.5 + (vec2(hash(cell), hash(cell + 4.0)) - 0.5) * 0.5;
    float blink = 0.5 + 0.5 * sin(fxT * 3.0 + hash(cell) * 12.0);
    float a = smoothstep(0.42, 0.1, length(f)) * step(0.4, hash(cell + 8.0)) * blink;
    c = 1.0 - (1.0 - c) * (1.0 - hue3(hash(cell + 2.0)) * a * fxA * 0.9);
  } else if (fx == 105) { // destello de lente at P.xy, P.z hue
    vec2 at = fxP.xy;
    vec2 dd = (uv - at) * vec2(1.0, aspect());
    vec3 tint = mix(vec3(1.0, 0.85, 0.6), hue3(fxP.z), step(0.01, fxP.z));
    float g = exp(-length(dd) * 7.0) * 1.2 + exp(-abs(dd.y) * 90.0) * exp(-abs(dd.x) * 2.0) * 0.5;
    vec2 axis = (vec2(0.5) - at);
    for (int i = 1; i <= 4; i++) {
      vec2 gp = at + axis * (0.5 * float(i));
      g += smoothstep(0.06, 0.0, length((uv - gp) * vec2(1.0, aspect())) - 0.02 * float(i)) * 0.25;
    }
    c = 1.0 - (1.0 - c) * (1.0 - tint * g * fxA);
  } else if (fx == 106) { // bokeh: soft discs of light over the picture
    vec2 g = q * 4.0;
    vec2 cell = floor(g);
    vec2 f = fract(g) - 0.5 + (vec2(hash(cell), hash(cell + 4.0)) - 0.5) * 0.5;
    float a = smoothstep(0.32, 0.26, length(f)) * step(0.55, hash(cell + 8.0)) * (0.4 + 0.6 * hash(cell + 3.0));
    c = 1.0 - (1.0 - c) * (1.0 - mix(vec3(1.0, 0.85, 0.55), hue3(hash(cell)), fxP.x) * a * fxA * 0.6);
  } else if (fx == 107) { // pantalla LED
    float cell = mix(4.0, 10.0, fxA) * max(1.0, size.x / 1280.0);
    vec2 f = fract(uv * size / cell) - 0.5;
    c *= smoothstep(0.5, 0.3, length(f)) * 1.4;
  } else if (fx == 108) { // vitral: flat colour per cell, dark lead lines
    vec2 g = q * mix(18.0, 7.0, fxA);
    vec2 cell = floor(g);
    vec2 f = fract(g);
    float best = 9.0, second = 9.0; vec2 bc = cell;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 o = cell + vec2(i, j);
      vec2 pt = vec2(i, j) + vec2(hash(o), hash(o + 5.0)) - f;
      float d = dot(pt, pt);
      if (d < best) { second = best; best = d; bc = o; } else if (d < second) second = d;
    }
    vec3 cc = texture(tex, (bc + 0.5) / mix(18.0, 7.0, fxA) / vec2(1.0, aspect())).rgb;
    cc = mix(vec3(dot(cc, W)), cc, 1.3);
    float lead = smoothstep(0.0, 0.08, sqrt(second) - sqrt(best));
    c = cc * lead * 1.1;
  } else if (fx == 109) { // rayado a lápiz
    vec2 s = uv * size / max(1.0, size.x / 1280.0);
    float h1 = step(fract((s.x + s.y) / 7.0), 0.18) * step(L, 0.75);
    float h2 = step(fract((s.x - s.y) / 7.0), 0.18) * step(L, 0.5);
    float h3 = step(fract(s.x / 5.0), 0.2) * step(L, 0.28);
    float ink = max(h1, max(h2, h3));
    c = mix(c, vec3(0.96, 0.95, 0.9) * (1.0 - ink * 0.85) * (1.0 - edges(p) * 0.6), fxA);
  } else if (fx == 110) { // neón estático (P.xyz colour)
    c = mix(c, c * 0.12 + fxP.xyz * edges(p) * 2.0, fxA);
  } else if (fx == 111) { // señal perdida: lines of noise and a colour cast
    float k = floor(fxT * 15.0);
    float line = step(0.93, hash(vec2(floor(uv.y * 60.0), k)));
    c = mix(c, vec3(hash(uv * size + k)), line * fxA);
    c = mix(c, c * vec3(0.7, 1.1, 1.2), 0.3 * fxA * step(0.8, hash(vec2(k, 3.0))));
  } else if (fx == 112) { // estática de tele
    c = mix(c, vec3(hash(floor(uv * size / 2.0) + fract(fxT * 31.0) * 97.0)), fxA * fxP.x);
  } else if (fx == 113) { // duotonos (P.x, P.y hues; P.z 1 = second colour black)
    vec3 a = hue3(fxP.x) * 0.55, b = fxP.z > 0.5 ? vec3(0.02) : hue3(fxP.y);
    c = mix(c, mix(fxP.z > 0.5 ? b : a * 0.6, fxP.z > 0.5 ? hue3(fxP.x) : mix(b, vec3(1.0), 0.25), smoothstep(0.05, 0.95, L)), fxA);
  } else if (fx == 116) { // viñeta de color (P.xyz)
    c = mix(c, fxP.xyz, fxA * smoothstep(0.3, 1.05, length((uv - 0.5) * 1.414)));
  } else if (fx == 117) { // estroboscopio
    c *= mix(1.0, step(0.5, fract(fxT * fxP.x)), fxA * 0.85);
  } else if (fx == 118) { // escaneo: a bright line sweeping down + interference
    float y = fract(fxT * 0.4);
    c += vec3(0.4, 0.9, 1.0) * smoothstep(0.03, 0.0, abs(uv.y - y)) * fxA;
    c *= 1.0 - 0.1 * fxA * step(0.5, fract(uv.y * size.y / 2.0 + fxT * 10.0));
  } else if (fx == 119) { // un poco de calidez para las superposiciones de cámara (REC, fecha, carrete…)
    c = mix(c, c * vec3(1.06, 1.0, 0.9) * 0.92 + 0.04, fxA * fxP.x);
    c += (hash(uv * size + fract(fxT * 9.0) * 40.0) - 0.5) * 0.06 * fxA * fxP.y;
  } else if (fx == 140) { // película nostálgica: P.x variant (-1 = only the frame), P.y 1 = negative frame, P.z halo, P.w grain
    float v = fxP.x;
    if (v > -0.5) {
      // per variant: shadow / highlight tint (split toning teal / amber), halo colour, white point (whites roll off
      // to it), exposure, saturation of the non-warm colours, black point (< 0 lifts the blacks)
      vec3 lo = vec3(-0.03, 0.035, 0.055), hi = vec3(0.075, 0.02, -0.075), hc = vec3(1.0, 0.3, 0.1);
      float wp = 0.6, ex = 0.86, sa = 0.7, bp = 0.035; // 0: película nostálgica (whites ~150/255, mean ~76/255)
      if (v > 0.5 && v < 1.5) { lo = vec3(-0.04, 0.05, 0.09); hi = vec3(0.06, 0.0, -0.05); hc = vec3(1.0, 0.22, 0.2); wp = 0.68; ex = 0.74; sa = 0.85; bp = 0.045; } // noche de ciudad
      else if (v > 1.5 && v < 2.5) { lo = vec3(-0.01, 0.025, 0.035); hi = vec3(0.1, 0.045, -0.09); hc = vec3(1.0, 0.45, 0.1); wp = 0.7; ex = 0.92; sa = 0.82; bp = 0.025; } // navidad cálida
      else if (v > 2.5 && v < 3.5) { lo = vec3(0.0, 0.03, 0.045); hi = vec3(0.05, 0.03, -0.04); hc = vec3(1.0, 0.42, 0.28); wp = 0.78; ex = 1.0; sa = 0.55; bp = -0.09; } // recuerdo desvaído
      else if (v > 3.5) { lo = vec3(-0.03, 0.045, 0.07); hi = vec3(0.06, 0.035, -0.05); hc = vec3(1.0, 0.5, 0.2); wp = 0.84; ex = 1.02; sa = 0.92; bp = 0.01; } // verano de película
      vec3 g = c;
      float warm = smoothstep(0.03, 0.25, g.r - g.b) * smoothstep(-0.05, 0.1, g.r - g.g); // skins, lights, fire stay rich
      g = mix(vec3(dot(g, W)), g, mix(sa, 1.08, warm));
      g *= ex;
      g = bp >= 0.0 ? max(g - bp, 0.0) / (1.0 - bp) : g * (1.0 + bp) - bp;
      g = clamp(g, 0.0, 1.0);
      g = mix(g, g * g * (3.0 - 2.0 * g), 0.3); // a little contrast: deep blacks
      float l1 = dot(g, W);
      g = max(g + lo * (1.0 - smoothstep(0.0, 0.5, l1)) + hi * smoothstep(0.3, 0.85, l1), 0.0);
      g = g / (1.0 + g * (1.0 / wp - 1.0)); // soft shoulder: 1.0 lands on wp, the shadows barely move
      // halation: a reddish glow spreading out of the bright parts of the footage (12 taps, like «Resplandor»)
      float h = 0.0;
      for (int i = 0; i < 12; i++) {
        float an = float(i) * 2.39996;
        float d = sqrt((float(i) + 0.5) / 12.0) * 0.03;
        h += smoothstep(0.62, 0.95, dot(texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * d).rgb, W));
      }
      g = 1.0 - (1.0 - g) * (1.0 - clamp(hc * h / 12.0 * fxP.z * 1.1, 0.0, 1.0)); // screen: soft, never clips
      g *= 1.0 - 0.32 * smoothstep(0.4, 1.15, length((uv - 0.5) * 1.414)); // vignette
      g += (hash(floor(uv * size) + fract(fxT * 13.0) * 100.0) - 0.5) * 0.08 * fxP.w * (1.0 - 0.6 * dot(g, W)); // fine grain
      c = mix(c, g, fxA);
    }
    if (fxP.y > 0.5) c = mix(vec3(0.012), c, filmInside());
  } else if (fx == 143) { // bordes de colores: the picture stays, its outlines light up in a moving rainbow (P.x 1 = dark background)
    vec2 e = px * 1.5;
    float gx = dot(texture(tex, p + vec2(e.x, 0)).rgb - texture(tex, p - vec2(e.x, 0)).rgb, W);
    float gy = dot(texture(tex, p + vec2(0, e.y)).rgb - texture(tex, p - vec2(0, e.y)).rgb, W);
    float g = smoothstep(0.04, 0.22, length(vec2(gx, gy)));
    vec3 base = fxP.x > 0.5 ? c * 0.25 : c;
    c = mix(c, max(base, hue3(uv.x * 0.8 + uv.y * 0.5 - fxT * 0.15) * g * 1.2), fxA);
  } else if (fx == 144) { // escarcha (P.x 0) / bola de nieve (P.x 1)
    if (fxP.x < 0.5) { // icy crystals creeping in from the borders, a cold tint
      vec2 b = abs(uv - 0.5) * 2.0;
      float edge = max(b.x, b.y);
      float n = fbm(q * 9.0) * 0.6 + fbm(q * 31.0) * 0.4;
      float ice = smoothstep(0.55, 0.95, edge + n * 0.45 - 0.2) * fxA;
      vec3 cold = mix(c, vec3(dot(c, W)) * vec3(0.85, 0.95, 1.08) + vec3(0.02, 0.05, 0.1), 0.5 * fxA);
      c = mix(cold, vec3(0.86, 0.94, 1.0) * (0.8 + 0.3 * n), ice);
    } else { // a glass ball: the picture inside a circle with a rim light, snow falling inside, dark outside
      vec2 d = (uv - 0.5) * vec2(aspect(), 1.0);
      float r = length(d), R = 0.46;
      float inside = 1.0 - smoothstep(R - 0.004, R + 0.004, r);
      vec2 cell;
      float s = particle(q, 14.0, 0.05, 0.6, 0.09, cell);
      c += smoothstep(1.0, 0.4, s) * 0.85 * step(0.4, hash(cell + 1.7)) * inside * fxA;
      c += vec3(0.9, 0.95, 1.0) * smoothstep(0.06, 0.0, abs(r - R + 0.01)) * 0.5 * fxA * inside; // rim
      c += pow(max(0.0, 1.0 - length(d - vec2(-0.16, 0.18)) / 0.12), 2.0) * 0.35 * fxA * inside; // highlight
      c = mix(c, c * 0.15, (1.0 - inside) * fxA);
    }
  } else if (fx == 145) { // brillo suave (bloom): only the light parts spread a soft glow; P.xyz its tint
    vec3 h = vec3(0);
    for (int i = 0; i < 12; i++) {
      float an = float(i) * 2.39996;
      vec3 t = texture(tex, p + vec2(cos(an) * aspect(), sin(an)) * sqrt((float(i) + 0.5) / 12.0) * 0.035).rgb;
      h += t * smoothstep(0.45, 0.9, dot(t, W));
    }
    h = h / 12.0 * fxP.xyz * 1.8;
    c = 1.0 - (1.0 - c) * (1.0 - clamp(h * fxA, 0.0, 1.0)); // screen: never clips
  } else if (fx == 146) { // rayo de luz (P.w 0): a wide beam sweeping across; láser (P.w 1): thin coloured lines. P.xyz colour
    if (fxP.w < 0.5) {
      float x = uv.x + uv.y * 0.5 - fract(fxT * 0.25) * 2.2 + 0.35;
      c = 1.0 - (1.0 - c) * (1.0 - fxP.xyz * exp(-x * x * 60.0) * 0.8 * fxA);
    } else {
      float l = 0.0;
      for (int i = 0; i < 3; i++) {
        float k = float(i);
        float y = uv.y - (0.5 + 0.35 * sin(fxT * (0.7 + k * 0.35) + k * 2.1)) - (uv.x - 0.5) * (0.6 - k * 0.5);
        l += exp(-y * y * 9000.0) + exp(-y * y * 400.0) * 0.25;
      }
      c = 1.0 - (1.0 - c) * (1.0 - clamp(fxP.xyz * l * fxA, 0.0, 1.0));
    }
  }
  return c;
}
`;
