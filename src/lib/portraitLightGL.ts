/**
 * Luz (portraitLight.ts) on the GPU: the same maths per pixel in one WebGL2 pass, for the preview while a Luz slider
 * moves (the CPU loop was ~8 redraws/s on a Galaxy S22). Returns false when it can't run (no WebGL2, too big, more
 * than 4 faces…): the caller then does the CPU loop, which stays the reference.
 */
interface LightFace {
  cx: number;
  cy: number;
  r: number;
  ox: number;
  oy: number;
  rx: number;
  ry: number;
  right: { x: number; y: number };
  down: { x: number; y: number };
}
/** A one-channel map (0…1) of w × h. */
export interface Map1 {
  data: ArrayLike<number>;
  w: number;
  h: number;
}
interface LightInputs {
  flash: number;
  back: number;
  glow: number;
  faces: LightFace[];
  hair: Map1 | null;
  person: Map1 | null;
  /** the person map softened (its edge): same size as `person` */
  softPerson: Map1 | null;
  /** the picture's light at a coarse scale (Contraluz) */
  low: Map1 | null;
  /** the picture's light at a lock-of-hair scale (Brillo del pelo) */
  mean: Map1 | null;
}

const MAX_FACES = 4;

const VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src, hairT, personT, softT, lowT, meanT;
uniform vec2 size;
uniform float flash, back, glow;
uniform int nFaces;
uniform bool hasHair, hasPerson;
uniform vec4 fA[${MAX_FACES}]; // ox, oy, rx, ry
uniform vec4 fB[${MAX_FACES}]; // right.x, right.y, down.x, down.y
uniform vec3 fC[${MAX_FACES}]; // cx, cy, r
out vec4 o;

float at(sampler2D t, vec2 xy) {
  ivec2 s = textureSize(t, 0);
  ivec2 i = min(s - 1, ivec2(floor(xy / size * vec2(s))));
  return texelFetch(t, i, 0).r;
}
// bilinear like the CPU's lowAt / meanAt (texel centres, clamped)
float bil(sampler2D t, vec2 xy) {
  vec2 s = vec2(textureSize(t, 0));
  vec2 f = clamp(xy / size * s - 0.5, vec2(0.0), s - 1.001);
  ivec2 i = ivec2(floor(f));
  vec2 a = f - vec2(i);
  float l00 = texelFetch(t, i, 0).r, l10 = texelFetch(t, i + ivec2(1, 0), 0).r;
  float l01 = texelFetch(t, i + ivec2(0, 1), 0).r, l11 = texelFetch(t, i + ivec2(1, 1), 0).r;
  return mix(mix(l00, l10, a.x), mix(l01, l11, a.x), a.y);
}

void main() {
  ivec2 ip = ivec2(int(gl_FragCoord.x), int(size.y) - 1 - int(gl_FragCoord.y));
  vec2 xy = vec2(ip);
  vec4 px = texelFetch(src, ip, 0);
  vec3 c = px.rgb;
  float l = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
  // the faces: how lit (diffuse, sheen), how much face, how near a face
  vec3 Lv = vec3(-0.32, -0.42, 0.85);
  float diff = 0.0, spec = 0.0, m = 0.0, wFace = 0.0;
  for (int k = 0; k < ${MAX_FACES}; k++) {
    if (k >= nFaces) break;
    vec2 d = xy - fA[k].xy;
    float u = (d.x * fB[k].x + d.y * fB[k].y) / fA[k].z, v = (d.x * fB[k].z + d.y * fB[k].w) / fA[k].w;
    float r2 = u * u + v * v;
    if (r2 <= 1.3) {
      float nz = sqrt(max(0.05, 1.0 - min(1.0, r2)));
      float nl = length(vec3(u, v, nz));
      float dt = max(0.0, (u * Lv.x + v * Lv.y + nz * Lv.z) / nl);
      float mm = 1.0 - smoothstep(0.82, 1.12, sqrt(r2));
      if (mm > m) { diff = dt; spec = pow(dt, 12.0); m = mm; }
    }
    float dd = length(vec2(xy.x - fC[k].x, (xy.y - fC[k].y) * 0.85)) / (fC[k].z * 1.5);
    wFace = max(wFace, 1.0 - smoothstep(0.35, 1.0, dd));
  }
  if (back > 0.0) {
    float pv = hasPerson ? at(personT, xy) : 0.0;
    float who = hasPerson ? smoothstep(0.2, 0.8, pv) : max(wFace, 0.35);
    float low = max(0.03, bil(lowT, xy));
    float want = low + (0.5 - low) * 0.6 * back;
    float gain = 1.0 + (max(1.0, min(2.1, want / low)) - 1.0) * who * smoothstep(0.02, 0.12, low);
    if (who < 0.5 && l > 0.7) gain *= 1.0 - 0.18 * back * smoothstep(0.7, 1.0, l) * (1.0 - who * 2.0);
    float e = l * gain;
    float ratio = (e > 0.85 ? 0.85 + (1.0 - exp(-(e - 0.85) * 6.0)) * 0.15 : e) / max(1e-4, l);
    c = min(vec3(1.0), c * ratio);
    if (hasPerson) {
      float edge = max(0.0, pv - at(softT, xy)) * 2.2;
      float rim = min(1.0, edge) * 0.45 * back;
      c += (vec3(1.0, 0.97, 0.9) - c) * rim;
    }
  }
  if (flash > 0.0 && nFaces > 0) {
    float k = flash * m;
    float lift = 1.0 / (1.0 + 0.9 * k * (0.35 + 0.65 * diff));
    float gain = (1.0 + 0.22 * k * diff) * (1.0 - 0.1 * flash * (1.0 - max(m, wFace)));
    float sheen = 0.18 * k * spec * smoothstep(0.2, 0.5, l);
    float e = pow(max(1e-4, l), lift) * gain;
    float lt = (e > 0.84 ? 0.84 + (1.0 - exp(-(e - 0.84) * 6.0)) * 0.16 : e) + (1.0 - e) * sheen;
    c *= lt / max(1e-4, l);
    float mx = max(c.r, max(c.g, c.b));
    if (mx > 1.0) {
      float t = min(1.0, (mx - 1.0) / mx);
      vec3 n = c / mx;
      c = n + (1.0 - n) * t;
    }
    c.r += 0.008 * k * diff;
    c.b -= 0.006 * k * diff;
  }
  if (glow > 0.0 && hasHair) {
    float h = at(hairT, xy);
    if (h > 0.12) {
      float k = glow * smoothstep(0.12, 0.6, h);
      float ll = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
      float mean = bil(meanT, xy);
      float detail = ll - mean;
      float want = max(0.0, mean + detail * (1.0 + 0.55 * k) + max(0.0, detail) * 0.6 * k);
      float f = ll > 0.002 ? min(1.6, want / ll) : 1.0;
      c = min(vec3(1.0), c * f);
    }
  }
  o = vec4(clamp(c, 0.0, 1.0), px.a);
}`;

type G = { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext; prog: WebGLProgram; tex: WebGLTexture[]; u: Record<string, WebGLUniformLocation | null> };
let GG: G | null | undefined;

function setup(): G | null {
  if (GG !== undefined) return GG;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, alpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return (GG = null);
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const names = ['src', 'hairT', 'personT', 'softT', 'lowT', 'meanT'];
    const tex = names.map((n, i) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
        gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
      gl.uniform1i(gl.getUniformLocation(prog, n), i);
      return t;
    });
    const u: G['u'] = {};
    for (const n of ['size', 'flash', 'back', 'glow', 'nFaces', 'hasHair', 'hasPerson', 'fA', 'fB', 'fC']) u[n] = gl.getUniformLocation(prog, n);
    canvas.addEventListener('webglcontextlost', () => (GG = undefined));
    return (GG = { canvas, gl, prog, tex, u });
  } catch (e) {
    console.warn('Luz GPU', e);
    return (GG = null);
  }
}

/** One-channel map → R8 texture (unit `i`). */
function upload(g: G, i: number, m: Map1 | null) {
  const { gl } = g;
  gl.activeTexture(gl.TEXTURE0 + i);
  gl.bindTexture(gl.TEXTURE_2D, g.tex[i]);
  if (!m) return gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
  const b = new Uint8Array(m.w * m.h);
  for (let k = 0; k < b.length; k++) b[k] = Math.round(Math.max(0, Math.min(1, m.data[k])) * 255);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, m.w, m.h, 0, gl.RED, gl.UNSIGNED_BYTE, b);
}

/** The maps uploaded last time (they don't change while a slider moves). */
const sent: (Map1 | null)[] = [];

/** The native picture (nativeRetouch.ts): the shader as it is, and a hook that takes the inputs instead of running. */
export const LIGHT_FS = FS;
export const LIGHT_MAX_FACES = MAX_FACES;
let capture: ((L: LightInputs) => void) | null = null;
export type { LightInputs };
/** Runs `run` with lightGL only handing its inputs to `take` (nothing drawn). */
export function captureLight(take: (L: LightInputs) => void, run: () => void) {
  capture = take;
  try {
    run();
  } finally {
    capture = null;
  }
}

/** Luz on `canvas` in place on the GPU; false = not done (use the CPU loop). */
export function lightGL(canvas: HTMLCanvasElement, L: LightInputs): boolean {
  if (capture) {
    if (L.faces.length > MAX_FACES) return false;
    capture(L);
    return true;
  }
  const W = canvas.width, H = canvas.height;
  if (L.faces.length > MAX_FACES || W * H > 4e6 || W < 2 || H < 2) return false;
  const g = setup();
  if (!g) return false;
  const { gl } = g;
  if (W > gl.getParameter(gl.MAX_TEXTURE_SIZE) || H > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false;
  try {
    draw(g, W, H, L, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas));
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(g.canvas, 0, 0);
    ctx.restore();
    return true;
  } catch (e) {
    console.warn('Luz GPU', e);
    return false;
  }
}

/**
 * Luz's change (signed RGB, lit − before) of a W × H picture whose RGBA pixels are `before`, worked out on the GPU and
 * read back in bands, `pause` between them: the closing save's light layer without one long block (the canvas read
 * back at once + the change loop held the page 0.1–0.3 s on a Galaxy S22). null = not possible here (use lightGL).
 */
export async function lightChangeGL(before: Uint8ClampedArray, W: number, H: number, L: LightInputs, pause: () => Promise<void>): Promise<Int16Array | null> {
  if (L.faces.length > MAX_FACES || W * H > 4e6 || W < 2 || H < 2) return null;
  const fresh = GG === undefined;
  const g = setup();
  if (!g) return null;
  const { gl } = g;
  if (W > gl.getParameter(gl.MAX_TEXTURE_SIZE) || H > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
  if (fresh) await new Promise((res) => setTimeout(res, 0)); // (its shaders were compiled: the pass in a task of its own)
  try {
    if (GG !== g) return null;
    const px = new Uint8Array(before.buffer, before.byteOffset, W * H * 4);
    draw(g, W, H, L, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, px));
    // the first read would wait for the GPU on the page (~50 ms): its fence is looked at between pauses instead
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    for (let k = 0; sync && k < 500 && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED; k++) {
      if (GG !== g || gl.isContextLost()) return null;
      await new Promise((res) => setTimeout(res, 4));
    }
    if (sync) gl.deleteSync(sync);
    await pause();
    // (the drawing buffer is kept between tasks: preserveDrawingBuffer; its rows are bottom-up)
    const band = Math.max(1, Math.floor(300_000 / W)), buf = new Uint8Array(W * band * 4), out = new Int16Array(W * H * 3);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    for (let y = 0; y < H; y += band) {
      if (GG !== g || gl.isContextLost()) return null;
      const n = Math.min(band, H - y);
      gl.readPixels(0, H - y - n, W, n, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      for (let r = 0; r < n; r++) {
        let s = (n - 1 - r) * W * 4, i = (y + r) * W * 4, j = (y + r) * W * 3;
        for (let x = 0; x < W; x++, s += 4, i += 4, j += 3) {
          out[j] = buf[s] - px[i];
          out[j + 1] = buf[s + 1] - px[i + 1];
          out[j + 2] = buf[s + 2] - px[i + 2];
        }
      }
      await pause();
    }
    return GG === g && !gl.isContextLost() ? out : null;
  } catch (e) {
    console.warn('Luz GPU', e);
    return null;
  }
}

/** One Luz pass into the context's own canvas (W × H); `src` uploads the picture to texture unit 0. */
function draw(g: G, W: number, H: number, L: LightInputs, src: () => void) {
  const { gl, u } = g;
  if (g.canvas.width !== W) g.canvas.width = W;
  if (g.canvas.height !== H) g.canvas.height = H;
  gl.viewport(0, 0, W, H);
  gl.useProgram(g.prog);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.tex[0]);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  src();
  const maps = [L.hair, L.person, L.softPerson, L.low, L.mean];
  maps.forEach((m, k) => {
    if (sent[k] !== m) (upload(g, k + 1, m), (sent[k] = m));
  });
  gl.uniform2f(u.size, W, H);
  gl.uniform1f(u.flash, L.flash);
  gl.uniform1f(u.back, L.back);
  gl.uniform1f(u.glow, L.glow);
  gl.uniform1i(u.nFaces, L.faces.length);
  gl.uniform1i(u.hasHair, L.hair ? 1 : 0);
  gl.uniform1i(u.hasPerson, L.person ? 1 : 0);
  const A = new Float32Array(MAX_FACES * 4), B = new Float32Array(MAX_FACES * 4), C = new Float32Array(MAX_FACES * 3);
  L.faces.forEach((f, k) => {
    A.set([f.ox, f.oy, f.rx, f.ry], k * 4);
    B.set([f.right.x, f.right.y, f.down.x, f.down.y], k * 4);
    C.set([f.cx, f.cy, f.r], k * 3);
  });
  gl.uniform4fv(u.fA, A);
  gl.uniform4fv(u.fB, B);
  gl.uniform3fv(u.fC, C);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/** A closed tool: the context and its textures go (set up again on next use). */
export function dropLightGL() {
  const g = GG;
  GG = undefined;
  sent.length = 0;
  if (g) {
    (g.gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
    g.canvas.width = g.canvas.height = 0;
  }
}
